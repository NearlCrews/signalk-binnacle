import type { Map as MapLibreMap } from 'maplibre-gl';
import type { LngLatBbox } from 'signalk-chart-sources';
import { bboxCenter, normalizeBounds, wrapLongitude } from '$shared/geo';
import {
  clampInt,
  createLatestWriter,
  feetToMeters,
  formatBytes,
  hasControlCharacters,
  isFiniteNumber,
  lengthUnit,
  metersToFeet,
  nauticalMilesToMeters,
  type UnitsMode,
} from '$shared/lib';
import { ArmedRow } from '$shared/ui';
import { defaultSelection } from './area-defaults.js';
import {
  CHART_LOCKER_MAX_DISTANCE_METERS,
  CHART_LOCKER_MAX_INTERVAL_SECONDS,
  CHART_LOCKER_MAX_REGION_NAME_LENGTH,
  CHART_LOCKER_MAX_SOURCES,
  CHART_LOCKER_MAX_WARM_ZOOM,
  CHART_LOCKER_MIN_INTERVAL_SECONDS,
} from './contract.js';
import {
  type CoverageRoute,
  type RouteCoverageAssessment,
  routeCoverageAreasKey,
  routeCoverageCatalogKey,
  routeCoverageGeometryKey,
} from './coverage-context';
import { DETAIL_PRESETS, type DetailKey, presetForRange, rangeForPreset } from './detail-level.js';
import {
  canDownloadRegion,
  coveringSources,
  downloadGateReason,
  estimateRegionBytes,
  isTerminal,
  positionWarmSources,
  regionsFreeBytes,
} from './estimate.js';
import type { CacheStats, RegionsClient, SavedRegionDto, WarmStatus } from './regions-client.js';
import type { RegionRectangle } from './regions-draw.js';
import { createRegionRectangle } from './regions-draw.js';
import {
  checkRouteCoverage,
  DEFAULT_COVERAGE_CORRIDOR_NM,
  type RouteCoverageReport,
} from './route-coverage.js';
import { type CoverageHighlight, createCoverageHighlight } from './route-coverage-overlay.js';
import {
  buildConfigPayload,
  extractPositionWarm,
  type PositionWarmSettings,
} from './settings-payload.js';
import { coveringGroups, includedSummary } from './source-summary.js';

const WORLD_BBOX: LngLatBbox = [-180, -90, 180, 90];
const POLL_FAIL_CAP = 5;
const DEFAULT_POLL_MS = 2000;

function validRegionName(value: string): string | undefined {
  const name = value.trim();
  if (!name || name.length > CHART_LOCKER_MAX_REGION_NAME_LENGTH || hasControlCharacters(name)) {
    return undefined;
  }
  return name;
}

export type RegionsSubView = 'home' | 'build' | 'storage' | 'auto';

export interface RegionsControllerDeps {
  getAdminAccess: () => boolean;
  getClient: () => RegionsClient;
  getMap: () => MapLibreMap;
  getUnitsMode: () => UnitsMode;
  // Resolve the selected passage at the time of the check, never switch navigation to select it.
  getCoverageRoute?: () => CoverageRoute | undefined;
  createRectangle?: (map: MapLibreMap) => RegionRectangle;
  createHighlight?: (map: MapLibreMap) => CoverageHighlight;
  pollMs?: number;
}

interface PollState {
  failures: number;
  timer?: ReturnType<typeof setTimeout>;
  abort?: AbortController;
}

const DEFAULT_TTL_DAYS = 30;

function writersFor(client: RegionsClient) {
  return {
    position: createLatestWriter<{ positionWarm: PositionWarmSettings }>((payload) =>
      client.postConfig(payload),
    ),
    ttl: createLatestWriter<number>((days) => client.setCacheConfig(days)),
  };
}

export class RegionsController {
  readonly #pollMs: number;
  readonly #polls = new Map<string, PollState>();
  #writers = $state.raw<ReturnType<typeof writersFor>>();
  #adminAccess = false;
  #session = 0;
  #rect: RegionRectangle | null = null;
  #activeClient?: RegionsClient;
  #regionsGeneration = 0;
  #statsGeneration = 0;
  #positionGeneration = 0;
  #regionsAbort?: AbortController;
  #statsAbort?: AbortController;
  #positionAbort?: AbortController;
  #geocodeAbort?: AbortController;
  #disposed = false;
  #started = false;
  #ttlEdited = false;

  stats = $state<CacheStats | null>(null);
  statsError = $state<string | null>(null);
  statsLoading = $state(false);
  regions = $state<SavedRegionDto[] | null>(null);
  loadError = $state<string | null>(null);
  regionsLoading = $state(false);
  bbox = $state<LngLatBbox | null>(null);
  selectedSources = $state<string[]>([]);
  minzoom = $state(6);
  maxzoom = $state(12);
  subView = $state<RegionsSubView>('home');
  panelCollapsed = $state(false);
  drawing = $state(false);
  namePrep = $state(false);
  regionName = $state('');
  submitting = $state(false);
  error = $state<string | null>(null);
  regionStatus = $state<Record<string, WarmStatus>>({});
  regionPollError = $state<Record<string, boolean>>({});
  pendingRegion = $state<Record<string, boolean>>({});
  ttlDays = $state(DEFAULT_TTL_DAYS);
  confirmingClear = $state(false);
  clearing = $state(false);
  clearNote = $state<string | null>(null);
  positionEnabled = $state(false);
  positionRadiusMeters = $state(nauticalMilesToMeters(2));
  positionMoveThresholdMeters = $state(nauticalMilesToMeters(1));
  positionIntervalSecs = $state(60);
  positionBaseZoom = $state(12);
  positionSources = $state<string[]>([]);
  positionLoadError = $state<string | null>(null);
  positionLoading = $state(false);
  positionSettingsReady = $state(false);
  coverageCorridorNm = $state<number>(DEFAULT_COVERAGE_CORRIDOR_NM);
  coverageDetail = $state<DetailKey>('coastal');
  #coverageReport = $state<RouteCoverageReport | null>(null);
  #coverageAssessment = $state<RouteCoverageAssessment | null>(null);
  #coverageContext = '';
  #highlight: CoverageHighlight | null = null;
  readonly armedDelete = new ArmedRow((id) => void this.deleteRegion(id));
  readonly positionWarmSourceList = positionWarmSources();

  constructor(private readonly deps: RegionsControllerDeps) {
    this.#pollMs = deps.pollMs ?? DEFAULT_POLL_MS;
    this.#writers = writersFor(deps.getClient());
  }

  #current(session: number): boolean {
    return !this.#disposed && this.#session === session;
  }

  start(): void {
    if (this.#started || this.#disposed) return;
    this.#started = true;
    this.syncClient();
  }

  syncClient(): void {
    if (!this.#started || this.#disposed) return;
    const client = this.deps.getClient();
    const admin = this.deps.getAdminAccess();
    if (client === this.#activeClient && admin === this.#adminAccess) return;
    this.#session += 1;
    this.#adminAccess = admin;
    this.#writers?.position.dispose();
    this.#writers?.ttl.dispose();
    this.#writers = writersFor(client);
    this.#ttlEdited = false;
    this.ttlDays = DEFAULT_TTL_DAYS;
    this.armedDelete.cancel();
    this.confirmingClear = false;
    this.clearing = false;
    this.pendingRegion = {};
    this.submitting = false;
    this.cancelNamePrep();
    this.#activeClient = client;
    this.#regionsAbort?.abort();
    this.#statsAbort?.abort();
    this.#positionAbort?.abort();
    for (const id of [...this.#polls.keys()]) this.stopRegionPoll(id);
    this.stats = null;
    this.statsError = null;
    this.regions = null;
    this.loadError = null;
    this.error = null;
    this.clearNote = null;
    this.regionStatus = {};
    this.regionPollError = {};
    this.positionLoadError = null;
    this.positionSettingsReady = false;
    if (!admin) return;
    void this.loadStats();
    void this.loadRegions();
    void this.loadPositionWarm();
  }

  syncRectangle(): () => void {
    if (this.#disposed) return () => undefined;
    const map = this.deps.getMap();
    const rectangle = (this.deps.createRectangle ?? createRegionRectangle)(map);
    rectangle.onFinish((next) => {
      this.cancelNamePrep();
      this.bbox = next;
      this.selectedSources =
        next === null ? [] : defaultSelection(coveringSources(next, [this.minzoom, this.maxzoom]));
      this.namePrep = false;
      this.drawing = false;
      this.panelCollapsed = false;
    });
    this.#rect = rectangle;
    return () => {
      rectangle.destroy();
      if (this.#rect === rectangle) this.#rect = null;
    };
  }

  subViewTitle = $derived(
    this.subView === 'build'
      ? 'Save a chart area'
      : this.subView === 'storage'
        ? 'Storage'
        : this.subView === 'auto'
          ? 'Automatic caching'
          : 'Offline charts',
  );

  get mode(): UnitsMode {
    return this.deps.getUnitsMode();
  }

  get unit(): ReturnType<typeof lengthUnit> {
    return lengthUnit(this.mode);
  }
  positionRadiusDisplay = $derived(this.#toDisplayLength(this.positionRadiusMeters));
  positionMoveDisplay = $derived(this.#toDisplayLength(this.positionMoveThresholdMeters));
  sourceResult = $derived.by(() => {
    try {
      return {
        sources: coveringSources(this.bbox ?? WORLD_BBOX, [this.minzoom, this.maxzoom]),
        error: null,
      };
    } catch {
      return {
        sources: [],
        error: 'The chart provider returned invalid coverage information.',
      };
    }
  });
  sourceList = $derived(this.sourceResult.sources);
  providerError = $derived(this.sourceResult.error);
  selectedSet = $derived(new Set(this.selectedSources));
  positionSet = $derived(new Set(this.positionSources));
  activeSourceIds = $derived(
    this.sourceList.filter((source) => this.selectedSet.has(source.id)).map((source) => source.id),
  );
  selectedObjects = $derived(this.sourceList.filter((source) => this.selectedSet.has(source.id)));
  includedText = $derived(includedSummary(this.selectedObjects));
  sourceGroups = $derived(coveringGroups(this.sourceList));
  detailPreset = $derived(presetForRange(this.minzoom, this.maxzoom));
  selectedDetail = $derived(
    DETAIL_PRESETS.find((preset) => preset.key === this.detailPreset) ?? null,
  );
  estimateResult = $derived.by(() => {
    if (this.stats === null || this.bbox === null || this.activeSourceIds.length === 0) {
      return { ok: true, bytes: 0 } as const;
    }
    return estimateRegionBytes(
      this.activeSourceIds,
      this.bbox,
      [this.minzoom, this.maxzoom],
      this.stats.perSourceAvgBytes,
    );
  });
  estimateVal = $derived(this.estimateResult.ok ? this.estimateResult.bytes : 0);
  estimateError = $derived(this.estimateResult.ok ? null : this.estimateResult.message);
  estimateFmt = $derived(formatBytes(this.estimateVal));
  get gate(): boolean {
    if (this.stats === null) return false;
    return canDownloadRegion({
      bbox: this.bbox,
      sources: this.activeSourceIds,
      accessBlocked: !this.deps.getAdminAccess(),
      stats: this.stats,
      zoomRange: [this.minzoom, this.maxzoom],
    });
  }

  get gateReason(): ReturnType<typeof downloadGateReason> {
    return downloadGateReason({
      bbox: this.bbox,
      sources: this.activeSourceIds,
      accessBlocked: !this.deps.getAdminAccess(),
      stats: this.stats,
      estimate: this.estimateResult.ok ? this.estimateResult.bytes : null,
    });
  }
  regionsFreeFmt = $derived(this.stats !== null ? formatBytes(regionsFreeBytes(this.stats)) : null);
  pinnedFmt = $derived(this.stats !== null ? formatBytes(this.stats.pinnedBytes ?? 0) : null);
  scrollFmt = $derived(this.stats !== null ? formatBytes(this.stats.scrollBytes ?? 0) : null);
  usedFmt = $derived(this.stats !== null ? formatBytes(this.stats.bytes) : null);
  capFmt = $derived(this.stats !== null ? formatBytes(this.stats.cap) : null);
  usedPercent = $derived(
    this.stats !== null && this.stats.cap > 0
      ? Math.min(100, Math.round((this.stats.bytes / this.stats.cap) * 100))
      : 0,
  );
  autoCacheFmt = $derived(
    this.stats !== null ? formatBytes(this.stats.positionWarmBytes ?? 0) : null,
  );

  get positionWriterState() {
    return this.#writers?.position.state ?? 'idle';
  }

  get ttlWriterState() {
    return this.#writers?.ttl.state ?? 'idle';
  }

  retryPositionWrite(): void {
    if (!this.canEditPositionSettings) return;
    this.#writers?.position.retry();
  }

  retryTtlWrite(): void {
    if (this.deps.getAdminAccess()) this.#writers?.ttl.retry();
  }

  async loadPositionWarm(): Promise<void> {
    const generation = ++this.#positionGeneration;
    this.#positionAbort?.abort();
    const abort = new AbortController();
    this.#positionAbort = abort;
    this.positionLoadError = null;
    this.positionLoading = true;
    try {
      const pw = extractPositionWarm(await this.deps.getClient().getConfig(abort.signal));
      if (this.#disposed || abort.signal.aborted || generation !== this.#positionGeneration) return;
      if (pw === null) {
        this.positionLoadError = 'Chart Locker returned invalid automatic-caching settings.';
        return;
      }
      this.positionEnabled = pw.enabled;
      this.positionRadiusMeters = pw.radiusMeters;
      this.positionMoveThresholdMeters = pw.moveThresholdMeters;
      this.positionIntervalSecs = pw.intervalSecs;
      this.positionBaseZoom = pw.baseZoom;
      this.positionSources = pw.sources;
      this.positionSettingsReady = true;
    } catch {
      if (!abort.signal.aborted && generation === this.#positionGeneration) {
        this.positionLoadError = 'Could not load automatic-caching settings.';
      }
    } finally {
      if (generation === this.#positionGeneration) this.positionLoading = false;
    }
  }

  get canEditPositionSettings(): boolean {
    return this.deps.getAdminAccess() && this.positionSettingsReady && !this.positionLoading;
  }

  savePositionWarm(): void {
    if (!this.canEditPositionSettings) return;
    this.#positionGeneration += 1;
    this.#positionAbort?.abort();
    this.positionLoadError = null;
    this.#writers?.position.submit(
      buildConfigPayload({
        enabled: this.positionEnabled,
        radiusMeters: this.positionRadiusMeters,
        moveThresholdMeters: this.positionMoveThresholdMeters,
        intervalSecs: this.positionIntervalSecs,
        baseZoom: this.positionBaseZoom,
        sources: this.positionSources,
      }),
    );
  }

  setPositionEnabled(enabled: boolean): void {
    if (!this.canEditPositionSettings) return;
    this.positionEnabled = enabled;
    this.savePositionWarm();
  }

  togglePositionSource(id: string, enabled: boolean): void {
    if (!this.canEditPositionSettings) return;
    this.positionSources = this.#toggleId(this.positionSources, id, enabled);
    if (this.positionSources.length > CHART_LOCKER_MAX_SOURCES) {
      this.positionSources = this.positionSources.slice(0, CHART_LOCKER_MAX_SOURCES);
    }
    this.savePositionWarm();
  }

  commitPositionRadius(entered: number): void {
    if (!this.canEditPositionSettings || !isFiniteNumber(entered)) return;
    this.positionRadiusMeters = Math.min(
      CHART_LOCKER_MAX_DISTANCE_METERS,
      Math.max(1, this.#fromDisplayLength(entered)),
    );
    this.savePositionWarm();
  }

  commitMoveThreshold(entered: number): void {
    if (!this.canEditPositionSettings || !isFiniteNumber(entered)) return;
    this.positionMoveThresholdMeters = Math.min(
      CHART_LOCKER_MAX_DISTANCE_METERS,
      Math.max(0, this.#fromDisplayLength(entered)),
    );
    this.savePositionWarm();
  }

  commitPositionInterval(value: number): void {
    if (!this.canEditPositionSettings || !isFiniteNumber(value)) return;
    this.positionIntervalSecs = clampInt(
      value,
      CHART_LOCKER_MIN_INTERVAL_SECONDS,
      CHART_LOCKER_MAX_INTERVAL_SECONDS,
    );
    this.savePositionWarm();
  }

  commitPositionBaseZoom(value: number): void {
    if (!this.canEditPositionSettings || !isFiniteNumber(value)) return;
    this.positionBaseZoom = clampInt(value, 0, CHART_LOCKER_MAX_WARM_ZOOM);
    this.savePositionWarm();
  }

  commitTtlDays(entered: number): void {
    if (!this.deps.getAdminAccess() || !this.stats || !isFiniteNumber(entered)) return;
    this.#ttlEdited = true;
    this.ttlDays = clampInt(entered, 0, 365);
    this.#writers?.ttl.submit(this.ttlDays);
  }

  async clearScrollCache(): Promise<void> {
    if (this.clearing || !this.deps.getAdminAccess()) return;
    this.clearing = true;
    this.confirmingClear = false;
    this.clearNote = null;
    this.error = null;
    const session = this.#session;
    try {
      const { freedBytes } = await this.deps.getClient().clearScrollCache();
      if (!this.#current(session)) return;
      const freed = formatBytes(freedBytes);
      this.clearNote =
        freedBytes > 0
          ? `Freed ${freed.value} ${freed.unit} of recently viewed charts.`
          : 'Nothing to clear.';
      await this.loadStats();
    } catch {
      if (!this.#current(session)) return;
      this.error = 'Could not clear recently viewed charts. Try again.';
    } finally {
      if (this.#current(session)) this.clearing = false;
    }
  }

  async loadRegions(): Promise<void> {
    const generation = ++this.#regionsGeneration;
    this.#regionsAbort?.abort();
    const abort = new AbortController();
    this.#regionsAbort = abort;
    this.regionsLoading = true;
    try {
      const list = await this.deps.getClient().getRegions(abort.signal);
      if (this.#disposed || abort.signal.aborted || generation !== this.#regionsGeneration) return;
      this.regions = list;
      this.syncCoverageContext();
      this.loadError = null;
      if (this.error === 'Could not refresh the saved regions.') this.error = null;
      const active = new Set(
        list.filter((region) => region.status === 'downloading').map((r) => r.id),
      );
      this.regionStatus = this.#retainKeys(this.regionStatus, active);
      this.regionPollError = this.#retainKeys(this.regionPollError, active);
      for (const id of this.#polls.keys()) {
        if (!active.has(id)) this.stopRegionPoll(id);
      }
      for (const id of active) {
        if (!this.#polls.has(id)) this.pollRegion(id);
      }
    } catch {
      if (abort.signal.aborted || generation !== this.#regionsGeneration) return;
      if (this.regions === null) {
        this.loadError = 'Could not load the saved regions. Check the connection and access.';
      } else {
        this.error = 'Could not refresh the saved regions.';
        // A terminal status stops polling before this refresh. Keep a retry on any
        // card still showing a download for which no status poll remains.
        for (const region of this.regions) {
          if (region.status === 'downloading' && !this.#polls.has(region.id))
            this.#setPollError(region.id, true);
        }
      }
    } finally {
      if (generation === this.#regionsGeneration) this.regionsLoading = false;
    }
  }

  async loadStats(): Promise<void> {
    const generation = ++this.#statsGeneration;
    this.#statsAbort?.abort();
    const abort = new AbortController();
    this.#statsAbort = abort;
    this.statsLoading = true;
    try {
      const stats = await this.deps.getClient().getCacheStats(abort.signal);
      if (this.#disposed || abort.signal.aborted || generation !== this.#statsGeneration) return;
      this.stats = stats;
      if (!this.#ttlEdited && typeof stats.ttlDays === 'number') this.ttlDays = stats.ttlDays;
      this.statsError = null;
      if (this.error === 'Could not refresh the cache stats.') this.error = null;
    } catch {
      if (abort.signal.aborted || generation !== this.#statsGeneration) return;
      if (this.stats === null) this.statsError = 'Could not load the cache stats.';
      else this.error = 'Could not refresh the cache stats.';
    } finally {
      if (generation === this.#statsGeneration) this.statsLoading = false;
    }
  }

  pollRegion(id: string): void {
    this.stopRegionPoll(id);
    this.#removeRegionStatus(id);
    this.#setPollError(id, false);
    const poll: PollState = { failures: 0 };
    this.#polls.set(id, poll);
    this.#schedulePoll(id, poll);
  }

  retryRegionPoll(id: string): void {
    if (
      this.#disposed ||
      !this.deps.getAdminAccess() ||
      this.submitting ||
      this.pendingRegion[id] ||
      !this.regions?.some((region) => region.id === id && region.status === 'downloading')
    ) {
      return;
    }
    this.pollRegion(id);
  }

  stopRegionPoll(id: string): void {
    const poll = this.#polls.get(id);
    if (!poll) return;
    if (poll.timer !== undefined) clearTimeout(poll.timer);
    poll.abort?.abort();
    this.#polls.delete(id);
  }

  #schedulePoll(id: string, poll: PollState): void {
    if (this.#disposed || this.#polls.get(id) !== poll) return;
    poll.timer = setTimeout(() => {
      poll.timer = undefined;
      void this.#runPoll(id, poll);
    }, this.#pollMs);
  }

  async #runPoll(id: string, poll: PollState): Promise<void> {
    if (this.#disposed || this.#polls.get(id) !== poll) return;
    const abort = new AbortController();
    poll.abort = abort;
    try {
      const status = await this.deps.getClient().getRegionJobStatus(id, abort.signal);
      if (abort.signal.aborted || this.#polls.get(id) !== poll) {
        return;
      }
      poll.failures = 0;
      if (status !== null) this.regionStatus = { ...this.regionStatus, [id]: status };
      if (isTerminal(status)) {
        this.stopRegionPoll(id);
        await Promise.all([this.loadRegions(), this.loadStats()]);
        return;
      }
    } catch {
      if (abort.signal.aborted || this.#polls.get(id) !== poll) return;
      poll.failures += 1;
      if (poll.failures >= POLL_FAIL_CAP) {
        this.stopRegionPoll(id);
        this.#setPollError(id, true);
        return;
      }
    } finally {
      if (poll.abort === abort) poll.abort = undefined;
    }
    this.#schedulePoll(id, poll);
  }

  async prepareDownload(): Promise<void> {
    if (!this.gate || this.bbox === null || this.submitting || this.namePrep) return;
    if (this.regionName.trim()) {
      this.namePrep = true;
      return;
    }
    this.error = null;
    this.submitting = true;
    this.#geocodeAbort?.abort();
    const abort = new AbortController();
    this.#geocodeAbort = abort;
    const startedFor = this.bbox;
    const { latitude, longitude } = bboxCenter(this.bbox);
    const fallback = this.#coordName(this.bbox);
    try {
      const name = await this.deps.getClient().geocode(latitude, longitude, abort.signal);
      if (!abort.signal.aborted && this.bbox === startedFor) {
        this.regionName = validRegionName(name ?? '') ?? fallback;
      }
    } catch {
      if (!abort.signal.aborted && this.bbox === startedFor) this.regionName = fallback;
    } finally {
      if (!abort.signal.aborted && this.bbox === startedFor) this.namePrep = true;
      if (this.#geocodeAbort === abort) {
        this.#geocodeAbort = undefined;
        this.submitting = false;
      }
    }
  }

  async saveRegion(): Promise<void> {
    if (!this.gate || this.bbox === null || this.submitting) {
      return;
    }
    const enteredName = this.regionName.trim();
    const name =
      validRegionName(enteredName) ?? (enteredName ? undefined : this.#coordName(this.bbox));
    if (!name) {
      this.error = `Area name must be ${CHART_LOCKER_MAX_REGION_NAME_LENGTH} characters or fewer and contain no control characters.`;
      return;
    }
    this.error = null;
    this.submitting = true;
    const session = this.#session;
    try {
      const { region } = await this.deps.getClient().postRegion({
        bbox: this.bbox,
        sourceIds: this.activeSourceIds,
        minzoom: this.minzoom,
        maxzoom: this.maxzoom,
        name,
      });
      if (!this.#current(session)) return;
      this.namePrep = false;
      this.regionName = '';
      this.#rect?.clear();
      this.subView = 'home';
      await Promise.all([this.loadRegions(), this.loadStats()]);
      if (this.#current(session) && !this.#polls.has(region.id)) this.pollRegion(region.id);
    } catch (error) {
      if (!this.#current(session)) return;
      this.error = error instanceof Error ? error.message : 'Region download failed';
    } finally {
      if (this.#current(session)) this.submitting = false;
    }
  }

  async redownloadRegion(id: string): Promise<void> {
    const region = this.regions?.find((candidate) => candidate.id === id);
    if (
      !this.deps.getAdminAccess() ||
      this.submitting ||
      this.pendingRegion[id] ||
      region === undefined ||
      region.status === 'downloading' ||
      region.unavailableSourceIds.length > 0
    ) {
      return;
    }
    this.error = null;
    this.#setPending(id, true);
    const session = this.#session;
    try {
      await this.deps.getClient().redownloadRegion(id);
      if (!this.#current(session)) return;
      await this.loadRegions();
      if (this.#current(session) && !this.#polls.has(id)) this.pollRegion(id);
    } catch (error) {
      if (!this.#current(session)) return;
      this.error = error instanceof Error ? error.message : 'Re-download failed';
    } finally {
      if (this.#current(session)) this.#setPending(id, false);
    }
  }

  async deleteRegion(id: string): Promise<void> {
    if (!this.deps.getAdminAccess() || this.submitting || this.pendingRegion[id]) return;
    this.error = null;
    this.#setPending(id, true);
    const wasPolling = this.#polls.has(id);
    this.stopRegionPoll(id);
    const session = this.#session;
    try {
      await this.deps.getClient().deleteRegion(id);
      if (!this.#current(session)) return;
      await Promise.all([this.loadRegions(), this.loadStats()]);
    } catch (error) {
      if (!this.#current(session)) return;
      this.error = error instanceof Error ? error.message : 'Delete failed';
      if (wasPolling && !this.#disposed) this.pollRegion(id);
    } finally {
      if (this.#current(session)) this.#setPending(id, false);
    }
  }

  applyDetailPreset(key: 'overview' | 'coastal' | 'harbor'): void {
    [this.minzoom, this.maxzoom] = rangeForPreset(key);
  }

  commitMinZoom(value: number): void {
    if (!isFiniteNumber(value)) return;
    this.minzoom = clampInt(value, 0, this.maxzoom);
  }

  commitMaxZoom(value: number): void {
    if (!isFiniteNumber(value)) return;
    this.maxzoom = clampInt(value, this.minzoom, CHART_LOCKER_MAX_WARM_ZOOM);
  }

  toggleSource(id: string, enabled: boolean): void {
    this.selectedSources = this.#toggleId(this.selectedSources, id, enabled);
  }

  startDrawing(): void {
    this.drawing = true;
    this.panelCollapsed = true;
    this.#rect?.start();
  }

  cancelDrawing(): void {
    this.drawing = false;
    this.panelCollapsed = false;
    if (this.bbox === null) this.#rect?.clear();
    else this.#rect?.set(this.bbox);
  }

  useCurrentView(): void {
    if (!this.deps.getAdminAccess()) return;
    const bounds = this.deps.getMap().getBounds();
    if (!bounds) return;
    const normalized = normalizeBounds([
      bounds.getWest(),
      bounds.getSouth(),
      bounds.getEast(),
      bounds.getNorth(),
    ]);
    if (normalized === null) {
      this.error = 'The current chart view has invalid bounds. Zoom in and try again.';
      return;
    }
    const [[west, south], [east, north]] = normalized;
    const fullWorld = east - west >= 360;
    this.#setSelectedBounds([
      fullWorld ? -180 : wrapLongitude(west),
      Math.max(-85, south),
      fullWorld ? 180 : east === 180 ? 180 : wrapLongitude(east),
      Math.min(85, north),
    ]);
  }

  commitAreaBound(index: 0 | 1 | 2 | 3, value: number): void {
    if (!this.deps.getAdminAccess() || this.bbox === null || !isFiniteNumber(value)) return;
    const next: [number, number, number, number] = [...this.bbox];
    next[index] = value;
    this.#setSelectedBounds(next, true);
  }

  #setSelectedBounds(next: LngLatBbox, preserveSources = false): void {
    const [west, south, east, north] = next;
    if (
      west < -180 ||
      west > 180 ||
      east < -180 ||
      east > 180 ||
      south < -85 ||
      north > 85 ||
      south >= north ||
      west === east
    ) {
      this.error =
        'Use longitudes from -180 to 180 and latitudes from -85 to 85, with north above south and different east and west bounds.';
      return;
    }
    this.error = null;
    this.cancelNamePrep();
    this.bbox = next;
    try {
      const sources = coveringSources(next, [this.minzoom, this.maxzoom]);
      this.selectedSources = preserveSources
        ? this.selectedSources.filter((id) => sources.some((source) => source.id === id))
        : defaultSelection(sources);
    } catch {
      this.selectedSources = [];
      this.error = 'The chart provider returned invalid coverage information.';
    }
    this.namePrep = false;
    this.drawing = false;
    this.panelCollapsed = false;
    this.#rect?.set(next);
  }

  startNewRegion(): void {
    this.bbox = null;
    this.selectedSources = [];
    [this.minzoom, this.maxzoom] = rangeForPreset('coastal');
    this.regionName = '';
    this.namePrep = false;
    this.drawing = false;
    this.panelCollapsed = false;
    this.#rect?.clear();
    this.subView = 'build';
  }

  backToOfflineHome(): void {
    if (this.subView === 'build') {
      this.cancelNamePrep();
      this.drawing = false;
      this.panelCollapsed = false;
      this.#rect?.clear();
    }
    this.subView = 'home';
  }

  showSubView(view: Exclude<RegionsSubView, 'build'>): void {
    this.subView = view;
  }

  showRegion(region: SavedRegionDto): void {
    const bounds = normalizeBounds(region.bbox);
    if (bounds === null) {
      this.error = 'This saved area has invalid bounds and cannot be shown.';
      return;
    }
    this.deps.getMap().fitBounds(bounds, { padding: 48, maxZoom: region.maxzoom });
  }

  useRegionAsTemplate(region: SavedRegionDto): void {
    this.bbox = [...region.bbox] as LngLatBbox;
    this.selectedSources = [...region.sourceIds];
    this.minzoom = region.minzoom;
    this.maxzoom = region.maxzoom;
    this.regionName = `${region.name} updated`.slice(0, CHART_LOCKER_MAX_REGION_NAME_LENGTH);
    this.namePrep = false;
    this.subView = 'build';
    this.#rect?.set(region.bbox);
    this.showRegion(region);
  }

  clearRectangle(): void {
    this.#rect?.clear();
  }

  get coverageRoute(): CoverageRoute | undefined {
    return this.deps.getCoverageRoute?.();
  }

  #coverageKey(): string {
    return JSON.stringify([
      this.coverageRoute,
      routeCoverageAreasKey(this.regions),
      routeCoverageCatalogKey(this.regions),
      this.coverageCorridorNm,
      this.coverageDetail,
    ]);
  }

  get coverageReport(): RouteCoverageReport | null {
    return this.#coverageContext === this.#coverageKey() ? this.#coverageReport : null;
  }

  get coverageAssessment(): RouteCoverageAssessment | null {
    return this.coverageReport === null ? null : this.#coverageAssessment;
  }

  syncCoverageContext(): void {
    if (this.#coverageReport !== null && this.#coverageContext !== this.#coverageKey()) {
      this.clearCoverageCheck();
    }
  }

  setCoverageCorridor(nm: number): void {
    if (!isFiniteNumber(nm) || nm <= 0) return;
    const checked = this.coverageReport !== null;
    this.coverageCorridorNm = nm;
    // A standing result must describe its shown inputs, so a control change re-runs the check.
    if (checked) this.runCoverageCheck();
  }

  setCoverageDetail(key: DetailKey): void {
    const checked = this.coverageReport !== null;
    this.coverageDetail = key;
    if (checked) this.runCoverageCheck();
  }

  runCoverageCheck(): void {
    if (this.#disposed) return;
    const route = this.coverageRoute;
    if (route === undefined) {
      this.clearCoverageCheck();
      return;
    }
    const report = checkRouteCoverage({
      waypoints: route.waypoints,
      regions: this.regions,
      corridorNm: this.coverageCorridorNm,
      detail: this.coverageDetail,
    });
    this.#coverageContext = this.#coverageKey();
    this.#coverageReport = report;
    this.#coverageAssessment = route.id
      ? {
          report,
          routeId: route.id,
          geometryKey: routeCoverageGeometryKey(route.waypoints),
          areasKey: routeCoverageAreasKey(this.regions),
          catalogKey: routeCoverageCatalogKey(this.regions),
          checkedAt: Date.now(),
        }
      : null;
    this.#highlight ??= (this.deps.createHighlight ?? createCoverageHighlight)(this.deps.getMap());
    this.#highlight.set(report.gaps);
  }

  clearCoverageCheck(): void {
    this.#coverageReport = null;
    this.#coverageAssessment = null;
    this.#highlight?.clear();
  }

  toggleCollapsed(): void {
    this.panelCollapsed = !this.panelCollapsed;
  }

  setRegionName(value: string): void {
    this.regionName = value.slice(0, CHART_LOCKER_MAX_REGION_NAME_LENGTH);
  }

  cancelNamePrep(): void {
    if (this.#geocodeAbort) {
      this.#geocodeAbort.abort();
      this.#geocodeAbort = undefined;
      this.submitting = false;
    }
    this.namePrep = false;
    this.regionName = '';
  }

  requestClear(): void {
    if (this.clearing || !this.deps.getAdminAccess()) return;
    this.confirmingClear = true;
  }

  cancelClear(): void {
    this.confirmingClear = false;
  }

  destroy(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#regionsGeneration += 1;
    this.#statsGeneration += 1;
    this.#positionGeneration += 1;
    this.#regionsAbort?.abort();
    this.#statsAbort?.abort();
    this.#positionAbort?.abort();
    this.#geocodeAbort?.abort();
    for (const id of [...this.#polls.keys()]) this.stopRegionPoll(id);
    this.#writers?.position.dispose();
    this.#writers?.ttl.dispose();
    this.#highlight?.destroy();
    this.#highlight = null;
  }

  #setPending(id: string, busy: boolean): void {
    if (busy) {
      this.pendingRegion = { ...this.pendingRegion, [id]: true };
      return;
    }
    const { [id]: _removed, ...remaining } = this.pendingRegion;
    this.pendingRegion = remaining;
  }

  #setPollError(id: string, failed: boolean): void {
    if (failed) {
      this.regionPollError = { ...this.regionPollError, [id]: true };
      return;
    }
    const { [id]: _removed, ...remaining } = this.regionPollError;
    this.regionPollError = remaining;
  }

  #removeRegionStatus(id: string): void {
    const { [id]: _removed, ...remaining } = this.regionStatus;
    this.regionStatus = remaining;
  }

  #retainKeys<T>(record: Record<string, T>, ids: ReadonlySet<string>): Record<string, T> {
    return Object.fromEntries(Object.entries(record).filter(([id]) => ids.has(id)));
  }

  #toggleId(list: string[], id: string, enabled: boolean): string[] {
    if (enabled) return list.includes(id) ? list : [...list, id];
    return list.filter((value) => value !== id);
  }

  #coordName(box: LngLatBbox): string {
    const { latitude, longitude } = bboxCenter(box);
    return `${latitude.toFixed(3)}, ${longitude.toFixed(3)}`;
  }

  #toDisplayLength(meters: number): number {
    return Math.round(this.mode === 'imperial' ? (metersToFeet(meters) ?? 0) : meters);
  }

  #fromDisplayLength(entered: number): number {
    return this.mode === 'imperial' ? (feetToMeters(entered) ?? entered) : entered;
  }
}

export function createRegionsController(deps: RegionsControllerDeps): RegionsController {
  return new RegionsController(deps);
}
