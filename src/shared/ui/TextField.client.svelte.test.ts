import { flushSync, mount, unmount } from 'svelte';
import { describe, expect, it, vi } from 'vitest';
import TextField from './TextField.svelte';

describe('TextField keyboard commit', () => {
  it.each(['standalone', 'composing', 'custom', 'form'])(
    'handles Enter in a %s field',
    async (mode) => {
      const target = document.createElement(mode === 'form' ? 'form' : 'div');
      document.body.append(target);
      const onEnter = vi.fn();
      const component = mount(TextField, {
        target,
        props: {
          label: 'Display name',
          value: 'Harbor',
          onCommit: vi.fn(),
          onEnter: mode === 'custom' ? onEnter : undefined,
        },
      });
      try {
        flushSync();
        const input = target.querySelector('input');
        if (!input) throw new Error('Missing field');
        input.focus();
        const enter = new KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
          cancelable: true,
          isComposing: mode === 'composing',
        });
        input.dispatchEvent(enter);
        expect(enter.defaultPrevented).toBe(mode === 'standalone' || mode === 'custom');
        expect(document.activeElement === input).toBe(mode !== 'standalone');
        expect(onEnter).toHaveBeenCalledTimes(mode === 'custom' ? 1 : 0);
      } finally {
        await unmount(component);
        target.remove();
      }
    },
  );
});
