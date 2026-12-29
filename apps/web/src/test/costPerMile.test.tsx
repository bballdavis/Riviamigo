import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DrivingCost, DrivingCostDay } from '@riviamigo/types';
import type { WidgetInstance } from '@riviamigo/dashboards';
import type { TripRow } from '@riviamigo/ui/tables';
import { costByPeriod, costOfRange, costOfTrips } from '@riviamigo/ui/lib/costPerMile';
import { getUnitPreferences, setUnitPreferences } from '@riviamigo/ui/lib/utils';
import { CHART_SOURCE_ADAPTERS } from '../../../../packages/hooks/src/chartSources';
import { buildCostPerMileBars } from '../../../../packages/dashboards/src/widgets/chart/CostPerMileSource';
import { SensorChipWidget } from '../../../../packages/dashboards/src/widgets/sensor/SensorChipWidget';
import {
  registerTripsInStore,
  resetTripSelection,
  toggleTripSelection,
} from '../../../../packages/dashboards/src/widgets/table/tripSelectionStore';

const query = vi.hoisted(() => ({ current: { data: undefined as unknown, isFetching: false }, calls: vi.fn() }));

vi.mock('@riviamigo/hooks', async (importOriginal) => {
  const none = () => ({ data: undefined, isLoading: false });
  return {
    ...(await importOriginal<typeof import('@riviamigo/hooks')>()),
    useDrivingCost: (...args: unknown[]) => {
      query.calls(...args);
      return query.current;
    },
    useMetricValue: none,
    useMetricSeries: none,
    useEfficiencySummary: none,
    useBatteryHealth: none,
    useChargingSummary: none,
    useCurrentVehicleStatus: none,
  };
});

function day(day_local: string, patch: Partial<DrivingCostDay> = {}): DrivingCostDay {
  return {
    day_local,
    day_start: `${day_local}T00:00:00Z`,
    distance_miles: 0,
    drive_energy_kwh: 0,
    parked_energy_kwh: 0,
    priced_cost_usd: 0,
    priced_energy_kwh: 0,
    last_price_per_kwh: null,
    ...patch,
  };
}

const drive = (miles: number, kwh: number) => ({ distance_miles: miles, drive_energy_kwh: kwh });
const priced = (cost: number, kwh: number, last = cost / kwh) => ({ priced_cost_usd: cost, priced_energy_kwh: kwh, last_price_per_kwh: last });
const cost = (days: DrivingCostDay[], patch: Partial<DrivingCost> = {}): DrivingCost => ({
  days,
  earlier_price_per_kwh: null,
  parked_included: true,
  ...patch,
});

// Weeks of June 7, 14 and 21, 2026.
const THREE_WEEKS = cost(
  [
    day('2026-06-08', drive(100, 40)),
    day('2026-06-14', { ...drive(50, 20), ...priced(30, 100, 0.4), parked_energy_kwh: 5 }),
    day('2026-06-23', drive(10, 5)),
  ],
  { earlier_price_per_kwh: 0.1 },
);

const units = getUnitPreferences();
const setKilometers = () => setUnitPreferences({ ...units, distance_unit: 'kilometers' });
const COLORS = { driving: 'd', parked: 'p' };

beforeEach(() => {
  window.localStorage.clear();
  setUnitPreferences({ ...units, distance_unit: 'miles' });
  query.current = { data: undefined, isFetching: false };
  query.calls.mockClear();
  resetTripSelection('test', { force: true });
});

describe('cost per mile figures', () => {
  it('prices the whole range by its own charges', () => {
    const range = costOfRange(THREE_WEEKS);
    expect(range.pricePerKwh).toBeCloseTo(0.3);
    expect(range.earlierPrice).toBe(false);
    expect(range.drivePerMile).toBeCloseTo((65 * 0.3) / 160);
    expect(range.totalPerMile).toBeCloseTo((70 * 0.3) / 160);
  });

  it('prices a period without a charge by the most recent one before it', () => {
    const weeks = costByPeriod(THREE_WEEKS, 'week');
    expect(weeks.map((week) => [week.start, week.pricePerKwh, week.earlierPrice])).toEqual([
      ['2026-06-07', 0.1, true],
      ['2026-06-14', 0.3, false],
      // The last charge's own price, not that week's average.
      ['2026-06-21', 0.4, true],
    ]);
  });

  it('gives a one-period range the same figure as the card', () => {
    const [month] = costByPeriod(THREE_WEEKS, 'month');
    expect(month).toEqual({ start: '2026-06-01', ...costOfRange(THREE_WEEKS) });
  });

  it('counts free charging as a price of zero', () => {
    const range = costOfRange(cost([day('2026-06-08', { ...drive(10, 4), ...priced(0, 50) })], { earlier_price_per_kwh: 0.5 }));
    expect(range).toMatchObject({ pricePerKwh: 0, drivePerMile: 0, earlierPrice: false });
  });

  it('has no figure without miles, without a price, or without anything', () => {
    expect(costOfRange(cost([day('2026-06-08', { parked_energy_kwh: 3, ...priced(5, 20) })])).drivePerMile).toBeNull();
    expect(costOfRange(cost([day('2026-06-08', drive(10, 4))])).drivePerMile).toBeNull();
    expect(costOfRange(cost([])).totalPerMile).toBeNull();
    expect(costByPeriod(cost([]), 'week')).toEqual([]);
  });

  it('leaves off periods at the ends with only a charge', () => {
    const days = [day('2026-06-01', priced(5, 20)), day('2026-06-10', drive(10, 4)), day('2026-06-30', priced(5, 20))];
    expect(costByPeriod(cost(days), 'day').map((item) => item.start)).toEqual(['2026-06-10']);
  });

  it('prices selected trips at the range average and skips one without a reading', () => {
    const trips = [{ distance_mi: 10, efficiency_wh_mi: 500 }, { distance_mi: 90, efficiency_wh_mi: null }];
    const selected = costOfTrips(trips, { pricePerKwh: 0.2, earlierPrice: false });
    expect(selected.miles).toBe(10);
    expect(selected.drivePerMile).toBeCloseTo(0.1);
  });
});

describe('Energy Cost per Mile bars', () => {
  it('stacks parked on driving, with the total above and driving below', () => {
    const { data, segments } = buildCostPerMileBars(THREE_WEEKS, 'week', COLORS);
    expect(segments.map((segment) => segment.key)).toEqual(['driving', 'parked']);
    const week = data[1]!;
    expect(week.values.driving).toBeCloseTo(0.12);
    expect(week.values.parked).toBeCloseTo(0.03);
    expect([week.totalLabel, week.caption]).toEqual(['$0.15', '$0.12 driving']);
    expect(week.tooltip.columns).toEqual(['Per mile', 'Cost', 'kWh']);
    expect([...week.tooltip.rows, ...week.tooltip.summary].map((row) => [row.label, row.value, ...(row.cells ?? [])])).toEqual([
      ['Driving', '$0.12', '$6.00', '20.0'],
      ['Parked', '$0.03', '$1.50', '5.0'],
      ['Total', '$0.15', '$7.50', '25.0'],
      ['Miles driven', '50 mi'],
      ['Avg price paid', '$0.30/kWh'],
    ]);
    expect(week.tooltip.note).toBeUndefined();
    expect(data[2]!.tooltip.note).toBe('Priced by the last charge before it');
  });

  it('follows the kilometers setting', () => {
    setKilometers();
    const { data } = buildCostPerMileBars(THREE_WEEKS, 'week', COLORS);
    expect(data[1]!.total).toBeCloseTo(0.15 / 1.609344);
    expect([data[1]!.totalLabel, data[1]!.caption]).toEqual(['$0.09', '$0.07 driving']);
    expect(data[1]!.tooltip.columns![0]).toBe('Per km');
    expect(data[1]!.tooltip.summary[1]).toMatchObject({ label: 'Kilometers driven', value: '80.5 km' });
  });

  it('leaves parked out with a tag filter and says so', () => {
    const { data, segments } = buildCostPerMileBars({ ...THREE_WEEKS, parked_included: false }, 'week', COLORS);
    expect(segments.map((segment) => segment.key)).toEqual(['driving']);
    expect(data[1]!.tooltip.rows.map((row) => row.label)).toEqual(['Driving']);
    expect(data[1]!.tooltip.note).toMatch(/Parked energy is left out/);
  });

  it('shows a parked-only period without a cost per mile', () => {
    const days = [day('2026-06-08', { ...drive(10, 4), ...priced(4, 20) }), day('2026-06-09', { parked_energy_kwh: 2 })];
    const bar = buildCostPerMileBars(cost(days), 'day', COLORS).data[1]!;
    expect(bar).toMatchObject({ total: 0, totalLabel: undefined, caption: undefined });
    expect(bar.tooltip.rows[1]).toMatchObject({ value: '—', cells: ['$0.40', '2.0'] });
    expect(bar.tooltip.note).toBe('No driving with an energy reading');
  });

  it('has nothing to draw without a price', () => {
    expect(buildCostPerMileBars(cost([day('2026-06-08', drive(10, 4))]), 'day', COLORS).data).toEqual([]);
    expect(buildCostPerMileBars(undefined, 'day', COLORS).data).toEqual([]);
  });
});

describe('the custom chart source', () => {
  it('asks for the range with its tags and gives one row per day', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify(cost([day('2026-06-08', { ...drive(10, 4), ...priced(4, 20) })])), { status: 200 }));
    const rows = await CHART_SOURCE_ADAPTERS['trips.cost-per-mile']!.fetch({
      binding: {} as never,
      definition: {} as never,
      context: { vehicleId: 'vehicle-1', from: '2026-06-01T00:00:00Z', to: '2026-06-30T00:00:00Z', tripTagFilter: { tagIds: ['tag-1'], tagMatch: 'any' } },
    });
    const url = decodeURIComponent(String(fetched.mock.calls[0]![0]));
    fetched.mockRestore();
    expect(url).toContain('/v1/trips/cost-per-mile?vehicle_id=vehicle-1');
    expect(url).toContain('tag-1');
    expect(rows).toEqual([expect.objectContaining({ day_start: '2026-06-08T00:00:00Z', distance_miles: 10, price_per_kwh: 0.2, parked_cost_per_mi: 0 })]);
    expect((rows as Array<{ driving_cost_per_mi: number }>)[0]!.driving_cost_per_mi).toBeCloseTo(0.08);
  });
});

describe('Energy Cost per Mile card', () => {
  const instance = {
    id: 'card',
    componentType: 'sensor',
    definitionId: 'cost_per_mile',
    title: 'Energy Cost per Mile',
    layout: { x: 0, y: 0, w: 6, h: 2 },
    options: { tripSelectionAware: true },
  } as WidgetInstance;
  const ctx = { vehicleId: 'vehicle-1', from: '2026-06-01T00:00:00Z', to: '2026-06-30T00:00:00Z', dashboardSlug: 'trips' };
  const show = (extra = {}) => render(<SensorChipWidget instance={instance} ctx={{ ...ctx, ...extra }} />);
  const popup = async () => {
    await userEvent.click(screen.getByRole('button', { name: /about/i }));
    return waitFor(() => screen.getByTestId('info-card'));
  };

  it('shows the figure and explains it', async () => {
    query.current = { data: THREE_WEEKS, isFetching: false };
    show();
    expect(screen.getByTestId('sensor-chip')).toHaveTextContent('$0.12 per mile');
    const card = await popup();
    expect(card).toHaveTextContent('Energy used driving × average price paid ÷ miles driven.');
    expect(card).toHaveTextContent('Miles driven160 mi');
    expect(card).toHaveTextContent('Energy used driving65.0 kWh');
    expect(card).toHaveTextContent('Average price paid$0.30 per kWh');
    expect(card).toHaveTextContent('With parked energy$0.13 per mile');
  });

  it('names kilometers in the title, the value and the popup', async () => {
    setKilometers();
    query.current = { data: THREE_WEEKS, isFetching: false };
    show();
    const chip = screen.getByTestId('sensor-chip');
    expect(chip).toHaveTextContent('Energy Cost per km');
    expect(chip).toHaveTextContent('$0.08 per km');
    const card = await popup();
    expect(card).toHaveTextContent('÷ kilometers driven');
    expect(card).not.toHaveTextContent(/per mile/i);
  });

  it('says a tag filter leaves parked energy out', async () => {
    query.current = { data: { ...THREE_WEEKS, parked_included: false }, isFetching: false };
    const tripTagFilter = { tagIds: ['tag-1'], tagMatch: 'all' as const, untagged: false };
    show({ tripTagFilter });
    expect(query.calls).toHaveBeenLastCalledWith('vehicle-1', ctx.from, ctx.to, tripTagFilter);
    const card = await popup();
    expect(card).toHaveTextContent('left out while a tag filter is on');
    expect(card).not.toHaveTextContent('With parked energy');
  });

  it('changes to the selected trips', async () => {
    query.current = { data: THREE_WEEKS, isFetching: false };
    registerTripsInStore([{ id: 'trip-1', started_at: '2026-06-14T10:00:00Z', distance_mi: 10, efficiency_wh_mi: 1000 } as TripRow]);
    toggleTripSelection('trip-1');
    show();
    expect(screen.getByTestId('sensor-chip')).toHaveTextContent('$0.30 per mile');
    expect(screen.getByTestId('sensor-chip')).toHaveTextContent('1 trip selected');
    expect(await popup()).toHaveTextContent('left out while trips are selected');
  });

  it.each([
    ['no trips', cost([]), 'There are no trips with a usable energy reading in this period.'],
    ['no price', cost([day('2026-06-08', drive(10, 4))]), 'No charge in this period or before it has a recorded cost'],
  ])('shows the dash with %s, and why', async (_name, data, reason) => {
    query.current = { data, isFetching: false };
    show();
    expect(screen.getByTestId('sensor-chip')).toHaveTextContent(/Energy Cost per Mile-$/);
    expect(await popup()).toHaveTextContent(reason);
  });
});
