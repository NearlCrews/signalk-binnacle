<script lang="ts">
import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
import { onDestroy, onMount, untrack } from 'svelte';
import type { UnitsStore } from '$entities/units';
import type { WeatherStore } from '$entities/weather';
import { quantizeLatLonKey } from '$shared/geo';
import { Clock, formatDayClock, MINUTE_MS } from '$shared/lib';
import type { BarometerTendency } from './barometer-trend.svelte';
import ConditionsBlock from './ConditionsBlock.svelte';
import ForecastList from './ForecastList.svelte';
import {
  pickForecast,
  separateObservedConditions,
  tendencyText as tendencyTextFor,
} from './forecast-series';

import {
  createPointConditionsLoader,
  type PointConditionsLoader,
  pointConditionsKey,
  WARNING_REFRESH_MS,
  type WarningAvailability,
} from './point-conditions';
import {
  conditionsFromSignalK,
  normalizeSignalKForecasts,
  normalizeWeatherWarnings,
  OBSERVATION_STALE_MS,
  type PointConditions,
  pickProviderEntry,
  providerDisplayName,
  type SignalKWeatherData,
  type WeatherWarning,
  weatherWarningIdentity,
} from './signalk-weather';
import { activeWarnings } from './warning-severity';
import { conditionsFromReadout, provenanceLabel, readoutAtBracket } from './weather-readout';

interface Props {
  origin: string;
  token?: string;
  // The stable API/cache key and the human-readable source label are separate.
  providerId?: string;
  providerName?: string;
  position?: { latitude: number; longitude: number };
  positionUnavailableReason?: string;
  store: WeatherStore;
  units: UnitsStore;
  // The point-conditions loader, constructed once by the host so reopening the panel reuses one
  // persisted-cache connection instead of opening a fresh one per mount. Falls back to a local
  // instance when a host does not supply it (tests, standalone use).
  pointLoader?: PointConditionsLoader;
  // The boat's own barometer tendency, measured aboard, independent of the forecast slider.
  measuredTendency?: BarometerTendency;
}

const {
  origin,
  token,
  providerId,
  providerName,
  position,
  positionUnavailableReason,
  store,
  units,
  pointLoader: pointLoaderProp,
  measuredTendency = undefined,
}: Props = $props();

// A coarse minute tick so the "is the target near now" check and the now-fallback target both stay
// live when no grid is loaded. A bare Date.now() inside the deriveds below would freeze at mount,
// since nothing else changes to re-run them, and observations would misclassify as forecasts.
const clock = new Clock(MINUTE_MS);
onDestroy(() => clock.dispose());

// Fetches the provider's point answers and persists them, so a panel opened with a failed or
// absent network replays the last conditions for the spot (within the hour) instead of going blank.
// Derived from the prop so a host-supplied loader is used live; the local fallback (tests, standalone
// use) is built lazily and memoized, so even if the derived recomputes it cannot open a second
// IndexedDB connection.
let ownLoader: PointConditionsLoader | undefined;
function fallbackLoader(): PointConditionsLoader {
  ownLoader ??= createPointConditionsLoader();
  return ownLoader;
}
const pointLoader = $derived(pointLoaderProp ?? fallbackLoader());

let loading = $state(false);
let loadError = $state<string | undefined>();
// The provider's raw answers, kept as data so the conditions DERIVE from them and the selected
// time: scrubbing the slider re-picks the step without refetching. A transient provider failure
// replays the spot's persisted answers while they are within the hour, and past that leaves these
// undefined so the panel falls through to the time-reactive free grid instead of freezing a
// one-shot sample on screen.
let obsData = $state<SignalKWeatherData | undefined>();
let seriesData = $state<SignalKWeatherData[] | undefined>();
let warnings = $state<WeatherWarning[]>([]);
let warningAvailability = $state<WarningAvailability>('unavailable');
let warningsFetchedAt = $state<number | undefined>();
let activeRequestKey = $state('');
let observationStatus = $state<'success' | 'empty' | 'failure' | 'unsupported'>('empty');
let forecastStatus = $state<'success' | 'empty' | 'failure' | 'unsupported'>('empty');
// A sequence guard so a slow earlier load cannot overwrite a newer one.
let seq = 0;
let warningSeq = 0;
let warningsPending = $state(false);
let loadKey = '';
let warningsAttemptedAt = 0;
let conditionsAttemptedAt = 0;
let conditionsPending = false;
let acceptedToken: string | undefined;
let foreground = $state(true);
const CONDITIONS_REFRESH_MS = 10 * MINUTE_MS;
const CONDITIONS_RETRY_MS = MINUTE_MS;

onMount(() => {
  const update = () => {
    foreground = document.visibilityState !== 'hidden';
    refreshConditions();
  };
  document.addEventListener('visibilitychange', update);
  window.addEventListener('focus', update);
  return () => {
    document.removeEventListener('visibilitychange', update);
    window.removeEventListener('focus', update);
  };
});
onDestroy(() => {
  seq += 1;
  warningSeq += 1;
});

// providerName alone remains accepted while the host migrates from its former id-in-name contract.
const effectiveProviderId = $derived(providerId ?? providerName);
// A provider's own display name when it publishes one, else the id resolved to a friendly name.
// providerName alone is still accepted as the id, which is why it can land on either side.
const providerLabel = $derived(
  providerName ?? (effectiveProviderId ? providerDisplayName(effectiveProviderId) : undefined),
);

// A position rounded to about 110 m, kept as a string so the $derived halts propagation when the
// rounded value is unchanged: the fix jitters every GPS delta, and a fresh tuple each tick would
// refetch (and burst provider 400s), but an equal string does not. parsedPos parses it back, so it
// too only changes when the rounded position does; weather does not change within 110 m.
const posKey = $derived(position ? quantizeLatLonKey(position) : '');

const parsedPos = $derived<[number, number] | undefined>(
  posKey ? (posKey.split(',').map(Number) as [number, number]) : undefined,
);

// Context changes fetch immediately. A stationary open panel refreshes on a bounded cadence;
// focus is an opportunity to refresh, not permission to bypass that cadence.
$effect(() => {
  void clock.now;
  void foreground;
  const pos = parsedPos;
  const provider = effectiveProviderId;
  const currentToken = token;
  // Without a position there is nothing to ask for: clear any stale answers (a provider that
  // disappears at runtime must not keep its warnings on screen).
  if (!pos) {
    clear();
    return;
  }
  const [lat, lon] = pos;
  const requestKey = pointConditionsKey(provider, lat, lon);
  if (requestKey === loadKey && currentToken === acceptedToken) {
    untrack(refreshConditions);
    return;
  }
  const changedLocation = requestKey !== loadKey;
  loadKey = requestKey;
  acceptedToken = currentToken;
  if (changedLocation) clearForRequest(requestKey);
  // No provider still gets the free point-alert fallback: warnings alone ride the providerless
  // request while conditions stay with the grid.
  if (provider) untrack(() => void loadProvider(provider, lat, lon));
  else void refreshWarnings(undefined, lat, lon, requestKey);
});

function refreshConditions(): void {
  const pos = parsedPos;
  const provider = effectiveProviderId;
  if (!foreground || !pos || !provider || conditionsPending) return;
  const interval = loadError ? CONDITIONS_RETRY_MS : CONDITIONS_REFRESH_MS;
  if (Date.now() - conditionsAttemptedAt < interval) return;
  void loadProvider(provider, pos[0], pos[1]);
}

function clearForRequest(requestKey: string): void {
  seq += 1;
  warningSeq += 1;
  warningsPending = false;
  activeRequestKey = requestKey;
  obsData = undefined;
  seriesData = undefined;
  warnings = [];
  warningAvailability = 'unavailable';
  warningsFetchedAt = undefined;
  observationStatus = 'empty';
  forecastStatus = 'empty';
  warningsAttemptedAt = 0;
  conditionsPending = false;
  loading = false;
  loadError = undefined;
}

function clear(): void {
  seq += 1; // an in-flight provider load must not repopulate what was just cleared
  obsData = undefined;
  seriesData = undefined;
  warnings = [];
  warningAvailability = 'unavailable';
  warningsFetchedAt = undefined;
  warningsPending = false;
  activeRequestKey = '';
  loadKey = '';
  conditionsPending = false;
  observationStatus = 'empty';
  forecastStatus = 'empty';
  warningSeq += 1;
  loading = false;
  loadError = undefined;
}

async function loadProvider(provider: string, lat: number, lon: number): Promise<void> {
  const mine = ++seq;
  const warningMine = ++warningSeq;
  warningsPending = false;
  conditionsAttemptedAt = Date.now();
  warningsAttemptedAt = conditionsAttemptedAt;
  conditionsPending = true;
  loading = true;
  loadError = undefined;
  try {
    const point = await pointLoader.load(origin, provider, lat, lon, token);
    if (mine !== seq || point.requestKey !== activeRequestKey) return;
    if (point.observationStatus !== 'failure' || point.obs) obsData = point.obs;
    if (point.forecastStatus !== 'failure' || point.series) {
      seriesData = point.series ? normalizeSignalKForecasts(point.series) : undefined;
    }
    observationStatus = point.observationStatus;
    forecastStatus = point.forecastStatus;
    if (warningMine === warningSeq) {
      warnings = normalizeWeatherWarnings(point.warnings ?? []);
      warningAvailability = point.warningAvailability;
      warningsFetchedAt = point.warningsFetchedAt;
    }
    const failed = [
      point.observationStatus === 'failure' ? 'observations' : undefined,
      point.forecastStatus === 'failure' ? 'forecasts' : undefined,
    ].filter(Boolean);
    if (failed.length > 0) {
      loadError = `Weather ${failed.join(' and ')} could not refresh. Last accepted data, when available, stays visible. Check the connection or provider access, then retry.`;
    }
  } catch {
    if (mine !== seq) return;
    observationStatus = 'failure';
    forecastStatus = 'failure';
    if (warningMine === warningSeq) {
      warningAvailability = warnings.length > 0 ? 'stale' : 'unavailable';
    }
    loadError = 'Weather conditions could not be loaded.';
  } finally {
    if (mine === seq) {
      loading = false;
      conditionsPending = false;
    }
  }
}

function retryProvider(): void {
  const pos = parsedPos;
  const provider = effectiveProviderId;
  if (!pos || !provider) return;
  const [lat, lon] = pos;
  if (conditionsPending) return;
  void loadProvider(provider, lat, lon);
}

// Warnings change independently of forecast series. Refresh them on a bounded cadence without
// refetching conditions, and reject any answer for a position/provider key that is no longer active.
$effect(() => {
  const now = clock.now;
  const pos = parsedPos;
  const provider = effectiveProviderId;
  if (!foreground || !pos || !activeRequestKey || conditionsPending) return;
  if (now - Math.max(warningsFetchedAt ?? 0, warningsAttemptedAt) < WARNING_REFRESH_MS) return;
  const [lat, lon] = pos;
  warningsAttemptedAt = now;
  void refreshWarnings(provider, lat, lon, activeRequestKey);
});

async function refreshWarnings(
  provider: string | undefined,
  lat: number,
  lon: number,
  requestKey: string,
): Promise<void> {
  const mine = ++warningSeq;
  warningsPending = true;
  warningsAttemptedAt = Date.now();
  try {
    const point = await pointLoader.loadWarnings(origin, provider, lat, lon, token);
    if (mine !== warningSeq || requestKey !== activeRequestKey || point.requestKey !== requestKey)
      return;
    warnings = normalizeWeatherWarnings(point.warnings ?? []);
    warningAvailability = point.warningAvailability;
    warningsFetchedAt = point.warningsFetchedAt;
  } catch {
    if (mine !== warningSeq || requestKey !== activeRequestKey) return;
    warningAvailability = warnings.length > 0 ? 'stale' : 'unavailable';
  } finally {
    if (mine === warningSeq) warningsPending = false;
  }
}

function retryWarnings(): void {
  if (conditionsPending || warningsPending || !parsedPos || !activeRequestKey) return;
  void refreshWarnings(effectiveProviderId, parsedPos[0], parsedPos[1], activeRequestKey);
}

// The time the conditions answer for: the scrubbed forecast time once a grid exists, otherwise now.
const targetMs = $derived(store.grid ? store.selectedTime : clock.now);

// The provider's answer for the target time: the latest observation when the target is near now,
// else the bounded nearest forecast step (never an entry days from the target).
const providerCurrent = $derived.by<{ cond: PointConditions; observed: boolean } | undefined>(
  () => {
    if (!effectiveProviderId) return undefined;
    const picked = pickProviderEntry(obsData, seriesData, targetMs, clock.now);
    return picked
      ? { cond: conditionsFromSignalK(picked.entry), observed: picked.observed }
      : undefined;
  },
);

// The free-grid sample at the vessel, blended across the time bracket like the drawn fields.
const freeCurrent = $derived.by<PointConditions | undefined>(() => {
  if (!parsedPos || !store.grid) return undefined;
  const [lat, lon] = parsedPos;
  const r = readoutAtBracket(store.grid, lon, lat, store.bracket);
  return r
    ? { ...conditionsFromReadout(r, store.selectedTime), provenance: 'Open-Meteo' }
    : undefined;
});

const conditionGroups = $derived(separateObservedConditions(freeCurrent, providerCurrent));
const current = $derived(conditionGroups.current);
const currentObserved = $derived(!!providerCurrent?.observed && current?.provenance === 'provider');
const observationAgeMs = $derived(
  currentObserved && current ? Math.max(0, clock.now - current.timeMs) : undefined,
);
const currentCached = $derived(
  (current?.provenance !== 'provider' && store.status === 'stale') ||
    (current?.provenance !== 'Open-Meteo' &&
      (currentObserved ? observationStatus === 'failure' : forecastStatus === 'failure')),
);
const currentStale = $derived(currentCached || (observationAgeMs ?? 0) >= OBSERVATION_STALE_MS);
const sourceLabel = $derived(provenanceLabel(current, providerLabel));

// The barometric tendency, the datum a sailor actually decides by. The provider's qualitative
// string wins when present; otherwise the trailing 3-hour delta computed from the free grid.
const tendencyText = $derived(
  providerCurrent?.cond.pressureTendency ||
    tendencyTextFor(store.grid, parsedPos, targetMs, units.profile),
);

// Parsed once per fetch, so scrubbing (700 ms ticks during playback) filters a stable array
// instead of re-parsing twelve dates per step.
const parsedSeries = $derived(seriesData?.map(conditionsFromSignalK));

// The forecast rows and the window they span; the provider series wins when it carries usable rows,
// otherwise the free grid answers.
const forecastPick = $derived(
  pickForecast(
    store.grid,
    parsedSeries,
    parsedPos,
    store.selectedTime,
    targetMs,
    !!effectiveProviderId,
  ),
);
const forecast = $derived(forecastPick.rows);
const forecastHorizonH = $derived(forecastPick.horizonH);

const sortedWarnings = $derived(activeWarnings(warnings, clock.now));
const warningsAgeMinutes = $derived(
  warningsFetchedAt === undefined
    ? undefined
    : Math.max(0, Math.floor((clock.now - warningsFetchedAt) / MINUTE_MS)),
);

const untilLabel = (endTime: string): string => formatDayClock(Date.parse(endTime));
</script>

<section class="conditions popover-card" aria-label="Conditions at the vessel">
  <header class="cond-head">
    <span class="caps-label">Here</span>
    <span class="cond-source">{sourceLabel}</span>
  </header>

  {#if !position}
    <p class="muted-note" role="status">
      {positionUnavailableReason ?? 'Waiting for a vessel position.'}
    </p>
  {:else}
    {#if loadError}
      <p class="alert-note" role="alert">{loadError}</p>
      <button type="button" class="btn btn-ghost" disabled={loading} onclick={retryProvider}>
        Retry
      </button>
    {/if}
    {#if sortedWarnings.length > 0}
      <ul class="warnings bare-list" role="alert">
        {#each sortedWarnings as w, index (`${weatherWarningIdentity(w)}:${index}`)}
          {@const until = untilLabel(w.endTime)}
          <li class="alert-note alert-note--filled icon-note warning">
            <TriangleAlert size={14} aria-hidden="true" />
            <span>
              <b>{w.type}</b>
              {w.details}
              <span class="warning-meta"> {w.source}{until ? ` · until ${until}` : ''} </span>
            </span>
          </li>
        {/each}
      </ul>
      {#if warningAvailability === 'stale'}
        <p class="muted-note">
          Warnings cached{warningsAgeMinutes !== undefined ? ` ${warningsAgeMinutes} min ago` : ''};
          refresh failed.
        </p>
      {/if}
    {:else if (loading || warningsPending) && warningAvailability === 'unavailable'}
      <p class="muted-note" role="status">Checking weather warnings…</p>
    {:else if !effectiveProviderId}
      <!-- Silence must be labeled: an empty list would read as "no warnings active" when the free
           point-alert source simply has no coverage here. -->
      {#if warningAvailability === 'fresh'}
        <p class="muted-note" role="status">No active warnings for this position.</p>
      {:else if warningAvailability === 'stale'}
        <p class="muted-note" role="status">Cached warnings may be stale; refresh failed.</p>
      {:else}
        <p class="muted-note" role="status">
          No warnings coverage here without a weather provider.
        </p>
      {/if}
    {:else if warningAvailability === 'unavailable'}
      <p class="muted-note">Warnings unavailable from this provider.</p>
    {:else if warningAvailability === 'stale'}
      <p class="muted-note">Cached warnings may be stale; refresh failed.</p>
    {:else}
      <p class="muted-note">
        No active warnings{warningsAgeMinutes !== undefined
          ? ` · checked ${warningsAgeMinutes} min ago`
          : ''}.
      </p>
    {/if}

    {#if !loadError &&
      !loading &&
      (warningAvailability === 'stale' ||
        (effectiveProviderId && warningAvailability === 'unavailable'))}
      <button
        type="button"
        class="btn btn-ghost"
        disabled={warningsPending}
        aria-label="Retry weather warnings"
        onclick={retryWarnings}
      >
        Retry
      </button>
    {/if}

    {#if current}
      <ConditionsBlock
        {current}
        observed={currentObserved}
        stale={currentStale}
        cached={currentCached}
        {observationAgeMs}
        tendencyText={currentObserved ? providerCurrent?.cond.pressureTendency : tendencyText}
        source={sourceLabel}
        {measuredTendency}
        {units}
      />
      {#if conditionGroups.model}
        <p class="caps-label">Model forecast, not observed</p>
        <ConditionsBlock
          current={conditionGroups.model}
          observed={false}
          source="Open-Meteo"
          stale={store.status === 'stale'}
          cached={store.status === 'stale'}
          {units}
        />
      {/if}
    {:else if loading}
      <p class="muted-note" role="status">Loading conditions…</p>
    {:else if !effectiveProviderId && !store.grid}
      <p class="muted-note" role="status">Turn on a weather layer to load conditions.</p>
    {:else}
      <p class="muted-note" role="status">No conditions for this point.</p>
    {/if}

    {#if forecast.length > 0}
      <ForecastList
        {forecast}
        horizonH={forecastHorizonH}
        {units}
        {providerLabel}
        grid={store.grid}
        gridPosition={parsedPos}
      />
    {/if}
  {/if}
</section>

<style>
/* The floating frame is the shared .popover-card; only the column layout, sizing, scroll, padding,
   and text color stay scoped here. */
.conditions {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  inline-size: 15rem;
  max-block-size: 100%;
  overflow-y: auto;
  padding: var(--space-2) 0.6rem;
  color: var(--text);
}
.cond-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-2);
}
.cond-source {
  font-size: var(--text-xs);
  color: var(--text-muted);
}
.warnings {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}
/* The warning banner reuses .alert-note .alert-note--filled for the alarm border, radius, alarm-tint
   fill, text color, and the small-panel body size (text-sm, never the smallest tier, since a gale
   advisory must stay readable on a pitching deck), and .icon-note for the icon-and-text row; only
   the tighter padding and the alarm icon color are scoped here. */
.warning {
  padding: 0.35rem 0.45rem;
}
.warning :global(svg) {
  color: var(--alarm);
}
/* Let a long unbroken provider string wrap rather than overflow the fixed-width conditions panel. */
.warning span {
  min-inline-size: 0;
  overflow-wrap: anywhere;
}
.warning-meta {
  display: block;
  font-size: var(--text-xs);
  color: var(--text-muted);
}
/* On a phone the conditions span the weather panel's width as a bottom sheet rather than a fixed
   15rem card that would cover most of the small map. */
@media (max-width: 600px) {
  .conditions {
    inline-size: 100%;
    max-block-size: calc(45 * var(--dvh));
  }
}
</style>
