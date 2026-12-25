<script lang="ts">
import ChevronRight from '@lucide/svelte/icons/chevron-right';
import Download from '@lucide/svelte/icons/download';
import DownloadCloud from '@lucide/svelte/icons/download-cloud';
import Files from '@lucide/svelte/icons/files';
import HardDrive from '@lucide/svelte/icons/hard-drive';
import RefreshCw from '@lucide/svelte/icons/refresh-cw';
import SquareDashed from '@lucide/svelte/icons/square-dashed';
import Trash2 from '@lucide/svelte/icons/trash-2';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { chartSourceById } from 'signalk-chart-sources';
import { onDestroy } from 'svelte';
import type { UnitsStore } from '$entities/units';
import { BASEMAP_SOURCE_ID } from '$shared/map';
import type { PwaStatus } from '$shared/pwa';
import { isInsecureTransportOrigin, serverOrigin } from '$shared/signalk';
import {
  AccessRecoveryNote,
  type AccessRecoveryState,
  Disclosure,
  LayerToggle,
  registerDismiss,
  restoreFocusAfterCancel,
  SlideOver,
  TextField,
  UnitField,
} from '$shared/ui';
import AutoCacheView from './AutoCacheView.svelte';
import { CHART_LOCKER_MAX_REGION_NAME_LENGTH, CHART_LOCKER_MAX_WARM_ZOOM } from './contract.js';
import type { CoverageRoute, RouteCoverageAssessment } from './coverage-context';
import { DETAIL_PRESETS } from './detail-level.js';
import type { SavedRegionDto } from './regions-client.js';
import { createRegionsClient } from './regions-client.js';
import { createRegionsController } from './regions-controller.svelte.js';
import { COVERAGE_CORRIDOR_CHOICES_NM } from './route-coverage.js';
import SavedRegionsView from './SavedRegionsView.svelte';
import StorageView from './StorageView.svelte';
import { sourceDescription } from './source-summary.js';

interface Props {
  adminAccess: boolean;
  accessUrl: string;
  accessState: AccessRecoveryState;
  companionBase: string;
  map: MapLibreMap;
  units: UnitsStore;
  // Whether the page reached Signal K over plain HTTP, where the browser withholds the service
  // worker and its byte-asset cache. Defaulted here, and guarded so a server-rendered test never
  // touches location.
  insecureTransport?: boolean;
  // The service worker registration outcome from registerPwa, threaded from the composition root.
  // 'untrusted-certificate' gets its own notice: over HTTPS with a certificate the browser does
  // not trust, insecureTransport is false and the cache silently stays off without it.
  pwaStatus?: PwaStatus;
  // The passage selected for a read-only check, independent of active navigation.
  coverageRoute?: () => CoverageRoute | undefined;
  // Carries the checked identities and time upward for revalidation outside this panel.
  onCoverageAssessment?: (assessment: RouteCoverageAssessment | null) => void;
  onClose: () => void;
  onBack?: () => void;
  onOpenCharts: () => void;
  onRetryAccess: () => void;
}

const {
  adminAccess,
  accessUrl,
  accessState,
  companionBase,
  map,
  units,
  // Deliberately the PAGE origin, not the Signal K API origin the app threads through as `origin`:
  // a service worker is claimed by the origin that served the page, so do not unify these two.
  insecureTransport = typeof location !== 'undefined' && isInsecureTransportOrigin(serverOrigin()),
  pwaStatus = 'pending',
  coverageRoute,
  onCoverageAssessment,
  onClose,
  onBack,
  onOpenCharts,
  onRetryAccess,
}: Props = $props();

// Chart Locker management uses the browser's Signal K administrator session, not Binnacle's device
// token. The browser supplies the current Signal K cookie whenever the companion base changes.
const client = $derived(createRegionsClient(companionBase));
const controller = createRegionsController({
  getAdminAccess: () => adminAccess,
  getClient: () => client,
  getMap: () => map,
  getUnitsMode: () => units.mode,
  getCoverageRoute: () => coverageRoute?.(),
});
controller.start();
$effect(() => controller.syncClient());
$effect(() => controller.syncRectangle());
$effect(() => {
  if (!controller.drawing) return;
  return registerDismiss(() => controller.cancelDrawing());
});
// Retire both the report and its highlight when any checked input changes.
$effect(() => controller.syncCoverageContext());
$effect(() => {
  onCoverageAssessment?.(controller.coverageAssessment);
});
onDestroy(() => controller.destroy());

const stats = $derived(controller.stats);
const statsError = $derived(controller.statsError);
const regions = $derived(controller.regions);
const loadError = $derived(controller.loadError);
const bbox = $derived(controller.bbox);
const minzoom = $derived(controller.minzoom);
const maxzoom = $derived(controller.maxzoom);
const subView = $derived(controller.subView);
const subViewTitle = $derived(controller.subViewTitle);
const panelCollapsed = $derived(controller.panelCollapsed);
const drawing = $derived(controller.drawing);
// Draw mode announces itself only through the header subtitle, which is not a live region, so this
// carries the same instruction to a screen reader when the chart starts waiting for a drag.
// Why the browser cache is off for this visit and what fixes it. The reassurance between them is
// identical for every cause, so it renders once from one constant instead of drifting across
// three copied branches.
const CACHE_OFF_REASSURANCE =
  "Charts you have already viewed still reopen offline from the browser's own store, and Chart " +
  "Locker's saved areas and automatic caching keep working over the boat network.";
const cacheOffNote = $derived.by(() => {
  if (insecureTransport) {
    return {
      why:
        "This server uses plain HTTP, so the browser's offline cache for the base map and " +
        'streamed chart tiles stays off.',
      fix: 'To cache everything, enable SSL on the Signal K server and trust its certificate.',
    };
  }
  if (pwaStatus === 'untrusted-certificate') {
    return {
      why:
        "This browser does not trust the Signal K server's certificate, so the browser's " +
        'offline cache for the base map and streamed chart tiles stays off.',
      fix:
        'To cache everything, install the server certificate, or its certificate authority, in ' +
        "this device's trust store, mark it trusted, and reload.",
    };
  }
  if (pwaStatus === 'failed') {
    return {
      why:
        "The browser's offline cache for the base map and streamed chart tiles could not " +
        'start, so it may stay off for this visit.',
      fix: 'Reloading usually recovers it; the browser console has the details.',
    };
  }
  return undefined;
});

const drawAnnouncement = $derived(
  drawing ? 'Draw mode on. Drag over the chart to select the area.' : '',
);
const namePrep = $derived(controller.namePrep);
const regionName = $derived(controller.regionName);
const submitting = $derived(controller.submitting);
const error = $derived(controller.error);
const regionStatus = $derived(controller.regionStatus);
const regionPollError = $derived(controller.regionPollError);
const armedDelete = controller.armedDelete;
const pendingRegion = $derived(controller.pendingRegion);
const ttlDays = $derived(controller.ttlDays);
const confirmingClear = $derived(controller.confirmingClear);
const clearNote = $derived(controller.clearNote);
const positionEnabled = $derived(controller.positionEnabled);
const positionLoadError = $derived(controller.positionLoadError);
const positionIntervalSecs = $derived(controller.positionIntervalSecs);
const positionBaseZoom = $derived(controller.positionBaseZoom);
const positionWarmSourceList = controller.positionWarmSourceList;
const providerError = $derived(controller.providerError);

const routeForCheck = $derived(controller.coverageRoute);
const coverageReport = $derived(controller.coverageReport);
const coverageCorridorNm = $derived(controller.coverageCorridorNm);
const coverageDetailKey = $derived(controller.coverageDetail);
const coverageSummary = $derived.by(() => {
  const report = coverageReport;
  if (report === null) return undefined;
  if (report.verdict === 'unknown') {
    return { label: 'Unknown', severity: 'sev-warning', note: report.unknownReason ?? '' };
  }
  if (report.verdict === 'complete') {
    return {
      label: 'Complete',
      severity: '',
      note: 'Every checked corridor sample sits inside a ready saved area at the requested detail.',
    };
  }
  const parts: string[] = [];
  if (report.uncoveredCount > 0) {
    parts.push(`${report.uncoveredCount} of ${report.sampleCount} samples outside any ready area`);
  }
  if (report.detailShortCount > 0) {
    parts.push(`${report.detailShortCount} of ${report.sampleCount} below the requested detail`);
  }
  return {
    label: 'Partial',
    severity: 'sev-warning',
    note: `${parts.join(', ')}. Gaps are highlighted on the chart.`,
  };
});

const unit = $derived(controller.unit);
const positionRadiusDisplay = $derived(controller.positionRadiusDisplay);
const positionMoveDisplay = $derived(controller.positionMoveDisplay);
const selectedSet = $derived(controller.selectedSet);
const positionSet = $derived(controller.positionSet);
const includedText = $derived(controller.includedText);
const sourceGroups = $derived(controller.sourceGroups);
const detailPreset = $derived(controller.detailPreset);
const selectedDetail = $derived(controller.selectedDetail);
const estimateError = $derived(controller.estimateError);
const estimateFmt = $derived(controller.estimateFmt);
const gate = $derived(controller.gate);
const gateReason = $derived(controller.gateReason);
const regionsFreeFmt = $derived(controller.regionsFreeFmt);
const pinnedFmt = $derived(controller.pinnedFmt);
const scrollFmt = $derived(controller.scrollFmt);
const usedFmt = $derived(controller.usedFmt);
const capFmt = $derived(controller.capFmt);
const usedPercent = $derived(controller.usedPercent);
const autoCacheFmt = $derived(controller.autoCacheFmt);

const loadPositionWarm = () => controller.loadPositionWarm();
const commitPositionRadius = (value: number) => controller.commitPositionRadius(value);
const commitMoveThreshold = (value: number) => controller.commitMoveThreshold(value);
const commitTtlDays = (value: number) => controller.commitTtlDays(value);
const clearScrollCache = () => controller.clearScrollCache();
const loadStats = () => controller.loadStats();
const prepareDownload = () => controller.prepareDownload();
const saveRegion = () => controller.saveRegion();
let reviewTrigger = $state<HTMLButtonElement>();
function cancelNamePrep(): void {
  controller.cancelNamePrep();
  void restoreFocusAfterCancel(() => reviewTrigger);
}
const redownloadRegion = (id: string) => controller.redownloadRegion(id);
const toggleSource = (id: string, enabled: boolean) => controller.toggleSource(id, enabled);
const startDrawing = () => controller.startDrawing();
const startNewRegion = () => controller.startNewRegion();
const backToOfflineHome = () => controller.backToOfflineHome();
const showRegion = (region: SavedRegionDto) => controller.showRegion(region);
const useRegionAsTemplate = (region: SavedRegionDto) => controller.useRegionAsTemplate(region);
const applyDetailPreset = (key: 'overview' | 'coastal' | 'harbor') =>
  controller.applyDetailPreset(key);

// The per-chart storage breakdown is keyed by source id. Resolve it to the plain registry title
// through the shared catalog lookup, collapse the synthetic base-map sub-source keys, and fall back
// to the id so an unknown key never shows blank.
function chartLabel(id: string): string {
  if (id.startsWith('style:') || id === '__basemap_assets__') return 'Base map';
  return chartSourceById(id)?.title ?? id;
}
</script>

{#snippet drawingFooter()}
  <div class="panel-controls">
    <button type="button" class="btn" onclick={() => controller.cancelDrawing()}>
      Cancel selection
    </button>
  </div>
{/snippet}

{#snippet detailPicker(
  groupLabel: string,
  selectedKey: string,
  choose: (key: string) => void,
  announceRecommended: boolean,
)}
  <div class="segmented" role="group" aria-label={groupLabel}>
    {#each DETAIL_PRESETS as preset (preset.key)}
      <button
        type="button"
        class="btn"
        class:is-on={selectedKey === preset.key}
        aria-pressed={selectedKey === preset.key}
        aria-label={announceRecommended && preset.recommended
          ? `${preset.label}, recommended`
          : preset.label}
        onclick={() => choose(preset.key)}
      >
        {preset.label}
      </button>
    {/each}
  </div>
{/snippet}

<SlideOver
  title={subViewTitle}
  subtitle={drawing ? 'Drag over the chart to select the area' : undefined}
  closeLabel="Close offline charts"
  {onClose}
  onBack={subView === 'home' ? onBack : backToOfflineHome}
  backLabel={subView === 'home' ? 'Back to menu' : 'Back to offline charts'}
  minimize={subView === 'build'
    ? { collapsed: panelCollapsed, onToggle: () => controller.toggleCollapsed() }
    : undefined}
  bodyFlex
  footer={drawing ? drawingFooter : undefined}
>
  <p class="visually-hidden" aria-live="polite">{drawAnnouncement}</p>
  {#if error !== null}
    <p class="alert-note" role="alert">{error}</p>
  {/if}
  {#if !adminAccess}
    <AccessRecoveryNote
      state={accessState}
      capability="manage offline charts"
      {accessUrl}
      onRetry={onRetryAccess}
    />
  {/if}

  {#if subView === 'home'}
    <p class="muted-note">
      Save the charts needed for a passage, verify their status, and manage offline storage.
    </p>
    {#if cacheOffNote}
      <p class="muted-note">{cacheOffNote.why} {CACHE_OFF_REASSURANCE} {cacheOffNote.fix}</p>
    {/if}
    <div class="panel-controls">
      <button
        type="button"
        class="btn btn-primary"
        disabled={!adminAccess}
        onclick={startNewRegion}
      >
        <DownloadCloud size={16} aria-hidden="true" />
        Save a chart area
      </button>
    </div>

    <SavedRegionsView
      {regions}
      loadError={adminAccess ? loadError : null}
      loading={controller.regionsLoading}
      onRetryLoad={() => void controller.loadRegions()}
      {regionStatus}
      {regionPollError}
      {pendingRegion}
      {submitting}
      {adminAccess}
      {armedDelete}
      {chartLabel}
      onShow={showRegion}
      onUseTemplate={useRegionAsTemplate}
      onRedownload={(id) => void redownloadRegion(id)}
      onRetryStatus={(id) => controller.retryRegionPoll(id)}
    />

    <section class="panel-section" aria-label="Route coverage">
      <h3 class="caps-label">Route coverage</h3>
      {#if routeForCheck !== undefined}
        <p class="muted-note">
          Checks a corridor around {routeForCheck.name} against your ready saved areas and the
          charts they include. Advisory only: it does not certify navigation or passage safety, and
          it is separate from Chart Locker's own health. This check does not start navigation or
          change the active course.
        </p>
        <div class="segmented" role="group" aria-label="Corridor width">
          {#each COVERAGE_CORRIDOR_CHOICES_NM as nm (nm)}
            <button
              type="button"
              class="btn"
              class:is-on={coverageCorridorNm === nm}
              aria-pressed={coverageCorridorNm === nm}
              onclick={() => controller.setCoverageCorridor(nm)}
            >
              {nm}
              nm
            </button>
          {/each}
        </div>
        {@render detailPicker(
          'Required detail',
          coverageDetailKey,
          (key) => controller.setCoverageDetail(key as (typeof DETAIL_PRESETS)[number]['key']),
          false,
        )}
        <div class="panel-controls">
          <button type="button" class="btn" onclick={() => controller.runCoverageCheck()}>
            Check route coverage
          </button>
          {#if coverageReport !== null}
            <button
              type="button"
              class="btn btn-ghost"
              onclick={() => controller.clearCoverageCheck()}
            >
              Clear
            </button>
          {/if}
        </div>
        {#if coverageSummary}
          <p class="muted-note" role="status">
            <strong class={coverageSummary.severity}>{coverageSummary.label}.</strong>
            {coverageSummary.note}
          </p>
        {/if}
      {:else}
        <p class="muted-note">
          Open a saved route's passage plan and choose Offline charts to check its corridor without
          starting navigation.
        </p>
      {/if}
    </section>

    <button
      type="button"
      class="subview-link row-interactive"
      onclick={() => controller.showSubView('auto')}
    >
      <DownloadCloud size={18} aria-hidden="true" />
      <span class="subview-link-label">Automatic caching</span>
      <span class="subview-link-value"
        >{controller.positionLoading
          ? 'Checking…'
          : !controller.positionSettingsReady
            ? 'Unavailable'
            : positionEnabled
              ? 'On'
              : 'Off'}</span
      >
      <ChevronRight class="subview-link-chevron" size={18} aria-hidden="true" />
    </button>
    <button type="button" class="subview-link row-interactive" onclick={onOpenCharts}>
      <Files size={18} aria-hidden="true" />
      <span class="subview-link-label">Installed charts</span>
      <span class="subview-link-value">Names and file health</span>
      <ChevronRight class="subview-link-chevron" size={18} aria-hidden="true" />
    </button>
    <button
      type="button"
      class="subview-link row-interactive"
      onclick={() => controller.showSubView('storage')}
    >
      <HardDrive size={18} aria-hidden="true" />
      <span class="subview-link-label">Storage</span>
      <span class="subview-link-value"
        ><span class="num">{usedFmt?.value ?? '--'}</span> {usedFmt?.unit ?? ''} of
        <span class="num">{capFmt?.value ?? '--'}</span> {capFmt?.unit ?? ''}</span
      >
      <ChevronRight class="subview-link-chevron" size={18} aria-hidden="true" />
    </button>
  {:else if subView === 'build'}
    <section class="panel-section" aria-label="Save a chart area">
      <h3 class="caps-label">1. Select the area</h3>
      <div class="panel-controls">
        <button
          type="button"
          class="btn"
          disabled={!adminAccess}
          onclick={() => controller.useCurrentView()}
        >
          Use current chart view
        </button>
        <button
          type="button"
          class="btn"
          disabled={!adminAccess}
          class:is-on={drawing}
          aria-pressed={drawing}
          onclick={startDrawing}
        >
          <SquareDashed size={16} aria-hidden="true" />
          Draw on the chart
        </button>
        <button
          type="button"
          class="btn btn-ghost"
          disabled={bbox === null || !adminAccess}
          onclick={() => controller.clearRectangle()}
        >
          <Trash2 size={16} aria-hidden="true" />
          Clear
        </button>
      </div>
      {#if bbox !== null}
        <p class="muted-note">
          Area set. Adjust the bounds, use the current view, or draw again to change it.
        </p>
        <Disclosure label="Adjust area coordinates">
          {#each [
            { label: 'West longitude', index: 0, limit: 180 },
            { label: 'South latitude', index: 1, limit: 85 },
            { label: 'East longitude', index: 2, limit: 180 },
            { label: 'North latitude', index: 3, limit: 85 },
          ] as coordinate (coordinate.index)}
            <UnitField
              label={coordinate.label}
              unit="°"
              value={bbox[coordinate.index]}
              min={-coordinate.limit}
              max={coordinate.limit}
              step={0.001}
              disabled={!adminAccess}
              onCommit={(value) =>
                controller.commitAreaBound(coordinate.index as 0 | 1 | 2 | 3, value)}
            />
          {/each}
          <p class="muted-note">
            Use decimal degrees. West greater than east selects an area across the antimeridian.
          </p>
        </Disclosure>
      {:else}
        <p class="muted-note">
          Use the current chart view, or choose Draw on the chart and drag a box over where you are
          going.
        </p>
      {/if}
      {#if providerError !== null}
        <p class="alert-note" role="alert">{providerError}</p>
      {/if}

      {#if bbox !== null}
        <h3 class="caps-label">2. Choose charts and detail</h3>
        <p class="muted-note"><strong>Included:</strong> {includedText}</p>
        <Disclosure label="Customize included charts">
          <p class="muted-note">
            Binnacle initially includes the primary chart covering this area, navigation marks, and
            the base map. Specialist overlays stay off unless you choose them.
          </p>
          <p class="muted-note">
            A chart left unchecked will not be available offline in this saved area.
          </p>
          {#each sourceGroups as group (group.category)}
            <h4 class="caps-label">{group.title}</h4>
            {#each group.sources as source (source.id)}
              <div class="list-row">
                <LayerToggle
                  kind="checkbox"
                  label={source.id === BASEMAP_SOURCE_ID
                    ? 'Base map: land, roads, and place names'
                    : source.title}
                  description={sourceDescription(source.id)}
                  visible={selectedSet.has(source.id)}
                  disabled={!adminAccess}
                  onToggle={(on) => toggleSource(source.id, on)}
                />
              </div>
            {/each}
          {/each}
        </Disclosure>

        {@render detailPicker(
          'Detail level',
          detailPreset,
          (key) => applyDetailPreset(key as (typeof DETAIL_PRESETS)[number]['key']),
          true,
        )}
        {#if selectedDetail}
          <p class="muted-note detail-explanation">{selectedDetail.description}</p>
        {:else}
          <p class="muted-note detail-explanation">Custom zoom detail.</p>
        {/if}
        <Disclosure label="Advanced zoom">
          <UnitField
            label="Minimum zoom"
            value={minzoom}
            min={0}
            max={maxzoom}
            step={1}
            onCommit={(value) => controller.commitMinZoom(value)}
          />
          <UnitField
            label="Maximum zoom"
            value={maxzoom}
            min={minzoom}
            max={CHART_LOCKER_MAX_WARM_ZOOM}
            step={1}
            onCommit={(value) => controller.commitMaxZoom(value)}
          />
        </Disclosure>

        <h3 class="caps-label">3. Review and download</h3>
        {#if statsError !== null}
          <p class="alert-note" role="alert">{statsError}</p>
          <button type="button" class="btn btn-ghost" onclick={() => void loadStats()}>
            <RefreshCw size={16} aria-hidden="true" />
            Check again
          </button>
        {:else if stats === null}
          <p class="muted-note" role="status">Checking storage…</p>
        {:else}
          <dl class="stat-grid">
            <dt>Estimated download</dt>
            <dd>
              {#if estimateError === null}
                <span class="num">{estimateFmt.value}</span>
                <span class="unit">{estimateFmt.unit}</span>
              {:else}
                <span class="num">--</span>
                <span class="unit"></span>
              {/if}
            </dd>
            <dt>Space available</dt>
            <dd>
              <span class="num">{regionsFreeFmt?.value ?? '--'}</span>
              <span class="unit">{regionsFreeFmt?.unit ?? ''}</span>
            </dd>
          </dl>
          <p class="muted-note">
            This planning estimate can vary with tile content. Empty water with no chart data is
            skipped, shared base-map labels are downloaded only once, and storage limits are
            enforced while saving.
          </p>
        {/if}

        {#if namePrep}
          <TextField
            label="Area name"
            value={regionName}
            maxLength={CHART_LOCKER_MAX_REGION_NAME_LENGTH}
            onCommit={(value) => controller.setRegionName(value)}
          />
          <div class="panel-controls">
            <button
              type="button"
              class="btn btn-primary"
              disabled={submitting || !gate}
              onclick={() => void saveRegion()}
            >
              <Download size={16} aria-hidden="true" />
              Start download
            </button>
            <button
              type="button"
              class="btn btn-ghost"
              disabled={submitting}
              onclick={cancelNamePrep}
            >
              Cancel
            </button>
          </div>
        {:else}
          <div class="panel-controls">
            <button
              type="button"
              class="btn btn-primary"
              disabled={!gate || submitting}
              bind:this={reviewTrigger}
              onclick={() => void prepareDownload()}
            >
              <Download size={16} aria-hidden="true" />
              Review download
            </button>
          </div>
        {/if}
        {#if gateReason === 'choose-charts'}
          <p class="muted-note sev-warning" role="status">
            Choose at least one chart for this area.
          </p>
        {:else if gateReason === 'insufficient-space'}
          <p class="alert-note" role="alert">
            This download is larger than the available saved-area storage. Choose less detail, draw
            a smaller area, or free storage.
          </p>
          <button
            type="button"
            class="btn btn-ghost"
            onclick={() => controller.showSubView('storage')}
          >
            Open storage
          </button>
        {:else if gateReason === 'storage-loading'}
          <p class="muted-note" role="status">Waiting for storage information.</p>
        {:else if gateReason === 'estimate-error'}
          <p class="alert-note" role="alert">{estimateError}</p>
          <button type="button" class="btn btn-ghost" onclick={() => void loadStats()}>
            <RefreshCw size={16} aria-hidden="true" />
            Check again
          </button>
        {:else if gateReason === 'administrator-access'}
          <p class="muted-note" role="status">
            Signal K administrator access is required to download.
          </p>
        {/if}
        <p class="muted-note">Once complete, this area remains available without internet.</p>
      {:else}
        <div class="pending-step" aria-disabled="true">
          <h3 class="caps-label">2. Choose charts and detail</h3>
          <p class="muted-note">Available after an area is selected.</p>
        </div>
        <div class="pending-step" aria-disabled="true">
          <h3 class="caps-label">3. Review and download</h3>
          <p class="muted-note">Available after an area is selected.</p>
        </div>
      {/if}
    </section>
  {:else if subView === 'storage'}
    <StorageView
      {stats}
      loadError={statsError}
      loading={controller.statsLoading}
      onRetryLoad={() => void loadStats()}
      {usedPercent}
      used={usedFmt}
      cap={capFmt}
      pinned={pinnedFmt}
      scroll={scrollFmt}
      automatic={autoCacheFmt}
      {ttlDays}
      writerState={controller.ttlWriterState}
      {adminAccess}
      {confirmingClear}
      clearing={controller.clearing}
      {clearNote}
      {chartLabel}
      onCommitTtl={commitTtlDays}
      onRetryTtl={() => controller.retryTtlWrite()}
      onRequestClear={() => controller.requestClear()}
      onConfirmClear={() => void clearScrollCache()}
      onCancelClear={() => controller.cancelClear()}
    />
  {:else if subView === 'auto'}
    <AutoCacheView
      enabled={positionEnabled}
      {adminAccess}
      loadError={positionLoadError}
      loading={controller.positionLoading}
      settingsReady={controller.positionSettingsReady}
      writerState={controller.positionWriterState}
      sources={positionWarmSourceList}
      selectedSources={positionSet}
      {unit}
      radius={positionRadiusDisplay}
      moveThreshold={positionMoveDisplay}
      intervalSeconds={positionIntervalSecs}
      baseZoom={positionBaseZoom}
      {sourceDescription}
      onRetryLoad={() => void loadPositionWarm()}
      onRetrySave={() => controller.retryPositionWrite()}
      onToggleEnabled={(enabled) => controller.setPositionEnabled(enabled)}
      onToggleSource={(id, enabled) => controller.togglePositionSource(id, enabled)}
      onCommitRadius={commitPositionRadius}
      onCommitMoveThreshold={commitMoveThreshold}
      onCommitInterval={(value) => controller.commitPositionInterval(value)}
      onCommitBaseZoom={(value) => controller.commitPositionBaseZoom(value)}
    />
  {/if}
</SlideOver>

<style>
/* The .panel-section wrapper used by the sections above is the shared class in panels.css. */

.detail-explanation {
  margin: 0;
}
.pending-step {
  opacity: var(--disabled-opacity);
}
.pending-step h3,
.pending-step p {
  margin: 0;
}
/* A landing row that opens a sub-view: a label, its current value, and a trailing chevron, on the
   shared row-interactive base so it reads like the Layers-panel category toggles. Named off the
   global .nav-row (which is an elevated card with a vertical name-over-metrics layout) so the two do
   not collide: a bare .nav-row here inherited the card's flex-direction column and stacked the row. */
.subview-link {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: var(--space-2);
  inline-size: 100%;
  min-block-size: var(--control-size);
  padding-inline: var(--space-1);
  border-radius: var(--radius-md);
}
.subview-link-label {
  flex: 1;
  text-align: start;
}
.subview-link-value {
  color: var(--text-muted);
  font-size: var(--text-sm);
}
.subview-link :global(.subview-link-chevron) {
  flex-shrink: 0;
  color: var(--text-muted);
}
</style>
