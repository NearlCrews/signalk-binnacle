<script lang="ts">
import type { UnitsStore } from '$entities/units';
import { DEPTH_SOURCE_TITLES } from '$entities/vessel';
import { depthMode, formatLengthOr, lengthUnit } from '$shared/lib';
import type { ShallowAlarmView } from './shallow-monitor.svelte';

interface Props {
  shallow: ShallowAlarmView;
  units: UnitsStore;
  // Called after Acknowledge, so the rail can keep focus if another condition replaces this strip.
  onAcknowledged?: () => void;
}

const { shallow, units, onAcknowledged }: Props = $props();
const shown = $derived(depthMode(units.profile));
const unit = $derived(lengthUnit(shown));
let strip = $state<HTMLElement | undefined>();

// Acknowledge removes its own button, so keep keyboard focus on the strip rather than letting it
// fall to the page.
function acknowledge(): void {
  shallow.acknowledge();
  strip?.focus();
  onAcknowledged?.();
}
</script>

{#if shallow.alarming}
  <!-- No aria-live here: App owns the safety live region, which already speaks the depth and the
       threshold that fired. -->
  <aside
    bind:this={strip}
    class="bottom-strip bottom-strip--alarm"
    class:is-ack={shallow.acknowledged}
    aria-label="Shallow water"
    tabindex="-1"
  >
    <div class="head">
      <span class="title">Shallow water</span>
      <div class="action-group actions--safety">
        {#if shallow.acknowledged}
          <span class="note ack-tag">Acknowledged</span>
        {:else}
          <button type="button" class="btn btn-pill btn-strip" onclick={acknowledge}>
            Acknowledge
          </button>
        {/if}
      </div>
    </div>
    <!-- The Limit cell stays when the server's zone fired, naming the zone in place of a number, so
         the readouts never change shape. -->
    <div class="metrics">
      <div class="data-cell">
        <span class="data-cell-label">Depth</span>
        <span class="data-cell-value"
          ><b class="num">{formatLengthOr(shallow.depthMeters, shown)}</b>
          <span>{unit}</span></span
        >
      </div>
      {#if shallow.insideServerZone}
        <div class="data-cell" title="Inside the server's depth alarm zone">
          <span class="data-cell-label">Limit</span>
          <span class="data-cell-value"><span class="word">Server zone</span></span>
        </div>
      {:else}
        <div class="data-cell">
          <span class="data-cell-label">Limit</span>
          <span class="data-cell-value"
            ><b class="num">{formatLengthOr(shallow.effectiveLimitMeters, shown)}</b>
            <span>{unit}</span></span
          >
        </div>
      {/if}
    </div>
    {#if shallow.depthSource}
      <p class="note source">{DEPTH_SOURCE_TITLES[shallow.depthSource]}</p>
    {/if}
    {#if shallow.acknowledged &&
      shallow.rearmBelowMeters !== undefined &&
      shallow.rearmBelowMeters > 0}
      <p class="note rearm">
        Sounds again below {formatLengthOr(shallow.rearmBelowMeters, shown)} {unit}.
      </p>
    {/if}
  </aside>
{/if}

<style>
.rearm,
.source {
  margin: 0.3rem 0 0;
}
</style>
