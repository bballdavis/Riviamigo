import React from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChartDefinitionV1 } from '@riviamigo/types';

interface RecordedChart {
  scales: Record<string, { min?: number | null; max?: number | null } | undefined>;
  axes: Array<{ splits?: unknown; values?: unknown }>;
  data: number[][];
  valToPos: (value: number, scale: string) => number;
  setCursor: (position: { left: number; top: number }) => void;
}
type ChartConstructor = new (...args: never[]) => RecordedChart;

const instances = vi.hoisted(() => [] as RecordedChart[]);

// apps/web does not depend on uPlot itself; mock the copy the UI package loads.
vi.mock('../../../../packages/ui/node_modules/uplot', async (importOriginal) => {
  const actual = (await importOriginal()) as { default: ChartConstructor };
  const Real = actual.default;
  class Recorded extends Real {
    constructor(...args: never[]) {
      super(...args);
      instances.push(this);
    }
  }
  Object.assign(Recorded, Real);
  return { ...actual, default: Recorded };
});

import { ChartDefinitionRenderer } from '../../../../packages/dashboards/src/widgets/chart/ChartDefinitionRenderer';
import { CHART_SOURCE_MANIFESTS } from '../../../../packages/dashboards/src/charts/sources';
import { normalizeChartDataset } from '../../../../packages/hooks/src/chartSources';
import { setAppTimezone } from '@riviamigo/ui/lib/dateTime';

const hostTimezone = process.env.TZ;

afterEach(() => {
  instances.length = 0;
  window.localStorage.clear();
  if (hostTimezone === undefined) delete process.env.TZ;
  else process.env.TZ = hostTimezone;
});

function definitionFor(sourceId: string, x: string, mark: 'bar' | 'line'): ChartDefinitionV1 {
  return {
    schemaVersion: 1,
    placements: [],
    timeframe: { mode: 'dashboard' },
    sources: [{ id: 'main', sourceId, params: {}, filters: [], inherit: { vehicle: true, timeframe: true } }],
    x: { field: { sourceBindingId: 'main', field: x }, kind: 'time' },
    series: [{ id: 'value', label: 'Value', y: { sourceBindingId: 'main', field: 'amount' }, mark, yAxis: 'y', color: { mode: 'token', token: 'accent' }, transforms: [] }],
    axes: { x: { scale: 'linear', domain: { mode: 'auto' } }, y: { scale: 'linear', domain: { mode: 'auto' } } },
    display: { legend: 'hide', grid: true, tooltip: true, timeFilter: 'raw', curveSmoothness: 'straight' },
    interaction: { panZoom: true, touchExplore: true, connectGaps: false },
  };
}

function renderRows(sourceId: string, x: string, rows: Array<Record<string, unknown>>, mark: 'bar' | 'line' = 'bar') {
  const definition = definitionFor(sourceId, x, mark);
  const dataset = normalizeChartDataset(rows, definition.sources[0]!, definition);
  return render(<ChartDefinitionRenderer definition={definition} datasets={[dataset]} height={240} />);
}

async function chart() {
  await waitFor(() => expect(instances.at(-1)?.scales.x?.min).toEqual(expect.any(Number)));
  return instances.at(-1)!;
}

async function ticks() {
  const current = await chart();
  const [min, max] = [current.scales.x!.min!, current.scales.x!.max!];
  const axis = current.axes[0]!;
  const splits = (axis.splits as (u: unknown, i: number, min: number, max: number) => number[])(
    { bbox: { left: 40, width: 600 }, width: 660 }, 0, min, max,
  );
  return { splits, labels: (axis.values as (u: unknown, values: number[]) => string[])(current, splits) };
}

async function tooltipHeader(view: ReturnType<typeof render>, index: number) {
  const current = await chart();
  act(() => current.setCursor({ left: current.valToPos(current.data[0]![index]!, 'x'), top: 20 }));
  await waitFor(() => expect(view.container.textContent).toContain('Value:'));
  return view.container.textContent!;
}

const label = (iso: string, timeZone: string, options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }) => (
  new Intl.DateTimeFormat(undefined, { ...options, timeZone }).format(new Date(iso))
);

const days = (values: string[]) => values.map((day, index) => ({ day_start: day, amount: index + 1 }));
const WEEK = days(['2026-12-26T00:00:00Z', '2026-12-27T00:00:00Z', '2026-12-28T00:00:00Z']);

describe('custom charts of calendar days', () => {
  it.each(['charging.sessions', 'trips.daily', 'trips.cost-per-mile', 'battery.idle-drain'])(
    'names the days of %s west of UTC, on the axis and in the tooltip',
    async (sourceId) => {
      setAppTimezone('America/Denver');
      const view = renderRows(sourceId, 'day_start', sourceId === 'battery.idle-drain'
        ? [{ day: '2026-12-26', amount: 1 }, { day: '2026-12-27', amount: 2 }, { day: '2026-12-28', amount: 3 }]
        : WEEK);
      expect((await ticks()).labels).toEqual(['26', '27', '28'].map((day) => label(`2026-12-${day}T00:00:00Z`, 'UTC')));
      expect(await tooltipHeader(view, 2)).toContain(label('2026-12-28T00:00:00Z', 'UTC'));
    },
  );

  it('names two days of a line by date, without clock times', async () => {
    setAppTimezone('America/Denver');
    const view = renderRows('trips.daily', 'day_start', WEEK.slice(1), 'line');
    expect((await ticks()).labels).toEqual(['27', '28'].map((day) => label(`2026-12-${day}T00:00:00Z`, 'UTC')));
    const header = await tooltipHeader(view, 1);
    expect(header).toContain(label('2026-12-28T00:00:00Z', 'UTC'));
    expect(header).not.toMatch(/\d:\d\d/);
  });

  it('puts the date ticks of a line on the days themselves east of UTC', async () => {
    process.env.TZ = 'Asia/Tokyo';
    setAppTimezone('Asia/Tokyo');
    renderRows('trips.daily', 'day_start', days(Array.from({ length: 20 }, (_, index) => `2026-12-${String(index + 1).padStart(2, '0')}T00:00:00Z`)), 'line');
    const { splits, labels } = await ticks();
    expect(splits.length).toBeGreaterThan(1);
    expect(splits.map((split) => split % 86400)).toEqual(splits.map(() => 0));
    expect(labels).toEqual(splits.map((split) => label(new Date(split * 1000).toISOString(), 'UTC')));
  });

  it('keeps labelling recorded timestamps in the app timezone', async () => {
    setAppTimezone('America/Denver');
    const view = renderRows('efficiency.trend', 'timestamp', [
      { timestamp: '2026-12-26T02:00:00Z', amount: 1 },
      { timestamp: '2026-12-28T02:00:00Z', amount: 2 },
      { timestamp: '2026-12-31T02:00:00Z', amount: 3 },
    ]);
    expect((await ticks()).labels[0]).toBe(label('2026-12-26T02:00:00Z', 'America/Denver'));
    expect(await tooltipHeader(view, 1)).toContain(label('2026-12-28T02:00:00Z', 'America/Denver'));
  });

  it('marks every day-start field in the source manifest as a calendar day', () => {
    const fields = CHART_SOURCE_MANIFESTS.flatMap((source) => source.fields.map((field) => ({ source: source.id, field })));
    expect(fields.filter(({ field }) => field.calendarDay).map(({ source, field }) => `${source}.${field.id}`))
      .toEqual(fields.filter(({ field }) => field.id === 'day_start').map(({ source }) => `${source}.day_start`));
  });
});
