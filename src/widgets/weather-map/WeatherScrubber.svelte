<script lang="ts">
import ChevronLeft from '@lucide/svelte/icons/chevron-left';
import ChevronRight from '@lucide/svelte/icons/chevron-right';
import Pause from '@lucide/svelte/icons/pause';
import Play from '@lucide/svelte/icons/play';
import type { TimeRange } from '$features/weather';

interface Props {
  range: TimeRange;
  selectedTime: number;
  playing: boolean;
  timeKind: string;
  timeLabel: string;
  // Where "now" sits on the slider track (0..1), for the tick that separates past from forecast;
  // undefined when now is off the track.
  nowFrac?: number;
  onStep: (dir: 1 | -1) => void;
  onTogglePlay: () => void;
  onSetTime: (t: number) => void;
  onReturnToNow?: () => void;
}

const {
  range,
  selectedTime,
  playing,
  timeKind,
  timeLabel,
  nowFrac,
  onStep,
  onTogglePlay,
  onSetTime,
  onReturnToNow,
}: Props = $props();
</script>

<div class="scrubber" role="group" aria-label="Forecast playback">
  <button
    type="button"
    class="icon-btn step"
    aria-label="Earlier forecast"
    onclick={() => onStep(-1)}
  >
    <ChevronLeft size={18} aria-hidden="true" />
  </button>
  <button
    type="button"
    class="icon-btn step"
    aria-label={playing ? 'Pause forecast playback' : 'Play forecast'}
    onclick={onTogglePlay}
  >
    {#if playing}
      <Pause size={18} aria-hidden="true" />
    {:else}
      <Play size={18} aria-hidden="true" />
    {/if}
  </button>
  <button type="button" class="icon-btn step" aria-label="Later forecast" onclick={() => onStep(1)}>
    <ChevronRight size={18} aria-hidden="true" />
  </button>
  <span class="track-wrap">
    <input
      class="track range"
      type="range"
      min={range.start}
      max={range.end}
      step={range.stepMs}
      value={selectedTime}
      aria-label="Forecast time"
      aria-valuetext="{timeKind} {timeLabel}"
      oninput={(e) => onSetTime(Number(e.currentTarget.value))}
    >
    {#if nowFrac !== undefined}
      <!-- The now tick: everything left of it already happened. -->
      <span class="now-tick" style="inset-inline-start: {nowFrac * 100}%" aria-hidden="true"></span>
    {/if}
  </span>
  <span class="time">{timeKind} &middot; {timeLabel}</span>
  {#if onReturnToNow}
    <button
      type="button"
      class="btn btn-ghost return-now"
      onclick={onReturnToNow}
      title="Stop playback and select the available forecast time nearest now"
    >
      Return to now
    </button>
  {/if}
  <!-- Announce manual time changes (the visible label is too chatty to be live during
       playback, so the mirror empties while playing). -->
  <span class="visually-hidden" role="status">{playing ? '' : timeLabel}</span>
</div>

<style>
/* Return to now takes its own line beneath the controls in every layout, so its appearing never
   narrows the slider or moves the step buttons and the timestamp. */
.scrubber {
  flex-wrap: wrap;
}
.return-now {
  grid-column: 1 / -1;
  flex: 1 0 100%;
}
</style>
