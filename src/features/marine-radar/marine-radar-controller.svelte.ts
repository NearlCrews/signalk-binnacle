import type { LatLon } from '$shared/geo';
import { isRecord } from '$shared/lib';
import { fullJitterDelay } from '$shared/signalk';
import { MarineRadarStore } from './marine-radar-store.svelte';
import { createPpiLayer, type PpiLayer } from './ppi-layer';
import {
  type ControlWrite,
  capabilitiesFromControls,
  discoverRadars,
  fetchCapabilities,
  fetchRadarControls,
  parseRadarControls,
  setPower as setPowerRequest,
  spokesUrl,
  writeControl,
  writeStructuredControl,
} from './radar-client';
import {
  controlWriteBlockReason,
  startRadarAreaChartEdit,
  stopRadarAreaChartEdit,
  validateStructuredControl,
} from './radar-controls-model';
import type { RadarFrame } from './radar-frame-core';
import { radarFlushHz } from './radar-limits';
import { fetchRadarTargets } from './radar-targets';
import {
  POWER_CONTROL_IDS,
  POWER_PENDING_KEY,
  type RadarAreaDraft,
  type RadarControlEntry,
  type RadarStatus,
  type RadarStructuredValue,
} from './radar-types';
import { createRadarWorkerClient, type RadarWorkerClient } from './radar-worker-client';

export interface MarineRadarDeps {
  origin: string;
  getToken: () => string | undefined;
  getCenter: () => LatLon | undefined;
  getHeading?: () => number | undefined;
  centerFresh?: () => boolean;
  headingFresh?: () => boolean;
  radarAvailable: () => boolean;
  chartEditBlockedReason?: () => string | undefined;
}

const REOPEN_BASE_MS = 1000;
const REOPEN_MAX_MS = 30_000;
const CONTROL_POLL_MS = 15_000;
const ARPA_POLL_MS = 5000;
// One transient targets-poll failure must not drop a live danger contact, and with it the receding
// hold and acknowledge state its id anchors; past this quiet window the picture is honestly
// unknown and the contacts clear.
const ARPA_HOLD_MS = 15_000;
const ECHO_GRACE_MS = 3000;
const STALE_MS = 5000;
// A half-open socket (dead upstream with no close event, routine on boat WiFi) never reaches the
// worker's close callback, so a stale picture would otherwise stay stale forever with only a
// manual toggle as recovery. Past this window the freshness watch forces the reconnect the
// transport never signaled.
const STALE_ESCALATE_MS = 4 * STALE_MS;

interface ControlSnapshot {
  power?: RadarStatus;
  entryExists: boolean;
  entry?: RadarControlEntry;
  valueExists: boolean;
  value?: number | string | boolean;
  autoExists: boolean;
  auto?: boolean;
}

type QueuedPayload =
  | { kind: 'power'; value: RadarStatus }
  | { kind: 'scalar'; value: ControlWrite }
  | { kind: 'structured'; value: RadarStructuredValue };

interface QueuedControlWrite {
  payload: QueuedPayload;
  desired: ControlSnapshot;
  resolve: (accepted: boolean) => void;
}

interface ControlWriteQueue {
  radarId: string;
  controlId: string;
  selectionEpoch: number;
  accepted: ControlSnapshot;
  active: boolean;
  queued?: QueuedControlWrite;
}

export function createMarineRadarController(deps: MarineRadarDeps) {
  const store = new MarineRadarStore();
  let overlayVisible = false;
  const layer: PpiLayer = createPpiLayer(
    store,
    deps.getCenter,
    deps.getHeading,
    (visible) => {
      overlayVisible = visible;
      void syncStreamLifecycle();
    },
    { center: deps.centerFresh, heading: deps.headingFresh },
  );
  let worker: RadarWorkerClient | undefined;
  let streamStartedAt: number | undefined;
  let disposed = false;
  let documentVisible = typeof document === 'undefined' || !document.hidden;
  let reopenTimer: ReturnType<typeof setTimeout> | undefined;
  let reopenAttempt = 0;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let arpaTimer: ReturnType<typeof setInterval> | undefined;
  let arpaGeneration = 0;
  let arpaInFlight = false;
  let arpaExpiry: ReturnType<typeof setTimeout> | undefined;
  // Set when the endpoint answered that it will never serve targets for this radar (a provider
  // without an ARPA tracker), so the poll goes dormant instead of retrying every cadence. A
  // rediscovery or radar switch re-probes.
  let arpaUnsupported = false;
  let staleTimer: ReturnType<typeof setInterval> | undefined;
  let liveFrame: RadarFrame | undefined;
  let discoveryGeneration = 0;
  let selectionGeneration = 0;
  let selectionEpoch = 0;
  let streamGeneration = 0;
  let streamLifecycle = Promise.resolve();
  let streamRadarId: string | undefined;
  const controlWriteQueues = new Map<string, ControlWriteQueue>();
  const echoGrace = new Map<string, ReturnType<typeof setTimeout>>();
  const controlRevisions = new Map<string, number>();
  let revision = 0;

  function controlKey(id: string): string {
    return POWER_CONTROL_IDS.has(id) ? POWER_PENDING_KEY : id;
  }

  function clearEchoGrace(): void {
    for (const timer of echoGrace.values()) clearTimeout(timer);
    echoGrace.clear();
  }

  function markEchoGrace(id: string): void {
    controlRevisions.set(id, ++revision);
    clearTimeout(echoGrace.get(id));
    echoGrace.set(
      id,
      setTimeout(() => {
        echoGrace.delete(id);
        controlRevisions.set(id, ++revision);
        // Even with the panel closed, pick up a clamp or a remote change suppressed as an echo.
        const radar = store.selected;
        if (radar && !store.pendingControls[id])
          void hydrateControls(radar.id, selectionGeneration);
      }, ECHO_GRACE_MS),
    );
  }

  function pendingIds(): Set<string> {
    return new Set([...Object.keys(store.pendingControls), ...echoGrace.keys()]);
  }

  function clearReopen(): void {
    if (reopenTimer) clearTimeout(reopenTimer);
    reopenTimer = undefined;
  }

  function shouldStream(): boolean {
    return (
      !disposed &&
      overlayVisible &&
      documentVisible &&
      store.operationalStatus === 'transmit' &&
      store.selected !== undefined &&
      deps.radarAvailable()
    );
  }

  async function closeStream(status: 'idle' | 'paused' = 'paused'): Promise<void> {
    streamGeneration += 1;
    streamRadarId = undefined;
    streamStartedAt = undefined;
    clearReopen();
    if (worker) await worker.close().catch(() => undefined);
    if (liveFrame) worker?.recycle(liveFrame.buffer);
    worker?.dispose();
    worker = undefined;
    liveFrame = undefined;
    layer.clearFrame();
    store.lastSpokeAt = undefined;
    store.setStatus(status);
  }

  function scheduleReopen(): void {
    if (!shouldStream() || reopenTimer) return;
    reopenAttempt += 1;
    streamRadarId = undefined;
    store.setStatus('error', 'The radar spoke stream disconnected. Reconnecting.');
    reopenTimer = setTimeout(
      () => {
        reopenTimer = undefined;
        void syncStreamLifecycle();
      },
      fullJitterDelay(reopenAttempt, REOPEN_BASE_MS, REOPEN_MAX_MS),
    );
  }

  async function hydrateControls(radarId: string, generation: number): Promise<void> {
    const started = ++revision;
    const controls = await fetchRadarControls(deps.origin, deps.getToken(), radarId);
    if (disposed || generation !== selectionGeneration || store.selectedId !== radarId || !controls)
      return;
    // Keep a newer stream delta or poll, without losing unrelated fields from this snapshot.
    const skip = pendingIds();
    for (const id of Object.keys(controls)) {
      const key = controlKey(id);
      if ((controlRevisions.get(key) ?? 0) > started) skip.add(key);
      else controlRevisions.set(key, started);
    }
    if (store.reconcile(controls, skip)) void syncStreamLifecycle();
  }

  function setPolling(active: boolean): void {
    if (!active) {
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = undefined;
      return;
    }
    if (disposed) return;
    const radar = store.selected;
    if (radar) void hydrateControls(radar.id, selectionGeneration);
    if (!pollTimer) {
      pollTimer = setInterval(() => {
        const selected = store.selected;
        if (selected) void hydrateControls(selected.id, selectionGeneration);
      }, CONTROL_POLL_MS);
    }
  }

  // Unlike the spoke stream, ARPA targets polling is not gated on overlay or document visibility:
  // the targets feed the collision assessment, and alarms keep flowing in a backgrounded tab.
  function shouldPollArpa(): boolean {
    return (
      !disposed &&
      !arpaUnsupported &&
      store.operationalStatus === 'transmit' &&
      store.selected !== undefined &&
      deps.radarAvailable()
    );
  }

  async function pollArpaTargets(): Promise<void> {
    const radar = store.selected;
    if (!radar || arpaInFlight || !shouldPollArpa()) return;
    const generation = arpaGeneration;
    arpaInFlight = true;
    const outcome = await fetchRadarTargets(deps.origin, deps.getToken(), radar.id);
    if (disposed || generation !== arpaGeneration || store.selectedId !== radar.id) return;
    arpaInFlight = false;
    if (!shouldPollArpa()) return;
    if (outcome.kind === 'ok') {
      // Contact expiry is independent of the next request, even if polling is blocked or slow.
      clearTimeout(arpaExpiry);
      arpaExpiry = setTimeout(() => store.clearArpaTargets(), ARPA_HOLD_MS);
      store.setArpaTargets(radar.id, outcome.targets);
    } else if (outcome.kind === 'unsupported') {
      arpaUnsupported = true;
      syncArpaPolling();
    }
  }

  function syncArpaPolling(): void {
    if (shouldPollArpa()) {
      if (arpaTimer) return;
      arpaTimer = setInterval(() => void pollArpaTargets(), ARPA_POLL_MS);
      void pollArpaTargets();
      return;
    }
    stopArpaPolling();
  }

  function stopArpaPolling(): void {
    clearTimeout(arpaExpiry);
    arpaInFlight = false;
    if (arpaTimer) clearInterval(arpaTimer);
    arpaTimer = undefined;
    // Invalidate any in-flight poll: a late response landing after standby or a radar switch must
    // not restore contacts the stop just cleared.
    arpaGeneration += 1;
    store.clearArpaTargets();
  }

  function startFreshnessWatch(): void {
    if (staleTimer) return;
    staleTimer = setInterval(() => {
      const lastActivity = store.lastSpokeAt ?? streamStartedAt;
      if (!shouldStream() || lastActivity === undefined) return;
      const quiet = Date.now() - lastActivity;
      if (quiet > STALE_MS && store.status !== 'stale') {
        store.setStatus('stale', `No new spokes in ${STALE_MS / 1000} s. Echo cleared.`);
        layer.clearFrame();
      }
      // Status leaves 'stale' synchronously so the next tick cannot double-escalate while the
      // close is in flight; the lifecycle chain serializes against any concurrent transition.
      if (quiet > STALE_ESCALATE_MS && store.status === 'stale' && !reopenTimer) {
        store.setStatus('error', 'The radar spoke stream went quiet. Reconnecting.');
        streamLifecycle = streamLifecycle
          .catch(() => undefined)
          .then(async () => {
            await closeStream();
            scheduleReopen();
          });
      }
    }, 1000);
  }

  async function openSelectedStream(): Promise<void> {
    const radar = store.selected;
    if (!radar || !shouldStream()) return;
    // An armed backoff timer is the single reconnect authority: no other lifecycle sync may preempt
    // it, or a chatty control-delta stream retries as fast as its deltas arrive. The stale state is
    // deduplicated with the healthy ones so a silent but open stream is not torn down either.
    if (reopenTimer) return;
    if (
      streamRadarId === radar.id &&
      ['connecting', 'waiting', 'live', 'stale'].includes(store.status)
    )
      return;
    if (!worker) worker = createRadarWorkerClient();
    const activeWorker = worker;
    const generation = ++streamGeneration;
    streamRadarId = radar.id;
    streamStartedAt = Date.now();
    store.lastSpokeAt = undefined;
    store.setStatus('connecting');
    let url: string;
    try {
      url = spokesUrl(deps.origin, radar, deps.getToken());
      await worker.open(
        url,
        radar.spokesPerRevolution,
        radar.maxSpokeLen,
        radar.range,
        radarFlushHz(radar.spokesPerRevolution, radar.maxSpokeLen),
        (frame) => {
          if (disposed || generation !== streamGeneration || store.selectedId !== radar.id) {
            activeWorker.recycle(frame.buffer);
            return;
          }
          if (frame.spokeCount <= 0) {
            activeWorker.recycle(frame.buffer);
            return;
          }
          const spent = liveFrame;
          liveFrame = frame;
          // The recycle is the worker's flush credit, so it has to happen even if the renderer
          // throws: a swallowed buffer would permanently lower the flush budget and eventually
          // stall the sweep.
          try {
            layer.pushFrame(frame);
          } finally {
            if (spent) activeWorker.recycle(spent.buffer);
          }
          store.lastSpokeAt = Date.now();
          store.setStatus('live');
          reopenAttempt = 0;
        },
        (status) => {
          if (disposed || generation !== streamGeneration) return;
          if (status === 'open') store.setStatus('waiting');
          else {
            streamGeneration += 1;
            streamRadarId = undefined;
            streamStartedAt = undefined;
            store.setStatus('paused');
            if (liveFrame) activeWorker.recycle(liveFrame.buffer);
            liveFrame = undefined;
            layer.clearFrame();
            store.lastSpokeAt = undefined;
            activeWorker.dispose();
            if (worker === activeWorker) worker = undefined;
            scheduleReopen();
          }
        },
      );
    } catch (error) {
      if (generation !== streamGeneration) return;
      activeWorker.dispose();
      if (worker === activeWorker) worker = undefined;
      streamRadarId = undefined;
      store.setStatus(
        'error',
        error instanceof Error ? error.message : 'The radar spoke stream could not be opened.',
      );
      scheduleReopen();
    }
  }

  async function syncStreamLifecycle(): Promise<void> {
    // Every lifecycle-relevant change funnels through here (selection, discovery, power, overlay,
    // and visibility), so the targets poll follows the same transitions without its own wiring.
    // It is synchronous and independent of the stream's close-open serialization below.
    syncArpaPolling();
    const epoch = selectionEpoch;
    // Serialize close and open transitions. A slow worker.close must finish before a visibility or
    // control change can reopen the same worker, or its late continuation can close the new socket.
    streamLifecycle = streamLifecycle
      .catch(() => undefined)
      .then(async () => {
        if (epoch !== selectionEpoch) return;
        if (shouldStream()) await openSelectedStream();
        else await closeStream(store.selected ? 'paused' : 'idle');
      });
    await streamLifecycle;
  }

  async function loadSelected(): Promise<void> {
    const radar = store.selected;
    const generation = ++selectionGeneration;
    if (!radar) {
      await syncStreamLifecycle();
      return;
    }
    const [caps] = await Promise.all([
      fetchCapabilities(deps.origin, deps.getToken(), radar.id),
      hydrateControls(radar.id, generation),
    ]);
    if (disposed || generation !== selectionGeneration || store.selectedId !== radar.id) return;
    if (caps || store.capabilities.length === 0)
      store.setCapabilities(caps?.controls ?? capabilitiesFromControls(radar));
    await syncStreamLifecycle();
  }

  async function refresh(): Promise<void> {
    if (disposed) return;
    const generation = ++discoveryGeneration;
    const started = revision;
    // A rediscovery re-probes the targets endpoint: a provider restarted with its tracker enabled
    // should start feeding contacts without a radar switch.
    arpaUnsupported = false;
    if (!deps.radarAvailable()) {
      if (store.selectedId !== undefined) retireSelection();
      store.setAvailability('absent');
      store.setDiscovered([]);
      await syncStreamLifecycle();
      return;
    }
    store.setAvailability('probing');
    const result = await discoverRadars(deps.origin, deps.getToken());
    if (disposed || generation !== discoveryGeneration) return;
    const priorSelectedId = store.selectedId;
    store.setAvailability(result.availability, result.detail);
    if (result.availability === 'unreachable') return;
    // A sibling's successful manifest can make discovery available while our own times out.
    for (const radar of store.radars) {
      if (result.unreachableIds?.includes(radar.id)) result.radars.push(radar);
    }
    store.setDiscovered(
      result.radars,
      echoGrace.has(POWER_PENDING_KEY) || (controlRevisions.get(POWER_PENDING_KEY) ?? 0) > started,
    );
    if (store.selectedId !== priorSelectedId) retireSelection();
    if (result.availability === 'auth-required') store.setControlsForbidden(true);
    await loadSelected();
  }

  // Retire the previous stream immediately, before a slow manifest can leave its chart
  // picture, retry timer or target response attached to the next radar.
  function retireSelection(): void {
    selectionEpoch += 1;
    clearEchoGrace();
    controlRevisions.clear();
    clearReopen();
    reopenAttempt = 0;
    stopArpaPolling();
    arpaUnsupported = false;
    streamGeneration += 1;
    streamRadarId = undefined;
    streamStartedAt = undefined;
    store.lastSpokeAt = undefined;
    store.setStatus('paused');
    layer.clearFrame();
    if (worker) streamLifecycle = streamLifecycle.catch(() => undefined).then(() => closeStream());
  }

  function selectRadar(id: string): void {
    if (disposed || id === store.selectedId || !store.radars.some((r) => r.id === id)) return;
    store.select(id);
    retireSelection();
    void loadSelected();
  }

  function errorMessage(status: number): string {
    if (status === 401 || status === 403)
      return 'Read and write access is required for radar controls.';
    if (status === 0) return 'The radar on the Signal K server could not be reached.';
    return `The radar rejected the change (HTTP ${status}).`;
  }

  function snapshotControl(controlId: string): ControlSnapshot {
    const entry = store.controlEntries[controlId];
    return {
      power: store.operationalStatus,
      entryExists: Object.hasOwn(store.controlEntries, controlId),
      entry: entry ? { ...entry } : undefined,
      valueExists: Object.hasOwn(store.controlValues, controlId),
      value: store.controlValues[controlId],
      autoExists: Object.hasOwn(store.controlAuto, controlId),
      auto: store.controlAuto[controlId],
    };
  }

  function restoreControl(controlId: string, snapshot: ControlSnapshot): void {
    if (controlId === POWER_PENDING_KEY) {
      store.setOperationalStatus(snapshot.power);
      return;
    }
    if (snapshot.entryExists && snapshot.entry) store.setControlEntry(controlId, snapshot.entry);
    else store.deleteControlEntry(controlId);
    if (snapshot.valueExists && snapshot.value !== undefined)
      store.setControlValue(controlId, snapshot.value);
    else delete store.controlValues[controlId];
    if (snapshot.autoExists) store.setControlAuto(controlId, snapshot.auto === true);
    else delete store.controlAuto[controlId];
  }

  function applyScalarControl(controlId: string, write: ControlWrite): void {
    const definition = store.capabilities.find((entry) => entry.id === controlId);
    const entry = { ...(store.controlEntries[controlId] ?? {}) };
    if ('value' in write) {
      entry.value = write.value;
      if (definition?.modes?.includes('auto')) entry.auto = false;
    }
    if ('auto' in write && typeof write.auto === 'boolean') entry.auto = write.auto;
    store.setControlEntry(controlId, entry);
  }

  function applyStructuredControl(controlId: string, value: RadarStructuredValue): void {
    store.setControlEntry(controlId, {
      ...(store.controlEntries[controlId] ?? {}),
      ...value,
    });
  }

  function queueKey(radarId: string, controlId: string): string {
    return `${radarId}\u0000${controlId}`;
  }

  async function drainControlWrites(key: string, queue: ControlWriteQueue): Promise<void> {
    queue.active = true;
    while (queue.queued) {
      if (
        disposed ||
        queue.selectionEpoch !== selectionEpoch ||
        store.selectedId !== queue.radarId
      ) {
        queue.queued.resolve(false);
        queue.queued = undefined;
        break;
      }
      const current = queue.queued;
      queue.queued = undefined;
      const args = [deps.origin, deps.getToken(), queue.radarId] as const;
      const { payload } = current;
      const result =
        payload.kind === 'power'
          ? await setPowerRequest(...args, payload.value)
          : payload.kind === 'structured'
            ? await writeStructuredControl(...args, queue.controlId, payload.value)
            : await writeControl(...args, queue.controlId, payload.value);
      const stillSelected =
        !disposed && queue.selectionEpoch === selectionEpoch && store.selectedId === queue.radarId;
      if (stillSelected && result.ok) {
        queue.accepted = current.desired;
        if (payload.kind === 'power' && store.selected) store.selected.status = payload.value;
        store.setControlsForbidden(false);
      } else if (stillSelected && (result.status === 401 || result.status === 403)) {
        const superseded = queue.queued as QueuedControlWrite | undefined;
        superseded?.resolve(false);
        queue.queued = undefined;
        restoreControl(queue.controlId, queue.accepted);
        store.setControlsForbidden(true);
        store.setControlError(queue.controlId, errorMessage(result.status));
      } else if (stillSelected && !result.ok && !queue.queued) {
        restoreControl(queue.controlId, queue.accepted);
        store.setControlError(queue.controlId, errorMessage(result.status));
      }
      current.resolve(stillSelected && result.ok);
    }
    queue.active = false;
    if (controlWriteQueues.get(key) === queue) controlWriteQueues.delete(key);
    if (
      !disposed &&
      queue.selectionEpoch === selectionEpoch &&
      store.selectedId === queue.radarId
    ) {
      store.setControlPending(queue.controlId, false);
      markEchoGrace(queue.controlId);
    }
  }

  function enqueueControlWrite(
    radarId: string,
    controlId: string,
    acceptedBeforeOptimistic: ControlSnapshot,
    payload: QueuedPayload,
  ): Promise<boolean> {
    const key = queueKey(radarId, controlId);
    let queue = controlWriteQueues.get(key);
    if (!queue || queue.selectionEpoch !== selectionEpoch) {
      queue = {
        radarId,
        controlId,
        selectionEpoch,
        accepted: acceptedBeforeOptimistic,
        active: false,
      };
      controlWriteQueues.set(key, queue);
    }
    const promise = new Promise<boolean>((resolve) => {
      queue?.queued?.resolve(false);
      if (!queue) {
        resolve(false);
        return;
      }
      queue.queued = { payload, desired: snapshotControl(controlId), resolve };
    });
    store.setControlPending(controlId, true);
    store.setControlError(controlId);
    if (!queue.active) void drainControlWrites(key, queue);
    return promise;
  }

  function controlDefinition(controlId: string) {
    return store.capabilities.find((entry) => entry.id === controlId);
  }

  async function setControl(controlId: string, write: ControlWrite): Promise<void> {
    const radar = store.selected;
    if (!radar) return;
    const definition = controlDefinition(controlId);
    const blocked = controlWriteBlockReason(
      definition,
      store.controlEntries[controlId],
      store.controlsForbidden,
    );
    if (blocked) {
      store.setControlError(controlId, blocked);
      return;
    }
    const payload =
      'value' in write && definition?.modes?.includes('auto') ? { ...write, auto: false } : write;
    const accepted = snapshotControl(controlId);
    applyScalarControl(controlId, payload);
    await enqueueControlWrite(radar.id, controlId, accepted, { kind: 'scalar', value: payload });
  }

  async function setStructuredControl(
    controlId: string,
    value: RadarStructuredValue,
  ): Promise<boolean> {
    const radar = store.selected;
    if (!radar) return false;
    const definition = controlDefinition(controlId);
    const blocked = controlWriteBlockReason(
      definition,
      store.controlEntries[controlId],
      store.controlsForbidden,
    );
    const validation = validateStructuredControl(definition, value);
    if (blocked || validation) {
      store.setControlError(controlId, blocked ?? validation);
      return false;
    }
    const accepted = snapshotControl(controlId);
    applyStructuredControl(controlId, value);
    return enqueueControlWrite(radar.id, controlId, accepted, { kind: 'structured', value });
  }

  function setAreaDraft(draft: RadarAreaDraft | undefined): void {
    if (draft && (draft.radarId !== store.selectedId || draft.controlId.length === 0)) return;
    store.setAreaDraft(draft);
  }

  function startAreaChartEdit(controlId: string): string | undefined {
    return startRadarAreaChartEdit(store, deps, controlId);
  }

  function stopAreaChartEdit(): void {
    stopRadarAreaChartEdit(store);
  }

  async function setPower(status: RadarStatus): Promise<boolean> {
    const radar = store.selected;
    if (!radar || disposed) return false;
    const epoch = selectionEpoch;
    const accepted = snapshotControl(POWER_PENDING_KEY);
    store.setOperationalStatus(status);
    const ok = await enqueueControlWrite(radar.id, POWER_PENDING_KEY, accepted, {
      kind: 'power',
      value: status,
    });
    // A visibility change or socket close during standby may have stopped the stream. A
    // rejected request must restore the accepted state's stream and contacts too.
    if (disposed || epoch !== selectionEpoch || store.pendingControls[POWER_PENDING_KEY])
      return false;
    await syncStreamLifecycle();
    // A superseded transmit must not reveal the overlay for a different selection or command.
    return ok && !disposed && epoch === selectionEpoch && store.operationalStatus === status;
  }

  // Apply standard Signal K control deltas such as radars.navico.controls.gain, for every
  // discovered radar. The delta value can be a control record or a scalar value from providers
  // that flatten the leaf; both merge into the stored entry, because a delta carries only what
  // changed and a replace would wipe the allowed, auto, and geometry fields the /controls
  // hydration established. Only hydration replaces entries whole. Radars are matched by their
  // own per-radar prefix, which preserves dotted radar and control ids; if one radar id is a
  // prefix of another's, the first discovered match wins, since the wire format offers no
  // disambiguation.
  function applyControlDelta(path: string, value: unknown): void {
    if (!path.startsWith('radars.')) return;
    let radar: (typeof store.radars)[number] | undefined;
    let controlId = '';
    for (const candidate of store.radars) {
      const prefix = `radars.${candidate.id}.controls.`;
      if (path.startsWith(prefix)) {
        radar = candidate;
        controlId = path.slice(prefix.length);
        break;
      }
    }
    if (!radar || !controlId) return;
    const selected = radar.id === store.selectedId;
    const existing = selected ? store.controlEntries[controlId] : radar.controls[controlId];
    const controlValue =
      typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean'
        ? { ...existing, value }
        : isRecord(value)
          ? { ...existing, ...value }
          : value;
    const entry: RadarControlEntry | undefined = parseRadarControls({ [controlId]: controlValue })[
      controlId
    ];
    if (!entry) return;
    if (!selected) {
      store.reconcileRadarControls(radar.id, { [controlId]: entry });
      return;
    }
    // Only a delta that changed the operational status can change stream gating, so only that
    // resyncs the lifecycle; anything else would preempt an armed reconnect backoff. The
    // reconcile also keeps the discovery snapshot current, so a switch away and back seeds live
    // state.
    controlRevisions.set(controlKey(controlId), ++revision);
    if (store.reconcile({ [controlId]: entry }, pendingIds())) void syncStreamLifecycle();
  }

  function onDocumentVisibility(): void {
    documentVisible = !document.hidden;
    void syncStreamLifecycle();
  }

  if (typeof document !== 'undefined')
    document.addEventListener('visibilitychange', onDocumentVisibility);
  startFreshnessWatch();

  async function dispose(): Promise<void> {
    disposed = true;
    discoveryGeneration += 1;
    selectionGeneration += 1;
    streamGeneration += 1;
    setPolling(false);
    clearEchoGrace();
    clearReopen();
    if (staleTimer) clearInterval(staleTimer);
    staleTimer = undefined;
    if (typeof document !== 'undefined')
      document.removeEventListener('visibilitychange', onDocumentVisibility);
    await syncStreamLifecycle();
    worker?.dispose();
    worker = undefined;
  }

  return {
    store,
    layer,
    start: refresh,
    refresh,
    dispose,
    selectRadar,
    setControl,
    setStructuredControl,
    setAreaDraft,
    startAreaChartEdit,
    stopAreaChartEdit,
    setPower,
    setPolling,
    applyControlDelta,
  };
}
