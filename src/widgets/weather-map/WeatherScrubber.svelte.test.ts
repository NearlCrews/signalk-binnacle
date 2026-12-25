import { render } from 'svelte/server';
import { expect, it, vi } from 'vitest';
import WeatherScrubber from './WeatherScrubber.svelte';

it.each([
  [false, 'Play forecast'],
  [true, 'Pause forecast playback'],
] as const)(
  'names forecast controls independently of history playback when playing is %s',
  (playing, label) => {
    const { body } = render(WeatherScrubber, {
      props: {
        range: { start: 0, end: 7200000, stepMs: 3600000 },
        selectedTime: 3600000,
        playing,
        timeKind: 'Forecast',
        timeLabel: '01:00',
        onStep: vi.fn(),
        onTogglePlay: vi.fn(),
        onSetTime: vi.fn(),
      },
    });

    expect(body).toContain(`aria-label="${label}"`);
    expect(body).toContain('aria-label="Earlier forecast"');
    expect(body).toContain('aria-label="Later forecast"');
  },
);
