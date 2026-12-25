import { expect, test, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';

/**
 * Picking a chart bar filters the list below it (issues #278, #279). A real
 * browser is needed: jsdom neither retargets a captured click nor lays out bars.
 */

const trips = readJson<{ widgets: Array<{ id: string; layout: { y: number } }> }>('../../../../packages/dashboards/src/defaults/trips.json');
const charging = readJson<object>('../../../../packages/dashboards/src/defaults/charging.json');
const chartSeeds = readJson<Array<{
  slug: string;
  name: string;
  description: string;
  enabled: boolean;
  definition: { placements: Array<{ dashboardSlug: string }> };
}>>('../../../../packages/dashboards/src/charts/defaults/defaults.json');

const TIMEZONE = 'America/Chicago';
/** `YYYY-MM-DD`, this many days before today. */
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const DAYS = [6, 5, 4, 3].map(daysAgo);

test('a mouse click on a charging bar filters the sessions, and a drag zooms instead', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await installMocks(page);
  await page.goto('/charging');
  // The mock counts one session for a picked day and four without one.
  const table = page.getByText(/^Page 1 of 1 · \d+ sessions?$/);
  const bars = page.getByTestId('daily-charge-sessions-chart').getByRole('button');
  await expect(bars).toHaveCount(4);
  await bars.first().scrollIntoViewIfNeeded();
  await expect(table).toHaveText('Page 1 of 1 · 4 sessions');

  await bars.nth(1).click();
  await expect(table).toHaveText('Page 1 of 1 · 1 session');
  await bars.nth(1).click();
  await expect(table).toHaveText('Page 1 of 1 · 4 sessions');

  const from = (await bars.nth(1).boundingBox())!;
  const to = (await bars.nth(2).boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height - 4);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height - 4, { steps: 8 });
  await page.mouse.up();
  // Zoomed to the two days, with neither of them picked.
  await expect(bars).toHaveCount(2);
  await expect(table).toHaveText('Page 1 of 1 · 4 sessions');
  await bars.first().click();
  await expect(table).toHaveText('Page 1 of 1 · 1 session');
});

test('the DC Fast Charging card opens the DC charging curve chart', async ({ page }) => {
  await installMocks(page);
  await page.goto('/charging');
  await page.getByRole('button', { name: 'Show DC Charging Curve Trend chart in Charging Charts' }).press('Enter');
  await expect(page.getByRole('button', { name: 'Chart', exact: true })).toContainText('DC Charging Curve Trend');
});

for (const viewport of [
  { name: 'desktop', width: 1280, height: 900, touch: false },
  { name: 'phone', width: 375, height: 812, touch: true },
]) {
  test.describe(`Daily Driving (${viewport.name})`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height }, hasTouch: viewport.touch, isMobile: viewport.touch });

    test('picking a bar filters Trip History and Trip Map, and the chart and cards stay', async ({ page }) => {
      const requests = await installMocks(page);
      await page.goto('/trips');
      const plot = page.getByRole('group', { name: / by day\./ });
      await expect(plot.getByRole('button')).toHaveCount(4);
      await plot.scrollIntoViewIfNeeded();
      const bars = plot.getByRole('button');
      const press = async (index: number, part = 0.5) => {
        await bars.nth(index).scrollIntoViewIfNeeded();
        const box = (await bars.nth(index).boundingBox())!;
        const x = box.x + box.width / 2;
        const y = box.y + box.height * part;
        if (viewport.touch) await page.touchscreen.tap(x, y);
        else await page.mouse.click(x, y);
      };
      const range = (list: URLSearchParams[]) => [list.at(-1)!.get('from')!, list.at(-1)!.get('to')!];
      // The table loads once it is near the screen.
      await page.locator('[data-widget-id="d5000005-0000-0000-0000-000000000006"]').scrollIntoViewIfNeeded();
      await expect.poll(() => Math.min(requests.map.length, requests.trips.length)).toBeGreaterThan(0);
      const pageRange = range(requests.trips);
      const dailyCount = requests.daily.length;
      const cards = () => page.locator('[data-testid="sensor-chip"]').allInnerTexts();
      const cardsBefore = await cards();
      const dayRange = (index: number) => [
        expect.stringMatching(new RegExp(`^${DAYS[index]}T0[56]:00:00\\.000Z$`)),
        expect.stringMatching(/T0[56]:59:59\.999999Z$/),
      ];
      const pressed = () => bars.evaluateAll((items) => items.map((item) => item.getAttribute('aria-pressed') === 'true'));

      await press(1);
      await expect.poll(() => range(requests.trips)).toEqual(dayRange(1));
      await expect.poll(() => range(requests.map)).toEqual(dayRange(1));
      expect(await pressed()).toEqual([false, true, false, false]);
      const clear = page.getByRole('button', { name: /^Clear .+ filter$/ });
      await expect(clear).toBeVisible();

      // Another bar switches; the same bar again clears.
      await press(2);
      await expect.poll(() => range(requests.trips)).toEqual(dayRange(2));
      await press(2);
      await expect(clear).toHaveCount(0);
      expect(await pressed()).toEqual([false, false, false, false]);

      // The empty room above a short bar belongs to it too.
      const plotBox = (await plot.boundingBox())!;
      const barBox = (await bars.nth(0).boundingBox())!;
      if (viewport.touch) await page.touchscreen.tap(barBox.x + barBox.width / 2, plotBox.y + 8);
      else await page.mouse.click(barBox.x + barBox.width / 2, plotBox.y + 8);
      await expect.poll(() => range(requests.trips)).toEqual(dayRange(0));
      await clear.click();
      await expect(clear).toHaveCount(0);

      // Keyboard.
      await bars.nth(3).focus();
      await page.keyboard.press('Enter');
      await expect.poll(() => range(requests.map)).toEqual(dayRange(3));
      await expect(bars.nth(3)).toBeFocused();
      await page.keyboard.press(' ');
      await expect(clear).toHaveCount(0);

      // Changing the grouping clears the pick, and a week clips to the page's range.
      await press(1);
      await expect(clear).toBeVisible();
      await page.getByRole('button', { name: 'Week', exact: true }).click();
      await expect(clear).toHaveCount(0);
      const weeks = page.getByRole('group', { name: / by week\./ }).getByRole('button');
      await weeks.last().press('Enter');
      await expect(page.getByText(/^Week of /)).toBeVisible();
      await expect.poll(() => Date.parse(range(requests.trips)[1]!)).toBeLessThanOrEqual(Date.parse(pageRange[1]!));

      // Neither the chart's data nor the cards moved.
      expect(requests.daily.slice(dailyCount).every((query) => query.get('from') === pageRange[0])).toBe(true);
      expect(await cards()).toEqual(cardsBefore);

      // A new date range clears the pick.
      await page.getByRole('button', { name: 'Last 30 days' }).click();
      await page.getByRole('button', { name: 'Last 90 days' }).click();
      await expect(clear).toHaveCount(0);
      if (process.env.E2E_SCREENSHOTS) await page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/driving-${viewport.width}.png`, fullPage: true });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    });
  });
}

test('dragging across Daily Driving bars zooms without picking one', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await installMocks(page);
  await page.goto('/trips');
  const bars = page.getByRole('group', { name: / by day\./ }).getByRole('button');
  await expect(bars).toHaveCount(4);
  await bars.first().scrollIntoViewIfNeeded();
  const from = (await bars.nth(1).boundingBox())!;
  const to = (await bars.nth(2).boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height - 4);
  // Recharts follows the pointer a frame behind.
  await page.waitForTimeout(100);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height - 4, { steps: 8 });
  await page.waitForTimeout(100);
  await page.mouse.up();
  await expect(bars).toHaveCount(2);
  await expect(page.getByRole('button', { name: /^Clear .+ filter$/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Return to full chart view' }).click();
  await expect(bars).toHaveCount(4);
});

test('the default Trips page puts the map next to Trip History', async ({ page }) => {
  await installMocks(page);
  await page.goto('/trips');
  const top = async (id: string) => (await page.locator(`[data-widget-id="${id}"]`).boundingBox())!.y;
  const [charts, map, table] = ['08', '05', '06'].map((suffix) => `d5000005-0000-0000-0000-0000000000${suffix}`);
  await expect(page.locator(`[data-widget-id="${table}"]`)).toBeAttached();
  expect(await top(charts!)).toBeLessThan(await top(map!));
  expect(await top(map!)).toBeLessThan(await top(table!));
});

async function installMocks(page: Page) {
  const requests = { trips: [] as URLSearchParams[], map: [] as URLSearchParams[], daily: [] as URLSearchParams[] };
  await page.routeWebSocket('**/v1/vehicles/live**', (socket) => socket.close());
  await page.route('**/v2/auth/preferences/theme', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    headers: { etag: '"theme-dark"' },
    body: JSON.stringify({ schemaVersion: 2, mode: 'dark', selection: { kind: 'builtin', themeId: 'classic' } }),
  }));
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
    if (path === '/v1/auth/preferences') {
      return json(route, {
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
    if (path === '/v1/settings/timezone') return json(route, { timezone: TIMEZONE });
    if (path === '/v1/dashboards' && method === 'GET') return json(route, [trips, charging]);
    if (path.startsWith('/v1/dashboards')) return json(route, url.pathname.includes('charging') ? charging : trips);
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
    if (path === '/v1/trips/daily') {
      requests.daily.push(url.searchParams);
      return json(route, DAYS.map((day, index) => ({
        day_local: day, day_start: `${day}T00:00:00Z`, trip_count: index + 1, distance_miles: 20 + index * 10,
        duration_seconds: 3600, max_speed_mph: 60,
      })));
    }
    if (path === '/v1/trips/map') {
      requests.map.push(url.searchParams);
      return json(route, { routes: [], total_trips: 0, missing_route_count: 0 });
    }
    if (path === '/v1/trips') {
      requests.trips.push(url.searchParams);
      return json(route, { items: [], total: 0, page: 1, per_page: 15 });
    }
    if (path === '/v1/charging/chart-series') {
      return json(route, {
        sessions: [],
        daily: DAYS.map((day, index) => ({ day_local: day, day_start: `${day}T00:00:00Z`, total_energy_kwh: 30 + index * 5, session_count: 1 })),
        daily_sessions: DAYS.map((day, index) => ({
          session_id: day, day_local: day, day_start: `${day}T00:00:00Z`, started_at: `${day}T12:00:00Z`,
          energy_added_kwh: 30 + index * 5, cost_usd: 4, charger_type: 'ac', location_name: null, cost_group: 'home',
        })),
      });
    }
    if (path === '/v1/charging') {
      const total = url.searchParams.has('session_day_local') ? 1 : DAYS.length;
      return json(route, { items: [], total, page: 1, per_page: 15 });
    }
    if (path === '/v1/places') return json(route, []);
    if (path.endsWith('/trip-tags')) return json(route, []);
    if (path === '/v1/metrics/catalog') return json(route, { metrics: [] });
    if (path === '/v1/charging/summary') return json(route, {});
    return json(route, {});
  });
  return requests;
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as T;
}

function json(route: Route, body: unknown) {
  return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
}
