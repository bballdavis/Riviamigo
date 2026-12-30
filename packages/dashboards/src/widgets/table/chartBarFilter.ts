import { appDatePartsToDate, getAppDateParts } from '@riviamigo/ui/lib/dateTime';
import { nextPeriodStart, periodAxisLabel, periodLabel, periodStart, type ChartPeriod, type ChartZoom } from '@riviamigo/ui/lib/chartPeriods';

/**
 * Chart bars that narrow the list below them: Trip History and Trip Map, or
 * Charging Sessions. Only those read it: the page's date range, cards and chart
 * keep `ctx.from`/`ctx.to`. Days are `YYYY-MM-DD` in the app timezone.
 */
export interface ChartBarFilter {
  period: ChartPeriod;
  /** First day of the bar picked, which may be one of those zoomed to. */
  picked: string | null;
  /** First days of the first and last bar dragged across. */
  zoom: ChartZoom | null;
}

/** Picks a bar, or lets go of the one that is picked. A zoom stays. */
export function togglePickedBar(filter: ChartBarFilter | null | undefined, period: ChartPeriod, start: string): ChartBarFilter | null {
  const zoom = filter?.period === period ? filter.zoom : null;
  const picked = filter?.period === period && filter.picked === start ? null : start;
  return picked || zoom ? { period, picked, zoom } : null;
}

/** The first days of the first and last bar the list is narrowed to. */
function filterSpan({ picked, zoom }: ChartBarFilter): [string, string] | null {
  if (picked) return [picked, picked];
  return zoom ? [zoom.from, zoom.to] : null;
}

/** Changes whenever the list is narrowed to something else. */
export function chartBarFilterKey(filter: ChartBarFilter | null | undefined): string {
  return filter ? [filter.period, ...filterSpan(filter) ?? []].join(':') : '';
}

/** The first instant of a `YYYY-MM-DD` day in the app timezone. */
function appDayStart(day: string): Date {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  return appDatePartsToDate({ year, month, day: date, hour: 0, minute: 0, second: 0 });
}

/**
 * The page's range cut down to the filter. The list endpoints count a trip or
 * session by when it started, with both ends included, as the charts do.
 */
export function chartBarFilterRange(
  filter: ChartBarFilter | null | undefined,
  from: string | null,
  to: string | null,
): { from: string | null; to: string | null } {
  const span = filter && filterSpan(filter);
  if (!span) return { from, to };
  const start = appDayStart(span[0]);
  const end = appDayStart(nextPeriodStart(span[1], filter.period));
  return {
    from: from && Date.parse(from) > start.getTime() ? from : start.toISOString(),
    // Start times have microseconds, which a Date cannot hold.
    to: to && Date.parse(to) < end.getTime()
      ? to
      : new Date(end.getTime() - 1).toISOString().replace(/Z$/, '999Z'),
  };
}

/** The `YYYY-MM-DD` day a moment falls on in the app timezone. */
export function appDayOf(value: string | number): string | null {
  const parts = getAppDateParts(value);
  if (!parts) return null;
  return [String(parts.year).padStart(4, '0'), ...[parts.month, parts.day].map((part) => String(part).padStart(2, '0'))].join('-');
}

/**
 * Whether a span of time touches the days a list is narrowed to. A park that
 * runs past midnight has a piece in each day's bar, so it belongs to both.
 */
export function overlapsBarFilter(filter: ChartBarFilter | null | undefined, start: string | null | undefined, end: string | null | undefined): boolean {
  const span = filter && filterSpan(filter);
  if (!span) return true;
  const from = appDayStart(span[0]).getTime();
  const to = appDayStart(nextPeriodStart(span[1], filter.period)).getTime();
  return start != null && end != null && Date.parse(start) < to && Date.parse(end) > from;
}

/** The first day of each period the trips started in, in the app timezone. */
export function tripPeriodStarts(startedAt: ReadonlyArray<string | undefined>, period: ChartPeriod): string[] {
  const starts = startedAt.flatMap((value) => {
    const day = value ? appDayOf(value) : null;
    return day ? [periodStart(day, period)] : [];
  });
  return [...new Set(starts)];
}

/** `Dec 19`, `Week of Dec 14`, `December 2026`, or `Dec 14 to Dec 17`; other years are named. */
export function chartBarFilterLabel(filter: ChartBarFilter, today = new Date()): string {
  const { period } = filter;
  const [first, last] = filterSpan(filter) ?? ['', ''];
  const day = (start: string) => {
    const year = start.slice(0, 4);
    return `${periodAxisLabel(start, 'day')}${year === String(today.getFullYear()) ? '' : `, ${year}`}`;
  };
  if (first === last) {
    if (period === 'month') return periodLabel(first, period);
    return period === 'week' ? `Week of ${day(first)}` : day(first);
  }
  if (period === 'month') return `${periodLabel(first, period)} to ${periodLabel(last, period)}`;
  return `${day(first)} to ${day(period === 'week' ? lastDayOfWeek(last) : last)}`;
}

function lastDayOfWeek(start: string): string {
  const date = new Date(`${start}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 6);
  return date.toISOString().slice(0, 10);
}
