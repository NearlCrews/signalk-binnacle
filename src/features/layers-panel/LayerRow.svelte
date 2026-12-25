<script module lang="ts">
export function focusLayerOpacityControl(control: HTMLElement | undefined): void {
  control?.focus({ preventScroll: true });
}

export function restoreLayerOpacityFocus(
  trigger: HTMLElement | undefined,
  activeElement: Element | null = document.activeElement,
  body: HTMLElement = document.body,
): void {
  if (
    trigger?.isConnected &&
    (activeElement === null || activeElement === body || !activeElement.isConnected)
  ) {
    trigger.focus({ preventScroll: true });
  }
}
</script>

<script lang="ts">
import GripVertical from '@lucide/svelte/icons/grip-vertical';
import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
import Settings from '@lucide/svelte/icons/settings';
import SlidersHorizontal from '@lucide/svelte/icons/sliders-horizontal';
import type { LayerListItem } from '$shared/map';
import { AnchoredMenu, LayerToggle, ReorderActions, UnavailableHint } from '$shared/ui';
import type { LayersView } from './layers-view.svelte';

interface Props {
  item: LayerListItem;
  view: LayersView;
  index: number;
  count: number;
  dragging: boolean;
  dropBefore: boolean;
  dropAfter: boolean;
  onHandlePointerDown: (event: PointerEvent) => void;
  onHandleKeydown: (event: KeyboardEvent) => void;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  onMove?: (direction: -1 | 1) => void;
  // Present only on a user-imported chart row, which opens a detail (rename, info, delete).
  onManage?: () => void;
  manageLabel?: string;
  draggable?: boolean;
  // Sub-layers of this row (a chart facet, for example NOAA ENC data quality). When present, the row
  // renders as a facet group: one handle moves the group, the parent and child toggles share one
  // aligned column, and the tune control adjusts the whole group's opacity. Each child is a toggle
  // only, disabled while this row is off, so a facet never renders without the chart it annotates.
  subLayers?: LayerListItem[];
  // Set when this row is the top-level facet of a named group (NOAA ENC). The visible group title is
  // drawn by the panel above the card; here it names the listitem so a screen reader speaks the group
  // the row belongs to, since the visible title is decorative.
  groupTitle?: string;
}

const {
  item,
  view,
  index,
  count,
  dragging,
  dropBefore,
  dropAfter,
  onHandlePointerDown,
  onHandleKeydown,
  canMoveUp = false,
  canMoveDown = false,
  onMove,
  onManage,
  manageLabel,
  draggable = true,
  subLayers = [],
  groupTitle,
}: Props = $props();

// A layer at zero opacity while its toggle stays checked is a silent failure for safety layers
// (AIS, anchor ring), so the slider floor keeps them faintly visible.
const MIN_LAYER_OPACITY = 0.15;
const percent = $derived(Math.round(item.opacity * 100));
// The opacity control shows only when the layer is on and can be dimmed, and it lights when the layer
// is below full so a faded layer is visible at a glance without opening the popover.
const canTune = $derived(item.supportsOpacity && item.visible && item.available);
const dimmed = $derived(item.opacity < 1);
// A row only counts as a facet group when it actually has sub-layers nested under it: a row that
// merely shares a group id with something it is not the parent of (for example a plain sibling row
// tagged with the same group for display grouping alone) keeps its own title.
const isFacetGroup = $derived(subLayers.length > 0);
// The drag handle moves the whole row, so for a facet group it names the group, otherwise the layer.
const handleLabel = $derived(isFacetGroup ? (groupTitle ?? item.title) : item.title);

let tuneOpen = $state(false);
let tuneTrigger = $state<HTMLButtonElement>();
let tuneControl = $state<HTMLInputElement>();
let wasTuneOpen = false;
const itemUnavailableId = $derived(`layer-${item.id}-unavailable`);
const tunePercentId = $derived(`layer-${item.id}-opacity`);

// A facet child's accessible description points at whichever hint explains why it is disabled: its
// own provider-absent hint when the child is unavailable, otherwise the parent's hint when only the
// parent is unavailable, and none when nothing unavailable has hint text to show.
function childDescribedBy(sub: LayerListItem, subUnavailableId: string): string | undefined {
  if (!sub.available) return sub.unavailableHint ? subUnavailableId : undefined;
  if (item.available || !item.unavailableHint) return undefined;
  return itemUnavailableId;
}
// Close the popover if the layer is hidden while it is open: the popover lives inside the canTune
// block, so without this re-showing the layer would pop it back open unprompted.
$effect(() => {
  if (!canTune) tuneOpen = false;
});
$effect(() => {
  if (tuneOpen) {
    wasTuneOpen = true;
    let focusFrame = 0;
    const positionFrame = requestAnimationFrame(() => {
      focusFrame = requestAnimationFrame(() => focusLayerOpacityControl(tuneControl));
    });
    return () => {
      cancelAnimationFrame(positionFrame);
      cancelAnimationFrame(focusFrame);
    };
  }
  if (!wasTuneOpen) return;
  wasTuneOpen = false;
  const frame = requestAnimationFrame(() => restoreLayerOpacityFocus(tuneTrigger));
  return () => cancelAnimationFrame(frame);
});
</script>

{#snippet dragHandle()}
  <button
    type="button"
    class="icon-btn handle"
    aria-label={`Move ${handleLabel}, position ${index + 1} of ${count}`}
    aria-keyshortcuts="ArrowUp ArrowDown"
    onpointerdown={onHandlePointerDown}
    onkeydown={onHandleKeydown}
  >
    <GripVertical size={18} aria-hidden="true" />
  </button>
  {#if onMove}
    <ReorderActions label={handleLabel} {canMoveUp} {canMoveDown} {onMove} />
  {/if}
{/snippet}

{#snippet trailing()}
  <div class="trail">
    {#if canTune}
      <div class="tune-anchor">
        <!-- A dimmed layer reads its opacity on the row: the percentage stacks under the icon inside
             the same 44px button, so the row keeps its shape. -->
        <button
          type="button"
          class="icon-btn tune-btn"
          bind:this={tuneTrigger}
          class:icon-btn--accent={dimmed}
          aria-label={`Adjust ${item.title} opacity`}
          aria-describedby={dimmed ? tunePercentId : undefined}
          aria-expanded={tuneOpen}
          onclick={() => (tuneOpen = !tuneOpen)}
        >
          <SlidersHorizontal size={18} aria-hidden="true" />
          {#if dimmed}
            <span class="num tune-pct" id={tunePercentId}>{percent}%</span>
          {/if}
        </button>
        <AnchoredMenu
          open={tuneOpen}
          onClose={() => (tuneOpen = false)}
          backdropLabel={`Close ${item.title} opacity`}
          ariaLabel={`${item.title} opacity`}
          surfaceClass="popover-card tune-pop"
          anchor={tuneTrigger}
          preferredPlacement="below"
          anchorAlign="end"
          onFocusLeft={() => (tuneOpen = false)}
        >
          <div class="tune-body">
            <input
              class="range"
              type="range"
              min={MIN_LAYER_OPACITY}
              max="1"
              step="0.05"
              value={item.opacity}
              aria-label={`${item.title} opacity`}
              aria-valuetext={`${percent}%`}
              bind:this={tuneControl}
              oninput={(e) => view.setOpacity(item.id, Number(e.currentTarget.value))}
            >
            <span class="num tune-val">{percent}%</span>
            <button
              type="button"
              class="icon-btn"
              aria-label="Reset opacity"
              onclick={() => view.setOpacity(item.id, 1)}
            >
              <RotateCcw size={18} aria-hidden="true" />
            </button>
          </div>
        </AnchoredMenu>
      </div>
    {:else if item.supportsOpacity}
      <!-- The tune slot is held while the layer is off, so turning it on adds the control without
           shrinking the title or moving the manage button. -->
      <span class="tune-slot" aria-hidden="true"></span>
    {/if}
    {#if onManage}
      <button
        type="button"
        class="icon-btn"
        aria-label={manageLabel ?? `Manage ${item.title}`}
        onclick={onManage}
      >
        <Settings size={18} aria-hidden="true" />
      </button>
    {/if}
  </div>
{/snippet}

{#snippet regionTag()}
  {#if item.region}
    <span class="badge">{item.region}</span>
  {/if}
{/snippet}

<li
  class="list-row row reorder-row"
  class:dragging
  class:drop-before={dropBefore}
  class:drop-after={dropAfter}
  class:unavailable={!item.available}
  aria-label={isFacetGroup ? groupTitle : undefined}
  title={item.available ? undefined : item.unavailableHint}
  data-layer-row={item.id}
>
  <UnavailableHint
    id={itemUnavailableId}
    hint={item.available ? undefined : item.unavailableHint}
  />
  <div class="row-main reorder-line">
    <LayerToggle
      label={item.title}
      description={item.description}
      visible={item.visible}
      disabled={!item.available}
      describedBy={!item.available && item.unavailableHint ? itemUnavailableId : undefined}
      onToggle={(visible) => view.toggle(item.id, visible)}
    />
    <div class="tools">
      {@render regionTag()}
      {#if draggable}
        <span class="move-actions">{@render dragHandle()}</span>
      {/if}
      {@render trailing()}
    </div>
  </div>
  {#each subLayers as sub (sub.id)}
    {@const subUnavailableId = `layer-${sub.id}-unavailable`}
    <div
      class="reorder-line facet-child"
      class:unavailable={!sub.available}
      title={sub.available ? undefined : sub.unavailableHint}
    >
      <UnavailableHint
        id={subUnavailableId}
        hint={sub.available ? undefined : sub.unavailableHint}
      />
      <LayerToggle
        label={sub.title}
        description={sub.description}
        visible={sub.visible}
        disabled={!item.available || !item.visible || !sub.available}
        describedBy={childDescribedBy(sub, subUnavailableId)}
        onToggle={(visible) => view.toggle(sub.id, visible)}
      />
    </div>
  {/each}
</li>

<style>
/* The name comes first in both reading and tab order. Keep a useful measure for it and
   move the tools together to the next line when a large switch would crowd it out. */
.tools,
.move-actions,
.trail {
  display: flex;
  align-items: center;
}
.tools {
  flex-wrap: wrap;
  gap: var(--space-1);
  margin-inline-start: auto;
  max-inline-size: 100%;
  justify-content: flex-end;
}
.trail {
  gap: var(--space-1);
}
.tune-anchor {
  position: relative;
  display: inline-flex;
}
.tune-slot {
  inline-size: var(--control-size);
}
.tune-btn {
  flex-direction: column;
  gap: 0.1rem;
}
.tune-pct {
  font-size: var(--text-xs);
  line-height: 1;
}
/* The opacity popover, anchored under the tune button at the row's trailing edge. The floating-card
   frame comes from the shared .popover-card; this only positions and sizes it. */
.tune-anchor :global(.tune-pop) {
  z-index: var(--z-menu);
  inline-size: 14rem;
  max-inline-size: calc(100vw - 1rem);
  padding: var(--space-2);
  transform-origin: right var(--anchored-origin-y, top);
}
.tune-body {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.tune-body .range {
  flex: 1;
  min-inline-size: 0;
}
.tune-val {
  min-inline-size: 2.6rem;
  text-align: end;
  color: var(--text-muted);
}
.facet-child {
  padding-inline-start: var(--space-3);
}
</style>
