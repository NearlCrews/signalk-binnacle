import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';
import type { MobStore } from '$entities/mob';
import type { UnitsStore } from '$entities/units';
import MobStrip from './MobStrip.svelte';

function renderStrip(publishWarning?: string, position?: MobStore['position']): string {
  return render(MobStrip, {
    props: {
      mob: {
        active: true,
        acknowledged: false,
        position,
        bearingRad: undefined,
        distanceMeters: undefined,
        elapsedSeconds: undefined,
        markEpochMs: undefined,
      } as unknown as MobStore,
      units: { mode: 'metric' } as UnitsStore,
      publishWarning,
      onSteer: vi.fn(),
      onCancel: vi.fn(),
    },
  }).body;
}

describe('MobStrip', () => {
  it('shows the boat-wide publish warning while the controller reports one', () => {
    const warning = 'The boat-wide alarm may not have reached the server.';
    const body = renderStrip(warning);
    expect(body).toContain(warning);
    expect(body).toContain('alert-note');
  });

  it('keeps the marked coordinates available for a radio call after confirmation', () => {
    const body = renderStrip(undefined, { latitude: 42.5, longitude: -83.25 });
    expect(body).toContain('MOB position');
    expect(body).toContain('42.5000° N');
    expect(body).toContain('83.2500° W');
    expect(body).not.toContain('Steering to the mark is unavailable');
  });

  it('explains why steering is disabled for an alarm without a fix', () => {
    expect(renderStrip()).toContain('No MOB position. Steering to the mark is unavailable.');
  });

  it('carries no warning row otherwise', () => {
    expect(renderStrip()).not.toContain('alert-note');
  });
});
