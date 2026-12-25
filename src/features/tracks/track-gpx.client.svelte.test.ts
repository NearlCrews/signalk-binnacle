import { describe, expect, it } from 'vitest';
import { parseTrackGpx } from './track-gpx';

const timed = `<trkseg>
  <trkpt lat="42" lon="-83"><time>2026-07-01T10:00:00-04:00</time></trkpt>
  <trkpt lat="42.1" lon="-82.9"><time>2026-07-01T14:01:00Z</time></trkpt>
</trkseg>`;
const untimed = '<trkseg><trkpt lat="0" lon="1"/><trkpt lat="0" lon="2"/></trkseg>';
const wrap = (segments: string) =>
  `<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Bay &amp; inlet</name>${segments}</trk></gpx>`;

describe('GPX track import', () => {
  it('preserves gaps, nested UTC times, coordinate order, and the track name', () => {
    const track = parseTrackGpx(wrap(timed + timed.replaceAll('2026-07-01', '2026-07-02')));
    const line = [
      [-83, 42],
      [-82.9, 42.1],
    ];
    expect(track).toEqual({
      type: 'Feature',
      geometry: { type: 'MultiLineString', coordinates: [line, line] },
      properties: {
        name: 'Bay & inlet',
        context: 'vessels.self',
        coordTimes: [
          ['2026-07-01T14:00:00.000Z', '2026-07-01T14:01:00.000Z'],
          ['2026-07-02T14:00:00.000Z', '2026-07-02T14:01:00.000Z'],
        ],
      },
    });
  });

  it('keeps a valid untimed track untimed and ignores extensions', () => {
    const track = parseTrackGpx(wrap(`${untimed}<extensions><trkseg/></extensions>`));
    expect(track).toMatchObject({
      geometry: {
        coordinates: [
          [
            [1, 0],
            [2, 0],
          ],
        ],
      },
    });
    expect(track).not.toHaveProperty('properties.coordTimes');
  });

  it('refuses damaged positions and times, incomplete files, multiple tracks, and entity declarations', () => {
    for (const xml of [
      wrap(timed + untimed),
      wrap(timed + timed),
      wrap(timed.replace('lat="42"', 'lat=""')),
      wrap(timed.replace('lon="-83"', 'lon="183"')),
      wrap('<trkseg><trkpt lat="1" lon="2"/></trkseg>'),
      wrap(timed.replace('14:01:00Z', '14:01:00')),
      wrap(timed).slice(0, -4),
      '<gpx><rte/></gpx>',
      wrap(untimed).replace('</trk>', '</trk><trk/>'),
      `<!DOCTYPE gpx>${wrap(untimed)}`,
    ]) {
      expect(typeof parseTrackGpx(xml)).toBe('string');
    }
  });
});
