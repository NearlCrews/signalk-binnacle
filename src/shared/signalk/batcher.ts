import {
  isSoundingNotification,
  NOTIFICATIONS_PREFIX,
  notificationId,
  type PathSource,
  type PathStaleMarker,
  type Value,
} from './types';

// A scheduler returns a cancel function, so a pending flush can be dropped on teardown rather than
// firing into a store the app is disposing.
type Schedule = (cb: (epoch: number) => void) => () => void;

export const MAX_BATCH_SELF_PATHS = 5_000;
export const MAX_BATCH_AIS_CONTEXTS = 2_000;
export const MAX_BATCH_AIS_PATHS_PER_CONTEXT = 64;

// The epoch stamped on each flush is a wall clock (Date.now), not the scheduler's
// high-res timestamp, which would use a different time origin than the main thread
// that prunes by staleness. Date.now is consistent across both threads.
//
// Outside a window (the worker, where this batcher actually runs) the scheduler is the
// timer, never requestAnimationFrame: modern dedicated workers do expose rAF, but it is
// compositor-driven and stops while the tab is hidden, which would freeze delta flushes
// in a backgrounded tab exactly when anchor, collision, and MOB monitoring matter. A
// window context keeps rAF for its alignment with rendering.
const defaultSchedule: Schedule =
  typeof document !== 'undefined' && typeof requestAnimationFrame === 'function'
    ? (cb) => {
        const id = requestAnimationFrame(() => cb(Date.now()));
        return () => cancelAnimationFrame(id);
      }
    : (cb) => {
        const id = setTimeout(() => cb(Date.now()), 16);
        return () => clearTimeout(id);
      };

export class FrameBatcher {
  onFlush?: (
    self: Map<string, Value>,
    ais: Map<string, Map<string, Value>>,
    epoch: number,
    selfSources?: Map<string, PathSource>,
    selfEpochs?: Map<string, number>,
    aisEpochs?: Map<string, Map<string, number>>,
    selfStales?: Map<string, PathStaleMarker>,
    selfReceipts?: Map<string, number>,
    aisReceipts?: Map<string, Map<string, number>>,
  ) => void;

  #self = new Map<string, Value>();
  #selfSources = new Map<string, PathSource>();
  #selfEpochs = new Map<string, number>();
  #selfReceipts = new Map<string, number>();
  #selfStales = new Map<string, PathStaleMarker>();
  #ais = new Map<string, Map<string, Value>>();
  #aisEpochs = new Map<string, Map<string, number>>();
  #aisReceipts = new Map<string, Map<string, number>>();
  #scheduled = false;
  #cancel: (() => void) | undefined;
  #schedule: Schedule;

  constructor(schedule: Schedule = defaultSchedule) {
    this.#schedule = schedule;
  }

  put(
    path: string,
    value: Value,
    source?: PathSource,
    receivedAt = Date.now(),
    measuredAt = receivedAt,
  ): void {
    // A new value supersedes a timeout from the same source. Keep any other source's
    // marker alongside the live update so the store can retire the correct sensor sample.
    if (this.#selfStales.size > 0) {
      const pending = this.#selfStales.get(path);
      if (!pending?.sourceRef || !source?.ref || pending.sourceRef === source.ref)
        this.#selfStales.delete(path);
    }
    if (!this.#self.has(path) && this.#self.size >= MAX_BATCH_SELF_PATHS) return;
    // Keep a clear and a re-raise in wire order even within one timer tick. Coalescing them
    // into one unchanged value would leave a new alarm muted under the previous activation.
    if (
      path.startsWith(NOTIFICATIONS_PREFIX) &&
      this.#self.has(path) &&
      (isSoundingNotification(this.#self.get(path)) !== isSoundingNotification(value) ||
        notificationId(this.#self.get(path)) !== notificationId(value))
    )
      this.flushPending();
    this.#self.set(path, value);
    this.#selfEpochs.set(path, measuredAt);
    this.#selfReceipts.set(path, receivedAt);
    if (source) this.#selfSources.set(path, source);
    else this.#selfSources.delete(path);
    this.#mark();
  }

  // Record a server stale declaration for a self path. Never touches #self (a pending real value
  // stays batched; applyFrame applies values before markers, matching the wire order where the
  // marker arrived second) and never touches #selfSources (the marker's own sourceRef carries its
  // identity; writing the shared source channel would relabel another source's value sharing the
  // flush). A marker must never stamp an epoch or read as data flow.
  putStale(path: string, marker: PathStaleMarker): void {
    if (!this.#selfStales.has(path) && this.#selfStales.size >= MAX_BATCH_SELF_PATHS) return;
    const pending = this.#selfStales.get(path);
    if (pending && pending.sourceRef !== marker.sourceRef) this.flushPending();
    this.#selfStales.set(path, marker);
    this.#mark();
  }

  putVessel(
    context: string,
    path: string,
    value: Value,
    receivedAt = Date.now(),
    measuredAt = receivedAt,
  ): void {
    let vessel = this.#ais.get(context);
    if (!vessel) {
      if (this.#ais.size >= MAX_BATCH_AIS_CONTEXTS) return;
      vessel = new Map();
      this.#ais.set(context, vessel);
    }
    if (!vessel.has(path) && vessel.size >= MAX_BATCH_AIS_PATHS_PER_CONTEXT) return;
    vessel.set(path, value);
    let epochs = this.#aisEpochs.get(context);
    if (!epochs) {
      epochs = new Map();
      this.#aisEpochs.set(context, epochs);
    }
    epochs.set(path, measuredAt);
    let receipts = this.#aisReceipts.get(context);
    if (!receipts) {
      receipts = new Map();
      this.#aisReceipts.set(context, receipts);
    }
    receipts.set(path, receivedAt);
    this.#mark();
  }

  flushPending(): void {
    if (!this.#scheduled) return;
    this.#cancel?.();
    this.#flush(Date.now());
  }

  // Drop any pending flush and clear the buffers, so a flush scheduled before teardown cannot fire
  // into a store the app is disposing. Leaves the batcher reusable: a later put schedules afresh.
  reset(): void {
    this.#cancel?.();
    this.#cancel = undefined;
    this.#scheduled = false;
    this.#self.clear();
    this.#selfSources.clear();
    this.#selfEpochs.clear();
    this.#selfReceipts.clear();
    this.#selfStales.clear();
    this.#ais.clear();
    this.#aisEpochs.clear();
    this.#aisReceipts.clear();
  }

  #mark(): void {
    if (this.#scheduled) return;
    this.#scheduled = true;
    this.#cancel = this.#schedule((epoch) => this.#flush(epoch));
  }

  #flush(epoch: number): void {
    this.#scheduled = false;
    this.#cancel = undefined;
    if (this.#self.size === 0 && this.#ais.size === 0 && this.#selfStales.size === 0) return;
    // Hand off the accumulated maps directly and start fresh. self mirrors how ais is already
    // passed: a Map crosses the Comlink boundary by structured clone, so neither needs converting
    // to a plain object on the hot path. Subsequent puts land in the new maps, not the handed-off
    // ones.
    const self = this.#self;
    const selfSources = this.#selfSources.size > 0 ? this.#selfSources : undefined;
    const selfEpochs = this.#selfEpochs;
    const selfStales = this.#selfStales.size > 0 ? this.#selfStales : undefined;
    const ais = this.#ais;
    const aisEpochs = this.#aisEpochs;
    const selfReceipts = this.#selfReceipts;
    const aisReceipts = this.#aisReceipts;
    this.#self = new Map();
    this.#selfEpochs = new Map();
    this.#selfReceipts = new Map();
    this.#ais = new Map();
    this.#aisEpochs = new Map();
    this.#aisReceipts = new Map();
    // The sparse channels are replaced only when actually handed off: an empty map was not passed
    // to onFlush, so reusing it saves an allocation per flush on the common frame.
    if (selfSources !== undefined) this.#selfSources = new Map();
    if (selfStales !== undefined) this.#selfStales = new Map();
    this.onFlush?.(
      self,
      ais,
      epoch,
      selfSources,
      selfEpochs,
      aisEpochs,
      selfStales,
      selfReceipts,
      aisReceipts,
    );
  }
}
