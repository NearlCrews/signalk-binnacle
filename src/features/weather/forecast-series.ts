import type { WeatherGrid } from '$entities/weather';
import {
  HOUR_MS,
  knotsToMetersPerSecond,
  nearestBySorted,
  PA_PER_HPA,
  type UnitsSelection,
} from '$shared/lib';
import type { PointConditions } from './signalk-weather';
import {
  conditionsFromReadout,
  PRESSURE_TREND_WINDOW_MS,
  pressureDeltaText,
  pressureTrendPa,
  readoutAt,
} from './weather-readout';

const FORECAST_STEPS = 6;
const FREE_STEP_MS = 6 * HOUR_MS;
const COMPATIBLE_VALID_TIME_MS = 3 * HOUR_MS;
const PRESSURE_TREND_WINDOW_H = PRESSURE_TREND_WINDOW_MS / HOUR_MS;
const GALE_MS = knotsToMetersPerSecond(34);
const STORM_MS = knotsToMetersPerSecond(48);
const LOW_VISIBILITY_M = 1000;
// WMO weather interpretation codes for fog and depositing rime fog. The code catches fog the
// visibility number misses (a coarse grid cell can average above the threshold while the point
// forecast still says fog).
const FOG_WEATHER_CODES = new Set([45, 48]);
const RAPID_PRESSURE_FALL_PA_3H = -600;
const ROUGH_SEA_HEIGHT_M = 2.5;
const STRONG_CURRENT_MS = 1.5;
// A squall signature needs both legs: gusts half again over the sustained wind, and a gust that
// itself carries weight, so a 6 kn breeze gusting 9 never flags.
const SQUALL_GUST_RATIO = 1.5;
const SQUALL_GUST_FLOOR_MS = knotsToMetersPerSecond(25);
// Deep-water wavelength is g*T^2/(2*pi), about 1.56*T^2 m, so height above T^2/13 puts steepness
// (height over wavelength) past roughly 1/20, where seas turn short and breaking-prone well below
// the rough-seas height floor.
const STEEP_SEA_PERIOD_DIVISOR = 13;
const OPPOSED_CURRENT_MIN_MS = 0.5;
const OPPOSED_WIND_MIN_MS = knotsToMetersPerSecond(10);
const OPPOSED_MAX_OFFSET_RAD = Math.PI / 4;

// Smallest absolute separation between two directions, radians in 0..pi.
function angleBetween(a: number, b: number): number {
  const diff = Math.abs(a - b) % (2 * Math.PI);
  return diff > Math.PI ? 2 * Math.PI - diff : diff;
}

function withGridProvenance(point: PointConditions): PointConditions {
  return { ...point, provenance: 'Open-Meteo' };
}

function freeForecast(
  grid: WeatherGrid | undefined,
  lat: number,
  lon: number,
  selectedTime: number,
): PointConditions[] {
  if (!grid) return [];
  const out: PointConditions[] = [];
  let lastMs = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < grid.times.length && out.length < FORECAST_STEPS; i++) {
    const timeMs = grid.times[i];
    if (timeMs < selectedTime || timeMs - lastMs < FREE_STEP_MS) continue;
    const readout = readoutAt(grid, lon, lat, i);
    if (!readout) continue;
    out.push(withGridProvenance(conditionsFromReadout(readout, timeMs)));
    lastMs = timeMs;
  }
  return out;
}

function freeAtTime(
  grid: WeatherGrid | undefined,
  position: [number, number] | undefined,
  targetMs: number,
): PointConditions | undefined {
  if (!grid || !position || grid.times.length === 0) return undefined;
  // grid.times is ascending (the grid builder guarantees it), so the nearest step is a binary
  // search rather than a scan of every forecast step.
  const stepIndices = grid.times.map((_, index) => index);
  const bestIndex = nearestBySorted(stepIndices, (index) => grid.times[index], targetMs);
  if (bestIndex === undefined) return undefined;
  if (Math.abs(grid.times[bestIndex] - targetMs) > COMPATIBLE_VALID_TIME_MS) return undefined;
  const [lat, lon] = position;
  const readout = readoutAt(grid, lon, lat, bestIndex);
  return readout
    ? withGridProvenance(conditionsFromReadout(readout, grid.times[bestIndex]))
    : undefined;
}

const NON_DATA_KEYS = new Set(['timeMs', 'provenance', 'riskCues', 'precipIsRate', 'gridFill']);

function hasData(point: PointConditions | undefined): point is PointConditions {
  if (!point) return false;
  return Object.entries(point).some(
    ([key, value]) => !NON_DATA_KEYS.has(key) && value !== undefined,
  );
}

// The provider wins per field, not per object. Valid-time compatibility prevents a stale provider
// pressure from being grafted onto an unrelated grid forecast.
export function mergeConditions(
  free: PointConditions | undefined,
  provider: PointConditions | undefined,
): PointConditions | undefined {
  if (!hasData(provider)) return free;
  if (!free || Math.abs(provider.timeMs - free.timeMs) > COMPATIBLE_VALID_TIME_MS) return provider;
  const fields = Object.keys(free).filter(
    (key) =>
      !NON_DATA_KEYS.has(key) &&
      free[key as keyof PointConditions] !== undefined &&
      provider[key as keyof PointConditions] === undefined,
  );
  if (!fields.length) return { ...provider, provenance: 'provider' };
  return {
    ...free,
    ...Object.fromEntries(Object.entries(provider).filter(([, value]) => value !== undefined)),
    timeMs: provider.timeMs,
    provenance: 'mixed',
    gridFill: { timeMs: free.timeMs, fields },
  };
}

// A provider step can borrow missing fields from a nearby model step for display. A compound
// cue needs one source at one valid time, and a trend needs the actual times of its two samples.
function sample(row: PointConditions, field: keyof PointConditions) {
  if (row.provenance !== 'mixed') return { source: row.provenance, timeMs: row.timeMs };
  if (!row.gridFill) return undefined;
  return row.gridFill.fields.includes(field)
    ? { source: 'Open-Meteo', timeMs: row.gridFill.timeMs }
    : { source: 'provider', timeMs: row.timeMs };
}

function sameSample(row: PointConditions, ...fields: (keyof PointConditions)[]): boolean {
  const first = sample(row, fields[0]);
  return (
    !!first &&
    fields.every((field) => {
      const other = sample(row, field);
      return other && first.source === other.source && first.timeMs === other.timeMs;
    })
  );
}

export function separateObservedConditions(
  free: PointConditions | undefined,
  provider: { cond: PointConditions; observed: boolean } | undefined,
): { current: PointConditions | undefined; model: PointConditions | undefined } {
  const merged = mergeConditions(free, provider?.cond);
  if (!provider?.observed || !hasData(provider.cond)) return { current: merged, model: undefined };
  return { current: provider.cond, model: merged?.provenance === 'mixed' ? free : undefined };
}

export function forecastRiskCues(rows: PointConditions[]): PointConditions[] {
  return rows.map((row, index) => {
    const cues: string[] = [];
    const strongestWind = Math.max(row.windMs ?? 0, row.gustMs ?? 0);
    if (strongestWind >= STORM_MS) cues.push('Storm-force wind');
    else if (strongestWind >= GALE_MS) cues.push('Gale-force wind');
    if (
      row.windMs !== undefined &&
      row.gustMs !== undefined &&
      row.gustMs >= SQUALL_GUST_RATIO * row.windMs &&
      row.gustMs >= SQUALL_GUST_FLOOR_MS &&
      sameSample(row, 'windMs', 'gustMs')
    ) {
      cues.push('Squall risk');
    }
    if (row.weatherCode !== undefined && FOG_WEATHER_CODES.has(row.weatherCode)) {
      cues.push('Fog');
    } else if (row.visibilityM !== undefined && row.visibilityM <= LOW_VISIBILITY_M) {
      cues.push('Low visibility');
    }
    if (row.waveHeightM !== undefined && row.waveHeightM >= ROUGH_SEA_HEIGHT_M) {
      cues.push('Rough seas');
    }
    if (
      row.waveHeightM !== undefined &&
      row.wavePeriodS !== undefined &&
      row.wavePeriodS > 0 &&
      sameSample(row, 'waveHeightM', 'wavePeriodS') &&
      row.waveHeightM > (row.wavePeriodS * row.wavePeriodS) / STEEP_SEA_PERIOD_DIVISOR
    ) {
      // Below the smooth-to-slight sea-state boundary, describe the chop without suppressing
      // the steepness cue for small craft.
      cues.push(row.waveHeightM < 0.5 ? 'Steep chop' : 'Steep seas');
    }
    if (row.currentSpeedMs !== undefined && row.currentSpeedMs >= STRONG_CURRENT_MS) {
      cues.push('Strong current');
    }
    if (
      row.currentSpeedMs !== undefined &&
      row.currentSpeedMs >= OPPOSED_CURRENT_MIN_MS &&
      row.windMs !== undefined &&
      row.windMs >= OPPOSED_WIND_MIN_MS &&
      row.fromRad !== undefined &&
      row.currentDirectionRad !== undefined &&
      sameSample(row, 'windMs', 'fromRad', 'currentSpeedMs', 'currentDirectionRad') &&
      // fromRad is where the wind comes FROM and currentDirectionRad is where the current flows
      // TOWARD, so the wind blows against the current exactly when the two angles align: the wind
      // arrives from the compass point the current is carrying the water toward.
      angleBetween(row.fromRad, row.currentDirectionRad) <= OPPOSED_MAX_OFFSET_RAD
    ) {
      cues.push('Wind against current');
    }
    const previous = rows[index - 1];
    if (previous?.pressurePa !== undefined && row.pressurePa !== undefined) {
      const before = sample(previous, 'pressurePa');
      const after = sample(row, 'pressurePa');
      if (before && after && before.source === after.source && after.timeMs > before.timeMs) {
        const elapsed = after.timeMs - before.timeMs;
        const fallPa3h =
          ((row.pressurePa - previous.pressurePa) * PRESSURE_TREND_WINDOW_MS) / elapsed;
        if (fallPa3h <= RAPID_PRESSURE_FALL_PA_3H) cues.push('Rapid pressure fall');
      }
    }
    return cues.length > 0 ? { ...row, riskCues: cues } : row;
  });
}

export function pickForecast(
  grid: WeatherGrid | undefined,
  parsedSeries: PointConditions[] | undefined,
  parsedPos: [number, number] | undefined,
  selectedTime: number,
  targetMs: number,
  hasProvider: boolean,
): { rows: PointConditions[]; horizonH: number } {
  const rows = forecastRiskCues(
    pickRows(grid, parsedSeries, parsedPos, selectedTime, targetMs, hasProvider),
  );
  const horizonH =
    rows.length > 0
      ? Math.max(1, Math.round((rows[rows.length - 1].timeMs - targetMs) / HOUR_MS))
      : 0;
  return { rows, horizonH };
}

function pickRows(
  grid: WeatherGrid | undefined,
  parsedSeries: PointConditions[] | undefined,
  parsedPos: [number, number] | undefined,
  selectedTime: number,
  targetMs: number,
  hasProvider: boolean,
): PointConditions[] {
  if (hasProvider && parsedSeries) {
    const seenTimes = new Set<number>();
    const providerRows = parsedSeries
      .filter(
        (conditions) =>
          Number.isFinite(conditions.timeMs) &&
          conditions.timeMs >= targetMs &&
          hasData(conditions),
      )
      .sort((a, b) => a.timeMs - b.timeMs)
      .filter((conditions) => {
        if (seenTimes.has(conditions.timeMs)) return false;
        seenTimes.add(conditions.timeMs);
        return true;
      })
      .slice(0, FORECAST_STEPS)
      .map((provider) => mergeConditions(freeAtTime(grid, parsedPos, provider.timeMs), provider))
      .filter((row): row is PointConditions => !!row);
    if (providerRows.length > 0) return providerRows;
  }
  if (!parsedPos) return [];
  const [lat, lon] = parsedPos;
  return freeForecast(grid, lat, lon, selectedTime);
}

export function tendencyText(
  grid: WeatherGrid | undefined,
  parsedPos: [number, number] | undefined,
  targetMs: number,
  units: UnitsSelection,
): string | undefined {
  if (!parsedPos || !grid) return undefined;
  const [lat, lon] = parsedPos;
  const deltaPa = pressureTrendPa(grid, lon, lat, targetMs);
  if (deltaPa === undefined) return undefined;
  const deltaHpa = deltaPa / PA_PER_HPA;
  if (Math.abs(deltaHpa) < 0.5) return 'steady';
  const word = deltaHpa > 0 ? 'rising' : 'falling';
  return `${word} ${pressureDeltaText(deltaPa, units)}/${PRESSURE_TREND_WINDOW_H} h`;
}
