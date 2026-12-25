<script lang="ts">
import { onDestroy } from 'svelte';
import type { AnchorBlindCause, AnchorWatch } from '$entities/anchor';
import type { UnitsStore } from '$entities/units';
import { formatLengthOr, lengthUnit } from '$shared/lib';
import { ArmedButton, ConfirmArm } from '$shared/ui';

interface Props {
  anchor: AnchorWatch;
  units: UnitsStore;
  onRaise: () => void;
}

const { anchor, units, onRaise }: Props = $props();

// Raise ends the watch and silences the alarm in one motion, so it arms a confirm step instead
// of firing on a single tap; the arm times out back to plain Raise on its own.
const raiseArm = new ConfirmArm();
onDestroy(() => raiseArm.disarm());

const watchContext = $derived(JSON.stringify([anchor.mode, anchor.position, anchor.radiusMeters]));
let armedContext: string | undefined;
$effect(() => {
  if ((!anchor.dragging && !anchor.blindCause) || watchContext !== armedContext) raiseArm.disarm();
});

function tapRaise(): void {
  if (watchContext !== armedContext) raiseArm.disarm();
  armedContext = watchContext;
  if (raiseArm.tap()) onRaise();
}

// A watch that has gone blind gets the same first-class strip as a drag: a client watch without
// GPS cannot detect a drag and a server watch without its stream cannot deliver one here, which
// the sleeping crew must be able to acknowledge or act on. A drag outranks either for the title,
// and each condition carries its own acknowledged state (the drag acknowledge is server-graded,
// the blind one per episode).
const BLIND_TITLES: Record<AnchorBlindCause, string> = {
  'fix-lost': 'Anchor watch: no GPS',
  'link-lost': 'Anchor watch: link down',
};
const blindCause = $derived(anchor.blindCause);
const acked = $derived(
  anchor.dragging
    ? anchor.acknowledged && (!anchor.blindAlarm || anchor.blindAcknowledged)
    : anchor.blindAcknowledged,
);
</script>

{#if anchor.dragging || blindCause !== undefined}
  <!-- No aria-live here: App owns the assertive anchor channel (a concise spoken summary in a
       persistent role=alert region), mirroring the collision strip's split. -->
  <aside class="bottom-strip bottom-strip--alarm" class:is-ack={acked} aria-label="Anchor alarm">
    <div class="head">
      <span class="title">
        {#if anchor.dragging}
          Anchor dragging
        {/if}
        {#if blindCause}
          {BLIND_TITLES[blindCause]}
        {/if}
      </span>
      <!-- Every action keeps its slot: acknowledging leaves its word in place, and Raise anchor stays
           one tap away while the condition persists. -->
      <div class="action-group actions--safety">
        {#if acked}
          <span class="note ack-tag">Acknowledged</span>
        {:else}
          <!-- Before the blind tone arms there is nothing to acknowledge, and a tap here must
               not silently disarm the alarm the grace is still counting toward. -->
          <button
            type="button"
            class="btn btn-pill btn-strip"
            disabled={!anchor.dragging && !anchor.blindAlarm}
            onclick={() => {
              raiseArm.disarm();
              anchor.acknowledge();
            }}
          >
            Acknowledge
          </button>
        {/if}
        <ArmedButton
          label="Raise anchor"
          armedLabel="Confirm raise?"
          armed={raiseArm.armed}
          tone="warning"
          onclick={tapRaise}
        />
      </div>
    </div>
    <div class="metrics">
      <div class="data-cell">
        <span class="data-cell-label">Off anchor</span>
        <span class="data-cell-value"
          ><b class="num">{formatLengthOr(anchor.distanceMeters, units.mode, 0)}</b>
          <span>{lengthUnit(units.mode)}</span></span
        >
      </div>
      <div class="data-cell">
        <span class="data-cell-label">Radius</span>
        <span class="data-cell-value"
          ><b class="num">{formatLengthOr(anchor.radiusMeters, units.mode, 0)}</b>
          <span>{lengthUnit(units.mode)}</span></span
        >
      </div>
    </div>
    {#if raiseArm.armed}
      <div class="row">
        <span class="alert-note" role="status"
          >Raising the anchor ends the watch and silences its alarm.</span
        >
      </div>
    {/if}
  </aside>
{/if}
