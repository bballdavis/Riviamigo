import { describe, expect, it, onTestFinished } from 'vitest';
import { setAppTimezone } from '@riviamigo/ui/lib/dateTime';
import { followsDateRange, seriesToDailyDeltas, seriesToDailyTotals, seriesToRangeTotals } from '../../../../packages/dashboards/src/editor/dailyDelta';

describe('daily sensor sprite preparation', () => {
  it('sums raw event rows per day for trip-style totals', () => {
    expect(seriesToDailyTotals([
      { ts: '2026-07-01T08:00:00Z', value: 1 },
      { ts: '2026-07-01T17:00:00Z', value: 1 },
      { ts: '2026-07-02T08:00:00Z', value: 1 },
    ], 0)).toEqual([
      { ts: '2026-07-01T00:00:00.000Z', value: 2 },
      { ts: '2026-07-02T00:00:00.000Z', value: 1 },
    ]);
  });

  it('keeps cumulative readings on delta semantics', () => {
    expect(seriesToDailyDeltas([
      { ts: '2026-07-01T08:00:00Z', value: 100 },
      { ts: '2026-07-02T08:00:00Z', value: 112 },
    ], 0)).toEqual([
      { ts: '2026-07-01T08:00:00Z', value: 0 },
      { ts: '2026-07-02T08:00:00Z', value: 12 },
    ]);
  });
});

describe('daily graph over the selected range', () => {
  const series = [
    { ts: '2026-07-03T08:00:00Z', value: 10 },
    { ts: '2026-07-03T17:00:00Z', value: 5 },
    { ts: '2026-07-06T09:00:00Z', value: 7 },
  ];

  it('keeps every day of the range, empty ones too', () => {
    const bars = seriesToRangeTotals(series, '2026-07-01T00:00:00Z', '2026-07-08T23:59:59Z');

    expect(bars.map((bar) => bar.value)).toEqual([0, 0, 15, 0, 0, 7, 0, 0]);
    expect(bars[0]!.ts).toBe('2026-07-01T00:00:00.000Z');
    expect(bars.at(-1)!.ts).toBe('2026-07-08T00:00:00.000Z');
  });

  it('follows the app timezone for which day a reading is on', () => {
    setAppTimezone('America/Chicago');
    onTestFinished(() => setAppTimezone('UTC'));

    const bars = seriesToRangeTotals(
      [{ ts: '2026-07-03T02:00:00Z', value: 4 }],
      '2026-07-01T05:00:00.000Z',
      '2026-07-04T04:59:59.999Z',
    );

    expect(bars.map((bar) => bar.value)).toEqual([0, 4, 0]);
  });

  it('puts several days in a bar over a long range and keeps the total', () => {
    const bars = seriesToRangeTotals(series, '2025-07-09T00:00:00Z', '2026-07-08T23:59:59Z');

    expect(bars).toHaveLength(53);
    expect(bars.reduce((total, bar) => total + bar.value, 0)).toBe(22);
    // Bars are counted back from the last day, so the newest covers a full week.
    expect(bars.at(-1)).toEqual({ ts: '2026-07-02T00:00:00.000Z', value: 22 });
  });

  it('starts a lifetime graph at the first reading', () => {
    const bars = seriesToRangeTotals(series, null, '2026-07-06T23:00:00Z');

    expect(bars.map((bar) => bar.value)).toEqual([15, 0, 0, 7]);
  });

  it('has no bars without readings', () => {
    expect(seriesToRangeTotals([], '2026-07-01T00:00:00Z', '2026-07-08T00:00:00Z')).toEqual([]);
  });

  it('applies only to totals over the range left at the usual 30 days', () => {
    expect(followsDateRange('total_miles', 'range', 30)).toBe(true);
    expect(followsDateRange('total_miles', 'range', 14)).toBe(false);
    expect(followsDateRange('total_miles', 'lifetime', 30)).toBe(false);
    expect(followsDateRange('odometer_miles', 'range', 30)).toBe(false);
  });
});
