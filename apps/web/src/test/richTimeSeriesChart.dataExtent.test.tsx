import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** The part of a uPlot instance the test reads. */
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

import { RichTimeSeriesChart } from '@riviamigo/ui/charts';

const HOUR = 3600;
const END = 1_800_000_000;

function trips(spanHours: number, count: number) {
  return Array.from({ length: count }, (_, index) => ({
    ts: END - spanHours * HOUR + (index * spanHours * HOUR) / (count - 1),
  }));
}

function Chart({ points }: { points: Array<{ ts: number }> }) {
  const series = React.useMemo(
    () => [{ key: 'trip', label: 'Trip efficiency', values: points.map((_, index) => 300 + index) }],
    [points],
  );
  return <RichTimeSeriesChart points={points} series={series} height={240} />;
}

function latestXScale() {
  const chart = instances.at(-1);
  return chart ? [chart.scales.x!.min, chart.scales.x!.max] : null;
}

afterEach(() => {
  instances.length = 0;
});

// #248: a range change that only brings new data (the query keeps showing the
// previous range while it loads) must move the x window to the new data.
describe('RichTimeSeriesChart x window follows the data', () => {
  it('widens, then narrows, the x window as the data range changes without a reload', async () => {
    const day = trips(24, 4);
    const week = trips(24 * 7, 12);
    const { rerender } = render(<Chart points={day} />);
    await waitFor(() => expect(latestXScale()).toEqual([day[0]!.ts, END]));

    act(() => rerender(<Chart points={week} />));
    await waitFor(() => expect(latestXScale()).toEqual([week[0]!.ts, END]));
    expect(screen.queryByRole('button', { name: /return to full chart view/i })).toBeNull();

    act(() => rerender(<Chart points={day} />));
    await waitFor(() => expect(latestXScale()).toEqual([day[0]!.ts, END]));
    expect(screen.queryByRole('button', { name: /return to full chart view/i })).toBeNull();
  });

  it('keeps the chart when new data covers the same x extent', async () => {
    const day = trips(24, 4);
    const { rerender } = render(<Chart points={day} />);
    await waitFor(() => expect(instances.length).toBe(1));
    act(() => rerender(<Chart points={day.map((point) => ({ ...point }))} />));
    expect(instances.length).toBe(1);
  });
});
