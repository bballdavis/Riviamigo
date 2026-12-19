import React from 'react';
import { render, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { carryForwardTooltipValues, formatAxisDateForSpan, formatAxisDateValuesForScale, formatChartNumber, getAdaptiveDecimalPrecision, getCalendarDateSplits, getResponsiveCalendarTickMaximum, isZoomedXRange, RichTimeSeriesChart } from '@riviamigo/ui/charts';
import {
  buildRichTimeSeriesAlignedData,
  getBarDateSplits,
  getBarSlotWidth,
  getBarXExtent,
  getPlottedXExtent,
  keepCalendarSplitsInside,
} from '../../../../packages/ui/src/charts/RichTimeSeriesChart';

describe('RichTimeSeriesChart aligned data', () => {
  it('drops invalid x values and reorders every series with the same stable permutation', () => {
    expect(
      buildRichTimeSeriesAlignedData(
        [{ ts: '3' }, { ts: 'invalid' }, { ts: '1' }, { ts: '2' }],
        [{ key: 'a', label: 'A', values: [30, 99, 10, 20] }],
        'raw',
        false,
      ),
    ).toEqual([[1, 2, 3], [10, 20, 30]]);
  });

  const hour = 3600;
  const zigzagPoints = Array.from({ length: 9 }, (_, index) => ({ ts: 1_800_000_000 + index * hour }));
  const zigzag = [0, 100, 0, 100, 0, 100, 0, 100, 0];
  const built = (
    series: Parameters<typeof buildRichTimeSeriesAlignedData>[1],
    options?: Parameters<typeof buildRichTimeSeriesAlignedData>[4],
    points = zigzagPoints,
  ) => buildRichTimeSeriesAlignedData(points, series, '6h', true, options);

  it('smooths lines and areas but leaves bars, points and steps on their recorded values', () => {
    const [, line, area, bar, scatter, step, optedOut] = built([
      { key: 'line', label: 'Line', values: zigzag },
      { key: 'area', label: 'Area', values: zigzag, mode: 'area' },
      { key: 'bar', label: 'Bar', values: zigzag, mode: 'bar' },
      { key: 'scatter', label: 'Scatter', values: zigzag, mode: 'scatter' },
      { key: 'step', label: 'Step', values: zigzag, interpolation: 'step' },
      { key: 'raw', label: 'Raw', values: zigzag, filterable: false },
    ]);
    expect(line![4]).toBeGreaterThan(20);
    expect(line![4]).toBeLessThan(80);
    expect(area).toEqual(line);
    expect(bar).toEqual(zigzag);
    expect(scatter).toEqual(zigzag);
    expect(step).toEqual(zigzag);
    expect(optedOut).toEqual(zigzag);
  });

  it('follows the chart-level mode and step setting for series that set neither', () => {
    const series = [{ key: 'a', label: 'A', values: zigzag }];
    expect(built(series, { mode: 'bar' })[1]).toEqual(zigzag);
    expect(built(series, { stepInterpolation: true })[1]).toEqual(zigzag);
    expect(built(series, { mode: 'area' })[1]).not.toEqual(zigzag);
  });

  it('smooths in time order even when the points arrive unsorted', () => {
    const order = [3, 0, 7, 1, 8, 2, 5, 4, 6];
    const shuffled = built(
      [{ key: 'a', label: 'A', values: order.map((index) => zigzag[index]!) }],
      undefined,
      order.map((index) => zigzagPoints[index]!),
    );
    expect(shuffled).toEqual(built([{ key: 'a', label: 'A', values: zigzag }]));
  });

  it('smooths across empty slots only when the chart connects gaps', () => {
    const sparse = [0, null, 100, null, 0, null, 100, null, 0];
    const series = [{ key: 'a', label: 'A', values: sparse }];
    expect(built(series)[1]).toEqual(sparse);
    const joined = built(series, { connectGaps: true })[1] as Array<number | null>;
    expect(joined[1]).toBeNull();
    expect(joined[4]!).toBeGreaterThan(0);
  });
});

describe('getPlottedXExtent', () => {
  const series = [
    { key: 'power', label: 'Power' },
    { key: 'speed', label: 'Speed' },
    { key: 'tip', label: 'Tip', tooltipOnly: true },
  ];
  const aligned = [
    [0, 10, 20, 30, 40],
    [null, 5, 6, null, null],
    [null, null, 30, 31, null],
    [1, 1, 1, 1, 1],
  ] as never;

  it('runs from the first to the last point a drawn series has a value', () => {
    expect(getPlottedXExtent(aligned, series)).toEqual([10, 30]);
  });

  it('ignores hidden series and falls back to the whole range when nothing is drawn', () => {
    expect(getPlottedXExtent(aligned, series, new Set(['speed']))).toEqual([10, 20]);
    expect(getPlottedXExtent(aligned, series, new Set(['power', 'speed']))).toEqual([0, 40]);
  });
});

describe('RichTimeSeriesChart layout safety', () => {
  it('keeps a left gutter so y-axis labels are not clipped', async () => {
    const { container } = render(
      <RichTimeSeriesChart
        points={[
          { ts: '2024-01-01T00:00:00Z' },
          { ts: '2024-01-02T00:00:00Z' },
        ]}
        series={[{ key: 'soc', label: 'State of Charge', values: [79, 80] }]}
        yUnit="%"
        height={240}
        loading={false}
      />,
    );

    await waitFor(() => {
      expect(container.querySelector('.uplot')).toBeTruthy();
    });

    const axisNodes = Array.from(container.querySelectorAll('.u-axis'));
    const yAxisNode = axisNodes.at(-1) as HTMLElement | undefined;
    expect(yAxisNode).toBeTruthy();
    expect(yAxisNode?.style.left).not.toBe('0px');
  });
});

describe('RichTimeSeriesChart numeric precision', () => {
  it('uses enough decimals to keep adjacent tick labels distinct', () => {
    expect(getAdaptiveDecimalPrecision([111.7, 111.8, 111.9, 112.0])).toBe(1);
  });

  it('keeps trailing zeros when a decimal tick precision is required', () => {
    expect(formatChartNumber(112, 'kWh', 1)).toBe('112.0 kWh');
  });

  it('keeps whole numbers whole when precision is not needed', () => {
    expect(formatChartNumber(112, 'kWh', 0)).toBe('112 kWh');
  });
});

describe('RichTimeSeriesChart gap handling', () => {
  it('carries the last finite reading through gaps without inventing a leading value', () => {
    expect(carryForwardTooltipValues([null, 12, null, null, 15, null])).toEqual([null, 12, 12, 12, 15, 15]);
  });
});

describe('RichTimeSeriesChart zoom state', () => {
  it('only treats a changed x-range as zoomed', () => {
    expect(isZoomedXRange([0, 100], [0, 100])).toBe(false);
    expect(isZoomedXRange([20, 80], [0, 100])).toBe(true);
  });
});

describe('RichTimeSeriesChart multi-day time axes', () => {
  it('uses concise dates on the axis while retaining calendar-aligned splits', () => {
    const start = Date.parse('2024-07-17T12:00:00Z') / 1000;
    const end = Date.parse('2024-07-20T12:00:00Z') / 1000;
    const splits = getCalendarDateSplits(start, end);
    expect(formatAxisDateForSpan(start, end - start)).not.toMatch(/AM|PM|:/);
    expect(splits).toBeDefined();
    expect(new Set(splits).size).toBe(splits?.length);
  });

  it('keeps long-range calendar splits bounded and collision-safe', () => {
    const start = Date.parse('2024-01-01T00:00:00Z') / 1000;
    const end = Date.parse('2024-12-31T23:59:59Z') / 1000;
    const splits = getCalendarDateSplits(start, end);

    expect(splits).toBeDefined();
    expect(splits?.length).toBeLessThanOrEqual(7);
    expect(splits?.every((split, index) => index === 0 || split > splits[index - 1]!)).toBe(true);
  });

  it('reduces calendar ticks to two when a dual-axis mobile plot is narrow', () => {
    expect(getResponsiveCalendarTickMaximum(170)).toBe(2);
    expect(getResponsiveCalendarTickMaximum(700)).toBe(7);

    const start = Date.parse('2026-08-18T00:00:00Z') / 1000;
    const end = Date.parse('2026-08-29T00:00:00Z') / 1000;
    expect(getCalendarDateSplits(start, end, getResponsiveCalendarTickMaximum(170))).toHaveLength(2);
  });

  it('formats zoomed dates from the visible scale instead of the full data span', () => {
    const first = Date.parse('2026-08-18T00:00:00Z') / 1000;
    const second = Date.parse('2026-08-20T00:00:00Z') / 1000;
    const labels = formatAxisDateValuesForScale(
      [first, second],
      first,
      second,
      365 * 86400
    );

    expect(labels).toHaveLength(2);
    expect(new Set(labels).size).toBe(2);
    expect(labels.every((label) => label.includes('Aug'))).toBe(true);
  });
});

describe('RichTimeSeriesChart axis dates', () => {
  const day = 86400;
  const dec15 = Date.parse('2026-12-15T07:00:00Z') / 1000;

  it('labels a multi-day axis without the year, so the last tick fits at the plot edge', () => {
    const label = formatAxisDateForSpan(dec15, 30 * day);
    expect(label).toBe('Dec 15');
    expect(label).not.toMatch(/2026/);
  });

  it('labels a long axis by month and year, not by a day that reads as a year', () => {
    const label = formatAxisDateForSpan(Date.parse('2027-02-01T07:00:00Z') / 1000, 365 * day);
    expect(label).toBe('Feb 2027');
  });

  it('can force date labels on a one-day window, where times would otherwise show', () => {
    expect(formatAxisDateValuesForScale([dec15], dec15 - day / 2, dec15 + day / 2, day)[0]).toMatch(/AM|PM|:/);
    expect(formatAxisDateValuesForScale([dec15], dec15 - day / 2, dec15 + day / 2, day, true)).toEqual(['Dec 15']);
  });
});

describe('RichTimeSeriesChart bar slots', () => {
  const day = 86400;
  const start = Date.parse('2026-12-01T07:00:00Z') / 1000;
  const days = Array.from({ length: 30 }, (_, index) => start + index * day);

  it('measures a slot by the closest two bars, and gives a lone bar one day', () => {
    expect(getBarSlotWidth([start, start + 3 * day, start + 4 * day])).toBe(day);
    expect(getBarSlotWidth([start])).toBe(day);
    expect(getBarSlotWidth([5], false)).toBe(1);
  });

  it('leaves half a slot at each end so the end bars are whole', () => {
    expect(getBarXExtent(days, day)).toEqual([start - day / 2, start + 29 * day + day / 2]);
    expect(getBarXExtent([], day)).toBeNull();
  });

  it('gives a lone bar a one-day extent, not the thousand days uPlot invents for a single point', () => {
    const [min, max] = getBarXExtent([start], getBarSlotWidth([start]))!;
    expect(max - min).toBe(day);
  });

  it('puts every tick on a bar, counting back from the newest, within the label budget', () => {
    const splits = getBarDateSplits(days, days[0]! - day / 2, days[29]! + day / 2, 7);
    expect(splits.length).toBeLessThanOrEqual(7);
    expect(splits.at(-1)).toBe(days[29]);
    expect(splits.every((split) => days.includes(split))).toBe(true);
    expect(new Set(splits).size).toBe(splits.length);
  });

  it('labels every bar when few are in view, and only the bars inside a zoomed window', () => {
    expect(getBarDateSplits(days.slice(0, 3), 0, Number.MAX_SAFE_INTEGER)).toEqual(days.slice(0, 3));
    expect(getBarDateSplits(days, days[10]! - 1, days[12]! + 1)).toEqual(days.slice(10, 13));
  });
});

describe('keepCalendarSplitsInside', () => {
  const DAY = 86400;
  const start = new Date(2026, 10, 19, 21, 0, 0).getTime() / 1000;
  const end = start + 30 * DAY;
  const width = () => 40;
  const midnight = (seconds: number) => new Date(seconds * 1000).getHours() === 0;

  it('swaps an end-of-range tick that would be cut off for the latest midnight that fits', () => {
    const first = new Date(2026, 10, 20).getTime() / 1000;
    const splits = keepCalendarSplitsInside([first, end], start, end, 260, 14, width);
    expect(splits).toHaveLength(2);
    expect(splits[0]).toBe(first);
    expect(splits[1]).toBeLessThan(end);
    expect(midnight(splits[1]!)).toBe(true);
    // Its label ends inside the chart.
    expect((end - splits[1]!) * (260 / (end - start)) + 14).toBeGreaterThanOrEqual(24);
  });

  it('leaves ticks that already fit alone, as on a wide chart', () => {
    const splits = [start + 2 * DAY, start + 12 * DAY, start + 22 * DAY];
    expect(keepCalendarSplitsInside(splits, start, end, 900, 14, width)).toEqual(splits);
  });

  it('drops a trailing tick too close to the edge when others remain', () => {
    const splits = [start + 2 * DAY, start + 15 * DAY, end - 0.1 * DAY];
    expect(keepCalendarSplitsInside(splits, start, end, 900, 14, width)).toEqual(splits.slice(0, 2));
  });
});
