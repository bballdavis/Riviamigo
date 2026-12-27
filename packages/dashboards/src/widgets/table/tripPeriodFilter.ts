import { appDatePartsToDate, getAppDateParts } from '@riviamigo/ui/lib/dateTime';
import { nextPeriodStart, periodAxisLabel, periodLabel, periodStart, type ChartPeriod } from '@riviamigo/ui/lib/chartPeriods';

/**
 * A Daily Driving bar picked to narrow Trip History and Trip Map. Only those
 * two read it: the page's date range, cards and chart keep `ctx.from`/`ctx.to`.
 */
export interface TripPeriodSelection {
  period: ChartPeriod;
  /** First day of the period, `YYYY-MM-DD` in the app timezone. */
  start: string;
}

/** The first instant of a `YYYY-MM-DD` day in the app timezone. */
function appDayStart(day: string): Date {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  return appDatePartsToDate({ year, month, day: date, hour: 0, minute: 0, second: 0 });
}

/**
 * The page's range cut down to the picked period. The trip endpoints count a
 * trip by when it started, with both ends included, as the chart does.
 */
export function tripPeriodRange(
  selection: TripPeriodSelection | null | undefined,
  from: string | null,
  to: string | null,
): { from: string | null; to: string | null } {
  if (!selection) return { from, to };
  const start = appDayStart(selection.start);
  const end = appDayStart(nextPeriodStart(selection.start, selection.period));
  return {
    from: from && Date.parse(from) > start.getTime() ? from : start.toISOString(),
    // Trip times have microseconds, which a Date cannot hold.
    to: to && Date.parse(to) < end.getTime()
      ? to
      : new Date(end.getTime() - 1).toISOString().replace(/Z$/, '999Z'),
  };
}

/** The first day of each period the trips started in, in the app timezone. */
export function tripPeriodStarts(startedAt: ReadonlyArray<string | undefined>, period: ChartPeriod): string[] {
  const starts = startedAt.flatMap((value) => {
    const parts = value ? getAppDateParts(value) : null;
    if (!parts) return [];
    const day = [String(parts.year).padStart(4, '0'), ...[parts.month, parts.day].map((part) => String(part).padStart(2, '0'))].join('-');
    return [periodStart(day, period)];
  });
  return [...new Set(starts)];
}

/** `Dec 19`, `Week of Dec 14`, or `December 2026`; other years are named. */
export function tripPeriodLabel({ period, start }: TripPeriodSelection, today = new Date()): string {
  if (period === 'month') return periodLabel(start, period);
  const year = start.slice(0, 4);
  const day = `${periodAxisLabel(start, 'day')}${year === String(today.getFullYear()) ? '' : `, ${year}`}`;
  return period === 'week' ? `Week of ${day}` : day;
}
