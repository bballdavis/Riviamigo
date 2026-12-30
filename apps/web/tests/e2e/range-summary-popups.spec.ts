import { expect, test, type Page } from '@playwright/test';
import { expectInside, hoverAt, installApiMocks, tap } from './infoPopupHelpers';

/**
 * The popups of the Overview stat rows and the charging cards (issue #285), with
 * a mouse, a finger, and the keyboard at three widths.
 */

test.use({ hasTouch: true });

const session = { session_id: 'charge-1', started_at: '2026-12-19T12:00:00Z', ended_at: '2026-12-19T13:00:00Z', location_name: 'Riverside Shopping Center Charging Plaza' };

const overview = {
  drive_modes: [
    { drive_mode: 'all_purpose', trip_count: 90, distance_miles: 8450, duration_seconds: 900000, distance_pct: 68.4 },
    { drive_mode: 'off_road_auto', trip_count: 30, distance_miles: 3000, duration_seconds: 500000, distance_pct: 24.3 },
    { drive_mode: 'sport', trip_count: 8, distance_miles: 850, duration_seconds: 60000, distance_pct: 6.9 },
    { drive_mode: 'unknown', trip_count: 1, distance_miles: 48, duration_seconds: 3600, distance_pct: 0.4 },
  ],
  altitude: { lowest_m: -3, highest_m: 3450 },
  cabin: { lowest_c: -12, highest_c: 44, average_c: 19.4, covered_minutes: 640 },
  speed: { top_mph: 92, average_mph: 34 },
  software: {
    current: { version: '2026.48.0', git_hash: 'aaaaaaa111', installed_at: '2026-12-10T12:00:00Z', first_recorded: false },
    others: [
      { version: '2026.48.0', git_hash: 'bbbbbbb222', installed_at: '2026-12-05T12:00:00Z', first_recorded: false },
      { version: '2026.44.0', git_hash: null, installed_at: '2026-12-01T12:00:00Z', first_recorded: true },
    ],
  },
};

const charging = {
  max_charge_limit: { limit_pct: 85, session },
  current_charge_limit: { limit_pct: 70, reported_at: null },
  charge_efficiency: { efficiency_pct: 90, delivered_kwh: 1250, into_battery_kwh: 1125, difference_kwh: 125, session_count: 38 },
  max_charge_rate: { rate_kw: 187.4, current_type: 'dc', session },
  sessions: {
    session_count: 40,
    energy_session_count: 40,
    empty_session_count: 2,
    total_energy_kwh: 1300,
    average_kwh: 32.5,
    smallest: { energy_kwh: 2.1, session },
    largest: { energy_kwh: 104.3, session },
  },
};

const summary = {
  session_count: 40, total_energy_kwh: 1300, total_cost_usd: 210, home_kwh: 900, away_kwh: 400, unknown_location_kwh: 0,
  ac_kwh: 900, dc_kwh: 400, charging_cycles: 10, charging_efficiency_pct: 90, max_charge_rate_kw: 187.4, max_charge_limit_pct: 85,
};

const ROWS = [
  { title: 'Driver mode', text: 'All-Terrain' },
  { title: 'Altitude', text: 'Highest11,319 ft' },
  { title: 'Cabin', text: 'awake and reporting' },
  { title: 'Speed', text: 'Top speed92 mph' },
  { title: 'Software', text: '2026.48.0 (earlier build bbbbbbb)' },
];

const CARDS = [
  { id: 'd4000004-0000-0000-0000-000000000008', title: 'Max Charge Limit', text: 'Your current limit is 70%.' },
  { id: 'd4000004-0000-0000-0000-000000000006', title: 'Charge Efficiency', text: 'Into the battery1,125.0 kWh' },
  { id: 'd4000004-0000-0000-0000-000000000007', title: 'Max Charge Rate', text: 'AC or DCDC' },
  { id: 'd4000004-0000-0000-0000-000000000004', title: 'Avg / Session', text: '2 sessions added no energy and are left out of the average.' },
];

/** Returns the list of summary requests made so far. */
async function mock(page: Page, theme: 'dark' | 'light', { delayMs = 0, failing = false } = {}) {
  await installApiMocks(page, theme, {
    status: { drive_mode: 'all_purpose', altitude_m: 120, cabin_temp_c: 21, speed_mph: 0, ota_current_version: '2026.48.0', ota_status: 'idle', battery_limit: 70, charger_status: 'chrgr_sts_not_connected' },
  });
  const requests: string[] = [];
  const answer = (body: unknown) => async (route: import('@playwright/test').Route) => {
    requests.push(route.request().url());
    if (delayMs) await new Promise((done) => setTimeout(done, delayMs));
    await route.fulfill({ status: failing ? 500 : 200, contentType: 'application/json', body: JSON.stringify(body) });
  };
  await page.route('**/v1/dashboard/overview/*/range-summary**', answer(overview));
  await page.route('**/v1/charging/summary/details**', answer(charging));
  await page.route('**/v1/charging/summary?**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(summary) }));
  return requests;
}

const row = (page: Page, title: string) => page.getByTestId('overview-stats').locator('[data-info-popup]').filter({ hasText: title });
const card = (page: Page, id: string) => page.locator(`[data-widget-id="${id}"]`);

async function tabTo(page: Page, name: string) {
  const mark = page.getByRole('button', { name, exact: true });
  for (let presses = 0; presses < 120 && !(await mark.evaluate((node) => node === document.activeElement)); presses += 1) {
    await page.keyboard.press('Tab');
  }
  await expect(mark).toBeFocused();
}

for (const width of [1280, 375, 320]) {
  for (const theme of ['dark', 'light'] as const) {
    const height = width === 1280 ? 800 : width === 375 ? 740 : 640;
    test.describe(`${width}px ${theme}`, () => {
      test.beforeEach(async ({ page }) => {
        await page.setViewportSize({ width, height });
      });

      test('Overview rows: mouse, touch, and keyboard, from one request', async ({ page }, info) => {
        const requests = await mock(page, theme);
        await page.goto('/');
        await expect(row(page, 'Speed')).toContainText('0 mph');
        expect(requests).toHaveLength(0);
        // The "i" every row now has must not cost a row its name.
        for (const { title } of ROWS) {
          const name = row(page, title).getByText(title, { exact: true });
          expect(await name.evaluate((node) => node.scrollWidth - node.clientWidth), `${title} is cut off`).toBeLessThanOrEqual(0);
        }

        const popup = page.getByRole('tooltip');
        for (const { title, text } of ROWS) {
          await hoverAt(page, row(page, title), 0.5, 0.5);
          await expect(popup).toHaveCount(1);
          await expect(popup).toContainText(text);
          await expect(popup.getByTestId('info-range-label')).toHaveText('Last 30 days');
          await expectInside(page, popup);
          await page.screenshot({ path: info.outputPath(`mouse-${title}.png`) });
          await page.mouse.move(2, 2);
          await expect(popup).toHaveCount(0);
        }

        for (const { title, text } of ROWS) {
          await tap(page, row(page, title).getByRole('button', { name: `About ${title}` }));
          await expect(popup).toContainText(text);
          await expectInside(page, popup);
          await page.screenshot({ path: info.outputPath(`touch-${title}.png`) });
          await page.keyboard.press('Escape');
          await expect(popup).toHaveCount(0);
        }

        // A fresh page: Tab starts from the top, with no pointer behind it.
        await page.reload();
        await expect(row(page, 'Speed')).toContainText('0 mph');
        for (const { title, text } of ROWS) {
          await tabTo(page, `About ${title}`);
          await expect(popup).toContainText(text);
          await expectInside(page, popup);
          await page.keyboard.press('Escape');
          await expect(popup).toHaveCount(0);
        }
        // One before the reload and one after it.
        expect(requests.length).toBeLessThanOrEqual(2);
      });

      test('charging cards: mouse, touch, and keyboard, from one request', async ({ page }, info) => {
        const requests = await mock(page, theme);
        await page.goto('/charging');
        await expect(card(page, CARDS[0]!.id)).toContainText('85%');
        expect(requests).toHaveLength(0);

        const popup = page.getByRole('tooltip');
        for (const { id, title, text } of CARDS) {
          await hoverAt(page, card(page, id), 0.4, 0.6);
          await expect(popup).toHaveCount(1);
          await expect(popup).toContainText(text);
          await expect(popup.getByTestId('info-range-label')).toHaveText('Last 30 days');
          await expectInside(page, popup);
          await page.screenshot({ path: info.outputPath(`mouse-${title.replace(/\W+/g, '-')}.png`) });
          await page.mouse.move(2, 2);
          await expect(popup).toHaveCount(0);
        }
        expect(requests).toHaveLength(1);

        for (const { id, title, text } of CARDS) {
          await tap(page, card(page, id).getByRole('button', { name: `About ${title}` }));
          await expect(popup).toContainText(text);
          await expectInside(page, popup);
          await page.screenshot({ path: info.outputPath(`touch-${title.replace(/\W+/g, '-')}.png`) });
          await page.keyboard.press('Escape');
          await expect(popup).toHaveCount(0);
        }
        expect(requests).toHaveLength(1);

        await page.reload();
        await expect(card(page, CARDS[0]!.id)).toContainText('85%');
        for (const { title, text } of CARDS) {
          await tabTo(page, `About ${title}`);
          await expect(popup).toContainText(text);
          await expectInside(page, popup);
          await page.keyboard.press('Escape');
          await expect(popup).toHaveCount(0);
        }
      });
    });
  }
}

test('a slow request says it is loading, and a new range is loaded under its own name', async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const requests = await mock(page, 'dark', { delayMs: 1500 });
  await page.goto('/');
  await expect(row(page, 'Speed')).toContainText('0 mph');
  const popup = page.getByRole('tooltip');
  await hoverAt(page, row(page, 'Speed'), 0.5, 0.5);
  await expect(popup).toContainText('Loading the summary…');
  await page.screenshot({ path: info.outputPath('loading.png') });
  await expect(popup).toContainText('Top speed92 mph');
  await page.mouse.move(2, 2);

  await page.getByRole('button', { name: /Last 30 days/ }).first().click();
  await page.getByRole('button', { name: 'Lifetime', exact: true }).click();
  await page.keyboard.press('Escape');
  await hoverAt(page, row(page, 'Speed'), 0.5, 0.5);
  await expect(popup.getByTestId('info-range')).toHaveText('LifetimeLoading the summary…');
  await expect(popup).toContainText('Top speed92 mph');
  expect(requests).toHaveLength(2);
  expect(requests[1]).toContain('lifetime=true');
});

test('a failed request is said plainly', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await mock(page, 'light', { failing: true });
  await page.goto('/charging');
  const efficiency = card(page, CARDS[1]!.id);
  await expect(efficiency).toContainText('90%');
  await tap(page, efficiency.getByRole('button', { name: 'About Charge Efficiency' }));
  await expect(page.getByRole('tooltip')).toContainText("The details couldn't be loaded.", { timeout: 15000 });
  await page.screenshot({ path: info.outputPath('error.png') });
});

test('lifetime kilometers fit the drive mode table on a small phone', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await mock(page, 'dark');
  await page.route('**/v1/auth/preferences', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ units: { mode: 'metric', distance_unit: 'kilometers', speed_unit: 'kmh', temperature_unit: 'celsius', pressure_unit: 'kpa', altitude_unit: 'meters', place_radius_unit: 'meters', efficiency_display: 'energy_per_distance' } }),
  }));
  await page.goto('/');
  await expect(row(page, 'Speed')).toContainText('0 km/h');
  await tap(page, row(page, 'Driver mode').getByRole('button', { name: 'About Driver mode' }));
  const popup = page.getByRole('tooltip');
  await expect(popup).toContainText('13,599.0 km');
  expect(await popup.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
  await expectInside(page, popup);
  await page.screenshot({ path: info.outputPath('metric.png') });
});

for (const width of [670, 1024]) {
  test(`${width}px: the rows keep their names beside the "i"`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 800 });
    await mock(page, 'light');
    await page.goto('/');
    await expect(row(page, 'Speed')).toContainText('0 mph');
    for (const { title } of ROWS) {
      const name = row(page, title).getByText(title, { exact: true });
      expect(await name.evaluate((node) => node.scrollWidth - node.clientWidth), `${title} is cut off`).toBeLessThanOrEqual(0);
    }
    await hoverAt(page, row(page, 'Driver mode'), 0.5, 0.5);
    await expect(page.getByRole('tooltip')).toContainText('All-Terrain');
    await expectInside(page, page.getByRole('tooltip'));
    await page.screenshot({ path: info.outputPath(`mid-${width}.png`) });
  });
}
