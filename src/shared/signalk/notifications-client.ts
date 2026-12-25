import { isRecord, isUnsafeProviderKey } from '$shared/lib';
import {
  asKeyedObject,
  cleanResourceId,
  deleteResource,
  fetchAuthedJsonOutcome,
  jsonOr,
  sendJson,
} from './resource';
import {
  isRaisedNotificationValue,
  NOTIFICATIONS_PREFIX,
  type NotificationState,
  notificationState,
} from './types';

// Thin client for the server's v2 Notifications API (signalk-server src/api/notifications).
// Raising returns a server-assigned uuid notification id; silence, acknowledge, update, and
// clear all address that id (the routes uuid-validate it, so there is no path-addressed form).
// Every call degrades to a bounded failure result and never throws.
const NOTIFICATIONS_API = '/signalk/v2/api/notifications';

export interface RaiseNotificationOptions {
  state: NotificationState;
  message: string;
  // Path to file the notification under, in either the canonical 'notifications.'-prefixed form or
  // the bare form; postNotification strips the prefix the wire format re-adds. Defaults to
  // notifications.{id} when omitted.
  path?: string;
  // Append the assigned id to the path, so repeated raises do not collide.
  idInPath?: boolean;
  includePosition?: boolean;
  includeCreatedAt?: boolean;
  data?: Record<string, unknown>;
}

export interface UpdateNotificationOptions {
  state?: NotificationState;
  message?: string;
  data?: Record<string, unknown>;
}

function postJson(
  url: string,
  token: string | undefined,
  body?: unknown,
): Promise<Response | undefined> {
  return sendJson(url, token, 'POST', body);
}

async function idFrom(response: Response | undefined): Promise<string | undefined> {
  if (!response?.ok) return undefined;
  const body = await jsonOr<unknown>(response, undefined);
  return isRecord(body) ? cleanResourceId(body.id) : undefined;
}

// Raise a new notification; the response carries the assigned id the caller needs for every
// follow-up (update, silence, acknowledge, clear).
export async function postNotification(
  base: string,
  token: string | undefined,
  options: RaiseNotificationOptions,
): Promise<string | undefined> {
  // The v2 raise wants the bare path; the server re-adds the 'notifications.' prefix when filing.
  // Normalizing here keeps the wire quirk out of every caller, so they pass the canonical path.
  const body = options.path?.startsWith(NOTIFICATIONS_PREFIX)
    ? { ...options, path: options.path.slice(NOTIFICATIONS_PREFIX.length) }
    : options;
  return idFrom(await postJson(`${base}${NOTIFICATIONS_API}`, token, body));
}

// The three ways an update lands: applied; the server no longer knows the id (a restart reaped
// it, so a fresh raise is right); or the transport failed (a fresh raise would also fail, and
// could orphan a still-raised duplicate once the link returns).
export type UpdateNotificationResult = 'updated' | 'missing' | 'failed';
export type NotificationActionResult = 'completed' | 'unsupported' | 'failed';

function notificationActionResult(response: Response | undefined): NotificationActionResult {
  if (!response) return 'failed';
  if (response.ok) return 'completed';
  return response.status === 501 ? 'unsupported' : 'failed';
}

function notificationUrl(base: string, id: string): string | undefined {
  const safeId = cleanResourceId(id);
  return safeId ? `${base}${NOTIFICATIONS_API}/${encodeURIComponent(safeId)}` : undefined;
}

// Update a raised notification in place (state, message, or data). A state change resets the
// server-side silenced and acknowledged flags.
export async function updateNotification(
  base: string,
  token: string | undefined,
  id: string,
  options: UpdateNotificationOptions,
): Promise<UpdateNotificationResult> {
  const url = notificationUrl(base, id);
  if (!url) return 'failed';
  const response = await sendJson(url, token, 'PUT', options);
  if (!response) return 'failed';
  if (response.ok) return 'updated';
  // The manager also uses 400 for invalid payloads. Only an explicitly missing id
  // warrants another raise, or the original alarm could be left active alongside it.
  if (response.status !== 400) return 'failed';
  const body = await jsonOr<unknown>(response, undefined);
  return isRecord(body) && body.message === 'Notification not found!' ? 'missing' : 'failed';
}

// Clear a notification: the server sets its state to normal and emits the final delta
// (DELETE removes nothing immediately; a cleaner reaps normal-state entries later).
export async function resolveNotification(
  base: string,
  token: string | undefined,
  id: string,
): Promise<boolean> {
  const url = notificationUrl(base, id);
  return url ? deleteResource(url, token) : false;
}

export async function silenceNotification(
  base: string,
  token: string | undefined,
  id: string,
): Promise<NotificationActionResult> {
  const url = notificationUrl(base, id);
  if (!url) return 'failed';
  const response = await postJson(`${url}/silence`, token);
  return notificationActionResult(response);
}

export async function acknowledgeNotification(
  base: string,
  token: string | undefined,
  id: string,
): Promise<NotificationActionResult> {
  const url = notificationUrl(base, id);
  if (!url) return 'failed';
  const response = await postJson(`${url}/acknowledge`, token);
  return notificationActionResult(response);
}

// The bulk routes: one POST acts on every notification the server manages, so an alarm flood is
// one tap instead of a round-trip per alarm. Same outcome grammar as the per-id actions.
export async function silenceAllNotifications(
  base: string,
  token: string | undefined,
): Promise<NotificationActionResult> {
  const response = await postJson(`${base}${NOTIFICATIONS_API}/silenceAll`, token);
  return notificationActionResult(response);
}

export async function acknowledgeAllNotifications(
  base: string,
  token: string | undefined,
): Promise<NotificationActionResult> {
  const response = await postJson(`${base}${NOTIFICATIONS_API}/acknowledgeAll`, token);
  return notificationActionResult(response);
}

// The v1 REST snapshot of the self notifications tree, for reconciling the store's mirror after a
// reconnect. Bounds on the walk keep a hostile or broken tree from recursing or collecting without
// limit; both sit comfortably above any well-formed server.
const NOTIFICATIONS_SNAPSHOT_PATH = '/signalk/v1/api/vessels/self/notifications';
const MAX_SNAPSHOT_DEPTH = 12;
const MAX_SNAPSHOT_PATHS = 5_000;

const MODEL_KEYS = new Set(['value', 'values', 'meta', '$source', 'timestamp']);

// A missing self branch means the server has no alarms. A partial or malformed snapshot
// cannot establish that a previously raised condition cleared.
export async function fetchRaisedNotificationsTree(
  base: string,
  token: string | undefined,
): Promise<ReadonlyMap<string, Record<string, unknown>> | undefined> {
  const outcome = await fetchAuthedJsonOutcome<unknown>(
    `${base}${NOTIFICATIONS_SNAPSHOT_PATH}`,
    token,
  );
  if (outcome.state === 'failed') return undefined;
  const entries = new Map<string, Record<string, unknown>>();
  if (outcome.state === 'not-found') return entries;
  return collectRaised(outcome.value, 'notifications', entries, 0) ? entries : undefined;
}

// A full-model leaf can parent more notifications, for example notifications.mob and
// notifications.mob.<id>. Skip only the node's own fields while walking its children.
function collectRaised(
  node: unknown,
  path: string,
  out: Map<string, Record<string, unknown>>,
  depth: number,
): boolean {
  if (!isRecord(node) || depth > MAX_SNAPSHOT_DEPTH || path.length > 512) return false;
  if (Object.hasOwn(node, 'value') && node.value !== null) {
    if (!depth || !isRecord(node.value) || !notificationState(node.value)) return false;
    if (isRaisedNotificationValue(node.value)) out.set(path, node.value);
    if (out.size >= MAX_SNAPSHOT_PATHS) return false;
  }
  for (const [key, child] of Object.entries(node)) {
    if (MODEL_KEYS.has(key) || isUnsafeProviderKey(key) || key.includes('.')) continue;
    if (!collectRaised(child, `${path}.${key}`, out, depth + 1)) return false;
  }
  return true;
}

// The v2 id-keyed active-notification list (GET /signalk/v2/api/notifications), reshaped to the
// mirror's path-keyed form with each list key injected as the value's id: the silence,
// acknowledge, and clear routes address that id, and the entry's value omits it, so a reconcile
// fed from this list is what keeps a restored alarm actionable. Only self entries are taken (an
// API-raised alarm carries an empty context; a delta-parsed one carries the full vessel urn),
// since another vessel's alarm must never enter the self mirror. Undefined means the fetch
// failed or the server predates the v2 API, and the caller falls back to the v1 tree.
export async function fetchRaisedNotificationsById(
  base: string,
  token: string | undefined,
  self: string | undefined | (() => string | undefined),
): Promise<ReadonlyMap<string, Record<string, unknown> | Record<string, unknown>[]> | undefined> {
  const outcome = await fetchAuthedJsonOutcome<unknown>(`${base}${NOTIFICATIONS_API}`, token);
  if (outcome.state !== 'ok') return undefined;
  // Hello can arrive during the first list request. Resolve the current vessel only
  // after the response, before considering a fallback to the v1 tree.
  const selfContext = typeof self === 'function' ? self() : self;
  const keyed = asKeyedObject(outcome.value);
  if (!keyed) return undefined;
  const entries = new Map<string, Record<string, unknown> | Record<string, unknown>[]>();
  let count = 0;
  for (const [id, entry] of Object.entries(keyed)) {
    if (!isRecord(entry)) return undefined;
    const context = entry.context;
    // The open event can precede hello. With no own-vessel context yet, the v1 self tree
    // is the only reliable way to identify alarms filed under a vessel URN.
    if (selfContext === undefined && context && context !== 'vessels.self') return undefined;
    const selfOwned =
      context === '' ||
      context === undefined ||
      context === 'vessels.self' ||
      (selfContext !== undefined && context === selfContext);
    if (!selfOwned) continue;
    const path = entry.path;
    if (typeof path !== 'string' || !path.startsWith(NOTIFICATIONS_PREFIX)) continue;
    // The same hygiene the v1 walk applies per segment, plus the entity's whole-path bound.
    if (path.length > 512 || path.split('.').some((segment) => isUnsafeProviderKey(segment)))
      continue;
    if (entry.value === null) continue;
    if (!isRecord(entry.value) || !notificationState(entry.value)) return undefined;
    if (!isRaisedNotificationValue(entry.value)) continue;
    // With core management disabled the server keys an id-less entry by path.
    const value = id === path ? entry.value : { ...entry.value, id };
    // Preserve all producers so a clear of the most urgent one reveals the next.
    if (++count >= MAX_SNAPSHOT_PATHS) return undefined;
    const previous = entries.get(path);
    if (Array.isArray(previous)) previous.push(value);
    else entries.set(path, previous ? [previous, value] : value);
  }
  return entries;
}
