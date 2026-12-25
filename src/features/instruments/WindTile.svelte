<script lang="ts">
import { formatSignedAngleOr, PLACEHOLDER, RAD_TO_DEG } from '$shared/lib';
import type { ZoneState } from '$shared/signalk';
import TileStateBadge from './TileStateBadge.svelte';
import type { TileReading } from './tile-catalog';

interface Props {
  label: string;
  reading: TileReading;
  zone: ZoneState;
  sensorGloss: string;
  kind?: string;
  abbr?: string;
  // See NumericTile: the retained stale value's age, shown while the reading is stale.
  staleAgeText?: string;
  onOpen?: () => void;
}

const { label, reading, zone, sensorGloss, kind, abbr, staleAgeText, onOpen }: Props = $props();

// One expression, so the formatter cannot split the label from its reference parenthetical.
const labelText = $derived(
  `${label}${reading.referenceLabel ? ` (${reading.referenceLabel})` : ''}`,
);

// BOW-UP: 0 rad points up. SVG rotate() uses degrees, positive = clockwise.
const angle = $derived(formatSignedAngleOr(reading.angleRad));
const deg = $derived((reading.angleRad ?? 0) * RAD_TO_DEG);
</script>

<button
  type="button"
  class="tile card-frame"
  class:tile--warning={zone === 'warning'}
  class:tile--alarm={zone === 'alarm'}
  class:tile--stale={reading.state === 'stale'}
  class:stale-cue={reading.state === 'stale'}
  class:tile--empty={reading.state === 'never'}
  class:tile--wide={kind === 'wind'}
  onclick={onOpen}
>
  {#if reading.state === 'never'}
    <span class="value"><span class="muted-note">{sensorGloss}</span></span>
  {:else}
    <div class="wind-body">
      <svg class="rose" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <!-- The bow marker at 12 o'clock. A filled arrowhead rather than a fourth identical tick,
             so the rose says which way the boat is pointing without a legend. -->
        <polygon points="50,3 45.5,13 54.5,13" fill="var(--text-muted)" />
        <!-- 3 major quarter ticks: starboard beam, stern, port beam -->
        <line
          x1="94"
          y1="50"
          x2="84"
          y2="50"
          stroke="var(--text-muted)"
          stroke-width="2"
          vector-effect="non-scaling-stroke"
        />
        <line
          x1="50"
          y1="94"
          x2="50"
          y2="84"
          stroke="var(--text-muted)"
          stroke-width="2"
          vector-effect="non-scaling-stroke"
        />
        <line
          x1="6"
          y1="50"
          x2="16"
          y2="50"
          stroke="var(--text-muted)"
          stroke-width="2"
          vector-effect="non-scaling-stroke"
        />
        <!-- 4 minor ticks on the 45s -->
        <line
          x1="81"
          y1="19"
          x2="75"
          y2="25"
          stroke="var(--text-muted)"
          stroke-width="1.5"
          vector-effect="non-scaling-stroke"
        />
        <line
          x1="81"
          y1="81"
          x2="75"
          y2="75"
          stroke="var(--text-muted)"
          stroke-width="1.5"
          vector-effect="non-scaling-stroke"
        />
        <line
          x1="19"
          y1="81"
          x2="25"
          y2="75"
          stroke="var(--text-muted)"
          stroke-width="1.5"
          vector-effect="non-scaling-stroke"
        />
        <line
          x1="19"
          y1="19"
          x2="25"
          y2="25"
          stroke="var(--text-muted)"
          stroke-width="1.5"
          vector-effect="non-scaling-stroke"
        />
        <!-- Needle: points up at 0 rad (bow-up); rotate by wind angle around center -->
        {#if typeof reading.angleRad === 'number'}
          <line
            class="needle"
            x1="50"
            y1="14"
            x2="50"
            y2="58"
            stroke="var(--accent)"
            stroke-width="2.5"
            stroke-linecap="round"
            transform="rotate({deg} 50 50)"
          />
        {/if}
      </svg>
      <span class="speed">
        <span class="num">{reading.value}</span> <span class="unit">{reading.unit}</span>
      </span>
      <span class="angle">{angle === PLACEHOLDER ? angle : `${angle}°`}</span>
    </div>
  {/if}
  <span class="tile-aux">
    {#if staleAgeText}
      <span class="tile-secondary">{staleAgeText}</span>
    {:else if reading.state !== 'never' && reading.secondary}
      <span class="tile-secondary">{reading.secondary}</span>
    {/if}
  </span>
  <!-- The abbreviation leads and carries the loud voice, matching NumericTile. -->
  <span class="caps-label tile-label" title={labelText}
    >{#if abbr}
      <span class="abbr">{abbr}</span>
    {/if}
    {labelText}</span
  >
  <!-- The angle freshness folds into the one badge line: the needle is already gone, and the
       badge names why, so a live speed beside a missing angle never reads as a broken display. -->
  <TileStateBadge state={reading.state} {zone} angleState={reading.angleState} />
  <!-- Named by its visible content, as NumericTile is, then the action the tap takes. -->
  <span class="visually-hidden">Open details</span>
</button>

<!-- The tile column, value size, unit, and zone tints come from the global .tile vocabulary in
     styles/instruments.css, shared with NumericTile; only the rose and the angle text are local. -->
<style>
.rose {
  inline-size: 3rem;
  block-size: 3rem;
  flex-shrink: 0;
}

.wind-body {
  display: flex;
  max-inline-size: 100%;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
}

/* Keep value and unit together when the angle needs its own line at large text sizes. */
.speed {
  display: inline-flex;
  align-items: baseline;
}

/* The relative angle is a second reading. Keep the side and degrees together. */
.angle {
  font-family: var(--font-mono);
  font-size: var(--text-data);
  white-space: nowrap;
}

.tile--stale .needle {
  stroke: var(--text-muted);
}
</style>
