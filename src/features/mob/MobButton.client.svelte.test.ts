import { flushSync, mount, unmount } from 'svelte';
import { describe, expect, it, vi } from 'vitest';
import { MobStore } from '$entities/mob';
import { OwnVessel } from '$entities/vessel';
import { SignalKStore } from '$shared/signalk';
import { createFakeStorage, createFrameFactory } from '$shared/testing';
import MobButton from './MobButton.svelte';

const boat = { latitude: 42.5, longitude: -83.25 };
const remote = { latitude: 42.6, longitude: -83.15 };

function mountButton(hasFix: boolean) {
  const frame = createFrameFactory();
  const store = new SignalKStore();
  const mob = new MobStore(store, new OwnVessel(store), { now: 100_000 }, createFakeStorage());
  if (hasFix) store.applyFrame(frame({ 'navigation.position': boat }));
  const target = document.createElement('div');
  document.body.append(target);
  const onTrigger = vi.fn();
  const onLocate = vi.fn();
  const component = mount(MobButton, { target, props: { mob, onTrigger, onLocate } });
  flushSync();
  function click(selector: string): void {
    const button = target.querySelector<HTMLButtonElement>(selector);
    if (!button) throw new Error(`Missing MOB button ${selector}`);
    button.click();
    flushSync();
  }
  function notify(active: boolean): void {
    store.applyFrame(
      frame({
        'notifications.mob': active
          ? { state: 'emergency', message: 'MOB', position: remote }
          : { state: 'normal' },
      }),
    );
    flushSync();
  }
  return {
    target,
    onTrigger,
    onLocate,
    click,
    notify,
    async dispose() {
      await unmount(component);
      target.remove();
    },
  };
}

describe('MobButton press-time capture', () => {
  it.each([true, false])(
    'locates an incoming mark instead of publishing over it (GPS fix at press: %s)',
    async (hasFix) => {
      const test = mountButton(hasFix);
      try {
        test.click('.mob-btn');
        expect(test.target.textContent).toContain(hasFix ? '42.5000° N' : 'No GPS fix');
        test.notify(true);
        expect(test.target.textContent).toContain('Show MOB on chart');
        expect(test.target.textContent).toContain('42.6000° N');
        expect(test.target.textContent).not.toContain('No GPS fix');
        test.click('dialog .confirm');
        expect(test.onTrigger).not.toHaveBeenCalled();
        expect(test.onLocate).toHaveBeenCalledWith(remote);
        expect(test.target.querySelector('dialog')).toBeNull();
      } finally {
        await test.dispose();
      }
    },
  );

  it('refuses a late confirmation even before the timer resumes', async () => {
    const test = mountButton(true);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      test.click('.mob-btn');
      clock.mockReturnValue(now + 15_000);
      test.click('dialog .confirm');
      expect(test.onTrigger).not.toHaveBeenCalled();
      expect(test.target.querySelector('dialog')).toBeNull();
    } finally {
      clock.mockRestore();
      await test.dispose();
    }
  });

  it('drops the superseded capture if the other station clears its mark', async () => {
    const test = mountButton(true);
    try {
      test.click('.mob-btn');
      test.notify(true);
      test.notify(false);
      expect(test.target.querySelector('dialog')).toBeNull();
      expect(test.onTrigger).not.toHaveBeenCalled();
      test.click('.mob-btn');
      test.click('dialog .confirm');
      expect(test.onTrigger).toHaveBeenCalledWith({ epochMs: 100_000, position: boat });
    } finally {
      await test.dispose();
    }
  });
});
