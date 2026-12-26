import { expect, test, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { chartPickStore } from './chartPicks';
import { NO_DRIVING_COST } from './drivingCost';

/** The Charging Cost and Energy Charged tooltips: like values line up in columns, and nothing wraps. */

const charging = readJson<{ id: string }>('../../../../packages/dashboards/src/defaults/charging.json');
const chartSeeds = readJson<Array<{
  slug: string;
  name: string;
  description: string;
  enabled: boolean;
  definition: { placements: Array<{ dashboardSlug: string }> };
}>>('../../../../packages/dashboards/src/charts/defaults/defaults.json');

for (const viewport of [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 375, height: 812 },
  { name: 'small phone', width: 320, height: 700 },
]) {
  test(`period tooltips line up in columns (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await installMocks(page);
    await page.goto('/charging');
    for (const chart of ['Charging Cost', 'Energy Charged']) {
      await page.getByRole('button', { name: `Show ${chart} chart in Charging Charts` }).press('Enter');
      await page.getByRole('button', { name: 'Week', exact: true }).click();
      const plot = page.getByRole('group', { name: / by week\./ });
      await plot.scrollIntoViewIfNeeded();
      const box = (await plot.boundingBox())!;
      await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
      await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5);
      const tooltip = page.getByTestId('period-tooltip');
      await expect(tooltip).toBeVisible();
      await page.waitForTimeout(500);
      const layout = await tooltip.evaluate((element, chartRight) => {
        const cells = [...element.querySelectorAll('tr')].map((row) => [...row.children].map((cell) => cell.getBoundingClientRect()));
        const frame = element.getBoundingClientRect();
        const full = cells.filter((row) => row.length === cells[0]!.length);
        return {
          rows: full.length,
          columnEdges: full[0]!.map((_, column) => new Set(full.map((row) => Math.round(row[column]!.right))).size),
          tallest: Math.max(...cells.flat().map((cell) => cell.height)),
          overflow: Math.max(-frame.left, frame.right - chartRight),
        };
      }, box.x + box.width);
      expect(layout.rows).toBeGreaterThan(3);
      expect(layout.columnEdges.every((edges) => edges === 1)).toBe(true);
      expect(layout.tallest).toBeLessThan(26);
      if (process.env.E2E_SCREENSHOTS) await page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/${chart}-${viewport.width}.png` });
      expect(layout.overflow).toBeLessThanOrEqual(0);
      await page.mouse.move(0, 0);
    }
  });
}

function sessions() {
  const groups = [
    { cost_group: 'home', charger_type: 'ac', kwh: 27.9, price: 0.155 },
    { cost_group: 'away_ac', charger_type: 'ac', kwh: 23.4, price: 0.31 },
    { cost_group: 'dc', charger_type: 'dc', kwh: 139.6, price: 0.51 },
  ];
  return Array.from({ length: 8 }, (_, week) => groups.map((group, index) => {
    const day = new Date(Date.UTC(2026, 9, 5 + week * 7 + index)).toISOString();
    const energy = group.kwh + week;
    return {
      session_id: `${week}-${index}`, day_local: day.slice(0, 10), day_start: day, started_at: day, energy_added_kwh: energy,
      cost_usd: energy * group.price, charger_type: group.charger_type, location_name: null, cost_group: group.cost_group,
      delivered_kwh: energy, into_battery_kwh: energy * 0.9, thermal_kwh: energy * 0.06, vehicle_kwh: energy * 0.04,
    };
  })).flat();
}

async function installMocks(page: Page) {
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
    if (path === '/v1/dashboards' && method === 'GET') return json(route, [charging]);
    if (path.startsWith('/v1/dashboards')) {
      return json(route, charging);
    }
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
          config: chart.definition,
        })));
    }
    if (path === '/v1/chart-sources') return json(route, readJson('../../../../packages/dashboards/src/charts/sources/sources.json'));
    if (path === '/v1/charging/chart-series') return json(route, { sessions: [], daily: [], daily_sessions: sessions() });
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
