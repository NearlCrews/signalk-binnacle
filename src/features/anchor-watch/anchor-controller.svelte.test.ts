import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnchorDegradedCause, AnchorWatch } from '$entities/anchor';
import type { OwnVessel } from '$entities/vessel';
import type { GatedAlarm } from '$shared/audio';
import { stubFetch } from '$shared/testing';
import { createAnchorController } from './anchor-controller.svelte';

interface AnchorFake {
  degradedCause: AnchorDegradedCause | undefined;
  dragging: boolean;
  acknowledged: boolean;
  blindAlarm: boolean;
  blindAcknowledged: boolean;
}

function controllerWith(overrides: Partial<AnchorFake>) {
  const anchor = {
    degradedCause: undefined,
    dragging: false,
    acknowledged: false,
    blindAlarm: false,
    blindAcknowledged: false,
    mode: 'client',
    updateFix: vi.fn(),
    ...overrides,
  } as unknown as AnchorWatch;
  return createAnchorController({
    origin: 'http://sk',
    getToken: () => undefined,
    anchor,
    vessel: { position: undefined, positionStale: false } as unknown as OwnVessel,
    anchorAlarm: { update: vi.fn() } as unknown as GatedAlarm,
    serverHasAnchorApi: () => false,
    writeBlocked: () => false,
    getBattery: undefined,
  });
}

describe('createAnchorController drop', () => {
  const FIX = { latitude: 10, longitude: 20 };
  function dropSetup(standard = false) {
    const dropLocal = vi.fn();
    const log = vi.fn();
    let blocked = false;
    const controller = createAnchorController({
      origin: 'http://sk',
      getToken: () => 'tok',
      anchor: {
        mode: 'off',
        preferredRadiusMeters: 40,
        updateFix: vi.fn(),
        dropLocal,
      } as unknown as AnchorWatch,
      vessel: {
        position: FIX,
        positionStale: false,
        headingRad: undefined,
        headingStale: false,
      } as unknown as OwnVessel,
      anchorAlarm: { update: vi.fn() } as unknown as GatedAlarm,
      serverHasAnchorApi: () => standard,
      onAnchorLogMoment: log,
      writeBlocked: () => blocked,
      getBattery: undefined,
    });
    return { controller, dropLocal, log, block: () => (blocked = true) };
  }

  afterEach(() => vi.unstubAllGlobals());

  it('says so when the server refuses the drop and only this browser is watching', async () => {
    const test = dropSetup();
    stubFetch(() => {
      // The app marks writes blocked from the refusal itself, before the drop returns.
      test.block();
      return { ok: false, status: 403 };
    });
    await test.controller.onDrop();
    expect(test.dropLocal).toHaveBeenCalledWith(FIX, 40);
    expect(test.controller.anchorError).toBe(
      'Server write access is unavailable. Anchor watch is running in this browser only.',
    );
  });

  it('reports a partial drop without logging an unconfirmed radius or adding a client watch', async () => {
    const test = dropSetup(true);
    stubFetch((url) => ({ ok: !url.endsWith('/radius') }));
    await test.controller.onDrop();
    expect(test.controller.anchorError).toContain('could not set the watch radius');
    expect(test.dropLocal).not.toHaveBeenCalled();
    expect(test.log).toHaveBeenCalledExactlyOnceWith('dropped');
  });

  it('falls back without an error when the server has no anchor alarm plugin', async () => {
    const test = dropSetup();
    stubFetch({ ok: false, status: 405 });
    await test.controller.onDrop();
    expect(test.dropLocal).toHaveBeenCalledWith(FIX, 40);
    expect(test.controller.anchorError).toBeUndefined();
  });
});

describe('createAnchorController', () => {
  it('announces a client fix loss as dead drag detection', () => {
    expect(controllerWith({ degradedCause: 'fix-lost' }).anchorAlert).toBe(
      'Anchor watch degraded: no GPS fix, so drag detection has stopped.',
    );
  });

  it('words a held server-stale window as a reconnect, never a GPS loss', () => {
    expect(controllerWith({ degradedCause: 'server-stale' }).anchorAlert).toBe(
      'Anchor watch state is stale: reconnecting to the server.',
    );
  });

  it('words a lost server link as the link being down, never a GPS loss', () => {
    expect(controllerWith({ degradedCause: 'link-lost' }).anchorAlert).toBe(
      'Anchor watch degraded: connection to the server lost, so its drag alarm cannot reach this display.',
    );
  });

  it('exposes no battery warning without a Battery Status API', () => {
    const controller = controllerWith({});
    expect(controller.batteryWarning).toBeUndefined();
    expect(controller.batteryNote).toBeUndefined();
  });

  it('announces a drag only while unacknowledged, and stays quiet otherwise', () => {
    expect(controllerWith({ dragging: true }).anchorAlert).toBe(
      'Anchor alarm: the boat is dragging.',
    );
    expect(controllerWith({ dragging: true, acknowledged: true }).anchorAlert).toBe('');
    expect(controllerWith({}).anchorAlert).toBe('');
  });
});
