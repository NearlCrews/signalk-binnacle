import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectBearerAuth, stubFetch } from '$shared/testing';
import {
  acknowledgeAllNotifications,
  acknowledgeNotification,
  fetchRaisedNotificationsById,
  fetchRaisedNotificationsTree,
  postNotification,
  resolveNotification,
  silenceAllNotifications,
  silenceNotification,
  updateNotification,
} from './notifications-client';

const BASE = 'https://boat.example';
const API = `${BASE}/signalk/v2/api/notifications`;
const ID = '6e6f7469-6669-4361-9469-6f6e49644142';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('postNotification', () => {
  it('raises via POST and returns the assigned id', async () => {
    const mock = stubFetch({
      ok: true,
      body: { state: 'COMPLETED', statusCode: 200, message: 'OK', id: ID },
    });
    const options = { state: 'alarm', message: 'Shallow water', path: 'navigation.depth' } as const;
    await expect(postNotification(BASE, 'tok', options)).resolves.toBe(ID);
    const [url, init] = mock.mock.calls[0];
    expect(url).toBe(API);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual(options);
    expectBearerAuth(init, 'tok');
  });

  it('strips the notifications prefix off a canonical path before the raise', async () => {
    // Callers pass the one canonical 'notifications.'-prefixed path; the wire format wants the
    // bare form the server re-prefixes, and the client owns that quirk.
    const mock = stubFetch({
      ok: true,
      body: { state: 'COMPLETED', statusCode: 200, message: 'OK', id: ID },
    });
    await postNotification(BASE, 'tok', {
      state: 'alarm',
      message: 'Collision risk',
      path: 'notifications.navigation.collision',
    });
    const [, init] = mock.mock.calls[0];
    expect(JSON.parse(init?.body as string).path).toBe('navigation.collision');
  });

  it('returns undefined when the server rejects the raise', async () => {
    stubFetch({ ok: false, body: { state: 'FAILED', statusCode: 400 } });
    await expect(
      postNotification(BASE, undefined, { state: 'alarm', message: 'x' }),
    ).resolves.toBeUndefined();
  });

  it('returns undefined on a transport failure instead of throwing', async () => {
    stubFetch('reject');
    await expect(
      postNotification(BASE, undefined, { state: 'alarm', message: 'x' }),
    ).resolves.toBeUndefined();
  });

  it('degrades on a null or malformed successful raise body', async () => {
    for (const body of [null, { id: '..' }]) {
      stubFetch({ ok: true, body });
      await expect(
        postNotification(BASE, undefined, { state: 'alarm', message: 'x' }),
      ).resolves.toBeUndefined();
    }
  });

  it('reports an unparseable 200 raise body as missing rather than throwing', async () => {
    // A 200 whose body fails to parse must degrade to "no id", not reject the publish.
    stubFetch({ ok: true, rejectJson: true });
    await expect(
      postNotification(BASE, undefined, { state: 'alarm', message: 'x' }),
    ).resolves.toBeUndefined();
  });
});

describe('updateNotification', () => {
  it('updates in place via PUT on the id', async () => {
    const mock = stubFetch({ ok: true });
    await expect(updateNotification(BASE, 'tok', ID, { state: 'warn' })).resolves.toBe('updated');
    const [url, init] = mock.mock.calls[0];
    expect(url).toBe(`${API}/${ID}`);
    expect(init?.method).toBe('PUT');
    expect(JSON.parse(init?.body as string)).toEqual({ state: 'warn' });
  });

  it('reports an unknown id as missing so the caller can re-raise', async () => {
    stubFetch({ ok: false, status: 400, body: { message: 'Notification not found!' } });
    await expect(updateNotification(BASE, 'tok', ID, { state: 'warn' })).resolves.toBe('missing');
  });

  it('does not re-raise after a validation failure on an existing alarm', async () => {
    stubFetch({ ok: false, status: 400, body: { message: 'Invalid state' } });
    await expect(updateNotification(BASE, 'tok', ID, { state: 'warn' })).resolves.toBe('failed');
  });

  it('reports server and transport failures as failed', async () => {
    stubFetch({ ok: false, status: 500 });
    await expect(updateNotification(BASE, 'tok', ID, { state: 'warn' })).resolves.toBe('failed');
    stubFetch('reject');
    await expect(updateNotification(BASE, 'tok', ID, { state: 'warn' })).resolves.toBe('failed');
  });

  it('reports an auth refusal as failed, not missing, so the id is kept', async () => {
    stubFetch({ ok: false, status: 403 });
    await expect(updateNotification(BASE, 'tok', ID, { state: 'warn' })).resolves.toBe('failed');
    stubFetch({ ok: false, status: 401 });
    await expect(updateNotification(BASE, 'tok', ID, { state: 'warn' })).resolves.toBe('failed');
  });
});

describe('resolveNotification', () => {
  it('clears via DELETE on the id', async () => {
    const mock = stubFetch({ ok: true });
    await expect(resolveNotification(BASE, undefined, ID)).resolves.toBe(true);
    const [url, init] = mock.mock.calls[0];
    expect(url).toBe(`${API}/${ID}`);
    expect(init?.method).toBe('DELETE');
  });

  it('returns false on failure', async () => {
    stubFetch({ ok: false });
    await expect(resolveNotification(BASE, undefined, ID)).resolves.toBe(false);
  });
});

describe('silence and acknowledge', () => {
  it('keeps a supplied id within one URL segment and rejects dot segments before writing', async () => {
    const mock = stubFetch({ ok: true });
    await silenceNotification(BASE, 'tok', 'alert/1?x');
    expect(mock.mock.calls[0]?.[0]).toBe(`${API}/alert%2F1%3Fx/silence`);
    expect(await updateNotification(BASE, 'tok', '..', { state: 'warn' })).toBe('failed');
    expect(await silenceNotification(BASE, 'tok', '.')).toBe('failed');
    expect(await acknowledgeNotification(BASE, 'tok', '..')).toBe('failed');
    expect(await resolveNotification(BASE, 'tok', '..')).toBe(false);
    expect(mock).toHaveBeenCalledOnce();
  });

  it('posts to the per-id action routes', async () => {
    const mock = stubFetch({ ok: true });
    await expect(silenceNotification(BASE, 'tok', ID)).resolves.toBe('completed');
    await expect(acknowledgeNotification(BASE, 'tok', ID)).resolves.toBe('completed');
    const urls = mock.mock.calls.map((call) => call[0]);
    expect(urls).toEqual([`${API}/${ID}/silence`, `${API}/${ID}/acknowledge`]);
    expect(mock.mock.calls.every((call) => call[1]?.method === 'POST')).toBe(true);
  });

  it('reports a transport failure instead of throwing', async () => {
    stubFetch('reject');
    await expect(silenceNotification(BASE, undefined, ID)).resolves.toBe('failed');
    await expect(acknowledgeNotification(BASE, undefined, ID)).resolves.toBe('failed');
  });

  it('reports an access refusal as a failure', async () => {
    stubFetch({ ok: false, status: 403 });
    await expect(silenceNotification(BASE, 'tok', ID)).resolves.toBe('failed');
    await expect(acknowledgeNotification(BASE, 'tok', ID)).resolves.toBe('failed');
  });

  it('reports disabled server-side notification management as unsupported', async () => {
    stubFetch({ ok: false, status: 501 });
    await expect(silenceNotification(BASE, 'tok', ID)).resolves.toBe('unsupported');
    await expect(acknowledgeNotification(BASE, 'tok', ID)).resolves.toBe('unsupported');
  });
});

describe('silence all and acknowledge all', () => {
  it('posts to the bulk action routes', async () => {
    const mock = stubFetch({ ok: true });
    await expect(silenceAllNotifications(BASE, 'tok')).resolves.toBe('completed');
    await expect(acknowledgeAllNotifications(BASE, 'tok')).resolves.toBe('completed');
    const urls = mock.mock.calls.map((call) => call[0]);
    expect(urls).toEqual([`${API}/silenceAll`, `${API}/acknowledgeAll`]);
    expect(mock.mock.calls.every((call) => call[1]?.method === 'POST')).toBe(true);
    expectBearerAuth(mock.mock.calls[0][1], 'tok');
  });

  it('reports a transport failure instead of throwing', async () => {
    stubFetch('reject');
    await expect(silenceAllNotifications(BASE, undefined)).resolves.toBe('failed');
    await expect(acknowledgeAllNotifications(BASE, undefined)).resolves.toBe('failed');
  });

  it('reports an access refusal as a failure', async () => {
    stubFetch({ ok: false, status: 403 });
    await expect(silenceAllNotifications(BASE, 'tok')).resolves.toBe('failed');
    await expect(acknowledgeAllNotifications(BASE, 'tok')).resolves.toBe('failed');
  });

  it('reports disabled server-side notification management as unsupported', async () => {
    stubFetch({ ok: false, status: 501 });
    await expect(silenceAllNotifications(BASE, 'tok')).resolves.toBe('unsupported');
    await expect(acknowledgeAllNotifications(BASE, 'tok')).resolves.toBe('unsupported');
  });
});

describe('fetchRaisedNotificationsTree', () => {
  it('flattens the v1 snapshot tree to raised, prefixed paths', async () => {
    const mock = stubFetch({
      ok: true,
      body: {
        navigation: {
          anchor: { value: { state: 'alarm', message: 'Dragging' } },
          closestApproach: { value: { state: 'normal' } },
        },
        mob: {
          value: { state: 'emergency', message: 'MOB' },
          timestamp: '2026-10-01T00:00:00Z',
          values: { ignored: { value: { state: 'warn' } } },
          child: { value: { state: 'emergency', message: 'Second MOB' } },
        },
        cleared: { value: null },
      },
    });
    const paths = await fetchRaisedNotificationsTree(BASE, 'tok');
    expect(paths).toEqual(
      new Map([
        ['notifications.navigation.anchor', { state: 'alarm', message: 'Dragging' }],
        ['notifications.mob', { state: 'emergency', message: 'MOB' }],
        ['notifications.mob.child', { state: 'emergency', message: 'Second MOB' }],
      ]),
    );
    const [url, init] = mock.mock.calls[0];
    expect(url).toBe(`${BASE}/signalk/v1/api/vessels/self/notifications`);
    expectBearerAuth(init, 'tok');
  });

  it('treats a missing notifications branch as a real empty set', async () => {
    stubFetch({ ok: false, status: 404 });
    await expect(fetchRaisedNotificationsTree(BASE, undefined)).resolves.toEqual(new Map());
  });

  it('returns undefined on transport and server failures, so the mirror stays untouched', async () => {
    stubFetch('reject');
    await expect(fetchRaisedNotificationsTree(BASE, undefined)).resolves.toBeUndefined();
    stubFetch({ ok: false, status: 500 });
    await expect(fetchRaisedNotificationsTree(BASE, undefined)).resolves.toBeUndefined();
  });

  it('rejects incomplete snapshots instead of clearing live alarms', async () => {
    const deep = Array.from({ length: 14 }).reduce<unknown>((child) => ({ child }), {
      value: { state: 'alarm' },
    });
    for (const body of [[], null, { error: 'server busy' }, deep]) {
      stubFetch({ ok: true, body });
      await expect(fetchRaisedNotificationsTree(BASE, undefined)).resolves.toBeUndefined();
    }
  });

  it('skips malformed segments that could not name a mirrored path', async () => {
    stubFetch({
      ok: true,
      body: {
        'bad.dotted': { value: { state: 'alarm' } },
        'bad\u0000control': { value: { state: 'alarm' } },
        good: { value: { state: 'warn' } },
      },
    });
    await expect(fetchRaisedNotificationsTree(BASE, undefined)).resolves.toEqual(
      new Map([['notifications.good', { state: 'warn' }]]),
    );
  });
});

describe('fetchRaisedNotificationsById', () => {
  const SELF = 'vessels.urn:mrn:signalk:uuid:aaaa';

  it('uses hello received while the initial list request was in flight', async () => {
    let self: string | undefined;
    stubFetch({
      ok: true,
      body: {
        a: { context: SELF, path: 'notifications.fire', value: { state: 'alarm' } },
        b: { context: SELF, path: 'notifications.fire', value: { state: 'emergency' } },
      },
    });
    const pending = fetchRaisedNotificationsById(BASE, undefined, () => self);
    self = SELF;
    expect((await pending)?.get('notifications.fire')).toEqual([
      { id: 'a', state: 'alarm' },
      { id: 'b', state: 'emergency' },
    ]);
  });

  it('reshapes the id-keyed list to mirror paths with the id injected into each value', async () => {
    const mock = stubFetch({
      ok: true,
      body: {
        [ID]: {
          context: '',
          path: 'notifications.navigation.anchor',
          value: { state: 'alarm', message: 'Dragging', status: { silenced: true } },
        },
        'other-id': {
          context: SELF,
          path: 'notifications.mob',
          value: { state: 'emergency', message: 'MOB' },
        },
      },
    });
    const entries = await fetchRaisedNotificationsById(BASE, 'tok', SELF);
    expect(entries?.get('notifications.navigation.anchor')).toEqual({
      state: 'alarm',
      message: 'Dragging',
      status: { silenced: true },
      id: ID,
    });
    expect(entries?.get('notifications.mob')).toEqual({
      state: 'emergency',
      message: 'MOB',
      id: 'other-id',
    });
    const [url, init] = mock.mock.calls[0];
    expect(url).toBe(API);
    expectBearerAuth(init, 'tok');
  });

  it('drops other vessels, cleared states, and paths that could not name a mirror entry', async () => {
    stubFetch({
      ok: true,
      body: {
        a: {
          context: 'vessels.urn:mrn:imo:mmsi:255805923',
          path: 'notifications.x',
          value: { state: 'alarm' },
        },
        b: { context: '', path: 'notifications.cleared', value: { state: 'normal' } },
        c: { context: '', path: 'unprefixed.path', value: { state: 'alarm' } },
        d: { context: '', path: 'notifications.bad\u0000segment', value: { state: 'alarm' } },
        e: { context: 'vessels.self', path: 'notifications.kept', value: { state: 'warn' } },
      },
    });
    const entries = await fetchRaisedNotificationsById(BASE, undefined, SELF);
    expect(entries && [...entries.keys()]).toEqual(['notifications.kept']);
  });

  it('falls back when it cannot identify a vessel before hello or a snapshot is malformed', async () => {
    for (const body of [
      { a: { context: SELF, path: 'notifications.mob', value: { state: 'emergency' } } },
      { error: 'server busy' },
    ]) {
      stubFetch({ ok: true, body });
      expect(await fetchRaisedNotificationsById(BASE, undefined, undefined)).toBeUndefined();
    }
  });

  it('keeps all producers sharing a path and avoids invented ids in delegated mode', async () => {
    const path = 'notifications.fire';
    stubFetch({
      ok: true,
      body: {
        a: { path, value: { state: 'emergency' } },
        b: { path, value: { state: 'emergency', method: [] } },
        c: { path, value: { state: 'warn' } },
        'notifications.bilge': { path: 'notifications.bilge', value: { state: 'alarm' } },
      },
    });
    const entries = await fetchRaisedNotificationsById(BASE, undefined, SELF);
    expect(entries?.get(path)).toEqual([
      { state: 'emergency', id: 'a' },
      { state: 'emergency', method: [], id: 'b' },
      { state: 'warn', id: 'c' },
    ]);
    expect(entries?.get('notifications.bilge')).toEqual({ state: 'alarm' });
  });

  it('reads a missing v2 API and failures as unavailable, so the caller can fall back', async () => {
    stubFetch({ ok: false, status: 404 });
    await expect(fetchRaisedNotificationsById(BASE, undefined, SELF)).resolves.toBeUndefined();
    stubFetch('reject');
    await expect(fetchRaisedNotificationsById(BASE, undefined, SELF)).resolves.toBeUndefined();
    stubFetch({ ok: true, body: [] });
    await expect(fetchRaisedNotificationsById(BASE, undefined, SELF)).resolves.toBeUndefined();
  });
});
