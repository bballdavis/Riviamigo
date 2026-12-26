import { expect, test, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { centerOf, finger } from './dragHelpers';
import { NO_DRIVING_COST } from './drivingCost';

/** Set `E2E_SCREENSHOTS` to a folder to keep a picture of each step. */
async function snap(page: Page, name: string) {
  if (process.env.E2E_SCREENSHOTS) await page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/${name}.png`, fullPage: true });
}

test('a table laid out in Settings shows up on its page and survives a reload', async ({ page }) => {
  const requests = await installMocks(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/settings?section=tables');
  await expect(page.getByRole('heading', { name: 'Phantom Drain periods' })).toBeVisible();
  await snap(page, 'tables-list-desktop');

  await page.getByRole('button', { name: 'Edit Trip History' }).click();
  const preview = page.getByRole('region', { name: 'Preview' });
  await page.getByRole('switch', { name: 'Show Average Speed' }).click();
  await page.getByRole('switch', { name: 'Show Top Speed' }).click();
  await expect(preview.getByRole('columnheader', { name: 'Top Speed' })).toBeAttached();

  // Drag Top Speed to the top of the list.
  await page.locator('[data-column-id="max_speed_mph"]').dragTo(page.locator('[data-column-id="started_at"]'));
  await expect(page.locator('[data-column-id]').first()).toHaveAttribute('data-column-id', 'max_speed_mph');
  await expect(preview.getByRole('columnheader').first()).toHaveText('Top Speed');
  await preview.getByRole('columnheader', { name: 'Distance' }).click();
  await expect(page.getByRole('button', { name: 'Highest first' })).toHaveAttribute('aria-pressed', 'true');
  await expectNothingCut(page, preview.getByRole('table'));
  await snap(page, 'tables-editor-desktop');
  await page.getByRole('region', { name: 'Unsaved changes' }).getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Customized')).toBeVisible();

  await page.goto('/trips');
  await showTripHistory(page);
  const headers = page.getByRole('columnheader');
  await expect(headers.first()).toHaveText('Top Speed');
  await expect(page.getByRole('columnheader', { name: 'Avg. Speed' })).toBeAttached();
  expect(requests.trips.at(-1)).toMatchObject({ sort_by: 'distance_mi', sort_dir: 'desc', page: '1' });
  expect(requests.trips.every((request) => request.sort_by === 'distance_mi')).toBe(true);
  await expectNothingCut(page, page.getByRole('table'));
  await snap(page, 'trips-customized-desktop');
  await page.reload();
  await showTripHistory(page);
  await expect(headers.first()).toHaveText('Top Speed');
});

test('a switch takes its first click while a moved column is picked up', async ({ page }) => {
  await installMocks(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/settings?section=tables');
  await page.getByRole('button', { name: 'Edit Trip History' }).click();
  const toggle = page.getByRole('switch', { name: 'Show Average Speed' });
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await page.getByRole('button', { name: 'Reorder Average Speed' }).click();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await page.waitForTimeout(200);
  const at = await centerOf(toggle);
  // As long as a person holds a click: enough for the rows to slide back if the press put the row down.
  await page.mouse.click(at.x, at.y, { delay: 250 });
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
});

test('the editor and the page cards fit a phone', async ({ page }) => {
  await installMocks(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/settings?section=tables');
  await expect(page.getByRole('button', { name: 'Edit Trip History' })).toBeVisible();
  await expectNoPageOverflow(page);
  await snap(page, 'tables-list-phone');
  await page.getByRole('button', { name: 'Edit Trip History' }).click();
  await page.getByRole('button', { name: 'Move Date down' }).click();
  await expect(page.locator('[data-column-id]').first()).toHaveAttribute('data-column-id', 'start');
  const button = await page.getByRole('button', { name: 'Move Date down' }).boundingBox();
  expect(button?.height).toBeGreaterThanOrEqual(44);
  await expectNoPageOverflow(page);
  await snap(page, 'tables-editor-phone');

  await page.goto('/trips');
  await showTripHistory(page);
  await expect(page.getByText('Trip 1 start').first()).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
  await expectNoPageOverflow(page);
  // The battery range shares the line with the distance, down to a small phone.
  for (const width of [375, 320]) {
    await page.setViewportSize({ width, height: 812 });
    const soc = page.getByTestId('trip-card-soc').first();
    await soc.scrollIntoViewIfNeeded();
    const [range, distance] = await Promise.all([soc.boundingBox(), page.getByText('158 mi', { exact: true }).first().boundingBox()]);
    expect(Math.abs(range!.y + range!.height / 2 - (distance!.y + distance!.height / 2))).toBeLessThan(4);
    await expectNoPageOverflow(page);
    if (process.env.E2E_SCREENSHOTS) await page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/trips-cards-${width}.png` });
  }
});

test.describe('on a touch screen', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test('a finger drags a column by its grip, and the switches still answer a tap', async ({ page }) => {
    await installMocks(page);
    await page.goto('/settings?section=tables');
    await page.getByRole('button', { name: 'Edit Trip History' }).tap();
    const rows = page.locator('[data-column-id]');
    const toggle = page.getByRole('switch', { name: 'Show Average Speed' });
    await toggle.tap();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');

    const third = rows.nth(2);
    const id = await third.getAttribute('data-column-id');
    const grip = third.getByRole('button', { name: /^Reorder / });
    await grip.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    const from = await centerOf(grip);
    const top = await centerOf(rows.first());
    const touch = await finger(page);
    await touch.down(from);
    await touch.move({ x: from.x, y: top.y - 10 });
    await page.waitForTimeout(200);
    // Not a full-page picture: that would resize the screen under the finger.
    if (process.env.E2E_SCREENSHOTS) await page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/tables-touch-dragging-phone.png` });
    await touch.up();
    await expect(rows.first()).toHaveAttribute('data-column-id', id!);
    await expect(page.getByRole('region', { name: 'Unsaved changes' })).toBeVisible();
  });
});

/** Trip History is below the map and charts, and loads once it is near the screen. */
async function showTripHistory(page: Page) {
  await page.locator('[data-widget-id="d5000005-0000-0000-0000-000000000006"]').scrollIntoViewIfNeeded();
}

async function expectNoPageOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

/** Every header shows its whole label, and the table scrolls inside its own frame. */
async function expectNothingCut(page: Page, table: ReturnType<Page['locator']>) {
  await expectNoPageOverflow(page);
  const result = await table.evaluate((element) => {
    const frame = element.parentElement!;
    return {
      scrolls: getComputedStyle(frame).overflowX === 'auto' && frame.scrollWidth > frame.clientWidth,
      cut: [...element.querySelectorAll('th')].filter((header) => header.scrollWidth > header.clientWidth).map((header) => header.textContent),
    };
  });
  expect(result).toEqual({ scrolls: true, cut: [] });
}

async function installMocks(page: Page) {
  const requests = { trips: [] as Array<Record<string, string>> };
  const layouts: Record<string, unknown> = {};
  const dashboards = ['dashboard', 'battery', 'charging', 'efficiency', 'trips'].map((slug) => readJson(`../../../../packages/dashboards/src/defaults/${slug}.json`));
  const trips = Array.from({ length: 15 }, (_, index) => ({
    id: `trip-${index + 1}`, vehicle_id: 'vehicle-1', started_at: `2026-08-${String(28 - index).padStart(2, '0')}T15:00:00Z`, ended_at: `2026-08-${String(28 - index).padStart(2, '0')}T15:40:00Z`,
    distance_mi: 158 - index, duration_min: 290 - index, energy_used_kwh: 12, efficiency_wh_mi: 380 + index, max_speed_mph: index === 2 ? 0 : 70 + index, soc_start: 100, soc_end: 47,
    drive_mode: 'everyday', start_place: `Trip ${index + 1} start`, end_place: 'Office', tags: [],
  }));

  await page.routeWebSocket('**/v1/vehicles/live**', (socket) => socket.close());
  await page.route('**/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === '/v1/auth/bootstrap') return json(route, { access_token: 'test-access-token', expires_in: 3600, default_vehicle_id: 'vehicle-1' });
    if (path === '/v1/auth/me') return json(route, { user_id: 'e2e-user', email: 'editor@riviamigo.test', role: 'user', default_vehicle_id: 'vehicle-1' });
    if (path === '/v1/auth/preferences/table-layouts') {
      const body = route.request().postDataJSON() as { table_id: string; layout: unknown };
      if (body.layout) layouts[body.table_id] = body.layout;
      else delete layouts[body.table_id];
      return json(route, { table_layouts: layouts });
    }
    if (path === '/v1/auth/preferences') return json(route, { units: unitPreferences(), table_layouts: layouts });
    if (path === '/v1/vehicles') return json(route, { vehicles: [testVehicle()] });
    if (path === '/v1/dashboards') return json(route, dashboards);
    if (path === '/v1/trips') {
      requests.trips.push(Object.fromEntries(url.searchParams));
      return json(route, { items: trips, total: 30, page: Number(url.searchParams.get('page') ?? 1), per_page: 15 });
    }
    if (path === '/v1/trips/map') return json(route, { routes: [], total_trips: 0, missing_route_count: 0 });
    if (path.endsWith('/images')) return json(route, { all: [] });
    if (/\/(places|charts|effective|series|trip-tags|chart-sources|daily)$/.test(path)) return json(route, []);
    if (path === '/v1/trips/cost-per-mile') return json(route, NO_DRIVING_COST);
    return json(route, {});
  });
  return requests;
}

function readJson(path: string): unknown { return JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')); }
function testVehicle() { return { id: 'vehicle-1', user_id: 'e2e-user', rivian_vehicle_id: 'rivian-vehicle-1', vin: null, model: 'R1T', year: 2025, trim: 'Adventure', color: 'Forest Green', battery_capacity_kwh: 135, display_name: 'Test R1T', created_at: '2026-01-01T00:00:00Z', images: null, membership_role: 'owner' }; }
function unitPreferences() { return { mode: 'imperial', distance_unit: 'miles', speed_unit: 'mph', temperature_unit: 'fahrenheit', pressure_unit: 'psi', altitude_unit: 'feet', place_radius_unit: 'feet', efficiency_display: 'distance_per_energy' }; }
function json(route: Route, body: unknown) { return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }); }
