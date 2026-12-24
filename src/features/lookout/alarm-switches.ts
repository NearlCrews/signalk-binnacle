import { binnacleStorageKey } from '$shared/persistence';
import { booleanPersistedCodec, PersistedValue, type StorageLike } from '$shared/settings';
import type { AlarmLogEvent } from './alarm-log.svelte';

// The two hazards Binnacle grades by itself from passing traffic and the sounder, and so the two
// that can sound without pause in a busy harbor. Man overboard and the anchor watch are armed by
// hand, and a server alarm has its own Silence, Acknowledge, and Mute here.
export type SwitchableAlarm = 'collision' | 'shallow';

export interface AlarmSwitches {
  // Reactive, so the alarms, the status notices, and the panel all follow one tap.
  isOff(alarm: SwitchableAlarm): boolean;
  setOff(alarm: SwitchableAlarm, off: boolean): void;
}

const LABELS: Record<SwitchableAlarm, string> = {
  collision: 'Collision alarm',
  shallow: 'Shallow water alarm',
};

// Per-device on purpose (localStorage, never a profile bundle): a berth display can be off while the
// helm keeps its watch. Unlike the bounded collision mute this outlives a reload, so the status bar
// says so for as long as either one is off.
export function createAlarmSwitches(
  record?: (event: AlarmLogEvent) => void,
  storage?: StorageLike,
): AlarmSwitches {
  const persisted = (key: 'collisionAlarmOff' | 'shallowAlarmOff') =>
    new PersistedValue<boolean>(binnacleStorageKey(key), false, storage, booleanPersistedCodec);
  const off: Record<SwitchableAlarm, PersistedValue<boolean>> = {
    collision: persisted('collisionAlarmOff'),
    shallow: persisted('shallowAlarmOff'),
  };
  return {
    isOff: (alarm) => off[alarm].value,
    setOff(alarm, value) {
      if (off[alarm].value === value) return;
      off[alarm].set(value);
      record?.({
        kind: value ? 'muted' : 'status',
        label: LABELS[alarm],
        detail: value ? 'Turned off on this display.' : 'Turned on.',
      });
    },
  };
}
