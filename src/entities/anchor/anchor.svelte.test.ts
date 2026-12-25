import { describe, expect, it } from 'vitest';
import { OwnVessel } from '$entities/vessel';
import { SignalKStore } from '$shared/signalk';
import { createFakeStorage, createFrameFactory } from '$shared/testing';
import { AnchorWatch } from './anchor.svelte';
import { DEFAULT_RADIUS_M } from './anchor-geometry';

const frame = createFrameFactory();

// About 111 meters per 0.001 degree of latitude, so these fixes sit well outside a 50 m radius.
const ANCHOR = { latitude: 0, longitude: 0 };
const INSIDE = { latitude: 0.0002, longitude: 0 };
const OUTSIDE = { latitude: 0.001, longitude: 0 };

function setup(seed?: Record<string, string>) {
  const store = new SignalKStore();
  const vessel = new OwnVessel(store);
  const anchor = new AnchorWatch(store, vessel, undefined, createFakeStorage(seed));
  const fix = (position: { latitude: number; longitude: number }) => {
    store.applyFrame(frame({ 'navigation.position': position }));
    anchor.updateFix();
  };
  return { store, anchor, fix };
}

describe('AnchorWatch (client mode)', () => {
  it('exposes one action sequence per accepted client drag acknowledgment', () => {
    const { anchor } = setup({
      'binnacle:anchor-watch': JSON.stringify({
        position: ANCHOR,
        radiusMeters: 50,
        dragging: true,
      }),
    });
    expect(anchor.localAcknowledgeSequence).toBe(0);
    expect(anchor.dragging).toBe(true);
    anchor.acknowledge();
    expect(anchor.dragging).toBe(false);
    expect(anchor.acknowledged).toBe(false);
    expect(anchor.localAcknowledgeSequence).toBe(1);
    anchor.acknowledge();
    expect(anchor.localAcknowledgeSequence).toBe(1);
  });
  it('starts off, drops at a position, and raises clean', () => {
    const { anchor } = setup();
    expect(anchor.mode).toBe('off');
    anchor.dropLocal(ANCHOR, 50);
    expect(anchor.mode).toBe('client');
    expect(anchor.position).toEqual(ANCHOR);
    expect(anchor.radiusMeters).toBe(50);
    anchor.raiseLocal();
    expect(anchor.mode).toBe('off');
    expect(anchor.position).toBeUndefined();
  });

  it('reports the live distance from the anchor to the boat', () => {
    const { anchor, fix } = setup();
    anchor.dropLocal(ANCHOR, 50);
    fix(OUTSIDE);
    expect(anchor.distanceMeters).toBeCloseTo(111.19, 0);
  });

  it('reports fixLost and degraded when the fix goes stale during a client watch', () => {
    const store = new SignalKStore();
    const clock = $state({ now: 100_000 });
    const vessel = new OwnVessel(store, clock);
    const anchor = new AnchorWatch(store, vessel, undefined, createFakeStorage());
    // A local frame factory aligned with the clock, so the fix starts fresh, not already stale.
    const freshFrame = createFrameFactory(99_000);
    store.applyFrame(freshFrame({ 'navigation.position': INSIDE }));
    anchor.dropLocal(ANCHOR, 50);
    expect(anchor.fixLost).toBe(false);
    expect(anchor.degraded).toBe(false);
    // The fix dropout passes the staleness window: client drag detection is silently dead.
    clock.now += 60_000;
    expect(anchor.fixLost).toBe(true);
    expect(anchor.degraded).toBe(true);
  });

  it('sounds the fix-lost alarm after the grace and holds an acknowledge until the fix returns', () => {
    const store = new SignalKStore();
    const clock = $state({ now: 100_000 });
    const vessel = new OwnVessel(store, clock);
    const anchor = new AnchorWatch(store, vessel, clock, createFakeStorage());
    store.applyFrame(createFrameFactory(99_000)({ 'navigation.position': INSIDE }));
    anchor.dropLocal(ANCHOR, 50);
    anchor.updateFix();
    expect(anchor.degradedCause).toBeUndefined();
    expect(anchor.blindAlarm).toBe(false);

    // The fix dropout passes the staleness window: the cause reports at once, the tone waits.
    clock.now += 60_000;
    anchor.updateFix();
    expect(anchor.degradedCause).toBe('fix-lost');
    expect(anchor.blindAlarm).toBe(false);
    clock.now += 30_000;
    expect(anchor.blindAlarm).toBe(true);
    expect(anchor.blindAcknowledged).toBe(false);

    // Acknowledge silences the episode for as long as the loss continues.
    anchor.acknowledge();
    expect(anchor.blindAcknowledged).toBe(true);
    clock.now += 60_000;
    expect(anchor.blindAcknowledged).toBe(true);

    // A single returning fix does not end the episode: the next dropout is the struggling
    // receiver this alarm exists for, so the tone re-arms immediately instead of waiting out a
    // fresh grace, and the acknowledge given for this episode keeps being honored.
    store.applyFrame(createFrameFactory(clock.now - 1_000)({ 'navigation.position': INSIDE }));
    anchor.updateFix();
    expect(anchor.degradedCause).toBeUndefined();
    expect(anchor.blindAcknowledged).toBe(false);
    clock.now += 60_000;
    anchor.updateFix();
    expect(anchor.degradedCause).toBe('fix-lost');
    expect(anchor.blindAlarm).toBe(true);
    expect(anchor.blindAcknowledged).toBe(true);

    // A recovery that holds past the recovery window truly ends the episode: the acknowledge
    // re-arms and the next loss waits out the full grace again.
    for (let i = 0; i < 4; i += 1) {
      clock.now += 10_000;
      store.applyFrame(createFrameFactory(clock.now - 1_000)({ 'navigation.position': INSIDE }));
      anchor.updateFix();
    }
    expect(anchor.degradedCause).toBeUndefined();
    clock.now += 60_000;
    anchor.updateFix();
    expect(anchor.degradedCause).toBe('fix-lost');
    expect(anchor.blindAlarm).toBe(false);
    clock.now += 30_000;
    expect(anchor.blindAlarm).toBe(true);
    expect(anchor.blindAcknowledged).toBe(false);
  });

  it('ignores an acknowledge tapped before the fix-lost tone has armed', () => {
    const store = new SignalKStore();
    const clock = $state({ now: 100_000 });
    const vessel = new OwnVessel(store, clock);
    const anchor = new AnchorWatch(store, vessel, clock, createFakeStorage());
    store.applyFrame(createFrameFactory(99_000)({ 'navigation.position': INSIDE }));
    anchor.dropLocal(ANCHOR, 50);
    anchor.updateFix();

    // The strip appears with the cause, well before the tone: a tap here must not silently
    // disarm the alarm the grace is still counting toward.
    clock.now += 60_000;
    anchor.updateFix();
    expect(anchor.degradedCause).toBe('fix-lost');
    expect(anchor.blindAlarm).toBe(false);
    anchor.acknowledge();
    expect(anchor.blindAcknowledged).toBe(false);
    clock.now += 30_000;
    expect(anchor.blindAlarm).toBe(true);
    expect(anchor.blindAcknowledged).toBe(false);

    // Once sounding, the acknowledge lands.
    anchor.acknowledge();
    expect(anchor.blindAcknowledged).toBe(true);
  });

  it('latches dragging after three consecutive fixes outside the radius', () => {
    const { anchor, fix } = setup();
    anchor.dropLocal(ANCHOR, 50);
    fix(OUTSIDE);
    fix(OUTSIDE);
    expect(anchor.dragging).toBe(false);
    fix(OUTSIDE);
    expect(anchor.dragging).toBe(true);
  });

  it('does not latch on scattered breaches separated by inside fixes', () => {
    const { anchor, fix } = setup();
    anchor.dropLocal(ANCHOR, 50);
    fix(OUTSIDE);
    fix(OUTSIDE);
    fix(INSIDE);
    fix(OUTSIDE);
    fix(OUTSIDE);
    expect(anchor.dragging).toBe(false);
  });

  it('keeps the latch when the boat swings back inside, until acknowledged', () => {
    const { anchor, fix } = setup();
    anchor.dropLocal(ANCHOR, 50);
    fix(OUTSIDE);
    fix(OUTSIDE);
    fix(OUTSIDE);
    fix(INSIDE);
    expect(anchor.dragging).toBe(true);
    anchor.acknowledge();
    expect(anchor.dragging).toBe(false);
  });

  it('re-latches after an acknowledge if the boat keeps dragging', () => {
    const { anchor, fix } = setup();
    anchor.dropLocal(ANCHOR, 50);
    fix(OUTSIDE);
    fix(OUTSIDE);
    fix(OUTSIDE);
    anchor.acknowledge();
    expect(anchor.dragging).toBe(false);
    fix(OUTSIDE);
    fix(OUTSIDE);
    fix(OUTSIDE);
    expect(anchor.dragging).toBe(true);
  });

  it('a radius change restarts the breach window', () => {
    const { anchor, fix } = setup();
    anchor.dropLocal(ANCHOR, 50);
    fix(OUTSIDE);
    fix(OUTSIDE);
    anchor.setRadiusLocal(60);
    fix(OUTSIDE);
    fix(OUTSIDE);
    expect(anchor.dragging).toBe(false);
    fix(OUTSIDE);
    expect(anchor.dragging).toBe(true);
  });

  it('persists the watch (including the latch) and restores it on construction', () => {
    const storage = createFakeStorage();
    const store = new SignalKStore();
    const vessel = new OwnVessel(store);
    const first = new AnchorWatch(store, vessel, undefined, storage);
    first.dropLocal(ANCHOR, 42);
    const restored = new AnchorWatch(new SignalKStore(), vessel, undefined, storage);
    expect(restored.mode).toBe('client');
    expect(restored.position).toEqual(ANCHOR);
    expect(restored.radiusMeters).toBe(42);
  });

  it('rejects a corrupted persisted watch', () => {
    const storage = createFakeStorage({
      'binnacle:anchor-watch': JSON.stringify({ position: { latitude: 'x' }, radiusMeters: -1 }),
    });
    const store = new SignalKStore();
    const anchor = new AnchorWatch(store, new OwnVessel(store), undefined, storage);
    expect(anchor.mode).toBe('off');
  });

  it('drops unknown persisted properties instead of re-persisting them forever', () => {
    const storage = createFakeStorage({
      'binnacle:anchor-watch': JSON.stringify({
        position: { latitude: 1, longitude: 2, altitude: 9 },
        radiusMeters: 60,
        dragging: false,
        legacy: true,
      }),
    });
    const store = new SignalKStore();
    const anchor = new AnchorWatch(store, new OwnVessel(store), undefined, storage);
    anchor.setRadiusLocal(70); // any local change re-persists the watch
    expect(JSON.parse(storage.data.get('binnacle:anchor-watch') ?? 'null')).toEqual({
      position: { latitude: 1, longitude: 2 },
      radiusMeters: 70,
      dragging: false,
    });
  });

  it('clamps the radius to the minimum and ignores a non-finite one', () => {
    const { anchor } = setup();
    anchor.dropLocal(ANCHOR, 50);
    anchor.setRadiusLocal(2);
    expect(anchor.radiusMeters).toBe(10);
    anchor.setRadiusLocal(Number.NaN);
    expect(anchor.radiusMeters).toBe(10);
  });

  it('clamps runtime and preferred radii to the persisted maximum', () => {
    const { anchor } = setup();
    expect(() => anchor.dropLocal(ANCHOR, 2_000_000)).not.toThrow();
    expect(anchor.radiusMeters).toBe(1_000_000);
    expect(() => anchor.setRadiusLocal(3_000_000)).not.toThrow();
    expect(anchor.radiusMeters).toBe(1_000_000);
    expect(() => anchor.rememberRadius(4_000_000)).not.toThrow();
    expect(anchor.preferredRadiusMeters).toBe(1_000_000);
  });

  it('remembers the preferred radius for the next drop', () => {
    const { anchor } = setup();
    expect(anchor.preferredRadiusMeters).toBe(DEFAULT_RADIUS_M);
    anchor.rememberRadius(75);
    expect(anchor.preferredRadiusMeters).toBe(75);
    anchor.dropLocal(ANCHOR);
    expect(anchor.radiusMeters).toBe(75);
  });

  it('moving the anchor keeps the watch and restarts detection', () => {
    const { anchor, fix } = setup();
    anchor.dropLocal(ANCHOR, 50);
    fix(OUTSIDE);
    fix(OUTSIDE);
    anchor.movePositionLocal({ latitude: 0.001, longitude: 0 });
    expect(anchor.position).toEqual({ latitude: 0.001, longitude: 0 });
    fix(OUTSIDE);
    expect(anchor.dragging).toBe(false);
  });
});

describe('AnchorWatch (server mode)', () => {
  it('reflects a server watch from the stream cells', () => {
    const { store, anchor } = setup();
    store.applyFrame(
      frame({
        'navigation.anchor.position': ANCHOR,
        'navigation.anchor.maxRadius': 60,
      }),
    );
    expect(anchor.mode).toBe('server');
    expect(anchor.position).toEqual(ANCHOR);
    expect(anchor.radiusMeters).toBe(60);
  });

  it('does not present retained server geometry as current after reconnect', () => {
    const { store, anchor } = setup();
    store.applyFrame({
      ...frame({
        'navigation.anchor.position': ANCHOR,
        'navigation.anchor.maxRadius': 60,
        'notifications.navigation.anchor': { state: 'emergency', message: 'dragging' },
      }),
      generation: 1,
    });
    store.applyFrame({ ...frame({}), generation: 2 });

    expect(anchor.mode).toBe('server');
    expect(anchor.position).toBeUndefined();
    expect(anchor.radiusMeters).toBeUndefined();
    expect(anchor.degraded).toBe(true);
    // Without a clock there is no grace window to wait out, so the cause reports immediately.
    expect(anchor.degradedCause).toBe('server-stale');
    // Keep the latched safety alarm visible while waiting for current server state.
    expect(anchor.dragging).toBe(true);
  });

  it('holds the reconnect stale blip out of degradedCause until it persists past the grace', () => {
    const store = new SignalKStore();
    const clock = $state({ now: 100_000 });
    const vessel = new OwnVessel(store, clock);
    const anchor = new AnchorWatch(store, vessel, clock, createFakeStorage());
    store.applyFrame({
      ...createFrameFactory(99_000)({ 'navigation.anchor.position': ANCHOR }),
      generation: 1,
    });
    store.applyFrame({ ...frame({}), generation: 2 });

    // Degraded flips at once so nothing safety-relevant is masked, but the cause (what the live
    // region and panel report) waits out the routine reconnect window.
    expect(anchor.degraded).toBe(true);
    expect(anchor.degradedCause).toBeUndefined();
    clock.now += 6_000;
    expect(anchor.degradedCause).toBe('server-stale');
    // The resubscribed cells arrive: the stale window ends and the cause clears with it.
    store.applyFrame({
      ...createFrameFactory(clock.now)({ 'navigation.anchor.position': ANCHOR }),
      generation: 2,
    });
    expect(anchor.degraded).toBe(false);
    expect(anchor.degradedCause).toBeUndefined();
  });

  it('clears when the plugin raises the anchor (position goes null)', () => {
    const { store, anchor } = setup();
    store.applyFrame(frame({ 'navigation.anchor.position': ANCHOR }));
    expect(anchor.watching).toBe(true);
    store.applyFrame(frame({ 'navigation.anchor.position': null }));
    expect(anchor.mode).toBe('off');
  });

  it('grades dragging from the anchor notification', () => {
    const { store, anchor } = setup();
    store.applyFrame(frame({ 'navigation.anchor.position': ANCHOR }));
    expect(anchor.dragging).toBe(false);
    store.applyFrame(
      frame({ 'notifications.navigation.anchor': { state: 'emergency', message: 'dragging' } }),
    );
    expect(anchor.dragging).toBe(true);
    store.applyFrame(
      frame({ 'notifications.navigation.anchor': { state: 'normal', message: 'ok' } }),
    );
    expect(anchor.dragging).toBe(false);
  });

  it('acknowledge silences the current grade and re-arms once the server clears', () => {
    const { store, anchor, fix } = setup();
    store.applyFrame(
      frame({
        'navigation.anchor.position': ANCHOR,
        'notifications.navigation.anchor': { state: 'emergency', message: 'dragging' },
      }),
    );
    anchor.acknowledge();
    expect(anchor.acknowledged).toBe(true);
    // Server clears, then alarms again: the old acknowledge must not silence the new alarm.
    store.applyFrame(
      frame({ 'notifications.navigation.anchor': { state: 'normal', message: 'ok' } }),
    );
    fix(INSIDE);
    store.applyFrame(
      frame({ 'notifications.navigation.anchor': { state: 'emergency', message: 'dragging' } }),
    );
    expect(anchor.acknowledged).toBe(false);
  });

  it('does not silence the next activation when a new alarm arrives before updateFix', () => {
    const { store, anchor } = setup();
    const alarm = { state: 'emergency', message: 'dragging' };
    store.applyFrame(
      frame({ 'navigation.anchor.position': ANCHOR, 'notifications.navigation.anchor': alarm }),
    );
    anchor.acknowledge();
    store.applyFrame(frame({ 'notifications.navigation.anchor': null }));
    store.applyFrame(frame({ 'notifications.navigation.anchor': alarm }));
    expect(anchor.quieted).toBe(false);
  });

  it('suppresses bad radii and geometry the server marks stale', () => {
    const { store, anchor } = setup();
    store.applyFrame(
      frame({ 'navigation.anchor.position': ANCHOR, 'navigation.anchor.maxRadius': -1 }),
    );
    expect(anchor.radiusMeters).toBeUndefined();
    store.applyFrame({ ...frame({}), selfStales: new Map([['navigation.anchor.position', {}]]) });
    expect(anchor.position).toBeUndefined();
    expect(anchor.mode).toBe('server');
    expect(anchor.degraded).toBe(true);
  });

  it('drops a lingering local watch once the server watch appears', () => {
    const { store, anchor, fix } = setup();
    anchor.dropLocal(ANCHOR, 50);
    store.applyFrame(frame({ 'navigation.anchor.position': ANCHOR }));
    fix(INSIDE);
    store.applyFrame(frame({ 'navigation.anchor.position': null }));
    expect(anchor.mode).toBe('off');
  });

  it('reports link-lost for a server watch whose stream stays down, and alarms after the grace', () => {
    const store = new SignalKStore();
    const clock = $state({ now: 100_000 });
    const vessel = new OwnVessel(store, clock);
    const anchor = new AnchorWatch(store, vessel, clock, createFakeStorage());
    store.applyFrame(createFrameFactory(99_000)({ 'navigation.anchor.position': ANCHOR }));
    anchor.updateFix();
    expect(anchor.mode).toBe('server');
    expect(anchor.degradedCause).toBeUndefined();

    // The stream drops. The panel words it at once; the live region and strip wait out the
    // routine-blip grace, and the tone waits its own alarm grace on top of that.
    store.connection = { phase: 'reconnecting', attempt: 1 };
    anchor.updateFix();
    expect(anchor.degraded).toBe(true);
    expect(anchor.immediateDegradedCause).toBe('link-lost');
    expect(anchor.degradedCause).toBeUndefined();
    clock.now += 6_000;
    anchor.updateFix();
    expect(anchor.degradedCause).toBe('link-lost');
    expect(anchor.blindCause).toBe('link-lost');
    expect(anchor.blindAlarm).toBe(false);
    clock.now += 30_000;
    expect(anchor.blindAlarm).toBe(true);
    anchor.acknowledge();
    expect(anchor.blindAcknowledged).toBe(true);

    // A reconnect clears the cause and silences the tone at once.
    store.connection = { phase: 'open', attempt: 0 };
    anchor.updateFix();
    expect(anchor.degradedCause).toBeUndefined();
    expect(anchor.blindAlarm).toBe(false);

    // A flapping stream must not reset the alarm grace on every reconnect: within the recovery
    // hold the episode resumes, so the tone re-arms immediately and the acknowledge given for
    // this episode keeps being honored.
    clock.now += 5_000;
    anchor.updateFix();
    store.connection = { phase: 'closed', attempt: 0 };
    clock.now += 1_000;
    anchor.updateFix();
    clock.now += 6_000;
    anchor.updateFix();
    expect(anchor.degradedCause).toBe('link-lost');
    expect(anchor.blindAlarm).toBe(true);
    expect(anchor.blindAcknowledged).toBe(true);

    // A recovery that holds past the recovery window truly ends the episode: the acknowledge
    // re-arms and the next outage waits out the full graces again.
    store.connection = { phase: 'open', attempt: 0 };
    for (let i = 0; i < 4; i += 1) {
      clock.now += 10_000;
      anchor.updateFix();
    }
    expect(anchor.degradedCause).toBeUndefined();
    store.connection = { phase: 'reconnecting', attempt: 1 };
    anchor.updateFix();
    clock.now += 6_000;
    anchor.updateFix();
    expect(anchor.degradedCause).toBe('link-lost');
    expect(anchor.blindAlarm).toBe(false);
    expect(anchor.blindAcknowledged).toBe(false);
  });

  it('reports link-lost immediately without a clock, holding the tone off', () => {
    const { store, anchor } = setup();
    store.applyFrame(frame({ 'navigation.anchor.position': ANCHOR }));
    store.connection = { phase: 'closed', attempt: 0 };
    expect(anchor.degradedCause).toBe('link-lost');
    expect(anchor.immediateDegradedCause).toBe('link-lost');
    // Without a clock the tone cannot count its grace; the visual cause still reports.
    expect(anchor.blindAlarm).toBe(false);
  });

  it('never calls a down stream link-lost for a client watch, which works offline', () => {
    const { store, anchor, fix } = setup();
    anchor.dropLocal(ANCHOR, 50);
    fix(INSIDE);
    store.connection = { phase: 'closed', attempt: 0 };
    expect(anchor.mode).toBe('client');
    expect(anchor.degradedCause).toBeUndefined();
    expect(anchor.blindCause).toBeUndefined();
  });

  it('ranks a down link above the stale window when both hold', () => {
    const { store, anchor } = setup();
    store.applyFrame({ ...frame({ 'navigation.anchor.position': ANCHOR }), generation: 1 });
    store.applyFrame({ ...frame({}), generation: 2 });
    store.connection = { phase: 'reconnecting', attempt: 1 };
    // Without a clock both causes report immediately; the one that alarms outranks.
    expect(anchor.degradedCause).toBe('link-lost');
  });

  it('re-arms acknowledge when the server escalates to a more severe grade', () => {
    const { store, anchor, fix } = setup();
    // Put the anchor into server mode by publishing a position cell.
    store.applyFrame(frame({ 'navigation.anchor.position': ANCHOR }));
    // Raise an alarm-grade drag notification and acknowledge it (alarm and emergency are the
    // anchor-drag grades; warn is not a dragging state).
    store.applyFrame(
      frame({ 'notifications.navigation.anchor': { state: 'alarm', message: 'dragging' } }),
    );
    fix(INSIDE);
    anchor.acknowledge();
    expect(anchor.acknowledged).toBe(true);
    // The server escalates to emergency: the acknowledge must not suppress the new grade.
    store.applyFrame(
      frame({ 'notifications.navigation.anchor': { state: 'emergency', message: 'dragging!' } }),
    );
    expect(anchor.acknowledged).toBe(false);
  });

  it.each([
    ['silenced', { method: ['visual'], status: { silenced: true } }, false],
    ['acknowledged', { method: [], status: { acknowledged: true } }, true],
  ])('goes quiet when another station has %s the drag alarm', (_name, extra, acknowledged) => {
    const { store, anchor } = setup();
    store.applyFrame(frame({ 'navigation.anchor.position': ANCHOR }));
    const drag = { state: 'emergency', message: 'dragging', method: ['visual', 'sound'] };
    store.applyFrame(frame({ 'notifications.navigation.anchor': drag }));
    expect(anchor.quieted).toBe(false);
    store.applyFrame(frame({ 'notifications.navigation.anchor': { ...drag, ...extra } }));
    expect(anchor.quieted).toBe(true);
    expect(anchor.dragging).toBe(true);
    expect(anchor.acknowledged).toBe(acknowledged);
    store.applyFrame(frame({ 'notifications.navigation.anchor': drag }));
    expect(anchor.quieted).toBe(false);
  });
});
