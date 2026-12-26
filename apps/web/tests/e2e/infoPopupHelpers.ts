import { expect, type Locator, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import type { DashboardConfig } from '../../../../packages/dashboards/src/schema';
import { NO_DRIVING_COST } from './drivingCost';

const tokenPart = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
/** The app reads the user from the token, and only applies that user's preferences. It is not signed. */
export const UNSIGNED_TOKEN = `${tokenPart({ alg: 'none' })}.${tokenPart({ sub: 'e2e-user' })}.`;

/** Shared by the specs that check info popups: a mocked API, input by mouse and finger, and the popup's place in the window. */

export const NARROW_ID = 'e2840000-0000-0000-0000-000000000001';
export const NARROW_TITLE = 'Lifetime charge efficiency of this vehicle';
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

export async function hoverAt(page: Page, target: Locator, x: number, y: number) {
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + box.width * x, box.y + box.height * y);
}

export async function tap(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
}

/** The popup is in the window, and everything in it can be reached with the input that opened it. */
export async function expectInside(page: Page, popup: Locator) {
  const box = (await popup.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);

  const scroll = () => popup.evaluate((surface) => ({ top: surface.scrollTop, left: surface.scrollHeight - surface.clientHeight - surface.scrollTop }));
  if ((await scroll()).left <= 1) return;
  if (await popup.evaluate((surface) => getComputedStyle(surface).pointerEvents !== 'none')) {
    // It takes the finger itself.
    await popup.evaluate((surface) => { surface.scrollTop = surface.scrollHeight; });
  } else if ((await popup.textContent())?.includes('Press the down arrow')) {
    for (let press = 0; press < 40; press += 1) await page.keyboard.press('ArrowDown');
  } else {
    await page.mouse.wheel(0, (await scroll()).left);
  }
  await expect.poll(async () => (await scroll()).left, { message: 'the popup is cut off and cannot be scrolled to its end' }).toBeLessThanOrEqual(1);
  await expect(popup).toBeVisible();
}

export interface MockOverrides {
  model?: string;
  pressureUnit?: 'psi' | 'kpa';
  /** The user's saved look for the doors and tires. Left out, as an older server does, it means the corner chips. */
  vehicleStyle?: 'chips' | 'labels';
  /** Added to the vehicle's status. */
  status?: Record<string, unknown>;
  /** Replaces parts of the health page's data. */
  health?: Record<string, unknown>;
}

export async function installApiMocks(page: Page, theme: 'dark' | 'light', { model = 'R1T', pressureUnit = 'psi', vehicleStyle, status = {}, health = {} }: MockOverrides = {}) {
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
      return json(route, { access_token: UNSIGNED_TOKEN, expires_in: 3600, default_vehicle_id: 'vehicle-1' });
    }
    if (path === '/v1/auth/me') {
      return json(route, { user_id: 'e2e-user', email: 'editor@riviamigo.test', role: 'user', default_vehicle_id: 'vehicle-1' });
    }
    if (path === '/v1/auth/preferences/chart-favorites') return json(route, { chart_favorites: {} });
    if (path === '/v1/auth/preferences') {
      return json(route, {
        units: {
          mode: 'imperial', distance_unit: 'miles', speed_unit: 'mph', temperature_unit: 'fahrenheit', pressure_unit: pressureUnit,
          altitude_unit: 'feet', place_radius_unit: 'feet', efficiency_display: 'distance_per_energy',
        },
        ...(vehicleStyle ? { overview_vehicle_style: vehicleStyle } : {}),
      });
    }
    if (path === '/v1/vehicles') {
      return json(route, {
        vehicles: [{
          id: 'vehicle-1', user_id: 'e2e-user', rivian_vehicle_id: 'rivian-vehicle-1', vin: null, model, year: 2025,
          trim: 'Adventure', color: 'Forest Green', battery_capacity_kwh: 135, display_name: 'Test R1T',
          created_at: '2026-01-01T00:00:00Z', images: null, membership_role: 'owner',
        }],
      });
    }
    if (/^\/v1\/vehicles\/[^/]+\/images$/.test(path)) return json(route, { all: [] });
    if (/^\/v1\/vehicles\/[^/]+\/status$/.test(path)) {
      return json(route, { vehicle_id: 'vehicle-1', battery_level: 71, range_miles: 210, is_online: true, ...tires, ...status });
    }
    if (/^\/v1\/vehicles\/[^/]+\/health$/.test(path)) {
      return json(route, {
        vehicle_id: 'vehicle-1',
        vehicle: { name: 'Test R1T', model, trim: 'Adventure', vin: null },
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
        ...health,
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
    if (path === '/v1/trips/cost-per-mile') return json(route, NO_DRIVING_COST);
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
