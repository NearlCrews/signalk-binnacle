import {
  isRaisedNotificationValue,
  isSoundingNotification,
  notificationId,
  notificationSeverityRank,
  notificationWantsSound,
  type Value,
} from './types';

// Signal K manages separate ids for each source on a path. The path's cell and mirror
// expose the most urgent active value, but other sources must survive its clear.
// Bound both active sources and recent clears retained during REST reconciliation.
const MAX_SOURCES = 8;

function priority(value: Value): number {
  if (!isRaisedNotificationValue(value)) return Infinity;
  // A quiet emergency must not suppress another producer's audible alarm. Keep both
  // incidents, with audible emergency first, then audible alarm, then the quiet grades.
  const rank = notificationSeverityRank(value) ?? 4;
  return isSoundingNotification(value) && notificationWantsSound(value) ? rank : rank + 2;
}

export class NotificationSources {
  #pathWideAt = -Infinity;
  #entries = new Map<string, { value: Value; receivedAt: number }>();

  #put(id: string, value: Value, receivedAt: number): void {
    this.#entries.set(id, { value, receivedAt });
    if (this.#entries.size <= MAX_SOURCES) return;
    let worst = -1;
    let remove = id;
    for (const [key, entry] of this.#entries) {
      const rank = priority(entry.value);
      if (rank > worst) {
        worst = rank;
        remove = key;
      }
    }
    // If the source limit forced out a clear, its old snapshot can no longer
    // be checked per id. Keep that snapshot from resurrecting the cleared alarm.
    if (worst === Infinity)
      this.#pathWideAt = Math.max(
        this.#pathWideAt,
        this.#entries.get(remove)?.receivedAt ?? -Infinity,
      );
    this.#entries.delete(remove);
  }

  #active(fallback: Value): Value {
    let best = Infinity;
    let selected = fallback;
    for (const { value } of this.#entries.values()) {
      const rank = priority(value);
      if (rank !== Infinity && rank <= best) {
        selected = value;
        best = rank;
      }
    }
    return selected;
  }

  stream(value: Value, receivedAt: number): Value {
    const id = notificationId(value);
    // Legacy null clears and id-less values are path-wide.
    if (!id) {
      this.#pathWideAt = receivedAt;
      this.#entries.clear();
      return value;
    }
    this.#put(id, value, receivedAt);
    return this.#active(value);
  }

  // A path-wide clear supersedes every id in an older snapshot, even if a new
  // identified producer has since raised on the same path.
  supersedes(epoch: number): boolean {
    return this.#pathWideAt >= epoch;
  }

  // Recovery needs every mark, including the location of a quiet incident when the
  // audible one has no position. The selected value is always first.
  raised(primary: Value): Value[] {
    const result = [primary];
    const selectedId = notificationId(primary);
    for (const [id, { value }] of this.#entries) {
      if (id !== selectedId && isRaisedNotificationValue(value)) result.push(value);
    }
    return result;
  }

  snapshot(values: readonly Value[], epoch: number): Value {
    // A concurrent update to one id must neither resurrect its stale snapshot value
    // nor block restoration of a different producer on the same path.
    for (const [id, entry] of this.#entries) {
      if (entry.receivedAt < epoch) this.#entries.delete(id);
    }
    for (const value of values) {
      const id = notificationId(value);
      if (!id) return this.#active(value);
      if (!this.#entries.has(id)) this.#put(id, value, -Infinity);
    }
    return this.#active(null);
  }
}
