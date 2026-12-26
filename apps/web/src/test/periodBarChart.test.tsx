import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChargingChartSessionPoint, DrivingDay } from '@riviamigo/types';
import { PeriodBarChart } from '@riviamigo/ui/charts';
import { labelHitsTallerBar, plotTopFor } from '../../../../packages/ui/src/charts/periodBarLayout';
import { splitSessionFee } from '@riviamigo/ui/lib/chargeCost';
import { groupByPeriod, periodAxisLabel, periodLabel, periodStart } from '@riviamigo/ui/lib/chartPeriods';
import { formatCurrency, setUnitPreferences } from '@riviamigo/ui/lib/utils';
import {
  buildCostBars,
  buildDrivingBars,
  buildEnergyBars,
} from '../../../../packages/dashboards/src/widgets/chart/PeriodBarSources';

const ENERGY_COLORS = { battery: 'b', heating: 'h', vehicle: 'v', unsplit: 'u' };
const COST_COLORS = { home: 'h', away_ac: 'a', dc: 'd', unknown: 'u' };

function session(patch: Partial<ChargingChartSessionPoint>): ChargingChartSessionPoint {
  return {
    session_id: 's',
    day_local: '2026-06-15',
    day_start: '2026-06-15T00:00:00Z',
    started_at: '2026-06-15T10:00:00Z',
    energy_added_kwh: 10,
    cost_usd: null,
    charger_type: 'ac',
    location_name: null,
    delivered_kwh: null,
    into_battery_kwh: null,
    thermal_kwh: null,
    vehicle_kwh: null,
    cost_group: 'home',
    ...patch,
  };
}

const rows = (bar: { tooltip: { rows: Array<{ label: string; value: string; cells?: string[] }>; summary: Array<{ label: string; value: string }> } }) =>
  Object.fromEntries([...bar.tooltip.rows, ...bar.tooltip.summary].map((row) => [row.label, row.value]));

describe('chart periods', () => {
  it('starts weeks on Sunday and months on the first, across a year end', () => {
    expect(periodStart('2027-01-01', 'week')).toBe('2026-12-27');
    expect(periodStart('2026-06-14', 'week')).toBe('2026-06-14');
    expect(periodStart('2026-06-30', 'month')).toBe('2026-06-01');
  });

  it('keeps empty periods between the first and the last', () => {
    const items = [{ day_local: '2026-03-07' }, { day_local: '2026-03-10' }];
    expect(groupByPeriod(items, 'day').map((group) => [group.start, group.items.length])).toEqual([
      ['2026-03-07', 1], ['2026-03-08', 0], ['2026-03-09', 0], ['2026-03-10', 1],
    ]);
    expect(groupByPeriod([{ day_local: '2026-11-30' }, { day_local: '2027-01-02' }], 'month').map((group) => group.start))
      .toEqual(['2026-11-01', '2026-12-01', '2027-01-01']);
    expect(groupByPeriod([], 'week')).toEqual([]);
  });

  it('names a period on the axis and in the tooltip', () => {
    expect(periodAxisLabel('2026-06-14', 'week')).toBe('Jun 14');
    expect(periodAxisLabel('2026-06-01', 'month')).toBe('Jun');
    expect(periodAxisLabel('2026-06-01', 'month', true)).toBe('Jun ’26');
    expect(periodLabel('2026-06-14', 'week')).toBe('Jun 14 – Jun 20, 2026');
    expect(periodLabel('2026-06-01', 'month')).toBe('June 2026');
  });
});

describe('Energy Charged bars', () => {
  it('stacks the split and keeps unsplit energy whole, adding up to the total', () => {
    const { data, segments } = buildEnergyBars(
      [
        session({ energy_added_kwh: 50, delivered_kwh: 50, into_battery_kwh: 44, thermal_kwh: 4, vehicle_kwh: 2 }),
        session({ energy_added_kwh: 10, day_local: '2026-06-16' }),
      ],
      'week',
      ENERGY_COLORS,
    );
    expect(data).toHaveLength(1);
    expect(data[0]!.values).toEqual({ battery: 44, heating: 4, vehicle: 2, unsplit: 10 });
    expect(data[0]!.total).toBe(60);
    expect(segments.map((segment) => segment.label)).toEqual(['Into battery', 'Battery heating', 'Vehicle use', 'Not split']);
    // Efficiency comes only from the session with both figures: 44 of 50.
    expect(rows(data[0]!)).toMatchObject({ Delivered: '60.0 kWh', Sessions: '2', 'Charge efficiency': '88%', 'Not split': '10.0 kWh' });
  });

  it('leaves out parts nothing went to', () => {
    const { data, segments } = buildEnergyBars([session({})], 'day', ENERGY_COLORS);
    // With no split anywhere the bar is the total, in the chart's own color.
    expect(segments).toEqual([{ key: 'unsplit', label: 'Energy charged', color: 'b' }]);
    expect(rows(data[0]!)).not.toHaveProperty('Charge efficiency');
  });
});

describe('Charging Cost bars', () => {
  it('splits by group, averages only priced energy, and counts sessions without a cost', () => {
    const { data, segments } = buildCostBars(
      [
        session({ cost_usd: 3, energy_added_kwh: 30 }),
        session({ cost_usd: 17, energy_added_kwh: 20, cost_group: 'dc' }),
        session({ energy_added_kwh: 100, cost_group: 'away_ac' }),
      ],
      'month',
      COST_COLORS,
    );
    expect(data[0]!.total).toBe(20);
    expect(data[0]!.totalLabel).toBe('$20.00');
    expect(data[0]!.caption).toBe('$0.40/kWh');
    expect(rows(data[0]!)).toMatchObject({ Home: '$3.00', 'DC fast': '$17.00', 'Away AC': '—' });
    // Cost, then kWh, price per kWh, and sessions, each in its own column.
    expect(data[0]!.tooltip.columns).toEqual(['Cost', 'kWh', 'Per kWh', 'Sessions']);
    expect(data[0]!.tooltip.rows.map((row) => row.cells)).toEqual([
      ['30.0', '$0.10', '1'], ['100.0', '—', '1'], ['20.0', '$0.85', '1'],
    ]);
    expect(data[0]!.tooltip.summary).toEqual([{ label: 'Total', value: '$20.00', cells: ['150.0', '$0.40', '3'] }]);
    expect(data[0]!.tooltip.note).toBe('1 session with no cost recorded');
    expect(segments.map((segment) => segment.label)).toEqual(['Home', 'Away AC', 'DC fast']);
  });

  it('leaves a cost with no energy reading out of the price, not out of the total', () => {
    const bar = buildCostBars(
      [session({ cost_usd: 8, energy_added_kwh: 40 }), session({ cost_usd: 4, energy_added_kwh: null })],
      'month',
      COST_COLORS,
    ).data[0]!;
    expect(bar.totalLabel).toBe('$12.00');
    expect(bar.caption).toBe('$0.20/kWh');
  });

  it.each(['day', 'week', 'month'] as const)('names the session fees inside a %s total', (period) => {
    const sessions = [
      session({ cost_usd: 9.21, session_fee_usd: 0.99 }),
      session({ cost_usd: 1, session_fee_usd: 0 }),
      session({ cost_usd: 5, session_fee_usd: null }),
      session({ cost_usd: 4.21, session_fee_usd: 0.99 }),
      session({}),
    ];
    const bar = buildCostBars(sessions, period, COST_COLORS).data[0]!;
    expect(bar.totalLabel).toBe('$19.42');
    expect(bar.tooltip.detail).toBe('Includes $1.98 in session fees (2 plug-ins)');
    expect(bar.tooltip.note).toBe('1 session with no cost recorded');
    expect(buildCostBars(sessions.slice(0, 2), period, COST_COLORS).data[0]!.tooltip.detail)
      .toBe('Includes $0.99 in session fees (1 plug-in)');
    expect(buildCostBars(sessions.slice(1, 3), period, COST_COLORS).data[0]!.tooltip.detail).toBeUndefined();
  });

  it('splits a cost into parts that add up to the cents shown', () => {
    expect(splitSessionFee({ cost_usd: 9.2094, session_fee_usd: 0.99 })).toEqual({ energy: 8.22, fee: 0.99 });
    // Rounded on their own the parts would be 1.01 and 1.01, against 2.01.
    expect(splitSessionFee({ cost_usd: 2.012, session_fee_usd: 1.006 })).toEqual({ energy: 1, fee: 1.01 });
    // Half cents, where toFixed and the shown currency round differently.
    for (const cost of [1.005, 1.015, 2.675, 8.215]) {
      const { energy, fee } = splitSessionFee({ cost_usd: cost, session_fee_usd: 0.5 })!;
      expect(formatCurrency(energy + fee)).toBe(formatCurrency(cost));
    }
    for (const fee of [null, undefined, 0, 0.001]) expect(splitSessionFee({ cost_usd: 5, session_fee_usd: fee })).toBeNull();
    expect(splitSessionFee({ cost_usd: null, session_fee_usd: 1 })).toBeNull();
  });

  it('shows a free session as a cost of zero, not as missing', () => {
    const { data } = buildCostBars([session({ cost_usd: 0 })], 'day', COST_COLORS);
    expect(data[0]!.totalLabel).toBe('$0.00');
    expect(data[0]!.tooltip.note).toBeUndefined();
  });
});

describe('Daily Driving bars', () => {
  afterEach(() => localStorage.clear());
  const days: DrivingDay[] = [
    { day_local: '2026-06-15', day_start: '', trip_count: 2, distance_miles: 30, duration_seconds: 3600, max_speed_mph: 71 },
    { day_local: '2026-06-17', day_start: '', trip_count: 1, distance_miles: 10, duration_seconds: 1200, max_speed_mph: null },
  ];

  it('derives the averages from the period totals and leaves a gap for a day off', () => {
    const daily = buildDrivingBars(days, 'day', 'c').data;
    expect(daily.map((bar) => bar.total)).toEqual([30, 0, 10]);
    expect(daily[1]!.tooltip.note).toBe('No trips');
    expect(rows(daily[2]!)['Top speed']).toBe('—');
    expect(rows(buildDrivingBars(days, 'week', 'c').data[0]!)).toEqual({
      Distance: '40 mi', Trips: '3', 'Time driving': '1h 20m', 'Avg trip length': '13.3 mi', 'Avg speed': '30 mph', 'Top speed': '71 mph',
    });
  });
});

describe('PeriodBarChart bar selection', () => {
  const data = ['2026-06-14', '2026-06-15', '2026-06-16'].map((start, index) => ({
    start,
    values: { a: 10 + index },
    total: index === 1 ? 0 : 10 + index,
    totalLabel: String(10 + index),
    tooltip: { rows: index === 1 ? [] : [{ label: 'A', value: '1' }], summary: [] },
  }));
  const segments = [{ key: 'a', label: 'A', color: 'red' }];
  const chart = (selectedStart: string | null, onSelectPeriod: (start: string) => void, markedStarts?: string[]) => (
    <PeriodBarChart renderer="test" label="Distance" axisLabel="mi" period="day" onPeriodChange={() => {}}
      segments={segments} data={data} selectedStart={selectedStart} onSelectPeriod={onSelectPeriod}
      markedStarts={markedStarts} markedLabel="includes the selected trip" />
  );
  let restore: () => void;
  beforeEach(() => {
    const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect')
      .mockReturnValue({ left: 0, top: 0, width: 640, height: 240, right: 640, bottom: 240, x: 0, y: 0, toJSON: () => ({}) });
    restore = () => spy.mockRestore();
  });
  afterEach(() => restore());

  const bars = () => [...document.querySelectorAll<SVGPathElement>('[data-testid="period-segment"]')];

  it('keeps each bar in place when the selection changes, so focus and clicks are not lost', async () => {
    const onSelect = vi.fn();
    const view = render(chart(null, onSelect));
    await waitFor(() => expect(bars()).toHaveLength(3));
    const before = bars();
    before[0]!.focus();
    view.rerender(chart('2026-06-14', onSelect));

    expect(bars()).toEqual(before);
    expect(bars()[0]).toBe(before[0]);
    expect(document.activeElement).toBe(before[0]);
    expect(before[0]).toHaveAttribute('aria-pressed', 'true');
    expect(before[2]).toHaveAttribute('aria-pressed', 'false');
    expect(Number(before[2]!.getAttribute('fill-opacity'))).toBeLessThan(Number(before[0]!.getAttribute('fill-opacity')));
  });

  it('marks the bar of a trip selected elsewhere without picking it', async () => {
    const view = render(chart(null, vi.fn()));
    await waitFor(() => expect(bars()).toHaveLength(3));
    const before = bars();
    view.rerender(chart(null, vi.fn(), ['2026-06-16', '2026-01-01']));
    expect(bars()[2]).toBe(before[2]);
    expect(screen.getAllByTestId('period-marker')).toHaveLength(1);
    expect(before[2]).toHaveAttribute('aria-pressed', 'false');
    expect(before[2]!.getAttribute('aria-label')).toMatch(/: 12, includes the selected trip$/);
    expect(Number(before[0]!.getAttribute('fill-opacity'))).toBeLessThan(Number(before[2]!.getAttribute('fill-opacity')));

    // A trip outside the chart changes nothing.
    view.rerender(chart(null, vi.fn(), ['2026-01-01']));
    expect(screen.queryByTestId('period-marker')).toBeNull();
    expect(before[0]!.getAttribute('fill-opacity')).toBe(before[2]!.getAttribute('fill-opacity'));
  });

  it('selects from a bar by click or keyboard, and from anywhere in its column', async () => {
    const onSelect = vi.fn();
    render(chart(null, onSelect));
    await waitFor(() => expect(bars()).toHaveLength(3));
    fireEvent.click(bars()[2]!);
    fireEvent.keyDown(bars()[0]!, { key: 'Enter' });
    fireEvent.keyDown(bars()[0]!, { key: ' ' });
    expect(onSelect.mock.calls.map(([start]) => start)).toEqual(['2026-06-16', '2026-06-14', '2026-06-14']);

    onSelect.mockClear();
    const plot = screen.getByRole('group', { name: / by day\./ });
    fireEvent.click(plot, { clientX: 620 });
    expect(onSelect).toHaveBeenLastCalledWith('2026-06-16');
    onSelect.mockClear();
    // A period with nothing in it, the axis, and the end of a drag select nothing.
    fireEvent.click(plot, { clientX: 345 });
    fireEvent.click(plot, { clientX: 5 });
    fireEvent(plot, new MouseEvent('pointerdown', { bubbles: true, clientX: 100 }));
    fireEvent.click(plot, { clientX: 620 });
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe('PeriodBarChart', () => {
  const bar = (start: string, total: number) => ({ start, values: { a: total }, total, tooltip: { rows: [{ label: 'A', value: String(total) }], summary: [] } });

  it('switches the period and names every bar for assistive technology', () => {
    const onPeriodChange = vi.fn();
    render(
      <PeriodBarChart renderer="test" label="Energy" axisLabel="kWh" period="day" onPeriodChange={onPeriodChange}
        segments={[{ key: 'a', label: 'A', color: 'red' }]} data={[bar('2026-06-15', 4), bar('2026-06-16', 6)]} />,
    );
    expect(screen.getByRole('group', { name: /Energy by day\. .*Jun 15.*: 4; .*Jun 16.*: 6/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Day' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Month' }));
    expect(onPeriodChange).toHaveBeenCalledWith('month');
  });

  it('leaves out a label only where it would run into a taller bar beside it', () => {
    // 20 px slots hold 13 px bars, so a 40 px label reaches both neighbors.
    expect(labelHitsTallerBar([5, 8, 200], 1, 40, 20)).toBe(true);
    expect(labelHitsTallerBar([5, 8, 3], 1, 40, 20)).toBe(false);
    expect(labelHitsTallerBar([5, 8, 200], 1, 40, 80)).toBe(false);
    expect(labelHitsTallerBar([5, 8, 3, 200], 1, 40, 20)).toBe(false);
    expect(labelHitsTallerBar([5, 8, 3, 200], 1, 80, 20)).toBe(true);
  });

  it('moves the bars down only when one would reach under the period control', () => {
    const base = { axisMax: 100, plotHeight: 240, slot: 20, control: { width: 180, height: 34 } };
    const top = (totals: number[]) => plotTopFor({ ...base, totals });
    const early = [100, ...Array.from({ length: 15 }, () => 20)];
    const late = [...Array.from({ length: 15 }, () => 20), 100];
    expect(top(early)).toBe(22);
    expect(top(late)).toBe(60);
    // A bar of 90% needs less room than one that reaches the top.
    expect(top([...early, 90])).toBeGreaterThan(22);
    expect(top([...early, 90])).toBeLessThan(60);
    expect(top([])).toBe(22);
  });

  it('keeps the period control with nothing to show', () => {
    render(<PeriodBarChart renderer="test" label="Energy" axisLabel="kWh" period="day" onPeriodChange={() => {}} segments={[]} data={[]} emptyTitle="Nothing here" />);
    expect(screen.getByText('Nothing here')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Group by' })).toBeInTheDocument();
  });
});
