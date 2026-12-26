import * as React from 'react';
import { RotateCcw } from 'lucide-react';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  getNiceTickValues,
  LabelList,
  Line,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  CHART_BAR_STYLE,
  CHART_COLORS,
  TICK_STYLE,
  TOOLTIP_CURSOR_STYLE,
} from './ChartProvider';
import { measureChartText, selectAdaptiveAxisLabelIndices, selectValueLabelIndices } from './chartLabelLayout';
import {
  BarSelectionContext,
  PeriodBarShape,
  type PeriodBarDatum,
  type PeriodBarSegment,
  type PeriodBarShapeProps,
  type PeriodBarTooltipRow,
} from './periodBarShape';
import { ChartSkeleton } from '../primitives/Skeleton';
import { SegmentedControl } from '../primitives/SegmentedControl';
import { CHART_PERIODS, periodAxisLabel, periodLabel, type ChartPeriod } from '../lib/chartPeriods';
import { cn, formatSmartNumber } from '../lib/utils';

export type { PeriodBarDatum, PeriodBarSegment, PeriodBarTooltipRow };

export interface PeriodBarChartProps {
  /** Renderer id, exposed for diagnostics and tests. */
  renderer: string;
  /** What the bars measure, for assistive technology. */
  label: string;
  data: PeriodBarDatum[];
  segments: PeriodBarSegment[];
  period: ChartPeriod;
  onPeriodChange: (period: ChartPeriod) => void;
  /** The picked period, drawn apart from the rest. */
  selectedStart?: string | null | undefined;
  /** First days of the periods that hold something selected elsewhere on the page. */
  markedStarts?: readonly string[] | undefined;
  /** Said after a marked bar's value by assistive technology. */
  markedLabel?: string | undefined;
  /** Makes bars clickable and keyboard-operable. Called with the period's first day. */
  onSelectPeriod?: ((start: string) => void) | undefined;
  axisLabel: string;
  formatAxis?: (value: number) => string;
  height?: number;
  loading?: boolean;
  emptyTitle?: string | undefined;
  yRange?: [number, number] | undefined;
  /** Touch exploration in the expanded viewer: a drag moves the tooltip, not the page. */
  interactionMode?: 'standard' | 'touch-explore' | undefined;
}

const PERIOD_OPTIONS = CHART_PERIODS.map((value) => ({
  value,
  label: { day: 'Day', week: 'Week', month: 'Month' }[value],
}));
const MIN_AXIS_WIDTH = 48;
// The rotated axis title, and the gap between the tick labels and the plot.
const AXIS_TITLE_ROOM = 20;
const AXIS_TICK_GAP = 8;
const BAR_CATEGORY_GAP = 0.17;
const MARGIN = { top: 22, right: 8, left: 4, bottom: 0 } as const;
/** Drawn small to leave room for the bars, but still a 44px target for a finger. */
const TOUCH_TARGET = "relative after:absolute after:-inset-y-2 after:inset-x-0 after:content-[''] sm:after:hidden";
const TICK_COUNT = 5;
const X_AXIS_HEIGHT = 24;
const X_AXIS_CAPTION_HEIGHT = 38;
/** Clear space between the period control and the bars, and what a total above a bar takes. */
const CONTROL_GAP = 6;
const TOTAL_LABEL_ROOM = 20;
const FALLBACK_CONTROL = { width: 180, height: 34 };
const FALLBACK_WIDTH = 640;
const PINNED_TOOLTIP_WIDTH = 480;
/** How far a press may travel and still be a click rather than a drag. */
const CLICK_SLOP = 8;
const formatAxisValue = (value: number) => formatSmartNumber(value, Math.abs(value) >= 10 ? 0 : 1);

/** The next round number up, about where the top tick lands. */
function roundUp(value: number) {
  if (!(value > 0)) return 0;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  return Math.ceil(value / magnitude) * magnitude;
}

/**
 * Space above the plot. The period control sits over its top right corner, so
 * the bars move down only when one there would reach up under it.
 */
export function plotTopFor({ totals, axisMax, plotHeight, slot, control }: {
  totals: readonly number[];
  axisMax: number;
  /** Height for the bars and the space above them. */
  plotHeight: number;
  slot: number;
  control: { width: number; height: number };
}) {
  const covered = Math.ceil((control.width + CONTROL_GAP + TOTAL_LABEL_ROOM) / Math.max(1, slot));
  const tallest = Math.min(axisMax, Math.max(0, ...totals.slice(-covered)));
  const needed = control.height + CONTROL_GAP + TOTAL_LABEL_ROOM;
  if (!(axisMax > 0) || tallest <= 0) return MARGIN.top;
  const share = tallest / axisMax;
  // The bar's top is at `top + (plotHeight - top) * (1 - share)`.
  return Math.round(Math.max(MARGIN.top, Math.min(needed, (needed - plotHeight * (1 - share)) / share)));
}

/** Wide enough that the tick labels stay clear of the axis title. */
function axisWidthFor(max: number, formatAxis: (value: number) => string) {
  const widest = Math.max(...[roundUp(max), max / 2].map((value) => measureChartText(formatAxis(value))));
  return Math.max(MIN_AXIS_WIDTH, Math.ceil(widest) + AXIS_TITLE_ROOM + AXIS_TICK_GAP);
}

/** Whether a label above this bar would run into a taller bar beside it. */
export function labelHitsTallerBar(totals: readonly number[], index: number, labelWidth: number, slot: number) {
  const barHalf = Math.min(CHART_BAR_STYLE.maxWidth, slot * (1 - 2 * BAR_CATEGORY_GAP)) / 2;
  const total = totals[index] ?? 0;
  for (let distance = 1; distance * slot - barHalf < labelWidth / 2; distance += 1) {
    if ((totals[index - distance] ?? 0) > total || (totals[index + distance] ?? 0) > total) return true;
  }
  return false;
}

/**
 * Totals per day, week, or month as bars, stacked when there is more than one
 * segment. The period is switched on the chart; periods with nothing in them
 * keep their place on the axis.
 */
export function PeriodBarChart({
  renderer,
  label,
  data,
  segments,
  period,
  onPeriodChange,
  selectedStart = null,
  markedStarts,
  markedLabel,
  onSelectPeriod,
  axisLabel,
  formatAxis = formatAxisValue,
  height = 280,
  loading = false,
  emptyTitle = 'No data for this period',
  yRange,
  interactionMode = 'standard',
}: PeriodBarChartProps) {
  const plotRef = React.useRef<HTMLDivElement | null>(null);
  const pressRef = React.useRef<{ x: number; zoomed: boolean } | null>(null);
  const controlRef = React.useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = React.useState(FALLBACK_WIDTH);
  const [plotSize, setPlotSize] = React.useState<{ height: number; control: { width: number; height: number } }>({
    height: Math.max(120, height),
    control: FALLBACK_CONTROL,
  });
  const [zoom, setZoom] = React.useState<{ from: string; to: string } | null>(null);
  const [drag, setDrag] = React.useState<{ from: string; to: string } | null>(null);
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
  const hasData = data.some((datum) => datum.total > 0 || datum.tooltip.rows.length > 0);
  const showPlot = !loading && hasData;

  React.useEffect(() => {
    const element = plotRef.current;
    if (!element) return undefined;
    const update = () => {
      if (element.clientWidth > 0) setWidth(element.clientWidth);
      const control = controlRef.current;
      if (!element.clientHeight || !control?.offsetWidth) return;
      const next = { height: element.clientHeight, control: { width: control.offsetWidth, height: control.offsetHeight } };
      setPlotSize((current) => (
        current.height === next.height && current.control.width === next.control.width && current.control.height === next.control.height
          ? current
          : next
      ));
    };
    update();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    if (controlRef.current) observer.observe(controlRef.current);
    return () => observer.disconnect();
  }, [showPlot]);

  // A selection names periods of one grouping and range; it means nothing in another.
  const rangeKey = `${period}:${data[0]?.start ?? ''}:${data.at(-1)?.start ?? ''}`;
  React.useEffect(() => {
    setZoom(null);
    setDrag(null);
  }, [rangeKey]);

  const visible = React.useMemo(
    () => (zoom ? data.filter((datum) => datum.start >= zoom.from && datum.start <= zoom.to) : data),
    [data, zoom],
  );
  // Recharts compares axis props by reference and remounts every bar when one
  // changes, which loses a click or focus on a bar. So they are memoized.
  const { axisLabels, widestLabels } = React.useMemo(() => {
    const spansYears = new Set(visible.map((datum) => datum.start.slice(0, 4))).size > 1;
    const labels = visible.map((datum) => periodAxisLabel(datum.start, period, spansYears));
    return {
      axisLabels: labels,
      widestLabels: visible.map((datum, index) => {
        const text = labels[index] ?? '';
        const caption = datum.caption ?? '';
        return measureChartText(caption) > measureChartText(text) ? caption : text;
      }),
    };
  }, [period, visible]);
  const totals = visible.map((datum) => datum.total);
  const axisWidth = axisWidthFor(yRange?.[1] ?? Math.max(0, ...totals), formatAxis);
  const slot = Math.max(1, (width - axisWidth - MARGIN.left - MARGIN.right) / Math.max(1, visible.length));
  const centers = visible.map((_, index) => slot * (index + 0.5));
  const tickKey = selectAdaptiveAxisLabelIndices(widestLabels, centers).join(',');
  const ticks = React.useMemo(
    () => (tickKey ? tickKey.split(',').map((index) => visible[Number(index)]!.start) : []),
    [tickKey, visible],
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
  const totalLabelIndices = new Set(
    selectValueLabelIndices(
      visible.flatMap((datum, index) => {
        if (!datum.totalLabel) return [];
        const labelWidth = measureChartText(datum.totalLabel);
        if (labelHitsTallerBar(totals, index, labelWidth, slot)) return [];
        return [{ index, value: datum.total, x: centers[index] ?? 0, y: 0, width: labelWidth }];
      }),
      3,
    ),
  );
  // On a phone a tooltip with several columns needs the whole width, the axis included.
  const pinTooltip = width < PINNED_TOOLTIP_WIDTH && visible.some((datum) => (datum.tooltip.columns?.length ?? 0) > 2);
  const hasCaptions = visible.some((datum) => datum.caption);
  const legend = segments.length > 1 ? segments : [];
  const xAxisHeight = hasCaptions ? X_AXIS_CAPTION_HEIGHT : X_AXIS_HEIGHT;
  const plotTop = plotTopFor({
    totals,
    axisMax: yRange?.[1] ?? getNiceTickValues([0, Math.max(0, ...totals)], TICK_COUNT).at(-1) ?? 0,
    plotHeight: plotSize.height - xAxisHeight,
    slot,
    control: plotSize.control,
  });
  const margin = React.useMemo(() => ({ ...MARGIN, top: plotTop }), [plotTop]);

  // A legend needs a row of its own. The period control never does: it sits in
  // the top right corner of the plot, in the same place while loading or empty.
  const legendRow = showPlot && legend.length > 0 ? (
    <div className="mb-1 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-fg-secondary">
      {legend.map((segment) => (
        <span key={segment.key} className="flex items-center gap-1.5">
          <span aria-hidden="true" className="h-2.5 w-2.5 rounded-[3px]" style={{ backgroundColor: segment.color }} />
          {segment.label}
        </span>
      ))}
    </div>
  ) : null;
  const controls = (
    <div ref={controlRef} className="absolute right-0 top-0 z-[1] flex items-center gap-2">
      {zoom ? (
        <button
          type="button"
          onClick={() => setZoom(null)}
          className={cn(
            'flex h-[34px] w-[34px] items-center justify-center rounded-lg border border-border bg-bg-surface text-fg-secondary transition-colors hover:border-border-strong hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent',
            TOUCH_TARGET,
          )}
          aria-label="Return to full chart view"
          title="Return to full chart view"
        >
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
        </button>
      ) : null}
      <SegmentedControl
        label="Group by"
        value={period}
        options={PERIOD_OPTIONS}
        onChange={onPeriodChange}
        className="h-[34px] bg-bg-surface p-[3px]"
        optionClassName={cn('min-h-0 px-2.5', TOUCH_TARGET)}
      />
    </div>
  );

  if (!showPlot) {
    return (
      <div data-chart-renderer={renderer} className="flex h-full min-w-0 flex-col" style={{ maxHeight: height }}>
        <div className="relative flex min-h-0 flex-1 flex-col">
          {controls}
          {loading ? (
            <ChartSkeleton height={Math.max(120, height)} />
          ) : (
            <div
              className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-border px-4 text-center text-xs text-fg-tertiary"
              style={{ minHeight: Math.max(120, height) }}
            >
              {emptyTitle}
            </div>
          )}
        </div>
      </div>
    );
  }

  const summary = visible
    .filter((datum) => datum.total > 0)
    .map((datum) => `${periodLabel(datum.start, period)}: ${datum.totalLabel ?? formatAxis(datum.total)}`)
    .join('; ');
  const finishDrag = () => {
    if (drag && drag.from !== drag.to) {
      const [from, to] = [drag.from, drag.to].sort() as [string, string];
      setZoom({ from, to });
      if (pressRef.current) pressRef.current.zoomed = true;
    }
    setDrag(null);
  };
  // A period's whole column takes the click, so a short bar is as easy to hit
  // on a phone as a tall one. Worked out from the pointer: a tap reaches here
  // before the chart has caught up with where it landed.
  const selectColumnAt = (event: React.MouseEvent<HTMLDivElement>) => {
    const press = pressRef.current;
    pressRef.current = null;
    if (!onSelectPeriod || press?.zoomed || (press && Math.abs(event.clientX - press.x) > CLICK_SLOP)) return;
    const left = event.currentTarget.getBoundingClientRect().left + MARGIN.left + axisWidth;
    const datum = visible[Math.floor((event.clientX - left) / slot)];
    if (datum && (datum.total > 0 || datum.tooltip.rows.length > 0)) onSelectPeriod(datum.start);
  };
  const highlighted = visible.some((datum) => datum.start === selectedStart) ? selectedStart : null;
  const marked = new Set(markedStarts?.filter((start) => visible.some((datum) => datum.start === start)));

  return (
    <div data-chart-renderer={renderer} className="flex h-full min-w-0 flex-col" style={{ maxHeight: height }}>
      {legendRow}
      <div className="relative flex min-h-[120px] flex-1 flex-col">
        {controls}
        <div
          ref={plotRef}
          className={cn('relative min-h-[120px] flex-1 select-none', onSelectPeriod && 'cursor-pointer', interactionMode === 'touch-explore' && 'touch-none')}
          role="group"
          aria-label={`${label} by ${period}. ${summary}`}
          onPointerDown={(event) => {
            pressRef.current = { x: event.clientX, zoomed: false };
          }}
          onClick={selectColumnAt}
        >
          {/* A tint behind the whole column, so a day with a very short bar is found too. */}
          {visible.map((datum, index) => (marked.has(datum.start) ? (
            <div
              key={datum.start}
              aria-hidden="true"
              data-testid="period-marker"
              className="pointer-events-none absolute rounded-t-md bg-accent/15"
              style={{ left: MARGIN.left + axisWidth + slot * index, width: slot, top: plotTop, bottom: xAxisHeight }}
            />
          ) : null))}
          <BarSelectionContext.Provider value={{ period, highlighted, marked, markedLabel, onSelectPeriod }}>
            <ResponsiveContainer width="100%" height="100%" minHeight={120} initialDimension={{ width: FALLBACK_WIDTH, height: Math.max(120, height) }}>
              <ComposedChart
                data={visible}
                margin={margin}
                barCategoryGap={`${BAR_CATEGORY_GAP * 100}%`}
                onMouseDown={(state) => {
                  const start = state?.activeLabel;
                  if (typeof start === 'string') setDrag({ from: start, to: start });
                }}
                onMouseMove={(state) => {
                  const to = state?.activeLabel;
                  if (typeof to === 'string') setDrag((current) => (current && current.to !== to ? { ...current, to } : current));
                }}
                onMouseUp={finishDrag}
                onMouseLeave={() => setDrag(null)}
              >
                <CartesianGrid stroke={CHART_COLORS.grid} strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="start"
                  ticks={ticks}
                  interval={0}
                  height={xAxisHeight}
                  tick={renderPeriodTick}
                  tickLine={false}
                  axisLine={false}
                />
                <YAxis
                  width={axisWidth}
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
                      if (!totalLabelIndices.has(index)) return null;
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
                {drag && drag.from !== drag.to ? (
                  <ReferenceArea x1={drag.from} x2={drag.to} fill="var(--rm-accent)" fillOpacity={0.14} stroke="var(--rm-accent)" strokeDasharray="4 4" />
                ) : null}
              </ComposedChart>
            </ResponsiveContainer>
          </BarSelectionContext.Provider>
        </div>
      </div>
    </div>
  );
}

/**
 * A table, so like values line up under each other: the parts first, then their
 * totals under a divider. Column headings only when a row has more than one value.
 */
function PeriodTooltip({ datum, period }: { datum: PeriodBarDatum; period: ChartPeriod }) {
  const { columns, rows, summary, detail, note } = datum.tooltip;
  const valueColumns = Math.max(1, columns?.length ?? 1);
  const hasRows = rows.length > 0 || summary.length > 0;
  return (
    <div data-testid="period-tooltip" className="min-w-[180px] rounded-xl border border-border bg-bg-elevated/95 px-2 py-2.5 min-[360px]:px-3 text-xs shadow-lg backdrop-blur-md">
      <p className="mb-1.5 font-medium text-fg-tertiary">{periodLabel(datum.start, period)}</p>
      {hasRows ? (
        <table className="w-full border-collapse whitespace-nowrap">
          {columns && rows.length > 0 ? (
            <thead>
              <tr>
                <td />
                {columns.map((column) => (
                  <th key={column} scope="col" className="pb-1 pl-1.5 min-[360px]:pl-2.5 text-right text-[11px] font-medium text-fg-tertiary sm:pl-4">{column}</th>
                ))}
              </tr>
            </thead>
          ) : null}
          <tbody className={cn(summary.length > 0 && 'after:block after:h-1 after:content-[\'\']')}>
            {rows.map((row) => <TooltipRow key={row.label} row={row} valueColumns={valueColumns} />)}
          </tbody>
          {summary.length > 0 ? (
            <tbody className={cn(rows.length > 0 && 'border-t border-border before:block before:h-1.5 before:content-[\'\']')}>
              {summary.map((row) => <TooltipRow key={row.label} row={row} valueColumns={valueColumns} />)}
            </tbody>
          ) : null}
        </table>
      ) : null}
      {/* Wraps to the table's width instead of widening the tooltip. */}
      {detail ? <p className="mt-1.5 w-0 min-w-full text-fg-secondary">{detail}</p> : null}
      {note ? <p className={cn('text-fg-tertiary', hasRows && 'mt-1.5')}>{note}</p> : null}
    </div>
  );
}

function TooltipRow({ row, valueColumns }: { row: PeriodBarTooltipRow; valueColumns: number }) {
  const cells = row.cells ?? [];
  return (
    <tr>
      <th scope="row" className="py-0.5 text-left font-normal text-fg-secondary">
        <span className="flex items-center gap-1.5">
          {row.color ? <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: row.color }} /> : null}
          {row.label}
        </span>
      </th>
      <td colSpan={valueColumns - cells.length} className="py-0.5 pl-1.5 min-[360px]:pl-2.5 text-right font-mono font-medium tabular-nums text-fg sm:pl-4">{row.value}</td>
      {cells.map((cell, index) => (
        <td key={index} className="py-0.5 pl-1.5 min-[360px]:pl-2.5 text-right font-mono tabular-nums text-fg-secondary sm:pl-4">{cell}</td>
      ))}
    </tr>
  );
}
