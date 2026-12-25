<script lang="ts">
import { onDestroy, onMount } from 'svelte';
import { MAX_HANDOFF_NOTE_LENGTH } from '$entities/handoff';
import { Clock, formatClockTime, formatMonthDay, MINUTE_MS } from '$shared/lib';
import { InlineConfirm, LoadNote, restoreFocusAfterCancel, SlideOver } from '$shared/ui';
import type { HandoffController } from './handoff-controller.svelte';

interface Props {
  controller: HandoffController;
  onClose: () => void;
  onBack?: () => void;
}

const { controller, onClose, onBack }: Props = $props();

let discardArmed = $state(false);
let discardTrigger = $state<HTMLButtonElement>();

$effect(() => {
  void controller.draft;
  discardArmed = false;
});

// A coarse minute tick keeps the snapshot ages honest during a long-open panel.
const clock = new Clock(MINUTE_MS);
onDestroy(() => clock.dispose());
onMount(() => {
  void controller.refresh();
});

function takeSnapshot(): void {
  if (controller.create(controller.draft)) controller.draft = '';
}

function ageText(createdAt: number): string {
  if (createdAt - clock.now > MINUTE_MS) return 'Future time, check clocks';
  const minutes = Math.max(0, Math.floor((clock.now - createdAt) / MINUTE_MS));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${(minutes % 60).toString().padStart(2, '0')}m ago`;
}

const SYNC_LABELS = {
  shared: 'Shared with other stations',
  pending: 'Waiting to sync',
  'device-only': 'On this device only',
} as const;
</script>

<SlideOver title="Watch handoff" closeLabel="Close watch handoff" {onClose} {onBack} bodyFlex>
  <p class="muted-note">
    Review status with the oncoming watch: a timestamped snapshot of what this station sees, with a
    short note. It records conditions to review together. It is never a statement that it is safe to
    take watch.
  </p>

  <section class="panel-section" aria-label="New snapshot">
    <h3 class="caps-label">New snapshot</h3>
    {#if controller.error}
      <p class="alert-note" role="alert">{controller.error}</p>
    {/if}
    <label class="note-field">
      <span class="field-label">Note for the oncoming watch</span>
      <textarea
        class="input"
        bind:value={controller.draft}
        maxlength={MAX_HANDOFF_NOTE_LENGTH}
        rows="3"
        placeholder="Sea state, traffic, engine, anything to watch"
      ></textarea>
    </label>
    <button
      type="button"
      class="btn btn-primary"
      disabled={controller.queueFull}
      onclick={takeSnapshot}
    >
      Take handoff snapshot
    </button>
    {#if controller.draft}
      <p class="muted-note">
        This note stays while this app is open, including when you change panels. Reloading or
        closing the app loses an unsaved note.
      </p>
      {#if discardArmed}
        <InlineConfirm
          question="Discard this handoff note?"
          confirmLabel="Discard note"
          onCancel={() => {
            discardArmed = false;
            void restoreFocusAfterCancel(() => discardTrigger);
          }}
          onConfirm={() => {
            controller.draft = '';
            discardArmed = false;
          }}
        />
      {:else}
        <button
          type="button"
          class="btn btn-ghost"
          bind:this={discardTrigger}
          onclick={() => (discardArmed = true)}
        >
          Discard note
        </button>
      {/if}
    {/if}
    <p class="muted-note">
      Taking a snapshot changes nothing else: no alarms are acknowledged and no navigation is
      altered.
    </p>
  </section>

  <section class="panel-section" aria-label="Snapshots">
    <h3 class="caps-label">Snapshots</h3>
    {#if controller.pendingCount > 0}
      <p class="muted-note" role="status">
        {controller.pendingCount}
        of 10 offline queue slots used.{controller.queueFull
          ? ' Sync queued snapshots before taking another. No queued records have been removed.'
          : ''}
      </p>
      <button
        type="button"
        class="btn"
        disabled={controller.syncing}
        onclick={() => void controller.syncDrafts()}
      >
        {controller.syncing ? 'Syncing snapshots…' : 'Retry syncing'}
      </button>
    {/if}
    {#if controller.memoryOnly}
      <p class="alert-note" role="alert">
        Device storage could not be updated. Changes are in memory only; keep this app open until
        syncing finishes.
      </p>
    {/if}
    {#if controller.loadState === 'unavailable'}
      <LoadNote
        state="error"
        message={controller.records.length
          ? 'Could not refresh shared snapshots. Saved snapshots remain below. New snapshots stay on this device and sync when the server returns.'
          : 'The shared store is unavailable. New snapshots stay on this device and sync when it returns.'}
        onRetry={() => void controller.refresh()}
        retryName="shared snapshots"
      />
    {:else if controller.loadState === 'loading' || controller.loadState === 'idle'}
      <LoadNote
        state="loading"
        message={controller.records.length
          ? 'Refreshing shared snapshots…'
          : 'Loading shared snapshots…'}
      />
    {:else}
      <button type="button" class="btn btn-ghost" onclick={() => void controller.refresh()}>
        Refresh snapshots
      </button>
      {#if controller.records.length === 0}
        <p class="muted-note">No snapshots yet. Take the first snapshot above.</p>
      {/if}
    {/if}
    {#if controller.records.length > 0}
      <ul class="bare-list card-list" aria-label="Watch snapshots">
        {#each controller.records as record (record.id)}
          <li class="card-frame">
            <div class="card-head">
              <span class="num when">
                {formatClockTime(record.createdAt)}
                {formatMonthDay(record.createdAt)}
              </span>
              <span class="muted-note age">{ageText(record.createdAt)}</span>
              <span class="badge badge--caps sync" class:badge--strong={record.sync === 'shared'}>
                {SYNC_LABELS[record.sync]}
              </span>
            </div>
            {#if record.note}
              <p class="snapshot-note">{record.note}</p>
            {/if}
            {#if record.facts.length > 0}
              <dl class="detail-list facts">
                {#each record.facts as fact, index (index)}
                  <div class="item">
                    <dt>{fact.label}</dt>
                    <dd>{fact.value}</dd>
                  </div>
                {/each}
              </dl>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </section>
</SlideOver>

<style>
.note-field {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.note-field textarea {
  resize: vertical;
}
/* The card list, the card inset, and the wrapping head come from the shared .card-list in cards.css. */
.age {
  margin: 0;
}
.sync {
  margin-inline-start: auto;
}
.snapshot-note {
  white-space: pre-line;
  margin: 0;
  overflow-wrap: anywhere;
}
.facts dd {
  overflow-wrap: anywhere;
  text-align: end;
}
</style>
