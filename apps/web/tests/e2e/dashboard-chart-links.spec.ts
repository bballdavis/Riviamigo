import { expect, test, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import type { DashboardConfig } from '../../../../packages/dashboards/src/schema';
import { NO_DRIVING_COST } from './drivingCost';

/**
 * Linked charts (issue #219) in a browser: a Battery Health card linked to the
 * Battery Health chart in Battery Charts, at phone and desktop widths. The other
 * cards lose their default links, so this one is the only link on the page.
 */

const HEALTH_CARD_ID = 'd2000002-0000-0000-0000-000000000001';
const SECTION_ID = 'd2000002-0000-0000-0000-000000000009';

const batteryDefault = readJson<DashboardConfig>('../../../../packages/dashboards/src/defaults/battery.json');
const battery: DashboardConfig = {
  ...batteryDefault,
  widgets: batteryDefault.widgets.map((widget) =>
    widget.id === HEALTH_CARD_ID
      ? {
          ...widget,
          options: {
            ...widget.options,
            linkedChart: { sectionWidgetId: SECTION_ID, chartSlug: 'battery-degradation' },
          },
        }
      : { ...widget, options: { ...widget.options, linkedChart: undefined } }
  ),
};
const chartSeeds = readJson<Array<{
  slug: string;
  name: string;
  description: string;
  enabled: boolean;
  definition: { placements: Array<{ dashboardSlug: string }> };
}>>('../../../../packages/dashboards/src/charts/defaults/defaults.json');
const chartSources = readJson<unknown[]>('../../../../packages/dashboards/src/charts/sources/sources.json');

for (const viewport of [
  { name: 'phone', width: 375, height: 740 },
  { name: 'desktop', width: 1280, height: 800 },
]) {
  test(`a linked card shows its chart without changing defaults (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const writes = await installApiMocks(page);
    await page.goto('/battery');

    const card = page.locator(`[data-widget-id="${HEALTH_CARD_ID}"] [data-testid="sensor-chip"]`);
    const link = page.getByRole('button', { name: 'Show Battery Health chart in Battery Charts' });
    const section = page.locator(`[data-widget-id="${SECTION_ID}"]`);
    await expect(card).toHaveAttribute('data-linked-chart', 'true');
    await expect(card.getByTestId('sensor-chip-link-icon')).toBeVisible();
    await expect(link).toHaveCSS('cursor', 'pointer');

    // The whole card is the target, and at least 44px tall. Its bottom edge
    // hits the full-size button, and so does its value (below).
    const box = await card.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    const hit = await card.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const topmost = document.elementFromPoint(rect.left + rect.width / 2, rect.bottom - 6);
      return topmost?.getAttribute('data-testid');
    });
    expect(hit).toBe('sensor-chip-link');
    // Unlinked cards are plain.
    await expect(page.locator('[data-testid="sensor-chip"]:not([data-linked-chart])')).toHaveCount(7);

    await page.evaluate(() => window.scrollTo(0, 0));
    await link.focus();
    await page.keyboard.press('Enter');

    await expect(section.getByRole('button', { name: 'Chart', exact: true })).toContainText('Battery Health');
    await expect(section).toBeInViewport();
    expect(writes.favorites).toEqual([]);
    expect(writes.dashboards).toEqual([]);

    // A tap or click works too, after picking another chart by hand.
    await section.getByRole('button', { name: 'Chart', exact: true }).click();
    await page.getByRole('option', { name: /^State of Charge/ }).click();
    await expect(section.getByRole('button', { name: 'Chart', exact: true })).toContainText('State of Charge');
    await page.evaluate(() => window.scrollTo(0, 0));
    // Where a person taps: the middle of the card, on its value.
    await card.click();
    await expect(section.getByRole('button', { name: 'Chart', exact: true })).toContainText('Battery Health');
    expect(writes.favorites).toEqual([]);
  });
}

test('the Linked chart setting in edit mode at phone width', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await installApiMocks(page);
  await page.goto('/battery');
  await page.getByRole('button', { name: /edit/i }).first().click();

  // Cards are not links while editing.
  await expect(page.getByRole('button', { name: 'Show Battery Health chart in Battery Charts' })).toHaveCount(0);
  const frame = page.locator(`[data-widget-frame="edit"][data-widget-id="${HEALTH_CARD_ID}"]`);
  await frame.getByRole('button', { name: 'Edit widget settings' }).click();
  const sectionPicker = page.getByRole('button', { name: 'Linked chart section' });
  await sectionPicker.scrollIntoViewIfNeeded();
  await expect(sectionPicker).toContainText('Battery Charts');
  await expect(page.getByRole('button', { name: 'Linked chart', exact: true })).toContainText('Battery Health');
});

async function installApiMocks(page: Page) {
  const writes = { favorites: [] as unknown[], dashboards: [] as unknown[] };
  await page.addInitScript(() => {
    window.localStorage.setItem('rm-show-dashboard-edit-button:e2e-user', 'true');
    for (const key of Object.keys(window.localStorage)) {
      if (key.startsWith('rm-query-cache-')) window.localStorage.removeItem(key);
    }
  });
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
        access_token: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJlMmUtdXNlciJ9.',
        expires_in: 3600,
        default_vehicle_id: 'vehicle-1',
      });
    }
    if (path === '/v1/auth/me') {
      return json(route, { user_id: 'e2e-user', email: 'editor@riviamigo.test', role: 'user', default_vehicle_id: 'vehicle-1' });
    }
    if (path === '/v1/auth/preferences/chart-favorites') {
      if (method !== 'GET') writes.favorites.push(request.postDataJSON());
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
    if (path === '/v1/dashboards' && method === 'GET') return json(route, [battery]);
    if (path.startsWith('/v1/dashboards')) {
      if (method !== 'GET') writes.dashboards.push(request.postDataJSON());
      return json(route, battery);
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
    if (path === '/v1/chart-sources') return json(route, chartSources);
    if (path === '/v1/metrics/catalog') return json(route, { metrics: [] });
    if (path === '/v1/battery/health') return json(route, { battery_health_pct: 94.2 });
    if (path.startsWith('/v1/battery/')) return json(route, []);
    if (path === '/v1/charging/summary') return json(route, {});
    if (path === '/v1/trips/cost-per-mile') return json(route, NO_DRIVING_COST);
    return json(route, {});
  });
  return writes;
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as T;
}

function json(route: Route, body: unknown) {
  return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
}
