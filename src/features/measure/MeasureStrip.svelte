<script lang="ts">
import type { MeasureStore } from '$entities/measure';
import type { UnitsStore } from '$entities/units';
import type { LatLon } from '$shared/geo';
import { formatBearingOr, metersOrNmParts } from '$shared/lib';
import {
  Disclosure,
  InlineConfirm,
  PositionFields,
  registerDismiss,
  restoreFocusAfterCancel,
} from '$shared/ui';

interface Props {
  measure: MeasureStore;
  units: UnitsStore;
  onMoveSelectedToCenter?: () => void;
  getChartCenter?: () => LatLon | undefined;
}

const { measure, units, onMoveSelectedToCenter, getChartCenter }: Props = $props();
let clearArmed = $state(false);
let clearTrigger = $state<HTMLButtonElement>();
let position = $state<LatLon>({ latitude: 0, longitude: 0 });
let coordinateMessage = $state('');
// A committed chart move or Undo can change a point without changing its id.
// Keep typed coordinates intact while the chart only previews a drag.
const selectedPosition = $derived(
  measure.vertices.find((vertex) => vertex.id === measure.selectedId)?.position,
);
$effect(() => {
  if (selectedPosition) position = { ...selectedPosition };
});

function addPoint(point: LatLon): void {
  position = { ...point };
  coordinateMessage = measure.add(point)
    ? `Measurement point ${measure.vertices.length} added.`
    : 'Point not added. Use a different position and check the point limit.';
}

function addCenter(): void {
  const center = getChartCenter?.();
  if (center) addPoint(center);
  else coordinateMessage = 'Chart center is unavailable. Enter coordinates instead.';
}

function moveToCoordinates(): void {
  coordinateMessage = measure.moveSelected(position)
    ? 'Selected measurement point moved.'
    : 'Point not moved. Use a different position from this point and its neighbors.';
}

const selectedNumber = $derived(
  measure.selectedIndex === undefined ? undefined : measure.selectedIndex + 1,
);
// What to do next, worst-constrained state first: an armed move, then a selection, then the point
// cap, then the ordinary tap-to-continue sequence. Written as ordered guards rather than a nested
// ternary so inserting a state cannot silently land on the wrong side of a branch.
function nextInstruction(): string {
  if (selectedNumber !== undefined) {
    return measure.moveArmed
      ? `Move point ${selectedNumber}: drag it or tap a new chart position. Escape cancels.`
      : `Point ${selectedNumber} selected. Choose Move point to reposition it.`;
  }
  if (measure.atLimit)
    return 'Point limit reached. Select, delete, undo, or clear a point to continue.';
  if (measure.isEmpty) return 'Tap the chart to set the start point';
  if (measure.vertices.length === 1) return 'Tap the chart to set the next point';
  return `${measure.vertices.length} points. Tap the chart to add another`;
}
const instruction = $derived(nextInstruction());

function selectPoint(event: Event): void {
  const value = (event.currentTarget as HTMLSelectElement).value;
  if (value === '') measure.select(undefined);
  else measure.selectIndex(Number(value));
}

function clearMeasure(): void {
  measure.clear();
  coordinateMessage = '';
  clearArmed = false;
}

function cancelClear(): void {
  clearArmed = false;
  void restoreFocusAfterCancel(() => clearTrigger);
}

// Escape peels deliberate move mode before it ends the whole transient measurement. Registering one
// live callback preserves the shared topmost-surface ordering without installing a second listener.
$effect(() => {
  if (!measure.active) return;
  return registerDismiss(() => {
    if (clearArmed) {
      cancelClear();
      return;
    }
    if (measure.moveArmed) measure.cancelMove();
    else measure.stop();
  });
});
</script>

{#if measure.active}
  <aside class="bottom-strip bottom-strip--accent bottom-strip--wide" aria-label="Measure">
    <div class="head">
      <span class="title">Measure</span>
      <span class="note" role="status">{instruction}</span>
      <div class="actions">
        <button
          type="button"
          class="btn btn-pill btn-strip"
          disabled={!measure.canUndo || measure.moveArmed}
          onclick={() => {
            measure.undo();
            coordinateMessage = '';
          }}
        >
          Undo
        </button>
        <button
          type="button"
          class="btn btn-pill btn-strip"
          disabled={measure.isEmpty || measure.moveArmed}
          bind:this={clearTrigger}
          onclick={() => (clearArmed = true)}
        >
          Clear
        </button>
        <button type="button" class="btn btn-pill btn-strip" onclick={() => measure.stop()}>
          Done
        </button>
      </div>
    </div>

    <Disclosure label="Enter measurement coordinates">
      <p class="muted-note">
        Enter decimal degrees, or pan the chart and add its center. Select a measurement point to
        move it.
      </p>
      <PositionFields {position} onChange={(next) => (position = next)} />
      <div class="panel-controls">
        <button
          type="button"
          class="btn btn-pill btn-strip"
          disabled={measure.atLimit || measure.moveArmed}
          onclick={() => addPoint(position)}
        >
          Add measurement point
        </button>
        {#if getChartCenter}
          <button
            type="button"
            class="btn btn-pill btn-strip"
            disabled={measure.atLimit || measure.moveArmed}
            onclick={addCenter}
          >
            Add at chart center
          </button>
        {/if}
        <button
          type="button"
          class="btn btn-pill btn-strip"
          disabled={measure.selectedId === undefined}
          onclick={moveToCoordinates}
        >
          Move point to coordinates
        </button>
      </div>
      <p class="muted-note" role="status">{coordinateMessage}</p>
    </Disclosure>

    {#if clearArmed}
      <InlineConfirm
        question={`Clear all ${measure.vertices.length} measurement points?`}
        confirmLabel="Clear points"
        onConfirm={clearMeasure}
        onCancel={cancelClear}
      />
    {:else if !measure.isEmpty}
      <div class="edit-row">
        <label class="point-picker">
          <span>Selected point</span>
          <select class="input" value={measure.selectedIndex ?? ''} onchange={selectPoint}>
            <option value="">None</option>
            {#each measure.vertices as vertex, index (vertex.id)}
              <option value={index}>Point {index + 1} of {measure.vertices.length}</option>
            {/each}
          </select>
        </label>
        <!-- While a move is armed, the chart-center commit takes the stepping pair's cells (a step
             would cancel the move anyway), so the toggle and Delete keep their slots and arming
             never grows the strip over the point being moved. -->
        <div class="panel-controls point-actions">
          {#if measure.moveArmed && onMoveSelectedToCenter}
            <button
              type="button"
              class="btn btn-pill btn-strip step-pair"
              onclick={onMoveSelectedToCenter}
            >
              Move to chart center
            </button>
          {:else}
            <button
              type="button"
              class="btn btn-pill btn-strip"
              aria-label="Previous measurement point"
              disabled={measure.selectedIndex === undefined || measure.selectedIndex === 0}
              onclick={() => measure.selectPrevious()}
            >
              Previous
            </button>
            <button
              type="button"
              class="btn btn-pill btn-strip"
              aria-label="Next measurement point"
              disabled={measure.selectedIndex === undefined ||
                measure.selectedIndex === measure.vertices.length - 1}
              onclick={() => measure.selectNext()}
            >
              Next
            </button>
          {/if}
          <button
            type="button"
            class="btn btn-pill btn-strip"
            disabled={measure.selectedId === undefined}
            aria-pressed={measure.moveArmed}
            onclick={() => (measure.moveArmed ? measure.cancelMove() : measure.armMove())}
          >
            {measure.moveArmed ? 'Cancel move' : 'Move point'}
          </button>
          <button
            type="button"
            class="btn btn-pill btn-strip btn-danger"
            disabled={!measure.canDeleteSelected || measure.moveArmed}
            aria-label={selectedNumber === undefined
              ? 'Delete selected measurement point'
              : `Delete measurement point ${selectedNumber}`}
            onclick={() => measure.deleteSelected()}
          >
            Delete point
          </button>
        </div>
      </div>
    {/if}

    <!-- The readouts are data cells on the strip's equal columns; a leg's distance and bearing share
         one double cell, each with its unit in its own slot. -->
    {#snippet distance(meters: number | undefined)}
      {@const parts = metersOrNmParts(meters, units.mode)}
      <b class="num">{parts.value}</b> <span>{parts.unit}</span>
    {/snippet}
    {#if selectedNumber !== undefined}
      <div class="metrics selected-readout" aria-live="polite">
        <div class="data-cell">
          <span class="data-cell-label">Point</span>
          <span class="data-cell-value"
            ><b class="num">{selectedNumber}</b> <span>of {measure.vertices.length}</span></span
          >
        </div>
        {#if measure.selectedIncomingLeg}
          <div class="data-cell data-cell--wide">
            <span class="data-cell-label">Previous</span>
            <span class="data-cell-value"
              >{@render distance(measure.selectedIncomingLeg.distanceMeters)}
              <b class="num">{formatBearingOr(measure.selectedIncomingLeg.bearingRad)}</b>
              <span>&deg;T</span></span
            >
          </div>
        {/if}
        {#if measure.selectedOutgoingLeg}
          <div class="data-cell data-cell--wide">
            <span class="data-cell-label">Next</span>
            <span class="data-cell-value"
              >{@render distance(measure.selectedOutgoingLeg.distanceMeters)}
              <b class="num">{formatBearingOr(measure.selectedOutgoingLeg.bearingRad)}</b>
              <span>&deg;T</span></span
            >
          </div>
        {/if}
        {#if measure.legs.length > 1}
          <div class="data-cell">
            <span class="data-cell-label">Total</span>
            <span class="data-cell-value">{@render distance(measure.totalMeters)}</span>
          </div>
        {/if}
      </div>
    {:else if measure.lastLeg}
      <div class="metrics" aria-live="polite">
        <div class="data-cell">
          <span class="data-cell-label">Leg</span>
          <span class="data-cell-value">{@render distance(measure.lastLeg.distanceMeters)}</span>
        </div>
        <div class="data-cell">
          <span class="data-cell-label">Bearing</span>
          <span class="data-cell-value"
            ><b class="num">{formatBearingOr(measure.lastLeg.bearingRad)}</b>
            <span>&deg;T</span></span
          >
        </div>
        {#if measure.legs.length > 1}
          <div class="data-cell">
            <span class="data-cell-label">Total</span>
            <span class="data-cell-value">{@render distance(measure.totalMeters)}</span>
          </div>
        {/if}
      </div>
    {/if}
  </aside>
{/if}

<style>
.edit-row {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: var(--space-2);
  margin-block-end: var(--space-2);
}
.point-picker {
  display: grid;
  gap: var(--space-1);
  min-inline-size: min(13rem, 100%);
  color: var(--text-muted);
  font-size: var(--text-sm);
}
.point-picker .input {
  min-inline-size: 0;
  font-size: var(--text-md);
}
.point-actions {
  flex: 1 1 22rem;
  container: point-actions / inline-size;
}
.step-pair {
  grid-column: span 2;
}
/* Two 8.5rem panel-control columns and their gap: below that the grid has one column, where a span
   would add a phantom track. */
@container point-actions (max-width: 17.49rem) {
  .step-pair {
    grid-column: auto;
  }
}
.edit-row .btn-strip,
.panel-controls .btn-strip {
  margin-inline-start: 0;
}
.selected-readout {
  border-block-start: 1px solid var(--border);
  padding-block-start: var(--space-2);
}
@media (max-width: 30rem) {
  .point-picker,
  .point-actions {
    inline-size: 100%;
  }
}
</style>
