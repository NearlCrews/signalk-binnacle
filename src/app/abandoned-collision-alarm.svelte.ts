import type { CollisionAssessment } from '$entities/collision';
import type { NotificationsStore } from '$entities/notifications';
import { isSharedDangerMessage, NOTIFICATION_PATH } from '$features/lookout';
import { resolveNotification } from '$shared/signalk';

// A display that still stands behind a danger refreshes its message as the TCPA counts down, so a
// message unchanged for this long has nobody behind it. The wait also covers the slowest AIS position
// interval, so a page that just loaded has heard the traffic before it judges.
const WATCH_TICK_MS = 30_000;
const WATCH_TICKS = 6;
// A hidden page still ticks about once a minute. A longer gap means the page was suspended.
const SUSPENDED_GAP_MS = 90_000;

interface AbandonedCollisionAlarmDeps {
  origin: string;
  token: () => string | undefined;
  notificationsApi: () => boolean;
  writeBlocked: () => boolean;
  // The stream is open and the own position is fresh, so an empty assessment means something.
  lookoutLive: () => boolean;
  collision: CollisionAssessment;
  notificationsStore: NotificationsStore;
}

// The server keeps a REST alarm until something clears it, so one raised by a page that then closed,
// reloaded, or was suspended stays up for the whole boat. Any open display ends it, including one
// whose own clear the server refused. The id is never adopted instead: the server keeps an
// acknowledgment across a same-state update, which would leave a new danger silent. Must be called
// during effect setup.
export function watchAbandonedCollisionAlarm(deps: AbandonedCollisionAlarmDeps): void {
  // Each id and message is ended once, so a display that disagrees can raise it again and keep it.
  const ended = new Set<string>();

  const candidate = $derived.by(() => {
    if (!deps.notificationsApi() || deps.writeBlocked() || !deps.lookoutLive()) return undefined;
    // Ending another display's alarm takes more than seeing no danger: a warning may be the same
    // vessel against other limits, and an unassessed vessel may be the danger itself. The true
    // assessment, since alarmAssessment reads clear while this display's alarm is off.
    const { contacts, unassessed } = deps.collision.assessment;
    if (contacts.length > 0 || unassessed.length > 0) return undefined;
    return deps.notificationsStore
      .list()
      .find(
        ({ path, canClear, message }) =>
          path === NOTIFICATION_PATH && canClear === true && isSharedDangerMessage(message),
      );
  });
  // Primitives, so an unrelated notification that rebuilds the list does not restart the watch.
  const id = $derived(candidate?.id);
  const message = $derived(candidate?.message);

  $effect(() => {
    const watched = id;
    const key = `${id}|${message}`;
    if (!watched || ended.has(key)) return;
    let ticks = 0;
    let lastTick = Date.now();
    const timer = setInterval(() => {
      // An overdue tick fires the moment a suspended page wakes, on data from before it slept.
      const now = Date.now();
      ticks = now - lastTick > SUSPENDED_GAP_MS ? 0 : ticks + 1;
      lastTick = now;
      if (ticks < WATCH_TICKS) return;
      ticks = 0;
      void resolveNotification(deps.origin, deps.token(), watched).then((resolved) => {
        if (!resolved) return;
        ended.add(key);
        clearInterval(timer);
      });
    }, WATCH_TICK_MS);
    return () => clearInterval(timer);
  });
}
