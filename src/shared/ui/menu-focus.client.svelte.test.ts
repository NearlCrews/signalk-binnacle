import { afterEach, expect, it, vi } from 'vitest';
import { tabStops } from './focus';
import {
  createMenuFocusMachine,
  handleMenuKeydown,
  initializeMenuFocus,
  MENU_ITEM_SELECTOR,
} from './menu-focus';

const root = document.createElement('div');
afterEach(() => {
  root.replaceChildren();
  root.remove();
});

function button(parent = root): HTMLButtonElement {
  const control = document.createElement('button');
  parent.append(control);
  return control;
}

it('keeps hidden, inert, disabled, and programmatic controls out of forward Tab navigation', () => {
  document.body.append(root);
  const trigger = button();
  button().hidden = true;
  button().style.visibility = 'hidden';
  button().tabIndex = -1;
  const disabled = button();
  disabled.tabIndex = 0;
  disabled.disabled = true;
  const group = document.createElement('div');
  group.inert = true;
  root.append(group);
  button(group);
  const next = button();
  expect(tabStops(root)).toEqual([trigger, next]);
});

it('skips unavailable rows, includes enabled radio items, and honors opt-in explanations', () => {
  document.body.append(root);
  const blocked = button();
  blocked.role = 'menuitem';
  blocked.setAttribute('aria-disabled', 'true');
  expect(blocked.matches(MENU_ITEM_SELECTOR)).toBe(false);
  const hidden = button();
  hidden.role = 'menuitem';
  hidden.hidden = true;
  const first = button();
  first.role = 'menuitemcheckbox';
  const last = button();
  last.role = 'menuitemradio';
  expect(last.matches(MENU_ITEM_SELECTOR)).toBe(true);
  initializeMenuFocus(root);
  expect(document.activeElement).toBe(first);
  expect(blocked.tabIndex).toBe(-1);
  handleMenuKeydown(new KeyboardEvent('keydown', { key: 'ArrowDown' }), root);
  expect(document.activeElement).toBe(last);
  initializeMenuFocus(root, true);
  expect(document.activeElement).toBe(blocked);
});

it.each(['ArrowUp', 'ArrowDown'])(
  'opens with %s and leaves reverse Tab native after the trigger disappears',
  (key) => {
    document.body.append(root);
    const first = button();
    first.role = 'menuitem';
    const last = button();
    last.role = 'menuitem';
    const open = vi.fn();
    const requestClose = vi.fn();
    const machine = createMenuFocusMachine({
      trigger: () => undefined,
      surface: () => root,
      requestClose,
      focusFrames: 0,
    });
    machine.handleTrigger(new KeyboardEvent('keydown', { key }), open);
    expect(open).toHaveBeenCalledOnce();
    machine.syncOpen(true);
    machine.positioned();
    expect(document.activeElement).toBe(key === 'ArrowUp' ? last : first);
    const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, cancelable: true });
    machine.handleKeydown(event);
    expect(requestClose).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(false);
  },
);
