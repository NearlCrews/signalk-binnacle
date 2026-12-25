<script lang="ts">
import Download from '@lucide/svelte/icons/download';
import Eraser from '@lucide/svelte/icons/eraser';
import History from '@lucide/svelte/icons/history';
import Pause from '@lucide/svelte/icons/pause';
import Play from '@lucide/svelte/icons/play';
import Route from '@lucide/svelte/icons/route';
import Save from '@lucide/svelte/icons/save';
import Trash2 from '@lucide/svelte/icons/trash-2';
import Undo2 from '@lucide/svelte/icons/undo-2';
import {
  hasDrawableTrack,
  hasTrackGaps,
  latestTrackSegment,
  type TrackRecorder,
} from '$entities/track';
import {
  formatClockTime,
  formatDuration,
  formatMonthDay,
  formatNm,
  formatSpeedOr,
  PLACEHOLDER,
  type ReactiveClock,
  speedUnit,
  type UnitsSelection,
} from '$shared/lib';
import { crossesLocalMidnight } from '$shared/nav';
import type { PersistedValue, TrackSettings } from '$shared/settings';
import { type AuthController, resourcesProviderNote } from '$shared/signalk';
import {
  ArmedRow,
  createPanelMinimize,
  Disclosure,
  defaultSaveName,
  InlineConfirm,
  LoadNote,
  NameEntry,
  resolveSaveName,
  restoreFocusAfterCancel,
  SavedList,
  type SavedListEmpty,
  SlideOver,
  VisibilityToggle,
  WriteAccessNote,
} from '$shared/ui';
import {
  computePassageDebrief,
  DEBRIEF_MIN_DISTANCE_METERS,
  DEBRIEF_MIN_DURATION_SECONDS,
  debriefReady,
} from './debrief';
import ProviderTracks from './ProviderTracks.svelte';
import type {
  createTrackController,
  TrackLoadState,
  TracksProvisioning,
} from './track-controller.svelte';
import type { SavedTrack } from './tracks-client';

interface Props {
  auth: AuthController;
  recorder: TrackRecorder;
  // The per-category display profile (or the coarse mode); only the two speed stats are
  // preference-dependent, so the panel takes the resolved selection rather than the store.
  units: UnitsSelection;
  // Whether the shell is currently feeding the recorder: stale or missing GPS keeps every fix out
  // of consider(), so an armed recorder is waiting, not recording.
  positionStale: boolean;
  hasPosition: boolean;
  clock: ReactiveClock;
  settings: PersistedValue<TrackSettings>;
  saved: SavedTrack[];
  shown: ReadonlySet<string>;
  loadState: TrackLoadState;
  // Whether the server has a tracks resource provider at all, which is why a save can fail on a
  // server that is otherwise reachable and authorized.
  provisioning: TracksProvisioning;
  providerTracks?: ReturnType<typeof createTrackController>['providerTracks'];
  busy: boolean;
  routeBusy: boolean;
  persistenceDegraded: boolean;
  onRetry: () => void;
  // Resolves whether the write succeeded, so a failure keeps the name form and its entered value.
  onSave: (name: string) => Promise<boolean>;
  // Save the current track as a reusable route, and navigate back along it (retrace home).
  onSaveAsRoute: (name: string) => Promise<boolean>;
  onTrackHome: () => void;
  onDelete: (id: string) => void;
  onToggleSaved: (id: string, shown: boolean) => void;
  onExport: (track: SavedTrack) => void;
  // Enter history playback over a saved track's recorded span (epoch ms). Optional because the
  // panel cannot reach the time-travel slice across features; the integrator wires it to the
  // time-travel controller, and the action appears only on a track that carries its times.
  onPlayback?: (track: SavedTrack, startMs: number, endMs: number) => void;
  // Whether a history provider is known on the server; false keeps the Play back action visible
  // but disabled with the reason, the same grayed treatment as the Playback menu tile.
  playbackAvailable?: boolean;
  onClose: () => void;
  onBack?: () => void;
}

const {
  auth,
  recorder,
  units,
  positionStale,
  hasPosition,
  clock,
  settings,
  saved,
  shown,
  loadState,
  provisioning,
  providerTracks,
  busy,
  routeBusy,
  persistenceDegraded,
  onRetry,
  onSave,
  onSaveAsRoute,
  onTrackHome,
  onDelete,
  onToggleSaved,
  onExport,
  onPlayback,
  playbackAvailable,
  onClose,
  onBack,
}: Props = $props();

const stats = $derived(recorder.stats);
const colorMode = $derived(settings.value.colorMode);
// Until the track has captured a point, its stats are absent, not zero, so show the placeholder.
const hasTrack = $derived(recorder.points.length > 0);

// An armed recorder with stale or missing GPS accepts no points: that is waiting, not recording.
const waitingForGps = $derived(!recorder.paused && (positionStale || !hasPosition));
const lastAccepted = $derived(recorder.points[recorder.points.length - 1]);
const lastAcceptedAge = $derived.by(() => {
  if (!lastAccepted) return '';
  const seconds = Math.max(0, Math.round((clock.now - lastAccepted.t) / 1000));
  return seconds < 90 ? `${seconds} s ago` : `${Math.round(seconds / 60)} min ago`;
});
// The latest segment began with a gap recently: name the break so the trail is not mistaken for
// a continuous line back through the outage.
const RECENT_SEGMENT_MS = 10 * 60_000;
const resumedNewSegment = $derived.by(() => {
  const points = recorder.points;
  for (let i = points.length - 1; i > 0; i -= 1) {
    if (points[i].gap) return clock.now - points[i].t <= RECENT_SEGMENT_MS;
  }
  return false;
});
const canSaveTrack = $derived(hasDrawableTrack(recorder.points));
const debrief = $derived(computePassageDebrief(recorder.points));
// Built from the same constants the gate reads, so the copy cannot drift from the threshold.
const debriefThresholdNote =
  `The debrief appears once the current track covers at least ` +
  `${formatDuration(DEBRIEF_MIN_DURATION_SECONDS)} and ${formatNm(DEBRIEF_MIN_DISTANCE_METERS)} nm: ` +
  `time underway versus stopped, distance, speeds while underway, and the longest continuous leg.`;
// The end time already reads as a clock time; only a passage that crossed local midnight needs the
// day named beside it.
const debriefEndDay = $derived(
  debrief && crossesLocalMidnight(debrief.startMs, debrief.endMs)
    ? formatMonthDay(debrief.endMs)
    : '',
);
const canMakeRoute = $derived(latestTrackSegment(recorder.points).length >= 2);
const trackHasGaps = $derived(hasTrackGaps(recorder.points));
const storageMissing = $derived(provisioning === 'unprovisioned');
const writesDisabled = $derived(auth.writeBlocked || busy);
const routeActionsDisabled = $derived(auth.writeBlocked || busy || routeBusy || !canMakeRoute);
const minimize = createPanelMinimize();
const panelId = $props.id();
let saveTrackTrigger = $state<HTMLButtonElement>();
let saveRouteTrigger = $state<HTMLButtonElement>();
let discardTrigger = $state<HTMLButtonElement>();
let retraceTrigger = $state<HTMLButtonElement>();

// Mirrors the longest Playback range (the seven-day preset). The panel cannot import the
// time-travel slice across features, and its own explainer above already names the same bound.
const PLAYBACK_HISTORY_MS = 7 * 24 * 60 * 60 * 1000;

// "Aug 30 09:14 to 17:41", naming the end day only when the span crosses local midnight, the same
// convention as the debrief's end column. Empty when the track carries no times.
function savedSpanText(track: SavedTrack): string {
  if (track.startMs === undefined || track.endMs === undefined) return '';
  const endDay = crossesLocalMidnight(track.startMs, track.endMs)
    ? `${formatMonthDay(track.endMs)} `
    : '';
  return `${formatMonthDay(track.startMs)} ${formatClockTime(track.startMs)} to ${endDay}${formatClockTime(track.endMs)}`;
}

// Each saved track's distance, duration, and recorded span, formatted once per change. They ride on
// the SavedTrack as metadata saved with the geometry (SI stats, coordTimes-derived span), so the
// card reads them without re-walking the points; a track saved without them shows the placeholder
// for the stats and no span row.
const savedCards = $derived(
  saved.map((track) => ({
    track,
    distanceNm: track.distanceMeters == null ? PLACEHOLDER : formatNm(track.distanceMeters),
    durationText:
      track.durationSeconds == null ? PLACEHOLDER : formatDuration(track.durationSeconds),
    spanText: savedSpanText(track),
    span:
      track.startMs !== undefined && track.endMs !== undefined
        ? { startMs: track.startMs, endMs: track.endMs }
        : undefined,
  })),
);

// An empty saved list means something different in each state: still reading, failed, nowhere to
// read from, or genuinely nothing saved yet.
function savedEmptyMessage(state: TrackLoadState, missingStorage: boolean): SavedListEmpty {
  if (state === 'loading') return { kind: 'loading', message: 'Loading saved tracks…' };
  if (missingStorage)
    return {
      kind: 'unavailable',
      message: 'Saved tracks are unavailable until this server has track storage.',
    };
  if (state === 'error') return { kind: 'unavailable', message: 'Saved tracks are unavailable.' };
  return {
    kind: 'empty',
    title: 'No saved tracks',
    message: 'Record a track, then tap Save to keep it.',
  };
}

const savedEmptyText = $derived(savedEmptyMessage(loadState, storageMissing));

let serverExpanded = $state(false);

// Naming a save happens inline through NameEntry rather than a native prompt; one state drives both
// the Save and the Save-as-route flows, so only one name form is open at a time.
let naming = $state<'track' | 'route' | null>(null);
let savingName = $state(false);
function cancelName(): void {
  const target = naming;
  naming = null;
  void restoreFocusAfterCancel(() => (target === 'route' ? saveRouteTrigger : saveTrackTrigger));
}
// The form closes only once the write is accepted. Closing it on submit discarded the name the
// navigator typed the moment a save failed, which is exactly when it is worth keeping: the failure
// itself is reported on the app-wide toast, so there would be nothing left to retry from.
async function confirmName(value: string): Promise<boolean> {
  if (
    savingName ||
    writesDisabled ||
    (naming === 'track' ? storageMissing || !canSaveTrack : routeActionsDisabled)
  )
    return false;
  const target = naming;
  if (!target) return false;
  const trimmed = resolveSaveName(value, target === 'route' ? 'Route' : 'Track');
  savingName = true;
  try {
    const ok = target === 'track' ? await onSave(trimmed) : await onSaveAsRoute(trimmed);
    if (ok) naming = null;
    return ok;
  } finally {
    savingName = false;
  }
}

// Discarding the live recording is destructive, so it arms the same inline confirm as the
// saved-track delete rather than a blocking window.confirm.
let confirmingClear = $state(false);
let confirmingRetrace = $state(false);
function confirmRetrace(): void {
  confirmingRetrace = false;
  if (routeActionsDisabled) return;
  onTrackHome();
  // The Locate idiom: the chart and the new guidance strip are the point once navigation starts.
  minimize.collapse();
}
function confirmClear(): void {
  confirmingClear = false;
  // A name belongs to this recording, never to points collected after a discard.
  naming = null;
  recorder.clear();
}

// Deleting a saved track is destructive, so it arms a confirm step rather than firing on a
// single tap where a mis-tap on a rolling deck would lose a saved track.
const armedDelete = new ArmedRow((id) => {
  if (!writesDisabled) onDelete(id);
});

// A second action replaces the pending question, including across the live
// recording and saved list, so there is only one decision to confirm.
function armAction(action: 'discard' | 'retrace' | { deleteId: string }): void {
  confirmingClear = action === 'discard';
  confirmingRetrace = action === 'retrace';
  if (typeof action === 'object') armedDelete.arm(action.deleteId);
  else armedDelete.cancel();
}

$effect(() => {
  void providerTracks?.session;
  void saved;
  armedDelete.cancel();
});

$effect(() => {
  if (writesDisabled) armedDelete.cancel();
  if (busy || !hasTrack) confirmingClear = false;
  if (routeActionsDisabled) confirmingRetrace = false;
});

function cancelDelete(id: string): void {
  armedDelete.cancel();
  void restoreFocusAfterCancel(() => {
    const row = document.getElementById(`${panelId}-actions-${encodeURIComponent(id)}`);
    return (
      row?.querySelector<HTMLButtonElement>('button[data-track-action="delete"]:not(:disabled)') ??
      row?.querySelector<HTMLButtonElement>('button[data-track-action="download"]') ??
      undefined
    );
  });
}

function setColorMode(mode: TrackSettings['colorMode']): void {
  settings.set({ ...settings.value, colorMode: mode });
}
</script>

<SlideOver title="Tracks" closeLabel="Close tracks panel" bodyFlex {onClose} {onBack} {minimize}>
  {#if auth.writeBlocked}
    <WriteAccessNote
      message="This display has read-only access. Request read and write access to save, import, or delete tracks."
      requesting={auth.upgrading}
      onRequest={() => void auth.requestWriteAccess()}
      outcome={auth.upgradeOutcome}
    />
  {/if}
  {#if storageMissing}
    <LoadNote
      state="error"
      message={resourcesProviderNote(
        'This Signal K server has no track storage for Saved tracks. Enable the tracks resource to use Save.',
        'add tracks under Resources (custom)',
      )}
      {onRetry}
      retryKind="probe"
    />
  {/if}
  {#if persistenceDegraded}
    <p class="alert-note" role="alert">
      {storageMissing
        ? 'Track storage is memory-only. The current track will be lost on reload. Saving to the server is unavailable until track storage is enabled there.'
        : 'Track storage is memory-only. The current track will be lost on reload. Save it to the server before leaving.'}
    </p>
  {/if}
  <p class="muted-note">
    A track is the breadcrumb trail of where the boat has been. Recording starts automatically while
    underway. Looking for older movement? Playback reviews bounded ranges from the server's own
    history, up to seven days.
  </p>
  <p class="muted-note status" class:status--on={!recorder.paused && !waitingForGps} role="status">
    {recorder.paused
      ? 'Paused'
      : waitingForGps
        ? lastAccepted
          ? `Waiting for fresh GPS. Last accepted fix ${lastAcceptedAge}. Recording resumes automatically.`
          : 'Waiting for fresh GPS. Recording starts automatically.'
        : 'Recording'}
  </p>
  {#if !recorder.paused && !waitingForGps && resumedNewSegment}
    <p class="muted-note" role="status">Recording resumed as a new segment after a GPS gap.</p>
  {/if}
  <div class="panel-controls">
    {#if recorder.paused}
      <button type="button" class="btn" onclick={() => recorder.resume()}>
        <Play size={16} aria-hidden="true" />
        Resume
      </button>
    {:else}
      <button type="button" class="btn" onclick={() => recorder.pause()}>
        <Pause size={16} aria-hidden="true" />
        Pause
      </button>
    {/if}
    <button
      type="button"
      class="btn btn-primary"
      bind:this={saveTrackTrigger}
      onclick={() => (naming = 'track')}
      disabled={!canSaveTrack || writesDisabled || storageMissing}
    >
      <Save size={16} aria-hidden="true" />
      Save
    </button>
    <button
      type="button"
      class="btn btn-danger"
      bind:this={discardTrigger}
      onclick={() => armAction('discard')}
      disabled={recorder.points.length === 0 || busy}
    >
      <Eraser size={16} aria-hidden="true" />
      Discard
    </button>
  </div>
  {#if naming === 'track'}
    <NameEntry
      label="Save track as"
      value={defaultSaveName('Track')}
      onConfirm={confirmName}
      busy={savingName}
      onCancel={cancelName}
    />
  {/if}
  {#if confirmingClear && !busy}
    <InlineConfirm
      question="Discard the current track? This cannot be undone."
      confirmLabel="Discard"
      onConfirm={confirmClear}
      onCancel={() => {
        confirmingClear = false;
        void restoreFocusAfterCancel(() => discardTrigger);
      }}
    />
  {/if}

  <section class="panel-section" aria-label="Track color">
    <h3 class="caps-label">Track color</h3>
    <div class="segmented" role="group" aria-label="Track color">
      <button
        type="button"
        class="btn"
        class:is-on={colorMode === 'speed'}
        aria-pressed={colorMode === 'speed'}
        onclick={() => setColorMode('speed')}
      >
        Speed
      </button>
      <button
        type="button"
        class="btn"
        class:is-on={colorMode === 'solid'}
        aria-pressed={colorMode === 'solid'}
        onclick={() => setColorMode('solid')}
      >
        One color
      </button>
    </div>
  </section>

  <div class="panel-controls">
    <button
      type="button"
      class="btn"
      bind:this={saveRouteTrigger}
      onclick={() => (naming = 'route')}
      disabled={routeActionsDisabled}
    >
      <Route size={16} aria-hidden="true" />
      Save as route
    </button>
    <button
      type="button"
      class="btn"
      bind:this={retraceTrigger}
      onclick={() => armAction('retrace')}
      disabled={routeActionsDisabled}
    >
      <Undo2 size={16} aria-hidden="true" />
      Retrace track
    </button>
  </div>
  {#if naming === 'route'}
    <NameEntry
      label="Save as route"
      value={defaultSaveName('Route')}
      onConfirm={confirmName}
      busy={savingName}
      onCancel={cancelName}
    />
  {/if}
  {#if confirmingRetrace && !routeActionsDisabled}
    <InlineConfirm
      question="Start navigation back along the latest continuous track segment? Check the route before relying on it."
      confirmLabel="Start retrace"
      onConfirm={confirmRetrace}
      onCancel={() => {
        confirmingRetrace = false;
        void restoreFocusAfterCancel(() => retraceTrigger);
      }}
    />
  {/if}
  <p class="muted-note">
    Save keeps the track. Save as route makes a reusable route you can follow again. Retrace track
    navigates back the way you came.
  </p>
  {#if trackHasGaps}
    <p class="muted-note">
      GPS gaps split this track. Route actions use only the latest continuous segment. Saving the
      track keeps all segments.
    </p>
  {:else if hasTrack && !canMakeRoute}
    <p class="muted-note">Record at least two connected points to save or retrace a route.</p>
  {/if}

  <section class="panel-section" aria-label="Current track">
    <h3 class="caps-label">Current track</h3>
    <p class="muted-note">
      {recorder.points.length} {recorder.points.length === 1 ? 'point' : 'points'}
    </p>
    <dl class="stat-grid">
      <dt>Distance</dt>
      <dd>
        <span class="num">{hasTrack ? formatNm(stats.distanceMeters) : PLACEHOLDER}</span>
        <span class="unit">nm</span>
      </dd>
      <dt>Duration</dt>
      <dd>
        <span class="num">{hasTrack ? formatDuration(stats.durationSeconds) : PLACEHOLDER}</span>
        <span class="unit"></span>
      </dd>
      <dt>Avg speed</dt>
      <dd>
        <span class="num">{hasTrack ? formatSpeedOr(stats.avgSog, units) : PLACEHOLDER}</span>
        <span class="unit">{speedUnit(units)}</span>
      </dd>
      <dt>Top speed</dt>
      <dd>
        <span class="num">{hasTrack ? formatSpeedOr(stats.maxSog, units) : PLACEHOLDER}</span>
        <span class="unit">{speedUnit(units)}</span>
      </dd>
    </dl>
  </section>

  <Disclosure label="Passage debrief">
    {#if debrief && debriefReady(debrief)}
      <dl class="stat-grid">
        <dt>Start</dt>
        <dd>
          <span class="num">{formatClockTime(debrief.startMs)}</span>
          <span class="unit"></span>
        </dd>
        <dt>End</dt>
        <dd>
          <span class="num">{formatClockTime(debrief.endMs)}</span>
          <span class="unit">{debriefEndDay}</span>
        </dd>
        <dt>Underway</dt>
        <dd>
          <span class="num">{formatDuration(debrief.underwaySeconds)}</span>
          <span class="unit"></span>
        </dd>
        <dt>Stopped</dt>
        <dd>
          <span class="num">{formatDuration(debrief.stoppedSeconds)}</span>
          <span class="unit"></span>
        </dd>
        <dt>Distance</dt>
        <dd>
          <span class="num">{formatNm(debrief.distanceMeters)}</span>
          <span class="unit">nm</span>
        </dd>
        <dt>Avg underway</dt>
        <dd>
          <span class="num">{formatSpeedOr(debrief.avgUnderwaySog, units)}</span>
          <span class="unit">{speedUnit(units)}</span>
        </dd>
        <dt>Top underway</dt>
        <dd>
          <span class="num">{formatSpeedOr(debrief.maxUnderwaySog, units)}</span>
          <span class="unit">{speedUnit(units)}</span>
        </dd>
        <dt>Longest leg</dt>
        <dd>
          <span class="num">
            {debrief.longestLeg ? formatNm(debrief.longestLeg.distanceMeters) : PLACEHOLDER}
          </span>
          <span class="unit">nm</span>
        </dd>
        <dt>Leg time</dt>
        <dd>
          <span class="num">
            {debrief.longestLeg ? formatDuration(debrief.longestLeg.durationSeconds) : PLACEHOLDER}
          </span>
          <span class="unit"></span>
        </dd>
      </dl>
    {:else}
      <p class="muted-note">{debriefThresholdNote}</p>
    {/if}
  </Disclosure>

  {#if providerTracks}
    <Disclosure label="Server tracks and GPX import" bind:expanded={serverExpanded}>
      {#if serverExpanded}
        {#key providerTracks.session}
          <ProviderTracks services={providerTracks} {auth} {busy} />
        {/key}
      {/if}
    </Disclosure>
  {/if}

  <!-- The storage note above already explains a failed read on a server without track storage. -->
  {#if loadState === 'error' && !storageMissing}
    <LoadNote
      state="error"
      message={saved.length > 0
        ? 'Could not refresh saved tracks. Showing the last loaded tracks.'
        : 'Could not load saved tracks. Check the connection, then retry.'}
      {onRetry}
      retryName="saved tracks"
    />
  {:else if loadState === 'loading' && saved.length > 0}
    <LoadNote state="refreshing" message="Refreshing saved tracks…" />
  {/if}
  <SavedList
    heading="Saved tracks"
    onRefresh={!storageMissing && (loadState === 'ready' || loadState === 'loading')
      ? onRetry
      : undefined}
    refreshDisabled={busy || loadState === 'loading'}
    items={savedCards}
    empty={savedEmptyText}
    key={({ track }) => track.id}
  >
    {#snippet card({ track, distanceNm, durationText, spanText, span })}
      <div class="card-head">
        <span class="name" title={track.name}>{track.name}</span>
      </div>
      {#if track.imported}
        <p class="muted-note">Imported</p>
      {/if}
      <dl class="card-stats">
        <div>
          <dt class="caps-label">Distance</dt>
          <dd><span class="num">{distanceNm}</span> <span class="unit">nm</span></dd>
        </div>
        <div>
          <dt class="caps-label">Duration</dt>
          <dd><span class="num">{durationText}</span></dd>
        </div>
        {#if spanText}
          <div>
            <dt class="caps-label">Recorded</dt>
            <dd><span class="num">{spanText}</span></dd>
          </div>
        {/if}
      </dl>
      {#if armedDelete.isArmed(track.id) && !writesDisabled}
        <InlineConfirm
          question="Delete this track?"
          onConfirm={() => armedDelete.confirm(track.id)}
          onCancel={() => cancelDelete(track.id)}
        />
      {:else}
        <div class="actions" id={`${panelId}-actions-${encodeURIComponent(track.id)}`}>
          <VisibilityToggle
            itemName={track.name}
            visible={shown.has(track.id)}
            onToggle={(v) => onToggleSaved(track.id, v)}
          />
          {#if onPlayback && span}
            {@const beyondHistory = clock.now - span.endMs > PLAYBACK_HISTORY_MS}
            <button
              type="button"
              class="icon-btn"
              aria-label={`Play back track ${track.name}`}
              title={playbackAvailable === false
                ? 'Playback needs a history provider plugin on the server.'
                : beyondHistory
                  ? 'Playback covers the last seven days of history. This track ended before that.'
                  : 'Play back this span'}
              disabled={playbackAvailable === false || beyondHistory}
              onclick={() => onPlayback(track, span.startMs, span.endMs)}
            >
              <History size={18} aria-hidden="true" />
            </button>
          {/if}
          <button
            type="button"
            class="icon-btn"
            aria-label={`Download track file for ${track.name}`}
            data-track-action="download"
            title="Download track file (.geojson)"
            onclick={() => onExport(track)}
          >
            <Download size={18} aria-hidden="true" />
          </button>
          <button
            type="button"
            class="icon-btn icon-btn--danger"
            aria-label={`Delete track ${track.name}`}
            data-track-action="delete"
            title="Delete"
            onclick={() => armAction({ deleteId: track.id })}
            disabled={writesDisabled}
          >
            <Trash2 size={18} aria-hidden="true" />
          </button>
        </div>
      {/if}
    {/snippet}
  </SavedList>
</SlideOver>

<style>
/* The recording-state line: muted while paused, accented while a track is being captured. */
.status--on {
  color: var(--accent);
  font-weight: 600;
}
/* The current-track stats use the global .stat-grid system in app.css. */
/* The saved-track card list, name, stats, and actions come from the global .saved system in app.css. */
/* The armed confirms (saved-track delete, live-track discard) come from the shared InlineConfirm
   component. */
</style>
