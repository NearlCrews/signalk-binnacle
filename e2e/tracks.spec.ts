import { expect, test } from '@playwright/test';
import { expectNoHorizontalOverflow, openMenuItem, stubVesselsSelf } from './helpers';

test.use({ serviceWorkers: 'block' });

test('tracks loads saved resources without a live stream and fits a narrow screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem('binnacle:map-view', JSON.stringify({ lat: 42.6, lon: -83.5, zoom: 12 }));
  });
  await stubVesselsSelf(page);
  await page.route(/\/signalk\/v2\/api\/resources\/tracks$/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        saved: {
          type: 'Feature',
          geometry: {
            type: 'LineString',
            coordinates: [
              [-83.5, 42.6],
              [-83.49, 42.61],
            ],
          },
          properties: { name: 'Morning passage', distance: 1852, timespan: 3600 },
        },
      }),
    });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: 'Tracks' }).click();

  const panel = page.getByRole('complementary', { name: 'Tracks' });
  await expect(panel.getByText('Morning passage')).toBeVisible();
  await expect(panel.getByText('1.00')).toBeVisible();
  await expect(panel.getByText('1h 00m')).toBeVisible();
  await panel.getByRole('button', { name: 'Delete track Morning passage', exact: true }).click();
  await expect(panel.getByText('Delete this track?')).toBeVisible();
  await expectNoHorizontalOverflow(panel);
});

test('reviews provider history and asks before importing a GPX on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await stubVesselsSelf(page);
  const posts: unknown[] = [];
  await page.route('**/signalk/v2/api/tracks/_providers', (route) =>
    route.fulfill({ json: { tracks: { isDefault: true } } }),
  );
  await page.route(/\/signalk\/v2\/api\/tracks\?/, async (route) => {
    const request = route.request();
    const query = new URL(request.url()).searchParams;
    expect(query.get('provider')).toBe('tracks');
    if (request.method() === 'POST') {
      posts.push(request.postDataJSON());
      await route.fulfill({ status: 201, json: { id: 'tracks:import:4' } });
      return;
    }
    expect(query.get('geometry')).toBe('false');
    expect(query.get('context')).toBe('self');
    await route.fulfill({
      json: {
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
    });
  });

  await page.goto('/');
  await openMenuItem(page, 'Tracks');
  const panel = page.getByRole('complementary', { name: 'Tracks' });
  await panel.getByText('Server tracks and GPX import').click();
  await expect(panel.getByText('Harbor run')).toBeVisible();
  await expect(panel.getByText(/Imported.*97/)).toBeVisible();
  await panel.getByRole('button', { name: 'Trim time span' }).click();
  await panel.getByLabel('From (UTC)').fill('2026-10-01 10:10:00');
  await panel.getByLabel('To (UTC)').fill('2026-10-01 10:15:00');
  await panel.getByRole('button', { name: 'Review trim' }).click();
  await expect(panel.getByRole('button', { name: 'Trim track' })).toBeVisible();
  await expectNoHorizontalOverflow(panel);
  await panel.getByRole('button', { name: 'Cancel', exact: true }).click();
  await panel.getByRole('button', { name: 'Cancel', exact: true }).click();

  const chooser = page.waitForEvent('filechooser');
  await panel.getByRole('button', { name: 'Import GPX' }).click();
  await (await chooser).setFiles({
    name: 'passage.gpx',
    mimeType: 'application/gpx+xml',
    buffer: Buffer.from(
      '<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Test passage</name><trkseg><trkpt lat="42" lon="-83"/><trkpt lat="43" lon="-82"/></trkseg></trk></gpx>',
    ),
  });
  await expect(panel.getByText(/Only import a passage/)).toBeVisible();
  expect(posts).toHaveLength(0);
  await expectNoHorizontalOverflow(panel);
  await panel.getByRole('button', { name: 'Import track', exact: true }).click();
  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0]).toMatchObject({
    type: 'Feature',
    geometry: {
      type: 'MultiLineString',
      coordinates: [
        [
          [-83, 42],
          [-82, 43],
        ],
      ],
    },
    properties: { context: 'vessels.self', name: 'Test passage' },
  });
});
