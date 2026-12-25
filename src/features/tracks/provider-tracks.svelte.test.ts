import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Toast } from '$shared/lib';
import { expectBearerAuth, jsonResponse, stubFetch } from '$shared/testing';
import { createProviderTrackController } from './provider-track-controller.svelte';
import { importProviderTrack, listProviderTracks, trimProviderTrack } from './provider-tracks';
import { createTrackController } from './track-controller.svelte';
import type { TrackImport } from './track-gpx';
import { isImportedTrack, trackInstant } from './track-time';

const origin = 'http://sk';
const path = `${origin}/signalk/v2/api/tracks`;
const providers = { secondary: { isDefault: false }, tracks: { isDefault: true } };
const from = '2026-10-01T10:00:00Z';
const to = '2026-10-01T11:00:00Z';
const start = Date.parse(from);
const end = Date.parse(to);
const summary = {
  type: 'Feature',
  geometry: null,
  properties: {
    providerId: 'tracks',
    id: 'tracks:recorded:a/b',
    pointCount: 3,
    from,
    to,
    contextName: 'Wren',
    isSelf: true,
  },
};
const listing = { type: 'FeatureCollection', features: [summary] };
const file: TrackImport = {
  type: 'Feature',
  geometry: {
    type: 'MultiLineString',
    coordinates: [
      [
        [1, 2],
        [2, 3],
      ],
    ],
  },
  properties: { context: 'vessels.self', name: 'Bay' },
};

function setup(blocked = false, unsecured = false, getToken = () => 'device') {
  const toast = { show: vi.fn() } as unknown as Toast;
  const deps = {
    origin,
    getToken,
    toast,
    requestWriteAccess: vi.fn(async () => {}),
    getRecorderPoints: () => [],
    clearRecorderThrough: vi.fn(),
  };
  const tracks = createTrackController(deps);
  const controller = createProviderTrackController(
    tracks.providerTracks,
    () => blocked,
    () => unsecured,
  );
  return { tracks, controller, deps };
}

afterEach(() => vi.unstubAllGlobals());

describe('Server track metadata', () => {
  it('distinguishes empty and failed probes without querying an absent provider', async () => {
    const fetch = stubFetch({ ok: true, body: {} });
    expect(await listProviderTracks(origin)).toBe('absent');
    expect(fetch).toHaveBeenCalledOnce();
    const bad = stubFetch({ ok: false, status: 404 });
    expect(await listProviderTracks(origin)).toBe('error');
    expect(bad).toHaveBeenCalledOnce();
  });

  it('pins the default provider, requests only own vessel metadata, and keeps independent tracks', async () => {
    const features = [
      summary,
      summary,
      {
        ...summary,
        properties: { ...summary.properties, id: 'tracks:import:1', imported: from, name: 'Bay' },
      },
      { ...summary, properties: { ...summary.properties, id: undefined, imported: true } },
    ];
    const fetch = stubFetch((url) => ({
      ok: true,
      body: url.endsWith('_providers') ? providers : { ...listing, features },
    }));
    const result = await listProviderTracks(origin, 'device');
    expect(fetch.mock.calls[0][0]).toBe(`${path}/_providers`);
    expect(fetch.mock.calls[1][0]).toBe(`${path}?provider=tracks&context=self&geometry=false`);
    for (const [, init] of fetch.mock.calls) expectBearerAuth(init, 'device');
    expect(result).toMatchObject({
      provider: 'tracks',
      tracks: [
        { name: 'Wren', points: 3, imported: false, start, end },
        { name: 'Bay', imported: true },
        { name: 'Wren', imported: true, id: undefined },
      ],
    });
  });

  it('rejects another vessel and malformed metadata rather than showing an empty list', async () => {
    for (const body of [
      {},
      {
        ...listing,
        features: [{ ...summary, properties: { ...summary.properties, isSelf: false } }],
      },
    ]) {
      stubFetch((url) => ({ ok: true, body: url.endsWith('_providers') ? providers : body }));
      expect(await listProviderTracks(origin)).toBe('error');
    }
  });

  it('keeps unverified history read-only unless the provider identifies the vessel', async () => {
    const identities = [
      {},
      { context: 'vessels.other' },
      { context: 'vessels.self' },
      { context: 'vessels.home' },
      { isSelf: true, context: 'vessels.home' },
      { isSelf: true, context: 'vessels.other' },
    ];
    const features = identities.map((identity, index) => ({
      ...summary,
      properties: { ...summary.properties, isSelf: undefined, id: `tracks:${index}`, ...identity },
    }));
    stubFetch((url) => ({
      ok: true,
      body: url.endsWith('_providers') ? providers : { ...listing, features },
    }));
    const data = await listProviderTracks(origin, 'device', 'vessels.home');
    if (typeof data !== 'object') throw new Error('Expected metadata');
    expect(data.tracks.map((track) => track.id)).toEqual([
      undefined,
      undefined,
      'tracks:2',
      'tracks:3',
      'tracks:4',
      undefined,
    ]);
  });

  it('accepts actual import times or legacy true only', () => {
    expect(isImportedTrack(true)).toBe(true);
    expect(isImportedTrack(from)).toBe(true);
    for (const bad of [
      undefined,
      null,
      false,
      'true',
      '2026-02-29T00:00:00Z',
      '2026-02-01T01:00:00',
      '42',
    ]) {
      expect(isImportedTrack(bad)).toBe(false);
    }
    expect(trackInstant('2026-10-01T06:00:00-04:00')).toBe(start);
  });
});

describe('Server track mutations', () => {
  it('rejects a late list and any upload after the credentials change', async () => {
    let token = 'device';
    const { controller } = setup(false, true, () => token);
    const fetch = stubFetch((url) => ({
      ok: true,
      body: url.endsWith('_providers') ? providers : listing,
    }));
    const pending = controller.refresh();
    token = 'replacement';
    await pending;
    expect(controller.listing).toBeUndefined();
    expect(controller.loading).toBe(false);
    expect(await controller.upload(file)).toBe(false);
    expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('refuses a pending administrator check when the list or connection changes', async () => {
    for (const reconnect of [false, true]) {
      const { tracks, controller } = setup();
      const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
        if (url.endsWith('loginStatus'))
          return jsonResponse(200, { status: 'loggedIn', userLevel: 'admin' });
        if (url.includes('resources/tracks'))
          return jsonResponse(200, url.endsWith('_providers') ? ['storage'] : {});
        return jsonResponse(200, url.endsWith('_providers') ? providers : listing);
      });
      vi.stubGlobal('fetch', fetch);
      await controller.refresh();
      const data = controller.listing;
      if (typeof data !== 'object') throw new Error('Expected metadata');
      const pending = controller.trim(data.tracks[0], start + 1000, end);
      await (reconnect ? tracks.refreshSession() : controller.refresh());
      expect(await pending).toBe(false);
      expect(fetch.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
      expect(tracks.busy).toBe(false);
      if (reconnect) {
        expect(controller.listing).toBeUndefined();
        expect(await controller.upload(file)).toBe(false);
      }
    }
  });

  it('does not treat an unconfirmed import as accepted', async () => {
    for (const [status, result] of [
      [400, 'rejected'],
      [403, 'denied'],
      [501, 'unsupported'],
      [201, 'unknown'],
      [200, 'unknown'],
    ] as const) {
      const fetch = stubFetch({ ok: status < 300, status, body: { id: 'other:1' } });
      expect(await importProviderTrack(origin, 'device', 'tracks', file)).toBe(result);
      expect(fetch).toHaveBeenCalledOnce();
    }
  });

  it('serializes uploads with resource writes and leaves the recorder alone', async () => {
    const { controller, tracks, deps } = setup();
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return jsonResponse(201, { id: 'tracks:import:4' });
      return jsonResponse(200, url.endsWith('_providers') ? providers : listing);
    });
    vi.stubGlobal('fetch', fetch);
    await controller.refresh();
    const first = controller.upload(file);
    expect(tracks.busy).toBe(true);
    await tracks.onDeleteSavedTrack('test');
    expect(await controller.upload(file)).toBe(false);
    expect(await first).toBe(true);
    expect(tracks.busy).toBe(false);
    expect(fetch.mock.calls).toHaveLength(5);
    const [url, init] = fetch.mock.calls[2];
    expect(url).toBe(`${path}?provider=tracks`);
    expectBearerAuth(init, 'device');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual(file);
    expect(deps.clearRecorderThrough).not.toHaveBeenCalled();
  });

  it('keeps write-disabled controls inert and requests access on an import refusal', async () => {
    for (const blocked of [true, false]) {
      const { controller, deps } = setup(blocked);
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(200, providers))
        .mockResolvedValueOnce(jsonResponse(200, listing))
        .mockResolvedValueOnce(jsonResponse(403, {}));
      vi.stubGlobal('fetch', fetch);
      await controller.refresh();
      expect(await controller.upload(file)).toBe(false);
      expect(deps.requestWriteAccess).toHaveBeenCalledTimes(blocked ? 0 : 1);
      expect(fetch).toHaveBeenCalledTimes(blocked ? 2 : 3);
    }
  });

  it('never requests a missing, reversed, outside, or full-track span', async () => {
    const fetch = stubFetch({ ok: true });
    const track = {
      key: 'tracks:1',
      name: 'Wren',
      id: 'tracks:1',
      points: 10,
      imported: false,
      start,
      end,
    };
    for (const [a, b] of [
      [NaN, end],
      [start, end],
      [end, start],
      [start - 1, end],
      [start, end + 1],
    ]) {
      expect(await trimProviderTrack(origin, track, a, b)).toBe('invalid');
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects malformed composite ids and does not read an error envelope as a confirmed trim', async () => {
    const fetch = stubFetch({ ok: true, body: { error: 'storage offline' } });
    const track = {
      key: 'tracks:1',
      name: 'Wren',
      id: 'tracks:1',
      points: 10,
      imported: false,
      start,
      end,
    };
    for (const id of ['.', '..', 'tracks:', ':test', 'unnamed']) {
      expect(await trimProviderTrack(origin, { ...track, id }, start + 1000, end)).toBe('invalid');
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(await trimProviderTrack(origin, track, start + 1000, end)).toBe('unknown');
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('checks the admin cookie, encodes the composite id, and never falls back to deleting the whole track on 501', async () => {
    const { controller, deps } = setup();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, providers))
      .mockResolvedValueOnce(jsonResponse(200, listing))
      .mockResolvedValueOnce(jsonResponse(200, { status: 'loggedOut' }))
      .mockResolvedValueOnce(jsonResponse(200, { status: 'loggedIn', userLevel: 'admin' }))
      .mockResolvedValueOnce(jsonResponse(501, {}));
    vi.stubGlobal('fetch', fetch);
    await controller.refresh();
    const data = controller.listing;
    if (typeof data !== 'object') throw new Error('Expected metadata');
    const track = data.tracks[0];
    expect(await controller.trim(track, start + 1000, end)).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(await controller.trim(track, start + 1000, end)).toBe(false);
    expect(controller.trimUnsupported).toBe(true);
    expect(await controller.trim(track, start + 1000, end)).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(5);
    const [url, init] = fetch.mock.calls[4];
    expect(url).toBe(
      `${path}/tracks%3Arecorded%3Aa%2Fb?from=2026-10-01T10%3A00%3A01.000Z&to=2026-10-01T11%3A00%3A00.000Z`,
    );
    expect(init).toMatchObject({ method: 'DELETE', credentials: 'include', redirect: 'error' });
    expect(init.headers).toBeUndefined();
    expect(deps.requestWriteAccess).not.toHaveBeenCalled();
  });

  it('refreshes after an accepted unsecured trim and refuses a stale card', async () => {
    const { controller } = setup(false, true);
    const fetch = vi.fn(async (url: string, init?: RequestInit) =>
      jsonResponse(
        200,
        init?.method === 'DELETE' ? {} : url.endsWith('_providers') ? providers : listing,
      ),
    );
    vi.stubGlobal('fetch', fetch);
    await controller.refresh();
    const data = controller.listing;
    if (typeof data !== 'object') throw new Error('Expected metadata');
    expect(await controller.trim(data.tracks[0], start + 1000, end)).toBe(true);
    expect(await controller.trim(data.tracks[0], start + 1000, end)).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(5);
  });
});
