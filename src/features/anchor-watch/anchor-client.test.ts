import { afterEach, describe, expect, it, vi } from 'vitest';
import { haversineMeters } from '$shared/nav';
import { expectBearerAuth, stubFetch } from '$shared/testing';
import {
  dropAnchorOnServer,
  putServerAnchorPosition,
  raiseServerAnchor,
  setServerRadius,
} from './anchor-client';

const BASE = 'https://boat.example';
const ANCHOR = `${BASE}/signalk/v1/api/vessels/self/navigation/anchor`;
const FROM_BOW = `${BASE}/signalk/v1/api/vessels/self/sensors/gps/fromBow`;
const FIX = { latitude: 10, longitude: 20 };

type FetchMock = ReturnType<typeof stubFetch>;
const puts = (mock: FetchMock) =>
  mock.mock.calls
    .filter(([, init]) => init?.method === 'PUT')
    .map(([url, init]) => [url, JSON.parse(init?.body as string)]);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('anchor server client', () => {
  // The plugin's own routes sit behind the server's administrator check, so on a secured server a
  // read and write token is refused there. The standard paths accept it.
  it('drops through the standard paths, the radius first so the watch arms with it', async () => {
    const mock = stubFetch({ ok: true });
    await expect(dropAnchorOnServer(BASE, 'tok', 45, { position: FIX })).resolves.toBe(true);
    expect(puts(mock)).toEqual([
      [`${ANCHOR}/maxRadius`, { value: 45 }],
      [`${ANCHOR}/position`, { value: FIX }],
    ]);
    expectBearerAuth(mock.mock.calls[0][1], 'tok');
  });

  it('drops at the bow when the server knows how far ahead of the antenna it is', async () => {
    const mock = stubFetch((url) => ({ ok: true, body: url === FROM_BOW ? { value: 12 } : {} }));
    await dropAnchorOnServer(BASE, 'tok', 45, { position: FIX, headingRad: 0 });
    const [, [url, body]] = puts(mock);
    expect(url).toBe(`${ANCHOR}/position`);
    expect(body.value.latitude).toBeGreaterThan(FIX.latitude);
    expect(body.value.longitude).toBeCloseTo(FIX.longitude, 9);
    expect(
      haversineMeters(FIX.latitude, FIX.longitude, body.value.latitude, body.value.longitude),
    ).toBeCloseTo(12, 1);
  });

  it.each([
    ['is not configured', { ok: false }],
    ['is not a usable distance', { ok: true, body: { value: -3 } }],
    ['is implausibly long', { ok: true, body: { value: 5_000 } }],
  ])('drops at the antenna when the bow distance %s', async (_name, response) => {
    const mock = stubFetch((url) => (url === FROM_BOW ? response : { ok: true }));
    await dropAnchorOnServer(BASE, 'tok', 45, { position: FIX, headingRad: 1 });
    expect(puts(mock)[1]).toEqual([`${ANCHOR}/position`, { value: FIX }]);
  });

  it('never leaves an anchor down without a radius when the radius is refused', async () => {
    const mock = stubFetch({ ok: false });
    await expect(dropAnchorOnServer(BASE, undefined, 50, { position: FIX })).resolves.toBe(false);
    expect(puts(mock).map(([url]) => url)).toEqual([`${ANCHOR}/maxRadius`]);
  });

  it('sets the radius, and raises by clearing the position', async () => {
    const mock = stubFetch({ ok: true });
    await setServerRadius(BASE, undefined, 60);
    await raiseServerAnchor(BASE, undefined);
    expect(puts(mock)).toEqual([
      [`${ANCHOR}/maxRadius`, { value: 60 }],
      [`${ANCHOR}/position`, { value: null }],
    ]);
  });

  it('moves the anchor via a PUT on the standard path', async () => {
    const mock = stubFetch({ ok: true });
    await expect(
      putServerAnchorPosition(BASE, 'tok', { latitude: 1.5, longitude: -2.5 }),
    ).resolves.toBe(true);
    expect(puts(mock)).toEqual([
      [`${ANCHOR}/position`, { value: { latitude: 1.5, longitude: -2.5 } }],
    ]);
  });

  it('returns false on a network failure instead of throwing', async () => {
    stubFetch('reject');
    await expect(raiseServerAnchor(BASE, undefined)).resolves.toBe(false);
  });
});
