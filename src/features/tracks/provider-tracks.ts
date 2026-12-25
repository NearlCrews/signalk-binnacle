import { isRecord, readBoundedJson, withTimeout } from '$shared/lib';
import {
  adminSessionInit,
  cleanResourceId,
  cleanTruncatedText,
  fetchAuthedJson,
  fetchProviderIds,
  sendJson,
} from '$shared/signalk';
import type { TrackImport } from './track-gpx';
import { isImportedTrack, trackInstant } from './track-time';

const TRACKS = '/signalk/v2/api/tracks';

export interface TrackSummary {
  key: string;
  id?: string;
  name: string;
  imported: boolean;
  points: number;
  start?: number;
  end?: number;
}

type Listing =
  { provider: string; tracks: TrackSummary[]; truncated: boolean } | 'absent' | 'error';

function compositeId(raw: unknown, provider?: string): string | undefined {
  const id = cleanResourceId(raw);
  if (!id) return undefined;
  const separator = id.indexOf(':');
  if (separator < 1 || separator === id.length - 1) return undefined;
  return provider === undefined || id.slice(0, separator) === provider ? id : undefined;
}

// Pin both listing and import to the same provider even if the default changes mid-review.
export async function listProviderTracks(
  origin: string,
  token?: string,
  selfContext?: string,
): Promise<Listing> {
  const providers = await fetchProviderIds(`${origin}${TRACKS}/_providers`, token, 8);
  if (!providers) return 'error';
  const provider = providers.ids[0];
  if (!provider) return 'absent';
  if (provider.includes(':') || cleanResourceId(provider) !== provider) return 'error';
  const query = new URLSearchParams({ provider, context: 'self', geometry: 'false' });
  const body = await fetchAuthedJson<unknown>(`${origin}${TRACKS}?${query}`, token);
  if (!isRecord(body) || body.type !== 'FeatureCollection' || !Array.isArray(body.features))
    return 'error';
  const tracks: TrackSummary[] = [];
  const seen = new Set<string>();
  for (const feature of body.features) {
    if (tracks.length === 500) return { provider, tracks, truncated: true };
    if (!isRecord(feature) || feature.type !== 'Feature' || !isRecord(feature.properties))
      return 'error';
    const p = feature.properties;
    if (
      p.providerId !== provider ||
      p.isSelf === false ||
      typeof p.pointCount !== 'number' ||
      !Number.isSafeInteger(p.pointCount) ||
      p.pointCount < 0
    )
      return 'error';
    const id = compositeId(p.id, provider);
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    // Providers can omit vessel identity on contextless imports. A successful query alone
    // is insufficient evidence that a destructive operation would affect our own history.
    const own =
      p.context === 'vessels.self' ||
      (selfContext !== undefined && p.context === selfContext) ||
      (p.isSelf === true && (p.context === undefined || selfContext === undefined));
    tracks.push({
      key: id ?? String(tracks.length),
      id: own ? id : undefined,
      name:
        cleanTruncatedText(p.name, 256) ??
        cleanTruncatedText(p.contextName, 256) ??
        (own ? 'Own vessel' : 'Unverified vessel'),
      imported: isImportedTrack(p.imported),
      points: p.pointCount,
      start: trackInstant(p.from),
      end: trackInstant(p.to),
    });
  }
  return { provider, tracks, truncated: false };
}

export async function importProviderTrack(
  origin: string,
  token: string | undefined,
  provider: string,
  feature: TrackImport,
) {
  const query = new URLSearchParams({ provider });
  const response = await sendJson(`${origin}${TRACKS}?${query}`, token, 'POST', feature);
  if (response?.status === 401 || response?.status === 403) return 'denied';
  if (response?.status === 501) return 'unsupported';
  if (response?.status === 400 || response?.status === 413) return 'rejected';
  if (response?.status === 201) {
    try {
      const body = await readBoundedJson<unknown>(response);
      if (isRecord(body) && compositeId(body.id, provider)) return 'ok';
    } catch {
      // Failed acknowledgment after a POST is ambiguous. Never retry automatically.
    }
  }
  return 'unknown';
}

export function validTrim(track: TrackSummary, start: number, end: number): boolean {
  return (
    compositeId(track.id) !== undefined &&
    track.start !== undefined &&
    track.end !== undefined &&
    Number.isSafeInteger(start) &&
    Number.isSafeInteger(end) &&
    start >= track.start &&
    end <= track.end &&
    start < end &&
    (start > track.start || end < track.end)
  );
}

// The Tracks API requires administrator access for a deletion. A refused admin session must
// never mark the app's independent bearer token read-only. Always send both inclusive bounds.
export async function trimProviderTrack(
  origin: string,
  track: TrackSummary,
  start: number,
  end: number,
) {
  if (!track.id || !validTrim(track, start, end)) return 'invalid';
  const query = new URLSearchParams({
    from: new Date(start).toISOString(),
    to: new Date(end).toISOString(),
  });
  try {
    const response = await fetch(
      `${origin}${TRACKS}/${encodeURIComponent(track.id)}?${query}`,
      withTimeout(adminSessionInit({ method: 'DELETE', redirect: 'error' })),
    );
    if (response.status === 501) return 'unsupported';
    if (response.status === 401 || response.status === 403) return 'denied';
    if (response.status === 400 || response.status === 404) return 'invalid';
    // The Tracks API acknowledges a successful trim with an empty JSON object. A proxy or
    // provider returning an error envelope with HTTP 200 is not a confirmed deletion.
    if (response.status === 200) {
      const body = await readBoundedJson<unknown>(response);
      if (isRecord(body) && Object.keys(body).length === 0) return 'ok';
    }
  } catch {
    // The server may have applied the trim before the connection was interrupted.
  }
  return 'unknown';
}
