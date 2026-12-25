<script lang="ts">
import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
import Settings2 from '@lucide/svelte/icons/settings-2';
import SkipBack from '@lucide/svelte/icons/skip-back';
import SkipForward from '@lucide/svelte/icons/skip-forward';
import X from '@lucide/svelte/icons/x';
import { onDestroy, tick } from 'svelte';
import {
  ARRIVAL_CIRCLE_MAX_METERS,
  ARRIVAL_CIRCLE_MIN_METERS,
  type CourseGuidance,
} from '$entities/course';
import {
  clockTimeParts,
  formatBearingOr,
  formatDuration,
  formatNmOr,
  formatSpeedOr,
  lengthFromDisplay,
  lengthToDisplay,
  lengthUnit,
  nauticalMilesToMeters,
  PLACEHOLDER,
  parseLocalMinute,
  speedUnit,
  toLocalInputValue,
  type UnitsSelection,
} from '$shared/lib';
import { steerSide } from '$shared/nav';
import {
  AnchoredMenu,
  ArmedButton,
  ConfirmArm,
  preventRepeatActivation,
  restoreFocusAfterCancel,
  UnitField,
} from '$shared/ui';
import type { RouteProgress } from './route-progress';

interface Props {
  guidance: CourseGuidance;
  // The per-category display profile (or coarse mode), used at the display edge only.
  units: UnitsSelection;
  // Whole-route distance and time to go across the legs still ahead, shown as a passage arrival
  // readout when a multi-leg route is active. Undefined for a single leg, where the per-leg numbers
  // already say it.
  routeProgress?: RouteProgress;
  // The off-course monitor's held judgment; true puts the cross-track readout in the alarm
  // treatment. The tone, mute, and announcement stay with the monitor, so the strip only shows.
  xteAlarming?: boolean;
  onStop: () => void;
  // Skip the active waypoint forward (1) or back (-1) along the route.
  onSkip?: (delta: number) => void;
  // The course-settings writes, boat-wide through the v2 Course API so every station reads the
  // same values back off the stream. Absent handlers hide their controls (and the popover when
  // none is wired).
  onSetArrivalCircle?: (meters: number) => void;
  onRestartCourse?: () => void;
  // Undefined clears the target, so a helm can withdraw a planned arrival as well as set one.
  onSetTargetArrivalTime?: (when: Date | undefined) => void;
}

const {
  guidance,
  units,
  routeProgress,
  xteAlarming = false,
  onStop,
  onSkip,
  onSetArrivalCircle,
  onRestartCourse,
  onSetTargetArrivalTime,
}: Props = $props();

// Stop ends navigation for the whole boat, and it sits beside the waypoint-skip pair, so it arms a
// confirm step instead of firing on a single tap; the arm times out back to plain Stop on its own.
const stopArm = new ConfirmArm();
onDestroy(() => stopArm.disarm());
const actionContext = $derived(guidance.actionContext);
let stopContext: string | undefined;
let restartContext: string | undefined;

function tapStop(): void {
  restartArm.disarm();
  if (stopContext !== actionContext) stopArm.disarm();
  stopContext = actionContext;
  if (stopArm.tap()) onStop();
}

const hasCourseSettings = $derived(
  onSetArrivalCircle !== undefined ||
    onRestartCourse !== undefined ||
    onSetTargetArrivalTime !== undefined,
);
let settingsOpen = $state(false);
let settingsSurface = $state<HTMLElement>();
let settingsHeading = $state<HTMLElement>();
let arrivalError = $state(false);
let settingsTrigger = $state<HTMLElement | undefined>();

// Restart moves the leg origin to the boat and zeroes cross-track error for every station, so it
// arms like Stop rather than firing on a single tap. The arm clears with the popover, so a stale
// "Restart from here?" cannot wait behind a closed menu.
const restartArm = new ConfirmArm();
onDestroy(() => restartArm.disarm());

function closeSettings(): void {
  restartArm.disarm();
  arrivalError = false;
  settingsOpen = false;
  void restoreFocusAfterCancel(() => settingsTrigger, settingsSurface);
}

function toggleSettings(): void {
  stopArm.disarm();
  if (settingsOpen) closeSettings();
  else settingsOpen = true;
}

function tapRestart(): void {
  stopArm.disarm();
  if (restartContext !== actionContext) restartArm.disarm();
  restartContext = actionContext;
  if (restartArm.tap()) {
    onRestartCourse?.();
    closeSettings();
  }
}

$effect(() => {
  if (stopContext !== actionContext) stopArm.disarm();
  if (restartContext !== actionContext) restartArm.disarm();
});

// The streamed target arrival instant rendered in the field's own local-time vocabulary; empty when
// none is set. datetime-local carries no zone, so the ISO instant is spelled in this display's zone.
const targetArrivalLocal = $derived.by(() => {
  const iso = guidance.targetArrivalTimeIso;
  if (!iso) return '';
  return toLocalInputValue(new Date(iso).getTime());
});

function commitTargetArrival(event: Event): void {
  const input = event.currentTarget as HTMLInputElement;
  const when = parseLocalMinute(input.value);
  arrivalError = !input.validity.valid || (input.value !== '' && when === undefined);
  if (!arrivalError) onSetTargetArrivalTime?.(when === undefined ? undefined : new Date(when));
  // Snap back to the effective value after the caller has its say, the UnitField contract, so a
  // refused write never leaves the field desynced from what the boat is actually using.
  void tick().then(() => {
    input.value = targetArrivalLocal;
  });
}

// The side to steer toward to return to the track. The cross-track sign convention lives in
// steerSide; absent or zero error yields null (no marker). Shared by the L/R marker and the CDI needle.
const side = $derived(steerSide(guidance.crossTrackErrorMeters ?? Number.NaN));

const steer = $derived.by<'L' | 'R' | null>(() => {
  if (side === null) return null;
  return side === 'port' ? 'L' : 'R';
});

// A course-deviation-indicator needle: fly toward the needle, like an aviation CDI. Full-scale
// deflection at 0.2 nm off track, pegged beyond. The needle sits on the steer-to side, so a glance
// reads both the side and how far off without reading the number, and it flags caution when pegged.
const CDI_FULL_SCALE_M = nauticalMilesToMeters(0.2);
const cdi = $derived.by<{ pos: number; pegged: boolean } | null>(() => {
  const xte = guidance.crossTrackErrorMeters;
  if (xte == null) return null;
  if (side === null) return { pos: 0, pegged: false };
  const mag = Math.min(1, Math.abs(xte) / CDI_FULL_SCALE_M);
  return { pos: side === 'starboard' ? mag : -mag, pegged: mag >= 1 };
});

// Each readout shows the placeholder when its value is absent, never a misleading zero.
const dtw = $derived(formatNmOr(guidance.distanceToNextMeters));
const btw = $derived(formatBearingOr(guidance.bearingToNextRad));
const xte = $derived(
  formatNmOr(
    guidance.crossTrackErrorMeters == null ? undefined : Math.abs(guidance.crossTrackErrorMeters),
  ),
);
// Skip is only possible within the route's extent: no previous at the first point, no next at the
// last. The control reflects what the route allows, so a tap at an end is disabled rather than firing
// a best-effort request the server will reject.
const canSkipBack = $derived(guidance.canRetreatRoute);
const canSkipForward = $derived(guidance.canAdvanceRoute);

const vmg = $derived(formatSpeedOr(guidance.velocityMadeGoodMps, units));
// Per-field provenance for the hover and accessible titles: a partial server course supplies some
// fields while Binnacle computes the rest, and each readout must say which it is.
function sourceSuffix(field: keyof typeof guidance.fieldSources): string {
  const source = guidance.fieldSources[field];
  if (source === 'server') return ' (from the server course provider)';
  if (source === 'local') return ' (computed in Binnacle)';
  return ' (unavailable)';
}
const ttg = $derived(
  guidance.timeToGoSeconds != null ? formatDuration(guidance.timeToGoSeconds) : PLACEHOLDER,
);
// Whole-route distance still to run, and the arrival clock time (now plus the route time-to-go),
// recomputed each render so the clock stays current as the strip ticks. formatNmOr already shows
// the placeholder for an absent value, so routeDtg needs no guard of its own (the template only
// renders it inside the routeProgress block anyway).
const routeDtg = $derived(formatNmOr(routeProgress?.distanceToGoMeters));
// The clock time and its day period, set apart so a 12-hour time ("02:35" and "PM") fits its column.
const eta = $derived.by(() => {
  const none = { value: PLACEHOLDER, unit: '' };
  if (!routeProgress) return none;
  // The server's estimatedTimeOfArrival (calcValues) is the NEXT-point ETA, not the route end, so
  // it only equals the route arrival on the final leg. On earlier legs the honest route ETA is the
  // local clock estimate from the whole-route time-to-go. Guard against an unparseable string and
  // fall back the same way.
  const iso = guidance.isLastPoint ? guidance.estimatedTimeOfArrivalIso : undefined;
  if (iso) {
    const at = new Date(iso).getTime();
    if (!Number.isNaN(at)) return clockTimeParts(at);
  }
  const ttgSeconds = routeProgress.timeToGoSeconds;
  if (ttgSeconds == null || !Number.isFinite(ttgSeconds)) return none;
  return clockTimeParts(Date.now() + ttgSeconds * 1000);
});
</script>

{#if guidance.active}
  <!-- No aria-live on the strip itself: the metrics tick about once a second, and a live region here
       would re-read the whole readout line every tick. Only the destination name is a live region, so
       a screen reader hears the leg change when a waypoint advances, not the numbers churning. -->
  <aside class="bottom-strip bottom-strip--accent" aria-label="Active route">
    <div class="head">
      <span class="title">To</span>
      <span class="name" aria-live="polite">{guidance.nextPointName ?? PLACEHOLDER}</span>
      {#if guidance.source === 'computed'}
        <span class="note">computing locally</span>
      {/if}
      {#if hasCourseSettings}
        <div class="tools-anchor">
          <button
            type="button"
            class="icon-btn icon-btn--accent skip"
            bind:this={settingsTrigger}
            aria-label="Course settings"
            title="Course settings: arrival radius, target arrival time, restart"
            aria-expanded={settingsOpen}
            onclick={toggleSettings}
          >
            <Settings2 size={16} aria-hidden="true" />
          </button>
          <AnchoredMenu
            open={settingsOpen}
            onClose={closeSettings}
            backdropLabel="Close course settings"
            ariaLabel="Course settings"
            surfaceClass="popover-card course-pop"
            anchor={settingsTrigger}
            bind:surfaceRef={settingsSurface}
            onPositioned={() => settingsHeading?.focus({ preventScroll: true })}
            preferredPlacement="above"
            anchorAlign="end"
            onFocusLeft={closeSettings}
          >
            <div class="course-body">
              <h3 class="caps-label" tabindex="-1" bind:this={settingsHeading}>Course settings</h3>
              {#if onSetArrivalCircle}
                <UnitField
                  label="Arrival radius"
                  unit={lengthUnit(units)}
                  value={lengthToDisplay(guidance.arrivalCircleEffectiveMeters, units)}
                  min={lengthToDisplay(ARRIVAL_CIRCLE_MIN_METERS, units)}
                  max={lengthToDisplay(ARRIVAL_CIRCLE_MAX_METERS, units)}
                  step="any"
                  ariaDescribedBy="nav-arrival-radius-note"
                  onCommit={(value) => onSetArrivalCircle(lengthFromDisplay(value, units))}
                />
                <p class="muted-note" id="nav-arrival-radius-note">
                  Arrival fires inside this radius of the waypoint, on every station.
                </p>
              {/if}
              {#if onSetTargetArrivalTime}
                <div class="target-field">
                  <div class="target-head">
                    <span
                      class="field-name"
                      title="The planned arrival instant shared with every station and the course provider"
                    >
                      Target arrival
                    </span>
                    {#if guidance.targetArrivalTimeIso}
                      <button
                        type="button"
                        class="icon-btn"
                        aria-label="Clear the target arrival time"
                        onclick={() => {
                          arrivalError = false;
                          onSetTargetArrivalTime(undefined);
                        }}
                      >
                        <X size={16} aria-hidden="true" />
                      </button>
                    {/if}
                  </div>
                  <input
                    class="input"
                    type="datetime-local"
                    value={targetArrivalLocal}
                    aria-label="Target arrival time"
                    onchange={commitTargetArrival}
                  >
                  {#if arrivalError}
                    <p class="alert-note" role="alert">
                      Arrival unchanged. Enter a valid local date and time.
                    </p>
                  {/if}
                </div>
              {/if}
              {#if onRestartCourse}
                <button
                  type="button"
                  class="btn"
                  title="Restart the current leg from the boat's position, zeroing cross-track error"
                  onkeydown={preventRepeatActivation}
                  onclick={tapRestart}
                >
                  <RotateCcw size={16} aria-hidden="true" />
                  {restartArm.armed ? 'Restart from here?' : 'Restart course'}
                </button>
              {/if}
            </div>
          </AnchoredMenu>
        </div>
      {/if}
      {#if onSkip}
        <div class="skip-group">
          <button
            type="button"
            class="icon-btn icon-btn--accent skip"
            aria-label="Previous waypoint"
            title="Previous waypoint"
            disabled={!canSkipBack}
            onkeydown={preventRepeatActivation}
            onclick={() => {
              stopArm.disarm();
              onSkip(-1);
            }}
          >
            <SkipBack size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            class="icon-btn icon-btn--accent skip"
            aria-label="Next waypoint"
            title="Next waypoint"
            disabled={!canSkipForward}
            onkeydown={preventRepeatActivation}
            onclick={() => {
              stopArm.disarm();
              onSkip(1);
            }}
          >
            <SkipForward size={16} aria-hidden="true" />
          </button>
        </div>
      {/if}
      <ArmedButton
        label="Stop"
        armedLabel="Confirm stop?"
        armed={stopArm.armed}
        tone="warning"
        onclick={tapStop}
      />
    </div>
    <div class="metrics">
      <div class="data-cell" title="Distance to waypoint{sourceSuffix('distance')}">
        <span class="data-cell-label">DTW</span>
        <span class="data-cell-value"><b class="num">{dtw}</b> <span>nm</span></span>
      </div>
      <div class="data-cell" title="Bearing to waypoint, degrees true{sourceSuffix('bearing')}">
        <span class="data-cell-label">BTW</span>
        <span class="data-cell-value"><b class="num">{btw}</b> <span>&deg;T</span></span>
      </div>
      <!-- Two columns hold the deviation track and the steer cue beside the number, so the cell keeps
           its width whether or not the boat is off track. -->
      <div
        class="data-cell data-cell--wide xte-cell"
        title="Cross-track error: how far off the leg you are{xteAlarming
          ? ', past the off-course alarm limit'
          : ''}{sourceSuffix('crossTrack')}"
      >
        <span class="data-cell-label">XTE</span>
        <span class="data-cell-value">
          <span class="cdi" class:cdi--idle={!cdi} aria-hidden="true">
            {#if cdi}
              <span class="cdi-center"></span>
              <span
                class="cdi-needle"
                class:pegged={cdi.pegged}
                class:alarming={xteAlarming}
                style="inset-inline-start: calc(50% + {cdi.pos * 45}%)"
              ></span>
            {/if}
          </span>
          <span class="steer" class:sev-danger={xteAlarming}>{steer ?? ''}</span>
          <b class="num" class:sev-danger={xteAlarming}>{xte}</b> <span>nm</span>
        </span>
      </div>
      <div class="data-cell" title="Velocity made good toward the waypoint{sourceSuffix('vmg')}">
        <span class="data-cell-label">VMG</span>
        <span class="data-cell-value"
          ><b class="num">{vmg}</b> <span>{speedUnit(units)}</span></span
        >
      </div>
      <div
        class="data-cell"
        title={guidance.timeToGoBasis === 'vmg'
          ? 'Time to go at the current velocity made good toward the waypoint; unavailable when not making progress'
          : 'Time to go to the waypoint, from the server course provider'}
      >
        <span class="data-cell-label">TTG</span>
        <span class="data-cell-value">
          <b class="num">{ttg}</b>
          {#if guidance.timeToGoBasis === 'vmg'}
            <span class="data-cell-qualifier">VMG</span>
          {/if}
        </span>
      </div>
      {#if routeProgress}
        <div class="data-cell" title="Route distance still to run across the legs ahead">
          <span class="data-cell-label">RTE</span>
          <span class="data-cell-value"><b class="num">{routeDtg}</b> <span>nm</span></span>
        </div>
        <div
          class="data-cell"
          title="Estimated arrival: the active leg's time to go plus the planning speed for the legs ahead. Not a weather-, current-, or tack-aware passage estimate."
        >
          <span class="data-cell-label">ETA</span>
          <span class="data-cell-value">
            <b class="num">{eta.value}</b>
            {#if eta.unit}
              <span>{eta.unit}</span>
            {/if}
            {#if routeProgress.basis}
              <span class="data-cell-qualifier"
                >{routeProgress.basis === 'vmg-plan' ? 'VMG+plan' : 'plan'}</span
              >
            {/if}
          </span>
        </div>
      {/if}
    </div>
  </aside>
{/if}

<style>
/* The shared .bottom-strip .name owns the flex, weight, and ellipsis; the destination name adds
   only min-inline-size so it is what shrinks, while the "computing locally" note keeps its width. */
.name {
  min-inline-size: 0;
}
.note {
  flex-shrink: 0;
  white-space: nowrap;
}
.steer {
  min-inline-size: 1ch;
  font-family: var(--font-mono);
  font-weight: 600;
  color: var(--accent);
}
/* With no deviation to show, the track keeps its width so the number never moves. */
.cdi--idle {
  border-color: transparent;
}
/* The compact CDI track: a horizontal scale with a center mark and a needle that deflects to the
   steer-to side, proportional to the cross-track error up to full scale. */
.cdi {
  position: relative;
  display: inline-block;
  align-self: center;
  inline-size: 3.5rem;
  block-size: var(--space-3);
  margin-inline-end: var(--space-1);
  border-block: 1px solid var(--border);
}
.cdi-center {
  position: absolute;
  inset-block: 0;
  inset-inline-start: 50%;
  inline-size: 1px;
  background: var(--text-muted);
}
.cdi-needle {
  position: absolute;
  inset-block: -1px;
  inline-size: 2px;
  margin-inline-start: -1px;
  background: var(--accent);
}
.cdi-needle.pegged {
  background: var(--warning);
}
/* After .pegged at the same specificity, so a held off-course alarm outranks the pegged caution. */
.cdi-needle.alarming {
  background: var(--alarm);
}
/* The waypoint-skip pair keeps a guaranteed gutter before the Stop control, so the destructive Stop
   does not sit flush against the skip buttons where a mis-tap on a rolling deck could end navigation
   while reaching for "next waypoint". */
.skip-group {
  display: inline-flex;
  flex-shrink: 0;
  gap: var(--space-1);
  margin-inline-end: var(--space-3);
}
/* Waypoint-skip buttons in the strip head: bordered variant of .icon-btn--accent, with a compact
   padding and the global --disabled-opacity token when disabled. */
.skip {
  flex-shrink: 0;
  padding: 0.2rem;
  border: 1px solid var(--border);
  transition: border-color var(--transition-fast);
}
@media (hover: hover) and (pointer: fine) {
  .skip:hover:not(:disabled) {
    border-color: var(--accent);
    background: var(--accent-tint);
  }
}
.tools-anchor {
  position: relative;
  display: inline-flex;
  flex-shrink: 0;
}
/* The course-settings popover, anchored over its trigger in the strip head. The floating-card frame
   comes from the shared .popover-card; this only positions and sizes it. */
.tools-anchor :global(.course-pop) {
  z-index: var(--z-menu);
  inline-size: 17rem;
  max-block-size: calc(var(--room-above-bar) - 16px);
  overflow-y: auto;
  overscroll-behavior: contain;
  max-inline-size: calc(100vw - 1rem);
  padding: var(--space-2);
  transform-origin: right var(--anchored-origin-y, bottom);
}
.course-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
/* The per-field label idiom (the UnitField .name style), for the field whose control needs its own
   line. */
.field-name {
  color: var(--text-muted);
  font-size: var(--text-sm);
}
.target-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}
/* Label on its own line above a full-width control, the wide-control field layout: a datetime
   value does not fit beside its label at the popover's width. */
.target-field input {
  inline-size: 100%;
  box-sizing: border-box;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}
</style>
