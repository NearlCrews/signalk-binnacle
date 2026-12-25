import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import type { ArmedRow } from '$shared/ui';
import type { SavedRegionDto } from './regions-client.js';
import SavedRegionsView from './SavedRegionsView.svelte';

const noop = (): void => {};
const armedDelete = {
  isArmed: () => false,
  arm: noop,
  cancel: noop,
  confirm: noop,
} as unknown as ArmedRow;

function body(
  region: SavedRegionDto,
  pollFailed = false,
  overrides: Record<string, unknown> = {},
): string {
  return render(SavedRegionsView, {
    props: {
      regions: [region],
      loadError: null,
      regionStatus: {},
      regionPollError: pollFailed ? { [region.id]: true } : {},
      pendingRegion: {},
      submitting: false,
      adminAccess: true,
      armedDelete,
      chartLabel: (id) => (id === 'retired-chart' ? 'Retired chart' : 'Base map'),
      onShow: noop,
      onUseTemplate: noop,
      onRedownload: noop,
      onRetryStatus: noop,
      ...overrides,
    },
  }).body;
}

const savedRegion: SavedRegionDto = {
  id: 'region-1',
  name: 'Passage',
  bbox: [-1, -1, 1, 1],
  sourceIds: ['basemap'],
  minzoom: 1,
  maxzoom: 2,
  createdAt: 1,
  lastDownloadedAt: null,
  bytes: 0,
  status: 'downloading',
  cachedBytes: 0,
  unavailableSourceIds: [],
};

describe('SavedRegionsView', () => {
  it('counts skipped tiles toward progress without reporting them as saved', () => {
    const html = body(savedRegion, false, {
      regionStatus: {
        [savedRegion.id]: {
          total: 10,
          done: 2,
          skipped: 5,
          bytes: 40,
          errors: 0,
          state: 'running',
        },
      },
    });
    expect(html).toContain('aria-label="Download progress for Passage"');
    expect(html).toContain('aria-valuenow="7"');
    expect(html).toContain('70% complete');
    expect(html).toContain('2 tiles saved, 5 empty tiles skipped');
  });

  it('provides a local retry when the first area read fails', () => {
    const html = body(savedRegion, false, {
      regions: null,
      loadError: 'Could not load saved areas.',
      onRetryLoad: noop,
    });
    expect(html).toContain('Could not load saved areas.');
    expect(html).toContain('Retry saved areas');
    expect(html).not.toContain('Loading areas');
  });
  it('offers a status retry after a recovery poll loses contact', () => {
    const html = body(savedRegion, true);
    expect(html).toContain('Download status is unavailable');
    expect(html).toContain('aria-label="Retry area status for Passage"');
    expect(html).not.toContain('Starting download');
  });

  it('shows the at-a-glance area summary on the card, outside the disclosure', () => {
    const html = body({
      ...savedRegion,
      status: 'ready',
      bbox: [-84, 59.5, -83, 60.5],
      minzoom: 6,
      maxzoom: 12,
      sourceIds: ['basemap', 'retired-chart'],
      unavailableSourceIds: ['retired-chart'],
    });
    expect(html).toContain('Coastal detail · 2 charts, 1 unavailable · about 30 by 60 nm');
    expect(html).not.toContain('passage-ready');
  });

  it('explains unavailable chart sources and prevents a doomed re-download', () => {
    const html = body({
      ...savedRegion,
      status: 'ready',
      sourceIds: ['basemap', 'retired-chart'],
      unavailableSourceIds: ['retired-chart'],
    });
    expect(html).toContain('One included chart is no longer available from Chart Locker');
    expect(html).toContain('Retired chart (unavailable)');
    expect(html).toMatch(/aria-label="Download area Passage again"[^>]*disabled/);
    expect(html).toContain('Adjust a copy');
  });
});
