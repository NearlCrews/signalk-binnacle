<script lang="ts">
import { untrack } from 'svelte';
import type { AisTargets } from '$entities/ais';
import type { CollisionAssessment } from '$entities/collision';
import type { UnitsStore } from '$entities/units';
import type { OwnVessel } from '$entities/vessel';
import type { LatLon } from '$shared/geo';
import type { ReactiveClock } from '$shared/lib';
import {
  capitalize,
  formatBearingOr,
  formatNm,
  formatSpeedOr,
  formatTcpaMin,
  metersOrNmParts,
  speedUnit,
} from '$shared/lib';
import type { ConnectionPhase } from '$shared/signalk';
import { SearchInput, SlideOver } from '$shared/ui';
import AisStreamNote from './AisStreamNote.svelte';
import AisTargetDetail from './AisTargetDetail.svelte';
import {
  type AisRiskFilter,
  type AisSort,
  aisKindLabel,
  assessmentGaps,
  buildAisRows,
  MAX_AIS_LIST_ROWS,
} from './ais-rows';

interface Props {
  aisTargets: AisTargets;
  vessel: OwnVessel;
  // The app-wide 1 Hz clock, which paces how often the rows are rebuilt.
  clock: ReactiveClock;
  collision: CollisionAssessment;
  units: UnitsStore;
  connectionPhase: ConnectionPhase;
  selectedId?: string;
  onSelect: (id: string | undefined) => void;
  // Fly the chart to a tapped target.
  onLocate: (position: LatLon) => void;
  onClose: () => void;
  onBack?: () => void;
}

const {
  aisTargets,
  vessel,
  clock,
  collision,
  units,
  connectionPhase,
  selectedId,
  onSelect,
  onLocate,
  onClose,
  onBack,
}: Props = $props();

let sort = $state<AisSort>('range');
let query = $state('');
let riskFilter = $state<AisRiskFilter>('all');

const SORTS: { id: AisSort; label: string }[] = [
  { id: 'range', label: 'Distance' },
  { id: 'cpa', label: 'CPA' },
  { id: 'name', label: 'Name' },
];
const RISK_FILTERS: { id: AisRiskFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'danger', label: 'Collision risks' },
  { id: 'warning', label: 'Getting close' },
];

const parsedOwn = $derived(vessel.coarsePosition);
// Keep the preference, but show the order the list actually uses until GPS recovers.
const effectiveSort = $derived(sort === 'range' && !parsedOwn ? 'name' : sort);
// Traffic churn is coalesced to the shared 1 Hz floor rather than followed per worker flush. In a
// busy anchorage the store's version advances several times a second, and every advance would
// re-filter and re-sort hundreds of rows for a list a navigator glances at. The cadence comes from
// the app-wide clock, which already ticks at that interval, so this panel owns no timer of its own.
// The version is read inside untrack so only the tick drives it; the selected target below stays
// live, since one open detail row is cheap and should be current.
const targets = $derived.by(() => {
  void clock.now;
  // The full chart-visible set: vessels plus navigation aids and SAR targets, tagged per row.
  return untrack(() => aisTargets.all());
});
const targetCount = $derived(targets.length);
const matchingRows = $derived(
  buildAisRows(
    targets,
    parsedOwn,
    collision.assessment.contacts,
    effectiveSort,
    query,
    riskFilter,
    collision.assessment.unassessed,
  ),
);
const rows = $derived(matchingRows.slice(0, MAX_AIS_LIST_ROWS));
const unassessedRows = $derived(matchingRows.filter((row) => row.unassessedReason !== undefined));
const selectedTarget = $derived(selectedId ? aisTargets.find(selectedId) : undefined);
const selectedRow = $derived(
  selectedTarget
    ? buildAisRows(
        [selectedTarget],
        parsedOwn,
        collision.assessment.contacts,
        effectiveSort,
        '',
        'all',
        collision.assessment.unassessed,
      )[0]
    : undefined,
);
const subtitle = $derived(
  query.trim() || riskFilter !== 'all'
    ? `${matchingRows.length} of ${targetCount} ${targetCount === 1 ? 'target' : 'targets'}`
    : `${targetCount} ${targetCount === 1 ? 'target' : 'targets'}`,
);

$effect(() => {
  if (selectedId && !selectedTarget) untrack(() => onSelect(undefined));
});
</script>

<SlideOver
  title="Nearby vessels (AIS)"
  {subtitle}
  closeLabel="Close nearby vessels"
  {onClose}
  onBack={selectedRow ? undefined : onBack}
  bodyFlex
>
  {#if selectedRow}
    <AisTargetDetail
      row={selectedRow}
      {units}
      {connectionPhase}
      onBack={() => onSelect(undefined)}
      {onLocate}
    />
  {:else}
    <AisStreamNote {connectionPhase} />
    <p class="muted-note">
      Other boats and navigation aids broadcasting over the automatic identification system (AIS).
      Search by name or Maritime Mobile Service Identity (MMSI), or tap a target on the chart.
    </p>
    {#if unassessedRows.length > 0}
      <p class="alert-note" role="status">
        Collision assessment is degraded. {unassessedRows.length}
        {unassessedRows.length === 1 ? 'target is' : 'targets are'} unassessed.
        {unassessedRows.some((row) => row.unassessedReason === 'own-fix-lost')
          ? assessmentGaps['own-fix-lost']
          : 'Target course or motion data is missing or stale.'}
        Risk filters keep these targets visible.
      </p>
    {/if}
    {#if !parsedOwn}
      <p class={vessel.positionStale ? 'alert-note' : 'muted-note'} role="status">
        {vessel.positionStale ? 'Own GPS fix is stale.' : 'Waiting for own GPS position.'}
        Distance and bearing are unavailable.
        {#if sort === 'range'}
          The list is ordered by name until a fresh fix arrives.
        {/if}
      </p>
    {/if}
    <SearchInput
      bind:value={query}
      placeholder="Search vessel name or MMSI"
      ariaLabel="Search nearby vessels by name or MMSI"
      clearLabel="Clear the vessel search"
    />
    <div class="nav-sort">
      <span class="caps-label">Risk filter</span>
      <div class="segmented" role="group" aria-label="Filter vessels by collision risk">
        {#each RISK_FILTERS as option (option.id)}
          <button
            type="button"
            class="btn"
            class:is-on={riskFilter === option.id}
            aria-pressed={riskFilter === option.id}
            onclick={() => (riskFilter = option.id)}
          >
            {option.label}
          </button>
        {/each}
      </div>
    </div>
    <div class="nav-sort">
      <span class="caps-label">Sort by</span>
      <div class="segmented" role="group" aria-label="Sort vessels by">
        {#each SORTS as option (option.id)}
          <button
            type="button"
            class="btn"
            class:is-on={effectiveSort === option.id}
            aria-pressed={effectiveSort === option.id}
            disabled={option.id === 'range' && !parsedOwn}
            onclick={() => (sort = option.id)}
          >
            {option.label}
          </button>
        {/each}
      </div>
    </div>
    {#if rows.length === 0}
      <p class="muted-note" role="status">
        {targetCount > 0
          ? 'No vessels match the current search and risk filter. Clear the search or choose All.'
          : connectionPhase === 'open'
            ? 'No AIS targets are available right now. This list fills as traffic is received.'
            : connectionPhase === 'connecting'
              ? 'Connecting to Signal K. AIS targets will appear when the stream opens.'
              : 'No AIS targets were received before the stream dropped.'}
      </p>
    {:else}
      <ul class="nav-list bare-list" aria-label="Nearby vessels">
        {#each rows as row (row.id)}
          {@const range = metersOrNmParts(row.rangeMeters, units.mode)}
          <li>
            <button
              type="button"
              class="nav-row"
              title="Open details for {row.label}"
              onclick={() => onSelect(row.id)}
            >
              <span class="nav-head">
                <span
                  class="nav-name"
                  class:sev-danger={row.severity === 'danger'}
                  class:sev-warning={row.severity === 'warning'}
                >
                  {row.label}
                </span>
                {#if row.kind !== 'vessel'}
                  <span class="caps-label">{aisKindLabel(row.kind)}</span>
                {/if}
                {#if row.offPosition}
                  <span class="badge badge--alarm badge--caps">Off position</span>
                {:else if row.virtual}
                  <span class="caps-label">Virtual</span>
                {/if}
                {#if row.navigationState}
                  <span class="caps-label">{capitalize(row.navigationState)}</span>
                {/if}
                <!-- The risk badge holds the row's trailing edge, at one x down the list. -->
                {#if row.severity === 'danger'}
                  <span class="badge badge--alarm badge--caps risk">Collision risk</span>
                {:else if row.severity === 'warning'}
                  <span class="badge badge--warning badge--caps risk">Getting close</span>
                {:else if row.unassessedReason}
                  <span
                    class="badge badge--warning badge--caps risk"
                    title={assessmentGaps[row.unassessedReason]}
                  >
                    Unassessed
                  </span>
                {/if}
              </span>
              <!-- Fixed slots, the same six in every row with a dash where a target has no value, so
                   distance, CPA, and TCPA stack in columns down the list. -->
              <span class="nav-metrics ais-metrics">
                <span class="nav-metric"
                  >Distance <b class="num">{range.value}</b> {range.unit}</span
                >
                <span class="nav-metric" title="Bearing in degrees true"
                  >Bearing <b class="num">{formatBearingOr(row.bearingRad)}</b>
                  {row.bearingRad === undefined ? '' : '°T'}</span
                >
                <span class="nav-metric" title="Speed over ground"
                  >Speed
                  <b class="num"
                    >{row.kind === 'aton' ? '--' : formatSpeedOr(row.sogMps, units.profile)}</b
                  >
                  {row.kind === 'aton' ? '' : speedUnit(units.profile)}</span
                >
                <span class="nav-metric" title="Closest point of approach"
                  >CPA
                  <b class="num">{row.cpaMeters === undefined ? '--' : formatNm(row.cpaMeters)}</b>
                  {row.cpaMeters === undefined ? '' : 'nm'}</span
                >
                {#if row.receding}
                  <span
                    class="nav-metric"
                    title="This vessel has passed its closest point and is opening"
                    >TCPA <b class="num">Passed</b></span
                  >
                {:else}
                  <span class="nav-metric" title="Time to closest point of approach"
                    >TCPA
                    <b class="num"
                      >{row.tcpaSeconds === undefined ? '--' : formatTcpaMin(row.tcpaSeconds, 1)}</b
                    >
                    {row.tcpaSeconds === undefined ? '' : 'min'}</span
                  >
                {/if}
                <span class="nav-metric" title="Heading, true"
                  >HDG <b class="num">{formatBearingOr(row.headingRad)}</b>
                  {row.headingRad === undefined ? '' : '°T'}</span
                >
                {#if row.destination}
                  <span class="nav-metric dest" title="Reported voyage destination"
                    >Dest <b class="num">{row.destination}</b></span
                  >
                {/if}
              </span>
            </button>
          </li>
        {/each}
      </ul>
      {#if matchingRows.length > MAX_AIS_LIST_ROWS}
        <p class="muted-note" role="status">
          Showing the first {MAX_AIS_LIST_ROWS} of {matchingRows.length} matches. Search or filter
          to narrow the results.
        </p>
      {/if}
    {/if}
  {/if}
</SlideOver>

<style>
/* The vessel name and its plain risk badge share a baseline row so the collision state is named in
   words next to the name, not conveyed by the name color alone; the badge holds the trailing edge. */
.nav-head {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  overflow-wrap: anywhere;
  gap: var(--space-2);
}
.nav-head .nav-name {
  flex: 1 1 7rem;
  min-inline-size: 0;
}
.risk {
  margin-inline-start: auto;
}
/* Equal columns of fixed slots (Distance, Bearing, Speed, then CPA, TCPA, HDG) with the
   destination on its own line, so every row's readouts share the same columns. */
.ais-metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, max(5.5rem, 28%)), 1fr));
  overflow-wrap: anywhere;
}
.ais-metrics .dest {
  grid-column: 1 / -1;
}
</style>
