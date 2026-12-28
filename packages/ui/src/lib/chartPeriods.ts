/**
 * Calendar periods for charts that add days up. Days are the API's local
 * calendar dates (`YYYY-MM-DD`, already in the app timezone), so all of this
 * is plain date arithmetic with no timezone of its own.
 */
export const CHART_PERIODS = ['day', 'week', 'month'] as const;
export type ChartPeriod = (typeof CHART_PERIODS)[number];

/** The first days of the first and last bar a chart is zoomed to. */
export interface ChartZoom {
  from: string;
  to: string;
}

const DAY_MS = 86_400_000;

function toDate(day: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return match ? new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))) : null;
}

function toDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** The first day of the period a day falls in. Weeks start on Sunday, like the date picker's calendar. */
export function periodStart(day: string, period: ChartPeriod): string {
  const date = toDate(day);
  if (!date) return day;
  if (period === 'week') return toDay(new Date(date.getTime() - date.getUTCDay() * DAY_MS));
  if (period === 'month') return `${day.slice(0, 7)}-01`;
  return day;
}

/** The first day of the period after the one starting on `start`. */
export function nextPeriodStart(start: string, period: ChartPeriod): string {
  const date = toDate(start)!;
  if (period === 'month') return toDay(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)));
  return toDay(new Date(date.getTime() + (period === 'week' ? 7 : 1) * DAY_MS));
}

export interface PeriodGroup<T> {
  /** First day of the period, `YYYY-MM-DD`. */
  start: string;
  items: T[];
}

/**
 * Items grouped by period, oldest first. Every period between the first and
 * the last is there, empty ones included, so a quiet stretch reads as a gap.
 */
export function groupByPeriod<T extends { day_local: string }>(
  items: readonly T[],
  period: ChartPeriod,
): PeriodGroup<T>[] {
  const byStart = new Map<string, T[]>();
  for (const item of items) {
    if (!toDate(item.day_local)) continue;
    const start = periodStart(item.day_local, period);
    const group = byStart.get(start);
    if (group) group.push(item);
    else byStart.set(start, [item]);
  }
  const starts = [...byStart.keys()].sort();
  const last = starts.at(-1);
  const groups: PeriodGroup<T>[] = [];
  for (let start = starts[0]; start !== undefined && last !== undefined && start <= last; start = nextPeriodStart(start, period)) {
    groups.push({ start, items: byStart.get(start) ?? [] });
  }
  return groups;
}

function format(date: Date, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat(undefined, { ...options, timeZone: 'UTC' }).format(date);
}

/** Axis label: `Jun 14`, or `Jun` for a month, which names its year when the chart spans more than one. */
export function periodAxisLabel(start: string, period: ChartPeriod, spansYears = false): string {
  const date = toDate(start);
  if (!date) return start;
  if (period === 'month') {
    const month = format(date, { month: 'short' });
    // Browsers disagree on a two-digit year, and "Jun 26" reads as a day.
    return spansYears ? `${month} \u2019${start.slice(2, 4)}` : month;
  }
  return format(date, { month: 'short', day: 'numeric' });
}

/** Tooltip heading: the full date, the week's first and last day, or the month and year. */
export function periodLabel(start: string, period: ChartPeriod): string {
  const date = toDate(start);
  if (!date) return start;
  if (period === 'month') return format(date, { month: 'long', year: 'numeric' });
  if (period === 'week') {
    const end = new Date(date.getTime() + 6 * DAY_MS);
    return `${format(date, { month: 'short', day: 'numeric' })} – ${format(end, { dateStyle: 'medium' })}`;
  }
  return format(date, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}
