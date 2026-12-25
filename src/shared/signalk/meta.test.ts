import { afterEach, describe, expect, it, vi } from 'vitest';
import { jsonResponse } from '$shared/testing';
import {
  fetchPathMeta,
  type MetaZone,
  putPathMetaZones,
  staleWindowMsFromTimeout,
  zoneStateFor,
} from './meta';

const ZONES: MetaZone[] = [
  { upper: 3, state: 'alarm', message: 'Shallow' },
  { lower: 3, upper: 5, state: 'warn' },
  { lower: 5, upper: 100, state: 'normal' },
];

describe('zoneStateFor', () => {
  it('bands a value inside an alarm zone', () => {
    expect(zoneStateFor(2, ZONES)).toBe('alarm');
  });
  it('maps warn to warning', () => {
    expect(zoneStateFor(4, ZONES)).toBe('warning');
  });
  it('maps alert to warning and emergency to alarm', () => {
    expect(zoneStateFor(1, [{ upper: 2, state: 'alert' }])).toBe('warning');
    expect(zoneStateFor(1, [{ upper: 2, state: 'emergency' }])).toBe('alarm');
  });
  it('treats values outside every zone as normal per spec', () => {
    expect(zoneStateFor(200, ZONES)).toBe('normal');
  });
  it('is normal for nominal zones, no zones, empty zones, and undefined values', () => {
    expect(zoneStateFor(4, [{ lower: 0, upper: 10, state: 'nominal' }])).toBe('normal');
    expect(zoneStateFor(4, undefined)).toBe('normal');
    expect(zoneStateFor(4, [])).toBe('normal');
    expect(zoneStateFor(undefined, ZONES)).toBe('normal');
  });
  it('handles an unbounded zone (no lower, no upper) and picks the worst matching band', () => {
    expect(zoneStateFor(4, [{ state: 'warn' }])).toBe('warning');
    expect(
      zoneStateFor(4, [
        { lower: 0, upper: 10, state: 'warn' },
        { lower: 3, upper: 5, state: 'alarm' },
      ]),
    ).toBe('alarm');
  });
});

describe('fetchPathMeta', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('GETs the dots-to-slashes meta URL with the bearer header', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { zones: ZONES, units: 'm' }));
    vi.stubGlobal('fetch', fetchMock);
    const meta = await fetchPathMeta('http://pi', 'tok', 'environment.depth.belowTransducer');
    expect(meta?.zones).toHaveLength(3);
    const [url, init] = fetchMock.mock.calls[0];
    const expectedUrl =
      'http://pi/signalk/v1/api/vessels/self/environment/depth/belowTransducer/meta?displayUnitsOverride=true';
    expect(url).toBe(expectedUrl);
    expect((init as RequestInit).headers).toMatchObject({ Authorization: 'Bearer tok' });
  });
  it('keeps custom path segments within the metadata route and refuses malformed paths', async () => {
    const fetch = vi.fn().mockResolvedValue(jsonResponse(200, { units: 'm' }));
    vi.stubGlobal('fetch', fetch);
    await fetchPathMeta('http://pi', 'tok', 'custom.test#1?');
    expect(fetch.mock.calls[0]?.[0]).toContain(
      '/custom/test%231%3F/meta?displayUnitsOverride=true',
    );
    for (const path of ['a..b', 'bad.\ud800', 'a.constructor']) {
      expect(await fetchPathMeta('http://pi', 'tok', path)).toBeUndefined();
      expect(await putPathMetaZones('http://pi', 'tok', path, ZONES)).toBe('failed');
    }
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('resolves undefined on 401, 404, and network failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(404, {})));
    expect(await fetchPathMeta('http://pi', undefined, 'a.b')).toBeUndefined();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network')));
    expect(await fetchPathMeta('http://pi', undefined, 'a.b')).toBeUndefined();
  });
  it('resolves undefined for a non-object body', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(200, 3)));
    expect(await fetchPathMeta('http://pi', undefined, 'a.b')).toBeUndefined();
  });

  it('drops zones that are not shaped like a zone', async () => {
    const zones = [
      { upper: 3, state: 'alarm', message: 'Shallow' },
      'not a zone',
      null,
      { lower: 3, upper: 5 },
      { lower: '3', upper: 5, state: 'warn' },
      { lower: 3, upper: Number.NaN, state: 'warn' },
      { lower: 5, state: 'warn', message: 7 },
    ];
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(200, { zones })));
    const meta = await fetchPathMeta('http://pi', undefined, 'a.b');
    expect(meta?.zones).toEqual([{ upper: 3, state: 'alarm', message: 'Shallow' }]);
  });

  it('keeps banding correct when the server mixes valid and malformed zones', async () => {
    const zones = [
      { lower: 0, upper: 10, state: 'warn' },
      { lower: '2', upper: 4, state: 'alarm' },
    ];
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(200, { zones })));
    const meta = await fetchPathMeta('http://pi', undefined, 'a.b');
    expect(zoneStateFor(3, meta?.zones)).toBe('warning');
  });

  // The server fills displayUnits in for every path from a preset. Only the override field says
  // that somebody chose a unit for this one path.
  it('carries only a unit chosen for the path itself, never the preset filled in for it', async () => {
    for (const [displayUnits, chosen] of [
      [{ category: 'speed', targetUnit: 'kn', override: { targetUnit: 'km/h' } }, 'km/h'],
      [{ category: 'speed', targetUnit: 'kn', override: {} }, undefined],
      [{ category: 'speed', targetUnit: 'kn' }, undefined],
      [{ category: 'speed', override: { targetUnit: 3 } }, undefined],
      ['kn', undefined],
    ] as const) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(200, { displayUnits })));
      const meta = await fetchPathMeta('http://pi', undefined, 'a.b');
      expect(meta?.displayUnit).toBe(chosen);
    }
  });

  it('carries a declared timeout through and drops malformed ones', async () => {
    for (const [wire, parsed] of [
      [300, 300],
      [0, 0],
      ['auto', 'auto'],
      ['300', undefined],
      [-5, undefined],
      [Number.NaN, undefined],
    ] as const) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(200, { timeout: wire })));
      const meta = await fetchPathMeta('http://pi', undefined, 'a.b');
      expect(meta?.timeout).toBe(parsed);
    }
  });
});

describe('putPathMetaZones', () => {
  afterEach(() => vi.unstubAllGlobals());
  const ZONE: MetaZone[] = [{ upper: 3, state: 'alarm', message: 'Shallow water' }];

  it('PUTs the value envelope to the meta/zones route with the bearer header', async () => {
    // The live server answers 202 PENDING (the write persists asynchronously), which counts as
    // accepted; response.ok covers it.
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse(202, { state: 'PENDING', statusCode: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const outcome = await putPathMetaZones('http://pi', 'tok', 'environment.depth.belowKeel', ZONE);
    expect(outcome).toBe('ok');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      'http://pi/signalk/v1/api/vessels/self/environment/depth/belowKeel/meta/zones',
    );
    expect((init as RequestInit).method).toBe('PUT');
    expect((init as RequestInit).headers).toMatchObject({ Authorization: 'Bearer tok' });
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({ value: ZONE });
  });

  it('maps a refusal, a missing route, and a network failure to their outcomes', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(403, {})));
    expect(await putPathMetaZones('http://pi', 'tok', 'a.b', ZONE)).toBe('access-denied');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(405, {})));
    expect(await putPathMetaZones('http://pi', 'tok', 'a.b', ZONE)).toBe('unavailable');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network')));
    expect(await putPathMetaZones('http://pi', 'tok', 'a.b', ZONE)).toBe('failed');
  });

  it('refuses an empty zones array locally, because the server would delete the zones', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await putPathMetaZones('http://pi', 'tok', 'a.b', [])).toBe('failed');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('staleWindowMsFromTimeout', () => {
  it('maps seconds to ms, zero to never, and auto or absent to the client default', () => {
    expect(staleWindowMsFromTimeout(300)).toBe(300_000);
    expect(staleWindowMsFromTimeout(0)).toBe(Number.POSITIVE_INFINITY);
    expect(staleWindowMsFromTimeout('auto')).toBeUndefined();
    expect(staleWindowMsFromTimeout(undefined)).toBeUndefined();
  });
});
