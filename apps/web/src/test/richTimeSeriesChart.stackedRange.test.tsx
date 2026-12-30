import React from 'react';
import { render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

interface RecordedChart {
  scales: Record<string, { min?: number | null; max?: number | null } | undefined>;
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

import { RichTimeSeriesChart, type RichSeries } from '@riviamigo/ui/charts';

const DAY = 86400;
const START = 1_797_120_000;

function Chart({ series, yRange, mode = 'bar' }: { series: RichSeries[]; yRange?: [number, number]; mode?: 'bar' | 'line' }) {
  const points = React.useMemo(() => series[0]!.values.map((_, index) => ({ ts: START + index * DAY })), [series]);
  return <RichTimeSeriesChart points={points} series={series} mode={mode} yRange={yRange} height={240} />;
}

const bar = (key: string, values: Array<number | null>, extra: Partial<RichSeries> = {}): RichSeries => (
  { key, label: key, values, stackId: 'cost', ...extra }
);

const range = (scale = 'y') => {
  const current = instances.at(-1)?.scales[scale];
  return [current?.min, current?.max];
};

/** The range for these totals, with the room left past the tallest stack. */
const withRoom = (low: number, high: number) => [low * 1.05, high * 1.05];

afterEach(() => {
  instances.length = 0;
});

describe('RichTimeSeriesChart automatic range for stacked bars', () => {
  it('fits the tallest stack rather than its tallest piece', async () => {
    render(<Chart series={[bar('driving', [0.92, 0.5, null]), bar('parked', [0.39, null, 0.2])]} />);
    await waitFor(() => expect(range()).toEqual(withRoom(0, 0.92 + 0.39)));
  });

  it('adds negative pieces separately from positive ones', async () => {
    render(<Chart series={[bar('a', [4, -2]), bar('b', [-1, -3]), bar('c', [5, null])]} />);
    await waitFor(() => expect(range()).toEqual(withRoom(-5, 9)));
  });

  it('keeps separate stacks apart', async () => {
    render(<Chart series={[bar('a', [4, 1]), bar('b', [3, 1], { stackId: 'other' }), bar('c', [2, 1])]} />);
    await waitFor(() => expect(range()).toEqual(withRoom(0, 6)));
  });

  it('follows the totals when the data changes in place', async () => {
    const view = render(<Chart series={[bar('a', [1, 1]), bar('b', [1, 1])]} />);
    await waitFor(() => expect(range()).toEqual(withRoom(0, 2)));
    view.rerender(<Chart series={[bar('a', [1, 5]), bar('b', [1, 2])]} />);
    await waitFor(() => expect(range()).toEqual(withRoom(0, 7)));
  });

  it('keeps the usual room above a stack on the right axis', async () => {
    render(<Chart series={[bar('a', [80, 10], { yScale: 'y2' }), bar('b', [60, 10], { yScale: 'y2' }), bar('c', [1, 2], { stackId: 'left' })]} />);
    await waitFor(() => expect(range('y2')[1]).toBeGreaterThan(140));
    expect(range('y2')[0]).toBeLessThanOrEqual(0);
    expect(range()).toEqual(withRoom(0, 2));
  });

  it('leaves an explicit range alone', async () => {
    render(<Chart series={[bar('a', [8, 8]), bar('b', [8, 8])]} yRange={[0, 10]} />);
    await waitFor(() => expect(range()).toEqual([0, 10]));
  });

  it('leaves unstacked bars on their tallest value', async () => {
    render(<Chart series={[{ key: 'a', label: 'a', values: [8, 3] }, { key: 'b', label: 'b', values: [7, 3] }]} />);
    await waitFor(() => expect(range()).toEqual([0, 8]));
  });
});
