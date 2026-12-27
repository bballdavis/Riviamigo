import * as React from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Cell,
} from 'recharts';
import { ChartTooltip } from './ChartTooltip';
import { CHART_BAR_STYLE, CHART_COLORS, CHART_MARGINS, resolveChartColor, TICK_STYLE, TOOLTIP_CURSOR_STYLE } from './ChartProvider';
import { measureChartLabels } from './chartLabelLayout';
import { formatDuration } from '../lib/utils';
import { useDocumentPalette } from '../hooks/useDocumentPalette';
import { useDocumentTheme } from '../hooks/useDocumentTheme';
import { useThemeRevision } from '../lib/themeRuntime';
import { resolveDisplayUnit } from '../lib/unitConversion';

function blendColor(fromColor: string, toColor: string, ratio: number) {
  const t = Math.max(0, Math.min(1, ratio));
  return `color-mix(in oklab, ${fromColor} ${(1 - t) * 100}%, ${toColor} ${t * 100}%)`;
}

const Y_AXIS_WIDTH = 56;
/** Room between bars for one slanted label. Narrower than this, fewer labels show and they lie flat. */
const SLANTED_LABEL_PX = 24;
/** Clear space between two flat labels. */
const FLAT_LABEL_GAP_PX = 12;
const MAX_TIME_INTERVALS = 5;
const TIME_STEPS_SECONDS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10_800, 21_600, 43_200];

/** Ticks from zero to past the longest bar, in steps people count time in. */
export function speedHistogramTimeTicks(maxSeconds: number): number[] {
  const longest = Number.isFinite(maxSeconds) && maxSeconds > 0 ? maxSeconds : 1;
  const step = TIME_STEPS_SECONDS.find((candidate) => longest / candidate <= MAX_TIME_INTERVALS)
    ?? Math.ceil(longest / MAX_TIME_INTERVALS / 86_400) * 86_400;
  return Array.from({ length: Math.ceil(longest / step) + 1 }, (_, index) => index * step);
}

/** Every second, third or fourth speed label, whatever fits a chart this wide, or null when every bar has room for its own. */
export function speedHistogramLabels(labels: string[], chartWidth: number): string[] | null {
  const plotWidth = chartWidth - Y_AXIS_WIDTH - CHART_MARGINS.withYAxis.left - CHART_MARGINS.withYAxis.right;
  // The width is 0 until the chart has been measured.
  if (chartWidth <= 0 || labels.length === 0 || plotWidth / labels.length >= SLANTED_LABEL_PX) return null;
  const slot = Math.max(1, plotWidth / labels.length);
  const every = Math.ceil((Math.max(...measureChartLabels(labels).map(({ width }) => width)) + FLAT_LABEL_GAP_PX) / slot);
  return labels.filter((_, index) => index % every === 0);
}

export interface SpeedHistogramBin {
  label: string;
  min: number;
  max: number;
  count: number;
  duration_seconds: number;
  sample_elapsed_s: number | null;
}

export interface SpeedHistogramChartProps {
  bins: SpeedHistogramBin[];
  loading?: boolean;
  height?: number;
  activeBinLabel?: string | null;
}

export function SpeedHistogramChart({
  bins,
  loading = false,
  height = 280,
  activeBinLabel = null,
}: SpeedHistogramChartProps) {
  const palette = useDocumentPalette();
  const isDark = useDocumentTheme();
  const themeRevision = useThemeRevision();
  const successColor = React.useMemo(() => resolveChartColor(CHART_COLORS.success), [isDark, palette, themeRevision]);
  const accentColor = React.useMemo(() => resolveChartColor(CHART_COLORS.accent), [isDark, palette, themeRevision]);

  const [chartWidth, setChartWidth] = React.useState(0);
  // The same arrays until the bins or width change, so hovering a bar does not redraw them all.
  const xLabels = React.useMemo(() => speedHistogramLabels(bins.map((bin) => bin.label), chartWidth), [bins, chartWidth]);
  const timeTicks = React.useMemo(() => speedHistogramTimeTicks(Math.max(0, ...bins.map((bin) => bin.duration_seconds))), [bins]);

  if (loading) {
    return (
      <div className="flex items-center justify-center rounded-lg border border-border bg-bg-elevated text-sm text-fg-tertiary" style={{ height }}>
        Loading speed histogram...
      </div>
    );
  }

  if (bins.length === 0) {
    return (
      <div className="flex items-center justify-center rounded-lg border border-border bg-bg-elevated text-sm text-fg-tertiary" style={{ height }}>
        No speed data for this trip.
      </div>
    );
  }

  const maxDuration = Math.max(...bins.map((bin) => bin.duration_seconds));
  const minDuration = Math.min(...bins.map((bin) => bin.duration_seconds));
  const durationRange = Math.max(1, maxDuration - minDuration);

  return (
    <ResponsiveContainer width="100%" height={height} onResize={setChartWidth}>
      <BarChart
        data={bins}
        margin={CHART_MARGINS.withYAxis}
      >
        <CartesianGrid strokeDasharray="3 3" stroke={CHART_COLORS.grid} vertical={false} />
        <XAxis
          dataKey="label"
          tick={TICK_STYLE}
          tickLine={false}
          axisLine={false}
          interval={0}
          {...(xLabels ? { ticks: xLabels, height: 24 } : { angle: -30, textAnchor: 'end' as const, height: 48 })}
        />
        <YAxis
          tick={TICK_STYLE}
          tickLine={false}
          axisLine={false}
          allowDecimals={false}
          width={Y_AXIS_WIDTH}
          ticks={timeTicks}
          domain={[0, timeTicks.at(-1) ?? 0]}
          interval={0}
          tickFormatter={formatHistogramDuration}
        />
        <Tooltip
          content={<ChartTooltip
            formatter={(value) => [formatHistogramDuration(Number(value)), 'Time']}
            labelFormatter={(value) => `${String(value)} ${resolveDisplayUnit('mph').unit}`}
          />}
          cursor={TOOLTIP_CURSOR_STYLE}
        />
        <Bar dataKey="duration_seconds" radius={[CHART_BAR_STYLE.radius, CHART_BAR_STYLE.radius, 0, 0]}>
          {bins.map((bin) => {
            const intensity = (bin.duration_seconds - minDuration) / durationRange;
            const fill = blendColor(successColor, accentColor, intensity);
            return (
              <Cell
                key={bin.label}
                fill={fill}
                fillOpacity={bin.label === activeBinLabel ? CHART_BAR_STYLE.activeOpacity : CHART_BAR_STYLE.fillOpacity}
              />
            );
          })}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

function formatHistogramDuration(seconds: number) {
  if (!Number.isFinite(seconds)) return '-';
  const whole = Math.round(seconds);
  if (whole < 60) return `${whole}s`;
  // Whole minutes alone would call 90 seconds "2m".
  if (whole < 600 && whole % 60 > 0) return `${Math.floor(whole / 60)}m ${whole % 60}s`;
  return formatDuration(Math.round(whole / 60));
}
