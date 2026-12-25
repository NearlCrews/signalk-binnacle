import type { OwnVessel } from '$entities/vessel';
import { isLatLon, type LatLon } from '$shared/geo';
import { hasControlCharacters, isFiniteNumber, isRecord, type ReactiveClock } from '$shared/lib';
import { haversineMeters, rhumbBearingRad } from '$shared/nav';
import { binnacleStorageKey } from '$shared/persistence';
import { exactShapeCodec, PersistedValue, type StorageLike } from '$shared/settings';
import {
  isAcknowledgedNotification,
  isSoundingNotification,
  notificationWantsSound,
  type SignalKStore,
  SK_PATHS,
} from '$shared/signalk';

const MAX_REMOTE_NOTIFICATIONS = 500;
const MAX_NOTIFICATION_ID_LENGTH = 512;

// The mark this station made: where and when the person went in. Persisted so a reload during a
// recovery cannot lose the spot. The position is optional: an MOB without a fix is still an MOB
// (the boat-wide alarm, the elapsed clock, and the crew mobilization carry value with no datum).
export interface MobMark {
  position?: LatLon;
  epochMs: number;
}

function validMark(value: unknown): MobMark | null {
  if (!isRecord(value)) return null;
  if (!isFiniteNumber(value.epochMs) || value.epochMs < 0 || value.epochMs > 8.64e15) return null;
  if (value.position !== undefined && !isLatLon(value.position)) return null;
  // Rebuilt as a clean literal: returning the raw localStorage object would re-persist any unknown
  // extra properties forever (the same hazard anchor's validLocal guards against).
  return {
    position:
      value.position === undefined
        ? undefined
        : { latitude: value.position.latitude, longitude: value.position.longitude },
    epochMs: value.epochMs,
  };
}

function isExactMobShape(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const positionExact =
    value.position === undefined ||
    (isRecord(value.position) && Object.keys(value.position).length === 2);
  const expectedKeys = value.position === undefined ? 1 : 2;
  return Object.keys(value).length === expectedKeys && positionExact;
}

interface RemoteMobValue {
  state?: unknown;
  position?: unknown;
  id?: unknown;
  createdAt?: unknown;
  status?: unknown;
}

function remoteKey(path: string, value: RemoteMobValue): string {
  return typeof value.id === 'string' ? `${path}\u0000${value.id}` : path;
}

// Whether a streamed alarm is this mark: the press time and position are immutable, so they
// identify it.
function carriesMark(value: RemoteMobValue, mark: MobMark): boolean {
  if (value.createdAt !== new Date(mark.epochMs).toISOString()) return false;
  return mark.position === undefined
    ? value.position === undefined
    : isLatLon(value.position) &&
        value.position.latitude === mark.position.latitude &&
        value.position.longitude === mark.position.longitude;
}

const mobMarkCodec = exactShapeCodec(validMark, isExactMobShape);

// Man-overboard state. A local trigger marks the vessel position and persists it; the stream's
// notifications.mob is also reflected, so an MOB raised by another station (a crew phone) raises
// the strip here, with its mark when the notification carries a position. Cancel clears only the
// local mark; a remote alarm clears when its station publishes normal.
export class MobStore {
  #store: SignalKStore;
  #vessel: OwnVessel;
  #clock: ReactiveClock | undefined;
  #persisted: PersistedValue<MobMark | null>;
  #local = $state<MobMark | null>(null);
  #localAcknowledged = $state(false);
  #remoteAcknowledgedActivations = $state<Record<string, number>>({});

  constructor(
    store: SignalKStore,
    vessel: OwnVessel,
    clock?: ReactiveClock,
    storage?: StorageLike,
  ) {
    this.#store = store;
    this.#vessel = vessel;
    this.#clock = clock;
    this.#persisted = new PersistedValue<MobMark | null>(
      binnacleStorageKey('mob'),
      null,
      storage,
      mobMarkCodec,
    );
    this.#local = validMark(this.#persisted.value);
    // Pre-create the legacy broad cell. v2 MOB notifications append their UUID to this path and are
    // discovered through the store's reactive notification mirror below.
    store.ensureCells([SK_PATHS.mobNotification]);
  }

  #remoteNotifications = $derived.by<
    Array<{ path: string; value: RemoteMobValue; activation: number }>
  >(() => {
    void this.#store.notificationsVersion;
    const notifications = [];
    const prefix = `${SK_PATHS.mobNotification}.`;
    for (const [path, raw] of this.#store.notifications) {
      if ((path !== SK_PATHS.mobNotification && !path.startsWith(prefix)) || !isRecord(raw))
        continue;
      const cell = this.#store.cell(path);
      void cell.notificationSourcesRevision;
      for (const value of cell.notificationSources?.raised(raw) ?? [raw]) {
        if (!isRecord(value) || !isSoundingNotification(value)) continue;
        notifications.push({ path, value, activation: cell.activation });
        if (notifications.length === MAX_REMOTE_NOTIFICATIONS) return notifications;
      }
    }
    return notifications;
  });

  #remoteActive = $derived(this.#remoteNotifications.length > 0);

  #remotePosition = $derived.by<LatLon | undefined>(() => {
    if (!this.#remoteActive) return undefined;
    for (const notification of this.#remoteNotifications) {
      if (isLatLon(notification.value.position)) return notification.value.position;
    }
    return undefined;
  });

  get active(): boolean {
    return this.#local !== null || this.#remoteActive;
  }

  // A sounding notifications.mob entry is on the stream (this station's own echo included), so the
  // boat-wide raise is known to have reached the server; false means it may have been lost.
  get remoteActive(): boolean {
    return this.#remoteActive;
  }

  confirmsMark(mark: MobMark): boolean {
    return this.#remoteNotifications.some(({ value }) => carriesMark(value, mark));
  }

  // Whether this station holds a mark of its own, including one restored after a reload.
  get hasLocalMark(): boolean {
    return this.#local !== null;
  }

  get actionContext(): string {
    return JSON.stringify([
      this.#local,
      this.#remoteNotifications.map(({ path, activation, value }) => [
        path,
        activation,
        value.id,
        value.position,
        value.createdAt,
        isRecord(value.status) && value.status.canClear === true,
      ]),
    ]);
  }

  // The mark to render and steer to: this station's own, or the remote one when carried.
  get position(): LatLon | undefined {
    return this.#local ? this.#local.position : this.#remotePosition;
  }

  // A remote mark can carry the same immutable press time as the originating station.
  get markEpochMs(): number | undefined {
    if (this.#local) return this.#local.epochMs;
    const notification =
      this.#remoteNotifications.find(({ value }) => isLatLon(value.position)) ??
      this.#remoteNotifications[0];
    const createdAt = notification?.value.createdAt;
    if (typeof createdAt !== 'string' || createdAt.length > 128 || !/T\d/.test(createdAt))
      return undefined;
    const epoch = Date.parse(createdAt);
    return Number.isFinite(epoch) &&
      epoch >= 0 &&
      (!this.#clock || epoch <= this.#clock.now + 60_000)
      ? epoch
      : undefined;
  }

  // No elapsed claim when the originating station did not supply a usable mark time.
  get elapsedSeconds(): number | undefined {
    const epoch = this.markEpochMs;
    if (!this.#clock || epoch === undefined) return undefined;
    return Math.max(0, (this.#clock.now - epoch) / 1000);
  }

  // Live bearing (radians true) and range (meters) from the boat back to the mark. A stale fix
  // yields undefined rather than frozen guidance: dashes are honest during a GPS dropout, a
  // bearing from where the boat was a minute ago is not. Matches the footer's SOG and COG.
  #guidanceFix = $derived.by<{ mark: LatLon; boat: LatLon } | undefined>(() => {
    const mark = this.position;
    const boat = this.#vessel.position;
    if (!mark || !boat || this.#vessel.positionStale) return undefined;
    return { mark, boat };
  });

  #bearing = $derived.by<number | undefined>(() => {
    const fix = this.#guidanceFix;
    if (!fix) return undefined;
    return rhumbBearingRad(fix.boat, fix.mark);
  });

  #distance = $derived.by<number | undefined>(() => {
    const fix = this.#guidanceFix;
    if (!fix) return undefined;
    return haversineMeters(
      fix.boat.latitude,
      fix.boat.longitude,
      fix.mark.latitude,
      fix.mark.longitude,
    );
  });

  get bearingRad(): number | undefined {
    return this.#bearing;
  }

  get distanceMeters(): number | undefined {
    return this.#distance;
  }

  // Acknowledged here, or through the server at another station.
  get acknowledged(): boolean {
    return this.#handled(isAcknowledgedNotification);
  }

  // True while the alarm should make no sound here: acknowledged, or silenced at another station.
  // The strip stays up either way.
  get quieted(): boolean {
    return this.#handled((value) => !notificationWantsSound(value));
  }

  // Whether every mark raising this alarm has been dealt with, on this display or, by the given
  // reading of its streamed value, elsewhere. This station's own mark is dealt with elsewhere only
  // through its own echo, never through another station's alarm.
  #handled(elsewhere: (value: RemoteMobValue) => boolean): boolean {
    const local = this.#local;
    if (!local && !this.#remoteActive) return false;
    const localHandled =
      !local ||
      this.#localAcknowledged ||
      this.#remoteNotifications.some(({ value }) => carriesMark(value, local) && elsewhere(value));
    return (
      localHandled &&
      this.#remoteNotifications.every(
        ({ path, activation, value }) =>
          this.#remoteAcknowledgedActivations[remoteKey(path, value)] === activation ||
          (local !== null && this.#localAcknowledged && carriesMark(value, local)) ||
          elsewhere(value),
      )
    );
  }

  // The ids of the alarms other stations raised. This station's own is cleared by publishing.
  get remoteNotificationIds(): string[] {
    const ids = new Set<string>();
    const local = this.#local;
    for (const { value } of this.#remoteNotifications) {
      if (typeof value.id !== 'string' || (local && carriesMark(value, local))) continue;
      const id = value.id;
      if (
        !id ||
        id.trim() !== id ||
        id.length > MAX_NOTIFICATION_ID_LENGTH ||
        hasControlCharacters(id)
      ) {
        continue;
      }
      ids.add(id);
    }
    return [...ids];
  }

  canClearRemote(id: string): boolean {
    return this.#remoteNotifications.some(
      ({ value }) => value.id === id && isRecord(value.status) && value.status.canClear === true,
    );
  }

  // A confirmation must never substitute a GPS fix acquired after the press.
  capturePress(): MobMark {
    return this.capture() ?? { epochMs: this.#clock?.now ?? Date.now() };
  }

  // Snapshot the boat position and time WITHOUT committing anything: the press-time capture that
  // the confirm dialog later hands back to trigger(). Undefined without a fix.
  // The snapshot is a plain object: the store cell value is a Svelte reactive proxy, and a proxy
  // cannot be structured-cloned into the stream worker when the mark is published (postMessage
  // throws DataCloneError and the boat-wide alarm silently never goes out).
  capture(): MobMark | undefined {
    const boat = this.#vessel.position;
    if (!boat || this.#vessel.positionStale) return undefined;
    return {
      position: { latitude: boat.latitude, longitude: boat.longitude },
      epochMs: this.#clock?.now ?? Date.now(),
    };
  }

  // How old a capture is on the store's clock, so the confirm flow judges reuse freshness against
  // the same time source that stamped the mark. Undefined without a clock (treat as stale).
  captureAgeMs(mark: MobMark): number | undefined {
    if (!this.#clock) return undefined;
    return Math.max(0, this.#clock.now - mark.epochMs);
  }

  // Mark man overboard. The confirm flow passes the press-time capture so the seconds spent
  // confirming cannot carry the mark away from the person; with no capture (no fix at press or
  // since), the alarm still raises, position-less.
  trigger(mark?: MobMark): MobMark {
    const candidate = mark ?? this.capturePress();
    const committed = validMark(candidate);
    if (!committed) throw new TypeError('Invalid man-overboard mark.');
    this.#localAcknowledged = false;
    this.#setLocal(committed);
    return committed;
  }

  // Clear the local mark (recovery complete, or an accidental tap).
  cancel(): void {
    this.#localAcknowledged = false;
    this.#setLocal(null);
  }

  // Silence the tone; the strip and mark stay until canceled.
  acknowledge(): void {
    if (this.#local) this.#localAcknowledged = true;
    if (this.#remoteActive) {
      this.#remoteAcknowledgedActivations = Object.fromEntries(
        this.#remoteNotifications.map(({ path, value, activation }) => [
          remoteKey(path, value),
          activation,
        ]),
      );
    }
  }

  #setLocal(next: MobMark | null): void {
    this.#persisted.set(next);
    this.#local = next;
  }
}
