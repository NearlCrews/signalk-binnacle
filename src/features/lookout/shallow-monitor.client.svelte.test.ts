import { flushSync } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UnitsStore } from '$entities/units';
import type { DepthReading } from '$entities/vessel';
import { GatedAlarm } from '$shared/audio';
import type { UnitsMode } from '$shared/lib';
import { DEFAULT_THRESHOLDS, PersistedValue, type Thresholds } from '$shared/settings';
import { RETRY_DELAY_MS } from '$shared/signalk';
import {
  createFakeAlarmControl,
  createFakeStorage,
  expectBearerAuth,
  jsonResponse,
} from '$shared/testing';
import { SHALLOW_DEGRADE_TONE } from './shallow-alarm';
import { createShallowController } from './shallow-monitor.svelte';

const KEEL_PATH = 'environment.depth.belowKeel';
const TRANSDUCER_PATH = 'environment.depth.belowTransducer';

const reading = (overrides: Partial<DepthReading> = {}): DepthReading => ({
  meters: 10,
  source: 'keel',
  path: KEEL_PATH,
  stale: false,
  ...overrides,
});

// fetchPathMeta has several await hops before the cache is written.
const flushPromises = () => new Promise<void>((r) => setTimeout(r, 0));

interface Options {
  depth?: DepthReading;
  token?: string | undefined;
  mode?: UnitsMode;
  zones?: unknown;
  status?: number;
  // Inject the stand-down cue channel; left off, the harness exercises the optional-absent path
  // every pre-existing case ran with.
  degrade?: boolean;
  // The declared draft handed to the controller; left off, the harness exercises the
  // optional-absent path every pre-existing case ran with.
  draft?: number;
  // Start with the alarm turned off on this display.
  off?: boolean;
}

function harness(options: Options) {
  let depth = $state(options.depth ?? reading());
  let off = $state(options.off ?? false);
  const { control, events } = createFakeAlarmControl();
  const degrade = options.degrade ? createFakeAlarmControl() : undefined;
  // Seeded without shallowDepthMeters, matching createThresholds: absent means the skipper never
  // chose one, which is the state where the draft-shaped default governs.
  const { shallowDepthMeters: _omit, ...seed } = DEFAULT_THRESHOLDS;
  const thresholds = new PersistedValue<Thresholds>(
    'binnacle:thresholds-test',
    seed,
    createFakeStorage(),
  );
  const units = new UnitsStore(
    new PersistedValue<UnitsMode>(
      'binnacle:units-test',
      options.mode ?? 'metric',
      createFakeStorage(),
    ),
  );
  const controller = createShallowController({
    getSafetyDepth: () => depth,
    getDraftMeters: options.draft === undefined ? undefined : () => options.draft,
    isOff: () => off,
    thresholds,
    units,
    origin: 'http://sk',
    getToken: () => options.token,
    alarm: control,
    degradeAlarm: degrade ? new GatedAlarm(SHALLOW_DEGRADE_TONE, degrade.control) : undefined,
  });
  return {
    controller,
    events,
    degradeEvents: degrade?.events ?? [],
    thresholds,
    setDepth(next: DepthReading) {
      depth = next;
      flushSync();
    },
    setOff(next: boolean) {
      off = next;
      flushSync();
    },
  };
}

const cleanups: Array<() => void> = [];

function mount(options: Options = {}) {
  // Only the keel path carries zones, so a test can move the winning path to one the server has
  // nothing to say about.
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
    options.zones !== undefined && url.includes('belowKeel/meta')
      ? jsonResponse(200, { zones: options.zones })
      : jsonResponse(options.status ?? 404, {}),
  );
  vi.stubGlobal('fetch', fetchMock);
  let test!: ReturnType<typeof harness>;
  let disposeRoot!: () => void;
  flushSync(() => {
    disposeRoot = $effect.root(() => {
      test = harness(options);
    });
  });
  cleanups.push(() => {
    test.controller.stop();
    disposeRoot();
  });
  return { ...test, fetchMock };
}

const metaCalls = (fetchMock: { mock: { calls: unknown[][] } }, path: string): string[] =>
  fetchMock.mock.calls
    .map((call) => String(call[0]))
    .filter((url) => url.includes(`${path.replaceAll('.', '/')}/meta`));

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  vi.unstubAllGlobals();
});

describe('createShallowController', () => {
  it('sounds while the depth reads under the local threshold and stops when it clears', async () => {
    const test = mount({ depth: reading({ meters: 10 }) });
    await flushPromises();
    expect(test.events).toEqual([]);
    expect(test.controller.alarming).toBe(false);

    test.setDepth(reading({ meters: 2 }));
    expect(test.events).toEqual(['start']);
    expect(test.controller.alarming).toBe(true);

    test.setDepth(reading({ meters: 6 }));
    expect(test.events).toEqual(['start', 'stop']);
  });

  it('goes quiet at once when turned off, and sounds again when turned back on in the shallows', async () => {
    const test = mount({ depth: reading({ meters: 2 }) });
    await flushPromises();
    expect(test.events).toEqual(['start']);

    test.setOff(true);
    expect(test.events).toEqual(['start', 'stop']);
    expect(test.controller.alarming).toBe(false);
    expect(test.controller.alert).toBe('');
    expect(test.controller.monitorState).toBe('off');
    test.setDepth(reading({ meters: 0.5 }));
    expect(test.events).toEqual(['start', 'stop']);
    // The readout still learns that the water is shallow, and that it no longer is.
    expect(test.controller.shallow).toBe(true);
    test.setDepth(reading({ meters: 20 }));
    expect(test.controller.shallow).toBe(false);
    test.setDepth(reading({ meters: 0.5 }));

    test.setOff(false);
    expect(test.events).toEqual(['start', 'stop', 'start']);
    expect(test.controller.alarming).toBe(true);
  });

  it('claims the depth alarm of the server zones while off, so the generic tone stays quiet too', async () => {
    const test = mount({
      off: true,
      depth: reading({ meters: 1 }),
      token: 'tok-1',
      zones: [{ upper: 4, state: 'alarm' }],
    });
    await flushPromises();
    flushSync();
    expect(test.events).toEqual([]);
    expect(test.controller.ownedNotificationPath).toBe(`notifications.${KEEL_PATH}`);
  });

  it('keeps that claim while the zones are unknown: loading, reloading, and after a failed fetch', async () => {
    const owned = `notifications.${KEEL_PATH}`;
    const test = mount({ off: true, token: 'tok-1', zones: [{ upper: 4, state: 'alarm' }] });
    expect(test.controller.ownedNotificationPath).toBe(owned);
    await flushPromises();
    test.controller.refreshMeta();
    expect(test.controller.ownedNotificationPath).toBe(owned);

    const failing = mount({ off: true, status: 500 });
    await flushPromises();
    flushSync();
    expect(failing.controller.ownedNotificationPath).toBe(owned);
  });

  it('leaves a depth alarm that no server zone explains to the generic tone while off', async () => {
    const test = mount({ off: true, depth: reading({ meters: 1 }), zones: [] });
    await flushPromises();
    flushSync();
    expect(test.controller.ownedNotificationPath).toBeUndefined();
  });

  it('announces no lost watch when the depth drops out after the alarm was turned off', async () => {
    const test = mount({ degrade: true });
    await flushPromises();
    test.setOff(true);
    test.setDepth(reading({ stale: true }));
    expect(test.degradeEvents).toEqual([]);
    expect(test.controller.degradeNotice).toBe('');
  });

  it('fetches the zones of the winning depth path with the auth token, once per path', async () => {
    const test = mount({ token: 'tok-1', zones: [{ upper: 2, state: 'alarm' }] });
    await flushPromises();

    const calls = metaCalls(test.fetchMock, KEEL_PATH);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toBe(
      'http://sk/signalk/v1/api/vessels/self/environment/depth/belowKeel/meta?displayUnitsOverride=true',
    );
    expectBearerAuth(test.fetchMock.mock.calls[0][1] as RequestInit, 'tok-1');

    // A new depth sample on the same path must not refetch near-static meta.
    test.setDepth(reading({ meters: 4 }));
    await flushPromises();
    expect(metaCalls(test.fetchMock, KEEL_PATH)).toHaveLength(1);
  });

  it('keeps the deeper local threshold when the server bound is shallower', async () => {
    // The local default is 3 m; the server's alarm band starts under 2 m. The deeper bound
    // governs: the server must never quietly loosen the local limit.
    const test = mount({ token: 'tok-1', zones: [{ upper: 2, state: 'alarm' }] });
    await flushPromises();
    flushSync();

    expect(test.controller.thresholdSource).toBe('local');
    expect(test.controller.serverLimitMeters).toBe(2);
    expect(test.controller.effectiveLimitMeters).toBe(DEFAULT_THRESHOLDS.shallowDepthMeters);
    expect(test.thresholds.value.shallowDepthMeters).toBeUndefined();

    test.setDepth(reading({ meters: 2.5 }));
    expect(test.controller.alarming).toBe(true);
    expect(test.events).toEqual(['start']);
  });

  it('shapes the default threshold from the declared draft, explicit setting still winning', async () => {
    // Draft 2 m defaults the bound to 2.5 m (draft plus the under-keel margin), so 2.8 m of
    // water is quiet where the fixed 3 m default would have alarmed, and 2.4 m still fires.
    const test = mount({ draft: 2 });
    await flushPromises();
    expect(test.controller.effectiveLimitMeters).toBe(2.5);
    expect(test.controller.thresholdSource).toBe('local');

    test.setDepth(reading({ meters: 2.8 }));
    expect(test.controller.alarming).toBe(false);
    test.setDepth(reading({ meters: 2.4 }));
    expect(test.controller.alarming).toBe(true);

    // A threshold the skipper sets beats the draft-shaped default.
    test.thresholds.set({ ...test.thresholds.value, shallowDepthMeters: 5 });
    flushSync();
    expect(test.controller.effectiveLimitMeters).toBe(5);
  });

  it('lets a deeper server bound tighten the alarm and claims the path only while alarming', async () => {
    // The server's alarm band reaches 4 m, deeper than the 3 m local default, so it governs. The
    // notification-path claim exists only while this monitor is actually sounding: that is the
    // only moment a double tone is possible, and any divergence must reach the generic surface.
    const test = mount({ token: 'tok-1', zones: [{ upper: 4, state: 'alarm' }] });
    await flushPromises();
    flushSync();

    expect(test.controller.thresholdSource).toBe('server');
    expect(test.controller.serverLimitMeters).toBe(4);
    expect(test.controller.effectiveLimitMeters).toBe(4);
    expect(test.controller.ownedNotificationPath).toBeUndefined();

    test.setDepth(reading({ meters: 4.5 }));
    expect(test.controller.alarming).toBe(false);
    test.setDepth(reading({ meters: 3.5 }));
    expect(test.controller.alarming).toBe(true);
    expect(test.controller.ownedNotificationPath).toBe(`notifications.${KEEL_PATH}`);
  });

  it('releases the notification-path claim when the reading goes stale or unusable', async () => {
    // A monitor that cannot sound (stale sounder, or fresh null values after bottom-lock loss)
    // must hand the server's still-raised depth notification back to the generic surface instead
    // of keeping it silenced everywhere.
    const test = mount({ token: 'tok-1', zones: [{ upper: 4, state: 'alarm' }] });
    await flushPromises();
    flushSync();
    test.setDepth(reading({ meters: 3.5 }));
    expect(test.controller.ownedNotificationPath).toBe(`notifications.${KEEL_PATH}`);

    test.setDepth(reading({ meters: 3.5, stale: true }));
    expect(test.controller.alarming).toBe(false);
    expect(test.controller.ownedNotificationPath).toBeUndefined();
    expect(test.controller.monitorState).toBe('stale');

    test.setDepth(reading({ meters: undefined }));
    expect(test.controller.alarming).toBe(false);
    expect(test.controller.ownedNotificationPath).toBeUndefined();
    expect(test.controller.monitorState).toBe('no-reading');
    expect(test.controller.alert).toBe(
      'Depth reading unavailable. Shallow-water monitoring is paused.',
    );
  });

  it('resolves a multi-zone configuration to the alarm band, merged with the local bound', async () => {
    const test = mount({
      token: 'tok-1',
      zones: [
        { upper: 5, state: 'warn' },
        { upper: 2, state: 'alarm' },
      ],
    });
    await flushPromises();
    flushSync();

    // The warn band never sets the server bound; the 2 m alarm band does, and the deeper 3 m
    // local default remains the governing limit.
    expect(test.controller.serverLimitMeters).toBe(2);
    expect(test.controller.effectiveLimitMeters).toBe(DEFAULT_THRESHOLDS.shallowDepthMeters);
    test.setDepth(reading({ meters: 4 }));
    expect(test.controller.alarming).toBe(false);
    test.setDepth(reading({ meters: 1 }));
    expect(test.controller.alarming).toBe(true);
  });

  it('keeps the local threshold when the server has no zones or no alarm band', async () => {
    const noZones = mount({ token: 'tok-1' });
    await flushPromises();
    flushSync();
    expect(noZones.controller.thresholdSource).toBe('local');
    expect(noZones.controller.effectiveLimitMeters).toBe(DEFAULT_THRESHOLDS.shallowDepthMeters);

    // A warning-only zone set must not disarm the shallow alarm: nothing would ever sound.
    const warnOnly = mount({ token: 'tok-1', zones: [{ upper: 5, state: 'warn' }] });
    await flushPromises();
    flushSync();
    expect(warnOnly.controller.thresholdSource).toBe('local');
    warnOnly.setDepth(reading({ meters: 2 }));
    expect(warnOnly.controller.alarming).toBe(true);
  });

  it('resumes the local threshold when a path without zones wins', async () => {
    const test = mount({ token: 'tok-1', zones: [{ upper: 4, state: 'alarm' }] });
    await flushPromises();
    flushSync();
    expect(test.controller.thresholdSource).toBe('server');

    // The fake hands the controller a transducer-won reading directly. In the entity a resolved
    // winner never falls back down (epoch is monotonic); the reachable real transitions are a keel
    // path appearing and taking the win, or a restart without the keel source. Either way a
    // zoneless winner means the persisted local threshold takes over rather than leaving the boat
    // unmonitored, and the notification-path claim is released with it.
    test.setDepth(reading({ meters: 2.5, source: 'transducer', path: TRANSDUCER_PATH }));
    await flushPromises();
    flushSync();
    expect(test.controller.thresholdSource).toBe('local');
    expect(test.controller.effectiveLimitMeters).toBe(DEFAULT_THRESHOLDS.shallowDepthMeters);
    expect(test.controller.ownedNotificationPath).toBeUndefined();
    expect(test.controller.alarming).toBe(true);
  });

  it('reports the monitor state for a live, stale, and absent depth source', async () => {
    const test = mount();
    await flushPromises();
    expect(test.controller.monitorState).toBe('monitoring');

    test.setDepth(reading({ meters: 2, stale: true }));
    expect(test.controller.monitorState).toBe('stale');
    expect(test.controller.alarming).toBe(false);
    expect(test.controller.alert).toBe('Depth data lost. Shallow-water monitoring is unavailable.');

    test.setDepth(reading({ meters: undefined, source: undefined, path: TRANSDUCER_PATH }));
    expect(test.controller.monitorState).toBe('no-source');
    expect(test.controller.alert).toBe('');
  });

  it('never asks for zones when no depth source has published', async () => {
    const test = mount({
      token: 'tok-1',
      depth: reading({ meters: undefined, source: undefined, path: TRANSDUCER_PATH }),
    });
    await flushPromises();
    expect(metaCalls(test.fetchMock, TRANSDUCER_PATH)).toHaveLength(0);
  });

  it('retries a failed zone fetch up to the cap, then settles for the session', async () => {
    // A transient failure must not pin the whole session to the local threshold: each reopened
    // retry window spends one more attempt through the version-reactive effect. The cache's
    // per-path attempt cap then stops a dead endpoint from being hammered forever.
    vi.useFakeTimers();
    try {
      const test = mount({ token: 'tok-1', status: 500 });
      for (let round = 0; round < 6; round += 1) {
        await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
        flushSync();
      }
      expect(metaCalls(test.fetchMock, KEEL_PATH)).toHaveLength(3);

      // Settled: revisiting the path does not spend more attempts, even across retry windows.
      test.setDepth(reading({ source: 'transducer', path: TRANSDUCER_PATH }));
      await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
      flushSync();
      test.setDepth(reading());
      for (let round = 0; round < 3; round += 1) {
        await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
        flushSync();
      }
      expect(metaCalls(test.fetchMock, KEEL_PATH)).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('phrases the alert as a zone hit when the depth is not under the displayed limit', async () => {
    // An open-topped alarm band has no nameable bound: the local number is the displayed limit,
    // but the zone can fire above it, and the sentence must not claim the depth is under a limit
    // it is not under.
    const test = mount({ token: 'tok-1', zones: [{ lower: 0, state: 'alarm' }] });
    await flushPromises();
    flushSync();
    expect(test.controller.serverLimitMeters).toBeUndefined();
    test.setDepth(reading({ meters: 8 }));
    expect(test.controller.alarming).toBe(true);
    expect(test.controller.alert).toBe(
      "Shallow water: depth 8.0 m, inside the server's depth alarm zone.",
    );
  });

  it('announces the depth and the threshold that fired, in the display unit', async () => {
    const test = mount({ mode: 'imperial' });
    await flushPromises();
    test.setDepth(reading({ meters: 2 }));
    // 2 m is 6.6 ft, under the 3 m (9.8 ft) default threshold.
    expect(test.controller.alert).toBe(
      'Shallow water: depth 6.6 ft, under the 9.8 ft alarm threshold.',
    );
  });

  it('silences the tone outright on stop', async () => {
    const test = mount();
    await flushPromises();
    test.setDepth(reading({ meters: 1 }));
    expect(test.events).toEqual(['start']);
    test.controller.stop();
    expect(test.events).toEqual(['start', 'stop']);
  });

  it('chirps briefly and posts a transient notice when an armed watch stands down', async () => {
    vi.useFakeTimers();
    try {
      const test = mount({ degrade: true });
      await vi.advanceTimersByTimeAsync(0);
      flushSync();
      expect(test.controller.monitorState).toBe('monitoring');
      expect(test.degradeEvents).toEqual([]);
      expect(test.controller.degradeNotice).toBe('');

      test.setDepth(reading({ meters: 5, stale: true }));
      expect(test.degradeEvents).toEqual(['start']);
      expect(test.controller.degradeNotice).toBe('Shallow water watch paused: depth data lost.');

      // Bounded: two couplet periods, then silence, while the notice lingers a little longer for
      // the live region before clearing on its own.
      await vi.advanceTimersByTimeAsync(2 * SHALLOW_DEGRADE_TONE.periodMs);
      expect(test.degradeEvents).toEqual(['start', 'stop']);
      expect(test.controller.degradeNotice).not.toBe('');
      await vi.advanceTimersByTimeAsync(12_000);
      expect(test.controller.degradeNotice).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears the stand-down cue the moment monitoring resumes', async () => {
    vi.useFakeTimers();
    try {
      const test = mount({ degrade: true });
      await vi.advanceTimersByTimeAsync(0);
      flushSync();
      test.setDepth(reading({ meters: undefined }));
      expect(test.degradeEvents).toEqual(['start']);
      expect(test.controller.degradeNotice).toBe(
        'Shallow water watch paused: no usable depth reading.',
      );

      test.setDepth(reading({ meters: 5 }));
      expect(test.degradeEvents).toEqual(['start', 'stop']);
      expect(test.controller.degradeNotice).toBe('');
      // The cleared timers stay cleared: nothing fires later to contradict the live watch.
      await vi.advanceTimersByTimeAsync(30_000);
      expect(test.degradeEvents).toEqual(['start', 'stop']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never chirps for a watch that was not monitoring in the first place', async () => {
    vi.useFakeTimers();
    try {
      const test = mount({
        degrade: true,
        depth: reading({ meters: undefined, source: undefined }),
      });
      await vi.advanceTimersByTimeAsync(0);
      flushSync();
      expect(test.controller.monitorState).toBe('no-source');

      // Paused to paused is not a stand-down: the session never had a live watch to lose.
      test.setDepth(reading({ meters: 5, stale: true }));
      expect(test.degradeEvents).toEqual([]);
      expect(test.controller.degradeNotice).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('publishes the effective limit to the winning path and reads the zone back as the authority', async () => {
    const test = mount({ token: 'tok-1' });
    await flushPromises();
    flushSync();
    test.thresholds.set({ ...test.thresholds.value, shallowDepthMeters: 5 });
    flushSync();
    expect(test.controller.zonePublish.winningPath).toBe(KEEL_PATH);
    expect(test.controller.zonePublish.effectiveLimitMeters).toBe(5);

    // A stateful server fake: the PUT stores the zones and later meta GETs serve them, which is
    // what the live server does (it applies the meta in memory before answering 202).
    let stored: unknown;
    const server = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT' && url.endsWith('/meta/zones')) {
        stored = (JSON.parse(String(init.body)) as { value: unknown }).value;
        return jsonResponse(202, { state: 'PENDING', statusCode: 202 });
      }
      return stored !== undefined && url.includes('belowKeel/meta')
        ? jsonResponse(200, { zones: stored })
        : jsonResponse(404, {});
    });
    vi.stubGlobal('fetch', server);

    await test.controller.zonePublish.publish();
    flushSync();
    expect(test.controller.zonePublish.outcome).toBe('published');
    const putCall = server.mock.calls.find((call) => (call[1] as RequestInit)?.method === 'PUT');
    expect(String(putCall?.[0])).toBe(
      'http://sk/signalk/v1/api/vessels/self/environment/depth/belowKeel/meta/zones',
    );
    expectBearerAuth(putCall?.[1] as RequestInit, 'tok-1');

    // The accepted publish drops the cached meta, and the refetch reads Binnacle's own zone back
    // as the server bound, so the server is immediately the authority.
    await flushPromises();
    flushSync();
    expect(test.controller.serverLimitMeters).toBe(5);
    expect(test.controller.thresholdSource).toBe('server');

    // Boat-wide now means server-governed: lowering the local setting cannot loosen the alarm,
    // and 4 m still fires through the published zone.
    test.thresholds.set({ ...test.thresholds.value, shallowDepthMeters: 3 });
    flushSync();
    expect(test.controller.effectiveLimitMeters).toBe(5);
    test.setDepth(reading({ meters: 4 }));
    expect(test.controller.alarming).toBe(true);
  });

  it('reports unsupported without refetching when the server has no meta write route', async () => {
    const test = mount({ token: 'tok-1' });
    await flushPromises();
    flushSync();
    const callsBefore = test.fetchMock.mock.calls.length;

    // The harness mock answers 404 to the PUT, the shape of a server without the route.
    await test.controller.zonePublish.publish();
    await flushPromises();
    flushSync();
    expect(test.controller.zonePublish.outcome).toBe('unsupported');
    // One fresh read to protect existing zones, then one write.
    expect(test.fetchMock.mock.calls.length).toBe(callsBefore + 2);
  });

  it('publishes nothing when no depth source has ever published', async () => {
    const test = mount({
      token: 'tok-1',
      depth: reading({ meters: undefined, source: undefined, path: TRANSDUCER_PATH }),
    });
    await flushPromises();
    const callsBefore = test.fetchMock.mock.calls.length;
    await test.controller.zonePublish.publish();
    expect(test.controller.zonePublish.outcome).toBe('idle');
    expect(test.fetchMock.mock.calls.length).toBe(callsBefore);
  });
});

describe('shallow acknowledge', () => {
  it('silences the tone, keeps alarming, and names the re-arm depth', async () => {
    const test = mount({ depth: reading({ meters: 10 }) });
    await flushPromises();
    test.setDepth(reading({ meters: 2.5 }));
    expect(test.events).toEqual(['start']);
    test.controller.acknowledge();
    flushSync();
    expect(test.controller.acknowledged).toBe(true);
    expect(test.controller.alarming).toBe(true);
    expect(test.controller.rearmBelowMeters).toBeCloseTo(2.2);
    expect(test.events).toEqual(['start', 'stop']);
  });

  it('sounds again and drops the acknowledgment once the water shoals past the margin', async () => {
    const test = mount({ depth: reading({ meters: 2.5 }) });
    await flushPromises();
    test.controller.acknowledge();
    flushSync();
    test.setDepth(reading({ meters: 2.3 }));
    expect(test.controller.acknowledged).toBe(true);
    expect(test.events).toEqual(['start', 'stop']);
    test.setDepth(reading({ meters: 2.1 }));
    expect(test.controller.acknowledged).toBe(false);
    expect(test.events).toEqual(['start', 'stop', 'start']);
  });

  it('lapses only once a fresh reading clears the limit by the margin', async () => {
    const test = mount({ depth: reading({ meters: 2.5 }) });
    await flushPromises();
    test.controller.acknowledge();
    flushSync();
    test.setDepth(reading({ meters: 3.1 }));
    expect(test.controller.acknowledged).toBe(true);
    test.setDepth(reading({ meters: 3.2 }));
    expect(test.controller.acknowledged).toBe(false);
    test.setDepth(reading({ meters: 2.5 }));
    expect(test.events).toEqual(['start', 'stop', 'start']);
  });

  it('keeps the acknowledgment through a short stale gap', async () => {
    const test = mount({ depth: reading({ meters: 2.5 }) });
    await flushPromises();
    test.controller.acknowledge();
    flushSync();
    test.setDepth(reading({ meters: 6, stale: true }));
    expect(test.controller.acknowledged).toBe(true);
    test.setDepth(reading({ meters: 2.5 }));
    expect(test.controller.acknowledged).toBe(true);
    expect(test.events).toEqual(['start', 'stop']);
  });

  it('holds the acknowledgment while a server zone keeps alarming above the local limit', async () => {
    // An open-topped alarm band: no upper bound, so the local 3 m limit stays the displayed one.
    const test = mount({
      depth: reading({ meters: 2.5 }),
      zones: [{ lower: 0, state: 'alarm' }],
    });
    await flushPromises();
    test.setDepth(reading({ meters: 2.5 }));
    test.controller.acknowledge();
    flushSync();
    test.setDepth(reading({ meters: 4 }));
    expect(test.controller.alarming).toBe(true);
    expect(test.controller.acknowledged).toBe(true);
    expect(test.controller.insideServerZone).toBe(true);
  });

  it('lets an acknowledgment lapse once the watch has been paused for a minute', async () => {
    // A long sounder gap means the boat may be somewhere else entirely by the time depth returns,
    // so the acknowledgment given before the gap must not vouch for the new water.
    const test = mount({ depth: reading({ meters: 2.5 }) });
    await flushPromises();
    vi.useFakeTimers();
    try {
      test.controller.acknowledge();
      flushSync();
      test.setDepth(reading({ meters: 2.5, stale: true }));
      vi.advanceTimersByTime(59_000);
      flushSync();
      expect(test.controller.acknowledged).toBe(true);
      vi.advanceTimersByTime(2_000);
      flushSync();
      expect(test.controller.acknowledged).toBe(false);
      test.setDepth(reading({ meters: 2.7 }));
      expect(test.events).toEqual(['start', 'stop', 'start']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores acknowledge while the watch is not alarming', async () => {
    const test = mount({ depth: reading({ meters: 10 }) });
    await flushPromises();
    test.controller.acknowledge();
    flushSync();
    expect(test.controller.acknowledged).toBe(false);
  });

  it('exposes the governing depth and its datum for the strip', async () => {
    const test = mount({ depth: reading({ meters: 2.5 }) });
    await flushPromises();
    expect(test.controller.depthMeters).toBe(2.5);
    expect(test.controller.depthSource).toBe('keel');
    test.setDepth(reading({ meters: 2.5, stale: true }));
    expect(test.controller.depthMeters).toBeUndefined();
  });
});

describe('shallow acknowledge review fixes', () => {
  it('goes quiet in the live region once acknowledged and speaks again on further shoaling', async () => {
    const test = mount({ depth: reading({ meters: 2.5 }) });
    await flushPromises();
    expect(test.controller.alert).not.toBe('');
    test.controller.acknowledge();
    flushSync();
    test.setDepth(reading({ meters: 2.4 }));
    expect(test.controller.alert).toBe('');
    test.setDepth(reading({ meters: 2.1 }));
    expect(test.controller.alert).not.toBe('');
  });

  it('lapses once the water has stayed above the limit for a minute, even inside the margin', async () => {
    const test = mount({ depth: reading({ meters: 2.5 }) });
    await flushPromises();
    vi.useFakeTimers();
    try {
      test.controller.acknowledge();
      flushSync();
      test.setDepth(reading({ meters: 3.1 }));
      vi.advanceTimersByTime(61_000);
      flushSync();
      expect(test.controller.acknowledged).toBe(false);
      test.setDepth(reading({ meters: 2.9 }));
      expect(test.events).toEqual(['start', 'stop', 'start']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps counting the pause across a change between paused states', async () => {
    const test = mount({ depth: reading({ meters: 2.5 }) });
    await flushPromises();
    vi.useFakeTimers();
    try {
      test.controller.acknowledge();
      flushSync();
      test.setDepth(reading({ meters: 2.5, stale: true }));
      vi.advanceTimersByTime(30_000);
      test.setDepth(reading({ meters: undefined }));
      vi.advanceTimersByTime(31_000);
      flushSync();
      expect(test.controller.acknowledged).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts a re-sound after further shoaling as a new raise', async () => {
    const test = mount({ depth: reading({ meters: 2.5 }) });
    await flushPromises();
    expect(test.controller.reraiseCount).toBe(0);
    test.controller.acknowledge();
    flushSync();
    test.setDepth(reading({ meters: 2.1 }));
    expect(test.controller.reraiseCount).toBe(1);
  });
});
