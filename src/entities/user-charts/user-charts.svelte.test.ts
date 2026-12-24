import { describe, expect, it, vi } from 'vitest';
import { readPmtilesMeta } from '$shared/map';
import {
  cleanUserChartSource,
  shouldShareUserChart,
  type UserChartSource,
  UserCharts,
  userChartNeedsServerDelete,
  userChartToSignalK,
  userChartUrlForDisplay,
  userChartUrlHasQuery,
} from './user-charts.svelte';

// The entity reads PMTiles metadata through $shared/map; stub it so the test does not need a real
// archive. The descriptor's name defaults to this meta name unless the commit overrides it.
vi.mock('$shared/map', () => ({
  readPmtilesMeta: vi.fn(async () => ({
    name: 'Meta name',
    kind: 'vector' as const,
    bounds: [0, 0, 1, 1] as [number, number, number, number],
    minzoom: 0,
    maxzoom: 10,
    vectorLayers: ['water'],
  })),
}));

describe('cleanUserChartSource', () => {
  const valid = {
    id: 'c1',
    name: 'Chart',
    kind: 'vector',
    origin: { type: 'url', url: 'https://x/y.pmtiles' },
  } satisfies UserChartSource;

  it('accepts a well-formed descriptor', () => {
    expect(cleanUserChartSource(valid)).toBeDefined();
  });

  it('normalizes text, URLs, layers, and unknown fields into a canonical descriptor', () => {
    expect(
      cleanUserChartSource({
        ...valid,
        id: ' c1 ',
        name: ' Chart ',
        origin: { type: 'url', url: 'https://x/y.pmtiles' },
        layers: [' water ', 'water'],
        ignored: true,
      }),
    ).toEqual({
      id: 'c1',
      name: 'Chart',
      kind: 'vector',
      origin: { type: 'url', url: 'https://x/y.pmtiles' },
      shareWithServer: true,
      layers: ['water'],
    });
  });

  it('rejects drifted or malformed descriptors', () => {
    expect(cleanUserChartSource(null)).toBeUndefined();
    expect(cleanUserChartSource({ ...valid, id: 1 })).toBeUndefined();
    expect(cleanUserChartSource({ ...valid, kind: 'bitmap' })).toBeUndefined();
    expect(cleanUserChartSource({ ...valid, origin: { type: 'url' } })).toBeUndefined();
    expect(cleanUserChartSource({ ...valid, origin: { type: 'other' } })).toBeUndefined();
    expect(cleanUserChartSource({ ...valid, bounds: [0, 0, Number.NaN, 1] })).toBeUndefined();
    expect(cleanUserChartSource({ ...valid, name: 'bad\nname' })).toBeUndefined();
    expect(
      cleanUserChartSource({ ...valid, origin: { type: 'url', url: 'file:///chart.pmtiles' } }),
    ).toBeUndefined();
    expect(cleanUserChartSource({ ...valid, minzoom: 12, maxzoom: 4 })).toBeUndefined();
    expect(cleanUserChartSource({ ...valid, layers: ['ok', 'bad\nlayer'] })).toBeUndefined();
    expect(cleanUserChartSource({ ...valid, shareWithServer: 'yes' })).toBeUndefined();
    expect(
      cleanUserChartSource({
        ...valid,
        origin: { type: 'url', url: 'https://captain:secret@x/y.pmtiles' },
      }),
    ).toBeUndefined();
  });

  it('strips URL fragments and migrates every query-bearing URL to local-only', () => {
    expect(
      cleanUserChartSource({
        ...valid,
        origin: { type: 'url', url: 'https://x/y.pmtiles?style=day#private-fragment' },
      }),
    ).toMatchObject({
      origin: { type: 'url', url: 'https://x/y.pmtiles?style=day' },
      shareWithServer: false,
      serverCleanupRequired: true,
    });
    expect(userChartUrlHasQuery('https://x/y.pmtiles?style=day')).toBeDefined();
    expect(userChartUrlHasQuery('https://x/y.pmtiles')).toBe(false);
  });

  it('redacts every query value for display', () => {
    expect(
      userChartUrlForDisplay(
        'https://x/y.pmtiles?style=day&access_token=secret&X-Amz-Signature=signed',
      ),
    ).toBe('https://x/y.pmtiles?style=REDACTED&access_token=REDACTED&X-Amz-Signature=REDACTED');
    expect(userChartUrlForDisplay('/charts/style.json?style=day&access_token=secret')).toBe(
      '/charts/style.json?style=REDACTED&access_token=REDACTED',
    );
  });

  it('migrates query-bearing URLs to local-only unless sharing was explicit', () => {
    const migrated = cleanUserChartSource({
      ...valid,
      origin: { type: 'url', url: 'https://x/y.pmtiles?access_token=sensitive' },
    });
    expect(migrated?.shareWithServer).toBe(false);
    expect(migrated?.serverCleanupRequired).toBe(true);
    expect(migrated && shouldShareUserChart(migrated)).toBe(false);
    expect(migrated && userChartNeedsServerDelete(migrated)).toBe(true);

    expect(
      cleanUserChartSource({
        ...valid,
        origin: { type: 'url', url: 'https://x/y.pmtiles?access_token=sensitive' },
        shareWithServer: true,
      })?.shareWithServer,
    ).toBe(true);
  });

  it('rejects the legacy file origin, so old browser-local file charts drop at load', () => {
    expect(
      cleanUserChartSource({ ...valid, origin: { type: 'file', storeId: 's1' } }),
    ).toBeUndefined();
  });

  it('drops invalid persisted descriptors on construction', () => {
    const charts = new UserCharts(
      [
        valid,
        { id: 'bad' },
        { id: 'c2', name: 'Old file', kind: 'vector', origin: { type: 'file', storeId: 's1' } },
      ] as never,
      () => {},
    );
    expect(charts.sources.map((s) => s.id)).toEqual(['c1']);
  });

  it('drops duplicate persisted ids', () => {
    const charts = new UserCharts([valid, { ...valid, name: 'Duplicate' }], () => {});
    expect(charts.sources).toHaveLength(1);
  });
});

describe('userChartToSignalK', () => {
  it("names a vector chart's format the way the Signal K charts resource does", () => {
    const source = { id: 'a', name: 'A', kind: 'vector' } as UserChartSource;
    expect(userChartToSignalK(source, 'u')).toMatchObject({ type: 'tileJSON', format: 'pbf' });
    expect(userChartToSignalK({ ...source, kind: 'raster' }, 'u')).toMatchObject({
      type: 'tilelayer',
      format: 'png',
    });
  });
});

describe('UserCharts stage, commit, and remove', () => {
  it('rejects non-network chart URLs before reading metadata', async () => {
    const charts = new UserCharts([], () => {});
    await expect(charts.stageUrl('file:///tmp/chart.pmtiles')).rejects.toThrow(
      'Enter a valid HTTP or HTTPS PMTiles URL.',
    );
  });

  it('stages a URL chart without saving, then commits with the edited name', async () => {
    const charts = new UserCharts([], () => {});
    const draft = await charts.stageUrl('https://example.com/chart.pmtiles');
    // Staging does not save: the source list is still empty.
    expect(charts.sources).toHaveLength(0);
    expect(draft.source.name).toBe('Meta name');
    expect(draft.source.origin).toEqual({ type: 'url', url: 'https://example.com/chart.pmtiles' });
    expect(draft.source.shareWithServer).toBe(true);

    charts.commit(draft, 'My coastal chart');
    expect(charts.sources).toHaveLength(1);
    expect(charts.sources[0].name).toBe('My coastal chart');
  });

  it('rejects authority credentials and removes fragments before reading an archive', async () => {
    const charts = new UserCharts([], () => {});
    await expect(
      charts.stageUrl('https://captain:secret@example.com/chart.pmtiles'),
    ).rejects.toThrow('Enter a valid HTTP or HTTPS PMTiles URL.');

    const draft = await charts.stageUrl('https://example.com/chart.pmtiles#access-token');
    expect(draft.source.origin.url).toBe('https://example.com/chart.pmtiles');
  });

  it('does not surface a signed chart URL from a metadata transport error', async () => {
    vi.mocked(readPmtilesMeta).mockRejectedValueOnce(
      new Error('PMTiles request failed: https://example.com/chart.pmtiles?access_token=secret'),
    );
    const charts = new UserCharts([], () => {});

    await expect(
      charts.stageUrl('https://example.com/chart.pmtiles?access_token=secret'),
    ).rejects.toThrow('Could not read chart metadata.');
  });

  it('defaults a signed URL to local-only and preserves an explicit sharing choice', async () => {
    const charts = new UserCharts([], () => {});
    const draft = await charts.stageUrl('https://example.com/chart.pmtiles?X-Amz-Signature=secret');
    expect(draft.source.shareWithServer).toBe(false);

    charts.commit(draft, 'Shared signed chart', true);
    expect(charts.sources[0].shareWithServer).toBe(true);
  });

  it('defaults an ordinary query URL to local-only and passes cancellation to metadata reads', async () => {
    const controller = new AbortController();
    const charts = new UserCharts([], () => {});
    const draft = await charts.stageUrl(
      'https://example.com/chart.pmtiles?style=day',
      controller.signal,
    );

    expect(draft.source.shareWithServer).toBe(false);
    expect(readPmtilesMeta).toHaveBeenLastCalledWith(
      'https://example.com/chart.pmtiles?style=day',
      controller.signal,
    );
  });

  it('preserves caller cancellation instead of converting it to a metadata error', async () => {
    const controller = new AbortController();
    controller.abort(new DOMException('Import canceled', 'AbortError'));
    const charts = new UserCharts([], () => {});

    await expect(
      charts.stageUrl('https://example.com/chart.pmtiles', controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('falls back to the metadata name when the committed name is blank', async () => {
    const charts = new UserCharts([], () => {});
    const draft = await charts.stageUrl('https://example.com/harbor.pmtiles');
    charts.commit(draft, '   ');
    expect(charts.sources[0].name).toBe('Meta name');
  });

  it('does not save the same staged chart twice', async () => {
    const charts = new UserCharts([], () => {});
    const draft = await charts.stageUrl('https://example.com/harbor.pmtiles');
    charts.commit(draft, 'Harbor');
    expect(() => charts.commit(draft, 'Harbor again')).toThrow('already saved');
  });

  it('persists on commit and on remove', async () => {
    const snapshots: number[] = [];
    const charts = new UserCharts([], (sources) => snapshots.push(sources.length));
    const draft = await charts.stageUrl('https://example.com/a.pmtiles');
    charts.commit(draft, 'A');
    charts.remove(charts.sources[0]?.id ?? '');
    expect(snapshots).toEqual([1, 0]);
  });

  it('fires onAdd on commit and onRemove on remove (the server-sync hooks)', async () => {
    const added: string[] = [];
    const removed: string[] = [];
    const charts = new UserCharts(
      [],
      () => {},
      (source) => added.push(source.id),
      (source) => removed.push(source.id),
    );
    const draft = await charts.stageUrl('https://example.com/x.pmtiles');
    charts.commit(draft, 'X');
    const id = charts.sources[0].id;
    charts.remove(id);
    expect(added).toEqual([id]);
    expect(removed).toEqual([id]);
  });

  it('fires onRename with the updated descriptor, and not for an unknown id', async () => {
    const renamed: Array<{ id: string; name: string }> = [];
    const snapshots: string[][] = [];
    const charts = new UserCharts(
      [],
      (sources) => snapshots.push(sources.map((s) => s.name)),
      undefined,
      undefined,
      (source) => renamed.push({ id: source.id, name: source.name }),
    );
    const draft = await charts.stageUrl('https://example.com/x.pmtiles');
    charts.commit(draft, 'Old name');
    const id = charts.sources[0].id;

    charts.rename(id, 'New name');
    expect(charts.sources[0].name).toBe('New name');
    expect(renamed).toEqual([{ id, name: 'New name' }]);
    // The rename persisted before the callback fired.
    expect(snapshots.at(-1)).toEqual(['New name']);

    charts.rename('missing', 'Ghost');
    expect(renamed).toHaveLength(1);
    expect(snapshots).toHaveLength(2);
  });
});

describe('UserCharts replacement and sharing', () => {
  const saved: UserChartSource = {
    id: 'chart-1',
    name: 'Harbor chart',
    kind: 'vector',
    origin: { type: 'url', url: 'https://example.com/old.pmtiles' },
    shareWithServer: true,
    bounds: [-1, -1, 1, 1],
    minzoom: 1,
    maxzoom: 8,
    layers: ['old-layer'],
  };

  it('stages replacement metadata while preserving the accepted id and name', async () => {
    const charts = new UserCharts([saved], () => {});

    const draft = await charts.stageReplacement(
      saved.id,
      'https://example.com/new.pmtiles?signature=private',
    );

    expect(draft.source).toMatchObject({
      id: saved.id,
      name: saved.name,
      kind: 'vector',
      origin: {
        type: 'url',
        url: 'https://example.com/new.pmtiles?signature=private',
      },
      shareWithServer: false,
      bounds: [0, 0, 1, 1],
      minzoom: 0,
      maxzoom: 10,
      layers: ['water'],
    });
    expect(charts.sources).toEqual([saved]);
  });

  it('keeps an explicit sharing choice when refreshing the same signed URL', async () => {
    const signed = {
      ...saved,
      origin: {
        type: 'url' as const,
        url: 'https://example.com/chart.pmtiles?signature=private',
      },
      shareWithServer: true,
    };
    const charts = new UserCharts([signed], () => {});

    const draft = await charts.stageReplacement(signed.id, signed.origin.url);

    expect(draft.source.shareWithServer).toBe(true);
  });

  it('commits replacement metadata only after the live replacement succeeds', async () => {
    const snapshots: UserChartSource[][] = [];
    const transitions: Array<[UserChartSource, UserChartSource]> = [];
    const charts = new UserCharts([saved], (sources) => snapshots.push(sources));
    const replace = vi.fn(async () => {});
    charts.setReplaceHandler(replace);
    charts.setTransitionHandler((previous, replacement) =>
      transitions.push([previous, replacement]),
    );
    const draft = await charts.stageReplacement(saved.id, 'https://example.com/new.pmtiles');

    await charts.replace(draft, true);

    expect(replace).toHaveBeenCalledWith(saved, expect.objectContaining({ id: saved.id }));
    expect(charts.sources[0]).toMatchObject({
      id: saved.id,
      name: saved.name,
      origin: { type: 'url', url: 'https://example.com/new.pmtiles' },
      bounds: [0, 0, 1, 1],
      minzoom: 0,
      maxzoom: 10,
      layers: ['water'],
    });
    expect(snapshots).toHaveLength(1);
    expect(transitions).toHaveLength(1);
  });

  it('commits against the current position when another chart is deleted mid-replacement', async () => {
    const other: UserChartSource = { ...saved, id: 'chart-0', name: 'Approach chart' };
    const charts = new UserCharts([other, saved], () => {});
    let finishReplace = () => {};
    charts.setReplaceHandler(
      () =>
        new Promise<void>((resolve) => {
          finishReplace = resolve;
        }),
    );
    const draft = await charts.stageReplacement(saved.id, 'https://example.com/new.pmtiles');

    const pending = charts.replace(draft, true);
    charts.remove(other.id);
    finishReplace();
    await pending;

    expect(charts.sources).toHaveLength(1);
    expect(charts.sources[0]).toMatchObject({
      id: saved.id,
      name: saved.name,
      origin: { type: 'url', url: 'https://example.com/new.pmtiles' },
    });
  });

  it('does not resurrect a chart deleted while its own replacement was resolving', async () => {
    const other: UserChartSource = { ...saved, id: 'chart-0', name: 'Approach chart' };
    const persist = vi.fn();
    const transition = vi.fn();
    const charts = new UserCharts([other, saved], persist);
    let finishReplace = () => {};
    charts.setReplaceHandler(
      () =>
        new Promise<void>((resolve) => {
          finishReplace = resolve;
        }),
    );
    charts.setTransitionHandler(transition);
    const draft = await charts.stageReplacement(saved.id, 'https://example.com/new.pmtiles');

    const pending = charts.replace(draft, true);
    charts.remove(saved.id);
    persist.mockClear();
    finishReplace();

    await expect(pending).rejects.toThrow('That chart is no longer available.');
    expect(charts.sources).toEqual([other]);
    expect(persist).not.toHaveBeenCalled();
    expect(transition).not.toHaveBeenCalled();
  });

  it('keeps the accepted chart when live replacement fails and hides transport details', async () => {
    const persist = vi.fn();
    const transition = vi.fn();
    const charts = new UserCharts([saved], persist);
    charts.setReplaceHandler(async () => {
      throw new Error('failed https://example.com/new.pmtiles?access_token=private');
    });
    charts.setTransitionHandler(transition);
    const draft = await charts.stageReplacement(
      saved.id,
      'https://example.com/new.pmtiles?access_token=private',
    );

    await expect(charts.replace(draft, false)).rejects.toThrow(
      'Could not apply the replacement chart.',
    );

    expect(charts.sources).toEqual([saved]);
    expect(persist).not.toHaveBeenCalled();
    expect(transition).not.toHaveBeenCalled();
  });

  it('tracks and clears the server cleanup obligation when sharing is turned off', async () => {
    const snapshots: UserChartSource[][] = [];
    const transition = vi.fn();
    const charts = new UserCharts([saved], (sources) => snapshots.push(sources));
    charts.setTransitionHandler(transition);

    await charts.setSharing(saved.id, false);

    expect(charts.sources[0]).toMatchObject({
      shareWithServer: false,
      serverCleanupRequired: true,
    });
    expect(transition).toHaveBeenCalledWith(
      saved,
      expect.objectContaining({ shareWithServer: false, serverCleanupRequired: true }),
    );

    charts.markServerClean(saved.id);
    expect(charts.sources[0].shareWithServer).toBe(false);
    expect(charts.sources[0].serverCleanupRequired).toBeUndefined();
    expect(snapshots).toHaveLength(2);
  });

  it('does not let a late server cleanup clear a newer sharing choice', async () => {
    const charts = new UserCharts(
      [{ ...saved, shareWithServer: false, serverCleanupRequired: true }],
      () => {},
    );

    await charts.setSharing(saved.id, true);
    charts.markServerClean(saved.id);

    expect(charts.sources[0].shareWithServer).toBe(true);
  });
});
