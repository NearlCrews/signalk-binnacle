<script lang="ts">
import LifeBuoy from '@lucide/svelte/icons/life-buoy';
import type { MobMark, MobStore } from '$entities/mob';
import type { LatLon } from '$shared/geo';
import { MINUTE_MS } from '$shared/lib';
import { preventRepeatActivation } from '$shared/ui';
import MobConfirmDialog from './MobConfirmDialog.svelte';

interface Props {
  mob: MobStore;
  // Server writes are known to be blocked; the confirm dialog qualifies its every-station promise.
  writeBlocked?: boolean;
  // The confirmed trigger: the app commits the mark, publishes the boat-wide alarm, and flies to it.
  onTrigger: (mark: MobMark | undefined) => void;
  // Fly the chart to the existing mark.
  onLocate: (position: LatLon) => void;
  // The status bar's trailing end (a full-height tile, icon over label) or a pill in a panel header.
  variant?: 'pill' | 'bookend';
  // The bar is slim and its ends show only their icons; the label stays for assistive tech.
  labelHidden?: boolean;
}

const {
  mob,
  writeBlocked = false,
  onTrigger,
  onLocate,
  variant = 'pill',
  labelHidden = false,
}: Props = $props();

// The MOB button must never trigger on a stray tap, so marking takes two: the button opens a
// centered confirm dialog, and only its Mark button commits. The fix is snapshotted at PRESS time,
// so the seconds spent confirming cannot carry the mark away from the person in the water.
let confirming = $state(false);
let pressMark = $state<MobMark | undefined>();

// A timed-out dialog keeps its press-time fix (see onTimeout), so a re-press shortly after reuses
// the earliest (closest to the splash point) fix instead of capturing one further downstream, as
// long as it is younger than this on the store's clock.
const REUSE_MAX_AGE_MS = MINUTE_MS;

// While a mark exists the button flies to it instead of re-marking, so a press cannot move the
// spot away from the person in the water; re-marking requires the strip's explicit Cancel first.
// Without a fix the button still opens the dialog: an MOB without a position is still an MOB.
function onButton(): void {
  const mark = mob.position;
  if (mark) {
    onLocate(mark);
    return;
  }
  const age = pressMark?.position ? mob.captureAgeMs(pressMark) : undefined;
  if (age === undefined || age >= REUSE_MAX_AGE_MS) pressMark = mob.capturePress();
  confirming = true;
}

// A mark can arrive from another station while the dialog is open or a timed-out
// capture is waiting for reuse. Never let that capture replace the received position.
$effect(() => {
  if (mob.position) pressMark = undefined;
  else if (confirming && !pressMark) confirming = false;
});

function onConfirm(): void {
  confirming = false;
  const existing = mob.position;
  if (existing) onLocate(existing);
  else if (pressMark) onTrigger(pressMark);
  pressMark = undefined;
}

// An explicit Cancel is a statement of false alarm: discard the press-time fix completely.
function onCancel(): void {
  confirming = false;
  pressMark = undefined;
}

// A timeout is an abandoned dialog, not a retraction: retain a positioned fix for reuse.
function onTimeout(): void {
  confirming = false;
  if (!pressMark?.position) pressMark = undefined;
}
</script>

<button
  type="button"
  class="btn mob-btn"
  class:btn-pill={variant === 'pill'}
  class:bar-bookend={variant === 'bookend'}
  class:is-on={mob.active}
  aria-pressed={mob.active}
  aria-haspopup={mob.position ? undefined : 'dialog'}
  aria-label={mob.position ? 'MOB: fly to the man overboard mark' : 'MOB: mark man overboard here'}
  title={mob.position
    ? 'Fly to the MOB mark'
    : 'Mark man overboard at the boat position (asks to confirm)'}
  onkeydown={preventRepeatActivation}
  onclick={onButton}
>
  <LifeBuoy size={variant === 'bookend' ? 24 : 16} aria-hidden="true" />
  {#if variant === 'bookend'}
    <span class="bar-bookend-label" class:visually-hidden={labelHidden}>MOB</span>
  {:else}
    MOB
  {/if}
</button>
{#if confirming}
  <MobConfirmDialog
    mark={pressMark}
    existingPosition={mob.position}
    {writeBlocked}
    {onConfirm}
    {onCancel}
    {onTimeout}
  />
{/if}

<style>
/* The helm's hardware convention: a solid red MOB key. Solid alarm fill appears nowhere else in
   the chrome (alarm surfaces speak in tints and borders), so the filled pill uniquely means MOB
   rather than crying alarm. Active (fly-to-mark) adds an inset contrast ring on the same fill, so
   the engaged state never reads dimmer than rest. */
.mob-btn {
  border-color: var(--alarm);
  background: var(--alarm);
  color: var(--alarm-contrast);
  font-weight: 700;
}
.mob-btn.is-on {
  background: var(--alarm);
  box-shadow: inset 0 0 0 2px var(--alarm-contrast);
}
@media (hover: hover) and (pointer: fine) {
  .mob-btn:hover:not(:disabled) {
    border-color: var(--alarm);
    background: var(--alarm);
    color: var(--alarm-contrast);
    filter: brightness(1.04);
  }
}
/* Night brightness discipline: with no mark active the resting key drops to the tinted plane with
   warning-brightness text, a brightness borrow inside the red band, not a semantic reuse; the full
   alarm fill is reserved for an active mark, so the brightest pixel at night is only ever a live
   emergency. */
:global(:root[data-theme="night-red"]) .mob-btn {
  border-color: var(--warning);
  background: var(--surface);
  color: var(--warning);
}
@media (hover: hover) and (pointer: fine) {
  :global(:root[data-theme="night-red"]) .mob-btn:hover:not(:disabled):not(.is-on) {
    border-color: var(--warning);
    background: var(--surface);
    color: var(--warning);
  }
}
:global(:root[data-theme="night-red"]) .mob-btn.is-on {
  border-color: var(--alarm);
  background: var(--alarm);
  color: var(--alarm-contrast);
  box-shadow: none;
}
</style>
