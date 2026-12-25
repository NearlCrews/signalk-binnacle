import { afterEach, describe, expect, it, vi } from 'vitest';
import { type TimeBracket, type WeatherGrid, WeatherStore } from '$entities/weather';
import { mercatorIsometricLatitude } from '$shared/nav';
import { createFakeMap, fakeOverlayContext } from '$shared/testing';
import { createFieldOverlay } from './field-overlay';
import { fieldRgba as renderField } from './field-rgba';

function storeWithGrid(): WeatherStore {
  const store = new WeatherStore();
  store.setGrid({
    lats: [0, 1],
    lons: [0, 1],
    times: [1000],
    windU: [[0, 0, 0, 0]],
    windV: [[0, 0, 0, 0]],
  });
  return store;
}

function canvasWithContext(): HTMLCanvasElement {
  const context = {
    createImageData: (width: number, height: number) => ({
      data: new Uint8ClampedArray(width * height * 4),
    }),
    putImageData: vi.fn(),
    clearRect: vi.fn(),
  };
  return { width: 0, height: 0, getContext: () => context } as unknown as HTMLCanvasElement;
}

describe('field overlay', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('suppresses hidden field generation and synchronizes once when shown', async () => {
    const store = storeWithGrid();
    const fieldRgba = vi.fn((grid: WeatherGrid, bracket: TimeBracket) =>
      renderField(grid, grid.windU, bracket, () => [0, 0, 0, 1]),
    );
    const overlay = createFieldOverlay(
      store,
      {
        id: 'test-field',
        title: 'Test field',
        sourceId: 'test-field-source',
        layerId: 'test-field-layer',
        fieldRgba,
      },
      canvasWithContext,
    );
    const map = createFakeMap();
    const ctx = fakeOverlayContext(map);
    await overlay.add(ctx);

    overlay.sync(ctx);
    expect(fieldRgba).not.toHaveBeenCalled();

    overlay.setVisible(ctx, true);
    expect(fieldRgba).toHaveBeenCalledTimes(1);
    expect(map.sources.get('test-field-source')?.setCoordinates).toHaveBeenCalledWith(
      fieldRgba.mock.results[0].value?.coordinates,
    );
    overlay.sync(ctx);
    expect(fieldRgba).toHaveBeenCalledTimes(1);

    overlay.setVisible(ctx, false);
    store.setSelectedTime(2_000);
    overlay.sync(ctx);
    expect(fieldRgba).toHaveBeenCalledTimes(1);

    overlay.setVisible(ctx, true);
    expect(fieldRgba).toHaveBeenCalledTimes(2);
  });

  it('cancels its refresh frame and avoids map access after removal', async () => {
    const callbacks = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    const request = vi.fn((callback: FrameRequestCallback) => {
      const id = nextId;
      nextId += 1;
      callbacks.set(id, callback);
      return id;
    });
    const cancel = vi.fn((id: number) => callbacks.delete(id));
    vi.stubGlobal('requestAnimationFrame', request);
    vi.stubGlobal('cancelAnimationFrame', cancel);

    const overlay = createFieldOverlay(
      storeWithGrid(),
      {
        id: 'test-field',
        title: 'Test field',
        sourceId: 'test-field-source',
        layerId: 'test-field-layer',
        fieldRgba: (grid, bracket) => renderField(grid, grid.windU, bracket, () => [0, 0, 0, 1]),
      },
      canvasWithContext,
    );
    const map = createFakeMap();
    const ctx = fakeOverlayContext(map);
    await overlay.add(ctx);
    const source = map.sources.get('test-field-source') as typeof map.sources extends Map<
      string,
      infer T
    >
      ? T & { play: () => void; pause: () => void }
      : never;
    source.play = vi.fn();
    source.pause = vi.fn();
    const getSource = vi.spyOn(map, 'getSource');

    overlay.setVisible(ctx, true);
    expect(request).toHaveBeenCalledTimes(1);
    const queued = [...callbacks.values()][0];
    overlay.remove(ctx);
    overlay.remove(ctx);
    const callsAfterRemove = getSource.mock.calls.length;

    expect(cancel).toHaveBeenCalledTimes(1);
    queued?.(0);
    expect(getSource).toHaveBeenCalledTimes(callsAfterRemove);
    expect(source.pause).not.toHaveBeenCalled();
  });

  it('absorbs a visibility or opacity change that lands before add attaches the layer', async () => {
    const overlay = createFieldOverlay(
      storeWithGrid(),
      {
        id: 'test-field',
        title: 'Test field',
        sourceId: 'test-field-source',
        layerId: 'test-field-layer',
        fieldRgba: (grid, bracket) => renderField(grid, grid.windU, bracket, () => [0, 0, 0, 1]),
      },
      canvasWithContext,
    );
    const map = createFakeMap();
    const ctx = fakeOverlayContext(map);
    expect(() => overlay.setVisible(ctx, true)).not.toThrow();
    expect(() => overlay.setOpacity?.(ctx, 0.3)).not.toThrow();
    expect(map.setLayoutProperty).not.toHaveBeenCalled();
    expect(map.setPaintProperty).not.toHaveBeenCalled();

    await overlay.add(ctx);
    overlay.setVisible(ctx, true);
    overlay.setOpacity?.(ctx, 0.3);
    expect(map.setLayoutProperty).toHaveBeenCalledWith('test-field-layer', 'visibility', 'visible');
    expect(map.setPaintProperty).toHaveBeenCalledWith('test-field-layer', 'raster-opacity', 0.3);
  });
});

describe('projected weather pixels', () => {
  const render = (lons: number[], lats: number[]) => {
    const values = [lats.flatMap((lat) => lons.map(() => lat))];
    const field = renderField(
      { lats, lons, times: [0], windU: values, windV: values },
      values,
      { lo: 0, hi: 0, frac: 0 },
      (lat) => [lat / 100, 0, 0, 1],
    );
    if (!field) throw new Error('Missing pixels');
    return field;
  };

  it('places the outer sample centers at the original coordinates in Mercator', () => {
    const field = render([-90, -88, -86], [40, 50, 60]);
    const [nw, ne, se] = field.coordinates;
    expect(nw[0]).toBe(-91);
    expect(ne[0]).toBe(-85);
    const north = mercatorIsometricLatitude(nw[1]);
    const south = mercatorIsometricLatitude(se[1]);
    const halfRow = (north - south) / 6;
    expect(north - halfRow).toBeCloseTo(mercatorIsometricLatitude(60));
    expect(south + halfRow).toBeCloseTo(mercatorIsometricLatitude(40));
    // This projected midpoint is about 51 degrees, not the 50 degree center grid row.
    const midLat = (Math.atan(Math.sinh((north + south) / 2)) * 180) / Math.PI;
    expect(midLat).toBeGreaterThan(50.9);
    expect(field.data[4 * field.width]).toBe(Math.round((midLat / 100) * 255));
  });

  it('keeps a crossing continuous in one world copy and clips polar padding', () => {
    const [nw, ne] = render([179, 181], [80, 85]).coordinates;
    expect(ne[0] - nw[0]).toBe(4);
    expect((nw[0] + ne[0]) / 2).toBe(-180);
    expect(nw[1]).toBeCloseTo(85.051129);
    const [west, east] = render([-180, 0, 180], [0, 1]).coordinates;
    expect(east[0] - west[0]).toBe(360);
  });
});
