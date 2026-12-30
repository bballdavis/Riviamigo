import * as React from 'react';
import type { ChartColorDefinition, ChartSeriesDefinition, PhantomDrainPeriod } from '@riviamigo/types';
import { CHART_COLORS, getChartColor, resolveChartColor, RichTimeSeriesChart } from '@riviamigo/ui/charts';
import { useDocumentTheme, useThemeRevision } from '@riviamigo/ui/hooks';
import type { ChartZoom } from '@riviamigo/ui/lib/chartPeriods';
import { appDayOf } from '../table/chartBarFilter';
import { formatRgba, mixRgba, parseRgba } from '@riviamigo/ui/lib/color';
import { formatPercent } from '@riviamigo/ui/lib/utils';
import {
  formatAppDate,
  formatAppTime,
  getAppTimezone,
  shiftAppCalendarDays,
  startOfAppDay,
} from '@riviamigo/ui/lib/dateTime';

// Two alternating cool hues: the Parked Energy breakdown on the same page uses
// the accent, amber and green for vehicle systems, so the session bars must
// not read as those systems, and neighbouring parks in a bar always differ.
export const PHANTOM_DRAIN_DEFAULT_PARK_COLORS = [CHART_COLORS.violet, CHART_COLORS.sky] as const;

/**
 * The second park color when only the first was chosen: the same hue pulled
 * lighter on a dark theme and darker on a light one, so neighbouring parks in
 * a bar stay distinguishable without introducing a second hue.
 */
export function phantomDrainParkShade(color: string, isDark: boolean) {
  const parsed = parseRgba(color);
  if (!parsed) {
    return `color-mix(in srgb, ${color} 60%, ${isDark ? 'white' : 'black'})`;
  }
  const target = isDark ? { r: 255, g: 255, b: 255, a: parsed.a } : { r: 0, g: 0, b: 0, a: parsed.a };
  return formatRgba(mixRgba(parsed, target, isDark ? 0.4 : 0.3));
}

/**
 * The park colors the stored chart definition sets. The default accent token
 * is the first curve's unedited value, so it means the established violet; an
 * absent second color means the established sky or a shade of the first.
 */
export function configuredPhantomDrainParkColors(
  series: Pick<ChartSeriesDefinition, 'color' | 'alternateColor'> | undefined,
  isDark: boolean
): { primary?: string; secondary?: string } {
  const concrete = (color: ChartColorDefinition) =>
    color.mode === 'token' ? getChartColor(color.token) : isDark ? color.dark : color.light;
  const color = series?.color;
  const primary =
    color && !(color.mode === 'token' && color.token === 'accent') ? concrete(color) : undefined;
  const secondary = series?.alternateColor ? concrete(series.alternateColor) : undefined;
  return {
    ...(primary ? { primary } : {}),
    ...(secondary ? { secondary } : {}),
  };
}

/**
 * The two colors parked periods alternate through. Unset colors keep the
 * established violet and sky; a lone first color is paired with a shade of
 * itself rather than drawing every park in one solid bar.
 */
export function resolvePhantomDrainParkColors({
  primary,
  secondary,
  isDark = false,
  resolve = (value: string) => value,
}: {
  primary?: string | undefined;
  secondary?: string | undefined;
  isDark?: boolean;
  resolve?: (color: string) => string;
}): readonly [string, string] {
  const [defaultPrimary, defaultSecondary] = PHANTOM_DRAIN_DEFAULT_PARK_COLORS;
  if (!primary && !secondary) return [defaultPrimary, defaultSecondary];
  if (!primary) return [defaultPrimary, secondary!];
  return [primary, secondary ?? phantomDrainParkShade(resolve(primary), isDark)];
}

export const PHANTOM_DRAIN_AXIS_UNIT = '%';

interface PhantomDrainDailySession {
  socLost: number;
  parkedHours: number;
  drainRate: number;
  startedAt: string;
  /** Which park this is, e.g. "Parked 9:55 PM–Dec 14, 7:10 AM". */
  label: string;
}

/**
 * Names a park by its time range. An end that falls on another day than the
 * bar carries its date, so a park split at midnight says where it continues.
 */
export function parkedPeriodLabel(start: Date, end: Date, segmentStart: Date, segmentEnd: Date) {
  const fromEarlierDay = segmentStart > start;
  const intoLaterDay = segmentEnd < end;
  const startText = fromEarlierDay
    ? `${formatAppDate(start, { year: undefined })}, ${formatAppTime(start)}`
    : formatAppTime(start);
  const endText = intoLaterDay
    ? `${formatAppDate(end, { year: undefined })}, ${formatAppTime(end)}`
    : formatAppTime(end);
  return `Parked ${startText}–${endText}`;
}

export interface PhantomDrainDailyPoint {
  ts: string;
  drainRate: number;
  socLost: number;
  parkedHours: number;
  periodCount: number;
  sessions: PhantomDrainDailySession[];
}

export interface PhantomDrainChartProps {
  periods: PhantomDrainPeriod[];
  loading?: boolean;
  height?: number;
  emptyTitle?: string | undefined;
  yRange?: [number, number] | undefined;
  interactionMode?: 'standard' | 'touch-explore' | undefined;
  /** The days zoomed to. With `onDayZoom`, a drag picks whole days and its owner keeps them. */
  dayZoom?: ChartZoom | null | undefined;
  onDayZoom?: ((zoom: ChartZoom | null) => void) | undefined;
  /** Optional definition-driven color of the first park. Omitted preserves the established violet. */
  seriesColor?: string | undefined;
  /** Optional definition-driven color of the second park. Omitted preserves sky, or a shade of `seriesColor`. */
  alternateColor?: string | undefined;
}

function isFiniteNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function buildPhantomDrainDailySeries(
  periods: PhantomDrainPeriod[]
): PhantomDrainDailyPoint[] {
  const byDay = new Map<string, PhantomDrainDailyPoint>();

  for (const period of periods) {
    if (period.validation_status !== 'validated') continue;
    const start = period.period_start ? new Date(period.period_start) : null;
    const end = period.period_end ? new Date(period.period_end) : null;
    const socLost = period.soc_lost_pct;
    if (
      !start ||
      !end ||
      !Number.isFinite(start.getTime()) ||
      !Number.isFinite(end.getTime()) ||
      !isFiniteNumber(socLost) ||
      end <= start
    ) {
      continue;
    }

    const totalMilliseconds = end.getTime() - start.getTime();
    let cursor = new Date(start);
    while (cursor < end) {
      // Days are the app time zone's, like the tooltip's date and the session
      // labels, not the browser's.
      const dayStart = startOfAppDay(cursor);
      const nextDay = startOfAppDay(shiftAppCalendarDays(dayStart, 1));
      const segmentEnd = nextDay < end ? nextDay : end;
      const segmentMilliseconds = segmentEnd.getTime() - cursor.getTime();
      if (segmentMilliseconds <= 0) break;

      const key = dayStart.toISOString();
      const segmentHours = segmentMilliseconds / (60 * 60 * 1000);
      const segmentLoss = socLost * (segmentMilliseconds / totalMilliseconds);
      const current = byDay.get(key) ?? {
        ts: key,
        drainRate: 0,
        socLost: 0,
        parkedHours: 0,
        periodCount: 0,
        sessions: [],
      };

      current.socLost += segmentLoss;
      current.parkedHours += segmentHours;
      current.periodCount += 1;
      current.sessions.push({
        socLost: segmentLoss,
        parkedHours: segmentHours,
        drainRate: segmentHours > 0 ? segmentLoss / segmentHours : 0,
        startedAt: period.period_start ?? cursor.toISOString(),
        label: parkedPeriodLabel(start, end, cursor, segmentEnd),
      });
      byDay.set(key, current);
      cursor = segmentEnd;
    }
  }

  return [...byDay.values()]
    .map((point) => ({
      ...point,
      drainRate: point.parkedHours > 0 ? point.socLost / point.parkedHours : 0,
    }))
    .filter((point) => Number.isFinite(point.drainRate))
    .sort((a, b) => a.ts.localeCompare(b.ts))
    .map((point) => ({
      ...point,
      sessions: point.sessions.sort((left, right) => left.startedAt.localeCompare(right.startedAt)),
    }));
}

function withDailyHeadroom(maximum: number) {
  if (!Number.isFinite(maximum) || maximum <= 0) return 1;
  const padded = maximum * 1.25;
  const magnitude = 10 ** Math.floor(Math.log10(padded));
  return Math.ceil(padded / magnitude) * magnitude;
}
export function PhantomDrainChart({
  periods,
  loading = false,
  height = 280,
  emptyTitle = 'No phantom drain data for this period',
  yRange,
  interactionMode = 'standard',
  dayZoom,
  onDayZoom,
  seriesColor,
  alternateColor,
}: PhantomDrainChartProps) {
  const isDark = useDocumentTheme();
  const themeRevision = useThemeRevision();
  const parkColors = React.useMemo(
    () =>
      resolvePhantomDrainParkColors({
        primary: seriesColor,
        secondary: alternateColor,
        isDark,
        resolve: (color) => resolveChartColor(color),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a palette change re-resolves the CSS variables
    [seriesColor, alternateColor, isDark, themeRevision]
  );
  // Days and park labels are in the app time zone, which can load or change
  // after the periods do.
  const appTimezone = getAppTimezone();
  const data = React.useMemo(
    () => buildPhantomDrainDailySeries(periods),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- appTimezone is read inside the build
    [periods, appTimezone]
  );
  const barZoom = React.useMemo<[number, number] | null>(() => {
    if (!dayZoom) return null;
    const bars = data.filter(({ ts }) => {
      const day = appDayOf(ts);
      return day != null && day >= dayZoom.from && day <= dayZoom.to;
    });
    if (bars.length === 0) return null;
    return [Date.parse(bars[0]!.ts) / 1000, Date.parse(bars[bars.length - 1]!.ts) / 1000];
  }, [data, dayZoom]);
  const onBarZoom = React.useMemo(
    () => onDayZoom && ((bars: readonly [number, number] | null) => {
      const from = bars && appDayOf(bars[0] * 1000);
      const to = bars && appDayOf(bars[1] * 1000);
      onDayZoom(from && to ? { from, to } : null);
    }),
    [onDayZoom]
  );
  const dailyYRange = React.useMemo<[number, number] | undefined>(() => {
    if (yRange) return yRange;
    const maximum = Math.max(0, ...data.map((point) => point.socLost));
    return maximum > 0 ? [0, withDailyHeadroom(maximum)] : undefined;
  }, [data, yRange]);
  const sessionCount = React.useMemo(
    () => Math.max(0, ...data.map((point) => point.sessions.length)),
    [data]
  );
  const sessionSeries = Array.from({ length: sessionCount }, (_, sessionIndex) => ({
    key: `phantom-drain-session-${sessionIndex}`,
    label: `Parked period ${sessionIndex + 1}`,
    // Each day's sessions are different parks; name each by its time range.
    tooltipLabels: data.map((point) => point.sessions[sessionIndex]?.label ?? null),
    color: parkColors[sessionIndex % parkColors.length]!,
    values: data.map((point) => point.sessions[sessionIndex]?.socLost ?? null),
    mode: 'bar' as const,
    stackId: 'phantom-drain-day',
    showInLegend: false,
    tooltipFormatter: (value: number | null | undefined) =>
      value == null ? '-' : formatPercent(value, 2),
  }));
  return (
    <RichTimeSeriesChart
      rendererId="phantom-drain"
      points={data.map((point) => ({ ts: point.ts }))}
      series={[
        ...sessionSeries,
        {
          key: 'phantom-drain-rate',
          label: 'Daily average rate',
          values: data.map((point) => point.drainRate),
          tooltipOnly: true,
          tooltipFormatter: (value) => (value == null ? '-' : `${formatPercent(value, 2)} / h`),
        },
        {
          key: 'phantom-drain-hours',
          label: 'Parked time',
          values: data.map((point) => point.parkedHours),
          tooltipOnly: true,
          tooltipFormatter: (value) => (value == null ? '-' : `${value.toFixed(1)} h`),
        },
        {
          key: 'phantom-drain-periods',
          label: 'Parked periods',
          values: data.map((point) => point.periodCount),
          tooltipOnly: true,
          tooltipFormatter: (value) => (value == null ? '-' : String(Math.round(value))),
        },
      ]}
      loading={loading}
      emptyTitle={emptyTitle}
      height={height}
      // The axis carries only the percent sign. The chart's title says what is
      // measured, and the stored definition's longer unit ("% SoC lost")
      // crowded every tick.
      yUnit={PHANTOM_DRAIN_AXIS_UNIT}
      {...(dailyYRange ? { yRange: dailyYRange } : {})}
      mode="bar"
      barZoom={barZoom}
      onBarZoom={onBarZoom}
      interactionMode={interactionMode}
    />
  );
}
