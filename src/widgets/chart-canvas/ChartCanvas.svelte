<script lang="ts">
import type { Map as MapLibreMap } from 'maplibre-gl';
import { onDestroy, onMount } from 'svelte';
import type { AisTargets } from '$entities/ais';
import type { AnchorWatch } from '$entities/anchor';
import type { CollisionAssessment } from '$entities/collision';
import type { CourseGuidance } from '$entities/course';
import type { MeasureStore } from '$entities/measure';
import type { MobStore } from '$entities/mob';
import type { PersonalNotesStore } from '$entities/poi';
import type { RouteStore } from '$entities/route';
import type { SymbolsStore } from '$entities/symbols';
import type { TidesStore } from '$entities/tides';
import type { SavedTracksSource, TrackRecorder } from '$entities/track';
import type { UnitsStore } from '$entities/units';
import type { UserCharts } from '$entities/user-charts';
import type { OwnVessel } from '$entities/vessel';
import type { WaypointsStore } from '$entities/waypoint';
import { BOUNDARY_SOURCES, createBoundaryOverlay } from '$features/boundaries-overlay';
import { fetchCharts } from '$features/charts';
import {
  createInfrastructureOverlay,
  INFRASTRUCTURE_SOURCES,
} from '$features/infrastructure-overlay';
import { LayersView } from '$features/layers-panel';
import { COLLISION_OVERLAY_ID } from '$features/lookout';
import type { PpiLayer } from '$features/marine-radar';
import { MEASURE_OVERLAY_ID, type MeasureOverlay } from '$features/measure';
import { MOB_OVERLAY_ID } from '$features/mob';
import { createMpaOverlay, MPA_SOURCES } from '$features/mpa-overlays';
import {
  createNotesOverlay,
  type NotePoint,
  type NoteSelection,
  type PoiViewState,
} from '$features/notes';
import { buildOceanSources, createOceanOverlay } from '$features/ocean-conditions';
import type { RouteEditor } from '$features/route-edit';
import { createWorkingRouteOverlay, type WorkingRouteOverlay } from '$features/route-layer';
import { createSeamarkOverlay, SEAMARK_SOURCES } from '$features/seamark-overlay';
import type { TideStationSelectionEvent } from '$features/tides';
import type { TimeTravelController } from '$features/time-travel';
import { OWN_VESSEL_OVERLAY_ID } from '$features/vessel-layer';
import type { LatLon } from '$shared/geo';
import { createRetryableLazyUiLoader, lengthUnit } from '$shared/lib';
import {
  activeLayerHitCursor,
  type ChartViewStatusKind,
  CONTEXT_MENU_KEYSHORTCUTS,
  chartSourceId,
  chartViewCharts,
  chartViewStatus,
  createChartOverlay,
  createChartReadinessTracker,
  createMapTapRecognizer,
  createThemedMap,
  detectCompanion,
  type LayerManager,
  type LayerSettings,
  type MapPaintVariant,
  type MapTapEvent,
  mapThemePaint,
  proxiedSources,
  type ThemedMapHandle,
} from '$shared/map';
import { binnacleStorageKey } from '$shared/persistence';
import type { MapView, PersistedValue, TrackSettings } from '$shared/settings';
import type { HistoryProviders, SignalKStore } from '$shared/signalk';
import type { Theme } from '$shared/ui';
import { buildBathymetryOverlays } from './build-bathymetry-overlays';
import { buildMapCommands } from './build-commands';
import { buildDynamicOverlays } from './build-overlays';
import ChartContextMenu from './ChartContextMenu.svelte';
import ChartStatusBadge from './ChartStatusBadge.svelte';
import type { MapCommands, UserChartRegistrar } from './commands';
import { CRITICAL_OVERLAY_IDS } from './critical-overlays';
import VesselOffScreenIndicator from './VesselOffScreenIndicator.svelte';

const loadRouteEditorModule = createRetryableLazyUiLoader(() => import('$features/route-edit'));

interface Props {
  store: SignalKStore;
  // The Signal K server origin, resolved once by the host and passed down rather than re-read from
  // window.location here, so the widget stays testable without a real location.
  origin: string;
  vessel: OwnVessel;
  aisTargets: AisTargets;
  selectedAisId?: string;
  onAisSelect?: (id: string) => void;
  // A waypoint marker tapped on the chart, by resource id.
  onWaypointSelect?: (id: string) => void;
  // The anchor watch, drawn as the swing circle, rode line, and draggable drop-point marker.
  anchor: AnchorWatch;
  // The man-overboard mark, pinned with the collision ring so nothing can hide it.
  mob: MobStore;
  // The measure tool; while armed, chart taps append measurement points.
  measure: MeasureStore;
  collision: CollisionAssessment;
  // Active-navigation guidance, drawn as the vessel-to-destination course line and destination
  // marker so a single-point "go to here" and an active route's current leg show on the chart.
  guidance: CourseGuidance;
  recorder: TrackRecorder;
  // The route store, drawn by the route overlay and edited on the chart via Terra Draw.
  routeStore: RouteStore;
  // The tides store, drawn as nearest-station markers and fed by the tides loader in App.
  tides: TidesStore;
  // Signal K region resources (exclusion and no-anchor zones), a reference chart layer.
  regionZones: import('$features/regions-overlay').RegionZonesStore;
  // The display-unit preference, threaded into the overlays that label distances and heights.
  units: UnitsStore;
  // Standard server waypoints, drawn as named markers in the routes band.
  waypoints: WaypointsStore;
  // Provided chart symbols (signalk-symbol-manager), empty on a stock server.
  symbols?: SymbolsStore;
  // The active theme, so the on-chart route editor restyles its draw layers per theme.
  theme: Theme;
  // The bright-sun variant, so the base map's first frame already wears the current palette.
  paintVariant?: MapPaintVariant;
  trackSettings: PersistedValue<TrackSettings>;
  // Saved tracks to draw, pulled each frame so show/hide and edits reflect without a remount.
  savedTracks?: SavedTracksSource;
  // The user's imported charts, so a server chart that is also a local user chart (a URL chart this
  // device synced to the server) is registered once, from the local descriptor, not twice.
  userCharts?: UserCharts;
  // The Chart Locker tile base, resolved by the app against real credentials and read as a getter
  // so the raster overlays route through the boat's shared cache. The mount-time probe below runs
  // before auth resolves, so its answer alone would strand a secured install on direct upstream
  // URLs for the whole session, which is the offline goal quietly lost.
  companionTiles?: () => string | null;
  chartsToken?: string;
  // The view to open at, restored from the last visit; defaults to a world view.
  initialView?: MapView;
  // Saved per-layer visibility and opacity, and a sink for changes to persist.
  savedLayers?: LayerSettings;
  onLayersChange?: (settings: LayerSettings) => void;
  // Saved bottom-to-top order of non-pinned layers, and a sink for reorder changes.
  savedOrder?: string[];
  onOrderChange?: (order: string[]) => void;
  onReady?: (view: LayersView) => void;
  onMapReady?: (recolor: (theme: Theme, variant?: MapPaintVariant) => void) => void;
  onCommandsReady?: (commands: MapCommands) => void;
  onUserChartsReady?: (registrar: UserChartRegistrar) => void;
  onServerChartsReady?: (retry: () => void) => void;
  onServerChartsStatus?: (status: 'loading' | 'ready' | 'partial' | 'error') => void;
  // Opens Layers and charts in chart mode: the ambient chart-trust badge's recovery route.
  onOpenChartLayers?: () => void;
  // The host has a banner or safety strip where the first-run hint sits; the hint waits, without
  // being dismissed, until they clear.
  hintSuppressed?: boolean;
  // Critical navigation overlays failed to mount. The host surfaces this instead of leaving a
  // navigator with an apparently healthy chart that is missing the vessel or a safety mark.
  onCriticalOverlayError?: (overlayIds: string[]) => void;
  onViewChange?: (view: MapView) => void;
  onNoteSelect?: (selection: NoteSelection | undefined) => void;
  // Confirmed personal-note writes merged over the provider snapshot until refresh catches up.
  personalNotes: PersonalNotesStore;
  onTideStationSelect?: (selection: TideStationSelectionEvent) => void;
  // The on-screen POI set, forwarded from the notes overlay to the POI search.
  onNotes?: (notes: NotePoint[]) => void;
  onPoiStatus?: (state: PoiViewState) => void;
  // Fired when the user pans the map by hand (a drag), so a follow lock can release.
  onUserPan?: () => void;
  // Set a single "go to here" destination at a chart point the user long-pressed or right-clicked.
  onGoToHere?: (position: LatLon) => void;
  // Open the routes panel and start a new route in drawing mode, from the chart context menu.
  onStartRoute?: (position: LatLon) => void;
  // Drop a standard waypoint at a long-pressed chart position; a refused save surfaces in the
  // Waypoints panel (write access is unknowable client-side).
  onDropWaypoint?: (position: LatLon) => void;
  // Open the personal-note editor at a long-pressed chart position.
  onAddNote?: (position: LatLon) => void;
  // Arm the measure tool seeded with the long-pressed chart position as its first point.
  onMeasureFrom?: (position: LatLon) => void;
  // The lazily-imported route editor chunk failed to load, so the app can surface it.
  onRouteEditorError?: () => void;
  // Whether the server runs the tracks plugin, read per tick so trails light up when known.
  aisTrailsSource?: () => 'v1' | 'v2' | undefined;
  // Connectivity, so the notes overlay can serve expired cached POIs while offline instead of
  // blanking them at TTL expiry.
  isOnline?: () => boolean;
  // The known history providers, for the 24 h track history overlay; undefined gates its fetches.
  historyProviders?: () => HistoryProviders | undefined;
  // The time-travel controller drives its own synchronized track and marker. Dynamic overlays read
  // its active state to dim the live vessel and hide the separate 24-hour history layer transiently.
  timeTravel: TimeTravelController;
  // Commit a drag-to-adjust of the anchor marker (the app PUTs it server-side or moves it locally).
  onAnchorMoved?: (position: LatLon) => void;
  // The marine radar echo layer, built by its controller in the host and woven into the overlay stack.
  marineRadarLayer?: PpiLayer;
  // The raw MapLibre map instance, handed up once after load for features that need direct map access
  // (for example, a Terra Draw tool that is not part of the route editor).
  onMapInstance?: (map: MapLibreMap) => void;
  // Fired when the map handle is destroyed, so the host can clear any reference it holds (for
  // example, clearing mapInstance so the regions panel never mounts Terra Draw against a stale map).
  onMapDestroyed?: () => void;
}

const {
  store,
  origin,
  vessel,
  aisTargets,
  selectedAisId,
  onAisSelect,
  onWaypointSelect,
  anchor,
  mob,
  measure,
  units,
  waypoints,
  symbols,
  collision,
  guidance,
  recorder,
  routeStore,
  tides,
  regionZones,
  theme,
  paintVariant = 'standard',
  trackSettings,
  savedTracks,
  userCharts,
  companionTiles,
  chartsToken,
  initialView,
  savedLayers,
  onLayersChange,
  savedOrder,
  onOrderChange,
  onReady,
  onMapReady,
  onCommandsReady,
  onUserChartsReady,
  onServerChartsReady,
  onServerChartsStatus,
  onOpenChartLayers,
  hintSuppressed = false,
  onCriticalOverlayError,
  onViewChange,
  onNoteSelect,
  onTideStationSelect,
  onNotes,
  onPoiStatus,
  onUserPan,
  onGoToHere,
  onStartRoute,
  onDropWaypoint,
  onAddNote,
  onMeasureFrom,
  onRouteEditorError,
  aisTrailsSource,
  isOnline,
  historyProviders,
  timeTravel,
  onAnchorMoved,
  marineRadarLayer,
  onMapInstance,
  onMapDestroyed,
  personalNotes,
}: Props = $props();

let container: HTMLDivElement;
let mapHandle: ThemedMapHandle | undefined;
// True from mount until the companion probe and map construction settle, so the surface says
// "Loading chart…" instead of sitting blank through the bounded Chart Locker probe. The
// cannot-start notice (WebGL2, style failure) replaces it on the failure paths.
let chartBooting = $state(true);

// The ambient chart-trust inputs: the offline-fallback base flag, the chart endpoint state, the
// view, and a counter bumped whenever the layer set or visibility changes so the badge recomputes
// from the manager's non-reactive snapshot.
let baseStyleFallback = $state(false);
let chartsLoadStateLocal = $state<'loading' | 'ready' | 'partial' | 'error'>('loading');

// One emitter for the server-chart load state, so the upward callback, the local badge input, and
// the layer-set revision can never disagree.
function emitChartsStatus(status: 'loading' | 'ready' | 'partial' | 'error'): void {
  chartsLoadStateLocal = status;
  layersRevision += 1;
  onServerChartsStatus?.(status);
}
let viewSnapshot = $state<{ center: LatLon; zoom: number } | undefined>();
let layersRevision = $state(0);
let managerRef = $state<LayerManager | undefined>();
let chartReadiness: ReturnType<typeof createChartReadinessTracker> | undefined;
const chartStatus = $derived.by<ChartViewStatusKind>(() => {
  void layersRevision;
  return chartViewStatus({
    baseStyleFallback,
    chartsLoadState: chartsLoadStateLocal,
    charts: chartViewCharts(managerRef?.layers() ?? [], chartReadiness?.getState),
    center: viewSnapshot?.center,
    zoom: viewSnapshot?.zoom,
  });
});
// onMount now awaits companion detection before building the map; this guards against the component
// unmounting during that await, which would otherwise build a map onDestroy never tears down.
let destroyed = false;
let routeEditor: RouteEditor | undefined;
// Stays true through MapLibre dispatch and the shared queued marker-hit routing for a radar placement
// tap. The general map listener runs before layer delegates, and the final or failed placement tap
// may stop editing immediately, so the live chartEditing flag alone cannot gate those later hits.
let radarPlacementDispatch = false;
// Measure, route editing, and radar placement each own chart taps. One shared live predicate gates
// marker, label, and cluster delegates so a single gesture cannot also select another chart feature.
const markerInteractionsAllowed = (): boolean =>
  !measure.active &&
  !routeStore.working &&
  !radarPlacementDispatch &&
  !marineRadarLayer?.chartEditing();
// The registered Measure overlay also owns its generous vertex hit surface and deliberate drag
// lifecycle. The chart click dispatcher consults it before deciding that a tap adds a new point.
let measureOverlay: MeasureOverlay | undefined;
// The unmanaged overlay that draws the working route's dots, labels, and cross-highlight. Like the
// editor, ChartCanvas owns its lifecycle (add, tick, recolor, raise) rather than the layer manager.
let workingRouteOverlay: WorkingRouteOverlay | undefined;
// Bumped on every start and stop so a route edit canceled before the lazily-loaded editor resolves
// does not start on a route that is no longer current.
let editGeneration = 0;
// Captured from onLoad so the units effect below can reach
// map.setGlobalStateProperty once the map exists. $state so the effect re-runs once it is assigned.
let mapRef = $state<MapLibreMap | undefined>();
// Available as soon as MapLibre creates its canvas. Chart tools can be armed before the base style
// loads, so their cursor must not depend on the later onLoad callback that initializes overlays.
let cursorMapRef = $state<MapLibreMap | undefined>();
// Captured from onLoad alongside mapRef, so the off-screen vessel indicator can reuse the exact
// same centerOnVessel behavior as the menu's Center action, rather than duplicating its fly-to math.
let commandsRef = $state<MapCommands | undefined>();
// The open "go to here" menu, anchored at the press point in chart pixels with the chart size
// captured for edge clamping, or undefined when closed.
let chartMenu = $state<
  { x: number; y: number; lat: number; lon: number; width: number; height: number } | undefined
>();
const CONTEXT_HINT_KEY = binnacleStorageKey('chartActionsHint');
let showContextHint = $state(false);
// The touch hint below is shown to coarse pointers only, and a right click advertises itself to
// mouse users, so the keyboard path (installContextMenu's Shift+F10 and Context Menu key, which
// opens the menu at the center of the view) had nothing naming it. The canvas carries it as a
// declared shortcut for assistive technology and as a tooltip.
const CHART_ACTIONS_TITLE =
  'Press Shift+F10 or the Context Menu key for chart actions at the center of the view.';

function dismissContextHint(): void {
  showContextHint = false;
  try {
    localStorage.setItem(CONTEXT_HINT_KEY, 'seen');
  } catch {
    // The hint remains session-only when local storage is unavailable.
  }
}

// Restyle the on-chart route editor and the working-route overlay whenever the theme changes (the
// saved-route overlay recolors through the layer manager; these two unmanaged pieces are restyled
// here). theme is a prop, so this effect tracks it in component scope.
$effect(() => {
  routeEditor?.setTheme(theme);
  workingRouteOverlay?.setTheme(theme);
});

// Seascape's contour and sounding labels switch between metric and imperial via MapLibre's
// global-state rather than rebuilding filters or paint, so this only needs to push the current
// mode whenever it changes; units is a prop backed by reactive state, so this effect tracks it.
// setGlobalStateProperty is the Map-level API (setGlobalState is an internal Style method, not
// exposed on Map).
$effect(() => {
  const map = mapRef;
  if (!map) return;
  map.setGlobalStateProperty('unit', lengthUnit(units.mode));
});

// A crosshair makes the chart's temporary tap mode visible. Deliberate move mode switches to a move
// cursor, and route exclusion is still checked defensively in case external state changes overlap.
$effect(() => {
  const map = cursorMapRef;
  if (!map) return;
  const radarEditing = marineRadarLayer?.chartEditing() === true;
  const routeEditing = routeStore.working !== undefined;
  if (!measure.active && !routeEditing && !radarEditing) return;
  const canvas = map.getCanvas();
  const prior = canvas.style.cursor;
  // Move only for an armed measure drag; every other tap mode is a crosshair, radar editing
  // included, which is why radar wins over an armed move rather than the other way around.
  const cursor = !radarEditing && measure.moveArmed ? 'move' : 'crosshair';
  canvas.style.cursor = cursor;
  return () => {
    if (canvas.style.cursor === cursor) {
      canvas.style.cursor = activeLayerHitCursor(canvas) ?? (prior === 'pointer' ? '' : prior);
    }
  };
});

// Activating a menu item from the keyboard unmounts the focused row, which strands focus on the
// body. Hand it back to the chart canvas so the next keystroke still reaches the map. The body
// check is what keeps a pointer dismissal from moving focus at all.
let menuOpen = false;
$effect(() => {
  const open = chartMenu !== undefined;
  const justClosed = menuOpen && !open;
  menuOpen = open;
  if (!justClosed || document.activeElement !== document.body) return;
  // The handle has no map when the WebGL2 probe refused to start one, the cannot-start path.
  const map = mapHandle?.map;
  if (map) map.getCanvas().focus({ preventScroll: true });
});

onMount(async () => {
  try {
    showContextHint =
      window.matchMedia('(pointer: coarse)').matches &&
      localStorage.getItem(CONTEXT_HINT_KEY) !== 'seen';
  } catch {
    showContextHint = window.matchMedia('(pointer: coarse)').matches;
  }
  // Detect Chart Locker before the map is built: the basemap style URL is read
  // synchronously at map construction, so detection must precede it. The same result routes the
  // raster overlays in onLoad below, so it is detected once here.
  const companionBase = await detectCompanion(origin, chartsToken);
  if (destroyed) return; // unmounted during the probe; do not build a map nothing will tear down
  // The probe settled: either the map constructs now (its canvas replaces the loading note within
  // this task) or the cannot-start notice explains why. Neither leaves a blank surface.
  chartBooting = false;
  // createThemedMap defaults to the world view ([0, 30], zoom 2) when no saved view is passed.
  mapHandle = createThemedMap({
    container,
    accessibleName: 'Navigation chart',
    basePaint: () => mapThemePaint(theme, paintVariant),
    companionBase,
    getToken: () => chartsToken,
    view: initialView,
    managerOptions: {
      saved: savedLayers,
      onChange: (settings) => {
        // The chart-trust badge recomputes from the manager's non-reactive snapshot on any
        // visibility or registration change.
        layersRevision += 1;
        onLayersChange?.(settings);
      },
      savedOrder,
      onOrderChange,
      // The own vessel, an active MOB mark, and active collision alarms stay pinned on top so a
      // chart or traffic can never hide them; bottom to top, collision, then the MOB mark, then
      // the vessel itself.
      pinned: [COLLISION_OVERLAY_ID, MOB_OVERLAY_ID, OWN_VESSEL_OVERLAY_ID],
    },
    onView: (view) => {
      viewSnapshot = { center: { latitude: view.lat, longitude: view.lon }, zoom: view.zoom };
      onViewChange?.(view);
    },
    onBaseStyleFallback: () => {
      baseStyleFallback = true;
    },
    onUserPan: () => onUserPan?.(),
    onContextMenu: (point) => {
      // No context menu at all while drawing or editing a route, or while the measure tool is armed
      // (this suppresses every item, not just "Go to here"): Terra Draw and the measure tool own the
      // chart taps then.
      if (!onGoToHere || routeStore.working || measure.active || marineRadarLayer?.chartEditing()) {
        return;
      }
      dismissContextHint();
      chartMenu = {
        x: point.x,
        y: point.y,
        lat: point.lat,
        lon: point.lng,
        width: container.clientWidth,
        height: container.clientHeight,
      };
    },
    onLoad: async ({ map, ctx, manager: mgr, recolor, isDestroyed, runTick }) => {
      chartReadiness = createChartReadinessTracker(map, () => {
        layersRevision += 1;
      });
      // Chart tools can be opened while optional overlays are still registering. Expose the loaded
      // map immediately so their cursor and keyboard feedback do not wait on unrelated providers.
      mapRef = map;
      managerRef = mgr;
      // Seed the chart-trust view before the first camera move reports through onView.
      viewSnapshot = {
        center: { latitude: map.getCenter().lat, longitude: map.getCenter().lng },
        zoom: map.getZoom(),
      };
      // Seed the unit global-state before registerAll below adds Seascape's vector layers, so their
      // global-state-driven filters and text-fields never evaluate against an unset value; the
      // units effect (mapRef-gated, further down) keeps it live after this initial seed.
      map.setGlobalStateProperty('unit', lengthUnit(units.mode));
      // A pan or zoom moves the chart out from under the menu's pixel anchor, so dismiss it on move.
      // Only on a move the user drove: MapLibre sets originalEvent for handler-driven moves (drag,
      // wheel, keyboard, the zoom control) and leaves it unset for a programmatic camera call, and
      // follow mode recenters on every fix, which would otherwise close the menu within one fix.
      map.on('movestart', (e) => {
        if (e.originalEvent) chartMenu = undefined;
      });
      // One mouse-or-touch tap handler gives the active chart tool one outcome per gesture. Measure
      // resolves a generous vertex hit before an empty-water add, and it suppresses the trailing
      // event that follows a completed drag.
      const handleChartTap = (e: MapTapEvent): void => {
        if (marineRadarLayer?.chartEditing()) {
          radarPlacementDispatch = true;
          queueMicrotask(() => {
            // Delegated handlers have already checked this gate during the MapLibre event. Release
            // it before Svelte restores the cursor after a final placement point.
            radarPlacementDispatch = false;
          });
          if (
            marineRadarLayer.handleChartPoint({
              latitude: e.lngLat.lat,
              longitude: e.lngLat.lng,
            })
          ) {
            return;
          }
        }
        if (measure.active && !routeStore.working) {
          if (measureOverlay?.consumeTrailingClick()) return;
          const vertexId = measureOverlay?.hitTestVertex(e.point);
          if (vertexId && measure.select(vertexId)) return;
          const position = {
            latitude: e.lngLat.lat,
            longitude: e.lngLat.lng,
          };
          if (measure.moveArmed) measure.commitMove(position);
          else measure.add(position);
          return;
        }
        // While a working route is up, a tap on a waypoint dot lights it and the legs it joins; a
        // tap on empty water clears the highlight. Terra Draw still owns the tap for selecting and
        // dragging the vertex underneath, so this only drives the cross-highlight. A generous box
        // makes a small dot tappable with a glove.
        if (routeStore.working) {
          const index = workingRouteOverlay?.hitTestWaypoint(e.point);
          if (index !== undefined) routeStore.setHighlight({ kind: 'waypoint', index });
          else routeStore.clearHighlight();
        }
      };
      const chartTap = createMapTapRecognizer((event) => {
        if (event.type === 'touchend') {
          // The Measure drag listener is registered after this map-wide listener. Let its touchend
          // finish first so a completed drag can suppress this tap instead of adding another point.
          queueMicrotask(() => {
            if (!isDestroyed()) handleChartTap(event);
          });
          return;
        }
        handleChartTap(event);
      });
      map.on('click', chartTap.click);
      map.on('touchstart', chartTap.touchstart);
      map.on('touchmove', chartTap.touchmove);
      map.on('touchend', chartTap.touchend);
      map.on('touchcancel', chartTap.cancel);
      // Build every overlay, then register the whole stack in one batch so the layer order is
      // applied once instead of restacking after each. The inter-band order comes from Z_ORDER (own
      // vessel and collision pinned on top, then the navigator's routes and track, then AIS and the
      // safety overlays, the ocean fields, and the charts at the base); the order below sets only the
      // order within a band.
      const notesOverlay = createNotesOverlay(
        origin,
        () => chartsToken,
        (selection) => {
          if (markerInteractionsAllowed()) onNoteSelect?.(selection);
        },
        symbols,
        {
          isOnline: isOnline ?? (() => true),
          interactionsAllowed: markerInteractionsAllowed,
          onNotes,
          onStatus: onPoiStatus,
          personalNotes,
        },
      );
      // One list feeds both registration and the per-frame tick, so the two cannot drift. The order
      // sets z within each band (tides under the safety overlays, the own vessel on top).
      const dynamicOverlays = buildDynamicOverlays({
        origin,
        getToken: () => chartsToken,
        store,
        vessel,
        aisTargets,
        selectedAisId: () => selectedAisId,
        onAisSelect: (id) => {
          if (markerInteractionsAllowed()) onAisSelect?.(id);
        },
        onWaypointSelect: (id) => {
          if (markerInteractionsAllowed()) onWaypointSelect?.(id);
        },
        anchor,
        mob,
        measure,
        collision,
        regionZones,
        guidance,
        recorder,
        routeStore,
        tides,
        onTideStationSelect: (selection) => {
          if (markerInteractionsAllowed()) onTideStationSelect?.(selection);
        },
        interactionsAllowed: markerInteractionsAllowed,
        units,
        waypoints,
        symbols,
        trackSettings,
        savedTracks,
        notesOverlay,
        onAnchorMoved,
        aisTrailsSource: aisTrailsSource ?? (() => undefined),
        historyProviders: historyProviders ?? (() => undefined),
        timeTravel,
        marineRadarLayer,
      });
      measureOverlay = dynamicOverlays.find(
        (overlay): overlay is MeasureOverlay => overlay.id === MEASURE_OVERLAY_ID,
      );
      const criticalOverlays = dynamicOverlays.filter((overlay) =>
        CRITICAL_OVERLAY_IDS.includes(overlay.id),
      );
      let criticalFailureIds: string[] = [];
      const reportCriticalFailures = (): void => {
        onCriticalOverlayError?.([...criticalFailureIds]);
      };
      const onOverlaySyncStatus = (id: string | undefined, error: unknown | undefined): void => {
        if (!id || !CRITICAL_OVERLAY_IDS.includes(id)) return;
        if (error === undefined)
          criticalFailureIds = criticalFailureIds.filter((value) => value !== id);
        else if (!criticalFailureIds.includes(id)) criticalFailureIds.push(id);
        reportCriticalFailures();
      };
      const supportingOverlays = dynamicOverlays.filter(
        (overlay) => !CRITICAL_OVERLAY_IDS.includes(overlay.id),
      );
      const criticalResults = await mgr.registerBatch(criticalOverlays);
      if (isDestroyed()) return;
      const criticalFailures = criticalResults.filter((result) => result.status === 'failed');
      for (const failure of criticalFailures) {
        if (!criticalFailureIds.includes(failure.id)) criticalFailureIds.push(failure.id);
      }
      for (const result of criticalResults) {
        if (result.status === 'failed') {
          console.warn(`Could not register overlay "${result.id}".`, result.error);
        }
      }
      reportCriticalFailures();
      if (isDestroyed()) return;
      // Start live vessel, course, collision, MOB, anchor, and route synchronization immediately.
      // Optional overlays and remote providers can take longer to register and must not hold it up.
      const registeredDynamicIds = criticalResults
        .filter((result) => result.status === 'registered')
        .map((result) => result.id);
      runTick(
        criticalOverlays.filter((overlay) => registeredDynamicIds.includes(overlay.id)),
        onOverlaySyncStatus,
      );
      if (isDestroyed()) return;

      const supportingResults = await mgr.registerBatch(supportingOverlays);
      if (isDestroyed()) return;
      for (const result of supportingResults) {
        if (result.status === 'registered') registeredDynamicIds.push(result.id);
        else console.warn(`Could not register overlay "${result.id}".`, result.error);
      }
      // Expand the live set before any optional remote provider registration begins.
      runTick(
        dynamicOverlays.filter((overlay) => registeredDynamicIds.includes(overlay.id)),
        onOverlaySyncStatus,
      );
      if (isDestroyed()) return;

      // Route the remote raster overlays through the Chart Locker tile proxy when it is installed,
      // so the boat shares one cache and works offline. When it is absent, the sources keep their direct
      // upstream URLs (a standalone install is unchanged). The NASA GIBS ocean fields stay direct: they
      // are date-dynamic and not yet in the companion allowlist.
      // The bathymetry band (Seascape's DEM pair, the existing STREAMING_CHART_SOURCES rasters, and
      // Seascape's vector pair, in that registration order) is built by buildBathymetryOverlays; see
      // its own comment for why that relative order is load-bearing.
      // Read at registration time, not at mount: the mount probe below runs before credentials
      // exist, so on a secured server it is a 403 that reads as "no companion". The app re-probes
      // once auth resolves, and this is the latest answer available by the time tiles are routed.
      // It falls back to the mount probe so a standalone install is unchanged.
      const tileBase = companionTiles?.() ?? companionBase;
      // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local async accumulator
      const serverChartIds = new Set<string>();
      const providerResults = await mgr.registerBatch([
        ...buildBathymetryOverlays({ companionBase: tileBase }),
        ...buildOceanSources().map((source) => createOceanOverlay(source)),
        // Within the safety band, registration order is z, so the seamark navigation aids draw over
        // the reference area fills and boundary lines beneath them.
        ...proxiedSources(BOUNDARY_SOURCES, tileBase).map((source) =>
          createBoundaryOverlay(source),
        ),
        ...proxiedSources(INFRASTRUCTURE_SOURCES, tileBase).map((source) =>
          createInfrastructureOverlay(source),
        ),
        ...proxiedSources(MPA_SOURCES, tileBase).map((source) => createMpaOverlay(source)),
        ...proxiedSources(SEAMARK_SOURCES, tileBase).map((source) => createSeamarkOverlay(source)),
      ]);
      if (isDestroyed()) return;
      for (const result of providerResults) {
        if (result.status === 'failed') {
          console.warn(`Could not register overlay "${result.id}".`, result.error);
        }
      }
      if (isDestroyed()) return;

      // The Terra Draw route editor draws into its own layers anchored in the routes band. It writes
      // edits back into the working route, which the panel reads for its live distance and count.
      // Loaded on first use, not at startup: Terra Draw and its adapter are a few hundred kB that
      // route editing alone needs, so deferring them cuts cold-load parse on Pi-class clients.
      const editorBeforeId = ctx.beforeIdFor('routes');
      let editorLoading: Promise<RouteEditor | undefined> | undefined;
      const loadRouteEditor = (): Promise<RouteEditor | undefined> => {
        editorLoading ??= loadRouteEditorModule()
          .then(({ createRouteEditor }) => {
            if (isDestroyed()) return undefined;
            routeEditor = createRouteEditor({
              map,
              beforeId: editorBeforeId,
              theme,
              snapTargets: () => waypoints.waypoints,
              onChange: (waypoints) => {
                const working = routeStore.working;
                if (working) routeStore.setWorking({ ...working, waypoints });
              },
            });
            return routeEditor;
          })
          .catch((error) => {
            // A chunk-load failure (offline, a cache miss over a flaky link) must not leave a
            // permanently rejected memoized promise that kills route editing for the session;
            // clear it so a later attempt re-imports, and surface the failure.
            console.error('Route editor failed to load', error);
            editorLoading = undefined;
            if (!isDestroyed()) onRouteEditorError?.();
            return undefined;
          });
        return editorLoading;
      };

      const view = new LayersView(mgr);
      view.refresh();
      onReady?.(view);
      if (isDestroyed()) return;

      let serverChartsGeneration = 0;
      let serverChartsQueue = Promise.resolve();

      async function loadServerCharts(generation: number): Promise<void> {
        const next = await fetchCharts(origin, chartsToken);
        if (isDestroyed() || generation !== serverChartsGeneration) return;
        if (next === undefined) {
          emitChartsStatus('error');
          return;
        }
        // A URL chart synced by this device can also be returned by the server. Keep the local,
        // manageable descriptor and omit its duplicate server entry.
        const localIds = new Set((userCharts?.sources ?? []).map((source) => source.id));
        const wanted = next.filter((chart) => !localIds.has(chart.identifier));
        for (const id of serverChartIds) mgr.unregister(chartSourceId(id));
        serverChartIds.clear();
        const results = await mgr.registerBatch(
          wanted.map((chart) => createChartOverlay(chart, origin, 'basemap', () => chartsToken)),
        );
        if (isDestroyed()) return;
        if (generation !== serverChartsGeneration) {
          // A newer refresh can be queued while this async batch installs. These ids were never
          // admitted to serverChartIds, so remove the completed batch directly before yielding to
          // the newer generation or it would leave stale overlays and duplicate registrations.
          for (const result of results) {
            if (result.status === 'registered') mgr.unregister(result.id);
          }
          view.refresh();
          return;
        }
        for (const result of results) {
          const chart = wanted.find(
            (candidate) => chartSourceId(candidate.identifier) === result.id,
          );
          if (result.status === 'registered' && chart) serverChartIds.add(chart.identifier);
          if (result.status === 'failed') {
            console.warn(
              `Could not register server chart "${chart?.identifier ?? result.id}".`,
              result.error,
            );
          }
        }
        view.refresh();
        emitChartsStatus(
          results.some((result) => result.status === 'failed') ? 'partial' : 'ready',
        );
      }

      function retryServerCharts(): Promise<void> {
        if (isDestroyed()) return Promise.resolve();
        const generation = ++serverChartsGeneration;
        emitChartsStatus('loading');
        if (isDestroyed()) return Promise.resolve();
        serverChartsQueue = serverChartsQueue
          .catch(() => undefined)
          .then(() => loadServerCharts(generation))
          .catch((error) => {
            if (!isDestroyed() && generation === serverChartsGeneration) {
              console.warn('Could not refresh server charts.', error);
              emitChartsStatus('error');
            }
          });
        return serverChartsQueue;
      }

      onServerChartsReady?.(() => void retryServerCharts());
      if (isDestroyed()) return;
      // Safety and vessel overlays are already live before optional chart discovery starts. A slow
      // or unavailable charts endpoint therefore cannot postpone navigation rendering or map tools.
      void retryServerCharts();

      const userChartRegistrar: UserChartRegistrar = {
        register: async (chart) => {
          if (isDestroyed()) return;
          try {
            await mgr.register(
              createChartOverlay(chart, origin, 'bathymetry', () => chartsToken, {
                source: 'user',
              }),
            );
          } catch (error) {
            if (isDestroyed()) return;
            throw error;
          }
          if (isDestroyed()) return;
          view.refresh();
        },
        replace: async (chart) => {
          if (isDestroyed()) return;
          try {
            await mgr.replace(
              createChartOverlay(chart, origin, 'bathymetry', () => chartsToken, {
                source: 'user',
              }),
            );
          } catch (error) {
            if (isDestroyed()) return;
            throw error;
          }
          if (isDestroyed()) return;
          view.refresh();
        },
        unregister: (identifier) => {
          if (isDestroyed()) return;
          mgr.unregister(chartSourceId(identifier));
          view.refresh();
        },
      };
      onUserChartsReady?.(userChartRegistrar);
      if (isDestroyed()) return;

      onMapReady?.(recolor);
      if (isDestroyed()) return;

      const commands = buildMapCommands({
        map,
        ctx,
        view,
        manager: mgr,
        vessel,
        routeStore,
        notesOverlay,
        loadRouteEditor,
        getWorkingRouteOverlay: () => workingRouteOverlay,
        getRouteEditor: () => routeEditor,
        nextEditGeneration: () => ++editGeneration,
        cancelEditGeneration: () => {
          editGeneration += 1;
        },
        currentEditGeneration: () => editGeneration,
      });
      commandsRef = commands;
      onCommandsReady?.(commands);
      if (isDestroyed()) return;
      onMapInstance?.(map);
      if (isDestroyed()) return;

      // The working-route overlay rides the same tick but is not registered with the manager (it is
      // not a user-toggleable layer); its editVersion dirty-check gates its work. The initial theme
      // colors it up front so it does not flash the day palette before the theme effect runs.
      workingRouteOverlay = createWorkingRouteOverlay(routeStore, theme);
      workingRouteOverlay.add(ctx);
      runTick(
        [
          ...dynamicOverlays.filter((overlay) => registeredDynamicIds.includes(overlay.id)),
          workingRouteOverlay,
        ],
        onOverlaySyncStatus,
      );
    },
  });
  const map = mapHandle.map;
  cursorMapRef = map;
  if (map && onGoToHere) {
    // The shared bootstrap names this canvas "Navigation chart"; this adds the shortcut and the
    // visible hover title without changing that accessible name.
    const canvas = map.getCanvas();
    canvas.setAttribute('aria-keyshortcuts', CONTEXT_MENU_KEYSHORTCUTS);
    canvas.title = CHART_ACTIONS_TITLE;
  }
});

onDestroy(() => {
  // Stop the route editor before the map is removed so Terra Draw deregisters its adapter and
  // layers in the right order (start -> stop, before map.remove()); the guard makes it a no-op when
  // editing never started. Then tear the map down.
  destroyed = true;
  chartReadiness?.destroy();
  measureOverlay?.cancelInteraction();
  measureOverlay = undefined;
  routeEditor?.stop();
  mapHandle?.destroy();
  onMapDestroyed?.();
});
</script>

<div class="chart-canvas" bind:this={container}>
  {#if chartBooting}
    <!-- The rest of the shell stays interactive; only the chart surface itself explains that it
         is starting rather than sitting blank through the companion probe. -->
    <div class="chart-booting" role="status">Loading chart…</div>
  {/if}
  {#if showContextHint && !hintSuppressed}
    <div class="context-hint popover-card action-note" role="status">
      <span>Press and hold the chart for actions.</span>
      <button type="button" class="btn btn-ghost" onclick={dismissContextHint}>Got it</button>
    </div>
  {/if}
  {#if mapRef}
    <VesselOffScreenIndicator
      map={mapRef}
      position={vessel.position}
      positionStale={vessel.positionStale}
      onCenter={() => commandsRef?.centerOnVessel()}
    />
    <ChartStatusBadge status={chartStatus} onOpenLayers={() => onOpenChartLayers?.()} />
  {/if}
  {#if chartMenu}
    {@const menu = chartMenu}
    <ChartContextMenu
      x={menu.x}
      y={menu.y}
      width={menu.width}
      height={menu.height}
      onGoToHere={() => {
        onGoToHere?.({ latitude: menu.lat, longitude: menu.lon });
        chartMenu = undefined;
      }}
      onStartRoute={() => {
        onStartRoute?.({ latitude: menu.lat, longitude: menu.lon });
        chartMenu = undefined;
      }}
      onDropWaypoint={onDropWaypoint
        ? () => {
            onDropWaypoint({ latitude: menu.lat, longitude: menu.lon });
            chartMenu = undefined;
          }
        : undefined}
      onAddNote={onAddNote
        ? () => {
            onAddNote({ latitude: menu.lat, longitude: menu.lon });
            chartMenu = undefined;
          }
        : undefined}
      onMeasureFrom={onMeasureFrom
        ? () => {
            onMeasureFrom({ latitude: menu.lat, longitude: menu.lon });
            chartMenu = undefined;
          }
        : undefined}
      onClose={() => {
        chartMenu = undefined;
      }}
    />
  {/if}
</div>

<style>
.chart-canvas {
  position: relative;
  inline-size: 100%;
  block-size: 100%;
}

/* Centered on the empty surface while the companion probe and map construction settle. */
.chart-booting {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: var(--text-muted);
  font-size: var(--text-md);
}

.context-hint .btn {
  min-inline-size: var(--control-size);
}
.context-hint {
  font-family: var(--font-ui);
  position: absolute;
  inset-block-start: calc(
    var(--chrome-inset-top) +
    var(--auth-banner-height, 0px) +
    var(--space-2)
  );
  inset-inline-start: 50%;
  z-index: var(--z-overlay);
  inline-size: max-content;
  max-inline-size: calc(100% - 2 * var(--space-4));
  padding: var(--space-1) var(--space-2);
  transform: translateX(-50%);
  font-size: var(--text-sm);
}
</style>
