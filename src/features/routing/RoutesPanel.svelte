<script lang="ts">
import ArrowLeftRight from '@lucide/svelte/icons/arrow-left-right';
import Download from '@lucide/svelte/icons/download';
import ListOrdered from '@lucide/svelte/icons/list-ordered';
import Navigation from '@lucide/svelte/icons/navigation';
import Plus from '@lucide/svelte/icons/plus';
import Save from '@lucide/svelte/icons/save';
import Square from '@lucide/svelte/icons/square';
import SquarePen from '@lucide/svelte/icons/square-pen';
import Trash2 from '@lucide/svelte/icons/trash-2';
import Upload from '@lucide/svelte/icons/upload';
import X from '@lucide/svelte/icons/x';
import {
  type Route,
  type RouteHighlight,
  type RouteWaypoint,
  routeDistanceMeters,
} from '$entities/route';
import type { WeatherGrid, WeatherStatus } from '$entities/weather';
import type { LatLon } from '$shared/geo';
import { createMediaQuery, formatNm, NARROW_QUERY, type UnitsSelection } from '$shared/lib';
import type { PersistedValue } from '$shared/settings';
import { type AuthController, resourcesProviderNote } from '$shared/signalk';
import {
  ArmedRow,
  createPanelMinimize,
  defaultSaveName,
  InlineConfirm,
  LoadNote,
  NameEntry,
  OverflowActions,
  pickTextFile,
  readErrorMessage,
  resolveSaveName,
  restoreFocusAfterCancel,
  SavedList,
  type SavedListEmpty,
  SlideOver,
  VisibilityToggle,
  WriteAccessNote,
} from '$shared/ui';
import { type GpxParseResult, parseGpxRoutesDetailed } from './gpx-import';
import RouteEditPlan from './RouteEditPlan.svelte';
import RoutePointEditor from './RoutePointEditor.svelte';
import type { RouteLoadState, RoutesProvisioning } from './route-controller.svelte';
import { downloadRouteGpx } from './route-gpx';

interface Props {
  auth: AuthController;
  routes: Route[];
  shownIds: ReadonlySet<string>;
  // The route currently under edit on the chart, or undefined when not editing.
  working: Route | undefined;
  // The active (being navigated) route id, or undefined when none is active.
  activeId: string | undefined;
  refreshing: boolean;
  loadState: RouteLoadState;
  // Whether the server has a routes provider at all, which is why a load can fail on a server
  // that is otherwise reachable and authorized.
  provisioning?: RoutesProvisioning;
  busy: boolean;
  // Which leg or waypoint of the working route is cross-highlighted, so the matching rows light up.
  highlight: RouteHighlight | undefined;
  // Tap a leg row to highlight it on the chart, and pan the chart to it when it is off-screen.
  onHighlightLeg: (index: number) => void;
  // A transient error to show (a failed save, activate, stop, or delete), or undefined when clear.
  error: string | undefined;
  // True when error is specifically the route editor's lazy-load failure, so a Retry action shows;
  // other errors (a failed save, activate, stop, delete) have no editor to retry loading.
  editorLoadFailed: boolean;
  onRetryEditor: () => void;
  onRetry: () => void;
  onNew: () => void;
  onEditRoute: (id: string) => void;
  // Called with the name the user enters; the panel collects it via the inline NameEntry form.
  // Resolves whether the write succeeded, so a failure keeps the name form and its entered value.
  onSave: (name: string) => Promise<boolean>;
  onCancelEdit: () => void;
  onSetWaypoints?: (waypoints: RouteWaypoint[]) => boolean;
  getChartCenter?: () => LatLon | undefined;
  onToggleShown: (id: string, shown: boolean) => void;
  // Pan the chart to a route's start without changing its shown state.
  onLocate: (id: string) => void;
  onActivate: (id: string) => void;
  onStop: () => void;
  // Save a reversed copy of the route, for the return leg.
  // Rename a saved route in place, resolving whether the write was accepted so the form can stay
  // open with the typed name on a failure. Absent hides the action.
  onRename?: (id: string, name: string) => Promise<boolean>;
  // Open Offline charts, so the advisory route-coverage check is reachable from the plan a
  // navigator is reading rather than two groups away. Absent hides the link.
  onOpenOfflineCharts?: (routeId: string) => void;
  onReverse: (id: string) => void;
  // Keep GPX encoding and parsing in the on-demand panel.
  onImportGpx: (parsed: GpxParseResult) => void;
  // The planning speed (knots), persisted, that turns leg distances into per-waypoint passage times.
  planningSpeed: PersistedValue<number>;
  // The loaded forecast grid, for the plan's per-arrival wind lines; absent when the weather layer
  // has never fetched one, which leaves the plan unchanged.
  weatherGrid?: WeatherGrid | undefined;
  weatherStatus?: WeatherStatus;
  weatherNowMs?: number;
  onOpenForecast?: () => void;
  // The per-category display units for those wind lines.
  units?: UnitsSelection;
  onDelete: (id: string) => void;
  onClose: () => void;
  onBack?: () => void;
}

const {
  auth,
  routes,
  shownIds,
  working,
  activeId,
  refreshing,
  loadState,
  provisioning = 'unknown',
  busy,
  highlight,
  onHighlightLeg,
  error,
  editorLoadFailed,
  onRetryEditor,
  onRetry,
  onNew,
  onEditRoute,
  onSave,
  onCancelEdit,
  onSetWaypoints,
  getChartCenter,
  onToggleShown,
  onLocate,
  onActivate,
  onStop,
  onRename,
  onOpenOfflineCharts,
  onReverse,
  onImportGpx,
  planningSpeed,
  weatherGrid = undefined,
  weatherStatus,
  weatherNowMs,
  onOpenForecast,
  units = 'metric',
  onDelete,
  onClose,
  onBack,
}: Props = $props();

const writesDisabled = $derived(auth.writeBlocked || busy);
const storageMissing = $derived(provisioning === 'unprovisioned');
const panelId = $props.id();
let saveTrigger = $state<HTMLButtonElement>();
let cancelEditTrigger = $state<HTMLButtonElement>();
let editingGroup = $state<HTMLDivElement>();

function restoreSavedAction(id: string, action: 'start' | 'stop' | 'overflow'): void {
  void restoreFocusAfterCancel(() => {
    const row = document.getElementById(`${panelId}-actions-${encodeURIComponent(id)}`);
    const selector =
      action === 'overflow'
        ? 'button[aria-haspopup="menu"]'
        : `button[data-route-action="${action}"]`;
    return (
      row?.querySelector<HTMLButtonElement>(`${selector}:not(:disabled)`) ??
      document.getElementById(`${panelId}-name-${encodeURIComponent(id)}`) ??
      undefined
    );
  });
}

// Delete is destructive and, for the active route, also stops navigation, so it arms a confirm step
// rather than firing on a single tap where a mis-tap on a rolling deck would lose a saved route.
const armedDelete = new ArmedRow((id) => {
  if (!writesDisabled) onDelete(id);
});
let confirmingActivateId = $state<string | undefined>();
let confirmingStopId = $state<string | undefined>();
let actionMenuId = $state<string | undefined>();

// One card confirmation at a time: a second question opening elsewhere in the list would leave two
// destructive answers on screen at once.
function requestActivation(id: string): void {
  confirmingStopId = undefined;
  armedDelete.cancel();
  renamingId = undefined;
  confirmingActivateId = id;
}

function confirmActivation(): void {
  const id = confirmingActivateId;
  confirmingActivateId = undefined;
  if (!id || writesDisabled || working || id === activeId) return;
  onActivate(id);
  // The Locate idiom: the chart and the new guidance strip are the point once navigation starts.
  minimize.collapse();
}

// Stopping ends navigation for the whole boat, so it confirms in the card the way activation and
// deletion do rather than firing on a single tap.
function requestStop(id: string): void {
  actionMenuId = undefined;
  confirmingActivateId = undefined;
  armedDelete.cancel();
  confirmingStopId = id;
}

function confirmStop(): void {
  const id = confirmingStopId;
  confirmingStopId = undefined;
  if (id && id === activeId && !writesDisabled) onStop();
}

function requestDelete(id: string): void {
  confirmingActivateId = undefined;
  confirmingStopId = undefined;
  armedDelete.arm(id);
}

// A refresh can replace the points under the same route id. An active-route change
// also changes the effect of deleting it. Require a fresh choice in either case.
$effect(() => {
  void routes;
  void activeId;
  void working?.id;
  void writesDisabled;
  confirmingActivateId = undefined;
  confirmingStopId = undefined;
  armedDelete.cancel();
});

// A failed file read must not look like a quiet cancel: surface it so the navigator knows the import
// did not happen, not just that nothing changed.
let importError = $state<string | undefined>();

async function importGpx(): Promise<void> {
  const picked = await pickTextFile('.gpx,application/gpx+xml');
  if (!picked.ok) {
    importError = readErrorMessage(picked);
    return;
  }
  importError = undefined;
  onImportGpx(parseGpxRoutesDetailed(picked.text));
}

// Saving a route names it inline through NameEntry rather than a native prompt. The form closes
// only once the write is accepted: closing it on submit would discard the name the navigator typed
// at the moment a save failed, which is exactly when it is worth keeping.
let naming = $state(false);
let savingName = $state(false);
// The card whose inline rename form is open, and its own busy flag: renaming a saved route is a
// separate write from saving the working route, so they never share a form or a spinner.
let renamingId = $state<string | undefined>();
// The saved card whose read-only passage plan is open. Reviewing a plan used to require entering
// chart edit mode, which needs write access, blocks Measure, and risks moving the geometry.
let planId = $state<string | undefined>();
let savingRename = $state(false);

// A background refresh can remove the card holding a rename, menu, or plan. Retire its
// state so refresh stays available and a later route with the same id starts closed.
$effect(() => {
  if (renamingId && !routes.some((route) => route.id === renamingId)) renamingId = undefined;
  if (actionMenuId && !routes.some((route) => route.id === actionMenuId)) actionMenuId = undefined;
  if (planId && !routes.some((route) => route.id === planId)) planId = undefined;
});

async function confirmRename(id: string, value: string): Promise<boolean> {
  if (savingRename || !onRename) return false;
  savingRename = true;
  try {
    const ok = await onRename(id, resolveSaveName(value, 'Route'));
    if (ok) renamingId = undefined;
    return ok;
  } finally {
    savingRename = false;
  }
}
async function confirmName(value: string): Promise<boolean> {
  if (savingName) return false;
  savingName = true;
  // The working route's id survives the save, and the save clears the editing block, so capture it
  // first: "draw then go" is the common intent, and hunting the new card in a server-ordered list
  // is the friction that offer removes.
  const savedId = working?.id;
  try {
    const ok = await onSave(resolveSaveName(value, 'Route'));
    if (ok) {
      naming = false;
      // Saving changes to the active passage already refreshes its course on the server.
      if (
        savedId &&
        savedId !== activeId &&
        !working &&
        !writesDisabled &&
        routes.some((route) => route.id === savedId)
      )
        requestActivation(savedId);
    }
    return ok;
  } finally {
    savingName = false;
  }
}

type ExitIntent = 'cancel' | 'close' | 'back';
let exitIntent = $state<ExitIntent | undefined>();
let exitTrigger: HTMLElement | undefined;

function cancelExit(): void {
  exitIntent = undefined;
  const trigger = exitTrigger;
  exitTrigger = undefined;
  void restoreFocusAfterCancel(() => trigger);
}

function finishExit(intent: ExitIntent): void {
  exitIntent = undefined;
  exitTrigger = undefined;
  onCancelEdit();
  if (intent === 'close') onClose();
  else if (intent === 'back') onBack?.();
}

function requestExit(intent: ExitIntent): void {
  if (working && working.waypoints.length > 0) {
    exitTrigger =
      intent === 'cancel'
        ? cancelEditTrigger
        : (editingGroup
            ?.closest('.slide-over')
            ?.querySelector<HTMLButtonElement>(
              intent === 'close'
                ? 'button[aria-label="Close routes panel"]'
                : 'button[aria-label="Back to menu"]',
            ) ?? undefined);
    minimize.expand();
    exitIntent = intent;
    return;
  }
  finishExit(intent);
}

$effect(() => {
  if (!working) {
    exitIntent = undefined;
    naming = false;
  }
});

// Precompute each route's formatted distance once per change rather than re-walking every route's
// waypoints on every panel render inside the each-block.
const savedCards = $derived(
  routes.map((route) => ({ route, distanceNm: formatNm(routeDistanceMeters(route.waypoints)) })),
);

// Minimize collapses the panel to its header on a phone, so the chart is usable while waypoints are
// tapped in. On a phone-width layout an edit BEGINNING collapses the sheet, because point placement
// needs the chart and the persistent route-edit strip carries the mode, count, and exit actions; on
// a wider layout it expands so the full editor is in view. The transition check keeps a manual
// choice during editing from springing back on the next waypoint.
const minimize = createPanelMinimize();
// Matches the shell's narrow breakpoint: under it the panel behaves as a phone sheet over the
// chart, so point placement needs the sheet out of the way.
const phoneLayout = createMediaQuery(NARROW_QUERY);
// A non-reactive edge sentinel, tracked by hand so the effect fires only on the false to true edit
// transition; deliberately not $state, so writing it does not re-trigger the effect.
let wasEditing = false;
$effect(() => {
  const editing = working !== undefined;
  if (editing && !wasEditing) {
    if (phoneLayout.matches) minimize.collapse();
    else minimize.expand();
  }
  wasEditing = editing;
});

// Why the saved list is empty, most specific cause first: a load in flight is not an empty boat, and
// a server without route storage is a different problem from a failed read. Ordered guards rather
// than a nested ternary, so a new state cannot land on the wrong branch.
function emptyReason(): SavedListEmpty {
  if (loadState === 'loading' || refreshing) return { kind: 'loading', message: 'Loading routes…' };
  if (storageMissing)
    return {
      kind: 'unavailable',
      message: 'Saved routes are unavailable until this server has route storage.',
    };
  if (loadState === 'error') return { kind: 'unavailable', message: 'Routes are unavailable.' };
  return {
    kind: 'empty',
    title: 'No saved routes',
    message: 'Tap New route, then tap the chart to drop points along your path.',
  };
}
const emptyMessage = $derived(emptyReason());
</script>

<SlideOver
  title="Routes"
  bodyFlex
  closeLabel="Close routes panel"
  {minimize}
  onClose={() => requestExit('close')}
  onBack={onBack ? () => requestExit('back') : undefined}
>
  {#if error}
    <p class="alert-note action-note" role="alert">
      <span>{error}</span>
      {#if editorLoadFailed}
        <button type="button" class="btn btn-ghost" onclick={onRetryEditor}>Retry</button>
      {/if}
    </p>
  {/if}
  {#if auth.writeBlocked}
    <WriteAccessNote
      message="This display has read-only access, so routes cannot be saved, activated, or deleted. Request read and write access; the boat's Signal K admin approves it."
      requesting={auth.upgrading}
      onRequest={() => void auth.requestWriteAccess()}
      outcome={auth.upgradeOutcome}
    />
  {/if}

  <p class="muted-note">
    Plan a path by dropping points on the chart. Save it to navigate, reverse it for the trip home,
    or share it with another chartplotter.
  </p>
  <div class="panel-controls">
    <button
      type="button"
      class="btn btn-primary"
      onclick={() => onNew()}
      disabled={working !== undefined || writesDisabled}
    >
      <Plus size={16} aria-hidden="true" />
      New route
    </button>
    <button
      type="button"
      class="btn"
      title="Import routes from a GPX file (the standard route-exchange format) made by another chartplotter"
      onclick={importGpx}
      disabled={writesDisabled}
    >
      <Upload size={16} aria-hidden="true" />
      Import
    </button>
  </div>

  {#if importError}
    <p class="alert-note" role="alert">{importError}</p>
  {/if}

  {#if working}
    <div
      class="editing card-frame card-stack"
      role="group"
      aria-label="Route under edit"
      bind:this={editingGroup}
    >
      {#if naming}
        <NameEntry
          label="Save route as"
          value={working.name.trim() || defaultSaveName('Route')}
          onConfirm={confirmName}
          busy={savingName}
          onCancel={() => {
            naming = false;
            void restoreFocusAfterCancel(() => saveTrigger);
          }}
        />
      {:else}
        <div class="panel-controls">
          <button
            type="button"
            class="btn btn-primary"
            bind:this={saveTrigger}
            disabled={working.waypoints.length < 2 || writesDisabled}
            onclick={() => (naming = true)}
          >
            <Save size={16} aria-hidden="true" />
            Save
          </button>
          <button
            type="button"
            class="btn"
            bind:this={cancelEditTrigger}
            onclick={() => requestExit('cancel')}
            disabled={busy}
          >
            <X size={16} aria-hidden="true" />
            Cancel
          </button>
        </div>
      {/if}
      {#if exitIntent}
        <InlineConfirm
          question="Discard unsaved route changes?"
          confirmLabel="Discard"
          onConfirm={() => finishExit(exitIntent ?? 'cancel')}
          onCancel={cancelExit}
        />
      {/if}
      {#if working.waypoints.length < 2}
        <p class="muted-note">Add at least two points to save this route.</p>
      {/if}
      <RouteEditPlan
        {working}
        {highlight}
        {onHighlightLeg}
        {planningSpeed}
        {weatherGrid}
        {weatherStatus}
        {weatherNowMs}
        {onOpenForecast}
        {units}
      />
      {#if onSetWaypoints}
        {#key working.id}
          <RoutePointEditor
            {working}
            {onSetWaypoints}
            {getChartCenter}
            disabled={writesDisabled || savingName}
          />
        {/key}
      {/if}
      <p class="muted-note">
        Tap the chart to add waypoints. Drag a point to move it, tap a midpoint to insert one.
      </p>
    </div>
  {/if}

  {#if storageMissing}
    <!-- A stock server ships the Resources Provider disabled, so the first open fails for a
         reason no connection copy could name. The probe distinguishes the two. -->
    <LoadNote
      state="error"
      message={resourcesProviderNote(
        'This Signal K server has no route storage, so routes cannot be saved to it.',
        'enable routes under Resources',
      )}
      {onRetry}
      retryKind="probe"
    />
  {:else if loadState === 'error'}
    <LoadNote
      state="error"
      message={routes.length > 0
        ? 'Could not refresh routes. Showing the last loaded routes.'
        : 'Could not load routes. Check the connection, then retry.'}
      {onRetry}
      retryName="routes"
    />
  {:else if loadState === 'loading' && routes.length > 0}
    <LoadNote state="refreshing" message="Refreshing routes…" />
  {/if}

  <SavedList
    heading="Saved routes"
    onRefresh={!storageMissing && (loadState === 'ready' || loadState === 'loading')
      ? onRetry
      : undefined}
    refreshDisabled={busy ||
      loadState === 'loading' ||
      refreshing ||
      working !== undefined ||
      renamingId !== undefined}
    items={savedCards}
    empty={emptyMessage}
    key={({ route }) => route.id}
    isActive={({ route }) => route.id === activeId}
  >
    {#snippet card({ route, distanceNm })}
      <div class="card-head">
        <button
          type="button"
          class="name"
          id={`${panelId}-name-${encodeURIComponent(route.id)}`}
          title="Show the entire route on the chart"
          onclick={() => {
            onLocate(route.id);
            minimize.collapse();
          }}
        >
          {route.name}
        </button>
        {#if route.id === activeId}
          <span class="badge badge--accent badge--caps">Active</span>
        {/if}
      </div>
      <dl class="card-stats">
        <div>
          <dt class="caps-label">Distance</dt>
          <dd><span class="num">{distanceNm}</span> <span class="unit">nm</span></dd>
        </div>
        <div>
          <dt class="caps-label">Waypoints</dt>
          <dd><span class="num">{route.waypoints.length}</span></dd>
        </div>
      </dl>
      {#if renamingId === route.id}
        <NameEntry
          label="Rename route"
          value={route.name}
          onConfirm={(value) => confirmRename(route.id, value)}
          busy={savingRename}
          onCancel={() => {
            renamingId = undefined;
            restoreSavedAction(route.id, 'overflow');
          }}
        />
      {:else if confirmingActivateId === route.id}
        <InlineConfirm
          question={`Start navigation on ${route.name}? Check the route before relying on it.`}
          confirmLabel="Start navigation"
          onConfirm={confirmActivation}
          onCancel={() => {
            confirmingActivateId = undefined;
            restoreSavedAction(route.id, 'start');
          }}
        />
      {:else if confirmingStopId === route.id}
        <InlineConfirm
          question={`Stop navigating ${route.name}?`}
          confirmLabel="Stop navigation"
          onConfirm={confirmStop}
          onCancel={() => {
            confirmingStopId = undefined;
            restoreSavedAction(route.id, 'stop');
          }}
        />
      {:else if armedDelete.isArmed(route.id)}
        <InlineConfirm
          question={route.id === activeId
            ? 'Delete this route and stop navigating?'
            : 'Delete this route?'}
          onConfirm={() => armedDelete.confirm(route.id)}
          onCancel={() => {
            armedDelete.cancel();
            restoreSavedAction(route.id, 'overflow');
          }}
        />
      {:else}
        <div class="actions" id={`${panelId}-actions-${encodeURIComponent(route.id)}`}>
          <VisibilityToggle
            itemName={route.name}
            visible={shownIds.has(route.id)}
            onToggle={(v) => onToggleShown(route.id, v)}
          />
          {#if route.id === activeId}
            <button
              type="button"
              class="icon-btn icon-btn--accent"
              aria-label={`Stop navigation on route ${route.name}`}
              data-route-action="stop"
              title="Stop navigation"
              disabled={writesDisabled}
              onclick={() => requestStop(route.id)}
            >
              <Square size={18} aria-hidden="true" />
            </button>
          {:else}
            <button
              type="button"
              class="icon-btn"
              aria-label={`Start navigation on route ${route.name}`}
              data-route-action="start"
              title="Start navigation on route"
              disabled={working !== undefined || writesDisabled}
              onclick={() => requestActivation(route.id)}
            >
              <Navigation size={18} aria-hidden="true" />
            </button>
          {/if}
          <OverflowActions
            open={actionMenuId === route.id}
            label={`More actions for ${route.name}`}
            onToggle={() => (actionMenuId = actionMenuId === route.id ? undefined : route.id)}
            onClose={() => (actionMenuId = undefined)}
          >
            <button
              type="button"
              role="menuitem"
              class="menu-item"
              disabled={working !== undefined || writesDisabled}
              onclick={() => {
                actionMenuId = undefined;
                onEditRoute(route.id);
              }}
            >
              <SquarePen size={18} aria-hidden="true" />
              Edit route
            </button>
            {#if onRename}
              <button
                type="button"
                role="menuitem"
                class="menu-item"
                disabled={writesDisabled}
                onclick={() => {
                  actionMenuId = undefined;
                  confirmingActivateId = undefined;
                  confirmingStopId = undefined;
                  armedDelete.cancel();
                  renamingId = route.id;
                }}
              >
                <SquarePen size={18} aria-hidden="true" />
                Rename route
              </button>
            {/if}
            <button
              type="button"
              role="menuitem"
              class="menu-item"
              disabled={writesDisabled}
              onclick={() => {
                actionMenuId = undefined;
                onReverse(route.id);
              }}
            >
              <ArrowLeftRight size={18} aria-hidden="true" />
              Save reversed copy
            </button>
            <button
              type="button"
              role="menuitem"
              class="menu-item"
              onclick={() => {
                actionMenuId = undefined;
                planId = planId === route.id ? undefined : route.id;
              }}
            >
              <ListOrdered size={18} aria-hidden="true" />
              {planId === route.id ? 'Hide passage plan' : 'View passage plan'}
            </button>
            <button
              type="button"
              role="menuitem"
              class="menu-item"
              onclick={() => {
                actionMenuId = undefined;
                downloadRouteGpx(route);
              }}
            >
              <Download size={18} aria-hidden="true" />
              Download GPX
            </button>
            <button
              type="button"
              role="menuitem"
              class="menu-item sev-danger"
              disabled={writesDisabled}
              onclick={() => {
                actionMenuId = undefined;
                requestDelete(route.id);
              }}
            >
              <Trash2 size={18} aria-hidden="true" />
              Delete route
            </button>
          </OverflowActions>
        </div>
      {/if}
      {#if planId === route.id}
        <!-- The same plan the edit session shows, read-only: the leg table, planned arrivals, and
             the live speed and departure fields, with no way to move a point. -->
        <div class="saved-plan" role="group" aria-label={`Passage plan for ${route.name}`}>
          <RouteEditPlan
            working={route}
            highlight={undefined}
            {planningSpeed}
            {weatherGrid}
            {weatherStatus}
            {weatherNowMs}
            {onOpenForecast}
            {units}
          />
          {#if onOpenOfflineCharts}
            <button
              type="button"
              class="btn btn-ghost"
              onclick={() => onOpenOfflineCharts?.(route.id)}
            >
              Check offline chart coverage
            </button>
          {/if}
        </div>
      {/if}
    {/snippet}
  </SavedList>
</SlideOver>

<style>
/* The read-only plan sits inside its own card, indented from the card actions so the leg table
   reads as detail about that route rather than another card. */
.saved-plan {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin-block-start: var(--space-2);
  padding-block-start: var(--space-2);
  border-block-start: 1px solid var(--border);
}
/* The route under edit is a saved card in its active treatment: the shared frame and body, lit with
   the accent border, the leading active bar, and the accent tint. */
.editing {
  border-color: var(--accent);
  border-inline-start-width: var(--active-bar-width);
  background: var(--accent-tint);
  box-shadow: var(--shadow-overlay);
}
</style>
