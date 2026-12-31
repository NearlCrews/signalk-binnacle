import type { CollisionAssessment } from '$entities/collision';
import type { NotificationsStore } from '$entities/notifications';
import { isCollisionDangerMessage, NOTIFICATION_PATH } from '$features/lookout';
import { resolveNotification } from '$shared/signalk';

// A display that still stands behind a danger refreshes its message as the TCPA counts down, so a
// message unchanged for this long has nobody behind it. The wait also covers the slowest AIS position
// interval, so a page that just loaded has heard the traffic before it judges.
const WATCH_TICK_MS = 30_000;
const WATCH_TICKS = 6;

interface AbandonedCollisionAlarmDeps {
  origin: string;
  token: () => string | undefined;
  notificationsApi: () => boolean;
  writeBlocked: () => boolean;
  // The stream is open and the own position is fresh, so an assessment without danger means something.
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
  // Each id is ended once. A display that disagrees raises the same id again, and keeps it.
  const ended = new Set<string>();

  const candidate = $derived.by(() => {
    if (!deps.notificationsApi() || deps.writeBlocked() || !deps.lookoutLive()) return undefined;
    // The true assessment, since alarmAssessment reads clear while this display's alarm is off.
    if (deps.collision.assessment.worst === 'danger') return undefined;
    return deps.notificationsStore
      .list()
      .find(
        ({ path, canClear, message }) =>
          path === NOTIFICATION_PATH && canClear === true && isCollisionDangerMessage(message),
      );
  });
  // Primitives, so an unrelated notification that rebuilds the list does not restart the watch.
  const id = $derived(candidate?.id);
  const message = $derived(candidate?.message);

  $effect(() => {
    void message;
    const watched = id;
    if (!watched || ended.has(watched)) return;
    // Ticks, not one long timeout: a suspended page fires a due timeout the moment it wakes, on data
    // from before it slept, while an interval counts only the time this page was really watching.
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
      if (ticks < WATCH_TICKS) return;
      ticks = 0;
      ended.add(watched);
      void resolveNotification(deps.origin, deps.token(), watched).then((resolved) => {
        if (resolved) clearInterval(timer);
        else ended.delete(watched);
      });
    }, WATCH_TICK_MS);
    return () => clearInterval(timer);
  });
}
