import { type ComponentProps, flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TrackRecorder } from '$entities/track';
import type { Toast } from '$shared/lib';
import { PersistedValue } from '$shared/settings';
import type { AuthController } from '$shared/signalk';
import { stubFetch } from '$shared/testing';
import TracksPanel from './TracksPanel.svelte';
import { createTrackController } from './track-controller.svelte';

const mounted: Array<() => void> = [];

// Two connected points: enough for a drawable track, which is what enables Save.
const points = [
  { lat: 1, lon: 1, t: 0, sog: 1 },
  { lat: 1.001, lon: 1, t: 10_000, sog: 1 },
];

function mountPanel(
  onSave: (name: string) => Promise<boolean>,
  auth: Partial<AuthController> = { writeBlocked: false },
  overrides: Partial<ComponentProps<typeof TracksPanel>> = {},
) {
  const target = document.createElement('div');
  document.body.append(target);
  const recorder = {
    points,
    paused: false,
    stats: { distanceMeters: 100, durationSeconds: 10, avgSog: 1, maxSog: 1 },
    pause: vi.fn(),
    resume: vi.fn(),
    clear: vi.fn(),
  } as unknown as TrackRecorder;
  const props = $state<ComponentProps<typeof TracksPanel>>({
    auth: auth as unknown as AuthController,
    recorder,
    units: 'metric',
    positionStale: false,
    hasPosition: true,
    clock: { now: Date.now() },
    settings: new PersistedValue('tracks-panel-client-test', {
      intervalSeconds: 10,
      minMeters: 10,
      colorMode: 'speed' as const,
    }),
    saved: [],
    shown: new Set<string>(),
    loadState: 'ready',
    provisioning: 'provisioned',
    busy: false,
    routeBusy: false,
    persistenceDegraded: false,
    onRetry: vi.fn(),
    onSave,
    onSaveAsRoute: vi.fn(async () => true),
    onTrackHome: vi.fn(),
    onDelete: vi.fn(),
    onToggleSaved: vi.fn(),
    onExport: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  });
  let component!: ReturnType<typeof mount>;
  flushSync(() => {
    component = mount(TracksPanel, { target, props });
  });
  mounted.push(() => {
    void unmount(component);
    target.remove();
  });
  const click = (label: string): void => {
    const button = [...target.querySelectorAll<HTMLButtonElement>('button')].find(
      (candidate) => candidate.textContent?.trim() === label,
    );
    if (!button) throw new Error(`no button labeled ${label}`);
    button.click();
    flushSync();
  };
  const nameInput = (): HTMLInputElement | null =>
    target.querySelector<HTMLInputElement>('.name-entry input');
  const submitName = (value: string): void => {
    const input = nameInput();
    if (!input) throw new Error('the name form is not open');
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    target.querySelector<HTMLFormElement>('.name-entry')?.requestSubmit();
    flushSync();
  };
  return { target, click, nameInput, submitName, props };
}

afterEach(() => {
  vi.unstubAllGlobals();
  for (const dispose of mounted.splice(0).reverse()) dispose();
});

describe('TracksPanel save naming', () => {
  it.each(['Save', 'Save as route'])('drops the %s name only after confirmed discard', (action) => {
    const panel = mountPanel(vi.fn(async () => true));
    panel.click(action);
    panel.click('Discard');
    const cancel = panel.target.querySelector<HTMLButtonElement>(
      '.confirm button:not(.btn-danger)',
    );
    if (!cancel) throw new Error('Missing discard cancellation');
    cancel.click();
    flushSync();
    expect(panel.nameInput()).not.toBeNull();
    panel.click('Discard');
    const discard = panel.target.querySelector<HTMLButtonElement>('.confirm button.btn-danger');
    if (!discard) throw new Error('Missing discard confirmation');
    discard.click();
    flushSync();
    expect(panel.nameInput()).toBeNull();
    expect(panel.props.recorder.clear).toHaveBeenCalledOnce();
    expect(panel.props.onSave).not.toHaveBeenCalled();
    expect(panel.props.onSaveAsRoute).not.toHaveBeenCalled();
  });

  it('keeps the name form and the entered name when the save fails', async () => {
    let settle!: (saved: boolean) => void;
    const onSave = vi.fn(() => new Promise<boolean>((resolve) => (settle = resolve)));
    const panel = mountPanel(onSave);

    panel.click('Save');
    panel.submitName('Bahamas crossing');
    expect(onSave).toHaveBeenCalledWith('Bahamas crossing');
    // In flight: the form stays put and its controls are inert, so a second submit cannot start
    // another write against the same entry.
    expect(panel.nameInput()?.disabled).toBe(true);

    settle(false);
    await Promise.resolve();
    flushSync();
    // The failure itself is reported on the app-wide toast. What must survive here is the name, so
    // the navigator can retry without retyping it.
    expect(panel.nameInput()?.value).toBe('Bahamas crossing');
  });

  it('closes the name form once the save is accepted', async () => {
    const onSave = vi.fn(async () => true);
    const panel = mountPanel(onSave);

    panel.click('Save');
    panel.submitName('Passage');
    await Promise.resolve();
    flushSync();
    expect(panel.nameInput()).toBeNull();
  });

  it('ignores a second submit while the first write is still in flight', async () => {
    let settle!: (saved: boolean) => void;
    const onSave = vi.fn(() => new Promise<boolean>((resolve) => (settle = resolve)));
    const panel = mountPanel(onSave);

    panel.click('Save');
    panel.submitName('One');
    panel.target.querySelector<HTMLFormElement>('.name-entry')?.requestSubmit();
    flushSync();
    expect(onSave).toHaveBeenCalledOnce();

    settle(true);
    await Promise.resolve();
    flushSync();
  });
});

describe('TracksPanel write access', () => {
  it('requests read/write access from inside the panel that is blocked', () => {
    const requestWriteAccess = vi.fn(async () => {});
    const panel = mountPanel(
      vi.fn(async () => true),
      { writeBlocked: true, requestWriteAccess },
    );

    panel.click('Request read and write access');

    expect(requestWriteAccess).toHaveBeenCalledOnce();
  });
});

describe('TracksPanel cancellation focus', () => {
  it.each(['Save', 'Save as route'])('returns canceled naming to its %s trigger', async (label) => {
    const panel = mountPanel(vi.fn(async () => true));
    panel.click(label);
    expect(document.activeElement).toBe(panel.nameInput());
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    flushSync();
    await tick();

    expect(panel.nameInput()).toBeNull();
    expect(document.activeElement?.textContent?.trim()).toBe(label);
    expect(panel.props.onSave).not.toHaveBeenCalled();
    expect(panel.props.onSaveAsRoute).not.toHaveBeenCalled();
    expect(panel.props.onClose).not.toHaveBeenCalled();
  });

  it.each(['Discard', 'Retrace track'])(
    'returns canceled confirmation to its %s trigger without acting',
    async (label) => {
      const panel = mountPanel(vi.fn(async () => true));
      panel.click(label);
      panel.click('Cancel');
      await tick();

      expect(panel.target.querySelector('.confirm')).toBeNull();
      expect(document.activeElement?.textContent?.trim()).toBe(label);
      expect(panel.props.recorder.clear).not.toHaveBeenCalled();
      expect(panel.props.onTrackHome).not.toHaveBeenCalled();
    },
  );

  it('never offers both discard and retrace at once', () => {
    const panel = mountPanel(vi.fn(async () => true));
    panel.click('Discard');
    panel.click('Retrace track');
    expect(panel.target.querySelectorAll('.confirm')).toHaveLength(1);
    expect(panel.target.querySelector('.confirm')?.textContent).toContain('Start retrace');
    panel.click('Discard');
    expect(panel.target.querySelectorAll('.confirm')).toHaveLength(1);
    expect(panel.target.querySelector('.confirm')?.textContent).toContain(
      'Discard the current track?',
    );
    expect(panel.props.recorder.clear).not.toHaveBeenCalled();
    expect(panel.props.onTrackHome).not.toHaveBeenCalled();
  });

  it('returns a canceled saved-track delete to the recreated Delete control', async () => {
    const panel = mountPanel(
      vi.fn(async () => true),
      { writeBlocked: false },
      {
        saved: [
          {
            id: 'saved',
            name: 'Morning passage',
            points: [points],
          },
        ],
      },
    );
    const original = panel.target.querySelector<HTMLButtonElement>(
      'button[aria-label="Delete track Morning passage"]',
    );
    if (!original) throw new Error('no saved-track delete control');
    original.click();
    flushSync();
    panel.click('Cancel');
    await tick();

    const restored = panel.target.querySelector(
      'button[aria-label="Delete track Morning passage"]',
    );
    expect(restored).not.toBe(original);
    expect(document.activeElement).toBe(restored);
    expect(panel.props.onDelete).not.toHaveBeenCalled();
  });

  it('does not restore a trigger after a confirmed retrace moves focus elsewhere', async () => {
    const panel = mountPanel(vi.fn(async () => true));
    const destination = panel.target.querySelector<HTMLButtonElement>(
      'button[aria-label="Close tracks panel"]',
    );
    panel.props.onTrackHome = vi.fn(() => destination?.focus());
    flushSync();
    panel.click('Retrace track');
    panel.click('Start retrace');
    await tick();

    expect(panel.props.onTrackHome).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(destination);
  });
});

describe('Server tracks disclosure', () => {
  it('loads on demand, displays imported metadata, and keeps read-only actions disabled', async () => {
    const fetch = stubFetch((url) => ({
      ok: true,
      body: url.endsWith('/_providers')
        ? { tracks: { isDefault: true } }
        : {
            type: 'FeatureCollection',
            features: [
              {
                type: 'Feature',
                geometry: null,
                properties: {
                  providerId: 'tracks',
                  id: 'tracks:42',
                  isSelf: true,
                  pointCount: 97,
                  name: 'Harbor run',
                  imported: '2026-10-01T12:00:00Z',
                  from: '2026-10-01T10:00:00Z',
                  to: '2026-10-01T11:00:00Z',
                },
              },
            ],
          },
    }));
    const controller = createTrackController({
      origin: 'http://sk',
      getToken: () => 'reader',
      getRecorderPoints: () => points,
      clearRecorderThrough: vi.fn(),
      requestWriteAccess: vi.fn(async () => {}),
      toast: { show: vi.fn() } as unknown as Toast,
    });
    const panel = mountPanel(
      vi.fn(async () => true),
      { writeBlocked: true },
      { providerTracks: controller.providerTracks, provisioning: 'unprovisioned' },
    );
    expect(fetch).not.toHaveBeenCalled();
    panel.click('Server tracks and GPX import');
    await vi.waitFor(() => expect(panel.target.textContent).toContain('Harbor run'));
    expect(panel.target.textContent).toContain('Imported');
    for (const label of ['Trim time span', 'Import GPX']) {
      const button = Array.from(panel.target.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === label,
      );
      expect(button?.disabled).toBe(true);
    }
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
