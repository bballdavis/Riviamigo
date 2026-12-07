import React from 'react';
import { CHART_COLORS, type CurveSmoothness, type RichSeries } from '@riviamigo/ui/charts';
import type { ChargeCurvePoint, ChargeSessionReadings } from '@riviamigo/types';
import { buildChargeSessionTrace, chargeTraceReadingLabel } from './chargeSessionTrace';
import { UnitAwareRichTimeSeriesChart as RichTimeSeriesChart } from './UnitAwareRichTimeSeriesChart';

/** About one drawn reading per this many pixels of chart width. */
const PIXELS_PER_READING = 6;

function useMeasuredWidth<T extends HTMLElement>() {
  const ref = React.useRef<T | null>(null);
  const [width, setWidth] = React.useState(720);
  React.useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width;
      if (next && Number.isFinite(next)) setWidth(Math.round(next));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

const TICK_STEPS_MINUTES = [5, 10, 15, 30, 60, 120, 180, 360];

/** Pixels each time label needs, so phone-width charts get fewer ticks. */
const PIXELS_PER_TICK = 90;

/** Time ticks on whole steps of 5 minutes to 6 hours, as many as the width fits. */
function timeSplits(xs: number[], width: number) {
  if (xs.length < 2) return undefined;
  const start = xs[0]! / 1000;
  const end = xs[xs.length - 1]! / 1000;
  const spanMinutes = (end - start) / 60;
  const maxTicks = Math.min(8, Math.max(2, Math.floor(width / PIXELS_PER_TICK)));
  const stepMinutes =
    TICK_STEPS_MINUTES.find((step) => spanMinutes / step <= maxTicks) ??
    TICK_STEPS_MINUTES[TICK_STEPS_MINUTES.length - 1]!;
  const step = stepMinutes * 60;
  const splits: number[] = [];
  for (let tick = Math.ceil(start / step) * step; tick <= end; tick += step) splits.push(tick);
  return splits.length >= 2 ? splits : undefined;
}

function formatKw(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} kW`;
}

function formatPercent(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(1)}%`;
}

/**
 * The selected session's charging trace: power readings as points, the
 * trend through them, and battery level on the right axis.
 */
export function ChargeSessionTraceChart({
  curve,
  readings,
  loading,
  height,
  startedAt,
  showReadings,
  smoothness,
  emptyTitle,
  yRange,
  yRightRange,
  interactionMode,
  onResolvedAxisRanges,
}: {
  curve: ChargeCurvePoint[];
  readings: ChargeSessionReadings | null | undefined;
  loading: boolean;
  height: number;
  startedAt: string | null;
  showReadings: boolean;
  smoothness: CurveSmoothness;
  emptyTitle: string;
  yRange?: [number, number];
  yRightRange?: [number, number];
  interactionMode: 'standard' | 'touch-explore';
  onResolvedAxisRanges?: (ranges: { y?: [number, number]; y2?: [number, number] }) => void;
}) {
  const { ref, width } = useMeasuredWidth<HTMLDivElement>();
  const displayPoints = Math.max(40, Math.floor(width / PIXELS_PER_READING));
  const trace = React.useMemo(
    () => buildChargeSessionTrace({ curve, readings, startedAt, displayPoints }),
    [curve, readings, startedAt, displayPoints]
  );
  const estimated = trace.kind === 'estimated';
  const hasPower = trace.trend.some((value) => value != null);

  const series: RichSeries[] = [
    {
      key: 'battery',
      label: 'Battery',
      color: CHART_COLORS.sky,
      values: trace.battery,
      mode: 'line',
      yScale: 'y2',
      strokeWidth: 1.5,
      filterable: false,
      tooltipFormatter: formatPercent,
    },
    {
      key: 'readings',
      label: chargeTraceReadingLabel(trace.kind),
      color: estimated ? CHART_COLORS.amber : CHART_COLORS.accent,
      values: trace.readings,
      mode: 'scatter',
      pointSize: estimated ? 5 : 6,
      pointFillOpacity: estimated ? 0.5 : 0.4,
      filterable: false,
      smoothable: false,
      // Hidden readings still report their value on hover.
      tooltipOnly: !showReadings,
      tooltipFormatter: (value) => (value == null ? 'no reading here' : formatKw(value)),
    },
    {
      key: 'trend',
      label: 'Charge rate',
      color: CHART_COLORS.accent,
      values: trace.trend,
      mode: 'line',
      strokeWidth: 2,
      filterable: false,
      tooltipFormatter: formatKw,
    },
  ];

  return (
    <div
      ref={ref}
      className="h-full min-h-0 w-full min-w-0"
      data-testid="charge-session-trace"
      data-reading-kind={trace.kind ?? 'none'}
      data-show-readings={showReadings ? 'true' : 'false'}
    >
      <RichTimeSeriesChart
        points={trace.xs.map((t) => ({ ts: t }))}
        series={hasPower || trace.battery.some((value) => value != null) ? series : []}
        loading={loading}
        emptyTitle={emptyTitle}
        height={height}
        xTime
        yUnit="kW"
        yRightUnit="%"
        yRange={yRange ?? trace.powerRange ?? undefined}
        yRightRange={yRightRange ?? trace.batteryRange ?? [0, 100]}
        yAxisLabel="Charge rate"
        yRightAxisLabel="Battery"
        mode="line"
        xSplits={timeSplits(trace.xs, width)}
        timeFilter="raw"
        smoothness={smoothness}
        showLegend
        showGrid
        showTooltip
        connectGaps={false}
        interactionMode={interactionMode}
        {...(onResolvedAxisRanges ? { onResolvedAxisRanges } : {})}
      />
    </div>
  );
}
