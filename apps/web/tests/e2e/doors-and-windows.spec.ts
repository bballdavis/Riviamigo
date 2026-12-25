import { expect, test, type Page } from '@playwright/test';
import { expectInside, hoverAt, installApiMocks, tap } from './infoPopupHelpers';

/**
 * Doors and windows (issue #287) in a browser: the pills around the vehicle on
 * Overview must never touch a tire label, a badge, or each other, and the
 * Health page shows each door with its window.
 */

const SEEN_AT = '2026-12-01T14:00:00Z';
const CLOSED = [
  'door_front_left_closed', 'door_front_right_closed', 'door_rear_left_closed', 'door_rear_right_closed',
  'closure_frunk_closed', 'closure_liftgate_closed', 'closure_tailgate_closed',
  'window_fl_closed', 'window_fr_closed', 'window_rl_closed', 'window_rr_closed',
];
const LOCKED = [
  'door_front_left_locked', 'door_front_right_locked', 'door_rear_left_locked', 'door_rear_right_locked',
  'closure_frunk_locked', 'closure_liftgate_locked', 'closure_tailgate_locked',
];
const STATUS = {
  ...Object.fromEntries([...CLOSED, ...LOCKED].map((field) => [field, true])),
  window_fl_closed: false,
  door_front_right_locked: false,
  window_rr_closed: null,
  door_rear_right_locked: null,
  field_availability: Object.fromEntries(CLOSED.map((field) => [field, {
    ever_seen: true, last_seen_at: SEEN_AT, latest_event_at: null, availability: 'historical', reason_code: 'missing_recent_payload',
  }])),
};

test.use({ hasTouch: true });

for (const { width, height, theme } of [
  { width: 1280, height: 800, theme: 'dark' },
  { width: 1280, height: 800, theme: 'light' },
  { width: 375, height: 740, theme: 'dark' },
  { width: 375, height: 740, theme: 'light' },
  { width: 320, height: 640, theme: 'dark' },
  { width: 320, height: 640, theme: 'light' },
] as const) {
  test.describe(`${width}px ${theme}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height });
    });

    test('Overview: a pill per door, clear of everything, with a popup by mouse, finger, and keyboard', async ({ page }, info) => {
      await installApiMocks(page, theme, { model: 'R1S', status: STATUS });
      await page.goto('/');
      await expectClearPills(page);
      const stage = page.getByTestId('overview-image-stage');
      await stage.screenshot({ path: info.outputPath('pills.png') });

      const popup = page.getByRole('tooltip');
      await hoverAt(page, pill(page, 'front_left'), 0.5, 0.5);
      await expect(popup).toContainText('Front left');
      await expect(popup).toContainText('Rivian reports a vented window as “open”.');
      await expectInside(page, popup);
      await page.screenshot({ path: info.outputPath('pill-popup.png') });
      await page.mouse.move(1, 1);
      await expect(popup).toHaveCount(0);

      await tap(page, pill(page, 'rear_right'));
      await expect(popup).toContainText('Rear right');
      await expect(popup).toContainText('No data');
      await expectInside(page, popup);
      await page.keyboard.press('Escape');
      await expect(popup).toHaveCount(0);

      await page.keyboard.press('Tab');
      await pill(page, 'front_right').focus();
      await expect(popup).toContainText('Unlocked');
    });

    test('Health: each card explains itself, and open windows leave Secured alone', async ({ page }, info) => {
      await installApiMocks(page, theme, { model: 'R2', status: { ...STATUS, window_rear_closed: true }, health: { extended_telemetry: extended() } });
      await page.goto('/vehicle-health');
      const grid = page.getByTestId('closure-grid');
      await expect(grid.getByRole('button')).toHaveCount(6);
      await expect(page.getByText('Secured')).toBeVisible();
      await expect(page.getByTestId('closure-card-liftgate')).toContainText('Glass closed');
      for (const id of ['frunk', 'liftgate', 'front_left', 'front_right', 'rear_left', 'rear_right']) {
        const card = page.getByTestId(`closure-card-${id}`);
        expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
        await hoverAt(page, card, 0.5, 0.3);
        await page.mouse.move(2 + (await card.boundingBox())!.x + 10, (await card.boundingBox())!.y + 12);
        const popup = page.getByRole('tooltip');
        await expect(popup).toContainText('Last updated');
        await expectInside(page, popup);
        if (id === 'front_left') await page.screenshot({ path: info.outputPath('card-popup.png') });
      }
      await page.mouse.move(1, 1);
      await grid.screenshot({ path: info.outputPath('cards.png') });
      await tap(page, page.getByTestId('closure-card-front_left'));
      await expect(page.getByRole('tooltip')).toContainText('Nothing to do if you vented it on purpose.');
      await page.keyboard.press('Escape');

      for (const [name, says] of [['Wi-Fi signal', 'Software downloads should run'], ['Last vehicle event', 'check-in with nothing new'], ['Acquisition', 'Connected. Riviamigo is listening']] as const) {
        await tap(page, page.getByRole('button', { name: `About ${name}` }));
        const popup = page.getByRole('tooltip');
        await expect(popup).toContainText(says);
        await expect(popup).toContainText('Nothing to do.');
        await expectInside(page, popup);
        await page.screenshot({ path: info.outputPath(`${name.replaceAll(' ', '-')}.png`) });
        await page.keyboard.press('Escape');
        await expect(popup).toHaveCount(0);
      }
    });
  });
}

for (const model of ['R1T', 'R1S', 'R2']) {
  test(`${model}: the pills stay clear at every width, also with longer pressures`, async ({ page }) => {
    await installApiMocks(page, 'dark', { model, pressureUnit: 'kpa', status: STATUS });
    await page.goto('/');
    for (const width of [320, 360, 414, 560, 640, 768, 900, 1024, 1180, 1366, 1600, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await expectClearPills(page);
    }
  });
}

test('a popup taller than the window can be read to its end, by mouse and by keyboard', async ({ page }, info) => {
  await page.setViewportSize({ width: 850, height: 450 });
  await installApiMocks(page, 'dark', { status: { tire_fl_psi: 38, tire_fr_psi: 39, tire_rl_psi: 38, tire_rr_psi: 37 } });
  await page.goto('/vehicle-health');
  const tile = page.getByRole('button', { name: /^Tires/ });
  await hoverAt(page, tile, 0.5, 0.5);
  await page.mouse.move((await tile.boundingBox())!.x + 12, (await tile.boundingBox())!.y + 12);
  const popup = page.getByRole('tooltip');
  await expect(popup).toContainText('What to do');
  expect(await popup.evaluate((surface) => surface.scrollHeight > surface.clientHeight)).toBe(true);
  await page.screenshot({ path: info.outputPath('tall-popup.png') });
  await expectInside(page, popup);
  await expect(popup.getByTestId('info-popup-link')).toBeInViewport();
  await page.screenshot({ path: info.outputPath('tall-popup-end.png') });

  await page.mouse.move(1, 449);
  await expect(popup).toHaveCount(0);
  await page.keyboard.press('Tab');
  await tile.focus();
  await expect(popup).toContainText('Press the down arrow for more');
  await expectInside(page, popup);
});

test('scrolling a card grid under a still mouse opens nothing', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await installApiMocks(page, 'dark', { model: 'R1S', status: STATUS });
  await page.goto('/vehicle-health');
  await expect(page.getByTestId('closure-grid')).toBeVisible();
  await page.evaluate(() => {
    const seen = { count: 0 };
    (window as unknown as { popups: typeof seen }).popups = seen;
    new MutationObserver((changes) => {
      for (const change of changes) for (const node of change.addedNodes) if (node instanceof HTMLElement && node.getAttribute('role') === 'tooltip') seen.count += 1;
    }).observe(document.body, { childList: true });
  });
  await page.mouse.move(4, 400);
  await page.mouse.wheel(0, 10);
  await page.mouse.move(180, 400);
  for (let step = 0; step < 25; step += 1) {
    await page.mouse.wheel(0, 60);
    await page.waitForTimeout(30);
  }
  // One may open where the mouse comes to rest, never one per card passed.
  expect(await page.evaluate(() => (window as unknown as { popups: { count: number } }).popups.count)).toBeLessThanOrEqual(1);
});

function pill(page: Page, door: string) {
  return page.locator(`[data-testid="overview-door-pill"][data-door="${door}"]`);
}

async function expectClearPills(page: Page) {
  await expect(page.getByTestId('overview-door-pill')).toHaveCount(4);
  await page.getByTestId('overview-image-stage').scrollIntoViewIfNeeded();
  await expect(async () => {
    const problems = await page.evaluate(() => {
      const stage = document.querySelector('[data-testid="overview-image-stage"]')!;
      const pills = [...stage.querySelectorAll<HTMLElement>('[data-testid="overview-door-pill"]')];
      const badges = [...stage.querySelectorAll<HTMLElement>('[role="img"][aria-label^="Frunk"], [role="img"][aria-label^="Liftgate"], [title$=" lock"], [title*="side bin"]')];
      const others = [...stage.querySelectorAll<HTMLElement>('[data-testid="overview-tire-label"], [data-testid="overview-lock-badge"]'), ...badges];
      const found: string[] = [];
      if (others.length < 7) found.push(`only ${others.length} tire labels and badges`);
      const name = (element: Element) => element.getAttribute('aria-label') ?? element.getAttribute('title') ?? element.textContent;
      const bounds = stage.getBoundingClientRect();
      pills.forEach((pill, index) => {
        const a = pill.getBoundingClientRect();
        if (a.left < bounds.left || a.right > bounds.right || a.top < bounds.top || a.bottom > bounds.bottom) found.push(`${name(pill)} leaves the panel`);
        for (const other of [...pills.slice(index + 1), ...others]) {
          const b = other.getBoundingClientRect();
          if (a.left < b.right + 1 && b.left < a.right + 1 && a.top < b.bottom + 1 && b.top < a.bottom + 1) found.push(`${name(pill)} touches ${name(other)}`);
        }
        // The whole 44px target answers, not only the drawn pill.
        const target = getComputedStyle(pill, '::before');
        if (parseFloat(target.height) < 43.5 || parseFloat(target.width) < 43.5) found.push(`${name(pill)} target is ${target.width} by ${target.height}`);
        const x = (a.left + a.right) / 2;
        const outward = pill.dataset['door']!.endsWith('left') ? a.top - 9 : a.bottom + 9;
        for (const [px, py] of [[x, (a.top + a.bottom) / 2], [a.left + 1, (a.top + a.bottom) / 2], [a.right - 1, (a.top + a.bottom) / 2], [x, outward]] as const) {
          if (py < bounds.top || py > bounds.bottom || py < 0 || py > innerHeight) continue;
          if (!pill.contains(document.elementFromPoint(px, py))) found.push(`${name(pill)} does not answer at ${Math.round(px)},${Math.round(py)}: ${document.elementFromPoint(px, py)?.outerHTML.slice(0, 160)} (${innerWidth}px)`);
        }
      });
      return found;
    });
    expect(problems).toEqual([]);
  }).toPass({ timeout: 5_000 });
}

function extended() {
  const now = new Date().toISOString();
  return {
    collector: { status: 'connected', running: true, connected_at: now, last_event_at: now, last_error: null, updated_at: now },
    parallax: {
      status: 'connected', last_frame_at: now, last_meaningful_frame_at: now, last_vehicle_reported_at: now,
      reconnect_count: 2, resubscribe_count: 1, decode_error_count: 0, empty_frame_count: 4, ambiguity_count: 0, last_error: null,
    },
    legacy_charging_session: null, session_repair: null,
    network: {
      source_at: now, wifi_connected: true, wifi_rssi_dbm: -61, wifi_link_speed_mbps: 117, wifi_frequency_mhz: 5200,
      wifi_channel_width_mhz: 80, cellular_access_technology: null, cellular_signal_dbm: null,
    },
    efficiency: null, mass: null, cold_weather: null,
  };
}
