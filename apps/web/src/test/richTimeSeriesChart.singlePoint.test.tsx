import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** The part of a uPlot instance the test reads. */
interface RecordedChart {
  scales: Record<string, { min?: number | null; max?: number | null } | undefined>;
  axes: Array<{ splits?: unknown; values?: unknown }>;
  series: Array<{ points?: { show?: unknown } }>;
  setScale: (key: string, limits: { min: number; max: number }) => void;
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

import { RichTimeSeriesChart, formatAxisDateForSpan } from '@riviamigo/ui/charts';

const DAY = 86400;
const TRIP = 1_797_100_000;

type Mode = 'line' | 'area' | 'scatter';

function Chart({ xs, mode = 'line', xTime = true, xRange, values }: {
  xs: number[];
  mode?: Mode;
  xTime?: boolean;
  xRange?: [number, number];
  values?: number[];
}) {
  const points = React.useMemo(() => xs.map((ts) => ({ ts })), [xs]);
  const series = React.useMemo(
    () => [{ key: 'trip', label: 'Trip efficiency', values: values ?? xs.map(() => 300) }],
    [xs, values],
  );
  return <RichTimeSeriesChart points={points} series={series} mode={mode} xTime={xTime} xRange={xRange} height={240} />;
}

/** Whether the trip series marks its points; uPlot keeps the setting as a function. */
function marksPoints() {
  const chart = instances.at(-1)!;
  const show = chart.series[1]!.points!.show;
  return Boolean(typeof show === 'function' ? show(chart, 1, 0, 1) : show);
}

function xScale() {
  const chart = instances.at(-1);
  return chart ? [chart.scales.x!.min, chart.scales.x!.max] : null;
}

/** The ticks the x axis asks for, and their labels. */
function xTicks() {
  const chart = instances.at(-1)!;
  const [min, max] = [chart.scales.x!.min!, chart.scales.x!.max!];
  const axis = chart.axes[0]!;
  const splits = (axis.splits as (u: unknown, i: number, min: number, max: number) => number[])(
    { bbox: { left: 40, width: 600 }, width: 660 }, 0, min, max,
  );
  const labels = (axis.values as (u: unknown, values: number[]) => string[])(chart, splits);
  return { splits, labels };
}

afterEach(() => {
  instances.length = 0;
});

// #313: uPlot gives one point on a time scale a thousand days.
describe('RichTimeSeriesChart with a single point', () => {
  it.each(['line', 'area', 'scatter'] as const)('shows a %s point in the middle of its own day', async (mode) => {
    render(<Chart xs={[TRIP]} mode={mode} />);
    await waitFor(() => expect(xScale()).toEqual([TRIP - DAY / 2, TRIP + DAY / 2]));
    expect(xTicks()).toEqual({ splits: [TRIP], labels: [formatAxisDateForSpan(TRIP, DAY + 1)] });
    expect(marksPoints()).toBe(true);
  });

  it('keeps the selected range when the chart is given one', async () => {
    const range: [number, number] = [TRIP - 10 * DAY, TRIP + 20 * DAY];
    render(<Chart xs={[TRIP]} xRange={range} />);
    await waitFor(() => expect(xScale()).toEqual(range));
  });

  it('treats readings that share one timestamp as a single point', async () => {
    render(<Chart xs={[TRIP, TRIP]} />);
    await waitFor(() => expect(xScale()).toEqual([TRIP - DAY / 2, TRIP + DAY / 2]));
  });

  it.each([0, 12_345])('leaves a numeric x axis to uPlot for a point at %s, so its labels stay distinct', async (x) => {
    render(<Chart xs={[x]} xTime={false} />);
    await waitFor(() => expect(xScale()![1]! - xScale()![0]!).toBeGreaterThan(10));
    expect(marksPoints()).toBe(true);
  });

  it('returns to the day after zooming in beside a single point', async () => {
    render(<Chart xs={[TRIP]} />);
    await waitFor(() => expect(instances.length).toBe(1));
    await waitFor(() => expect(xScale()).toEqual([TRIP - DAY / 2, TRIP + DAY / 2]));
    act(() => instances[0]!.setScale('x', { min: TRIP + 600, max: TRIP + 1800 }));
    const back = await screen.findByRole('button', { name: /return to full chart view/i });
    act(() => back.click());
    await waitFor(() => expect(xScale()).toEqual([TRIP - DAY / 2, TRIP + DAY / 2]));
  });

  it('runs edge to edge again, without forced points, once a second point arrives', async () => {
    const { rerender } = render(<Chart xs={[TRIP]} />);
    await waitFor(() => expect(instances.length).toBe(1));
    act(() => rerender(<Chart xs={[TRIP, TRIP + 3600]} />));
    await waitFor(() => expect(xScale()).toEqual([TRIP, TRIP + 3600]));
    expect(marksPoints()).toBe(false);
  });

  it('keeps the empty state when there is no point at all', () => {
    render(<Chart xs={[]} />);
    expect(instances.length).toBe(0);
  });
});
