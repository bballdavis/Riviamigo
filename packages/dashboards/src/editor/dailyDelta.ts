import { getAppDateParts } from '@riviamigo/ui/lib/dateTime';

/** "Show last N days" on a card nobody has changed. */
export const DEFAULT_WINDOW_DAYS = 30;

/** Past this many days, neighbouring days share a bar so the bars stay readable. */
const MAX_RANGE_BARS = 60;

const DAY_MS = 86_400_000;

export interface SeriesPoint {
  ts?: string;
  value: number | null | undefined;
}

export interface DailyDeltaPoint {
  ts: string;
  value: number;
}

export function seriesToDailyTotals(series: SeriesPoint[], windowDays: number): DailyDeltaPoint[] {
  const finite = series.filter(
    (point): point is { ts: string; value: number } =>
      typeof point.value === 'number' &&
      Number.isFinite(point.value) &&
      typeof point.ts === 'string' &&
      point.ts.length > 0
  );
  if (finite.length === 0) return [];

  const totalsByDay = new Map<string, number>();
  for (const point of finite) {
    const date = new Date(point.ts);
    if (Number.isNaN(date.getTime())) continue;
    const key = dayKey(date);
    totalsByDay.set(key, (totalsByDay.get(key) ?? 0) + point.value);
  }
  if (totalsByDay.size === 0) return [];

  const sortedKeys = Array.from(totalsByDay.keys()).sort();
  const totals = sortedKeys.map((key) => ({
    ts: `${key}T00:00:00.000Z`,
    value: totalsByDay.get(key)!,
  }));
  return padDailyWindow(totals, windowDays);
}

/** Metrics with one reading per event, so a day's bar is the sum of its readings. */
export function isEventTotalMetric(metric: string) {
  return metric === 'total_miles'
    || metric === 'total_trips'
    || metric === 'energy_charged'
    || metric === 'total_cost';
}

/**
 * Whether a daily graph covers the page's date range, as the number above it
 * does. A card whose number is not a total over the range, or with its own
 * "Show last N days", keeps its fixed number of days.
 */
export function followsDateRange(metric: string, timeframeScope: string, windowDays: number) {
  return isEventTotalMetric(metric) && timeframeScope === 'range' && windowDays === DEFAULT_WINDOW_DAYS;
}

/** A calendar day in the app's timezone, counted from 1970. A bare date is already one. */
function appDayNumber(value: string): number | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return Date.parse(value) / DAY_MS;
  const parts = getAppDateParts(value);
  return parts ? Date.UTC(parts.year, parts.month - 1, parts.day) / DAY_MS : null;
}

/**
 * Daily totals from the first to the last day of the range, with empty days
 * kept. Without a start (Lifetime) the graph begins at the first reading.
 */
export function seriesToRangeTotals(
  series: SeriesPoint[],
  from: string | null,
  to: string | null,
): DailyDeltaPoint[] {
  const readings = series.flatMap((point) => {
    const day = point.ts && Number.isFinite(point.value) ? appDayNumber(point.ts) : null;
    return day == null ? [] : [{ day, value: point.value as number }];
  });
  if (readings.length === 0) return [];

  const end = appDayNumber(to ?? new Date().toISOString());
  const start = from ? appDayNumber(from) : readings.reduce((first, { day }) => Math.min(first, day), Infinity);
  if (start == null || end == null || end < start) return [];

  const days = end - start + 1;
  const daysPerBar = Math.ceil(days / MAX_RANGE_BARS);
  const bars = Math.ceil(days / daysPerBar);
  // Bars are counted back from the last day, so only the oldest can be short.
  const totals = new Array<number>(bars).fill(0);
  for (const { day, value } of readings) {
    if (day < start || day > end) continue;
    totals[bars - 1 - Math.floor((end - day) / daysPerBar)]! += value;
  }
  return totals.map((value, index) => ({
    ts: new Date(Math.max(start, end - (bars - index) * daysPerBar + 1) * DAY_MS).toISOString(),
    value,
  }));
}

function dayKey(date: Date) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function startOfUtcDay(date: Date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

export function seriesToDailyDeltas(series: SeriesPoint[], windowDays: number): DailyDeltaPoint[] {
  const finite = series.filter(
    (point): point is { ts: string; value: number } =>
      typeof point.value === 'number' &&
      Number.isFinite(point.value) &&
      typeof point.ts === 'string' &&
      point.ts.length > 0
  );
  if (finite.length === 0) return [];

  finite.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));

  const lastByDay = new Map<string, { ts: string; value: number }>();
  for (const point of finite) {
    const date = new Date(point.ts);
    if (Number.isNaN(date.getTime())) continue;
    lastByDay.set(dayKey(date), point);
  }
  if (lastByDay.size === 0) return [];

  const sortedKeys = Array.from(lastByDay.keys()).sort();
  const deltas: DailyDeltaPoint[] = [];
  let previous: number | null = null;
  for (const key of sortedKeys) {
    const last = lastByDay.get(key)!;
    if (previous == null) {
      deltas.push({ ts: last.ts, value: 0 });
    } else {
      const delta = last.value - previous;
      deltas.push({ ts: last.ts, value: delta > 0 ? delta : 0 });
    }
    previous = last.value;
  }

  return padDailyWindow(deltas, windowDays);
}

function padDailyWindow(points: DailyDeltaPoint[], windowDays: number): DailyDeltaPoint[] {
  if (windowDays <= 0 || points.length === 0) return points;

  const lastDate = startOfUtcDay(new Date(points[points.length - 1]!.ts));
  const cutoff = new Date(lastDate.getTime() - (windowDays - 1) * DAY_MS);
  const filtered = points.filter((point) => {
    const d = new Date(point.ts);
    return Number.isFinite(d.getTime()) && d.getTime() >= cutoff.getTime();
  });

  const byKey = new Map(filtered.map((point) => [dayKey(new Date(point.ts)), point]));
  const padded: DailyDeltaPoint[] = [];
  for (let i = 0; i < windowDays; i += 1) {
    const cursor = new Date(cutoff.getTime() + i * DAY_MS);
    const key = dayKey(cursor);
    padded.push(byKey.get(key) ?? { ts: cursor.toISOString(), value: 0 });
  }
  return padded;
}
