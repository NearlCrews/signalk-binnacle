import { isLatitude, isLongitude } from '$shared/geo';
import { cleanTruncatedText } from '$shared/signalk';
import { trackInstant } from './track-time';

export interface TrackImport {
  type: 'Feature';
  geometry: { type: 'MultiLineString'; coordinates: [number, number][][] };
  properties: { context: 'vessels.self'; name: string; coordTimes?: string[][] };
}

function children(parent: Element, name: string): Element[] {
  return Array.from(parent.children).filter(
    (child) => child.localName === name && child.namespaceURI === parent.namespaceURI,
  );
}

function coordinate(point: Element, key: string): number {
  const value = point.getAttribute(key)?.trim();
  return value && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) ? Number(value) : Number.NaN;
}

// The shared file picker caps the input at 5 MiB. Reject partial tracks rather than joining
// across a bad fix, inventing a time, or silently losing a second passage from the same file.
export function parseTrackGpx(xml: string): TrackImport | string {
  if (/<!DOCTYPE/i.test(xml)) return 'Choose a GPX file without a document type declaration.';
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const root = doc.documentElement;
  if (root.localName !== 'gpx' || doc.getElementsByTagNameNS('*', 'parsererror').length) {
    return 'Could not read the GPX document.';
  }
  const tracks = children(root, 'trk');
  if (tracks.length !== 1) return 'Choose a GPX file with exactly one track.';
  const track = tracks[0];
  const name = cleanTruncatedText(children(track, 'name')[0]?.textContent, 256) ?? 'Imported track';
  const segments = children(track, 'trkseg');
  if (!segments.length || segments.length > 10_000)
    return 'Choose a track with 1 to 10,000 segments.';
  const coordinates: [number, number][][] = [];
  const coordTimes: string[][] = [];
  let count = 0;
  let timed = 0;
  let last = -Infinity;
  for (const segment of segments) {
    const points = children(segment, 'trkpt');
    if (points.length < 2) return 'Each track segment needs at least two points.';
    count += points.length;
    if (count > 100_000) return 'Choose a track with at most 100,000 points.';
    const line: [number, number][] = [];
    const times: string[] = [];
    for (const point of points) {
      const lat = coordinate(point, 'lat');
      const lon = coordinate(point, 'lon');
      if (!isLatitude(lat) || !isLongitude(lon)) return 'A track point has an invalid position.';
      line.push([lon, lat]);
      const stamps = children(point, 'time');
      if (!stamps.length) continue;
      const instant = trackInstant(stamps[0].textContent?.trim());
      if (stamps.length > 1 || instant === undefined || instant < last) {
        return 'Track times must be in order and include a time zone.';
      }
      last = instant;
      times.push(new Date(instant).toISOString());
      timed += 1;
    }
    coordinates.push(line);
    coordTimes.push(times);
  }
  if (timed && timed !== count) return 'Provide a time for every track point or omit all times.';
  return {
    type: 'Feature',
    geometry: { type: 'MultiLineString', coordinates },
    properties: { context: 'vessels.self', name, ...(timed ? { coordTimes } : {}) },
  };
}
