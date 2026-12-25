import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import type { DashboardConfig } from '../../../../packages/dashboards/src/schema';

/**
 * Info popups (issues #281 and #284) in a browser, with a mouse, a finger, and
 * the keyboard on one device: the rules follow the input in use, not the
 * screen, so each width runs all three.
 */

const NARROW_ID = 'e2840000-0000-0000-0000-000000000001';
const NARROW_TITLE = 'Lifetime charge efficiency of this vehicle';
const DASHBOARDS = ['dashboard', 'efficiency', 'trips'].map((slug) => {
  const dashboard = readJson<DashboardConfig>(`../../../../packages/dashboards/src/defaults/${slug}.json`);
  return slug !== 'efficiency' ? dashboard : {
    ...dashboard,
    widgets: [
      ...dashboard.widgets,
      // The narrowest card there is, with everything a title row can hold.
      {
        id: NARROW_ID,
        componentType: 'sensor',
        definitionId: 'battery_charge_efficiency',
        title: NARROW_TITLE,
        options: { linkedChart: { sectionWidgetId: 'd3000003-0000-0000-0000-000000000005', chartSlug: 'efficiency-trend' } },
        layout: { x: 0, y: 14, w: 2, h: 2 },
      },
    ] as DashboardConfig['widgets'],
  };
});
const chartSeeds = readJson<Array<{
  slug: string;
  name: string;
  description: string;
  enabled: boolean;
  definition: { placements: Array<{ dashboardSlug: string }> };
}>>('../../../../packages/dashboards/src/charts/defaults/defaults.json');
const chartSources = readJson<unknown[]>('../../../../packages/dashboards/src/charts/sources/sources.json');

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
      await installApiMocks(page, theme);
    });

    test('mouse: hover anywhere on a card explains it, and a click keeps its job', async ({ page }, info) => {
      await page.goto('/efficiency');
      const overall = widget(page, 'd3000003-0000-0000-0000-000000000006');
      await expect(overall).toContainText('mi/kWh');
      // On the value, not the icon.
      await hoverAt(page, overall, 0.3, 0.7);
      const popup = page.getByRole('tooltip');
      await expect(popup).toContainText('Miles driven for all the energy that left the battery');
      await expect(popup.getByTestId('info-card-numbers')).toHaveText('78.0 kWh used over 57 mi');
      await expectInside(page, popup);
      await page.screenshot({ path: info.outputPath('overall.png') });

      const average = widget(page, 'd3000003-0000-0000-0000-000000000001');
      await hoverAt(page, average, 0.4, 0.6);
      await expect(popup).toHaveCount(1);
      await expect(popup).toContainText('Based on 57 mi of 57 mi driven');
      await expect(popup.getByTestId('info-popup-link')).toContainText('Click to show Efficiency Trend chart');
      await page.screenshot({ path: info.outputPath('average.png') });
      await average.getByTestId('sensor-chip-link').click();
      await expect(popup).toHaveCount(0);
      await expect(page.locator('[data-widget-id="d3000003-0000-0000-0000-000000000005"]')
        .getByRole('button', { name: 'Chart', exact: true })).toContainText('Efficiency Trend');
    });

    test('touch: the "i" explains, the last line goes there, and scrolling closes', async ({ page }, info) => {
      await page.goto('/trips');
      const average = widget(page, 'd5000005-0000-0000-0000-000000000003');
      await expect(average).toContainText('mi/kWh');
      const mark = average.getByRole('button', { name: 'About Avg Efficiency' });
      await tap(page, mark);
      const popup = page.getByRole('dialog', { name: 'Avg Efficiency' });
      await expect(popup).toContainText('across all trips in this range.');
      const go = popup.getByRole('button', { name: 'Open Trip History' });
      expect((await go.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await expectInside(page, popup);
      await page.screenshot({ path: info.outputPath('trips-touch.png') });

      // The rest of the popup does nothing.
      await tap(page, popup.getByTestId('info-card-numbers'));
      await expect(popup).toBeVisible();

      // Outside the card and the popup closes it.
      await page.touchscreen.tap(width / 2, 4);
      await expect(popup).toHaveCount(0);

      // Scrolling the card closes it.
      await tap(page, mark);
      await expect(popup).toBeVisible();
      await average.evaluate((element) => {
        let scroller: Element | null = element;
        while (scroller && !(scroller.scrollHeight > scroller.clientHeight + 200 && getComputedStyle(scroller).overflowY !== 'visible' && getComputedStyle(scroller).overflowY !== 'hidden')) scroller = scroller.parentElement;
        (scroller ?? document.scrollingElement!).scrollBy(0, 120);
      });
      await expect(popup).toHaveCount(0);

      // The button follows the link.
      await tap(page, mark);
      await tap(page, go);
      await expect(popup).toHaveCount(0);
      await expect(widget(page, 'd5000005-0000-0000-0000-000000000006')).toBeInViewport();
    });

    test('touch: a card without a link opens from anywhere; a linked one follows its link', async ({ page }) => {
      await page.goto('/efficiency');
      const overall = widget(page, 'd3000003-0000-0000-0000-000000000006');
      await expect(overall).toContainText('mi/kWh');
      await overall.scrollIntoViewIfNeeded();
      const box = (await overall.boundingBox())!;
      await page.touchscreen.tap(box.x + box.width * 0.3, box.y + box.height * 0.7);
      await expect(page.getByRole('tooltip')).toContainText('driving and parked');
      await page.keyboard.press('Escape');

      const average = widget(page, 'd3000003-0000-0000-0000-000000000001');
      await average.scrollIntoViewIfNeeded();
      const linked = (await average.boundingBox())!;
      await page.touchscreen.tap(linked.x + linked.width * 0.4, linked.y + linked.height * 0.6);
      await expect(page.getByTestId('info-card')).toHaveCount(0);
      await expect(page.locator('[data-widget-id="d3000003-0000-0000-0000-000000000005"]')
        .getByRole('button', { name: 'Chart', exact: true })).toContainText('Efficiency Trend');
    });

    test('keyboard: Tab reaches a card, focus explains it, Escape closes', async ({ page }) => {
      await page.goto('/efficiency');
      const average = widget(page, 'd3000003-0000-0000-0000-000000000001');
      await expect(average).toContainText('mi/kWh');
      const link = average.getByTestId('sensor-chip-link');
      for (let presses = 0; presses < 80 && !(await link.evaluate((node) => node === document.activeElement)); presses += 1) {
        await page.keyboard.press('Tab');
      }
      await expect(link).toBeFocused();
      await expect(page.getByRole('tooltip')).toContainText('Select to show Efficiency Trend chart');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('tooltip')).toHaveCount(0);
      await page.keyboard.press('Tab');
      await expect(average.getByRole('button', { name: 'About Avg Consumption (net)' })).toBeFocused();
      await expect(page.getByRole('tooltip')).toBeVisible();
    });

    test('a narrow card keeps its icons and says why it has no value', async ({ page }, info) => {
      await page.goto('/efficiency');
      const card = widget(page, NARROW_ID).getByTestId('sensor-chip');
      await card.scrollIntoViewIfNeeded();
      const mark = card.getByRole('button', { name: `About ${NARROW_TITLE}` });
      const outer = (await card.boundingBox())!;
      for (const icon of [mark, card.getByTestId('sensor-chip-link-icon')]) {
        const box = (await icon.boundingBox())!;
        expect(box.width).toBeGreaterThanOrEqual(10);
        expect(box.x).toBeGreaterThanOrEqual(outer.x);
        expect(box.x + box.width).toBeLessThanOrEqual(outer.x + outer.width);
      }
      await tap(page, mark);
      const popup = page.getByRole('dialog', { name: NARROW_TITLE });
      await expect(popup).toContainText(NARROW_TITLE);
      await expect(popup).toContainText('No charging session has both the energy delivered');
      await expectInside(page, popup);
      await page.screenshot({ path: info.outputPath('narrow.png') });
    });

    test('Health: tiles explain on the first tap and go on the second; rows explain on hover', async ({ page }, info) => {
      await page.goto('/vehicle-health');
      const tile = page.getByTestId('health-tile-tires');
      await expect(tile).toContainText('Normal');
      await tap(page, tile);
      const popup = page.getByRole('dialog', { name: 'Tire pressure' });
      await expect(popup.getByRole('button', { name: 'Tap again to open Tire Pressure' })).toBeVisible();
      await expectInside(page, popup);
      await page.screenshot({ path: info.outputPath('health-tile.png') });
      await tap(page, tile);
      await expect(popup).toHaveCount(0);
      await expect(page.locator('#health-tire-pressure')).toBeFocused();

      const row = page.locator('[data-info-popup]', { hasText: 'Vehicle mass' }).last();
      await row.scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await row.hover();
      await expect(page.getByRole('tooltip')).toContainText("Rivian hasn't sent a mass estimate yet.");
      await expectInside(page, page.getByRole('tooltip'));
      await page.screenshot({ path: info.outputPath('health-line.png') });
      await page.mouse.move(0, 0);

      const panel = page.locator('[data-info-popup]', { has: page.getByText('HV Thermal Activity', { exact: true }) }).last();
      await panel.scrollIntoViewIfNeeded();
      await panel.hover();
      await expect(page.getByRole('tooltip')).toBeVisible();
      await page.screenshot({ path: info.outputPath('health-panel.png') });
    });

    test('Overview: a stat row without a reading says why', async ({ page }, info) => {
      await page.goto('/');
      const row = page.locator('[data-info-popup]', { hasText: /12V|Outside|Cabin/ }).first();
      await row.scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await row.hover();
      await expect(page.getByRole('tooltip')).toContainText('Why');
      await expectInside(page, page.getByRole('tooltip'));
      await page.screenshot({ path: info.outputPath('overview.png') });
    });
  });
}

test('edit mode has no info popups', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await installApiMocks(page, 'dark');
  await page.goto('/efficiency');
  await expect(page.getByTestId('info-mark').first()).toBeVisible();
  await page.getByRole('button', { name: /edit/i }).first().click();
  const frame = page.locator('[data-widget-frame="edit"][data-widget-id="d3000003-0000-0000-0000-000000000006"]');
  await expect(frame).toBeVisible();
  await expect(frame.getByTestId('info-mark')).toHaveCount(0);
  await frame.hover();
  await expect(page.getByTestId('info-card')).toHaveCount(0);
});

function widget(page: Page, id: string) {
  return page.locator(`[data-widget-id="${id}"]`);
}

async function hoverAt(page: Page, target: Locator, x: number, y: number) {
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + box.width * x, box.y + box.height * y);
}

async function tap(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
}

async function expectInside(page: Page, popup: Locator) {
  const box = (await popup.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
}

async function installApiMocks(page: Page, theme: 'dark' | 'light') {
  const now = new Date().toISOString();
  await page.addInitScript(() => {
    window.localStorage.setItem('rm-show-dashboard-edit-button:e2e-user', 'true');
  });
  await page.routeWebSocket('**/v1/vehicles/live**', (socket) => socket.close());
  await page.route('**/v2/auth/preferences/theme', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    headers: { etag: `"theme-${theme}"` },
    body: JSON.stringify({ schemaVersion: 2, mode: theme, selection: { kind: 'builtin', themeId: 'classic' } }),
  }));
  const tires = {
    ts: now,
    tire_fl_psi: 48, tire_fr_psi: 48, tire_rl_psi: 48, tire_rr_psi: 48,
    tire_fl_status: 'normal', tire_fr_status: 'normal', tire_rl_status: 'normal', tire_rr_status: 'normal',
  };
  await page.route('**/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (path === '/v1/auth/bootstrap') {
      return json(route, { access_token: 'test-access-token', expires_in: 3600, default_vehicle_id: 'vehicle-1' });
    }
    if (path === '/v1/auth/me') {
      return json(route, { user_id: 'e2e-user', email: 'editor@riviamigo.test', role: 'user', default_vehicle_id: 'vehicle-1' });
    }
    if (path === '/v1/auth/preferences/chart-favorites') return json(route, { chart_favorites: {} });
    if (path === '/v1/auth/preferences') {
      return json(route, {
        units: {
          mode: 'imperial', distance_unit: 'miles', speed_unit: 'mph', temperature_unit: 'fahrenheit', pressure_unit: 'psi',
          altitude_unit: 'feet', place_radius_unit: 'feet', efficiency_display: 'distance_per_energy',
        },
      });
    }
    if (path === '/v1/vehicles') {
      return json(route, {
        vehicles: [{
          id: 'vehicle-1', user_id: 'e2e-user', rivian_vehicle_id: 'rivian-vehicle-1', vin: null, model: 'R1T', year: 2025,
          trim: 'Adventure', color: 'Forest Green', battery_capacity_kwh: 135, display_name: 'Test R1T',
          created_at: '2026-01-01T00:00:00Z', images: null, membership_role: 'owner',
        }],
      });
    }
    if (/^\/v1\/vehicles\/[^/]+\/images$/.test(path)) return json(route, { all: [] });
    if (/^\/v1\/vehicles\/[^/]+\/status$/.test(path)) {
      return json(route, { vehicle_id: 'vehicle-1', battery_level: 71, range_miles: 210, is_online: true, ...tires });
    }
    if (/^\/v1\/vehicles\/[^/]+\/health$/.test(path)) {
      return json(route, {
        vehicle_id: 'vehicle-1',
        vehicle: { name: 'Test R1T', model: 'R1T', trim: 'Adventure', vin: null },
        generated_at: now,
        runtime: { is_online: true, last_event_at: now, worker_health: 'connected', worker_health_msg: null, auth_state: 'authorized', auth_reason_code: null, updated_at: now },
        latest: { ts: now, twelve_volt_health: 'normal', hv_thermal_event: 'none', ota_current_version: '2026.10.2', ota_available_version: null, ota_status: 'idle', ota_current_status: 'idle', is_online: true },
        tires,
        closures: null,
        current_software_version: '2026.10.2',
        ota_release_notes_url: null,
        software_history: [],
        thermal_events_30d: 0,
        extended_telemetry: {
          collector: null, parallax: null, legacy_charging_session: null, session_repair: null, network: null,
          efficiency: { source_at: now, reference_wh_per_km: 207, learned_wh_per_km: null, learned_source_at: null, mode_ranges_km: {} },
          mass: null, cold_weather: null,
        },
      });
    }
    if (path.startsWith('/v1/external/iconify/')) {
      const names = (url.searchParams.get('icons') ?? '').split(',').filter(Boolean);
      const body = '<circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2"/>';
      return json(route, {
        prefix: path.split('/').at(-1)!.replace('.json', ''),
        width: 24, height: 24,
        icons: Object.fromEntries(names.map((name) => [name, { body }])),
      });
    }
    if (path === '/v1/dashboards') return json(route, DASHBOARDS);
    if (path.startsWith('/v1/dashboards/')) {
      const key = path.split('/').at(-1);
      return json(route, DASHBOARDS.find((dashboard) => dashboard.slug === key || dashboard.id === key) ?? DASHBOARDS[0]);
    }
    if (path === '/v1/charts/effective') {
      const slug = url.searchParams.get('dashboard_slug');
      return json(route, chartSeeds
        .filter((chart) => chart.enabled && chart.definition.placements.some((placement) => placement.dashboardSlug === slug))
        .map((chart, index) => ({
          id: `chart-${index + 1}`, ownerId: null, slug: chart.slug, name: chart.name, description: chart.description,
          isDefault: true, isLocked: false, isEnabled: true, baselineRevision: 5, config: chart.definition,
        })));
    }
    if (path === '/v1/chart-sources') return json(route, chartSources);
    if (path === '/v1/metrics/catalog') return json(route, { metrics: [] });
    if (path === '/v1/metrics/batch') {
      return json(route, {
        values: [{ metric: 'avg_efficiency', value: 833, unit: 'Wh/mi', label: 'Avg Efficiency', ts: now }],
        series: [{ metric: 'avg_efficiency', points: [{ ts: now, value: 833 }] }],
        bucket: 'day', density: 'compact', max_points: 96,
      });
    }
    if (path === '/v1/efficiency/summary') {
      return json(route, {
        avg_wh_per_mi: 833, p10_wh_per_mi: 700, p90_wh_per_mi: 900, total_miles: 57, efficiency_miles: 57, coverage_percent: 100,
        overall: { wh_per_mi: 1368, energy_used_kwh: 78, miles: 57 },
      });
    }
    if (path === '/v1/battery/health') {
      return json(route, { usable_now_kwh: 128, usable_new_kwh: 131, battery_health_pct: 97.7, estimated_degradation_pct: 2.3, charging_cycles: 40, charge_count: 90, total_energy_added_kwh: 900, total_energy_used_kwh: 850, charging_efficiency_pct: null });
    }
    if (path === '/v1/trips') return json(route, { trips: [], total: 0, page: 1, per_page: 25 });
    if (path.startsWith('/v1/trips/') || path.startsWith('/v1/battery/') || path.startsWith('/v1/efficiency/')) return json(route, []);
    return json(route, {});
  });
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as T;
}

function json(route: Route, body: unknown) {
  return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
}
