import { isLatLon, type LatLon, lonLatToLatLon } from '$shared/geo';
import { isFiniteNumber, isRecord } from '$shared/lib';
import { geodesicDestination } from '$shared/nav';
import { fetchAuthedJson, postResource, putResource } from '$shared/signalk';

// The HTTP client for the signalk-anchoralarm-plugin, through the PUT handlers it registers on the
// standard navigation.anchor paths. Its own /plugins/anchoralarm routes sit behind the server's
// administrator check, so on a secured server they refuse the read and write token this app holds.
// Every call returns whether it succeeded and never throws: a missing plugin, a 401, or a dead
// network all come back false, and the caller degrades to the client-side watch (the
// closestApproach pattern). There is no separate presence probe: the drop attempt itself is the
// detection.

const SELF_BASE = '/signalk/v1/api/vessels/self';
const ANCHOR_BASE = `${SELF_BASE}/navigation/anchor`;

// Longer than any hull this app will meet; a value beyond it is a unit mistake, not a ship.
const MAX_BOW_DISTANCE_M = 500;

export interface AnchorDropFix {
  position: LatLon;
  // True heading, when a fresh one is known.
  headingRad?: number;
}

// POST an anchor command under the degrade contract above. A body is JSON-encoded when given; the
// standard Anchor API's drop and raise take none, so those calls send a bare POST. Routes through
// postResource so a read-only token's 401/403 reaches the write-outcome listener and raises the
// read-only banner, rather than being silently absorbed as a plugin-absent degrade.
export function postAnchorCommand(
  url: string,
  token: string | undefined,
  body?: unknown,
): Promise<boolean> {
  return postResource(url, token, body);
}

// The anchor leaves from the bow, and the plugin measures drift from the bow, so a drop at the
// antenna would set the circle off-center by the distance between them. The plugin applies this
// correction on its own drop route; a position written to the standard path is taken as given.
async function bowPosition(
  base: string,
  token: string | undefined,
  { position, headingRad }: AnchorDropFix,
): Promise<LatLon> {
  if (headingRad === undefined) return position;
  const body = await fetchAuthedJson<unknown>(`${base}${SELF_BASE}/sensors/gps/fromBow`, token);
  const meters = isRecord(body) ? body.value : undefined;
  if (!isFiniteNumber(meters) || meters <= 0 || meters > MAX_BOW_DISTANCE_M) return position;
  const bow = lonLatToLatLon(
    geodesicDestination(position.latitude, position.longitude, headingRad, meters),
  );
  return isLatLon(bow) ? bow : position;
}

// Drop the anchor under the bow with the given watch radius. On success the plugin starts watching
// server-side and its state arrives back over the stream. The radius goes first: the plugin arms
// the watch when a position meets a radius, so the reverse order could leave an anchor down that
// nothing watches.
export async function dropAnchorOnServer(
  base: string,
  token: string | undefined,
  radiusMeters: number,
  fix: AnchorDropFix,
): Promise<boolean> {
  const position = await bowPosition(base, token, fix);
  if (!(await setServerRadius(base, token, radiusMeters))) return false;
  return putServerAnchorPosition(base, token, position);
}

export function setServerRadius(
  base: string,
  token: string | undefined,
  radiusMeters: number,
): Promise<boolean> {
  return putResource(`${base}${ANCHOR_BASE}/maxRadius`, token, { value: radiusMeters });
}

// A null position is the plugin's raise.
export function raiseServerAnchor(base: string, token: string | undefined): Promise<boolean> {
  return putResource(`${base}${ANCHOR_BASE}/position`, token, { value: null });
}

export function putServerAnchorPosition(
  base: string,
  token: string | undefined,
  position: LatLon,
): Promise<boolean> {
  return putResource(`${base}${ANCHOR_BASE}/position`, token, {
    value: { latitude: position.latitude, longitude: position.longitude },
  });
}
