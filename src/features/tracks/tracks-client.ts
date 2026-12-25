import { computeStats, splitAtGaps, type TrackPoint, toLonLat } from '$entities/track';
import { isLonLat } from '$shared/geo';
import { isFiniteNumber } from '$shared/lib';
import { antimeridianLineGeometry, featureCollection } from '$shared/map';
import {
  cleanResourceId,
  cleanTruncatedText,
  deleteResourceOutcome,
  fetchKeyedResource,
  fetchProviderIdList,
  putResourceOutcome,
  type ResourceMutationResult,
} from '$shared/signalk';
import { toGeoJsonFeature } from './track-export';
import { isImportedTrack, trackInstant } from './track-time';

// A track read back from the Signal K resources API. Points are grouped one array per segment
// (the breaks between them are gaps). The fetched GeoJSON carries no sog, and t only when the
// resource carries valid per-point coordTimes (t stays 0 otherwise); the saved overlay renders
// saved tracks in a single color, not by speed.
export interface SavedTrack {
  id: string;
  name: string;
  imported?: boolean;
  source?: string;
  points: TrackPoint[][];
  // SI distance (meters) and timespan (seconds) saved alongside the geometry, when present, so the
  // panel can show a track's stats without re-walking every point. Absent for tracks saved elsewhere.
  distanceMeters?: number;
  durationSeconds?: number;
  // Recorded wall-clock span in epoch milliseconds, present when the resource carried valid
  // per-point coordTimes or the track was just saved from the recorder. Absent for tracks saved
  // before times were persisted and for resources saved elsewhere without them.
  startMs?: number;
  endMs?: number;
}

// One line geometry per segment, for the saved tracks the user has chosen to show. Saved tracks
// draw in a single color, so no per-point speed is carried.
export function savedTracksToFeatures(
  tracks: readonly SavedTrack[],
  shownIds: ReadonlySet<string>,
): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = [];
  for (const track of tracks) {
    if (!shownIds.has(track.id)) continue;
    for (const segment of track.points) {
      if (segment.length < 2) continue;
      features.push({
        type: 'Feature',
        geometry: antimeridianLineGeometry(segment.map(toLonLat)),
        properties: { id: track.id },
      });
    }
  }
  return featureCollection(features);
}

const V2 = '/signalk/v2/api/resources/tracks';
const V1 = '/signalk/v1/api/resources/tracks';
const MAX_SAVED_TRACKS = 500;
const MAX_POINTS_PER_TRACK = 100_000;
const MAX_TRACK_PROVIDERS = 8;

interface RawGeometry {
  type?: unknown;
  coordinates?: unknown;
}

// A stored track may arrive as a Feature, a Feature nested under `feature`, or a bare geometry;
// pull the line geometry out of whichever shape the provider returned.
function extractGeometry(value: unknown): RawGeometry | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as { geometry?: unknown; feature?: { geometry?: unknown }; type?: unknown };
  if (v.geometry && typeof v.geometry === 'object') return v.geometry as RawGeometry;
  if (v.feature?.geometry && typeof v.feature.geometry === 'object') {
    return v.feature.geometry as RawGeometry;
  }
  if (v.type === 'MultiLineString' || v.type === 'LineString') return v as RawGeometry;
  return undefined;
}

// A time without a zone changes with the display's local timezone. Treat it as untimed
// rather than offering history playback for a different passage.
function parseCoordTime(value: unknown): number | undefined {
  const ms = trackInstant(value);
  return ms !== undefined && ms > 0 ? ms : undefined;
}

// properties.coordTimes accompanies the geometry per the GeoJSON coordTimes convention: for a
// MultiLineString an array of arrays mirroring the coordinates, for a LineString one flat array.
// A structure that does not mirror the raw coordinates exactly degrades to no times at all, so
// the track still loads; it just carries no recorded span.
function coordTimesForGeometry(geom: RawGeometry, raw: unknown): unknown[][] | undefined {
  if (!Array.isArray(raw) || !Array.isArray(geom.coordinates)) return undefined;
  if (geom.type === 'LineString') {
    return raw.length === geom.coordinates.length ? [raw] : undefined;
  }
  if (geom.type !== 'MultiLineString' || raw.length !== geom.coordinates.length) return undefined;
  const lines: unknown[][] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const line: unknown = geom.coordinates[index];
    const times: unknown = raw[index];
    if (!Array.isArray(line) || !Array.isArray(times) || times.length !== line.length) {
      return undefined;
    }
    lines.push(times);
  }
  return lines;
}

function geometryToSegments(geom: RawGeometry, times?: readonly unknown[][]): TrackPoint[][] {
  if (!Array.isArray(geom.coordinates)) return [];
  const lines = geom.type === 'LineString' ? [geom.coordinates] : geom.coordinates;
  if (geom.type !== 'LineString' && geom.type !== 'MultiLineString') return [];
  const segments: TrackPoint[][] = [];
  let remaining = MAX_POINTS_PER_TRACK;
  for (let i = 0; i < lines.length && remaining > 0; i += 1) {
    const line: unknown = lines[i];
    if (!Array.isArray(line)) continue;
    let points: TrackPoint[] = [];
    for (let j = 0; j < line.length && remaining > 0; j += 1) {
      const coord: unknown = line[j];
      // A malformed position breaks the trail. Joining its neighbors would invent a leg.
      if (!isLonLat(coord)) {
        if (points.length >= 2) segments.push(points);
        points = [];
        continue;
      }
      const t = parseCoordTime(times?.[i]?.[j]);
      points.push({ lat: coord[1], lon: coord[0], t: t ?? 0, sog: 0 });
      remaining -= 1;
    }
    if (points.length >= 2) segments.push(points);
  }
  return segments;
}

// The recorded wall-clock span over every timed point. Needs at least two timed stamps because a
// single stamp is a moment, not a span; min and max rather than first and last so one out-of-order
// stamp cannot invert it.
function trackSpan(
  segments: readonly (readonly TrackPoint[])[],
): { startMs: number; endMs: number } | undefined {
  let startMs = Number.POSITIVE_INFINITY;
  let endMs = Number.NEGATIVE_INFINITY;
  let timed = 0;
  for (const segment of segments) {
    for (const point of segment) {
      if (point.t <= 0) continue;
      timed += 1;
      if (point.t < startMs) startMs = point.t;
      if (point.t > endMs) endMs = point.t;
    }
  }
  return timed >= 2 ? { startMs, endMs } : undefined;
}

// Map one keyed track record to a SavedTrack, or undefined when it carries no drawable line.
function toSavedTrack(id: string, raw: unknown): SavedTrack | undefined {
  const geom = extractGeometry(raw);
  if (!geom) return undefined;
  const record = raw as {
    name?: unknown;
    properties?: Record<string, unknown>;
    feature?: { properties?: Record<string, unknown> };
  };
  const property = (key: string) => record.properties?.[key] ?? record.feature?.properties?.[key];
  const segments = geometryToSegments(geom, coordTimesForGeometry(geom, property('coordTimes')));
  if (segments.length === 0) return undefined;
  const span = trackSpan(segments);
  const distance = property('distance');
  const timespan = property('timespan');
  return {
    id,
    name: cleanTruncatedText(property('name') ?? record.name, 256) ?? id,
    imported: isImportedTrack(property('imported')),
    source: cleanTruncatedText(property('source'), 256),
    points: segments,
    distanceMeters: isFiniteNumber(distance) && distance >= 0 ? distance : undefined,
    durationSeconds: isFiniteNumber(timespan) && timespan >= 0 ? timespan : undefined,
    startMs: span?.startMs,
    endMs: span?.endMs,
  };
}

// Undefined means both endpoints were unreachable, so a caller can keep the current list rather than
// blanking it over a transient failure. A reachable but empty resource resolves to an empty array.
export async function fetchSavedTracks(
  base: string,
  token?: string,
): Promise<SavedTrack[] | undefined> {
  let accepted = 0;
  return fetchKeyedResource(
    base,
    [V2, V1],
    token,
    (id, raw) => {
      // The collection guard permits more entries than the UI accepts. Stop decoding geometry as
      // soon as the saved-track budget is full instead of walking every remaining coordinate.
      if (accepted >= MAX_SAVED_TRACKS) return undefined;
      const track = toSavedTrack(id, raw);
      if (track) accepted += 1;
      return track;
    },
    (url, status) => console.warn(`[tracks] ${url} returned ${status}`),
  );
}

// Whether this server can store tracks at all. Tracks are not a standard Signal K resource type, and
// the bundled resources provider registers only the custom types an administrator configures, so a
// stock server has no provider behind /resources/tracks. Both the collection read and a save then
// answer 404 ahead of the auth gate, which makes a status-only guess unsafe: a registered provider
// that throws during a PUT answers 404 too. The _providers sub-route is the honest signal, and the
// resources API answers it with an array of provider ids, so undefined (the probe never answered)
// stays distinct from a confirmed empty list.
export async function fetchTracksProvisioned(
  base: string,
  token?: string,
): Promise<boolean | undefined> {
  const providers = await fetchProviderIdList(
    `${base}${V2}/_providers`,
    token,
    MAX_TRACK_PROVIDERS,
  );
  if (!providers) return undefined;
  return providers.ids.length > 0;
}

export function savedTrackFromPoints(
  id: string,
  name: string,
  points: readonly TrackPoint[],
): SavedTrack {
  const stats = computeStats(points);
  const segments = splitAtGaps(points).filter((segment) => segment.length >= 2);
  const span = trackSpan(segments);
  return {
    id,
    name: name.trim() || id,
    points: segments,
    distanceMeters: stats.distanceMeters,
    durationSeconds: stats.durationSeconds,
    startMs: span?.startMs,
    endMs: span?.endMs,
  };
}

// Splits the points into a MultiLineString at gaps; distance (meters) and timespan (seconds)
// ride along as SI metadata, and the per-point capture times ride in properties.coordTimes
// (arrays of RFC 3339 strings mirroring the coordinates). Returns whether the write succeeded.
export function saveTrack(
  base: string,
  token: string | undefined,
  id: string,
  name: string,
  points: readonly TrackPoint[],
): Promise<ResourceMutationResult> {
  const stats = computeStats(points);
  // Reuse the export's Feature (geometry plus the name and source tag); add the SI stats.
  const baseFeature = toGeoJsonFeature(name, points);
  const feature: GeoJSON.Feature = {
    ...baseFeature,
    properties: {
      ...baseFeature.properties,
      distance: stats.distanceMeters,
      timespan: stats.durationSeconds,
    },
  };
  const safeId = cleanResourceId(id);
  if (!safeId) return Promise.resolve('failed');
  return putResourceOutcome(`${base}${V2}/${encodeURIComponent(safeId)}`, token, feature);
}

export function deleteTrack(
  base: string,
  token: string | undefined,
  id: string,
): Promise<ResourceMutationResult> {
  const safeId = cleanResourceId(id);
  if (!safeId) return Promise.resolve('failed');
  return deleteResourceOutcome(`${base}${V2}/${encodeURIComponent(safeId)}`, token);
}
