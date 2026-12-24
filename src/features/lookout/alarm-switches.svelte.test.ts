import { describe, expect, it, vi } from 'vitest';
import { binnacleStorageKey } from '$shared/persistence';
import { createFakeStorage } from '$shared/testing';
import { createAlarmSwitches } from './alarm-switches';

describe('createAlarmSwitches', () => {
  it('starts with both alarms on and turns one off without touching the other', () => {
    const switches = createAlarmSwitches(undefined, createFakeStorage());
    expect(switches.isOff('collision')).toBe(false);
    expect(switches.isOff('shallow')).toBe(false);

    switches.setOff('collision', true);
    expect(switches.isOff('collision')).toBe(true);
    expect(switches.isOff('shallow')).toBe(false);
  });

  it('keeps an alarm off across a reload until it is turned back on', () => {
    const storage = createFakeStorage();
    createAlarmSwitches(undefined, storage).setOff('shallow', true);
    expect(createAlarmSwitches(undefined, storage).isOff('shallow')).toBe(true);

    createAlarmSwitches(undefined, storage).setOff('shallow', false);
    expect(createAlarmSwitches(undefined, storage).isOff('shallow')).toBe(false);
  });

  it('reads a damaged stored value as on', () => {
    const storage = createFakeStorage({ [binnacleStorageKey('collisionAlarmOff')]: '"yes"' });
    expect(createAlarmSwitches(undefined, storage).isOff('collision')).toBe(false);
  });

  it('records each real change in the session chronology, and nothing for a repeat', () => {
    const record = vi.fn();
    const switches = createAlarmSwitches(record, createFakeStorage());
    switches.setOff('collision', false);
    expect(record).not.toHaveBeenCalled();
    switches.setOff('collision', true);
    switches.setOff('collision', true);
    switches.setOff('collision', false);
    expect(record.mock.calls.map(([event]) => event)).toEqual([
      { kind: 'muted', label: 'Collision alarm', detail: 'Turned off on this display.' },
      { kind: 'status', label: 'Collision alarm', detail: 'Turned on.' },
    ]);
  });
});
