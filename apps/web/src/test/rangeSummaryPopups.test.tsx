import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { DashboardRenderer, type DashboardConfig, type WidgetCtx } from '@riviamigo/dashboards';
import { api, useAuth } from '@riviamigo/hooks';
import type { ChargingSummaryDetails, OverviewRangeSummary } from '@riviamigo/types';
import { setUnitSystem } from '@riviamigo/ui/lib/utils';

/** The range and charging popups of the Overview and Charging pages (issue #285). */

const summaryMock = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock('@riviamigo/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@riviamigo/hooks')>();
  return {
    ...actual,
    useUpdateOverviewView: () => ({ mutate: vi.fn() }),
    useUpdateOverviewMapExpanded: () => ({ mutate: vi.fn() }),
    useUserPreferences: () => ({ data: undefined }),
    useVehicleNavigation: () => null,
    useVehicles: () => ({ data: [{ id: 'vehicle-1', model: 'R1S', images: null }] }),
    useCurrentVehicleStatus: () => ({ data: { drive_mode: 'all_purpose', speed_mph: 0, odometer_miles: 12 }, isLoading: false }),
    useChargingSummary: () => ({ data: summaryMock.current, isLoading: false }),
    useMetricBatch: () => ({ data: undefined, isFetching: false }),
    useBatteryHealth: () => ({ data: undefined, isLoading: false, isFetching: false }),
    useEfficiencySummary: () => ({ data: undefined, isFetching: false }),
  };
});

const session = { session_id: 's-1', started_at: '2026-12-19T12:00:00Z', ended_at: null, location_name: 'Home' };

const overview: OverviewRangeSummary = {
  drive_modes: [
    { drive_mode: 'all_purpose', trip_count: 3, distance_miles: 150, duration_seconds: 9000, distance_pct: 74.8 },
    { drive_mode: 'sport', trip_count: 1, distance_miles: 50, duration_seconds: 3600, distance_pct: 24.9 },
    { drive_mode: 'unknown', trip_count: 1, distance_miles: 0.6, duration_seconds: 120, distance_pct: 0.3 },
  ],
  altitude: { lowest_m: 10, highest_m: 1000 },
  cabin: { lowest_c: 0, highest_c: 40, average_c: 20, covered_minutes: 600 },
  speed: { top_mph: 81, average_mph: 34 },
  software: {
    current: { version: '2026.48', git_hash: 'aaaaaaa111', installed_at: '2026-12-10T12:00:00Z', first_recorded: false },
    others: [
      { version: '2026.48', git_hash: 'bbbbbbb222', installed_at: '2026-12-05T12:00:00Z', first_recorded: false },
      { version: '2026.44', git_hash: null, installed_at: '2026-12-01T12:00:00Z', first_recorded: true },
    ],
  },
};

const charging: ChargingSummaryDetails = {
  max_charge_limit: { limit_pct: 85, session },
  current_charge_limit: { limit_pct: 70, reported_at: null },
  charge_efficiency: { efficiency_pct: 90, delivered_kwh: 50, into_battery_kwh: 45, difference_kwh: 5, session_count: 3 },
  max_charge_rate: { rate_kw: 187.4, current_type: 'dc', session },
  sessions: {
    session_count: 4,
    energy_session_count: 4,
    empty_session_count: 1,
    total_energy_kwh: 60,
    average_kwh: 15,
    smallest: { energy_kwh: 8, session },
    largest: { energy_kwh: 40, session },
  },
};

const emptyOverview: OverviewRangeSummary = {
  drive_modes: [], altitude: null, cabin: null, speed: null, software: { current: null, others: [] },
};

const emptyCharging: ChargingSummaryDetails = {
  max_charge_limit: null,
  current_charge_limit: null,
  charge_efficiency: null,
  max_charge_rate: null,
  sessions: { session_count: 0, energy_session_count: 0, empty_session_count: 0, total_energy_kwh: 0, average_kwh: null, smallest: null, largest: null },
};

const fullSummary = {
  session_count: 4,
  total_energy_kwh: 60,
  charging_efficiency_pct: 90,
  max_charge_rate_kw: 187.4,
  max_charge_limit_pct: 85,
};

const CTX: WidgetCtx = {
  vehicleId: 'vehicle-1',
  timeframe: { kind: 'preset', preset: '30d' },
  from: '2026-11-25T00:00:00Z',
  to: '2026-12-25T23:59:59Z',
};

let fetchSpy: MockInstance<typeof fetch>;

function respond(overviewBody: unknown, chargingBody: unknown, status = 200) {
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => new Response(
    JSON.stringify(String(url).includes('range-summary') ? overviewBody : chargingBody),
    { status, headers: { 'Content-Type': 'application/json' } },
  ));
}

const requests = (part: string) => fetchSpy.mock.calls.filter((call) => String(call[0]).includes(part)).length;

function dashboard(widgets: DashboardConfig['widgets']): DashboardConfig {
  return { schemaVersion: 2, id: 'popups', slug: 'popups', name: 'Popups', isDefault: false, isLocked: false, ownerId: null, controls: { dateRange: true }, widgets };
}

const overviewConfig = (stats?: string[]) => dashboard([
  { id: 'overview', componentType: 'custom', definitionId: 'overview.vehicle', title: 'Vehicle Overview', options: stats ? { stats } : {}, layout: { x: 0, y: 0, w: 12, h: 7 } },
]);

const chargingConfig = (componentType: 'sensor' | 'charging', ids: string[]) => dashboard(ids.map((definitionId, index) => (
  { id: definitionId, componentType, definitionId, options: {}, layout: { x: index * 3, y: 0, w: 3, h: 2 } }
)));

const SENSOR_IDS = ['charging_max_limit', 'charging_efficiency_summary', 'charging_max_rate', 'charging_avg_session'];

function renderDashboard(config: DashboardConfig, ctx: WidgetCtx = CTX) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (next: WidgetCtx) => (
    <QueryClientProvider client={client}>
      <DashboardRenderer config={config} ctx={next} />
    </QueryClientProvider>
  );
  const view = render(tree(ctx));
  return { rerender: (next: WidgetCtx) => view.rerender(tree(next)) };
}

// The open popup repeats the title, at the end of the page.
const item = (title: string) => screen.getAllByText(title, { selector: 'p, span' })[0]!.closest<HTMLElement>('[data-info-popup]')!;
const hover = (title: string) => fireEvent.pointerEnter(item(title), { pointerType: 'mouse' });
const leave = (title: string) => fireEvent.pointerLeave(item(title), { pointerType: 'mouse' });
const popup = () => screen.getByRole('tooltip');
const range = () => within(popup()).getByTestId('info-range');

beforeEach(() => {
  vi.restoreAllMocks();
  setUnitSystem('imperial');
  summaryMock.current = fullSummary;
  api.setToken('test-token');
  useAuth.setState({ accessToken: 'test-token', isAuthenticated: true, isBootstrapping: false, defaultVehicleId: 'vehicle-1' });
  respond(overview, charging);
});

afterEach(() => {
  setUnitSystem('imperial');
  useAuth.setState({ accessToken: null, isAuthenticated: false });
});

describe('Overview range popups', () => {
  it('requests nothing until a popup opens, then once for all five rows', async () => {
    renderDashboard(overviewConfig());
    expect(requests('range-summary')).toBe(0);

    hover('Driver mode');
    await waitFor(() => expect(within(range()).getByRole('table')).toBeInTheDocument());
    expect(range()).toHaveTextContent('Last 30 days');
    expect(within(range()).getAllByRole('row').map((row) => row.textContent)).toEqual([
      'ModeDistanceTimeShare',
      'All-Purpose150 mi2h 30m75%',
      'Sport50 mi1h25%',
      'Unknown1 mi2m<1%',
    ]);
    leave('Driver mode');

    for (const [title, ...texts] of [
      ['Altitude', 'Lowest33 ft', 'Highest3,281 ft'],
      ['Cabin', 'Lowest32 F', 'Highest104 F', 'Average68 F', 'awake and reporting'],
      ['Speed', 'Top speed81 mph', 'Average driving speed34 mph'],
      ['Software', 'Current version2026.48Installed Dec 10, 2026', '2026.48 (earlier build bbbbbbb)', '2026.44First seen Dec 1, 2026'],
    ]) {
      hover(title!);
      for (const text of texts) expect(popup()).toHaveTextContent(text);
      expect(range()).toHaveTextContent('Last 30 days');
      leave(title!);
    }
    expect(requests('range-summary')).toBe(1);
    expect(requests('summary/details')).toBe(0);
  });

  it('follows the unit settings and the page range, never naming an old range anew', async () => {
    setUnitSystem('metric');
    const view = renderDashboard(overviewConfig());
    hover('Altitude');
    await waitFor(() => expect(popup()).toHaveTextContent('Highest1,000 m'));
    leave('Altitude');

    fetchSpy.mockImplementation(() => new Promise<Response>(() => {}));
    view.rerender({ ...CTX, timeframe: { kind: 'lifetime' }, from: null, to: null });
    hover('Altitude');
    expect(range()).toHaveTextContent('LifetimeLoading the summary…');
    expect(popup()).not.toHaveTextContent('1,000 m');
    expect(requests('range-summary')).toBe(2);
    expect(String(fetchSpy.mock.calls.at(-1)?.[0])).toContain('lifetime=true');
  });

  it('names custom dates, and says when the range holds nothing', async () => {
    respond(emptyOverview, emptyCharging);
    renderDashboard(overviewConfig(), { ...CTX, timeframe: { kind: 'custom', from: new Date('2026-06-01T12:00:00Z'), to: new Date('2026-06-30T12:00:00Z') } });
    hover('Driver mode');
    await waitFor(() => expect(range()).toHaveTextContent('No trips in this range.'));
    expect(range()).toHaveTextContent(/Jun 1, 2026.* - Jun 30, 2026/);
    leave('Driver mode');
    for (const [title, text] of [
      ['Altitude', 'No altitude readings in this range.'],
      ['Cabin', 'No cabin temperature readings in this range.'],
      ['Speed', 'No driving speed for this range.'],
      ['Software', 'No software version has been recorded.'],
    ]) {
      hover(title!);
      expect(popup()).toHaveTextContent(text!);
      // Why the current value is missing is still said.
      if (title === 'Altitude') expect(popup()).toHaveTextContent('Why');
      leave(title!);
    }
  });

  it('says a failed request failed, without blaming the vehicle, and retries on reopening', async () => {
    respond({ error: 'nope' }, {}, 500);
    renderDashboard(overviewConfig());
    hover('Speed');
    await waitFor(() => expect(range()).toHaveTextContent("The summary couldn't be loaded. Close this and open it again to retry."));
    expect(range()).not.toHaveTextContent(/vehicle/i);
    leave('Speed');
    respond(overview, charging);
    hover('Speed');
    await waitFor(() => expect(popup()).toHaveTextContent('Top speed81 mph'));
  });

  it('gives a swapped-in row no range summary', () => {
    renderDashboard(overviewConfig(['odometer', 'altitude', 'cabin_temp', 'speed', 'software']));
    expect(item('Odometer')).toBeNull();
    expect(requests('range-summary')).toBe(0);
  });
});

describe('charging card popups', () => {
  it.each([
    ['sensor', SENSOR_IDS],
    ['charging', ['max_charge_limit', 'charge_efficiency', 'max_charge_rate', 'avg_session']],
  ] as const)('explains the four %s cards from one request', async (componentType, ids) => {
    renderDashboard(chargingConfig(componentType, [...ids]));
    expect(requests('summary/details')).toBe(0);

    hover('Max Charge Limit');
    await waitFor(() => expect(popup()).toHaveTextContent('The highest charge limit used in this range: 85%, on Dec 19, 2026, at Home.'));
    expect(popup()).toHaveTextContent('Your current limit is 70%.');
    expect(range()).toHaveTextContent('Last 30 days');
    expect(item('Max Charge Limit')).toHaveTextContent('85%');
    leave('Max Charge Limit');

    hover('Charge Efficiency');
    for (const text of ['Energy delivered50.0 kWh', 'Into the battery45.0 kWh', 'Difference5.0 kWh', 'From 3 sessions']) {
      expect(popup()).toHaveTextContent(text);
    }
    leave('Charge Efficiency');

    hover('Max Charge Rate');
    for (const text of ['Rate187.4 kW', 'AC or DCDC', 'SessionHomeDec 19, 2026']) expect(popup()).toHaveTextContent(text);
    expect(item('Max Charge Rate')).toHaveTextContent('187.4');
    leave('Max Charge Rate');

    hover('Avg / Session');
    for (const text of ['15.0 kWh', 'Sessions4', 'Smallest8.0 kWhHome, Dec 19, 2026', 'Largest40.0 kWhHome, Dec 19, 2026', '1 session added no energy and is left out of the average.']) {
      expect(popup()).toHaveTextContent(text);
    }
    expect(requests('summary/details')).toBe(1);
    expect(requests('range-summary')).toBe(0);
  });

  it('keeps the reason for a missing value, and still shows the current limit', async () => {
    summaryMock.current = { session_count: 0, total_energy_kwh: 0, charging_efficiency_pct: null, max_charge_rate_kw: null, max_charge_limit_pct: null };
    respond(overview, { ...emptyCharging, current_charge_limit: { limit_pct: 70, reported_at: null } });
    renderDashboard(chargingConfig('sensor', SENSOR_IDS));
    hover('Max Charge Limit');
    await waitFor(() => expect(popup()).toHaveTextContent('Your current limit is 70%.'));
    expect(popup()).toHaveTextContent('There are no charging sessions that added energy in the selected date range.');
    expect(within(popup()).queryByTestId('info-range')).toBeNull();
  });

  it('says when the range has no figure the card could explain', async () => {
    respond(overview, emptyCharging);
    renderDashboard(chargingConfig('sensor', SENSOR_IDS));
    hover('Max Charge Rate');
    await waitFor(() => expect(range()).toHaveTextContent('No session in this range recorded a charge rate.'));
  });

  it('shows loading, then a failure, in plain words', async () => {
    respond({}, { error: 'nope' }, 500);
    renderDashboard(chargingConfig('sensor', SENSOR_IDS));
    hover('Charge Efficiency');
    expect(range()).toHaveTextContent('Loading the details…');
    await waitFor(() => expect(range()).toHaveTextContent("The details couldn't be loaded."));
  });
});
