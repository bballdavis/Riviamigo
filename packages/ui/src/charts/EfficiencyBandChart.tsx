import * as React from 'react';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  CHART_BAR_STYLE,
  CHART_COLORS,
  CHART_X_AXIS_DEFAULTS,
  TICK_STYLE,
  TOOLTIP_CURSOR_STYLE,
} from './ChartProvider';
import { ChartSkeleton } from '../primitives/Skeleton';
import { formatSmartNumber } from '../lib/utils';

// The bars only give the line context, so they sit back behind it.
const DISTANCE_BAR_OPACITY = 0.45;

/** One band of a grouped efficiency chart, already in display units. */
export interface EfficiencyBandDatum {
  /** Short axis label, such as `10–20` or `80+`. */
  label: string;
  /** Distance driven in the band. Zero for an empty band. */
  distance: number;
  /** Distance-weighted efficiency; null for an empty band, which draws a gap. */
  efficiency: number | null;
  trips: number;
  /** Average speed, for bands that are not speeds themselves. Shown only with a `speedUnit`. */
  speed?: number | null;
}

export interface EfficiencyBandChartProps {
  data: EfficiencyBandDatum[];
  height?: number;
  loading?: boolean;
  emptyTitle?: string | undefined;
  /** What the bands measure and its unit, such as `Avg speed (mph)`. */
  bandTitle: string;
  /** Band unit appended to the tooltip heading, such as `mph`. Empty when the labels carry it. */
  bandUnit: string;
  distanceUnit: string;
  efficiencyUnit: string;
  /** Adds each band's average speed to the tooltip. */
  speedUnit?: string | undefined;
  /** Decimals for an efficiency below 100. */
  efficiencyDecimals?: number;
  /** Definition-driven colors. Omitted keeps the muted bars and accent line. */
  distanceColor?: string | undefined;
  efficiencyColor?: string | undefined;
}

const AXIS_WIDTH = 44;
const MARGIN = { top: 8, right: 4, left: 4, bottom: 0 } as const;

function formatDistance(value: number, unit: string) {
  return `${formatSmartNumber(value, value >= 100 ? 0 : 1)} ${unit}`;
}

function formatEfficiency(value: number, unit: string, decimals: number) {
  return `${formatSmartNumber(value, Math.abs(value) >= 100 ? 0 : decimals)} ${unit}`;
}

function bandHeading(band: EfficiencyBandDatum, unit: string) {
  return unit ? `${band.label} ${unit}` : band.label;
}

function formatAxis(value: number) {
  if (Math.abs(value) >= 1000) return `${formatSmartNumber(value / 1000, 1)}k`;
  return formatSmartNumber(value, Math.abs(value) >= 10 ? 0 : 1);
}

const EFFICIENCY_TICK_INTERVALS = 5;

/**
 * Right-axis ticks one label can tell apart. `formatAxis` prints one decimal
 * below 10 and none above, so the step never drops under what it can show and
 * a narrow range cannot repeat a label (1.1, 1.1, 1.2, ...).
 */
export function efficiencyAxisTicks(values: ReadonlyArray<number | null>): number[] {
  const readings = values.filter((value): value is number => value != null && Number.isFinite(value));
  if (readings.length === 0) return [];
  const min = Math.min(...readings);
  const max = Math.max(...readings);
  // Tenths as integers while labels have a decimal, so steps stay exact.
  const scale = max >= 10 ? 1 : 10;
  const low = min * scale;
  const high = max * scale;
  const rough = Math.max(1, (high - low) / EFFICIENCY_TICK_INTERVALS);
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((factor) => factor * magnitude).find((candidate) => candidate >= rough) ?? rough;
  const epsilon = 1e-9;
  let first = Math.floor(low / step + epsilon);
  let last = Math.ceil(high / step - epsilon);
  if (first === last) {
    first = Math.max(0, first - 1);
    last += 1;
  }
  return Array.from({ length: last - first + 1 }, (_, index) => ((first + index) * step) / scale);
}

/**
 * Distance driven per band as bars, with distance-weighted efficiency as a
 * line on the right axis. Empty bands keep their slot: a zero bar and a gap in
 * the line, never a zero efficiency.
 */
export function EfficiencyBandChart({
  data,
  height = 280,
  loading = false,
  emptyTitle = 'No trips with efficiency readings for this period',
  bandTitle,
  bandUnit,
  distanceUnit,
  efficiencyUnit,
  speedUnit,
  efficiencyDecimals = 2,
  distanceColor = CHART_COLORS.muted,
  efficiencyColor = CHART_COLORS.accent,
}: EfficiencyBandChartProps) {
  if (loading) {
    return (
      <div data-chart-renderer="efficiency-band-combo">
        <ChartSkeleton height={height} />
      </div>
    );
  }

  if (!data.some((band) => band.trips > 0)) {
    return (
      <div
        data-chart-renderer="efficiency-band-combo"
        className="flex items-center justify-center rounded-lg border border-dashed border-border px-4 text-center text-xs text-fg-tertiary"
        style={{ height }}
      >
        {emptyTitle}
      </div>
    );
  }

  const plotHeight = Math.max(120, height - 48);
  const efficiencyTicks = efficiencyAxisTicks(data.map((band) => band.efficiency));
  const summary = data
    .filter((band) => band.trips > 0)
    .map((band) => `${bandHeading(band, bandUnit)}: ${band.efficiency != null ? formatEfficiency(band.efficiency, efficiencyUnit, efficiencyDecimals) : 'no reading'}, ${formatDistance(band.distance, distanceUnit)}, ${band.trips} ${band.trips === 1 ? 'trip' : 'trips'}`)
    .join('; ');

  return (
    <div data-chart-renderer="efficiency-band-combo" className="flex h-full min-w-0 flex-col" style={{ maxHeight: height }}>
      <div className="mb-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-fg-secondary">
        <span className="flex items-center gap-1.5">
          <span aria-hidden="true" className="h-2.5 w-2.5 rounded-[3px]" style={{ backgroundColor: distanceColor, opacity: DISTANCE_BAR_OPACITY }} />
          Distance ({distanceUnit})
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden="true" className="h-0.5 w-3 rounded-full" style={{ backgroundColor: efficiencyColor }} />
          Efficiency ({efficiencyUnit})
        </span>
      </div>
      <div className="min-h-0 flex-1" role="img" aria-label={`${bandTitle}. ${summary}`}>
        <ResponsiveContainer width="100%" height={plotHeight}>
          <ComposedChart data={data} margin={MARGIN} barCategoryGap="18%">
            <CartesianGrid stroke={CHART_COLORS.grid} strokeDasharray="3 3" vertical={false} />
            <XAxis
              dataKey="label"
              {...CHART_X_AXIS_DEFAULTS}
              minTickGap={8}
              tick={TICK_STYLE}
              tickLine={false}
              axisLine={false}
            />
            <YAxis
              yAxisId="distance"
              width={AXIS_WIDTH}
              tick={TICK_STYLE}
              tickLine={false}
              axisLine={false}
              tickFormatter={formatAxis}
              allowDecimals={false}
            />
            <YAxis
              yAxisId="efficiency"
              orientation="right"
              width={AXIS_WIDTH}
              domain={[efficiencyTicks[0] ?? 'auto', efficiencyTicks.at(-1) ?? 'auto']}
              ticks={efficiencyTicks}
              interval={0}
              tick={{ ...TICK_STYLE, fill: efficiencyColor }}
              tickLine={false}
              axisLine={false}
              tickFormatter={formatAxis}
            />
            <Tooltip
              cursor={TOOLTIP_CURSOR_STYLE}
              content={(props) => (
                <BandTooltip
                  {...(props as unknown as BandTooltipProps)}
                  bandUnit={bandUnit}
                  distanceUnit={distanceUnit}
                  efficiencyUnit={efficiencyUnit}
                  speedUnit={speedUnit}
                  efficiencyDecimals={efficiencyDecimals}
                  distanceColor={distanceColor}
                  efficiencyColor={efficiencyColor}
                />
              )}
            />
            <Bar
              yAxisId="distance"
              dataKey="distance"
              name="Distance"
              fill={distanceColor}
              fillOpacity={DISTANCE_BAR_OPACITY}
              radius={[CHART_BAR_STYLE.radius, CHART_BAR_STYLE.radius, 0, 0]}
              maxBarSize={CHART_BAR_STYLE.maxWidth}
              isAnimationActive={false}
            />
            <Line
              yAxisId="efficiency"
              dataKey="efficiency"
              name="Efficiency"
              type="linear"
              stroke={efficiencyColor}
              strokeWidth={2}
              dot={{ r: 3.5, fill: efficiencyColor, stroke: efficiencyColor }}
              activeDot={{ r: 5 }}
              connectNulls={false}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-1 text-center text-[11px] text-fg-tertiary">{bandTitle}</p>
    </div>
  );
}

interface BandTooltipProps {
  active?: boolean;
  payload?: Array<{ payload?: EfficiencyBandDatum }>;
  bandUnit: string;
  distanceUnit: string;
  efficiencyUnit: string;
  speedUnit: string | undefined;
  efficiencyDecimals: number;
  distanceColor: string;
  efficiencyColor: string;
}

function BandTooltip({
  active,
  payload,
  bandUnit,
  distanceUnit,
  efficiencyUnit,
  speedUnit,
  efficiencyDecimals,
  distanceColor,
  efficiencyColor,
}: BandTooltipProps) {
  const band = payload?.[0]?.payload;
  if (!active || !band) return null;
  return (
    <div className="min-w-[160px] rounded-xl border border-border bg-bg-elevated/95 px-3 py-2.5 text-xs shadow-lg backdrop-blur-md">
      <p className="mb-1.5 font-medium text-fg-tertiary">{bandHeading(band, bandUnit)}</p>
      <TooltipRow color={efficiencyColor} label="Efficiency" value={band.efficiency != null ? formatEfficiency(band.efficiency, efficiencyUnit, efficiencyDecimals) : 'No trips'} />
      <TooltipRow color={distanceColor} label="Distance" value={formatDistance(band.distance, distanceUnit)} />
      {speedUnit && band.speed != null ? (
        <div className="flex items-center justify-between gap-4 py-0.5">
          <span className="text-fg-secondary">Avg speed</span>
          <span className="font-mono font-medium tabular-nums text-fg">{formatSmartNumber(band.speed, 1)} {speedUnit}</span>
        </div>
      ) : null}
      <div className="mt-1 flex items-center justify-between gap-4 border-t border-border pb-0.5 pt-2">
        <span className="text-fg-secondary">Trips</span>
        <span className="font-mono font-medium tabular-nums text-fg-secondary">{band.trips}</span>
      </div>
    </div>
  );
}

function TooltipRow({ color, label, value }: { color: string; label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-4 py-0.5">
      <span className="flex items-center gap-1.5">
        <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />
        <span className="text-fg-secondary">{label}</span>
      </span>
      <span className="font-mono font-medium tabular-nums text-fg">{value}</span>
    </div>
  );
}
