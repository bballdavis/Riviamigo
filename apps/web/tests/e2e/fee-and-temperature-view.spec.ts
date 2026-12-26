import { expect, test, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { chartPickStore } from './chartPicks';
import { NO_DRIVING_COST } from './drivingCost';

/** The session fee inside a charging cost, and the two views of Efficiency by Temperature. */

const charging = readJson<{ id: string }>('../../../../packages/dashboards/src/defaults/charging.json');
const efficiency = readJson<{ id: string }>('../../../../packages/dashboards/src/defaults/efficiency.json');
const chartSeeds = readJson<Array<{
  slug: string;
  name: string;
  description: string;
  enabled: boolean;
  definition: { placements: Array<{ dashboardSlug: string }>; sources: Array<Record<string, unknown>> };
}>>('../../../../packages/dashboards/src/charts/defaults/defaults.json');

const SESSION = {
  id: 'session-fee', vehicle_id: 'vehicle-1', started_at: '2026-11-02T03:00:00Z', ended_at: '2026-11-02T07:00:00Z',
  location_name: 'Home', charger_type: 'ac', energy_added_kwh: 22.8, delivered_kwh: 22.8, into_battery_kwh: 20.9,
  thermal_kwh: 0.9, vehicle_kwh: 1, energy_source: 'parallax', charge_efficiency_pct: 91.7, soc_start: 40, soc_end: 57,
  cost_usd: 9.21, session_fee_usd: 0.99, cost_currency: 'USD', cost_method: 'profile', source: 'telemetry',
};

/** 10 °F bands, with none for 40 °F. */
const temperatureBands = [20, 30, 50, 60, 70, 80, 90].map((low, index) => ({
  temp_c_low: ((low - 32) * 5) / 9,
  temp_c_high: ((low - 22) * 5) / 9,
  avg_efficiency_wh_mi: 520 - index * 22,
  trip_count: 3 + index,
  total_miles: 48 + index * 61,
  avg_speed_mph: 28 + index * 3,
}));

const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 375, height: 812 },
  { name: 'small phone', width: 320, height: 700 },
];

for (const viewport of VIEWPORTS) {
  test(`a cost shows the session fee inside it (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await installMocks(page);
    await page.goto(`/charging/${SESSION.id}`);
    await expect(page.getByText('$8.22 energy + $0.99 session fee').first()).toBeVisible();
    await shot(page, `fee-session-${viewport.width}`);
    expect(await pageOverflow(page)).toBeLessThanOrEqual(0);

    await page.goto('/charging');
    await page.getByRole('button', { name: 'Show Charging Cost chart in Charging Charts' }).press('Enter');
    for (const period of ['Day', 'Week', 'Month']) {
      await page.getByRole('button', { name: period, exact: true }).click();
      const plot = page.getByRole('group', { name: / by (day|week|month)\./ });
      await plot.scrollIntoViewIfNeeded();
      const box = (await plot.boundingBox())!;
      const tooltip = page.getByTestId('period-tooltip');
      const line = tooltip.getByText(/^Includes \$[\d.]+ in session fees \(\d+ plug-ins?\)$/);
      // Some days have no fee, so look for a bar that does.
      for (let step = 3; step < 20 && !(await line.isVisible()); step += 1) {
        await page.mouse.move(box.x + (box.width * step) / 20, box.y + box.height * 0.5);
        await page.waitForTimeout(150);
      }
      await expect(line).toBeVisible();
      await page.waitForTimeout(400);
      await shot(page, `fee-${period}-${viewport.width}`);
      const frame = (await tooltip.boundingBox())!;
      expect(frame.x).toBeGreaterThanOrEqual(0);
      expect(frame.x + frame.width).toBeLessThanOrEqual(viewport.width);
      await page.mouse.move(0, 0);
    }
  });

  test(`Efficiency by Temperature switches views (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await installMocks(page);
    await page.goto('/efficiency');
    await openTemperature(page);
    const bar = page.getByRole('button', { name: 'Bar chart', exact: true });
    const line = page.getByRole('button', { name: 'Bar + line chart', exact: true });
    const combo = page.locator('[data-chart-renderer="efficiency-band-combo"]');
    await expect(bar).toHaveAttribute('aria-pressed', 'true');
    await expect(combo).toHaveCount(0);
    const cardHeight = async () => Math.round((await page.getByRole('group', { name: 'Chart view' }).locator('xpath=ancestor::*[.//input][1]').boundingBox())!.height);
    const before = await cardHeight();
    await shot(page, `view-bar-${viewport.width}`);

    await line.click();
    await expect(combo).toBeVisible();
    expect(await cardHeight()).toBe(before);
    expect(await pageOverflow(page)).toBeLessThanOrEqual(0);
    // The picker fits its card, so nothing scrolls sideways inside it.
    const search = (await page.getByRole('textbox', { name: 'Search charts' }).boundingBox())!;
    const views = (await page.getByRole('group', { name: 'Chart view' }).boundingBox())!;
    expect(search.x).toBeGreaterThanOrEqual(0);
    expect(views.x + views.width).toBeLessThanOrEqual(viewport.width);
    expect(search.width).toBeGreaterThan(100);
    await page.waitForTimeout(700);
    const box = (await combo.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.5);
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5);
    await expect(page.getByText('Avg speed', { exact: true }).last()).toBeVisible();
    await page.waitForTimeout(400);
    await shot(page, `view-line-${viewport.width}`);

    // Another page and back, without a reload.
    await page.evaluate(() => window.history.pushState({}, '', '/charging'));
    await page.evaluate(() => window.dispatchEvent(new PopStateEvent('popstate')));
    await expect(page.getByRole('button', { name: 'Show Charging Cost chart in Charging Charts' })).toBeVisible();
    await page.goBack();
    await openTemperature(page);
    await expect(line).toHaveAttribute('aria-pressed', 'true');
    await expect(combo).toBeVisible();

    // A refresh keeps the view too.
    await page.reload();
    await openTemperature(page);
    await expect(line).toHaveAttribute('aria-pressed', 'true');
    await expect(combo).toBeVisible();
  });
}

test('Efficiency by Temperature opens in its saved default view', async ({ page }) => {
  await installMocks(page, 'bar-line');
  await page.goto('/efficiency');
  await openTemperature(page);
  await expect(page.locator('[data-chart-renderer="efficiency-band-combo"]')).toBeVisible();
});

test('the full-screen chart on a phone has the view switch', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  // A real full-screen window can't be turned sideways from a test.
  await page.addInitScript(() => { Element.prototype.requestFullscreen = () => Promise.reject(new Error('off')); });
  await installMocks(page);
  await page.goto('/efficiency');
  await openTemperature(page);
  await page.getByRole('button', { name: 'Expand chart' }).click();
  const viewer = page.getByRole('dialog');
  await viewer.getByRole('button', { name: 'Bar + line chart', exact: true }).click();
  await page.setViewportSize({ width: 812, height: 375 });
  await expect(viewer.locator('[data-chart-renderer="efficiency-band-combo"]')).toBeVisible();
  await expect(viewer.getByRole('button', { name: 'Bar + line chart', exact: true, includeHidden: true })).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(400);
  await shot(page, 'view-viewer-812');
  await page.setViewportSize({ width: 375, height: 812 });
  await viewer.getByRole('button', { name: 'Close expanded chart' }).click();
  await expect(page.getByRole('button', { name: 'Bar + line chart', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

async function openTemperature(page: Page) {
  await page.getByRole('button', { name: 'Show Efficiency by Temperature chart in Efficiency Charts' }).press('Enter');
  const views = page.getByRole('group', { name: 'Chart view' });
  await expect(views).toBeVisible();
  await views.scrollIntoViewIfNeeded();
}

function pageOverflow(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

async function shot(page: Page, name: string) {
  if (process.env.E2E_SCREENSHOTS) await page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/${name}.png` });
}

/** Home sessions on alternating days, every other one a fee-less top-up. */
function sessions() {
  return Array.from({ length: 24 }, (_, index) => {
    const day = new Date(Date.UTC(2026, 9, 5 + index * 2)).toISOString();
    const fee = index % 2 === 0 ? 0.99 : 0;
    return {
      session_id: `s-${index}`, day_local: day.slice(0, 10), day_start: day, started_at: day, energy_added_kwh: 20 + index,
      cost_usd: (20 + index) * 0.36 + fee, session_fee_usd: fee, charger_type: 'ac', location_name: 'Home', cost_group: 'home',
      delivered_kwh: 20 + index, into_battery_kwh: 18 + index, thermal_kwh: 1, vehicle_kwh: 1,
    };
  });
}

async function installMocks(page: Page, temperatureView?: string) {
  await page.routeWebSocket('**/v1/vehicles/live**', (socket) => socket.close());
  await page.route('**/v2/auth/preferences/theme', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    headers: { etag: '"theme-dark"' },
    body: JSON.stringify({ schemaVersion: 2, mode: 'dark', selection: { kind: 'builtin', themeId: 'classic' } }),
  }));
  const chartPicks = chartPickStore();
  await page.route('**/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();

    if (path === '/v1/auth/bootstrap') {
      return json(route, {
        access_token: 'test-access-token',
        expires_in: 3600,
        default_vehicle_id: 'vehicle-1',
      });
    }
    if (path === '/v1/auth/me') {
      return json(route, { user_id: 'e2e-user', email: 'editor@riviamigo.test', role: 'user', default_vehicle_id: 'vehicle-1' });
    }
    if (path === '/v1/auth/preferences/chart-favorites') {
      return json(route, { chart_favorites: {} });
    }
    if (path === '/v1/auth/preferences/chart-picks') return json(route, chartPicks.save(request));
    if (path === '/v1/auth/preferences') {
      return json(route, {
        chart_picks: chartPicks.picks,
        units: {
          mode: 'imperial',
          distance_unit: 'miles',
          speed_unit: 'mph',
          temperature_unit: 'fahrenheit',
          pressure_unit: 'psi',
          altitude_unit: 'feet',
          place_radius_unit: 'feet',
          efficiency_display: 'distance_per_energy',
        },
      });
    }
    if (path === '/v1/vehicles') {
      return json(route, {
        vehicles: [{
          id: 'vehicle-1',
          user_id: 'e2e-user',
          rivian_vehicle_id: 'rivian-vehicle-1',
          vin: null,
          model: 'R1T',
          year: 2025,
          trim: 'Adventure',
          color: 'Forest Green',
          battery_capacity_kwh: 135,
          display_name: 'Test R1T',
          created_at: '2026-01-01T00:00:00Z',
          images: null,
          membership_role: 'owner',
        }],
      });
    }
    if (/^\/v1\/vehicles\/[^/]+\/images$/.test(path)) return json(route, { all: [] });
    if (path === '/v1/dashboards' && method === 'GET') return json(route, [charging, efficiency]);
    if (path.startsWith('/v1/dashboards')) return json(route, path.includes('efficiency') ? efficiency : charging);
    if (path === '/v1/charts/effective') {
      const dashboardSlug = url.searchParams.get('dashboard_slug');
      return json(route, chartSeeds
        .filter((chart) => chart.enabled && chart.definition.placements.some(
          (placement) => placement.dashboardSlug === dashboardSlug,
        ))
        .map((chart, index) => ({
          id: `chart-${index + 1}`,
          ownerId: null,
          slug: chart.slug,
          name: chart.name,
          description: chart.description,
          isDefault: true,
          isLocked: false,
          isEnabled: true,
          baselineRevision: 5,
          config: chart.slug === 'efficiency-temperature' && temperatureView
            ? { ...chart.definition, sources: chart.definition.sources.map((source) => ({ ...source, params: { view: temperatureView } })) }
            : chart.definition,
        })));
    }
    if (path === '/v1/chart-sources') return json(route, readJson('../../../../packages/dashboards/src/charts/sources/sources.json'));
    if (path === '/v1/charging/chart-series') return json(route, { sessions: [], daily: [], daily_sessions: sessions() });
    if (path === '/v1/efficiency/vs-temp') return json(route, temperatureBands);
    if (path === `/v1/charging/${SESSION.id}`) return json(route, { session: SESSION, curve: [] });
    if (path === '/v1/charging') return json(route, { items: [], total: 0, page: 1, per_page: 15 });
    if (path === '/v1/places') return json(route, []);
    if (path === '/v1/metrics/catalog') return json(route, { metrics: [] });
    if (path === '/v1/charging/summary') return json(route, {});
    if (path === '/v1/trips/cost-per-mile') return json(route, NO_DRIVING_COST);
    return json(route, {});
  });
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as T;
}

function json(route: Route, body: unknown) {
  return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
}
