import * as React from 'react';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  LabelList,
  Line,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { CHART_BAR_STYLE, CHART_COLORS, TICK_STYLE, TOOLTIP_CURSOR_STYLE } from './ChartProvider';
import { measureChartText } from './chartLabelLayout';
import { BAR_CATEGORY_GAP, FALLBACK_WIDTH, MIN_PLOT_HEIGHT, TICK_COUNT } from './periodBarLayout';
import { PeriodBarShape, type PeriodBarDatum, type PeriodBarSegment, type PeriodBarShapeProps } from './periodBarShape';
import { PeriodTooltip } from './PeriodTooltip';
import type { PeriodBarLayout } from './usePeriodBarLayout';
import type { PeriodZoom } from './usePeriodZoom';
import type { ChartPeriod } from '../lib/chartPeriods';

const PINNED_TOOLTIP_WIDTH = 480;

/** The drawing inside `PeriodBarChart`: axes, bars, their totals, and the tooltip. */
export function PeriodBarPlot({ visible, segments, period, layout, zoom, axisLabel, formatAxis, height, yRange }: {
  visible: PeriodBarDatum[];
  segments: PeriodBarSegment[];
  period: ChartPeriod;
  layout: PeriodBarLayout;
  zoom: PeriodZoom;
  axisLabel: string;
  formatAxis: (value: number) => string;
  height: number;
  yRange?: [number, number] | undefined;
}) {
  const { width, axisLabels, widestLabels } = layout;
  // Memoized for the same reason as the layout: a new one remounts the bars.
  const barElements = React.useMemo(
    () =>
      segments.map((segment) => (
        <Bar
          key={segment.key}
          // A path, not a function, so the bar data is not rebuilt each render.
          dataKey={`values.${segment.key}`}
          name={segment.label}
          stackId="period"
          fill={segment.color}
          fillOpacity={CHART_BAR_STYLE.fillOpacity}
          maxBarSize={CHART_BAR_STYLE.maxWidth}
          isAnimationActive={false}
          shape={(props: unknown) => <PeriodBarShape {...(props as PeriodBarShapeProps)} segment={segment} segments={segments} />}
        />
      )),
    [segments],
  );
  const renderPeriodTick = React.useCallback(
    (props: { x?: number | string; y?: number | string; payload?: { value?: string } }) => {
      const index = visible.findIndex((datum) => datum.start === props.payload?.value);
      // Labels wider than their bar would run off the edge at either end.
      const half = measureChartText(widestLabels[index] ?? '') / 2 + 1;
      const x = Math.max(half, Math.min(width - half, Number(props.x)));
      return (
        <text x={x} y={props.y} textAnchor="middle" {...TICK_STYLE}>
          <tspan x={x} dy="0.9em">{axisLabels[index]}</tspan>
          {visible[index]?.caption ? (
            <tspan x={x} dy="1.25em" fill="var(--rm-text-tertiary)" fontWeight={500} data-testid="period-caption">
              {visible[index].caption}
            </tspan>
          ) : null}
        </text>
      );
    },
    [axisLabels, visible, widestLabels, width],
  );
  const valueAxisLabel = React.useMemo(
    () => ({ value: axisLabel, angle: -90, position: 'insideLeft' as const, style: { ...TICK_STYLE, textAnchor: 'middle' as const } }),
    [axisLabel],
  );
  // On a phone a tooltip with several columns needs the whole width, the axis included.
  const pinTooltip = width < PINNED_TOOLTIP_WIDTH && visible.some((datum) => (datum.tooltip.columns?.length ?? 0) > 2);

  return (
    <ResponsiveContainer
      width="100%"
      height="100%"
      minHeight={MIN_PLOT_HEIGHT}
      initialDimension={{ width: FALLBACK_WIDTH, height: Math.max(MIN_PLOT_HEIGHT, height) }}
    >
      <ComposedChart
        data={visible}
        margin={layout.margin}
        barCategoryGap={`${BAR_CATEGORY_GAP * 100}%`}
        onMouseDown={(state) => {
          if (typeof state?.activeLabel === 'string') zoom.startDrag(state.activeLabel);
        }}
        onMouseMove={(state) => {
          if (typeof state?.activeLabel === 'string') zoom.moveDrag(state.activeLabel);
        }}
        onMouseUp={zoom.finishDrag}
        onMouseLeave={zoom.cancelDrag}
      >
        <CartesianGrid stroke={CHART_COLORS.grid} strokeDasharray="3 3" vertical={false} />
        <XAxis
          dataKey="start"
          ticks={layout.ticks}
          interval={0}
          height={layout.xAxisHeight}
          tick={renderPeriodTick}
          tickLine={false}
          axisLine={false}
        />
        <YAxis
          width={layout.axisWidth}
          tickCount={TICK_COUNT}
          domain={yRange ?? [0, 'auto']}
          allowDataOverflow={yRange != null}
          tick={TICK_STYLE}
          tickLine={false}
          axisLine={false}
          tickFormatter={formatAxis}
          label={valueAxisLabel}
        />
        <Tooltip
          cursor={TOOLTIP_CURSOR_STYLE}
          {...(pinTooltip ? { position: { x: 0 } } : {})}
          content={(props) => {
            const datum = (props.payload?.[0]?.payload ?? undefined) as PeriodBarDatum | undefined;
            return props.active && datum ? <PeriodTooltip datum={datum} period={period} /> : null;
          }}
        />
        {barElements}
        <Line dataKey="total" stroke="none" dot={false} activeDot={false} isAnimationActive={false} legendType="none">
          <LabelList
            dataKey="totalLabel"
            content={(props) => {
              const index = props.index ?? -1;
              if (!layout.totalLabelIndices.has(index)) return null;
              return (
                <text
                  data-testid="period-total-label"
                  x={Number(props.x)}
                  y={Math.max(12, Number(props.y) - 7)}
                  textAnchor="middle"
                  {...TICK_STYLE}
                  fontWeight={700}
                >
                  {visible[index]?.totalLabel}
                </text>
              );
            }}
          />
        </Line>
        {zoom.span ? (
          <ReferenceArea x1={zoom.span.from} x2={zoom.span.to} fill="var(--rm-accent)" fillOpacity={0.14} stroke="var(--rm-accent)" strokeDasharray="4 4" />
        ) : null}
      </ComposedChart>
    </ResponsiveContainer>
  );
}
