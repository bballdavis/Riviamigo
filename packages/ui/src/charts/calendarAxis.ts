import { formatAppDate, formatAppDateTime, formatAppTime } from '../lib/dateTime';

/**
 * Time-axis labels and date ticks. With `calendarDays`, the x values are days
 * without a time of day, sent as UTC midnight: they are placed and named in UTC,
 * so no timezone moves them to the neighbouring date.
 */

function formatUtcDate(value: Date, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric', ...options, timeZone: 'UTC' }).format(value);
}

/** The midnight starting a moment's day, in the browser's zone or, for calendar days, in UTC. */
function atMidnight(seconds: number, calendarDays: boolean) {
  const date = new Date(seconds * 1000);
  if (calendarDays) date.setUTCHours(0, 0, 0, 0);
  else date.setHours(0, 0, 0, 0);
  return date;
}

function shiftDays(date: Date, days: number, calendarDays: boolean) {
  if (calendarDays) date.setUTCDate(date.getUTCDate() + days);
  else date.setDate(date.getDate() + days);
}

export function formatDateForSpan(seconds: number, spanSeconds: number, calendarDays = false) {
  const d = new Date(seconds * 1000);
  const formatDate = calendarDays ? formatUtcDate : formatAppDate;
  // A calendar day has no clock time, however little of the axis is in view.
  if (calendarDays && spanSeconds <= 3 * 86400) return formatDate(d, { month: 'short', day: 'numeric' });
  if (spanSeconds <= 24 * 3600) {
    // Sub-24h: time only with minutes — e.g. "9:30 PM"
    return formatAppTime(d);
  }
  if (spanSeconds <= 3 * 86400) {
    // Sub-3d: date + time with minutes — e.g. "May 9, 9:30 PM"
    return formatAppDateTime(d, { month: 'short', day: 'numeric' });
  }
  if (spanSeconds <= 90 * 86400) {
    return formatDate(d, { month: 'short', day: 'numeric' });
  }
  return formatDate(d, { month: 'short', year: '2-digit' });
}

/** Axis labels intentionally become calendar dates for multi-day views. */
export function formatAxisDateForSpan(seconds: number, spanSeconds: number, calendarDays = false) {
  if (spanSeconds <= 24 * 3600) return formatDateForSpan(seconds, spanSeconds, calendarDays);
  const d = new Date(seconds * 1000);
  const formatDate = calendarDays ? formatUtcDate : formatAppDate;
  // `formatAppDate` adds the year and the day unless told otherwise. That made
  // every multi-day tick ("Dec 15, 2026", "Feb 1, 27") wide enough to clip at
  // the plot's edge, and the long-range one read as a day of the month.
  if (spanSeconds <= 90 * 86400) return formatDate(d, { month: 'short', day: 'numeric', year: undefined });
  return formatDate(d, { month: 'short', year: 'numeric', day: undefined });
}

/** Avoid repeated date labels from uPlot's hourly automatic splits. */
export function getCalendarDateSplits(startSeconds: number, endSeconds: number, maximum = 7, calendarDays = false) {
  if (endSeconds - startSeconds <= 24 * 3600) return undefined;
  const spanDays = Math.ceil((endSeconds - startSeconds) / 86400);
  const safeMaximum = Math.max(2, Math.floor(maximum));
  const stepDays = Math.max(1, Math.ceil(spanDays / (safeMaximum - 1)));
  const cursor = atMidnight(startSeconds, calendarDays);
  if (cursor.getTime() / 1000 < startSeconds) shiftDays(cursor, 1, calendarDays);
  const splits: number[] = [];
  while (cursor.getTime() / 1000 <= endSeconds) {
    splits.push(cursor.getTime() / 1000);
    shiftDays(cursor, stepDays, calendarDays);
  }
  if (splits.length === 1 && safeMaximum >= 2 && endSeconds > splits[0]!) {
    splits.push(endSeconds);
  }
  return splits.length ? splits : undefined;
}

/**
 * Keep the last date label inside the chart. A tick label is centered on its
 * tick, so one within half a label of the right edge is cut off; that is
 * common on a phone, where only two ticks fit and the second sits at the end
 * of the range. Such a trailing tick is dropped, and when that leaves fewer
 * than two, the latest midnight whose label fits (and clears the first label)
 * takes its place. `edgeRoom` is the CSS width right of the plot.
 */
export function keepCalendarSplitsInside(
  splits: number[],
  scaleMin: number,
  scaleMax: number,
  plotWidth: number,
  edgeRoom: number,
  labelWidth: (seconds: number) => number,
  calendarDays = false,
): number[] {
  const span = scaleMax - scaleMin;
  if (!(span > 0) || !(plotWidth > 0) || splits.length === 0) return splits;
  const pxPerSecond = plotWidth / span;
  // A few pixels of margin so a label never sits flush against the card's edge.
  const fits = (seconds: number) => (scaleMax - seconds) * pxPerSecond + edgeRoom >= labelWidth(seconds) / 2 + 4;
  const kept = [...splits];
  while (kept.length > 0 && !fits(kept[kept.length - 1]!)) kept.pop();
  if (kept.length >= 2 || kept.length === 0) return kept;
  const first = kept[0]!;
  const cursor = atMidnight(scaleMax, calendarDays);
  while (cursor.getTime() / 1000 > first) {
    const candidate = cursor.getTime() / 1000;
    const gap = (candidate - first) * pxPerSecond;
    if (gap < (labelWidth(first) + labelWidth(candidate)) / 2 + 8) break;
    if (fits(candidate)) return [first, candidate];
    shiftDays(cursor, -1, calendarDays);
  }
  return kept;
}

export function formatAxisDateValuesForScale(
  values: number[],
  scaleMin: number | undefined,
  scaleMax: number | undefined,
  fallbackSpan: number,
  /** Label every tick as a calendar date, even when one day or less is in view (a chart of daily bars). */
  dateOnly = false,
  calendarDays = false
) {
  const visibleSpan =
    scaleMin != null &&
    scaleMax != null &&
    Number.isFinite(scaleMin) &&
    Number.isFinite(scaleMax) &&
    scaleMax > scaleMin
      ? scaleMax - scaleMin
      : fallbackSpan;
  const labelSpan = dateOnly ? Math.max(visibleSpan, 24 * 3600 + 1) : visibleSpan;
  return values.map((value) => formatAxisDateForSpan(value, labelSpan, calendarDays));
}
