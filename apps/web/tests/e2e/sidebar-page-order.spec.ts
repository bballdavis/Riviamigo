import { expect, test, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';

const DEFAULT = ['Overview', 'Battery', 'Charging', 'Trips', 'Efficiency', 'Health', 'Ownership'];

/** Set `E2E_SCREENSHOTS` to a folder to keep a picture of each step. */
async function snap(page: Page, name: string, fullPage = false) {
  if (process.env.E2E_SCREENSHOTS) await page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/${name}.png`, fullPage });
}

test('an admin reorders the sidebar by dragging and by button, and can reset it', async ({ page }) => {
  const server = await installMocks(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/settings?section=dashboards');
  const card = pageOrderList(page);
  await expect(card).toHaveText(DEFAULT.map((label) => new RegExp(`^${label}`)));
  expect(await sidebarPages(page)).toEqual(DEFAULT);
  await expect(page.getByRole('button', { name: 'Reset page order to app default' })).toHaveCount(0);
  await snap(page, 'order-default-desktop');

  await page.locator('[data-page-key="trips"]').dragTo(page.locator('[data-page-key="dashboard"]'));
  await page.getByRole('button', { name: 'Move Health up' }).click();
  const chosen = ['Trips', 'Overview', 'Battery', 'Charging', 'Health', 'Efficiency', 'Ownership'];
  await expect(card).toHaveText(chosen.map((label) => new RegExp(`^${label}`)));
  // Nothing changes for anyone until it is saved.
  expect(await sidebarPages(page)).toEqual(DEFAULT);
  await snap(page, 'order-unsaved-desktop');
  await page.getByRole('region', { name: 'Unsaved changes' }).getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => sidebarPages(page)).toEqual(chosen);
  await expect(page.getByText('Customized', { exact: true })).toBeVisible();
  expect(server.order).toEqual(['trips', 'dashboard', 'battery', 'charging', 'health', 'efficiency', 'ownership']);
  await snap(page, 'order-saved-desktop');

  await page.reload();
  await expect.poll(() => sidebarPages(page)).toEqual(chosen);
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(sidebar(page).getByRole('button').first()).toHaveAttribute('title', 'Trips');
  await snap(page, 'order-collapsed-desktop');
  await page.getByRole('button', { name: 'Expand sidebar' }).click();

  // Overview is still where the app opens, and Phantom Drain follows Battery.
  await page.goto('/battery');
  await expect(sidebar(page).getByRole('button', { name: 'Phantom Drain' })).toBeVisible();
  expect(await sidebarPages(page)).toEqual(['Trips', 'Overview', 'Battery', 'Phantom Drain', 'Charging', 'Health', 'Efficiency', 'Ownership']);
  await page.goto('/');
  await expect(sidebar(page).getByRole('button', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');

  await page.goto('/settings?section=dashboards');
  await page.getByRole('button', { name: 'Reset page order to app default' }).click();
  const dialog = page.getByRole('dialog', { name: 'Reset page order to the app default?' });
  await expect(dialog).toBeVisible();
  await snap(page, 'order-reset-confirm-desktop');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(await sidebarPages(page)).toEqual(chosen);
  await page.getByRole('button', { name: 'Reset page order to app default' }).click();
  await dialog.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect.poll(() => sidebarPages(page)).toEqual(DEFAULT);
  await expect(card).toHaveText(DEFAULT.map((label) => new RegExp(`^${label}`)));
  expect(server.order).toBeNull();
  expect(server.dashboardWrites).toBe(0);
});

test('the list and the phone menu work at 375px, and Ownership keeps its place while off', async ({ page }) => {
  const server = await installMocks(page);
  server.order = ['dashboard', 'ownership', 'battery', 'charging', 'trips', 'efficiency', 'health'];
  server.ownership = false;
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/settings?section=dashboards');
  await expect(pageOrderList(page)).toHaveCount(6);
  await expect(page.locator('[data-page-key="ownership"]')).toHaveCount(0);
  await expect(page.getByText('Ownership keeps its place while you have it turned off.')).toBeVisible();

  await page.getByRole('button', { name: 'Move Battery up' }).click();
  await page.getByRole('button', { name: 'Move Health up' }).click();
  const box = await page.getByRole('button', { name: 'Move Health up' }).boundingBox();
  expect(box?.height).toBeGreaterThanOrEqual(44);
  expect(box?.width).toBeGreaterThanOrEqual(44);
  await expectNoPageOverflow(page);
  await snap(page, 'order-unsaved-phone');
  await page.getByRole('region', { name: 'Unsaved changes' }).getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('region', { name: 'Unsaved changes' })).toHaveCount(0);
  expect(server.order).toEqual(['battery', 'ownership', 'dashboard', 'charging', 'trips', 'health', 'efficiency']);

  await page.reload();
  const chosen = ['Battery', 'Overview', 'Charging', 'Trips', 'Health', 'Efficiency'];
  await expect(pageOrderList(page)).toHaveText(chosen.map((label) => new RegExp(`^${label}`)));
  await snap(page, 'order-saved-phone', true);
  await page.getByRole('button', { name: 'Toggle navigation' }).click();
  const menu = page.getByRole('navigation', { name: 'Primary navigation' });
  await expect(menu.getByRole('button', { name: 'Battery' })).toBeVisible();
  await expect(menu.getByRole('button')).toHaveText([...chosen, 'Users']);
  await snap(page, 'order-menu-phone');
});

test('other users see the saved order, cannot change it, and it never appears out of order', async ({ page }) => {
  const server = await installMocks(page);
  server.role = 'user';
  server.order = ['trips', 'a-page-from-another-release', 'dashboard'];
  let release!: () => void;
  server.hold = new Promise((resolve) => { release = resolve; });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/settings?section=dashboards');
  await expect(page.getByRole('heading', { name: 'System Defaults' })).toBeVisible();
  // Held in place, not drawn in the default order, until the saved order arrives.
  await expect(sidebar(page).getByText('Trips')).toBeHidden();
  release();
  await expect(sidebar(page).getByRole('button', { name: 'Trips' })).toBeVisible();
  expect(await sidebarPages(page, false)).toEqual(['Trips', 'Overview', 'Battery', 'Charging', 'Efficiency', 'Health', 'Ownership']);
  await expect(page.getByRole('heading', { name: 'Page order' })).toHaveCount(0);
  await snap(page, 'order-non-admin-desktop');
});

test('a failed request leaves the app default order', async ({ page }) => {
  const server = await installMocks(page);
  server.fail = true;
  await page.goto('/settings?section=dashboards');
  await expect(sidebar(page).getByRole('button', { name: 'Trips' })).toBeVisible();
  expect(await sidebarPages(page)).toEqual(DEFAULT);
  await expect(page.getByText('The page order could not be loaded.')).toBeVisible();
});

function sidebar(page: Page) {
  return page.locator('aside nav').filter({ has: page.locator('button') }).first();
}

/** The labels of the sidebar's pages, in order, without the pinned Users entry. */
async function sidebarPages(page: Page, admin = true) {
  await expect(sidebar(page).getByRole('button', { name: 'Overview' })).toBeVisible();
  const labels = await sidebar(page).getByRole('button').allInnerTexts();
  if (admin) expect(labels.at(-1)).toBe('Users');
  return labels.filter((label) => label !== 'Users');
}

function pageOrderList(page: Page) {
  return page.locator('[data-page-key]');
}

async function expectNoPageOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

async function installMocks(page: Page) {
  const server = {
    role: 'admin',
    order: null as string[] | null,
    ownership: true,
    fail: false,
    hold: null as Promise<void> | null,
    dashboardWrites: 0,
  };
  const dashboards = ['dashboard', 'battery', 'charging', 'efficiency', 'trips'].map((slug) => readJson(`../../../../packages/dashboards/src/defaults/${slug}.json`));

  await page.routeWebSocket('**/v1/vehicles/live**', (socket) => socket.close());
  await page.route('**/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (path === '/v1/auth/bootstrap') return json(route, { access_token: 'test-access-token', expires_in: 3600, default_vehicle_id: 'vehicle-1' });
    if (path === '/v1/auth/me') return json(route, { user_id: 'e2e-user', email: 'admin@riviamigo.test', role: server.role, default_vehicle_id: 'vehicle-1' });
    if (path === '/v1/settings/sidebar-order') {
      if (server.fail) return route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
      if (method === 'PUT') server.order = (route.request().postDataJSON() as { page_order: string[] }).page_order;
      if (method === 'DELETE') server.order = null;
      if (method === 'GET') await server.hold;
      return json(route, { page_order: server.order });
    }
    if (path === '/v1/auth/preferences') return json(route, { units: unitPreferences(), table_layouts: {}, ownership_enabled: server.ownership });
    if (path === '/v1/vehicles') return json(route, { vehicles: [testVehicle()] });
    if (path.startsWith('/v1/dashboards')) {
      if (method !== 'GET') server.dashboardWrites += 1;
      return json(route, dashboards);
    }
    if (path === '/v1/trips') return json(route, { items: [], total: 0, page: 1, per_page: 15 });
    if (path === '/v1/trips/map') return json(route, { routes: [], total_trips: 0, missing_route_count: 0 });
    if (path.endsWith('/images')) return json(route, { all: [] });
    if (/\/(places|charts|effective|series|trip-tags|chart-sources|daily)$/.test(path)) return json(route, []);
    return json(route, {});
  });
  return server;
}

function readJson(path: string): unknown { return JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')); }
function testVehicle() { return { id: 'vehicle-1', user_id: 'e2e-user', rivian_vehicle_id: 'rivian-vehicle-1', vin: null, model: 'R1T', year: 2025, trim: 'Adventure', color: 'Forest Green', battery_capacity_kwh: 135, display_name: 'Test R1T', created_at: '2026-01-01T00:00:00Z', images: null, membership_role: 'owner' }; }
function unitPreferences() { return { mode: 'imperial', distance_unit: 'miles', speed_unit: 'mph', temperature_unit: 'fahrenheit', pressure_unit: 'psi', altitude_unit: 'feet', place_radius_unit: 'feet', efficiency_display: 'distance_per_energy' }; }
function json(route: Route, body: unknown) { return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }); }
