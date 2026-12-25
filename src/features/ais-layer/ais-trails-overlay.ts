import type { LineLayerSpecification } from 'maplibre-gl';

import {
  type Bbox4,
  bboxContains,
  lngLatBoundsToBbox4,
  padBbox,
  VIEWPORT_FETCH_PAD_FRACTION,
} from '$shared/geo';
import {
  antimeridianLineGeometry,
  emptyFeatureCollection,
  ensureGeoJsonSource,
  featureCollection,
  mapThemePaint,
  type OverlayContext,
  type OverlayModule,
  removeLayersAndSources,
  rgbaCss,
  setLayersVisibility,
  setSourceData,
} from '$shared/map';
import { type AisTrail, fetchAisTrails } from './ais-trails-client';

const SOURCE_ID = 'binnacle-ais-trails';
const LAYER_ID = 'binnacle-ais-trails-line';
const BAND = 'traffic';
// A wake is a quiet aid behind the AIS symbols: thin and faded so the targets stay the focus, in
// the theme's AIS color so night-red stays in the red band. The opacity slider scales from this.
const TRAIL_OPACITY = 0.45;
const TRAIL_WIDTH = 1.5;
// Fetch only once the viewport has been still this long, so a pan or pinch does not spray requests.
const SETTLE_MS = 400;
// A still viewport refreshes the wakes on this cadence, which also paces retries after a failure.
// The plugin accumulates points at a one-minute default resolution, so fetching fresher buys
// nothing.
const REFETCH_MS = 30_000;
// Consecutive failed refetch cycles before frozen wakes clear (a few minutes of staleness).
const MAX_STALE_FETCHES = 4;

export interface AisTrailsOverlay extends OverlayModule {
  sync(ctx: OverlayContext): void;
}

// Faded recent-track wakes behind the AIS symbols, served by the tracks plugin
// (@signalk/tracks-plugin) or a v2 provider. Source discovery gates every fetch and
// render, so a stock server without the plugin pays one empty source and nothing else. The own
// vessel's context is excluded; Binnacle's track feature draws that line.
export function createAisTrailsOverlay(
  base: string,
  getToken: () => string | undefined,
  source: () => 'v1' | 'v2' | undefined,
  selfContext?: () => string | undefined,
): AisTrailsOverlay {
  let paint = mapThemePaint('day');
  // Starts true to match the layer-manager default; the register-time setVisible corrects it.
  let visible = true;
  let fetching = false;
  let generation = 0;
  let lastSource: ReturnType<typeof source>;
  let lastToken: string | undefined;
  function invalidate(): void {
    generation += 1;
    fetching = false;
    nextFetchAt = 0;
    fetchedBbox = undefined;
    failedFetches = 0;
  }
  let failedFetches = 0;
  let nextFetchAt = 0;
  let fetchedBbox: Bbox4 | undefined;
  let lastMoveAt = 0;
  let lastZoom: number | undefined;
  let lastLng: number | undefined;
  let lastLat: number | undefined;
  // Retain bounded positions so a corrected interior point changes the line
  // even when both endpoints and the number of positions stay the same.
  let rendered: AisTrail[] = [];

  function setData(ctx: OverlayContext, data: GeoJSON.FeatureCollection): void {
    setSourceData(ctx.map, SOURCE_ID, data);
  }

  function render(ctx: OverlayContext, trails: AisTrail[]): void {
    const self = selfContext?.();
    const shown = self ? trails.filter((trail) => trail.context !== self) : trails;
    if (
      shown.length === rendered.length &&
      shown.every(({ context, line }, i) => {
        const previous = rendered[i];
        return (
          context === previous.context &&
          line.length === previous.line.length &&
          line.every(([lng, lat], j) => lng === previous.line[j][0] && lat === previous.line[j][1])
        );
      })
    )
      return;
    rendered = shown;
    setData(
      ctx,
      featureCollection(
        shown.map(
          (trail): GeoJSON.Feature => ({
            type: 'Feature',
            geometry: antimeridianLineGeometry(trail.line),
            properties: { context: trail.context },
          }),
        ),
      ),
    );
  }

  function clearRendered(ctx: OverlayContext): void {
    if (!rendered.length) return;
    rendered = [];
    setData(ctx, emptyFeatureCollection());
  }

  function recordFailedFetch(ctx: OverlayContext): void {
    failedFetches += 1;
    if (failedFetches >= MAX_STALE_FETCHES) clearRendered(ctx);
  }

  return {
    id: 'ais-trails',
    title: 'AIS trails',
    description: 'The recent track each AIS vessel has left behind.',
    band: BAND,
    supportsOpacity: true,
    available: () => source() !== undefined,
    unavailableHint: 'AIS trails need a Signal K Tracks provider or the tracks plugin.',
    layerIds: [LAYER_ID],
    add(ctx) {
      // Reset so a reattach (a base-style swap recreates the emptied source) refetches and
      // repopulates instead of staying blank behind a stale signature.
      rendered = [];
      invalidate();
      lastZoom = undefined;
      lastLng = undefined;
      lastLat = undefined;
      ensureGeoJsonSource(ctx.map, SOURCE_ID);
      if (!ctx.map.getLayer(LAYER_ID)) {
        const layer: LineLayerSpecification = {
          id: LAYER_ID,
          type: 'line',
          source: SOURCE_ID,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-color': rgbaCss(paint.aisTarget),
            'line-width': TRAIL_WIDTH,
            'line-opacity': TRAIL_OPACITY,
          },
        };
        ctx.map.addLayer(layer, ctx.beforeIdFor(BAND));
      }
    },
    sync(ctx) {
      // Hidden pays nothing: no network fetch, no GeoJSON rebuild.
      if (!visible) return;
      const active = source();
      const token = getToken();
      if (active !== lastSource || token !== lastToken) {
        invalidate();
        clearRendered(ctx);
        lastSource = active;
        lastToken = token;
      }
      if (!active) return;
      const now = Date.now();
      const zoom = ctx.map.getZoom();
      const center = ctx.map.getCenter();
      if (zoom !== lastZoom || center.lng !== lastLng || center.lat !== lastLat) {
        lastZoom = zoom;
        lastLng = center.lng;
        lastLat = center.lat;
        lastMoveAt = now;
        return;
      }
      if (now - lastMoveAt < SETTLE_MS) return;
      if (fetching) return;
      const viewport: Bbox4 = lngLatBoundsToBbox4(ctx.map.getBounds());
      // Inside the last padded fetch and within the cadence: the shown wakes are current enough.
      // A viewport that left that area fetches as soon as it settles.
      if (now < nextFetchAt && fetchedBbox && bboxContains(fetchedBbox, viewport)) return;
      fetching = true;
      // Claim the cadence and the area up front, so a failed fetch backs off for a full interval
      // instead of retrying every frame (the notes cooldown pattern).
      nextFetchAt = now + REFETCH_MS;
      const fetchBbox = padBbox(viewport, VIEWPORT_FETCH_PAD_FRACTION);
      fetchedBbox = fetchBbox;
      const request = generation;
      const current = () => request === generation && token === getToken() && source() === active;
      void fetchAisTrails(base, token, fetchBbox, active)
        .then((trails) => {
          if (!current()) return;
          if (trails) {
            failedFetches = 0;
            render(ctx, trails);
            return;
          }
          // undefined is a transient failure or an absent plugin: keep the wakes already shown,
          // but not forever. Live targets keep advancing while frozen wakes silently age, so
          // after a few consecutive failed cycles (a couple of minutes) the wakes clear rather
          // than presenting hours-old history as recent.
          recordFailedFetch(ctx);
        })
        .catch(() => {
          if (current()) recordFailedFetch(ctx);
        })
        .finally(() => {
          if (request === generation) fetching = false;
        });
    },
    // Guarded on getLayer: a theme or opacity change can land before add() attaches the layer, and
    // setPaintProperty throws on a missing one. The LayerManager re-applies both once add() resolves.
    applyTheme(ctx, next) {
      paint = next;
      if (ctx.map.getLayer(LAYER_ID)) {
        ctx.map.setPaintProperty(LAYER_ID, 'line-color', rgbaCss(paint.aisTarget));
      }
    },
    setVisible(ctx, isVisible) {
      if (visible && !isVisible) {
        invalidate();
        clearRendered(ctx);
      }
      visible = isVisible;
      setLayersVisibility(ctx.map, [LAYER_ID], isVisible);
    },
    setOpacity(ctx, opacity) {
      if (ctx.map.getLayer(LAYER_ID)) {
        ctx.map.setPaintProperty(LAYER_ID, 'line-opacity', opacity * TRAIL_OPACITY);
      }
    },
    remove(ctx) {
      invalidate();
      removeLayersAndSources(ctx.map, [LAYER_ID], [SOURCE_ID]);
    },
  };
}
