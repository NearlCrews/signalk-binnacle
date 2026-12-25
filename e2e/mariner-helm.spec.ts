import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  contrastRatio,
  expectHelmHitTarget,
  expectInsideViewport,
  expectNoHorizontalOverflow,
  FIXTURE_SERVER,
  nightRedOffendingPixels,
  openMenuItem,
  requireBox,
  setRootFontSize,
  stubVesselsSelf,
  switchToTheme,
  waitForSignalKConnection,
} from './helpers';

// The mariner helm scenarios: emergency reachability, alarm pileups, and staleness honesty under
// phone-sized, landscape, large-text, and safe-area conditions. This project runs against the
// Signal K stream fixture (scripts/signalk-fixture-server.mjs), which serves the built app and a
// real /signalk/v1/stream WebSocket, because the app's stream opens inside the Comlink worker
// where Playwright's routeWebSocket cannot reach. REST endpoints stay page.route stubs here,
// matching the rest of the suite.
//
// Radar-health and route-edit scenarios extend this spec in their own cases.

test.use({ serviceWorkers: 'block' });

const TARGET_CONTEXT = 'vessels.urn:mrn:imo:mmsi:366123456';

type DeltaValue = { path: string; value: unknown; state?: unknown };

async function fixturePost(page: Page, action: string, body?: unknown): Promise<void> {
  const response = await page.request.post(`${FIXTURE_SERVER}/__fixture__/${action}`, {
    data: body ?? {},
  });
  expect(response.ok()).toBe(true);
  if (action === 'delta') {
    const result = (await response.json()) as { delivered: number };
    expect(
      result.delivered,
      'The fixture must have an open stream before sending telemetry',
    ).toBeGreaterThan(0);
  }
}

async function sendDelta(
  page: Page,
  values: DeltaValue[],
  context?: string,
  sourceRef?: string,
  timestamp = new Date().toISOString(),
): Promise<void> {
  await fixturePost(page, 'delta', {
    ...(context === undefined ? {} : { context }),
    updates: [
      {
        ...(sourceRef === undefined ? {} : { $source: sourceRef }),
        timestamp,
        values,
      },
    ],
  });
}

// The exact wire shape signalk-server's meta.timeout enforcement emits per timed-out path:
// $source with no source object, value null, and the out-of-band state container carrying the
// last good value.
function staleValue(path: string, lastValue: unknown): DeltaValue {
  return {
    path,
    value: null,
    state: { timedOut: true, lastValue: { timestamp: new Date().toISOString(), value: lastValue } },
  };
}

const OWN_FIX: DeltaValue[] = [
  { path: 'navigation.position', value: { latitude: 27.7, longitude: -82.7 } },
  { path: 'navigation.speedOverGround', value: 3 },
  { path: 'navigation.courseOverGroundTrue', value: 0 },
  { path: 'navigation.headingTrue', value: 0 },
];

const MOB_ALARM: DeltaValue = {
  path: 'notifications.mob',
  value: {
    state: 'emergency',
    method: ['visual', 'sound'],
    message: 'Man overboard',
    position: { latitude: 27.701, longitude: -82.701 },
  },
};

const ANCHOR_DRAG: DeltaValue[] = [
  { path: 'navigation.anchor.position', value: { latitude: 27.7003, longitude: -82.7 } },
  { path: 'navigation.anchor.maxRadius', value: 30 },
  {
    path: 'notifications.navigation.anchor',
    value: { state: 'emergency', method: ['visual', 'sound'], message: 'Anchor dragging' },
  },
];

const GENERIC_ALARM: DeltaValue = {
  path: 'notifications.engine.overTemperature',
  value: { state: 'alarm', method: ['visual', 'sound'], message: 'Engine over temperature' },
};

// A target 500 meters north running straight at the own vessel: CPA near zero, TCPA near 80
// seconds, inside the escalation floors, so the collision strip grades danger.
const CLOSING_TARGET: DeltaValue[] = [
  { path: 'navigation.position', value: { latitude: 27.7045, longitude: -82.7 } },
  { path: 'navigation.courseOverGroundTrue', value: Math.PI },
  { path: 'navigation.speedOverGround', value: 3 },
  { path: 'name', value: 'Fixture Target' },
];

async function stubRestApis(page: Page): Promise<void> {
  await stubVesselsSelf(page);
  // Stub forecasts and the background warning fallback so live provider conditions cannot alter
  // the fixture's safety layout. Weather request behavior has its own controlled scenario.
  await page.route(
    /^https?:\/\/(?:[^/]+\.)?(?:open-meteo\.com|rainviewer\.com|weather\.gov)(?:[/:?#]|$)/,
    (route) => route.fulfill({ status: 500 }),
  );
}

async function openApp(page: Page): Promise<void> {
  await fixturePost(page, 'reset');
  await stubRestApis(page);
  await page.addInitScript(() => localStorage.clear());
  await page.goto('/');
  await waitForSignalKConnection(page);
}

async function raiseMob(page: Page): Promise<Locator> {
  await sendDelta(page, [...OWN_FIX, MOB_ALARM]);
  const strip = page.getByRole('complementary', { name: 'Man overboard' });
  await expect(strip).toBeVisible();
  return strip;
}

async function openForecast(page: Page): Promise<void> {
  await openMenuItem(page, 'Forecast');
}

// Full visibility for an emergency control: inside the viewport, not cropped by any
// overflow-clipping ancestor, and hit-testable at its center. A bounding-box check alone misses
// the overflow: hidden crop, because a clipped element still reports a box.
async function expectActionReachable(action: Locator): Promise<void> {
  await expect(action).toBeVisible();
  const failure = await action.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const viewportWidth = document.documentElement.clientWidth;
    const viewportHeight = document.documentElement.clientHeight;
    const round = (box: DOMRect) =>
      `${Math.round(box.left)},${Math.round(box.top)},${Math.round(box.right)},${Math.round(box.bottom)}`;
    if (
      rect.left < 0 ||
      rect.top < 0 ||
      rect.right > viewportWidth ||
      rect.bottom > viewportHeight
    ) {
      return `outside viewport ${viewportWidth}x${viewportHeight}: ${round(rect)}`;
    }
    for (let node = element.parentElement; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      const overflow = style.overflow + style.overflowX + style.overflowY;
      if (!/(hidden|auto|scroll|clip)/.test(overflow)) continue;
      const box = node.getBoundingClientRect();
      if (
        rect.top < box.top - 0.5 ||
        rect.bottom > box.bottom + 0.5 ||
        rect.left < box.left - 0.5 ||
        rect.right > box.right + 0.5
      ) {
        return `clipped by ${node.className || node.tagName}: ${round(rect)} vs ${round(box)}`;
      }
    }
    const centerHit = document.elementFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    );
    if (!centerHit || !(element.contains(centerHit) || centerHit.contains(element))) {
      return `center hit-test resolves to ${centerHit?.tagName ?? 'nothing'}`;
    }
    return null;
  });
  expect(failure).toBeNull();
}

async function expectMobActionsReachable(strip: Locator): Promise<void> {
  await expectActionReachable(strip.getByRole('button', { name: 'Steer to MOB' }));
  await expectActionReachable(strip.getByRole('button', { name: 'Acknowledge' }));
  await expectActionReachable(strip.getByRole('button', { name: 'Cancel' }));
}

test('stream fixture feeds the worker: subscriptions arrive and deltas render', async ({
  page,
}) => {
  await openApp(page);
  await sendDelta(page, OWN_FIX);
  await expect(page.locator('.status-strip')).toContainText('5.8');
  const state = await page.request.get(`${FIXTURE_SERVER}/__fixture__/state`);
  const body = (await state.json()) as { received: Array<{ subscribe?: unknown }> };
  expect(body.received.some((message) => Array.isArray(message.subscribe))).toBe(true);
});

test('cached stream replay retains measurement age and cannot roll back a newer fix', async ({
  page,
}) => {
  await openApp(page);
  const cachedAt = new Date(Date.now() - 10 * 60_000).toISOString();
  await sendDelta(page, OWN_FIX, undefined, undefined, cachedAt);
  const strip = page.locator('.status-strip');
  await expect(strip).toContainText('Last fix');
  await expect(strip).toContainText('SOG --');
  await expect(strip).not.toContainText('5.8');

  await sendDelta(page, OWN_FIX);
  await expect(strip).toContainText('5.8');
  await expect(strip).not.toContainText('Last fix');
  await sendDelta(
    page,
    [
      { path: 'navigation.position', value: { latitude: 10, longitude: 10 } },
      { path: 'navigation.speedOverGround', value: 0 },
    ],
    undefined,
    undefined,
    cachedAt,
  );
  // A later, distinct measurement is a processing barrier: the old frame must have traversed the
  // same ordered socket before this depth reaches the UI, so the assertions cannot race receipt.
  await sendDelta(page, [{ path: 'environment.depth.belowTransducer', value: 12 }]);
  await expect(strip.locator('.depth-readout')).toContainText('12');
  await expect(strip).toContainText('5.8');
  await expect(strip).not.toContainText('Last fix');
});

test('disconnected readouts retain AA contrast in day, dusk, and night-red', async ({ page }) => {
  // Audit each settled palette without sampling the button background transition between themes.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openApp(page);
  await sendDelta(page, OWN_FIX);
  await fixturePost(page, 'close-streams');

  const sog = page.locator('.status-strip .sog-readout.subordinate');
  const depth = page.locator('.status-strip .depth-readout.subordinate');
  await expect(sog).toBeVisible({ timeout: 20_000 });
  await expect(depth).toBeVisible();

  for (const theme of ['day', 'dusk', 'night-red']) {
    await page.locator('html').evaluate((element, nextTheme) => {
      element.setAttribute('data-theme', nextTheme);
    }, theme);
    for (const readout of [sog, depth]) {
      await expect(readout).toHaveCSS('opacity', '1');
      expect(await contrastRatio(readout)).toBeGreaterThanOrEqual(4.5);
    }
    const results = await new AxeBuilder({ page })
      .include('.status-strip')
      .withRules(['color-contrast'])
      .analyze();
    expect(results.violations, `Status-strip contrast violations in ${theme}`).toEqual([]);
  }
});

test('P0: MOB actions stay reachable with Forecast open at 320x568', async ({ page }) => {
  // SAF-01: the emergency rail must never be displaced by the Forecast panel; it stacks above it
  // at the viewport bottom instead.
  await page.setViewportSize({ width: 320, height: 568 });
  await openApp(page);
  const strip = await raiseMob(page);
  await openForecast(page);
  await expect(strip).toBeVisible();
  await expectMobActionsReachable(strip);
});

test('P0: four hazard families stay reachable through the emergency rail at 320x568', async ({
  page,
}) => {
  // SAF-01: the rail shows the most urgent condition in full, and every other active hazard as a
  // 44-pixel chip that promotes it on tap, so a pileup can never clip a response action.
  await page.setViewportSize({ width: 320, height: 568 });
  await openApp(page);
  await sendDelta(page, OWN_FIX);
  await sendDelta(page, CLOSING_TARGET, TARGET_CONTEXT);
  await sendDelta(page, [...ANCHOR_DRAG, MOB_ALARM, GENERIC_ALARM]);

  // MOB outranks everything: its full strip and response actions are on screen.
  const mob = page.getByRole('complementary', { name: 'Man overboard' });
  await expect(mob).toBeVisible();
  await expectMobActionsReachable(mob);

  // Same refresh as below, and for the same reason: the MOB assertions above take longer than the
  // 10-second position-freshness window on a loaded machine, and a stale fix correctly stands the
  // collision assessment down. Without this the chip can vanish between its visibility check and
  // its measurement, which reads as a layout failure rather than the staleness it really is.
  await sendDelta(page, OWN_FIX);
  await sendDelta(page, CLOSING_TARGET, TARGET_CONTEXT);

  // Every other hazard family is visibly represented by a reachable 44-pixel chip.
  const collisionChip = page.getByRole('button', { name: /^Collision danger.*show details$/ });
  const anchorChip = page.getByRole('button', { name: /^Anchor alarm.*show details$/ });
  const alarmsChip = page.getByRole('button', { name: /^Alarms.*show details$/ });
  for (const chip of [collisionChip, anchorChip, alarmsChip]) {
    await expectActionReachable(chip);
    const box = await chip.boundingBox();
    if (!box) throw new Error('chip did not lay out');
    expect(box.height).toBeGreaterThanOrEqual(44);
  }

  // A live helm keeps receiving fixes; refresh the geometry so the 10-second freshness windows
  // cannot stand the collision assessment down mid-test, which is correct product behavior.
  await sendDelta(page, OWN_FIX);
  await sendDelta(page, CLOSING_TARGET, TARGET_CONTEXT);

  // Tapping a chip promotes its condition: the collision response actions become reachable, and
  // MOB demotes to a chip without leaving the rail.
  await collisionChip.click();
  const collision = page.getByRole('complementary', { name: 'Collision danger' });
  await expect(collision).toBeVisible();
  await expectActionReachable(collision.getByRole('button', { name: 'Mute' }));
  await expectActionReachable(collision.getByRole('button', { name: 'Acknowledge' }));
  await expectActionReachable(page.getByRole('button', { name: /^Man overboard.*show details$/ }));
});

test('MOB actions stay reachable in landscape 568x320', async ({ page }) => {
  // Held behavior: a lone MOB strip fits the 60dvh cap even at 320 pixels tall. Task 1.1 must not
  // regress it.
  await page.setViewportSize({ width: 568, height: 320 });
  await openApp(page);
  const strip = await raiseMob(page);
  await expectMobActionsReachable(strip);
});

for (const width of [320, 360]) {
  test(`MOB initiation and response stay reachable at 200-percent text and ${width}px`, async ({
    page,
  }) => {
    // ACCESS-01: exercise the initiating control itself before raising the fixture alarm. The
    // earlier check began with an active MOB and could not catch another control overlapping the
    // MOB key at large text.
    await page.setViewportSize({ width, height: 800 });
    await setRootFontSize(page, 200);
    await openApp(page);

    const trigger = page
      .locator('.status-strip')
      .getByRole('button', { name: 'MOB: mark man overboard here' });
    await expectActionReachable(trigger);
    for (const control of await page.locator('.status-strip button:visible').all()) {
      await expectActionReachable(control);
    }
    await expectNoHorizontalOverflow(page.locator('body'));

    await trigger.click();
    const confirm = page.getByRole('alertdialog', { name: 'Man overboard' });
    await expect(confirm).toBeVisible();
    await expectActionReachable(confirm.getByRole('button', { name: /^Cancel/ }));
    await confirm.getByRole('button', { name: /^Cancel/ }).click();

    const strip = await raiseMob(page);
    await expectMobActionsReachable(strip);
    await expectNoHorizontalOverflow(page.locator('body'));
  });
}

test('the NOAA offer yields to the emergency action inside phone Instruments', async ({ page }) => {
  // SAF-02: the full-screen dock carries an in-dialog MOB trigger, and an alarm-grade safety
  // event closes the modal outright so the emergency rail returns to the focus and reader path.
  await page.setViewportSize({ width: 320, height: 568 });
  await openApp(page);
  await sendDelta(page, OWN_FIX);
  const offer = page.getByRole('button', { name: 'Turn on NOAA ENC' });
  await expect(offer).toBeVisible({ timeout: 15_000 });
  await openMenuItem(page, 'Instrument dock');
  const dialog = page.getByRole('dialog', { name: 'Instruments' });
  await expect(dialog).toBeVisible();

  // The MOB trigger lives inside the modal focus scope, at full touch size.
  const trigger = dialog.getByRole('button', { name: 'MOB: mark man overboard here' });
  await expect(offer).toBeHidden();
  await expectHelmHitTarget(trigger);
  await expectHelmHitTarget(dialog.getByRole('button', { name: 'Customize instruments' }));
  await expectHelmHitTarget(dialog.getByRole('button', { name: /^Close instruments/ }));

  // A raised MOB closes the modal, and the rail's response actions become reachable.
  await sendDelta(page, [MOB_ALARM]);
  const strip = page.getByRole('complementary', { name: 'Man overboard' });
  await expect(strip).toBeVisible();
  await expect(dialog).toBeHidden();
  await expectMobActionsReachable(strip);
});

test('safe-area insets keep the safety strips clear of system chrome', async ({ page }) => {
  // Held behavior: the status strip absorbs the bottom safe-area inset, which keeps the chart
  // host and its safety strips above system chrome. Task 1.1 must keep the emergency rail clear
  // too. Skips when this Chromium cannot override safe-area insets.
  await page.setViewportSize({ width: 320, height: 568 });
  // Shipped in recent Chromium for DevTools device emulation; not yet in Playwright's typings.
  const session = (await page.context().newCDPSession(page)) as unknown as {
    send(method: string, params?: object): Promise<unknown>;
  };
  let overrideWorks = false;
  try {
    await session.send('Emulation.setSafeAreaInsetsOverride', {
      insets: { top: 0, left: 0, right: 0, bottom: 48 },
    });
    overrideWorks = true;
  } catch {
    overrideWorks = false;
  }
  test.skip(!overrideWorks, 'this Chromium does not support Emulation.setSafeAreaInsetsOverride');

  await openApp(page);
  const probe = await page.evaluate(() => {
    const element = document.createElement('div');
    element.style.paddingBottom = 'env(safe-area-inset-bottom, 0px)';
    document.body.append(element);
    const inset = getComputedStyle(element).paddingBottom;
    element.remove();
    return inset;
  });
  test.skip(probe === '0px', 'safe-area override did not reach env()');

  const strip = await raiseMob(page);
  const box = await strip.boundingBox();
  const viewport = page.viewportSize();
  if (!box || !viewport) throw new Error('MOB strip did not lay out');
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height - 48);
});

test('stale GPS stops presenting coordinates as a current position', async ({ page }) => {
  // DATA-01: a retained fix relabels as "Last fix" with its age. The staleness window runs in
  // real time because the fixture stamps each measurement with the real clock, and the worker
  // validates it with its own clock, which a page-side fake clock cannot reach.
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page);
  await sendDelta(page, OWN_FIX);
  // The position cell, not a label-filtered readout: the label itself is what the fix changes.
  const cluster = page.locator('.status-strip .position-readout');
  await expect(cluster).toContainText('Vessel');
  await expect(cluster).toContainText('27.7000');

  // No further fixes: the vessel staleness window (10 seconds) elapses in real time.
  await expect(cluster).toContainText(/Last fix/, { timeout: 20_000 });
  await expect(cluster).toContainText(/ago/);
  await expect(cluster).not.toContainText('Vessel');
});

test('a server staleness declaration relabels the fix and names the quiet source', async ({
  page,
}) => {
  // Server-declared staleness is push-based, so unlike the client-window cases above nothing here
  // waits out a timeout: the declaration lands and the surfaces react at once.
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page);
  await sendDelta(page, OWN_FIX);
  const cluster = page.locator('.status-strip .position-readout');
  await expect(cluster).toContainText('Vessel');
  await expect(cluster).toContainText('27.7000');

  await sendDelta(
    page,
    [
      staleValue('navigation.position', { latitude: 27.7, longitude: -82.7 }),
      staleValue('navigation.speedOverGround', 3),
    ],
    undefined,
    'gps0.GP',
  );
  // The strip relabels immediately: the retained fix presents as Last fix with an age, never as a
  // current position.
  await expect(cluster).toContainText(/Last fix/, { timeout: 5_000 });
  await expect(cluster).not.toContainText('Vessel');

  // The instrument detail names the declaration and the source that went quiet, not "Unknown".
  await openMenuItem(page, 'Instrument dock');
  const dock = page.getByRole('complementary', { name: 'Instruments' });
  await dock.getByRole('button', { name: /speed/i }).first().click();
  await expect(dock).toContainText('The Signal K server reports this sensor stopped updating.');
  await expect(dock).toContainText('No update from gps0.GP.');
});

test('stale wind angle is not presented as live beside fresh speed', async ({ page }) => {
  // DATA-02: the wind angle grades on its own epoch, so a retained angle beside fresh speed reads
  // "angle stale" and drops the needle. Real waits for the same reason as the stale-GPS case.
  await page.setViewportSize({ width: 1024, height: 768 });
  await openApp(page);
  await sendDelta(page, [
    ...OWN_FIX,
    { path: 'environment.wind.speedApparent', value: 6 },
    { path: 'environment.wind.angleApparent', value: 0.8 },
  ]);
  await openMenuItem(page, 'Instrument dock');
  const dock = page.getByRole('complementary', { name: 'Instruments' });
  const tile = dock.getByRole('button', { name: /wind/i }).first();
  await expect(tile).toBeVisible();

  // Fresh speed keeps arriving while the angle stops, until the angle cell passes its window.
  for (let tick = 0; tick < 7; tick += 1) {
    await page.waitForTimeout(2_000);
    await sendDelta(page, [{ path: 'environment.wind.speedApparent', value: 6 + tick * 0.1 }]);
  }
  // The tile is named by what it shows, so the badge's words carry the angle's state.
  await expect(tile).toHaveAccessibleName(/angle (stale|unavailable)/i);
});

test('route editing stays visible with its exit actions when its panel is replaced', async ({
  page,
}) => {
  // NAV-01: the persistent route-edit strip keeps the mode, count, and exit actions visible even
  // after another panel replaces the Routes panel, so editing can never continue invisibly.
  await page.setViewportSize({ width: 320, height: 568 });
  await openApp(page);
  await openMenuItem(page, 'Routes');
  await page.getByRole('button', { name: 'New route' }).click();
  const strip = page.getByRole('complementary', { name: 'Route editing' });
  await expect(strip).toBeVisible();

  await openMenuItem(page, 'Waypoints');
  await expect(strip).toBeVisible();
  await expectActionReachable(strip.getByRole('button', { name: 'Open editor' }));
  const cancel = strip.getByRole('button', { name: 'Cancel' });
  await expectActionReachable(cancel);

  // The armed cancel ends the edit and the mode strip leaves with it.
  await cancel.click();
  await strip.getByRole('button', { name: 'Confirm cancel?' }).click();
  await expect(strip).toBeHidden();
});

test('the first-run orientation is offered once, opens Help, and never nags again', async ({
  page,
}) => {
  // HELP-01: a compact banner (never a forced panel) invites the safety orientation after the
  // shell is usable; the Help panel carries the advisory boundary, the chart distinction, and the
  // glossary; dismissal persists on the device.
  await page.setViewportSize({ width: 360, height: 800 });
  await openApp(page);
  const banner = page.getByText('First time with Binnacle?');
  await expect(banner).toBeVisible({ timeout: 20_000 });

  await page.getByRole('button', { name: 'Open Help' }).click();
  const help = page.getByRole('complementary', { name: 'Help and helm setup' });
  await expect(help).toBeVisible();
  await expect(help.getByText('advisory chartplotter', { exact: false })).toBeVisible();
  await expect(help.getByText('not a navigation chart', { exact: false })).toBeVisible();
  await expect(help.getByText('Closest point of approach', { exact: false }).first()).toBeVisible();

  await help.getByRole('button', { name: 'Got it, do not show this again' }).click();
  await help.getByRole('button', { name: 'Close help' }).click();
  await expect(banner).toBeHidden();

  // Dismissal persists on the device across a reload.
  await page.reload();
  await waitForSignalKConnection(page);
  await expect(page.getByText('First time with Binnacle?')).toBeHidden();
});

test('the first-run welcome yields to an opened panel at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await openApp(page);
  const banner = page.getByText('First time with Binnacle?');
  await expect(banner).toBeVisible({ timeout: 20_000 });

  await openMenuItem(page, 'Find places');
  await expect(banner).toBeHidden();
  // The launcher can still cover the new panel during its exit transition.
  await expect(page.locator('#app-menu-launcher')).toBeHidden();
  const panel = page.getByRole('complementary', { name: 'Find places' });
  const close = panel.getByRole('button', { name: 'Close find places' });
  await expectActionReachable(close);
  await close.click();
  await expect(panel).toBeHidden();
});

test('emergency layout passes axe and the MOB actions are keyboard reachable', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await openApp(page);
  const strip = await raiseMob(page);

  const steer = strip.getByRole('button', { name: 'Steer to MOB' });
  let reached = false;
  for (let presses = 0; presses < 60; presses += 1) {
    await page.keyboard.press('Tab');
    if (await steer.evaluate((element) => element === document.activeElement)) {
      reached = true;
      break;
    }
  }
  expect(reached).toBe(true);

  const results = await new AxeBuilder({ page }).analyze();
  expect(
    results.violations.filter(
      (violation) => violation.impact === 'serious' || violation.impact === 'critical',
    ),
  ).toEqual([]);
});

test('orientation falls back to north on a stale reference and survives a manual pan', async ({
  page,
}) => {
  await openApp(page);
  await sendDelta(page, OWN_FIX);

  // The orientation tile cycles north to course to heading; the menu closes on each select.
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: /Orientation North up/ }).click();
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: /Orientation Course up/ }).click();

  const chip = page.locator('.status-strip .orientation-readout');
  const status = page.locator('.status-strip .status-cell');
  const list = page.getByRole('dialog', { name: 'Status' });
  // The fallback's reason lives in the Status list, one row among whatever else is reported. Each
  // open and close waits for the list to settle, so a check never reads a list that is leaving.
  const openList = async (): Promise<Locator> => {
    await expect(list).toBeHidden();
    await status.click();
    await expect(list).toBeVisible();
    return list.locator('.status-row').filter({ hasText: 'North up (true heading stale)' });
  };
  const closeList = async (): Promise<void> => {
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
  };
  await sendDelta(page, OWN_FIX);
  await expect(chip).toContainText('Heading up');
  await expect(chip).toContainText('True');
  await expect(await openList()).toHaveCount(0);
  await closeList();

  // The reference stops arriving: the vessel staleness window elapses and the chart states its
  // immediate fallback to north rather than holding a dead rotation.
  await expect(chip).toContainText('North up', { timeout: 20_000 });
  await expect(await openList()).toHaveCount(1);
  await closeList();

  // A manual pan releases Follow elsewhere but must not corrupt the orientation state.
  const canvas = page.locator('.maplibregl-canvas');
  const box = await canvas.boundingBox();
  if (!box) throw new Error('map canvas did not lay out');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2 + 40, { steps: 5 });
  await page.mouse.up();
  await expect(await openList()).toHaveCount(1);
  await closeList();

  // A tap on the fallen-back cell explains and keeps the chosen rotation; the Status list's Use
  // north up returns to north up for good, and the cell retires with the mode.
  await chip.click();
  await expect(page.locator('.chip-note')).toContainText(
    'The chosen rotation resumes when its data returns.',
  );
  await expect(chip).toBeVisible();
  await (await openList()).getByRole('button', { name: 'Use north up' }).click();
  await expect(chip).toHaveCount(0);
  await expect(status).not.toContainText('North up');
});

test('watch handoff keeps an offline snapshot on the device and says so', async ({ page }) => {
  await openApp(page);
  await sendDelta(page, OWN_FIX);

  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: 'Watch handoff' }).click();
  const panel = page.getByRole('complementary', { name: 'Watch handoff' });
  await expect(panel).toBeVisible();
  await expect(
    panel.getByText('It is never a statement that it is safe to take watch.'),
  ).toBeVisible();

  // The fixture server has no applicationData store, so the snapshot stays on this device.
  await panel
    .getByPlaceholder('Sea state, traffic, engine, anything to watch')
    .fill('Wind building.');
  await panel.getByRole('button', { name: 'Take handoff snapshot' }).click();
  await expect(panel.getByText('Wind building.')).toBeVisible();
  await expect(panel.getByText('On this device only')).toBeVisible();
  await expect(panel.getByText('GPS fix', { exact: true })).toBeVisible();
});

const DEPTH = 'environment.depth.belowTransducer';

test('a shoaling depth raises a strip that acknowledges and re-arms on further shoaling', async ({
  page,
}) => {
  await openApp(page);
  await sendDelta(page, [...OWN_FIX, { path: DEPTH, value: 12 }]);
  await sendDelta(page, [{ path: DEPTH, value: 2.5 }]);
  const strip = page.getByRole('complementary', { name: 'Shallow water' });
  await expect(strip).toBeVisible();
  await expect(strip).toContainText('2.5');
  await expect(page.locator('.rail-note')).toContainText(/Raised \d/);
  await strip.getByRole('button', { name: 'Acknowledge' }).click();
  await expect(strip).toHaveClass(/is-ack/);
  await expect(strip).toContainText('Sounds again below 2.2');
  await sendDelta(page, [{ path: DEPTH, value: 2.0 }]);
  await expect(strip).not.toHaveClass(/is-ack/);
  await expect(strip.getByRole('button', { name: 'Acknowledge' })).toBeVisible();
});

test('collision metrics stay complete at 200-percent text on a narrow phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await setRootFontSize(page, 200);
  await openApp(page);
  await sendDelta(page, OWN_FIX);
  await sendDelta(page, CLOSING_TARGET, TARGET_CONTEXT);

  const strip = page.getByRole('complementary', { name: 'Collision danger' });
  const readings = strip.locator('.data-cell-value');
  await expect(readings).toHaveText([/0\.00\s*nm/, /\d+\.\d\s*min/]);
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await expectNoHorizontalOverflow(strip);
  for (const reading of await readings.all()) {
    await expectNoHorizontalOverflow(reading);
    await expect
      .poll(() => reading.evaluate((el) => el.scrollHeight <= el.clientHeight + 1))
      .toBe(true);
  }
  await expect(page.locator('.status-cell .status-dot')).toHaveCount(0);
  await expect(page.locator('.status-cell')).not.toContainText('All clear');
});

test('collision danger outranks shallow water, which waits as a chip', async ({ page }) => {
  await openApp(page);
  await sendDelta(page, [...OWN_FIX, { path: DEPTH, value: 2.5 }]);
  await sendDelta(page, CLOSING_TARGET, TARGET_CONTEXT);
  await expect(page.getByRole('complementary', { name: /Collision|Danger/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Shallow water/ })).toBeVisible();
});

test('the collision and shallow alarms can be turned off, and the status bar brings one back', async ({
  page,
}) => {
  await openApp(page);
  await sendDelta(page, [...OWN_FIX, { path: DEPTH, value: 2.5 }]);
  await sendDelta(page, CLOSING_TARGET, TARGET_CONTEXT);
  const collision = page.getByRole('complementary', { name: 'Collision danger' });
  const shallow = page.getByRole('complementary', { name: 'Shallow water' });
  await expect(collision).toBeVisible();

  await openMenuItem(page, /^Alarms/);
  for (const name of ['collision alarm', 'shallow water alarm']) {
    await page.getByRole('button', { name: `Turn off ${name}` }).click();
    const confirm = page.getByRole('group', { name: new RegExp(`Turn off the ${name}`) });
    await confirm.getByRole('button', { name: 'Turn off' }).click();
    await expect(page.getByRole('button', { name: `Turn on ${name}` })).toBeFocused();
  }
  // Both hazards still stand, this one inside the ring that overrides a mute, and nothing pops up.
  await sendDelta(page, [...OWN_FIX, { path: DEPTH, value: 1.5 }]);
  await sendDelta(page, CLOSING_TARGET, TARGET_CONTEXT);
  await expect(page.locator('.status-strip .depth-readout')).toContainText('1.5');
  await expect(collision).toBeHidden();
  await expect(shallow).toBeHidden();
  const axe = await new AxeBuilder({ page }).include('.panel-section').analyze();
  expect(axe.violations).toEqual([]);

  const status = page.locator('.status-strip .status-cell');
  await expect(status).toContainText('Alarm off');
  await status.click();
  const row = page
    .getByRole('dialog', { name: 'Status' })
    .locator('.status-row')
    .filter({ hasText: 'Shallow water alarm off' });
  await row.getByRole('button', { name: 'Turn on' }).click();
  await expect(shallow).toBeVisible();
  await expect(collision).toBeHidden();
});

test('a shallow alarm closes the full-screen instrument dock on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  await sendDelta(page, [...OWN_FIX, { path: DEPTH, value: 12 }]);
  await openMenuItem(page, /^Instrument dock/);
  const dock = page.getByRole('dialog', { name: 'Instruments' });
  await expect(dock).toBeVisible();
  await sendDelta(page, [{ path: DEPTH, value: 2.5 }]);
  await expect(dock).toBeHidden();
  const strip = page.getByRole('complementary', { name: 'Shallow water' });
  // Actionability fails if anything still covers the strip.
  await strip.getByRole('button', { name: 'Acknowledge' }).click();
  await expect(strip).toHaveClass(/is-ack/);
});

test('a night-red shallow strip carries no gray or blue pixels', async ({ page }) => {
  await openApp(page);
  await switchToTheme(page, 'night-red');
  await sendDelta(page, [...OWN_FIX, { path: DEPTH, value: 2.5 }]);
  const strip = page.getByRole('complementary', { name: 'Shallow water' });
  await expect(strip).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const box = await strip.boundingBox();
  if (!box) throw new Error('the shallow strip is not laid out');
  // Inset past the rounded corners and the half-pixel edge rows, so the audit reads the strip's own
  // pixels rather than the chart showing around its corners.
  const png = await page.screenshot({
    clip: { x: box.x + 3, y: box.y + 3, width: box.width - 6, height: box.height - 6 },
  });
  expect(await nightRedOffendingPixels(page, png)).toEqual([]);
});

test('a raised alarm strip keeps AA text in day, dusk, and night-red', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openApp(page);
  await sendDelta(page, [...OWN_FIX, { path: DEPTH, value: 2.5 }]);
  const strip = page.getByRole('complementary', { name: 'Shallow water' });
  for (const theme of ['day', 'dusk', 'night-red'] as const) {
    await switchToTheme(page, theme);
    await expect(strip).toBeVisible();
    expect(await contrastRatio(strip.locator('.title'))).toBeGreaterThanOrEqual(4.5);
    expect(await contrastRatio(strip.locator('.data-cell .num').first())).toBeGreaterThanOrEqual(
      4.5,
    );
  }
});

test('a caution-grade alert shows on the strip and opens Alarms', async ({ page }) => {
  await openApp(page);
  await sendDelta(page, [
    ...OWN_FIX,
    {
      path: 'notifications.electrical.batteries.house.voltage',
      value: { state: 'warn', method: ['visual'], message: 'House battery low' },
    },
  ]);
  const status = page.locator('.status-strip .status-cell');
  await expect(status).toHaveAttribute('aria-haspopup', 'dialog');
  await expectHelmHitTarget(status);
  await status.click();
  const row = page
    .getByRole('dialog', { name: 'Status' })
    .locator('.status-row')
    .filter({ hasText: '1 alert' });
  await row.getByRole('button', { name: 'Open Alarms' }).click();
  await expect(page.getByRole('heading', { name: 'Alarms', exact: true })).toBeVisible();

  await page.setViewportSize({ width: 320, height: 568 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  const alert = page.locator('.alert-row').filter({ hasText: 'House battery low' });
  await expect(alert).toBeVisible();
  await expectNoHorizontalOverflow(alert);
  await expect
    .poll(() =>
      alert.evaluate((el) => (el.querySelector('.alert-main')?.clientWidth ?? 0) / el.clientWidth),
    )
    .toBeGreaterThan(0.75);
});

test('acknowledging shallow water keeps keyboard focus in the safety rail when another alarm takes its place', async ({
  page,
}) => {
  await openApp(page);
  await sendDelta(page, [...OWN_FIX, GENERIC_ALARM, { path: DEPTH, value: 2.5 }]);
  const strip = page.getByRole('complementary', { name: 'Shallow water' });
  await expect(strip).toBeVisible();
  await strip.getByRole('button', { name: 'Acknowledge' }).focus();
  await page.keyboard.press('Enter');
  await expect(strip).toBeHidden();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.querySelector('.rail')?.contains(document.activeElement) ?? false,
      ),
    )
    .toBe(true);
});

test.describe('a phone held sideways', () => {
  test.use({ hasTouch: true, isMobile: true });

  // The menu is the bar's leading end: slim beside a sideways phone's one row.
  const menuPill = (page: Page): Locator =>
    page
      .locator('.status-strip .bookend--start')
      .getByRole('button', { name: 'Menu', exact: true });

  async function openPhone(
    page: Page,
    { width, height, textPercent, fix = true }: PhoneSetup,
  ): Promise<void> {
    await page.setViewportSize({ width, height });
    if (textPercent !== undefined) await setRootFontSize(page, textPercent);
    await openApp(page);
    if (fix) await sendDelta(page, OWN_FIX);
  }

  async function stripBoxes(page: Page) {
    const [readouts, bar] = await Promise.all([
      requireBox(page.locator('.status-strip .strip-readouts')),
      requireBox(page.locator('.status-strip .pinned-actions')),
    ]);
    return { readouts, bar };
  }

  // The stacked strip puts the pills on a row below the readouts; one row puts them beside it.
  async function expectPillsBesideReadouts(page: Page): Promise<void> {
    const { readouts, bar } = await stripBoxes(page);
    expect(bar.y).toBeLessThan(readouts.y + readouts.height);
    expect(bar.x).toBeGreaterThan(readouts.x);
  }

  test('the strip keeps one row sideways and the desktop strip on a wide, short display', async ({
    page,
  }) => {
    await openPhone(page, { width: 852, height: 393 });
    const strip = page.locator('.status-strip');
    await expect(strip.getByText('SOG')).toBeVisible();
    for (const [width, height] of [
      [852, 393],
      [932, 430],
    ] as const) {
      await page.setViewportSize({ width, height });
      // Calm data only (no depth, no AIS, no alarm), so no door chip can add a readout row.
      await expect(async () => {
        expect((await requireBox(menuPill(page))).width).toBeLessThanOrEqual(48);
        expect((await requireBox(strip)).height).toBeLessThanOrEqual(60);
        const chart = await requireBox(page.locator('.chart-host'));
        expect(chart.height / height).toBeGreaterThanOrEqual(0.7);
        await expectPillsBesideReadouts(page);
      }).toPass({ timeout: 10_000 });
      await expectHelmHitTarget(menuPill(page));
      for (const name of ['Center', 'Follow'])
        await expectHelmHitTarget(
          page.locator('.pinned-actions').getByRole('button', { name, exact: true }),
        );
      await expectHelmHitTarget(
        page.locator('.pinned-actions').getByRole('button', { name: /^AIS/ }),
      );
    }

    await page.setViewportSize({ width: 740, height: 360 });
    await expect(async () => {
      expect((await requireBox(menuPill(page))).width).toBeLessThanOrEqual(48);
      await expectPillsBesideReadouts(page);
    }).toPass({ timeout: 10_000 });
    await expectHelmHitTarget(menuPill(page));
    await expectNoHorizontalOverflow(page.locator('body'));

    // A bar-type helm display or a short desktop window is wide enough for the desktop strip. A
    // fresh fix, since the boot's fix has aged into a last-fix readout by now.
    await page.setViewportSize({ width: 1280, height: 480 });
    await sendDelta(page, OWN_FIX);
    await expect(strip.getByTitle('Vessel position')).toBeVisible();
    await expect(strip.getByTitle('Local time')).toBeVisible();
    await expect(async () => {
      expect((await requireBox(menuPill(page))).width).toBeGreaterThan(48);
    }).toPass({ timeout: 10_000 });
  });

  test('large text sideways keeps whichever arrangement leaves the bar shorter', async ({
    page,
  }) => {
    // At 150 percent the readouts hold one row when stacked, which beats two rows beside the tiles.
    await openPhone(page, { width: 852, height: 393, textPercent: 150 });
    await expect(async () => {
      const { readouts, bar } = await stripBoxes(page);
      expect(bar.y).toBeGreaterThanOrEqual(readouts.y + readouts.height - 1);
    }).toPass({ timeout: 10_000 });
    await expectHelmHitTarget(menuPill(page));
    await expectNoHorizontalOverflow(page.locator('body'));
    // At 200 percent they take two rows either way, so beside the tiles they save the tiles' row.
    await setRootFontSize(page, 200);
    await page.reload();
    await waitForSignalKConnection(page);
    await sendDelta(page, OWN_FIX);
    await expect(async () => {
      await expectPillsBesideReadouts(page);
    }).toPass({ timeout: 10_000 });
    await expectHelmHitTarget(menuPill(page));
    await expectNoHorizontalOverflow(page.locator('body'));
  });

  test('very large text sideways gives the readouts the full width and wraps the pills', async ({
    page,
  }) => {
    await openPhone(page, { width: 568, height: 320, textPercent: 200 });
    const { readouts, bar } = await stripBoxes(page);
    expect(bar.y).toBeGreaterThanOrEqual(readouts.y + readouts.height - 1);
    // Everything between the two slim ends.
    const grid = await requireBox(page.locator('.status-strip .strip-grid'));
    expect(readouts.width).toBeGreaterThanOrEqual(grid.width - 2 * 48 - 1);
    await expectHelmHitTarget(menuPill(page));
    await expectNoHorizontalOverflow(page.locator('body'));
  });

  test('the first-run chart hint waits for the welcome and yields to a safety strip', async ({
    page,
  }) => {
    // No fix: a fix inside NOAA coverage would raise the chart offer, another top banner.
    await openPhone(page, { width: 852, height: 393, fix: false });
    const hint = page.getByText('Press and hold the chart for actions.');
    const welcome = page.getByRole('status').filter({ hasText: 'First time with Binnacle?' });
    await expect(welcome).toBeVisible({ timeout: 20_000 });
    await expect(hint).toBeHidden();
    await welcome.getByRole('button', { name: 'Dismiss' }).click();
    await expect(hint).toBeVisible();
    await sendDelta(page, [{ path: DEPTH, value: 12 }]);
    await sendDelta(page, [{ path: DEPTH, value: 2.5 }]);
    const strip = page.getByRole('complementary', { name: 'Shallow water' });
    await expect(strip).toBeVisible();
    await expect(hint).toBeHidden();
    await sendDelta(page, [{ path: DEPTH, value: 12 }]);
    await expect(strip).toBeHidden();
    await expect(hint).toBeVisible();
  });

  test('a blocked pill explains itself across the bar at the trailing edge', async ({ page }) => {
    // No fix yet, so Center is blocked (aria-disabled, which Playwright's actionability check
    // refuses) and its tap shows the reason.
    await openPhone(page, { width: 852, height: 393, fix: false });
    await page
      .locator('.pinned-actions')
      .getByRole('button', { name: 'Center', exact: true })
      .click({ force: true });
    const note = page.locator('.blocked-pill-note');
    await expect(note).toContainText('Center');
    // A note centered on the narrow icon bar shrinks into half its width and wraps the reason down a
    // thin column; anchored to the bar's end it gets the bar's full width. Read both boxes at once:
    // the note is transient.
    const widths = await page.evaluate(() => ({
      note: document.querySelector('.blocked-pill-note')?.getBoundingClientRect().width ?? 0,
      bar: document.querySelector('.pinned-actions')?.getBoundingClientRect().width ?? 0,
    }));
    expect(widths.note).toBeGreaterThan(widths.bar / 2 + 1);
    await expectInsideViewport(note, page);
  });
});

interface PhoneSetup {
  width: number;
  height: number;
  textPercent?: number;
  fix?: boolean;
}
