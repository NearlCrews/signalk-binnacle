import { flushSync } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Assessment } from '$entities/collision';
import { type ActiveNotification, NotificationsStore } from '$entities/notifications';
import * as signalk from '$shared/signalk';
import { createFrameFactory } from '$shared/testing';
import { createNotificationsController } from './notifications-controller.svelte';

const flushPromises = () => new Promise<void>((r) => setTimeout(r, 0));

vi.mock('$shared/signalk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$shared/signalk')>()),
  acknowledgeNotification: vi.fn(),
  acknowledgeAllNotifications: vi.fn(),
  postNotification: vi.fn(),
  resolveNotification: vi.fn(),
  silenceNotification: vi.fn(),
  silenceAllNotifications: vi.fn(),
  fetchRaisedNotificationsById: vi.fn(),
  fetchRaisedNotificationsTree: vi.fn(),
  updateNotification: vi.fn(),
}));

const DANGER: Assessment = {
  unassessed: [],
  worst: 'danger',
  contacts: [
    {
      id: 'vessels.123456789',
      name: 'Tug',
      position: { latitude: 42, longitude: -83 },
      cpaMeters: 100,
      tcpaSeconds: 60,
      severity: 'danger',
      source: 'provider',
    },
  ],
};

const CLEAR: Assessment = { unassessed: [], worst: 'clear', contacts: [] };

const WARNING: Assessment = {
  unassessed: [],
  worst: 'warning',
  contacts: [{ ...DANGER.contacts[0], severity: 'warning' }],
};

// Nothing grades as a risk, but only because a vessel's closest approach cannot be computed.
const UNASSESSED: Assessment = {
  unassessed: [{ ...DANGER.contacts[0], reason: 'own-fix-lost' }],
  worst: 'clear',
  contacts: [],
};

function setup(
  options: {
    assessment?: Assessment;
    // The collision alarm is turned off on this display.
    alarmOff?: boolean;
    apiAvailable?: boolean;
    writeBlocked?: boolean;
    timeTravelActive?: boolean;
    suppressed?: boolean;
    escalating?: boolean;
    lookoutLive?: boolean;
    mobActive?: boolean;
    ownedDepthPath?: string;
    notifications?: unknown[];
    notificationsStore?: NotificationsStore;
  } = {},
) {
  const assessment = options.assessment ?? DANGER;
  const collisionMute = {
    active: false,
    remainingMs: 120_000,
    toggle: vi.fn(() => {
      collisionMute.active = !collisionMute.active;
    }),
  };
  const client = { publish: vi.fn(async () => undefined) };
  const lookoutAlarm = { update: vi.fn() };
  const genericAlarm = {
    update: vi.fn(),
    muteActiveHere: vi.fn<() => readonly ActiveNotification[]>(() => []),
    sounding: false,
    locallyMuted: false,
  };
  const timeTravel = { active: options.timeTravelActive ?? false, exit: vi.fn() };
  const mob = { active: options.mobActive ?? false };
  const log = vi.fn();
  const controller = createNotificationsController({
    origin: 'http://sk',
    token: () => 'token',
    notificationsApi: () => options.apiAvailable ?? true,
    writeBlocked: () => options.writeBlocked ?? false,
    selfContext: () => undefined,
    lookoutLive: () => options.lookoutLive ?? true,
    client: client as never,
    collision: {
      assessment,
      alarmAssessment: options.alarmOff ? CLEAR : assessment,
      suppressed: options.suppressed ?? false,
      escalating: options.escalating ?? false,
    } as never,
    collisionMute: collisionMute as never,
    lookoutAlarm: lookoutAlarm as never,
    anchor: { watching: false } as never,
    notificationsStore:
      options.notificationsStore ?? ({ list: () => options.notifications ?? [] } as never),
    companionStatus: { state: 'ready', down: false } as never,
    timeTravel: timeTravel as never,
    mob: mob as never,
    genericAlarm: genericAlarm as never,
    ownedDepthNotificationPath: () => options.ownedDepthPath,
    anchorNotificationCovered: () => true,
    log,
  });
  return {
    log,
    client,
    collisionMute,
    controller,
    genericAlarm,
    lookoutAlarm,
    timeTravel,
  };
}

const mountedCleanups: Array<() => void> = [];

function mount(options: Parameters<typeof setup>[0] = {}) {
  let test!: ReturnType<typeof setup>;
  let disposeRoot!: () => void;
  flushSync(() => {
    disposeRoot = $effect.root(() => {
      test = setup(options);
    });
  });
  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    test.controller.dispose();
    disposeRoot();
  };
  mountedCleanups.push(cleanup);
  return test;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(signalk.postNotification).mockResolvedValue('alert-1');
  vi.mocked(signalk.resolveNotification).mockResolvedValue(true);
  vi.mocked(signalk.updateNotification).mockResolvedValue('updated');
  vi.mocked(signalk.silenceNotification).mockResolvedValue('completed');
  vi.mocked(signalk.acknowledgeNotification).mockResolvedValue('completed');
  vi.mocked(signalk.acknowledgeAllNotifications).mockResolvedValue('completed');
  vi.mocked(signalk.silenceAllNotifications).mockResolvedValue('completed');
});

afterEach(() => {
  for (const cleanup of mountedCleanups.splice(0).reverse()) cleanup();
  vi.useRealTimers();
});

describe('createNotificationsController', () => {
  it('uses the id-keyed list on initial open even before capability discovery resolves', async () => {
    const store = new signalk.SignalKStore();
    const notificationsStore = new NotificationsStore(store);
    const test = mount({ notificationsStore, apiAvailable: false, assessment: CLEAR });
    const path = 'notifications.fire';
    vi.mocked(signalk.fetchRaisedNotificationsById).mockResolvedValueOnce(
      new Map([
        [
          path,
          [
            { id: 'one', state: 'emergency' },
            { id: 'two', state: 'alarm' },
          ],
        ],
      ]),
    );
    await test.controller.reconcileAfterReconnect('token', true);
    expect(signalk.fetchRaisedNotificationsTree).not.toHaveBeenCalled();
    expect(notificationsStore.list()[0]?.id).toBe('one');
  });

  it('restores a newly raised legacy alarm and ignores an older reconnect snapshot', async () => {
    const store = new signalk.SignalKStore();
    const notificationsStore = new NotificationsStore(store);
    const test = mount({ notificationsStore, apiAvailable: false, assessment: CLEAR });
    let finish!: (entries: Map<string, Record<string, unknown>>) => void;
    vi.mocked(signalk.fetchRaisedNotificationsTree)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValueOnce(new Map([['notifications.fire', { state: 'emergency' }]]));
    const first = test.controller.reconcileAfterReconnect('token');
    await test.controller.reconcileAfterReconnect('token');
    finish(new Map());
    await first;
    expect(notificationsStore.list()[0]).toMatchObject({
      path: 'notifications.fire',
      state: 'emergency',
      activation: 1,
    });
  });

  it('bounds missing echo confirmation, refreshes once, and reports an unchanged alarm honestly', async () => {
    vi.useFakeTimers();
    const store = new signalk.SignalKStore();
    const value = {
      id: 'alarm-id',
      state: 'alarm',
      message: 'Bilge high',
      status: { canSilence: true, canAcknowledge: true },
    };
    store.applyFrame(createFrameFactory()({ 'notifications.bilge': value }));
    const notificationsStore = new NotificationsStore(store);
    const test = mount({ notificationsStore });
    vi.mocked(signalk.fetchRaisedNotificationsById).mockResolvedValue(
      new Map([['notifications.bilge', value]]),
    );
    const action = test.controller.onSilenceNotification(notificationsStore.list()[0]);
    await vi.advanceTimersByTimeAsync(3_000);
    await action;
    expect(signalk.fetchRaisedNotificationsById).toHaveBeenCalledOnce();
    expect(test.controller.alarmActionError).toContain('unconfirmed');
    expect(notificationsStore.list()[0].silenced).not.toBe(true);
    expect(test.log.mock.calls.filter(([entry]) => entry.kind === 'silenced')).toHaveLength(0);
  });

  it('confirms from the stream without waiting for a REST refresh', async () => {
    vi.useFakeTimers();
    const store = new signalk.SignalKStore();
    const frame = createFrameFactory();
    const value = {
      id: 'alarm-id',
      state: 'alarm',
      message: 'Bilge high',
      status: { canSilence: true },
    };
    store.applyFrame(frame({ 'notifications.bilge': value }));
    const notificationsStore = new NotificationsStore(store);
    const test = mount({ notificationsStore });
    const action = test.controller.onSilenceNotification(notificationsStore.list()[0]);
    await Promise.resolve();
    store.applyFrame(
      frame({ 'notifications.bilge': { ...value, status: { ...value.status, silenced: true } } }),
    );
    flushSync();
    await action;
    expect(signalk.fetchRaisedNotificationsById).not.toHaveBeenCalled();
    expect(test.controller.alarmActionError).toBeUndefined();
    expect(test.log).toHaveBeenCalledWith(expect.objectContaining({ kind: 'silenced' }));
  });

  it('accepts refreshed status after a missing echo without clearing a raised condition', async () => {
    vi.useFakeTimers();
    const store = new signalk.SignalKStore();
    const value = {
      id: 'alarm-id',
      state: 'emergency',
      message: 'Fire',
      status: { canAcknowledge: true },
    };
    store.applyFrame(createFrameFactory()({ 'notifications.fire': value }));
    const notificationsStore = new NotificationsStore(store);
    const test = mount({ notificationsStore });
    vi.mocked(signalk.fetchRaisedNotificationsById).mockResolvedValue(
      new Map([
        ['notifications.fire', { ...value, status: { ...value.status, acknowledged: true } }],
      ]),
    );
    const action = test.controller.onAcknowledgeNotification(notificationsStore.list()[0]);
    await vi.advanceTimersByTimeAsync(3_000);
    await action;
    expect(notificationsStore.list()[0]).toMatchObject({ state: 'emergency', acknowledged: true });
    expect(test.controller.alarmActionError).toBeUndefined();
  });

  it('falls back to a Signal K delta and updates the audible alarm when the API is absent', async () => {
    const test = mount({ apiAvailable: false });
    await Promise.resolve();

    expect(test.client.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        updates: [
          expect.objectContaining({
            values: [
              expect.objectContaining({
                path: 'notifications.navigation.collision',
                value: expect.objectContaining({ state: 'alarm' }),
              }),
            ],
          }),
        ],
      }),
    );
    expect(test.lookoutAlarm.update).toHaveBeenCalledWith('danger', false, false, false, false);
  });

  it('exits time travel immediately for MOB or unsuppressed collision danger', () => {
    const test = mount({ timeTravelActive: true, mobActive: true });
    expect(test.timeTravel.exit).toHaveBeenCalledOnce();
  });

  it('exits playback for an escalating danger despite an existing acknowledgment', () => {
    const test = mount({ timeTravelActive: true, suppressed: true, escalating: true });
    expect(test.timeTravel.exit).toHaveBeenCalledOnce();
    const quiet = mount({ timeTravelActive: true, suppressed: true, escalating: false });
    expect(quiet.timeTravel.exit).not.toHaveBeenCalled();
  });

  it('stays quiet everywhere while the collision alarm is off, even for an escalating danger', async () => {
    const test = mount({ alarmOff: true, escalating: true, timeTravelActive: true });
    await Promise.resolve();
    expect(test.lookoutAlarm.update).toHaveBeenCalledWith('clear', false, false, true, false);
    expect(test.controller.collisionAlert).toBe('');
    expect(test.client.publish).not.toHaveBeenCalled();
    expect(test.timeTravel.exit).not.toHaveBeenCalled();
  });

  it('raises the boat-wide alert again when another station clears it, once per clear', async () => {
    const path = 'notifications.navigation.collision';
    const frame = createFrameFactory();
    const alarm = { state: 'alarm', method: ['visual', 'sound'], message: 'Collision danger' };
    const normal = { state: 'normal', method: [], message: 'No collision risk' };
    const relay = (store: signalk.SignalKStore, value: unknown) => {
      store.applyFrame(frame({ [path]: value }));
      flushSync();
    };

    const store = new signalk.SignalKStore();
    const test = mount({ apiAvailable: false, notificationsStore: new NotificationsStore(store) });
    await flushPromises();
    expect(test.client.publish).toHaveBeenCalledTimes(1);
    relay(store, alarm);
    await flushPromises();
    expect(test.client.publish).toHaveBeenCalledTimes(1);
    relay(store, normal);
    await flushPromises();
    expect(test.client.publish).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(test.client.publish.mock.lastCall)).toContain('"state":"alarm"');

    // The station whose alarm is off has nothing to stand behind, so it never answers.
    const quietStore = new signalk.SignalKStore();
    const quiet = mount({
      alarmOff: true,
      apiAvailable: false,
      notificationsStore: new NotificationsStore(quietStore),
    });
    relay(quietStore, alarm);
    relay(quietStore, normal);
    await flushPromises();
    expect(quiet.client.publish).not.toHaveBeenCalled();
  });

  it('counts the depth alarm the shallow monitor claims among the standing alarms', () => {
    const depth = 'notifications.environment.depth.belowKeel';
    const notifications = [{ path: depth, state: 'alarm', message: 'Shallow', activation: 1 }];
    const test = mount({ ownedDepthPath: depth, notifications });
    expect(test.controller.genericAlarms).toEqual([]);
    expect(test.controller.standingAlarms.map(({ path }) => path)).toEqual([depth]);
  });

  it('records only the newly muted notification activations returned by the local alarm', () => {
    const test = mount();
    test.genericAlarm.muteActiveHere.mockReturnValueOnce([
      {
        path: 'notifications.bilge',
        message: 'Bilge high',
        state: 'alarm',
        activation: 1,
      } as ActiveNotification,
    ]);
    test.controller.muteGenericHere();
    test.controller.muteGenericHere();
    expect(test.log.mock.calls.filter(([event]) => event.kind === 'muted')).toEqual([
      [
        {
          kind: 'muted',
          label: 'Bilge high',
          source: 'notifications.bilge',
          detail: 'On this device only.',
        },
      ],
    ]);
  });

  it('records bulk actions only after the server confirms them', async () => {
    const test = mount();
    vi.mocked(signalk.silenceAllNotifications).mockResolvedValueOnce('failed');
    void test.controller.onSilenceAllNotifications();
    await vi.waitFor(() => expect(test.controller.alarmActionError).toContain('Could not silence'));
    expect(test.log.mock.calls.filter(([event]) => event.kind === 'silenced')).toHaveLength(0);
    void test.controller.onAcknowledgeAllNotifications();
    await vi.waitFor(() =>
      expect(test.log).toHaveBeenCalledWith({ kind: 'acknowledged', label: 'All active alarms' }),
    );
  });

  it('keeps a device mute but explains when boat-wide silence is write-blocked', async () => {
    const test = mount({ writeBlocked: true });
    await vi.waitFor(() => expect(signalk.postNotification).toHaveBeenCalledOnce());

    test.controller.toggleCollisionMute();

    expect(test.collisionMute.active).toBe(true);
    expect(test.controller.alarmActionError).toContain('Server write access is needed');
    expect(signalk.silenceNotification).not.toHaveBeenCalled();
  });

  it('surfaces unsupported and failed notification actions', async () => {
    const test = mount();
    vi.mocked(signalk.silenceNotification).mockResolvedValueOnce('unsupported');
    void test.controller.onSilenceNotification({ id: 'n1' } as never);
    await vi.waitFor(() => expect(test.controller.alarmActionError).toContain('unavailable'));

    vi.mocked(signalk.acknowledgeNotification).mockResolvedValueOnce('failed');
    void test.controller.onAcknowledgeNotification({ id: 'n1' } as never);
    await vi.waitFor(() =>
      expect(test.controller.alarmActionError).toContain('Could not acknowledge'),
    );
    expect(
      test.log.mock.calls.filter(([event]) => ['silenced', 'acknowledged'].includes(event.kind)),
    ).toHaveLength(0);
    void test.controller.onAcknowledgeNotification({
      id: 'n1',
      path: 'notifications.test',
      value: { state: 'alarm', message: 'Engine hot' },
    } as never);
    await vi.waitFor(() =>
      expect(test.log).toHaveBeenCalledWith(expect.objectContaining({ kind: 'acknowledged' })),
    );
  });

  it('keeps a non-audible warning out of the assertive live region', () => {
    const test = mount({
      notifications: [
        { path: 'notifications.environment.wind', state: 'warn', message: 'Gust', activation: 1 },
      ],
    });
    expect(test.controller.genericAlarms).toHaveLength(1);
    expect(test.controller.notificationAlert).toBe('');
  });

  it('lists an acknowledged alarm without announcing it', () => {
    const test = mount({
      notifications: [
        {
          path: 'notifications.electrical.fire',
          state: 'emergency',
          message: 'Engine room fire',
          acknowledged: true,
        },
      ],
    });
    expect(test.controller.genericAlarms).toHaveLength(1);
    expect(test.controller.notificationAlert).toBe('');
  });

  it('announces a raised alarm in helm voice, worst grade first', () => {
    const test = mount({
      notifications: [
        { path: 'notifications.environment.wind', state: 'warn', message: 'Gust', activation: 1 },
        { path: 'notifications.propulsion.oil', state: 'alarm', message: 'Oil pressure' },
        { path: 'notifications.electrical.fire', state: 'emergency', message: 'Engine room fire' },
      ],
    });
    expect(test.controller.notificationAlert).toBe(
      'Emergency: Engine room fire. Open Alarms for details.',
    );

    const alarmOnly = mount({
      notifications: [
        { path: 'notifications.propulsion.oil', state: 'alarm', message: 'Oil pressure' },
      ],
    });
    expect(alarmOnly.controller.notificationAlert).toBe(
      'Alarm: Oil pressure. Open Alarms for details.',
    );
  });

  it('drives the generic alarm from the store list and exposes its state and mute', () => {
    const test = mount();
    expect(test.genericAlarm.update).toHaveBeenCalledWith([]);
    expect(test.controller.genericAlarms).toEqual([]);
    expect(test.controller.genericSounding).toBe(false);
    expect(test.controller.genericLocallyMuted).toBe(false);
    test.controller.muteGenericHere();
    expect(test.genericAlarm.muteActiveHere).toHaveBeenCalledOnce();
  });

  describe('a danger alarm whose display went away', () => {
    const path = 'notifications.navigation.collision';
    const MINUTE = 60_000;
    const abandoned = {
      id: 'left-behind',
      state: 'alarm',
      method: [],
      message: 'Collision danger: Tug CPA 0.29 nm, TCPA 9 min',
      status: { acknowledged: true, canClear: true },
    };

    function watch(options: Parameters<typeof mount>[0] = {}, value: unknown = abandoned) {
      vi.useFakeTimers();
      const store = new signalk.SignalKStore();
      const frame = createFrameFactory();
      const relay = (next: unknown) => {
        store.applyFrame(frame({ [path]: next }));
        flushSync();
      };
      relay(value);
      const test = mount({
        assessment: CLEAR,
        notificationsStore: new NotificationsStore(store),
        ...options,
      });
      return { ...test, relay };
    }

    it('ends the alarm once it has gone unrefreshed with no danger in sight', async () => {
      watch();
      await vi.advanceTimersByTimeAsync(2 * MINUTE);
      expect(signalk.resolveNotification).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2 * MINUTE);
      expect(signalk.resolveNotification).toHaveBeenCalledExactlyOnceWith(
        'http://sk',
        'token',
        'left-behind',
      );
    });

    it('leaves an alarm alone while another display keeps refreshing it', async () => {
      const { relay } = watch();
      for (let tcpa = 8; tcpa > 0; tcpa -= 1) {
        await vi.advanceTimersByTimeAsync(2 * MINUTE);
        relay({ ...abandoned, message: `Collision danger: Tug CPA 0.29 nm, TCPA ${tcpa} min` });
      }
      expect(signalk.resolveNotification).not.toHaveBeenCalled();
    });

    it.each([
      ['this display sees danger', { assessment: DANGER }],
      ['this display sees danger with its alarm off', { assessment: DANGER, alarmOff: true }],
      ['this display still sees a warning', { assessment: WARNING }],
      ['this display cannot assess a vessel', { assessment: UNASSESSED }],
      ['the lookout is not live', { lookoutLive: false }],
      ['writes are blocked', { writeBlocked: true }],
      ['the Notifications API is absent', { apiAvailable: false }],
    ])('leaves the alarm up while %s', async (_label, options) => {
      watch(options);
      await vi.advanceTimersByTimeAsync(10 * MINUTE);
      expect(signalk.resolveNotification).not.toHaveBeenCalledWith(
        'http://sk',
        'token',
        'left-behind',
      );
    });

    it.each([
      ['another producer raised', { ...abandoned, message: 'Radar guard zone' }],
      [
        'names a radar target other displays may not see',
        { ...abandoned, message: 'Collision danger: Radar 7 CPA 0.10 nm, TCPA 3 min' },
      ],
      ['the server cannot clear', { ...abandoned, status: { canClear: false } }],
    ])('leaves an alarm that %s', async (_label, value) => {
      watch({}, value);
      await vi.advanceTimersByTimeAsync(10 * MINUTE);
      expect(signalk.resolveNotification).not.toHaveBeenCalled();
    });

    it('does not count time the page spent suspended', async () => {
      watch();
      // One tick short of the end, so the overdue tick that fires on waking would be the last.
      await vi.advanceTimersByTimeAsync(2.75 * MINUTE);
      vi.setSystemTime(Date.now() + 60 * MINUTE);
      await vi.advanceTimersByTimeAsync(2 * MINUTE);
      expect(signalk.resolveNotification).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2 * MINUTE);
      expect(signalk.resolveNotification).toHaveBeenCalledOnce();
    });

    it('ends an alarm that was raised again, refreshed, and abandoned again', async () => {
      const { relay } = watch();
      await vi.advanceTimersByTimeAsync(4 * MINUTE);
      relay({ ...abandoned, state: 'normal' });
      relay({ ...abandoned, message: 'Collision danger: Tug CPA 0.20 nm, TCPA 5 min' });
      await vi.advanceTimersByTimeAsync(4 * MINUTE);
      expect(signalk.resolveNotification).toHaveBeenCalledTimes(2);
    });

    it('keeps watching when a clear fails after the alarm dropped out of view and back', async () => {
      let refuse!: (resolved: boolean) => void;
      vi.mocked(signalk.resolveNotification).mockImplementationOnce(
        () => new Promise((resolve) => (refuse = resolve)),
      );
      const { relay } = watch();
      await vi.advanceTimersByTimeAsync(3 * MINUTE);
      expect(signalk.resolveNotification).toHaveBeenCalledOnce();
      relay({ ...abandoned, state: 'normal' });
      relay(abandoned);
      refuse(false);
      await vi.advanceTimersByTimeAsync(4 * MINUTE);
      expect(signalk.resolveNotification).toHaveBeenCalledTimes(2);
    });

    it('ends each alarm once, so a display that raises it again keeps it', async () => {
      const { relay } = watch();
      await vi.advanceTimersByTimeAsync(4 * MINUTE);
      relay({ ...abandoned, state: 'normal' });
      relay(abandoned);
      await vi.advanceTimersByTimeAsync(10 * MINUTE);
      expect(signalk.resolveNotification).toHaveBeenCalledOnce();
    });

    it('tries again after the server refuses', async () => {
      vi.mocked(signalk.resolveNotification).mockResolvedValueOnce(false);
      watch();
      await vi.advanceTimersByTimeAsync(4 * MINUTE);
      expect(signalk.resolveNotification).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(3 * MINUTE);
      expect(signalk.resolveNotification).toHaveBeenCalledTimes(2);
    });

    it('stops watching when the page is torn down', async () => {
      watch();
      mountedCleanups.at(-1)?.();
      await vi.advanceTimersByTimeAsync(10 * MINUTE);
      expect(signalk.resolveNotification).not.toHaveBeenCalled();
    });
  });
});
