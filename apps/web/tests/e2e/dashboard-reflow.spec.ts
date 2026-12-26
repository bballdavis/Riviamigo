import { expect, test, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { NO_DRIVING_COST } from './drivingCost';

/** In the middle tier a card left alone on its row fills it, rather than leaving a hole. */
test('a fifth card fills its row between phone and desktop widths', async ({ page }) => {
  await page.setViewportSize({ width: 860, height: 900 });
  await installMocks(page);
  await page.goto('/efficiency');
  const cells = page.locator('[data-dashboard-grid="view"] > [data-widget-type="sensor"]');
  await expect(cells).toHaveCount(5);
  const boxes = await cells.evaluateAll((elements) => elements.map((element) => {
    const { top, left, right } = element.getBoundingClientRect();
    return { top: Math.round(top), left: Math.round(left), right: Math.round(right) };
  }));
  const left = Math.min(...boxes.map((box) => box.left));
  const right = Math.max(...boxes.map((box) => box.right));
  for (const top of new Set(boxes.map((box) => box.top))) {
    const row = boxes.filter((box) => box.top === top);
    expect(Math.min(...row.map((box) => box.left))).toBe(left);
    expect(Math.max(...row.map((box) => box.right))).toBe(right);
  }
  expect(boxes.filter((box) => box.top === boxes[4]!.top)).toHaveLength(1);
  if (process.env.E2E_SCREENSHOTS) await page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/efficiency-reflow.png` });
});

async function installMocks(page: Page) {
  const efficiency = readJson('../../../../packages/dashboards/src/defaults/efficiency.json') as { widgets: Array<{ definitionId: string }> };
  // The page has six cards; one fewer leaves an odd one out.
  const dashboards = [{ ...efficiency, widgets: efficiency.widgets.filter((widget) => widget.definitionId !== 'avg_trip_speed_mph') }];
  await page.routeWebSocket('**/v1/vehicles/live**', (socket) => socket.close());
  await page.route('**/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === '/v1/auth/bootstrap') return json(route, { access_token: 'test-access-token', expires_in: 3600, default_vehicle_id: 'vehicle-1' });
    if (path === '/v1/auth/me') return json(route, { user_id: 'e2e-user', email: 'editor@riviamigo.test', role: 'user', default_vehicle_id: 'vehicle-1' });
    if (path === '/v1/auth/preferences') return json(route, { units: unitPreferences() });
    if (path === '/v1/vehicles') return json(route, { vehicles: [testVehicle()] });
    if (path === '/v1/dashboards') return json(route, dashboards);
    if (path.startsWith('/v1/dashboards/')) return json(route, dashboards[0]);
    if (path === '/v1/trips/map') return json(route, { routes: [], total_trips: 0, missing_route_count: 0 });
    if (path.endsWith('/images')) return json(route, { all: [] });
    if (/\/(places|charts|effective|series|trip-tags|chart-sources|daily)$/.test(path)) return json(route, []);
    if (path === '/v1/trips/cost-per-mile') return json(route, NO_DRIVING_COST);
    return json(route, {});
  });
}

function readJson(path: string): unknown { return JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')); }
function testVehicle() { return { id: 'vehicle-1', user_id: 'e2e-user', rivian_vehicle_id: 'rivian-vehicle-1', vin: null, model: 'R1T', year: 2025, trim: 'Adventure', color: 'Forest Green', battery_capacity_kwh: 135, display_name: 'Test R1T', created_at: '2026-01-01T00:00:00Z', images: null, membership_role: 'owner' }; }
function unitPreferences() { return { mode: 'imperial', distance_unit: 'miles', speed_unit: 'mph', temperature_unit: 'fahrenheit', pressure_unit: 'psi', altitude_unit: 'feet', place_radius_unit: 'feet', efficiency_display: 'distance_per_energy' }; }
function json(route: Route, body: unknown) { return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }); }
