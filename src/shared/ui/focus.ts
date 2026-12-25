import type { Action } from 'svelte/action';

// Move focus to this element when it mounts, so a step revealed in place (a confirm prompt, a review
// form) lands the keyboard on the new control instead of leaving it on the now-removed trigger.
// preventScroll keeps the panel from jumping as focus lands.
export const focusOnMount: Action<HTMLElement> = (node) => {
  node.focus({ preventScroll: true });
};

// Focus and select the input's text on mount, for a rename or entry field that replaces a value
// in place (NameEntry). preventScroll keeps the panel from jumping as focus lands.
export const focusSelectOnMount: Action<HTMLInputElement> = (node) => {
  focusOnMount(node);
  node.select();
};

// Focus the input on mount only when the passed condition is true, for a field revealed in place
// conditionally (an import review row, a dialog). preventScroll keeps the panel from jumping.
export const focusOnMountIf: Action<HTMLInputElement, boolean> = (node, condition) => {
  if (condition) focusOnMount(node);
};

// An operating system can repeat Enter while the first press is still held. A confirmation
// needs a separate activation, even when its button replaces a different focused control.
export function preventRepeatActivation(event: KeyboardEvent): void {
  if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
}

// Shift+Tab shares the same key value ('Tab') as Tab, so no shiftKey check is needed to detect
// either direction.
export function isTabKey(event: KeyboardEvent): boolean {
  return event.key === 'Tab';
}

// Attach a keydown handler to an element via a Svelte action, so non-interactive host elements
// (role=group, role=toolbar, display:contents wrappers) avoid the noStaticElementInteractions lint.
// No-ops when handler is undefined.
export const onKeydownAction: Action<HTMLElement, ((event: KeyboardEvent) => void) | undefined> = (
  node,
  handler,
) => {
  function listener(event: KeyboardEvent): void {
    handler?.(event);
  }
  node.addEventListener('keydown', listener);
  return {
    update(newHandler): void {
      handler = newHandler;
    },
    destroy(): void {
      node.removeEventListener('keydown', listener);
    },
  };
};

const FOCUSABLE_SELECTOR =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

export function isAvailableControl(element: HTMLElement): boolean {
  return (
    !element.closest('[inert]') &&
    !element.matches(':disabled') &&
    element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility === 'visible'
  );
}

export function tabStops(root: ParentNode): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
    (element) => element.tabIndex >= 0 && isAvailableControl(element),
  );
}

export const trapFocus: Action<HTMLElement, boolean> = (node, enabled) => {
  function onKeydown(event: KeyboardEvent): void {
    if (!enabled || event.key !== 'Tab') return;
    const focusable = tabStops(node);
    if (focusable.length === 0) {
      event.preventDefault();
      node.focus({ preventScroll: true });
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === node)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
  node.addEventListener('keydown', onKeydown);
  return {
    update(next): void {
      enabled = next;
    },
    destroy(): void {
      node.removeEventListener('keydown', onKeydown);
    },
  };
};

/**
 * Vertical arrow-key roving over the items matching `selector` inside this element, with initial
 * focus on the first match when it mounts. Re-queries the DOM on each arrow keypress; intended
 * only for small, static item lists where the query is cheap. Shared by the anchored map menus
 * (the chart context menu and the weather layer menu); AppMenu's 2D tile grid keeps its own
 * Left/Right/Home/End handler. The listener lives in the action, not a template onkeydown, so the
 * host element can carry a non-interactive role without tripping the a11y interaction lint.
 */
const ROVING_KEYS = ['ArrowDown', 'ArrowUp', 'Home', 'End'] as const;
export type RovingKey = (typeof ROVING_KEYS)[number];

export function isRovingKey(key: string): key is RovingKey {
  return (ROVING_KEYS as readonly string[]).includes(key);
}

// The 1D roving target index: Home and End jump to the ends, the arrows step with wraparound, and
// when focus is outside the set (current -1) ArrowDown enters at the first item and ArrowUp at the
// last rather than skipping one. The single copy of this math, shared by the rovingFocus action
// (map menus) and the menu-focus machine (toolbar menus), so arrow behavior cannot drift.
export function nextRovingIndex(key: RovingKey, current: number, count: number): number {
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  const down = key === 'ArrowDown';
  if (current < 0) return down ? 0 : count - 1;
  return down ? (current + 1) % count : (current - 1 + count) % count;
}

export const rovingFocus: Action<HTMLElement, string> = (node, selector) => {
  // The selector is captured once: both consumers pass a literal, so the action needs no update.
  const items = (): HTMLElement[] => [...node.querySelectorAll<HTMLElement>(selector)];
  items()[0]?.focus({ preventScroll: true });
  function onKeydown(event: KeyboardEvent): void {
    if (!isRovingKey(event.key)) return;
    const list = items();
    if (list.length === 0) return;
    event.preventDefault();
    const current = list.indexOf(document.activeElement as HTMLElement);
    list[nextRovingIndex(event.key, current, list.length)]?.focus();
  }
  node.addEventListener('keydown', onKeydown);
  return {
    destroy(): void {
      node.removeEventListener('keydown', onKeydown);
    },
  };
};
