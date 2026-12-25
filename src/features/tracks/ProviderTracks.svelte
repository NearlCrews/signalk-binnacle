<script lang="ts">
import Upload from '@lucide/svelte/icons/upload';
import { onDestroy, untrack } from 'svelte';
import type { AuthController } from '$shared/signalk';
import {
  focusOnMount,
  InlineConfirm,
  LoadNote,
  pickTextFile,
  readErrorMessage,
  registerDismiss,
  restoreFocusAfterCancel,
  SavedList,
} from '$shared/ui';
import {
  createProviderTrackController,
  type ProviderTrackServices,
} from './provider-track-controller.svelte';
import { type TrackSummary, validTrim } from './provider-tracks';
import { parseTrackGpx, type TrackImport } from './track-gpx';
import { trackInstant } from './track-time';

const {
  services,
  auth,
  busy,
}: { services: ProviderTrackServices; auth: AuthController; busy: boolean } = $props();
const controller = createProviderTrackController(
  untrack(() => services),
  () => auth.writeBlocked,
  () => auth.status === 'unsecured',
);
const listing = $derived(controller.listing);
const disabled = $derived(auth.writeBlocked || busy || controller.loading);
let draft = $state.raw<TrackImport>();
let error = $state<string>();
let picking = $state(false);
let importTrigger = $state<HTMLButtonElement>();
let editing = $state.raw<TrackSummary>();
let editTrigger = $state<HTMLButtonElement>();
let from = $state('');
let to = $state('');
let confirming = $state(false);
let reviewTrigger = $state<HTMLButtonElement>();
const start = $derived(trackInstant(`${from.replace(' ', 'T')}Z`) ?? NaN);
const end = $derived(trackInstant(`${to.replace(' ', 'T')}Z`) ?? NaN);
const valid = $derived(editing && validTrim(editing, start, end));
const reviewing = $derived(picking || !!draft || !!editing);

onDestroy(controller.destroy);

// If reopened during a write, wait for it to finish before reading the new list.
$effect(() => {
  if (!busy && !listing && !controller.loading) void controller.refresh();
});

function cancelImport() {
  draft = undefined;
  void restoreFocusAfterCancel(() => importTrigger);
}

function cancelReview() {
  confirming = false;
  void restoreFocusAfterCancel(() => reviewTrigger);
}

$effect(() => {
  if (disabled) confirming = false;
  if (!editing && !draft) return;
  return registerDismiss(() => {
    if (busy) return;
    if (confirming) cancelReview();
    else if (editing) cancelEdit();
    else cancelImport();
  });
});

function utc(ms: number): string {
  return new Date(ms).toISOString().slice(0, -1).replace('T', ' ');
}

async function pick() {
  if (disabled || reviewing) return;
  picking = true;
  const file = await pickTextFile('.gpx,application/gpx+xml');
  picking = false;
  error = readErrorMessage(file);
  if (!file.ok) return;
  const result = parseTrackGpx(file.text);
  if (typeof result === 'string') error = result;
  else draft = result;
}

async function upload() {
  if (draft && (await controller.upload(draft))) draft = undefined;
}

function edit(track: TrackSummary, button: HTMLButtonElement) {
  editing = track;
  editTrigger = button;
  from = '';
  to = '';
}

function cancelEdit() {
  confirming = false;
  editing = undefined;
  void restoreFocusAfterCancel(() => editTrigger);
}

async function trim() {
  if (!editing || !confirming || !valid) return;
  confirming = false;
  if (await controller.trim(editing, start, end)) editing = undefined;
}
</script>

{#if controller.loading || (!listing && busy)}
  <LoadNote state="loading" message="Checking server tracks…" />
{:else if listing === 'error'}
  <LoadNote
    state="error"
    message="Could not load server tracks. Check the connection and the Signal K Tracks API."
    onRetry={() => void controller.refresh()}
    retryName="server tracks"
  />
{:else if listing === 'absent'}
  <p class="muted-note" role="status">
    Enable a Tracks API provider on Signal K to review and import tracks. Local recording still
    works.
  </p>
  <button type="button" class="btn" onclick={() => void controller.refresh()}>Check again</button>
{:else if listing}
  <p class="muted-note">
    History for this vessel from {listing.provider}. This list is separate from saved tracks and the
    current recording.
  </p>
  <div class="panel-controls">
    <button
      type="button"
      class="btn"
      bind:this={importTrigger}
      disabled={disabled || reviewing || controller.importUnsupported}
      onclick={pick}
    >
      <Upload size={16} aria-hidden="true" /> Import GPX
    </button>
    <button
      type="button"
      class="btn"
      aria-label="Refresh list of server tracks"
      disabled={busy || reviewing || controller.loading}
      onclick={() => void controller.refresh()}
    >
      Refresh list
    </button>
  </div>
  {#if controller.importUnsupported}
    <p class="muted-note" role="status">This provider cannot import tracks.</p>
  {/if}
  {#if error}
    <p class="alert-note" role="alert">{error}</p>
  {/if}
  {#if draft}
    <p class="muted-note">
      Import “{draft.properties.name}” as this vessel's history? The provider may merge it into the
      vessel's recording. Only import a passage this vessel made.
    </p>
    {#if !draft.properties.coordTimes}
      <p class="muted-note">This track has no times. Some providers require timed points.</p>
    {/if}
    <div class="panel-controls">
      <button
        type="button"
        class="btn btn-primary"
        disabled={disabled || controller.importUnsupported}
        onclick={upload}
      >
        Import track
      </button>
      <button type="button" class="btn" use:focusOnMount disabled={busy} onclick={cancelImport}>
        Cancel
      </button>
    </div>
  {/if}
  {#if controller.trimUnsupported}
    <p class="muted-note" role="status">This provider cannot trim part of a track.</p>
  {/if}
  {#if listing.truncated}
    <p class="muted-note" role="status">Showing the first 500 server tracks.</p>
  {/if}
  <SavedList
    items={listing.tracks}
    ariaLabel="Server tracks"
    empty={{
      kind: 'empty',
      title: 'No server tracks',
      message: 'This provider returned no tracks for this vessel.',
    }}
    key={(track) => track.key}
  >
    {#snippet card(track)}
      <div class="card-head"><span class="name" title={track.name}>{track.name}</span></div>
      <p class="muted-note">
        {track.imported ? 'Imported' : 'Recorded'} · {track.points}
        {track.points === 1 ? 'point' : 'points'}
      </p>
      {#if track.start !== undefined && track.end !== undefined && track.start <= track.end}
        <p class="muted-note">{utc(track.start)} to {utc(track.end)} UTC</p>
        {#if track.id && track.start < track.end}
          <button
            type="button"
            class="btn"
            disabled={disabled || reviewing || controller.trimUnsupported}
            onclick={(event) => edit(track, event.currentTarget)}
          >
            Trim time span
          </button>
          {#if track === editing}
            <p class="muted-note">
              Enter both UTC times within this track. The provider removes both endpoints and every
              point between them. Secured servers require an administrator session.
            </p>
            <label class="field-label"
              >From (UTC)
              <input
                class="input"
                type="text"
                maxlength="23"
                placeholder="YYYY-MM-DD HH:MM:SS"
                bind:value={from}
                use:focusOnMount
                disabled={busy || confirming}
              >
            </label>
            <label class="field-label"
              >To (UTC)
              <input
                class="input"
                type="text"
                maxlength="23"
                placeholder="YYYY-MM-DD HH:MM:SS"
                bind:value={to}
                disabled={busy || confirming}
              >
            </label>
            {#if from && to && !valid}
              <p class="muted-note" role="status">
                Choose an increasing interval shorter than the track, using YYYY-MM-DD HH:MM:SS.
              </p>
            {/if}
            {#if confirming && !disabled}
              <InlineConfirm
                question={`Remove points from “${track.name}” between ${utc(start)} and ${utc(end)} UTC, including both endpoints? Binnacle cannot undo this.`}
                confirmLabel="Trim track"
                onConfirm={trim}
                onCancel={cancelReview}
              />
            {:else}
              <div class="panel-controls">
                <button
                  type="button"
                  class="btn"
                  bind:this={reviewTrigger}
                  disabled={disabled || !valid || controller.trimUnsupported}
                  onclick={() => (confirming = true)}
                >
                  Review trim
                </button>
                <button type="button" class="btn" disabled={busy} onclick={cancelEdit}>
                  Cancel
                </button>
              </div>
            {/if}
          {/if}
        {/if}
      {/if}
    {/snippet}
  </SavedList>
{/if}

<style>
.input {
  inline-size: 100%;
}
.muted-note {
  overflow-wrap: anywhere;
}
</style>
