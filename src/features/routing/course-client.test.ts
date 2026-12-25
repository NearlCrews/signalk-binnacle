import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  activateRoute,
  activationFromCourse,
  advancePoint,
  clearCourse,
  hydrateCourse,
  refreshActiveRoute,
  restartCourse,
  setActiveRoutePointIndex,
  setArrivalCircle,
  setDestination,
  setTargetArrivalTime,
} from './course-client';

afterEach(() => vi.restoreAllMocks());
const ok = { ok: true, json: async () => ({}) } as Response;
const COURSE = '/signalk/v2/api/vessels/self/navigation/course';

it('refuses invalid destinations and route indices before transmitting a course', async () => {
  const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok);
  expect(await activateRoute('http://pi', 'tok', '/resources/routes/a', -1)).toBe(false);
  expect(
    await setDestination('http://pi', 'tok', { position: { latitude: 91, longitude: 1 } }),
  ).toBe(false);
  expect(await setDestination('http://pi', 'tok', { href: ' ' })).toBe(false);
  expect(f).not.toHaveBeenCalled();
});

it('ignores malformed active route hrefs and invalid destination coordinates', () => {
  expect(activationFromCourse({ activeRoute: { href: 4 as unknown as string } })).toEqual({});
  expect(activationFromCourse({ nextPoint: { position: { latitude: 91, longitude: 1 } } })).toEqual(
    {},
  );
});

it('activateRoute PUTs the href, pointIndex, and reverse', async () => {
  const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok);
  expect(await activateRoute('http://pi', 'tok', '/resources/routes/abc', 0, false)).toBe(true);
  expect(f.mock.calls[0][0]).toBe(`http://pi${COURSE}/activeRoute`);
  const init = f.mock.calls[0][1] as RequestInit;
  expect(init.method).toBe('PUT');
  expect(JSON.parse(init.body as string)).toEqual({
    href: '/resources/routes/abc',
    pointIndex: 0,
    reverse: false,
  });
});

it('setDestination PUTs a position target to the destination endpoint', async () => {
  const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok);
  expect(
    await setDestination('http://pi', 'tok', { position: { latitude: 42.5, longitude: -83.1 } }),
  ).toBe(true);
  expect(f.mock.calls[0][0]).toBe(`http://pi${COURSE}/destination`);
  const init = f.mock.calls[0][1] as RequestInit;
  expect(init.method).toBe('PUT');
  expect(JSON.parse(init.body as string)).toEqual({
    position: { latitude: 42.5, longitude: -83.1 },
  });
});

it('setDestination PUTs an href target alone, so the server resolves the waypoint', async () => {
  const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok);
  expect(await setDestination('http://pi', 'tok', { href: '/resources/waypoints/abc' })).toBe(true);
  expect(f.mock.calls[0][0]).toBe(`http://pi${COURSE}/destination`);
  const init = f.mock.calls[0][1] as RequestInit;
  expect(init.method).toBe('PUT');
  expect(JSON.parse(init.body as string)).toEqual({ href: '/resources/waypoints/abc' });
});

it('advancePoint PUTs a signed increment', async () => {
  const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok);
  await advancePoint('http://pi', 'tok', 1);
  expect(f.mock.calls[0][0]).toBe(`http://pi${COURSE}/activeRoute/nextPoint`);
  expect(JSON.parse((f.mock.calls[0][1] as RequestInit).body as string)).toEqual({ value: 1 });
});

it('advancePoint rejects zero and non-integer increments without a request', async () => {
  const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok);
  expect(await advancePoint('http://pi', 'tok', 0)).toBe(false);
  expect(await advancePoint('http://pi', 'tok', 1.5)).toBe(false);
  expect(f).not.toHaveBeenCalled();
});

it('setActiveRoutePointIndex writes an absolute route index idempotently', async () => {
  const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok);
  expect(
    await setActiveRoutePointIndex(
      'http://pi',
      'tok',
      { href: '/resources/routes/abc', pointTotal: 4, reverse: true },
      2,
    ),
  ).toBe(true);
  expect(f.mock.calls[0][0]).toBe(`http://pi${COURSE}/activeRoute/pointIndex`);
  expect(JSON.parse((f.mock.calls[0][1] as RequestInit).body as string)).toEqual({ value: 2 });
});

it('setActiveRoutePointIndex rejects invalid absolute indexes without a request', async () => {
  const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok);
  expect(await setActiveRoutePointIndex('http://pi', 'tok', {}, 1)).toBe(false);
  expect(
    await setActiveRoutePointIndex(
      'http://pi',
      'tok',
      { href: '/resources/routes/abc', pointTotal: 2 },
      2,
    ),
  ).toBe(false);
  expect(f).not.toHaveBeenCalled();
});

it('refreshActiveRoute PUTs to the Course API refresh endpoint', async () => {
  const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok);
  expect(await refreshActiveRoute('http://pi', 'tok')).toBe(true);
  expect(f.mock.calls[0][0]).toBe(`http://pi${COURSE}/activeRoute/refresh`);
  expect(JSON.parse((f.mock.calls[0][1] as RequestInit).body as string)).toEqual({});
});

it('setArrivalCircle PUTs the radius as a value body', async () => {
  const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok);
  expect(await setArrivalCircle('http://pi', 'tok', 250)).toBe(true);
  expect(f.mock.calls[0][0]).toBe(`http://pi${COURSE}/arrivalCircle`);
  const init = f.mock.calls[0][1] as RequestInit;
  expect(init.method).toBe('PUT');
  expect(JSON.parse(init.body as string)).toEqual({ value: 250 });
});

it('setArrivalCircle rejects negative and non-finite radii without a request', async () => {
  const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok);
  expect(await setArrivalCircle('http://pi', 'tok', -5)).toBe(false);
  expect(await setArrivalCircle('http://pi', 'tok', Number.NaN)).toBe(false);
  expect(f).not.toHaveBeenCalled();
});

it('setArrivalCircle reports false on a transport failure instead of throwing', async () => {
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
  expect(await setArrivalCircle('http://pi', 'tok', 250)).toBe(false);
});

it('restartCourse PUTs to the Course API restart endpoint', async () => {
  const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok);
  expect(await restartCourse('http://pi', 'tok')).toBe(true);
  expect(f.mock.calls[0][0]).toBe(`http://pi${COURSE}/restart`);
  const init = f.mock.calls[0][1] as RequestInit;
  expect(init.method).toBe('PUT');
  expect(JSON.parse(init.body as string)).toEqual({});
});

it('restartCourse reports false when the server refuses (no destination or fix)', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: false,
    status: 400,
    json: async () => ({}),
  } as Response);
  expect(await restartCourse('http://pi', 'tok')).toBe(false);
});

it('setTargetArrivalTime PUTs the UTC instant, never a local-offset ISO form', async () => {
  const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok);
  const when = new Date('2026-09-01T15:30:00-04:00');
  expect(await setTargetArrivalTime('http://pi', 'tok', when)).toBe(true);
  expect(f.mock.calls[0][0]).toBe(`http://pi${COURSE}/targetArrivalTime`);
  const init = f.mock.calls[0][1] as RequestInit;
  expect(init.method).toBe('PUT');
  // The server's ISO validator accepts only the "Z" form or a negative numeric offset, so the
  // client always sends toISOString.
  expect(JSON.parse(init.body as string)).toEqual({ value: '2026-09-01T19:30:00.000Z' });
});

it('setTargetArrivalTime PUTs null to clear the target', async () => {
  const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok);
  expect(await setTargetArrivalTime('http://pi', 'tok', null)).toBe(true);
  expect(JSON.parse((f.mock.calls[0][1] as RequestInit).body as string)).toEqual({ value: null });
});

it('setTargetArrivalTime rejects an invalid date without a request', async () => {
  const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok);
  expect(await setTargetArrivalTime('http://pi', 'tok', new Date('garbage'))).toBe(false);
  expect(f).not.toHaveBeenCalled();
});

it('clearCourse DELETEs the course', async () => {
  const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok);
  await clearCourse('http://pi', 'tok');
  expect(f.mock.calls[0][0]).toBe(`http://pi${COURSE}`);
  expect((f.mock.calls[0][1] as RequestInit).method).toBe('DELETE');
});

describe('activationFromCourse', () => {
  it('reads the route id out of an activeRoute href, decoding it', () => {
    expect(activationFromCourse({ activeRoute: { href: '/resources/routes/abc%20def' } })).toEqual({
      routeId: 'abc def',
    });
  });

  it('ignores unrelated and malformed route hrefs without throwing', () => {
    expect(activationFromCourse({ activeRoute: { href: '/resources/waypoints/abc' } })).toEqual({});
    expect(activationFromCourse({ activeRoute: { href: '/resources/routes/%GG' } })).toEqual({});
  });

  it('reports a goto for a bare destination with no route', () => {
    expect(
      activationFromCourse({ nextPoint: { position: { latitude: 1, longitude: 2 } } }),
    ).toEqual({ goto: true });
  });

  it('reports an empty activation when the snapshot has no course', () => {
    expect(activationFromCourse({})).toEqual({});
  });

  it('reports nothing known for an absent snapshot', () => {
    expect(activationFromCourse(undefined)).toBeUndefined();
  });
});

describe('hydrateCourse', () => {
  it('reads the course snapshot and calcValues together on connect', async () => {
    const info = { nextPoint: { position: { latitude: 1, longitude: 2 } } };
    const calc = { crossTrackError: 5 };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const body = String(url).endsWith('/calcValues') ? calc : info;
      return { ok: true, json: async () => body } as Response;
    });
    const result = await hydrateCourse('http://pi', 'tok');
    expect(result.info?.nextPoint?.position).toEqual({ latitude: 1, longitude: 2 });
    expect(result.calc?.crossTrackError).toBe(5);
  });

  it('degrades the calcValues half when its fetch is not ok, keeping the course', async () => {
    const info = { nextPoint: { position: { latitude: 0, longitude: 0 } } };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).endsWith('/calcValues')) {
        return { ok: false, status: 404, json: async () => ({}) } as Response;
      }
      return { ok: true, json: async () => info } as Response;
    });
    const result = await hydrateCourse('http://pi', undefined);
    expect(result.info?.nextPoint).toBeDefined();
    expect(result.calc).toBeUndefined();
  });
});
