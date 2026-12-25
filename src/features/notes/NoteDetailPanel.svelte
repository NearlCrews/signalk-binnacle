<script lang="ts">
import Crosshair from '@lucide/svelte/icons/crosshair';
import ExternalLink from '@lucide/svelte/icons/external-link';
import MapPin from '@lucide/svelte/icons/map-pin';
import Navigation from '@lucide/svelte/icons/navigation';
import SquarePen from '@lucide/svelte/icons/square-pen';
import Star from '@lucide/svelte/icons/star';
import Trash2 from '@lucide/svelte/icons/trash-2';
import X from '@lucide/svelte/icons/x';
import { onDestroy } from 'svelte';
import { categoryLabel } from '$entities/poi-icons';
import { Clock, formatDayClock, formatMonthDay, MINUTE_MS } from '$shared/lib';
import type { UpgradeOutcome } from '$shared/signalk';
import {
  InlineConfirm,
  LoadNote,
  restoreFocusAfterCancel,
  SlideOver,
  WriteAccessNote,
} from '$shared/ui';
import type { NoteSelection } from './notes-client';
import type { NormalizedItem, NoteDetail } from './notes-detail';
import { safeHttpUrl } from './notes-detail';
import {
  dangerFlagText,
  flagText,
  isDangerFlag,
  isRedundantNoteLabel,
  orderSections,
} from './notes-present';

interface Props {
  selection: NoteSelection;
  load: (id: string, force?: boolean) => Promise<NoteDetail | undefined>;
  onClose: () => void;
  onBack?: () => void;
  // Pan the chart to this place; the action renders only when the host wires it.
  onLocate?: () => void;
  // Start Course API navigation to this place. Renders only when the host wires it, and fires only
  // through the inline confirmation that names the place, like every other goto.
  onNavigateHere?: () => void;
  // Save this place as a waypoint; the host prefills the editor with the place name and position.
  onSaveWaypoint?: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
  writeBlocked?: boolean;
  // Ask the server for read/write access from inside the panel. The action renders only when the
  // host wires it.
  onRequestWriteAccess?: () => void;
  // A read/write request is already outstanding, so the request action reports itself and rests.
  requestingWriteAccess?: boolean;
  // How the last read and write request ended, so the outcome lands beside the button here too.
  writeOutcome?: UpgradeOutcome;
  busy?: boolean;
  routeBusy?: boolean;
  waypointBusy?: boolean;
  mutationError?: string;
  // Dismiss the mutation error. The panel does not own the message, so it cannot clear it itself.
  onDismissMutationError?: () => void;
}

const {
  selection,
  load,
  onClose,
  onBack,
  onLocate,
  onNavigateHere,
  onSaveWaypoint,
  onEdit,
  onDelete,
  writeBlocked = false,
  onRequestWriteAccess,
  requestingWriteAccess = false,
  writeOutcome,
  busy = false,
  routeBusy = false,
  waypointBusy = false,
  mutationError,
  onDismissMutationError,
}: Props = $props();

let detail = $state<NoteDetail | undefined>();
let loading = $state(true);
let failed = $state(false);
let attempt = $state(0);
let confirmingDelete = $state(false);
let confirmingNavigate = $state(false);
let navigateTrigger = $state<HTMLButtonElement>();
let deleteTrigger = $state<HTMLButtonElement>();
let loadedId: string | undefined;
const clock = new Clock(MINUTE_MS);
onDestroy(() => clock.dispose());
const detailAge = $derived(
  detail?.fetchedAtMs !== undefined && detail.fetchedAtMs <= clock.now
    ? `${formatMonthDay(detail.fetchedAtMs)} ${formatDayClock(detail.fetchedAtMs, { zone: true })}, ${Math.floor((clock.now - detail.fetchedAtMs) / MINUTE_MS)} min ago`
    : 'unknown',
);

// One armed confirm at a time: arming either disarms the other, so a stale question can never sit
// behind the one on screen.
function armNavigate(): void {
  confirmingDelete = false;
  confirmingNavigate = true;
}

function armDelete(): void {
  confirmingNavigate = false;
  confirmingDelete = true;
}

function cancelAction(action: 'navigate' | 'delete'): void {
  const id = selection.id;
  if (action === 'navigate') confirmingNavigate = false;
  else confirmingDelete = false;
  void restoreFocusAfterCancel(() =>
    selection.id === id ? (action === 'navigate' ? navigateTrigger : deleteTrigger) : undefined,
  );
}

// The guard covers access revoked while the confirm stood armed; the arming button is already
// disabled without write access.
function confirmNavigate(): void {
  confirmingNavigate = false;
  if (writeBlocked || busy || routeBusy) return;
  onNavigateHere?.();
}

$effect(() => {
  if (routeBusy) confirmingNavigate = false;
});

// A confirm armed for one place must not stand for the next: a new selection disarms both.
$effect(() => {
  void selection.id;
  void selection.position.latitude;
  void selection.position.longitude;
  void selection.ownedByBinnacle;
  void writeBlocked;
  void busy;
  confirmingNavigate = false;
  confirmingDelete = false;
});

// A new selection or a retry re-runs the load; the object identity changes either way.
const request = $derived({ id: selection.id, attempt });

$effect(() => {
  const { id, attempt: retry } = request;
  let active = true;
  loading = true;
  failed = false;
  if (loadedId !== id) detail = undefined;
  loadedId = id;
  load(id, retry > 0)
    .then((result) => {
      if (!active) return;
      if (result) {
        detail = result;
        failed = result.retained === true;
      } else failed = true;
      loading = false;
    })
    .catch(() => {
      if (!active) return;
      failed = true;
      loading = false;
    });
  return () => {
    active = false;
  };
});

const STARS = [1, 2, 3, 4, 5];

// Order sections by helm relevance: facts first, reviews and provenance last.
const sections = $derived(detail?.sections ? orderSections(detail.sections) : undefined);

const credit = $derived(detail?.attribution ?? selection.attribution);
const extraSources = $derived((detail?.sources ?? []).filter((s) => s !== credit));
const sourceUrl = $derived(safeHttpUrl(detail?.url ?? selection.url ?? ''));
const hasFooter = $derived(Boolean(credit || extraSources.length || sourceUrl));

function measure(item: NormalizedItem): string {
  return item.unit ? `${item.value} ${item.unit}` : String(item.value);
}
</script>

<SlideOver
  dock="right"
  title={selection.name}
  subtitle={categoryLabel(selection.category)}
  ariaLabel="Details for {selection.name}"
  closeLabel="Close place details"
  {onClose}
  {onBack}
  backLabel="Back to find places"
  footer={hasFooter ? footer : undefined}
  bodyFlex
>
  <div class="panel-controls">
    {#if onLocate}
      <button type="button" class="btn btn-ghost" onclick={onLocate}>
        <Crosshair size={16} aria-hidden="true" />
        Show on chart
      </button>
    {/if}
    {#if onNavigateHere && !confirmingNavigate}
      <button
        type="button"
        class="btn btn-ghost"
        title="Start navigating to this place"
        bind:this={navigateTrigger}
        onclick={armNavigate}
        disabled={busy || writeBlocked || routeBusy}
      >
        <Navigation size={16} aria-hidden="true" />
        Navigate here
      </button>
    {/if}
    {#if onSaveWaypoint}
      <button
        type="button"
        class="btn btn-ghost"
        title="Save this place as a waypoint"
        onclick={onSaveWaypoint}
        disabled={busy || writeBlocked || waypointBusy}
      >
        <MapPin size={16} aria-hidden="true" />
        Save as waypoint
      </button>
    {/if}
    {#if selection.ownedByBinnacle && onEdit}
      <button type="button" class="btn btn-ghost" onclick={onEdit} disabled={busy || writeBlocked}>
        <SquarePen size={16} aria-hidden="true" />
        Edit
      </button>
    {/if}
    {#if selection.ownedByBinnacle && onDelete && !confirmingDelete}
      <button
        type="button"
        class="btn btn-danger"
        bind:this={deleteTrigger}
        onclick={armDelete}
        disabled={busy || writeBlocked}
      >
        <Trash2 size={16} aria-hidden="true" />
        Delete
      </button>
    {/if}
  </div>
  {#if writeBlocked && (selection.ownedByBinnacle || onSaveWaypoint || onNavigateHere)}
    <WriteAccessNote
      message={selection.ownedByBinnacle
        ? 'Read and write access is needed to navigate, save a waypoint, or change this personal note.'
        : 'Read and write access is needed to navigate or save a waypoint.'}
      requesting={requestingWriteAccess}
      onRequest={onRequestWriteAccess}
      outcome={writeOutcome}
    />
  {/if}
  {#if confirmingNavigate && onNavigateHere}
    <InlineConfirm
      question={`Start navigation to ${selection.name}? Check the destination before relying on it.`}
      confirmLabel="Start navigation"
      onConfirm={confirmNavigate}
      onCancel={() => cancelAction('navigate')}
    />
  {/if}
  {#if confirmingDelete && selection.ownedByBinnacle && onDelete && !busy && !writeBlocked}
    <InlineConfirm
      question="Delete this personal note?"
      onConfirm={onDelete}
      onCancel={() => cancelAction('delete')}
    />
  {/if}
  {#if mutationError}
    <p class="alert-note error-note action-note" role="alert">
      <span>{mutationError}</span>
      {#if onDismissMutationError}
        <button
          type="button"
          class="icon-btn"
          aria-label="Dismiss error"
          onclick={onDismissMutationError}
        >
          <X size={18} aria-hidden="true" />
        </button>
      {/if}
    </p>
  {/if}
  {#if detail}
    <p class="muted-note">Details checked: {detailAge}.</p>
  {/if}
  <button type="button" class="btn btn-ghost" disabled={loading} onclick={() => (attempt += 1)}>
    {loading ? 'Refreshing place details…' : 'Refresh place details'}
  </button>
  {#if loading && !detail}
    <p class="muted-note" role="status">Loading…</p>
  {/if}
  {#if failed}
    <LoadNote
      state="error"
      message={detail
        ? 'Could not refresh place details. Showing retained information; provider changes may be missing.'
        : 'Could not load the details for this place.'}
      onRetry={() => (attempt += 1)}
      retryLabel="Retry place details"
    />
  {/if}
  {#if sections}
    {#each sections as section (section.id)}
      {@const danger = section.items.find((item) => isDangerFlag(item.label, item.kind))}
      {@const listItems = section.items.filter((item) => !isDangerFlag(item.label, item.kind))}
      <section class="panel-section" aria-label={section.title}>
        <h3 class="caps-label">{section.title}</h3>
        <!-- The danger status always leads its section, rendered before the dl: a div between
             dt/dd pairs is non-conforming HTML. -->
        {#if danger}
          <div
            class="alert-note alert"
            class:alert-note--filled={danger.value === true}
            data-danger={danger.value === true
              ? 'true'
              : danger.value === false
                ? 'false'
                : 'unknown'}
          >
            {dangerFlagText(danger.value)}
          </div>
        {/if}
        <dl class="detail-list">
          {#each listItems as item (item)}
            {@const linkUrl =
              item.kind === 'link' && typeof item.value === 'string'
                ? safeHttpUrl(item.value)
                : undefined}
            {#if item.kind === 'note'}
              <div class="note-item">
                {#if !isRedundantNoteLabel(item.label, section.title)}
                  <dt>{item.label}</dt>
                {/if}
                <dd class="prose">{item.value}</dd>
              </div>
            {:else}
              <div class="item">
                <dt>{item.label}</dt>
                <dd>
                  {#if item.kind === 'availability'}
                    {@const value = String(item.value).toLowerCase()}
                    <span
                      class="badge"
                      class:badge--accent={value === 'yes'}
                      class:badge--select={value === 'nearby'}
                      >{item.value}</span
                    >
                  {:else if item.kind === 'flag'}
                    {@const flag = flagText(item.value).toLowerCase()}
                    <span
                      class="badge"
                      class:badge--accent={flag === 'yes'}
                      class:badge--select={flag === 'nearby'}
                    >
                      {flagText(item.value)}
                    </span>
                  {:else if linkUrl}
                    <a class="source-link" href={linkUrl} target="_blank" rel="noopener noreferrer"
                      >Open link<span class="visually-hidden">
                        for {item.label} (opens in a new tab)</span
                      ></a
                    >
                  {:else if item.kind === 'rating' && Number.isFinite(Number(item.value))}
                    {@const ratingValue = Number(item.value)}
                    {@const filled = Math.round(ratingValue)}
                    <span class="rating" role="img" aria-label={`Rating ${ratingValue} of 5`}>
                      {#each STARS as n (n)}
                        <Star
                          size={14}
                          fill={n <= filled ? 'currentColor' : 'none'}
                          aria-hidden="true"
                        />
                      {/each}
                    </span>
                  {:else if item.kind === 'measure'}
                    {measure(item)}
                  {:else}
                    {item.value}
                  {/if}
                </dd>
              </div>
            {/if}
          {/each}
        </dl>
      </section>
    {/each}
  {:else if detail?.fallbackText}
    <p class="prose">{detail.fallbackText}</p>
  {:else if !loading && !failed}
    <p class="muted-note" role="status">No extra detail for this place.</p>
  {/if}
</SlideOver>

{#snippet footer()}
  {#if credit}
    <span>{credit}</span>
  {/if}
  {#if extraSources.length > 0}
    <span>{extraSources.join(', ')}</span>
  {/if}
  {#if sourceUrl}
    <a class="source-link" href={sourceUrl} target="_blank" rel="noopener noreferrer">
      View source <span class="visually-hidden">(opens in a new tab)</span>
      <ExternalLink size={14} aria-hidden="true" />
    </a>
  {/if}
{/snippet}

<style>
.rating {
  display: inline-flex;
  color: var(--select);
}
/* The mutation error keeps its message and its dismiss control on one row, with the message taking
   the free space so the control stays at the end. */
.error-note span {
  flex: 1;
}
/* dl, dt, dd, and .item come from the shared .detail-list utility in panels.css. */
/* A note carries prose, so it spans the full width below its label instead of being squeezed
   into the value column and right-aligned. */
.note-item {
  padding-block: 0.2rem;
}
.note-item dd {
  margin-block-start: 0.15rem;
  line-height: 1.4;
}
/* The hazard danger status leads its section as a full-width banner on the global .alert-note
   frame: when dangerous to navigation it adds the shared .alert-note--filled tint (matching the
   weather warning treatment). A negative provider flag uses a quiet outline without implying safety. */
.alert {
  margin-block: 0.2rem;
  padding: 0.4rem 0.55rem;
  color: var(--text);
  font-weight: 600;
}
.alert[data-danger="false"] {
  border-color: var(--border);
  color: var(--text-muted);
  font-weight: 400;
}
.prose {
  white-space: pre-line;
  text-align: start;
}
.source-link {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  min-block-size: var(--control-size);
  margin-inline-start: auto;
  color: var(--accent);
}
</style>
