import * as Comlink from 'comlink';
import { FrameBatcher } from './batcher';
import { SkConnection } from './connection';
import { cleanContext, reconcileDelta } from './reconcile';
import { SubscriptionRegistry } from './subscription-registry';
import {
  type ConnectionState,
  type Context,
  type Delta,
  INITIAL_CONNECTION_STATE,
  NOTIFICATIONS_PREFIX,
  type Path,
  type PathSource,
  type PathStaleMarker,
  type PathValueState,
  SELF_CONTEXT,
  type SKFrame,
  type SubscribeEntry,
  type Value,
} from './types';

// The hello handshake carries the self identifier; the rest of a frame is a Delta. Widen the parse
// to read that one optional field without a named one-field interface.
type DeltaOrHello = Delta & { self?: string };

type FrameCallback = ((frame: SKFrame) => void) & { [Comlink.releaseProxy]?: () => void };

const MAX_DELTA_FRAME_CHARACTERS = 1_048_576;
const MAX_TRACKED_SAMPLE_CLOCKS = 20_000;
const MAX_FUTURE_CLOCK_SKEW_MS = 30_000;

export class WorkerCore {
  #connection?: SkConnection;
  // Constructed with the core, not per connect(): a feature controller restoring persisted state
  // (the instrument dock) subscribes BEFORE the stream connects, and a per-connect registry made
  // that a silent no-op and dropped every demand subscription on reconnect. The send closure reads
  // the connection lazily, and resubscribeAll on every open replays whatever registered early.
  #registry = new SubscriptionRegistry((message) => this.#connection?.send(message));
  #batcher = new FrameBatcher();
  #onFrame?: FrameCallback;
  #connectionState: ConnectionState = INITIAL_CONNECTION_STATE;
  #selfContext?: string;
  #generation = 0;
  #receivedAt = 0;
  #sampleClocks = new Map<string, number>();

  connect(url: string, onFrame: (frame: SKFrame) => void): void {
    // Release the previous connect()'s callback proxy before replacing it, so a page that calls
    // connect() again (a remount, a fresh reconnect flow) does not leak a MessagePort. Mirrors
    // RadarWorker#teardown's release of its own callback proxies in radar-worker.ts.
    this.#connection?.disconnect();
    this.#batcher.reset();
    this.#selfContext = undefined;
    this.#sampleClocks.clear();
    this.#onFrame?.[Comlink.releaseProxy]?.();
    this.#onFrame = onFrame as FrameCallback;
    this.#connection = new SkConnection(url, {
      onState: (state) => {
        // Keep the final received frame, including any alarm that arrived just before a drop.
        // It belongs to the old generation and must precede the connection-state change.
        if (state.phase !== 'open') this.#batcher.flushPending();
        if (state.phase === 'open') {
          this.#generation += 1;
          this.#selfContext = undefined;
        }
        this.#connectionState = state;
        // Push the new phase to the store immediately, not piggybacked on the next data frame. A
        // dropped socket produces no data, so without this the batcher (which only flushes when a
        // value buffered) never delivers the reconnecting or closed phase and the connection badge
        // keeps reading "Connected" through the whole outage. An empty-self frame just updates the
        // connection field; it stamps no cells and bumps no AIS version.
        this.#onFrame?.({
          self: new Map(),
          connection: state,
          epoch: Date.now(),
          generation: this.#generation,
        });
      },
      onDelta: (raw) => this.#ingest(raw),
      onOpen: () => {
        this.#registry.resubscribeAll();
      },
    });
    this.#batcher.onFlush = (
      self,
      ais,
      epoch,
      selfSources,
      selfEpochs,
      aisEpochs,
      selfStales,
      selfReceipts,
      aisReceipts,
    ) => {
      this.#onFrame?.({
        self,
        selfSources,
        selfEpochs,
        selfReceipts,
        selfStales,
        ais,
        aisEpochs,
        aisReceipts,
        connection: this.#connectionState,
        epoch,
        generation: this.#generation,
        selfContext: this.#selfContext,
      });
    };
    this.#connection.connect();
  }

  // Update the URL the next socket attempt opens (a fresh auth token). The live socket keeps
  // running; SkConnection reads the URL at connect time, so this takes effect on the next
  // reconnect. A no-op before the first connect, which receives its URL directly.
  setUrl(url: string): void {
    this.#connection?.setUrl(url);
  }

  subscribe(entries: SubscribeEntry[]): void {
    this.#registry.add(entries);
  }

  unsubscribe(paths: Path[], context?: Context): void {
    this.#registry.remove(paths, context);
  }

  // Send a client delta to the server. The connection drops the send when the socket is not
  // open. Unlike subscriptions, a published delta has no transport-level replay on reconnect,
  // so a delta sent mid-reconnect is lost until the producer next publishes a changed value.
  publish(delta: Delta): void {
    this.#connection?.send(delta);
  }

  // Reconnect immediately, resetting the backoff. SkConnection.connect drops any pending reconnect
  // timer and the old socket, so calling it while down skips the remaining backoff delay; the
  // subscription registry resubscribes everything on open. A no-op before the first connect.
  reconnect(): void {
    this.#connection?.connect();
  }

  disconnect(): void {
    // Drop any flush the batcher had scheduled before tearing the socket down, so a queued frame
    // cannot fire into the store after disconnect and leave the worker non-idempotent.
    this.#batcher.reset();
    this.#connection?.disconnect();
  }

  #isSelf(context: string): boolean {
    return context === SELF_CONTEXT || context === this.#selfContext;
  }

  // One routing callback for the life of the core, not a fresh closure per #ingest: reconciling
  // runs on the hottest path, once per incoming delta frame.
  #route = (
    context: Context,
    path: Path,
    value: Value,
    source?: PathSource,
    state?: PathValueState,
    measurementEpoch?: number,
  ): void => {
    const notification = path.startsWith(NOTIFICATIONS_PREFIX);
    const self = this.#isSelf(context);
    if (self && state?.timedOut === true && !notification) {
      // Keep the last good value: the server's stale declaration has its own channel. Honor its
      // event-contract exemption rather than copying the server's classification table here.
      this.#batcher.putStale(path, this.#staleMarker(state, source));
      return;
    }
    // Missing timestamps retain compatibility with legacy producers. Invalid or grossly future
    // telemetry cannot establish confidence. Small forward skew is clamped, never extrapolated.
    // Alarm transitions remain authoritative even when the producer's clock is broken.
    let measuredAt = measurementEpoch ?? this.#receivedAt;
    if (
      !Number.isFinite(measuredAt) ||
      measuredAt <= 0 ||
      measuredAt > this.#receivedAt + MAX_FUTURE_CLOCK_SKEW_MS
    ) {
      if (!notification) return;
      measuredAt = this.#receivedAt;
    }
    measuredAt = Math.min(measuredAt, this.#receivedAt);
    if (!notification && measurementEpoch !== undefined) {
      const key = `${self ? SELF_CONTEXT : context}\u0000${path}\u0000${source?.ref ?? source?.label ?? ''}`;
      const previous = this.#sampleClocks.get(key);
      if (previous !== undefined && measuredAt < previous) return;
      if (previous === undefined && this.#sampleClocks.size >= MAX_TRACKED_SAMPLE_CLOCKS) {
        const oldest = this.#sampleClocks.keys().next();
        if (!oldest.done) this.#sampleClocks.delete(oldest.value);
      }
      this.#sampleClocks.set(key, measuredAt);
    }
    if (self) {
      this.#batcher.put(path, value, source, this.#receivedAt, measuredAt);
    } else {
      this.#batcher.putVessel(context, path, value, this.#receivedAt, measuredAt);
    }
  };

  // The provider-stamped lastValue timestamp is a foreign clock; clamp it to the receipt time so
  // a skewed provider (or a Pi before NTP sync) can never show a negative or inflated age.
  #staleMarker(state: PathValueState, source?: PathSource): PathStaleMarker {
    const marker: PathStaleMarker = {};
    if (source?.ref !== undefined) marker.sourceRef = source.ref;
    if (state.lastValue !== undefined) {
      const parsed = Date.parse(state.lastValue.timestamp ?? '');
      marker.lastValue = { value: state.lastValue.value };
      if (parsed > 0) marker.lastValue.epoch = Math.min(parsed, this.#receivedAt);
    }
    return marker;
  }

  #ingest(raw: string): void {
    if (typeof raw !== 'string' || raw.length > MAX_DELTA_FRAME_CHARACTERS) {
      if (import.meta.env?.DEV) console.warn('[signalk] dropped an oversized delta frame');
      return;
    }
    this.#receivedAt = Date.now();
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      // A malformed frame indicates a real server or transport fault. Log it in dev
      // and drop it: one bad frame must not tear down the stream.
      if (import.meta.env?.DEV) console.warn('[signalk] dropped a malformed delta frame');
      return;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
    const message = parsed as DeltaOrHello;
    if (!message.updates) {
      // The hello handshake carries the self identifier but no updates. A Signal K server always
      // sends hello first on /signalk/v1/stream, so #selfContext is set before any vessels.<self>
      // delta arrives. If that ordering were ever violated, a self delta would be misrouted into the
      // AIS bucket under its own urn and only cleared after the AIS TTL; we rely on the hello-first
      // contract rather than reconciling it.
      const selfContext = cleanContext(message.self);
      if (selfContext && selfContext !== this.#selfContext) {
        this.#selfContext = selfContext;
        // Supply hello even on a quiet boat, without waiting for a measurement.
        this.#onFrame?.({
          self: new Map(),
          connection: this.#connectionState,
          epoch: this.#receivedAt,
          generation: this.#generation,
          selfContext,
        });
      }
      return;
    }
    reconcileDelta(message, this.#route);
  }
}
