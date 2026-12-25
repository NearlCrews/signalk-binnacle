import type { TimeBracket, WeatherGrid } from '$entities/weather';
import { wrapLongitude } from '$shared/geo';
import { clamp, lerp, RAD_TO_DEG } from '$shared/lib';
import { mercatorIsometricLatitude } from '$shared/nav';
import type { Rgba } from './color-ramp';

export interface FieldBitmap {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  coordinates: [[number, number], [number, number], [number, number], [number, number]];
}

function latitude(y: number): number {
  return Math.atan(Math.sinh(y)) * RAD_TO_DEG;
}

// Keep missing coastal cells transparent without letting one NaN erase its valid neighbor.
function interpolate(a: number, b: number, frac: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return frac < 0.5 ? a : b;
  return lerp(a, b, frac);
}

// MapLibre maps canvas edges to the source corners in projected space. The outer samples are
// pixel centers, so extend by half a pixel and sample the regular latitude grid at Mercator-spaced
// centers. Clip at the map limits, keeping one continuous world copy across the antimeridian.
export function fieldRgba(
  grid: WeatherGrid,
  values: number[][] | undefined,
  bracket: TimeBracket,
  colorAt: (value: number) => Rgba,
): FieldBitmap | undefined {
  if (!values || values.length === 0) return undefined;
  const cols = grid.lons.length;
  const rows = grid.lats.length;
  if (cols < 2 || rows < 2) return undefined;
  const west = grid.lons[0];
  const east = grid.lons[cols - 1];
  const south = grid.lats[0];
  const north = grid.lats[rows - 1];
  if (!(north > south && east > west)) return undefined;
  const dx = (east - west) / (cols - 1);
  const center = wrapLongitude((west + east) / 2);
  const width = Math.min(360, dx * cols);
  const w = center - width / 2;
  const e = center + width / 2;
  const southY = clamp(mercatorIsometricLatitude(south), -Math.PI, Math.PI);
  const northY = clamp(mercatorIsometricLatitude(north), -Math.PI, Math.PI);
  if (northY <= southY) return undefined;
  const dy = (northY - southY) / (rows - 1);
  const bottom = Math.max(-Math.PI, southY - dy / 2);
  const top = Math.min(Math.PI, northY + dy / 2);
  const s = latitude(bottom);
  const n = latitude(top);
  const lo = values[bracket.lo] ?? [];
  const hi = values[bracket.hi] ?? lo;
  const at = (i: number) => lerp(lo[i], hi[i], bracket.frac);
  const data = new Uint8ClampedArray(cols * rows * 4);
  for (let py = 0; py < rows; py += 1) {
    const lat = latitude(lerp(top, bottom, (py + 0.5) / rows));
    const y = clamp(((lat - south) * (rows - 1)) / (north - south), 0, rows - 1);
    const base = Math.floor(y) * cols;
    const next = Math.ceil(y) * cols;
    const frac = y - Math.floor(y);
    const column = (x: number) => interpolate(at(base + x), at(next + x), frac);
    for (let px = 0; px < cols; px += 1) {
      // Only a near-global grid needs horizontal resampling to fit one world.
      const x = dx * cols <= 360 ? px : (cols - 1) / 2 + (((px + 0.5) / cols - 0.5) * width) / dx;
      const left = Math.floor(x);
      const value =
        x === left ? column(left) : interpolate(column(left), column(left + 1), x - left);
      const [r, g, b, a] = colorAt(value);
      const o = (py * cols + px) * 4;
      data[o] = r * 255;
      data[o + 1] = g * 255;
      data[o + 2] = b * 255;
      data[o + 3] = a * 255;
    }
  }
  return {
    data,
    width: cols,
    height: rows,
    coordinates: [
      [w, n],
      [e, n],
      [e, s],
      [w, s],
    ],
  };
}
