import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMapViewSaver } from './map-view-saver';

describe('map view persistence during privacy erasure', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('cancels a pending view and suppresses later updates through the reload delay', () => {
    vi.useFakeTimers();
    const save = vi.fn();
    const saver = createMapViewSaver(save);
    saver.schedule({ lat: 43, lon: -82, zoom: 8 });
    vi.advanceTimersByTime(350);
    saver.suspend();
    vi.advanceTimersByTime(100);
    saver.schedule({ lat: 44, lon: -83, zoom: 10 });
    vi.advanceTimersByTime(5000);
    expect(save).not.toHaveBeenCalled();
  });

  it('saves the latest pending view after a blocked erase', () => {
    vi.useFakeTimers();
    const save = vi.fn();
    const saver = createMapViewSaver(save);
    saver.schedule({ lat: 43, lon: -82, zoom: 8 });
    saver.suspend();
    const latest = { lat: 44, lon: -83, zoom: 10 };
    saver.schedule(latest);
    saver.resume();
    vi.advanceTimersByTime(399);
    expect(save).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(save).toHaveBeenCalledExactlyOnceWith(latest);
  });
});
