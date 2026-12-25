import {
  type Bbox4,
  fetchAcrossSeam,
  isLonLat,
  type LonLat,
  splitAtAntimeridian,
} from '$shared/geo';
import { hasControlCharacters, isRecord } from '$shared/lib';
import { asKeyedObject, fetchAuthedJson } from '$shared/signalk';

// One recent-track line for a vessel from the tracks plugin (@signalk/tracks-plugin): the Signal K
// vessel context and a GeoJSON-order [longitude, latitude] line.
export interface AisTrail {
  context: string;
  line: LonLat[];
}

// The track-accumulation API the tracks plugin (plugin id `tracks`) mounts on the v1 REST root.
// The response keys each vessel context to a GeoJSON MultiLineString of its recent track.
const TRACKS_PATH = '/signalk/v1/api/tracks';
const MAX_TRAILS = 2_000;
const MAX_POINTS_PER_TRAIL = 10_000;
const MAX_POINTS_PER_RESPONSE = 100_000;

// The plugin parses its bbox query positionally into lat-first sw/ne tuples (validateParameters in
// @signalk/tracks), so the working order is south,west,north,east even though its README documents
// longitude first. The wrong order matches nothing, or 404s when south lands above north.
function bboxQuery([west, south, east, north]: Bbox4): string {
  return `${south},${west},${north},${east}`;
}

function asLine(value: unknown, remainingPoints: number): LonLat[] | undefined {
  if (
    !Array.isArray(value) ||
    value.length > MAX_POINTS_PER_TRAIL ||
    value.length > remainingPoints
  ) {
    return undefined;
  }
  const line: LonLat[] = [];
  for (const position of value) {
    if (!isLonLat(position)) return undefined;
    line.push(position);
  }
  return line;
}

// A trail entry is a GeoJSON MultiLineString ({ type, coordinates }); each member line becomes its
// own trail. A malformed line yields nothing rather than a partial wake, and a line needs at least
// two positions to draw.
function linesFromEntry(
  raw: unknown,
  remainingPoints: number,
  remainingTrails: number,
): LonLat[][] {
  if (!raw || typeof raw !== 'object') return [];
  const { coordinates } = raw as { coordinates?: unknown };
  if (!Array.isArray(coordinates)) return [];
  const lines: LonLat[][] = [];
  for (const candidate of coordinates) {
    const line = asLine(candidate, remainingPoints);
    if (line && line.length >= 2) {
      lines.push(line);
      remainingPoints -= line.length;
      remainingTrails -= 1;
      if (remainingPoints === 0 || remainingTrails === 0) break;
    }
  }
  return lines;
}

// The v2 API accepts one longitude-first box crossing the antimeridian. Keep
// both clipped pieces of the same vessel's wake. A time window is required
// when querying multiple vessels. Exclude stored imports from recent traffic.
async function fetchProviderTrails(
  base: string,
  token: string | undefined,
  bbox: Bbox4,
): Promise<AisTrail[] | undefined> {
  const boxes = splitAtAntimeridian(bbox);
  if (!boxes.length) return undefined;
  const [west, south, , north] = boxes[0];
  const east = boxes[boxes.length - 1][2];
  const url = `${base}/signalk/v2/api/tracks?bbox=${west},${south},${east},${north}&duration=PT1H&clip=true&maxPoints=${MAX_POINTS_PER_TRAIL}`;
  const body = await fetchAuthedJson<unknown>(url, token);
  if (!isRecord(body) || body.type !== 'FeatureCollection' || !Array.isArray(body.features))
    return undefined;
  const trails: AisTrail[] = [];
  let points = MAX_POINTS_PER_RESPONSE;
  for (const feature of body.features) {
    if (points === 0 || trails.length === MAX_TRAILS) break;
    if (!isRecord(feature) || feature.type !== 'Feature' || !isRecord(feature.properties)) continue;
    const { context, isSelf, imported } = feature.properties;
    if (
      typeof context !== 'string' ||
      !context.startsWith('vessels.') ||
      context.length > 256 ||
      hasControlCharacters(context) ||
      context === 'vessels.self' ||
      isSelf === true ||
      imported === true ||
      typeof imported === 'string'
    )
      continue;
    const geometry = feature.geometry;
    if (!isRecord(geometry) || geometry.type !== 'MultiLineString') continue;
    for (const line of linesFromEntry(geometry, points, MAX_TRAILS - trails.length)) {
      trails.push({ context, line });
      points -= line.length;
    }
  }
  return trails;
}

// Fetch the recent tracks of every vessel within the viewport. A failed or unreachable fetch
// returns undefined so the overlay keeps the wakes already shown; the plugin also answers 404 when
// installed but not running, and the route is absent without it, so undefined doubles as the
// degrade signal on a stock server.
export function fetchAisTrails(
  base: string,
  token: string | undefined,
  bbox: Bbox4,
  source: 'v1' | 'v2' = 'v1',
): Promise<AisTrail[] | undefined> {
  if (source === 'v2') return fetchProviderTrails(base, token, bbox);
  // A padded viewport at the antimeridian carries unwrapped longitudes the plugin cannot match, so
  // fetchAcrossSeam asks for each in-range piece concurrently and merges. Away from the seam that is
  // one box and one request. The caps apply across the merged result, not per piece, and a vessel
  // straddling the seam is returned by both pieces, which the context key deduplicates.
  let acceptedPoints = 0;
  let acceptedTrails = 0;
  return fetchAcrossSeam(
    bbox,
    async (box) => {
      const keyed = asKeyedObject(
        await fetchAuthedJson<unknown>(`${base}${TRACKS_PATH}?bbox=${bboxQuery(box)}`, token),
      );
      if (!keyed) return undefined;
      const trails: AisTrail[] = [];
      for (const [context, raw] of Object.entries(keyed)) {
        const remainingPoints = MAX_POINTS_PER_RESPONSE - acceptedPoints;
        if (acceptedTrails >= MAX_TRAILS || remainingPoints === 0) break;
        for (const line of linesFromEntry(raw, remainingPoints, MAX_TRAILS - acceptedTrails)) {
          trails.push({ context, line });
          acceptedTrails += 1;
          acceptedPoints += line.length;
          if (acceptedTrails >= MAX_TRAILS || acceptedPoints >= MAX_POINTS_PER_RESPONSE) break;
        }
      }
      return trails;
    },
    (trail) => trail.context,
  );
}
