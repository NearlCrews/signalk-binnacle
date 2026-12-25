<script lang="ts">
import { onDestroy } from 'svelte';
import type { MobStore } from '$entities/mob';
import type { UnitsStore } from '$entities/units';
import {
  formatBearingOr,
  formatClockTime,
  formatLatitude,
  formatLongitude,
  metersOrNmParts,
} from '$shared/lib';
import { ArmedButton, ConfirmArm } from '$shared/ui';
import { formatElapsed } from './mob-format';

interface Props {
  mob: MobStore;
  units: UnitsStore;
  // The controller's warning that the boat-wide announcement may not have reached the server, so
  // the crew never believes every station alarmed when only this display did.
  publishWarning?: string;
  // The name of the destination the vessel is currently navigating to, when a course is active,
  // so the steer confirmation can say what it replaces.
  activeCourse?: string;
  activeCourseContext?: string;
  // Set the Signal K course destination to the mark, the deliberate second tap (never automatic,
  // since a coupled autopilot may follow the course).
  onSteer: () => void;
  // Clear the mark: recovery complete, or an accidental trigger.
  onCancel: () => void;
}

const { mob, units, publishWarning, activeCourse, activeCourseContext, onSteer, onCancel }: Props =
  $props();

// Cancel wipes the splash point boat-wide, so it arms a confirm step instead of firing on a
// single tap; the arm times out back to plain Cancel on its own.
const cancelArm = new ConfirmArm();
// Steer replaces the active course in one navigation command a coupled autopilot may follow, so
// it arms the same way: the first tap explains, only the second commits.
const steerArm = new ConfirmArm();
function disarmActions(): void {
  cancelArm.disarm();
  steerArm.disarm();
}
onDestroy(disarmActions);

let armedMobContext: string | undefined;
let armedSteerContext: string | undefined;
// The range's unit sits in its own slot beside the numeral, like the bearing's.
const range = $derived(metersOrNmParts(mob.distanceMeters, units.mode));
const mobContext = $derived(mob.actionContext ?? JSON.stringify([mob.position, mob.markEpochMs]));
const steerContext = $derived(JSON.stringify([mobContext, activeCourseContext, activeCourse]));

function tapCancel(): void {
  steerArm.disarm();
  if (armedMobContext !== mobContext) cancelArm.disarm();
  armedMobContext = mobContext;
  if (cancelArm.tap()) onCancel();
}

function tapSteer(): void {
  cancelArm.disarm();
  if (armedSteerContext !== steerContext || !mob.position) steerArm.disarm();
  if (!mob.position) return;
  armedSteerContext = steerContext;
  if (steerArm.tap()) onSteer();
}

// A steer armed against a position that has since been lost, or against a navigation state that
// changed under it, is confirming a different action than the one explained: disarm.
$effect(() => {
  if (!mob.position || armedSteerContext !== steerContext) steerArm.disarm();
  if (armedMobContext !== mobContext) cancelArm.disarm();
});

const steerWarning = $derived(
  activeCourse === undefined
    ? 'Sets the course to the MOB mark. A coupled autopilot may turn.'
    : `Replaces navigation to ${activeCourse} with the MOB mark. A coupled autopilot may turn.`,
);
</script>

{#if mob.active}
  <!-- No aria-live here: App owns the assertive MOB channel, mirroring the collision split. -->
  <aside
    class="bottom-strip bottom-strip--alarm"
    class:is-ack={mob.acknowledged}
    aria-label="Man overboard"
  >
    <div class="head">
      <span class="title">Man overboard</span>
      <!-- Every action keeps its slot: acknowledging leaves its word in place, so Cancel never slides
           under the thumb, and an armed confirm keeps its button's width. -->
      <div class="action-group actions--safety">
        <ArmedButton
          label="Steer to MOB"
          armedLabel="Confirm steer?"
          armed={steerArm.armed}
          tone="alarm"
          disabled={!mob.position}
          onclick={tapSteer}
        />
        {#if mob.acknowledged}
          <span class="note ack-tag">Acknowledged</span>
        {:else}
          <button
            type="button"
            class="btn btn-pill btn-strip"
            onclick={() => {
              disarmActions();
              mob.acknowledge();
            }}
          >
            Acknowledge
          </button>
        {/if}
        <ArmedButton
          label="Cancel"
          armedLabel="Confirm cancel?"
          armed={cancelArm.armed}
          tone="warning"
          onclick={tapCancel}
        />
      </div>
    </div>
    <div class="metrics">
      <div class="data-cell">
        <span class="data-cell-label">Bearing</span>
        <span class="data-cell-value"
          ><b class="num">{formatBearingOr(mob.bearingRad)}</b> <span>&deg;T</span></span
        >
      </div>
      <div class="data-cell">
        <span class="data-cell-label">Range</span>
        <span class="data-cell-value"
          ><b class="num">{range.value}</b> <span>{range.unit}</span></span
        >
      </div>
      {#if mob.elapsedSeconds !== undefined}
        <div class="data-cell">
          <span class="data-cell-label">Elapsed</span>
          <span class="data-cell-value"
            ><b class="num">{formatElapsed(mob.elapsedSeconds)}</b></span
          >
        </div>
      {/if}
      <!-- The wall-clock mark time: what goes in the log and out on the VHF relay, so a stressed
           skipper never does clock arithmetic from elapsed. Two columns hold the seconds. -->
      {#if mob.markEpochMs !== undefined}
        <div class="data-cell data-cell--wide">
          <span class="data-cell-label">Marked</span>
          <span class="data-cell-value"
            ><b class="num">{formatClockTime(mob.markEpochMs, { seconds: true })}</b></span
          >
        </div>
      {/if}
    </div>
    {#if mob.position}
      <div class="row">
        <span class="note">MOB position</span>
        <span class="num">{formatLatitude(mob.position.latitude)}</span>
        <span class="num">{formatLongitude(mob.position.longitude)}</span>
      </div>
    {:else}
      <div class="row">
        <span class="note" role="status"
          >No MOB position. Steering to the mark is unavailable.</span
        >
      </div>
    {/if}
    {#if steerArm.armed}
      <!-- Polite, not assertive: the armed explanation must not restart the MOB announcement. -->
      <div class="row">
        <span class="alert-note" role="status">{steerWarning}</span>
      </div>
    {:else if cancelArm.armed}
      <div class="row">
        <span class="alert-note" role="status"
          >Cancel requests an alarm clear across the boat. It does not stop navigation.</span
        >
      </div>
    {/if}
    {#if publishWarning}
      <!-- Polite, not assertive: the MOB channel already holds the assertive region, and this
           caveat must not restart the bearing-and-range announcement. -->
      <div class="row">
        <span class="alert-note" role="status">{publishWarning}</span>
      </div>
    {/if}
  </aside>
{/if}
