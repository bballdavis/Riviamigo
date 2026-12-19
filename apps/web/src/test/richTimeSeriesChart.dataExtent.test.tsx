import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** The part of a uPlot instance the test reads. */
interface RecordedChart {
  scales: Record<string, { min?: number | null; max?: number | null } | undefined>;
  axes: Array<{ splits?: unknown }>;
  setData: (...args: unknown[]) => void;
  setScale: (key: string, limits: { min: number; max: number }) => void;
}
type ChartConstructor = new (...args: never[]) => RecordedChart;

const instances = vi.hoisted(() => [] as RecordedChart[]);
const setDataCalls = vi.hoisted(() => ({ count: 0 }));

// apps/web does not depend on uPlot itself; mock the copy the UI package loads.
vi.mock('../../../../packages/ui/node_modules/uplot', async (importOriginal) => {
  const actual = (await importOriginal()) as { default: ChartConstructor };
  const Real = actual.default;
  class Recorded extends Real {
    constructor(...args: never[]) {
      super(...args);
      instances.push(this);
      // uPlot's own first draw calls its internal setData; count only the component's calls.
      const setData = this.setData.bind(this);
      this.setData = (...dataArgs: unknown[]) => {
        setDataCalls.count += 1;
        setData(...dataArgs);
      };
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
  setDataCalls.count = 0;
  vi.unstubAllGlobals();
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

  it('extends the x window to an appended point without rebuilding the chart', async () => {
    const week = trips(24 * 7, 12);
    const { rerender } = render(<Chart points={week} />);
    await waitFor(() => expect(latestXScale()).toEqual([week[0]!.ts, END]));
    const before = setDataCalls.count;

    const later = END + 2 * HOUR;
    act(() => rerender(<Chart points={[...week, { ts: later }]} />));
    await waitFor(() => expect(latestXScale()).toEqual([week[0]!.ts, later]));
    expect(instances.length).toBe(1);
    expect(setDataCalls.count).toBeGreaterThan(before);
    expect(screen.queryByRole('button', { name: /return to full chart view/i })).toBeNull();
  });

  it('returns a zoomed chart to the full window when a point arrives, as a rebuild did', async () => {
    const week = trips(24 * 7, 12);
    const { rerender } = render(<Chart points={week} />);
    await waitFor(() => expect(latestXScale()).toEqual([week[0]!.ts, END]));

    act(() => instances[0]!.setScale('x', { min: week[3]!.ts, max: week[6]!.ts }));
    await screen.findByRole('button', { name: /return to full chart view/i });

    const later = END + HOUR;
    act(() => rerender(<Chart points={[...week, { ts: later }]} />));
    await waitFor(() => expect(latestXScale()).toEqual([week[0]!.ts, later]));
    expect(instances.length).toBe(1);
    await waitFor(() => expect(screen.queryByRole('button', { name: /return to full chart view/i })).toBeNull());
  });

  it('rebuilds when the data crosses into calendar-date ticks', async () => {
    const day = trips(24, 4);
    const { rerender } = render(<Chart points={day} />);
    await waitFor(() => expect(instances.length).toBe(1));
    act(() => rerender(<Chart points={trips(24 * 3, 6)} />));
    await waitFor(() => expect(instances.length).toBe(2));
  });

  it('sizes calendar-date ticks to the CSS width on a high-density phone screen', async () => {
    vi.stubGlobal('devicePixelRatio', 3);
    const month = trips(24 * 30, 30);
    render(<Chart points={month} />);
    await waitFor(() => expect(instances.length).toBe(1));
    const splits = instances[0]!.axes[0]!.splits as (
      u: unknown, axisIdx: number, scaleMin: number, scaleMax: number,
    ) => number[];
    // A 390px phone plot: 1,050 device pixels at 3x, about 350 CSS pixels.
    const phone = { bbox: { left: 120, width: 1050 }, width: 390 };
    const ticks = splits(phone, 0, month[0]!.ts, END);
    expect(ticks.length).toBeGreaterThanOrEqual(2);
    expect(ticks.length).toBeLessThanOrEqual(3);
  });
});
