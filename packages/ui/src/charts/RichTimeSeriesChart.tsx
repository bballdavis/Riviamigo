import * as React from 'react';
import uPlot from 'uplot';
import { RotateCcw } from 'lucide-react';
import type { AlignedData, Options, Series } from 'uplot';
import 'uplot/dist/uPlot.min.css';
import { cn } from '../lib/utils';
import { ChartSkeleton } from '../primitives/Skeleton';
import { CHART_BAR_STYLE, CHART_COLORS, CHART_FONT, resolveChartColor } from './ChartProvider';
import { measureChartText } from './chartLabelLayout';
import { formatNumber, formatSmartNumber } from '../lib/utils';
import { formatAppDate, formatAppDateTime, formatAppTime } from '../lib/dateTime';
import { filterTimeSeriesValues, type TimeFilterWindow } from './timeFilter';
import { getStackedBarExtent, hasStackedBars, sharesBarStack } from './stackedBars';
import { DEFAULT_CURVE_SMOOTHNESS, normalizeCurveSmoothness, type CurveSmoothness } from './curveSmoothness';
import { useDocumentPalette } from '../hooks/useDocumentPalette';
import { useDocumentTheme } from '../hooks/useDocumentTheme';
import { useThemeRevision } from '../lib/themeRuntime';

const NATIVE_SPLINE_PATH = uPlot.paths.spline!();

export interface RichSeries {
  key: string;
  label: string;
  color?: string;
  values: Array<number | null>;
  mode?: 'line' | 'area' | 'bar' | 'scatter';
  /** Optional per-series path interpolation. */
  interpolation?: 'step';
  /** Marker diameter for scatter series. */
  pointSize?: number;
  /** Marker fill opacity (0–1) so dense readings stay readable under a line. */
  pointFillOpacity?: number;
  /** Stroke width for line and area series. */
  strokeWidth?: number;
  /** Dash pattern used to distinguish cycled colors in dense categorical charts. */
  dash?: number[];
  /** Include values in the hover tooltip without drawing a series or legend item. */
  tooltipOnly?: boolean;
  /** Draw the series without adding another legend item. */
  showInLegend?: boolean;
  /** Formats this series in the hover tooltip, independent of the chart axis unit. */
  tooltipFormatter?: (value: number | null | undefined) => string;
  /** Optional per-point context appended to this series' hover row. */
  tooltipDetails?: Array<string | null | undefined>;
  /**
   * Optional per-point label that replaces `label` in the hover row, for series
   * whose meaning changes from point to point. A point without one leaves this
   * series out of that point's tooltip. Labels are matched to points by index
   * after the points are sorted by time, so pass the points in time order.
   */
  tooltipLabels?: Array<string | null | undefined>;
  /** Which Y scale this series is drawn on. Default 'y' (left). Use 'y2' for a right axis. */
  yScale?: 'y' | 'y2';
  /** Keep cumulative or derived supporting series raw while filtering the primary line. */
  filterable?: boolean;
  /** Opt out supporting/derived line series from display curve shaping. */
  smoothable?: boolean;
  /** Stack bar values with other bar series carrying the same ID on the same Y axis. */
  stackId?: string;
}

/** The label of a series' hover row at point `index`, or null to leave it out. */
export function richTooltipLabel(
  item: Pick<RichSeries, 'label' | 'tooltipLabels'>,
  index: number,
): string | null {
  return (item.tooltipLabels ? item.tooltipLabels[index] : item.label) || null;
}

/**
 * The swatch color of a series' hover row. A tooltip-only row with no color of
 * its own is a summary, not a drawn series, so it gets none to be mistaken for
 * one.
 */
export function richTooltipSwatch(
  item: Pick<RichSeries, 'color' | 'tooltipOnly'>,
  seriesIndex: number,
): string | null {
  if (item.tooltipOnly && !item.color) return null;
  return item.color ?? (seriesIndex === 0 ? CHART_COLORS.accent : CHART_COLORS.emerald);
}

/** One hover-tooltip row; a summary row has no swatch color. */
interface TooltipRow {
  text: string;
  color: string | null;
}

export interface RichTimeInterval {
  id: string;
  start: string | number | Date;
  end: string | number | Date;
  label: string;
  details?: string;
  color?: string;
}

export interface RichReferenceLine {
  value: number;
  label?: string;
  color?: string;
}

export interface PackedRichTimeInterval extends RichTimeInterval {
  lane: number;
}

export interface RichTimeIntervalBandGeometry {
  bandTop: number;
  bandHeight: number;
  laneTop: number;
  laneHeight: number;
  top: number;
  height: number;
  hitTop: number;
  hitHeight: number;
}

/** Calculate the compact bottom lane used by interval overlays. */
export function getRichTimeIntervalBandGeometry(
  lane: number,
  laneCount: number,
  plotTop: number,
  plotHeight: number,
  bandRatio = 0.3,
): RichTimeIntervalBandGeometry {
  const safePlotHeight = Math.max(0, plotHeight);
  const safeLaneCount = Math.max(1, laneCount);
  const safeRatio = Math.min(0.45, Math.max(0.2, bandRatio));
  const bandHeight = safePlotHeight * safeRatio;
  const bandTop = plotTop + safePlotHeight - bandHeight;
  const laneHeight = bandHeight / safeLaneCount;
  const laneTop = bandTop + Math.min(Math.max(0, lane), safeLaneCount - 1) * laneHeight;
  const height = Math.max(4, laneHeight * 0.72);
  const top = laneTop + Math.max(0, (laneHeight - height) / 2);
  const hitHeight = Math.max(44, laneHeight);
  const hitTop = safePlotHeight < hitHeight
    ? plotTop
    : Math.min(
        plotTop + safePlotHeight - hitHeight,
        Math.max(plotTop, laneTop + (laneHeight - hitHeight) / 2),
      );
  return { bandTop, bandHeight, laneTop, laneHeight, top, height, hitTop, hitHeight };
}

/** Assign overlapping intervals to the smallest available horizontal lane. */
export function packRichTimeIntervals(intervals: RichTimeInterval[]): PackedRichTimeInterval[] {
  const laneEnds: number[] = [];
  return [...intervals]
    .map((interval, index) => ({ interval, index, start: toSeconds(interval.start), end: toSeconds(interval.end) }))
    .filter(({ start, end }) => Number.isFinite(start) && Number.isFinite(end) && end > start)
    .sort((a, b) => a.start - b.start || a.end - b.end || a.index - b.index)
    .map(({ interval, start, end }) => {
      const lane = laneEnds.findIndex((lastEnd) => lastEnd <= start);
      const resolvedLane = lane === -1 ? laneEnds.length : lane;
      laneEnds[resolvedLane] = end;
      return { ...interval, lane: resolvedLane };
    })
    .sort((a, b) => toSeconds(a.start) - toSeconds(b.start) || a.lane - b.lane);
}

export interface RichTimeSeriesChartProps {
  /** Stable production renderer identity for compatibility tests and diagnostics. */
  rendererId?: string;
  points: Array<{ ts: string | number | Date }>;
  series: RichSeries[];
  height?: number;
  loading?: boolean;
  emptyTitle?: string | undefined;
  emptyDescription?: string | undefined;
  /** Accessible/displayed titles for the chart axes. */
  xAxisLabel?: string | undefined;
  yAxisLabel?: string | undefined;
  yRightAxisLabel?: string | undefined;
  /** Display controls used by definition-driven charts. Omitted values preserve legacy behavior. */
  showLegend?: boolean | undefined;
  showGrid?: boolean | undefined;
  showTooltip?: boolean | undefined;
  showPoints?: boolean | undefined;
  yUnit?: string | undefined;
  /** Unit label for the right Y axis (only shown when any series has yScale='y2'). */
  yRightUnit?: string | undefined;
  className?: string | undefined;
  mode?: 'line' | 'area' | 'bar' | 'scatter' | undefined;
  xTime?: boolean;
  xUnit?: string | undefined;
  xValueFormatter?: ((value: number) => string) | undefined;
  /** Secondary X axis shown at the top of the chart (same scale as primary X, different label format). */
  xSecondaryFormatter?: ((value: number) => string) | undefined;
  /** Optional formatter for primary Y-axis tick labels. Tooltip formatting remains controlled by yValueFormatter. */
  yAxisValueFormatter?: ((value: number | null | undefined, unit?: string) => string) | undefined;
  /** Optional formatter for secondary Y-axis tick labels. Tooltip formatting remains controlled by yValueFormatter. */
  yRightAxisValueFormatter?: ((value: number | null | undefined, unit?: string) => string) | undefined;
  yValueFormatter?: ((value: number | null | undefined, unit?: string) => string) | undefined;
  timeFilter?: TimeFilterWindow | undefined;
  smoothness?: CurveSmoothness | undefined;
  xRange?: [number, number] | undefined;
  yRange?: [number, number] | undefined;
  yRightRange?: [number, number] | undefined;
  stepInterpolation?: boolean | undefined;
  xSplits?: number[] | undefined;
  /** Native uPlot cursor synchronization group for dense coordinated charts. */
  cursorSyncKey?: string | undefined;
  /** Receives the aligned sample index without forcing the chart to re-render. */
  onCursorIndexChange?: ((index: number | null) => void) | undefined;
  /** Receives the currently rendered numeric Y-axis ranges for settings affordances. */
  onResolvedAxisRanges?: ((ranges: { y?: [number, number]; y2?: [number, number] }) => void) | undefined;
  /** Connect line/area paths across null samples and carry the last value in tooltips. */
  connectGaps?: boolean | undefined;
  /** Enables touch-first pan and pinch exploration for a dedicated mobile chart view. */
  interactionMode?: 'standard' | 'touch-explore' | undefined;
  /** Optional time-span marks rendered as accessible, clickable secondary-axis lane bars. */
  intervals?: RichTimeInterval[] | undefined;
  onIntervalClick?: ((interval: PackedRichTimeInterval) => void) | undefined;
  /** Fraction of the plot reserved for interval lanes at the bottom. */
  intervalBandRatio?: number | undefined;
  /** Optional horizontal reference lines on the primary Y axis. */
  referenceLines?: RichReferenceLine[] | undefined;
}

export interface RichTimeSeriesAlignedDataOptions {
  /** Chart-level draw mode for series that do not set their own. */
  mode?: RichTimeSeriesChartProps['mode'];
  /** The chart joins lines across null samples, so smoothing runs across them too. */
  connectGaps?: boolean | undefined;
  /** Every line is drawn as steps, which are never smoothed. */
  stepInterpolation?: boolean | undefined;
}

/**
 * Build uPlot's aligned arrays from finite, ascending x values.
 *
 * The time filter smooths only what is drawn as a continuous line: line and
 * area series on a time axis. Bars, scatter points and stepped lines keep their
 * recorded values, as does any series marked `filterable: false`.
 */
export function buildRichTimeSeriesAlignedData(
  points: RichTimeSeriesChartProps['points'],
  series: RichSeries[],
  timeFilter: TimeFilterWindow = 'raw',
  xTime = true,
  { mode = 'line', connectGaps = false, stepInterpolation = false }: RichTimeSeriesAlignedDataOptions = {},
): AlignedData {
  const entries = points
    .map((point, index) => ({ index, x: xTime ? toSeconds(point.ts) : Number(point.ts) }))
    .filter((entry) => Number.isFinite(entry.x))
    .sort((a, b) => a.x - b.x || a.index - b.index);
  const filterTimes = xTime && timeFilter !== 'raw' ? entries.map((entry) => entry.x * 1000) : null;
  const values = series.map((item) => {
    const ordered = entries.map(({ index }) => item.values[index] ?? null);
    const drawnAs = item.mode ?? mode;
    const smoothed = filterTimes != null
      && item.filterable !== false
      && (drawnAs === 'line' || drawnAs === 'area')
      && item.interpolation !== 'step'
      && !stepInterpolation;
    return smoothed
      ? filterTimeSeriesValues(filterTimes, ordered, timeFilter, { spanGaps: connectGaps })
      : ordered;
  });
  return [entries.map((entry) => entry.x), ...values] as AlignedData;
}

export function clampExplorationRange(
  proposed: [number, number],
  bounds: [number, number],
  minimumSpan: number,
): [number, number] {
  const [boundMin, boundMax] = bounds;
  const maxSpan = boundMax - boundMin;
  if (maxSpan <= 0) return bounds;

  const span = Math.min(maxSpan, Math.max(minimumSpan, proposed[1] - proposed[0]));
  let min = proposed[0];
  let max = min + span;
  if (min < boundMin) {
    min = boundMin;
    max = min + span;
  }
  if (max > boundMax) {
    max = boundMax;
    min = max - span;
  }
  return [min, max];
}

export function isZoomedXRange(current: [number, number], full: [number, number]) {
  const tolerance = Math.max(1e-9, Math.abs(full[1] - full[0]) * 1e-6);
  return Math.abs(current[0] - full[0]) > tolerance || Math.abs(current[1] - full[1]) > tolerance;
}

/**
 * The x span where at least one drawn series has a value. Trailing points that
 * only carry hidden or tooltip-only values would otherwise leave empty space
 * at the chart's edges. Falls back to the whole x range.
 */
export function getPlottedXExtent(
  aligned: AlignedData,
  series: ReadonlyArray<Pick<RichSeries, 'key' | 'tooltipOnly'>>,
  hiddenKeys: ReadonlySet<string> = new Set(),
): [number, number] | null {
  const xs = aligned[0] as ArrayLike<number>;
  if (!xs || xs.length === 0) return null;
  const drawn = series
    .map((item, index) => ({ item, values: aligned[index + 1] as ArrayLike<number | null | undefined> | undefined }))
    .filter(({ item, values }) => values && !item.tooltipOnly && !hiddenKeys.has(item.key));
  const hasValue = (index: number) => drawn.some(({ values }) => {
    const value = values![index];
    return value != null && Number.isFinite(value);
  });
  let first = 0;
  while (first < xs.length - 1 && !hasValue(first)) first += 1;
  let last = xs.length - 1;
  while (last > first && !hasValue(last)) last -= 1;
  if (!hasValue(first)) return [xs[0]!, xs[xs.length - 1]!];
  const start = xs[first]!;
  const end = xs[last]!;
  return end > start ? [start, end] : [xs[0]!, xs[xs.length - 1]!];
}

/** `getBounds` is read on every gesture, so new data widens the explorable range without a rebuild. */
function attachTouchExploration(root: HTMLDivElement, chart: uPlot, getBounds: () => [number, number]) {
  const pointers = new Map<number, { x: number; y: number }>();
  const minimumSpan = (bounds: [number, number]) => Math.max((bounds[1] - bounds[0]) / 500, Number.EPSILON);
  let startRange: [number, number] = getBounds();
  let startPoint: { x: number; y: number } | null = null;
  let pinch: { distance: number; centerX: number; range: [number, number] } | null = null;
  let lastTapAt = 0;
  const previousTouchAction = root.style.touchAction;
  root.style.touchAction = 'none';

  const currentRange = (): [number, number] => {
    const scale = chart.scales.x;
    const bounds = getBounds();
    return [scale?.min ?? bounds[0], scale?.max ?? bounds[1]];
  };
  const reset = () => {
    const bounds = getBounds();
    chart.setScale('x', { min: bounds[0], max: bounds[1] });
  };
  const firstTwoPoints = () => Array.from(pointers.values()).slice(0, 2) as [{ x: number; y: number }, { x: number; y: number }];

  const startPinch = () => {
    if (pointers.size < 2) return;
    const [left, right] = firstTwoPoints();
    pinch = {
      distance: Math.max(1, Math.hypot(right.x - left.x, right.y - left.y)),
      centerX: (left.x + right.x) / 2,
      range: currentRange(),
    };
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType !== 'touch') return;
    const now = Date.now();
    if (pointers.size === 0 && now - lastTapAt < 300) {
      reset();
      lastTapAt = 0;
    } else if (pointers.size === 0) {
      lastTapAt = now;
    }
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    root.setPointerCapture?.(event.pointerId);
    startRange = currentRange();
    startPoint = { x: event.clientX, y: event.clientY };
    startPinch();
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const rect = root.getBoundingClientRect();
    if (rect.width <= 0) return;

    if (pointers.size >= 2) {
      if (!pinch) startPinch();
      if (!pinch) return;
      const [left, right] = firstTwoPoints();
      const distance = Math.max(1, Math.hypot(right.x - left.x, right.y - left.y));
      const nextSpan = (pinch.range[1] - pinch.range[0]) * (pinch.distance / distance);
      const focusRatio = Math.min(1, Math.max(0, (pinch.centerX - rect.left) / rect.width));
      const focus = pinch.range[0] + (pinch.range[1] - pinch.range[0]) * focusRatio;
      const bounds = getBounds();
      const nextRange = clampExplorationRange(
        [focus - nextSpan * focusRatio, focus + nextSpan * (1 - focusRatio)],
        bounds,
        minimumSpan(bounds),
      );
      chart.setScale('x', { min: nextRange[0], max: nextRange[1] });
      event.preventDefault();
      return;
    }

    if (!startPoint) return;
    const span = startRange[1] - startRange[0];
    const delta = ((event.clientX - startPoint.x) / rect.width) * span;
    const bounds = getBounds();
    const nextRange = clampExplorationRange([startRange[0] - delta, startRange[1] - delta], bounds, minimumSpan(bounds));
    chart.setScale('x', { min: nextRange[0], max: nextRange[1] });
    event.preventDefault();
  };

  const onPointerEnd = (event: PointerEvent) => {
    pointers.delete(event.pointerId);
    if (pointers.size < 2) pinch = null;
    if (pointers.size === 1) {
      const [point] = pointers.values();
      startPoint = point ?? null;
      startRange = currentRange();
    } else {
      startPoint = null;
    }
  };

  root.addEventListener('pointerdown', onPointerDown, { passive: false });
  root.addEventListener('pointermove', onPointerMove, { passive: false });
  root.addEventListener('pointerup', onPointerEnd);
  root.addEventListener('pointercancel', onPointerEnd);
  return () => {
    root.style.touchAction = previousTouchAction;
    root.removeEventListener('pointerdown', onPointerDown);
    root.removeEventListener('pointermove', onPointerMove);
    root.removeEventListener('pointerup', onPointerEnd);
    root.removeEventListener('pointercancel', onPointerEnd);
  };
}

function toSeconds(value: string | number | Date) {
  if (typeof value === 'number') return value > 10_000_000_000 ? value / 1000 : value;
  return Math.floor(new Date(value).getTime() / 1000);
}

function formatDateForSpan(seconds: number, spanSeconds: number) {
  const d = new Date(seconds * 1000);
  if (spanSeconds <= 24 * 3600) {
    // Sub-24h: time only with minutes — e.g. "9:30 PM"
    return formatAppTime(d);
  }
  if (spanSeconds <= 3 * 86400) {
    // Sub-3d: date + time with minutes — e.g. "May 9, 9:30 PM"
    return formatAppDateTime(d, { month: 'short', day: 'numeric' });
  }
  if (spanSeconds <= 90 * 86400) {
    return formatAppDate(d, { month: 'short', day: 'numeric' });
  }
  return formatAppDate(d, { month: 'short', year: '2-digit' });
}

export function getAdaptiveDecimalPrecision(values: number[], maxPrecision = 4) {
  const finiteValues = values
    .filter((value) => Number.isFinite(value))
    .map((value) => Math.abs(value) < 1e-12 ? 0 : value)
    .sort((a, b) => a - b);

  if (finiteValues.length < 2) return 0;

  let minStep = Number.POSITIVE_INFINITY;
  for (let index = 1; index < finiteValues.length; index += 1) {
    const step = Math.abs(finiteValues[index]! - finiteValues[index - 1]!);
    if (step > 1e-9 && step < minStep) {
      minStep = step;
    }
  }

  if (!Number.isFinite(minStep)) return 0;

  let precision = 0;
  let scaled = minStep;
  while (precision < maxPrecision && Math.abs(scaled - Math.round(scaled)) > 1e-6) {
    precision += 1;
    scaled *= 10;
  }

  return precision;
}

/** Axis labels intentionally become calendar dates for multi-day views. */
export function formatAxisDateForSpan(seconds: number, spanSeconds: number) {
  if (spanSeconds <= 24 * 3600) return formatDateForSpan(seconds, spanSeconds);
  const d = new Date(seconds * 1000);
  // `formatAppDate` adds the year and the day unless told otherwise. That made
  // every multi-day tick ("Dec 15, 2026", "Feb 1, 27") wide enough to clip at
  // the plot's edge, and the long-range one read as a day of the month.
  if (spanSeconds <= 90 * 86400) return formatAppDate(d, { month: 'short', day: 'numeric', year: undefined });
  return formatAppDate(d, { month: 'short', year: 'numeric', day: undefined });
}

/** A bar slot this wide or wider is a calendar day (or more), not a point in time. */
const CALENDAR_BAR_SLOT_SECONDS = 12 * 3600;

/**
 * The width of one bar's slot on the x scale: how close the nearest two bars
 * sit. A lone bar has no neighbor to measure against, so it takes a day on a
 * time axis (uPlot's own single-point guess is a thousand days) and one unit
 * on a numeric axis.
 */
export function getBarSlotWidth(xs: ArrayLike<number>, xTime = true) {
  let slot = Number.POSITIVE_INFINITY;
  for (let index = 1; index < xs.length; index += 1) {
    const gap = xs[index]! - xs[index - 1]!;
    if (gap > 0 && gap < slot) slot = gap;
  }
  return Number.isFinite(slot) ? slot : xTime ? 86400 : 1;
}

/** The x extent that leaves each end bar half a slot of room instead of clipping it in half. */
export function getBarXExtent(xs: ArrayLike<number>, slot: number): [number, number] | null {
  if (xs.length === 0) return null;
  return [xs[0]! - slot / 2, xs[xs.length - 1]! + slot / 2];
}

/** The x window and tick mode the chart derives from its data's x values. */
export interface RichTimeSeriesXLayout {
  xValues: number[];
  /** The data's x span; time labels fall back to it before a scale exists. */
  xSpan: number;
  isBarChart: boolean;
  barSlot: number;
  calendarBars: boolean;
  usesCalendarDateSplits: boolean;
  /** Every reading of a line, area or scatter chart sits at one x value. */
  lonePoint: boolean;
  barXRange: [number, number] | null;
  /** The window the x scale autoscales to; null only with an explicit `xRange` or no data. */
  autoXRange: [number, number] | null;
  /** The unzoomed window: the zoom baseline and the touch-exploration bounds. */
  fullXRange: [number, number];
}

export function getRichTimeSeriesXLayout(
  aligned: AlignedData,
  series: ReadonlyArray<Pick<RichSeries, 'key' | 'tooltipOnly' | 'mode'>>,
  options: {
    mode: NonNullable<RichTimeSeriesChartProps['mode']>;
    xTime: boolean;
    xRange?: [number, number] | undefined;
    xSplits?: number[] | undefined;
    hiddenKeys: ReadonlySet<string>;
  },
): RichTimeSeriesXLayout {
  const { mode, xTime, xRange, xSplits, hiddenKeys } = options;
  const xValues = (aligned[0] ?? []) as number[];
  const xSpan = xValues.length > 1 ? (xValues[xValues.length - 1]! - xValues[0]!) : 86400;
  const isBarChart = series.some((s) => (s.mode ?? mode) === 'bar');
  // A bar fills a slot of the x scale centered on its value. Bars a day or
  // more wide are calendar days: ticks name those days at any zoom.
  const barSlot = isBarChart ? getBarSlotWidth(xValues, xTime) : 0;
  const calendarBars = isBarChart && xTime && barSlot >= CALENDAR_BAR_SLOT_SECONDS;
  const usesCalendarDateSplits = xTime && !xSplits && !calendarBars && xSpan > 24 * 3600;
  const lonePoint = !isBarChart && xValues.length > 0 && xValues[0] === xValues[xValues.length - 1];
  // Lines run edge to edge: without an explicit range the x scale covers only
  // where a drawn series has values. Bars get half a slot at each end, so the
  // first and last are whole, and a lone bar or dated point gets its own day
  // rather than the thousand days uPlot would invent. uPlot's own range already
  // suits a lone point on a numeric axis.
  const plottedXRange = !xRange && !isBarChart && !lonePoint
    ? getPlottedXExtent(aligned, series, hiddenKeys)
    : null;
  const slottedXRange = !xRange && (isBarChart || (lonePoint && xTime))
    ? getBarXExtent(xValues, isBarChart ? barSlot : getBarSlotWidth(xValues, xTime))
    : null;
  const barXRange = isBarChart ? slottedXRange : null;
  const autoXRange = plottedXRange ?? slottedXRange;
  const fullXRange: [number, number] = xRange ?? autoXRange ?? [xValues[0]!, xValues[xValues.length - 1]!];
  return { xValues, xSpan, isBarChart, barSlot, calendarBars, usesCalendarDateSplits, lonePoint, barXRange, autoXRange, fullXRange };
}

/**
 * The parts of the x layout the built chart cannot follow through `setData`:
 * the tick mode, the scale's kind, the bar slot and the bar width band. Data
 * that only moves the x extent keeps the chart, so a hovered tooltip survives
 * a live poll.
 */
export function getRichTimeSeriesXLayoutKey(layout: RichTimeSeriesXLayout) {
  const barBand = !layout.isBarChart ? '' : layout.xValues.length > 30 ? 'b2' : layout.xValues.length > 15 ? 'b1' : 'b0';
  return [
    layout.calendarBars ? 'calendar-bars' : '',
    layout.usesCalendarDateSplits ? 'calendar-splits' : '',
    layout.autoXRange ? 'auto-range' : '',
    layout.lonePoint ? 'lone-point' : '',
    layout.isBarChart ? layout.barSlot : '',
    barBand,
  ].join(':');
}

/**
 * Tick positions for daily bars: the bars' own days, so each label sits under
 * the bar it names. When more bars are in view than labels fit, every n-th bar
 * is labeled, counting back from the newest.
 */
export function getBarDateSplits(xs: ArrayLike<number>, scaleMin: number, scaleMax: number, maximum = 7) {
  const visible: number[] = [];
  for (let index = 0; index < xs.length; index += 1) {
    const value = xs[index]!;
    if (value >= scaleMin && value <= scaleMax) visible.push(value);
  }
  const safeMaximum = Math.max(2, Math.floor(maximum));
  if (visible.length <= safeMaximum) return visible;
  const step = Math.ceil((visible.length - 1) / (safeMaximum - 1));
  const picked: number[] = [];
  for (let index = visible.length - 1; index >= 0; index -= step) picked.push(visible[index]!);
  return picked.reverse();
}

/** Avoid repeated date labels from uPlot's hourly automatic splits. */
export function getCalendarDateSplits(startSeconds: number, endSeconds: number, maximum = 7) {
  if (endSeconds - startSeconds <= 24 * 3600) return undefined;
  const spanDays = Math.ceil((endSeconds - startSeconds) / 86400);
  const safeMaximum = Math.max(2, Math.floor(maximum));
  const stepDays = Math.max(1, Math.ceil(spanDays / (safeMaximum - 1)));
  const cursor = new Date(startSeconds * 1000);
  cursor.setHours(0, 0, 0, 0);
  if (cursor.getTime() / 1000 < startSeconds) cursor.setDate(cursor.getDate() + 1);
  const splits: number[] = [];
  while (cursor.getTime() / 1000 <= endSeconds) {
    splits.push(cursor.getTime() / 1000);
    cursor.setDate(cursor.getDate() + stepDays);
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
  const cursor = new Date(scaleMax * 1000);
  cursor.setHours(0, 0, 0, 0);
  while (cursor.getTime() / 1000 > first) {
    const candidate = cursor.getTime() / 1000;
    const gap = (candidate - first) * pxPerSecond;
    if (gap < (labelWidth(first) + labelWidth(candidate)) / 2 + 8) break;
    if (fits(candidate)) return [first, candidate];
    cursor.setDate(cursor.getDate() - 1);
  }
  return kept;
}

export function formatAxisDateValuesForScale(
  values: number[],
  scaleMin: number | undefined,
  scaleMax: number | undefined,
  fallbackSpan: number,
  /** Label every tick as a calendar date, even when one day or less is in view (a chart of daily bars). */
  dateOnly = false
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
  return values.map((value) => formatAxisDateForSpan(value, labelSpan));
}

/** Keep calendar labels readable as the plot narrows or gains a second Y axis. */
export function getResponsiveCalendarTickMaximum(plotWidth: number) {
  return Math.max(2, Math.min(7, Math.floor(plotWidth / 96)));
}

export function formatChartNumber(value: number | null | undefined, unit?: string, precision = 0) {
  if (value == null || !Number.isFinite(value)) return '-';
  const decimals = Math.max(0, precision);
  const formatted = decimals > 0 ? formatNumber(value, decimals) : formatSmartNumber(value, 0);
  return unit ? `${formatted} ${unit}` : formatted;
}

/** Applies an opacity to a resolved `#rrggbb` color; other color forms are returned as is. */
export function withHexAlpha(color: string, opacity: number) {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return color;
  const alpha = Math.round(Math.min(1, Math.max(0, opacity)) * 255);
  return `${color}${alpha.toString(16).padStart(2, '0')}`;
}

/** Carry the most recent finite reading across missing samples for tooltip display. */
export function carryForwardTooltipValues(values: Array<number | null | undefined>) {
  let lastValue: number | null = null;
  return values.map((value) => {
    if (value != null && Number.isFinite(value)) {
      lastValue = value;
    }
    return lastValue;
  });
}

export function getExplicitScaleConfig(range?: [number, number], extra: Omit<uPlot.Scale, 'auto' | 'range'> = {}): uPlot.Scale {
  return {
    ...extra,
    auto: !range,
    ...(range ? { range: () => range } : {}),
  };
}

/** uPlot takes bar radii as a fraction of bar width; keep the shared radius in pixels. */
export function getUPlotBarRadius(maxBarPx: number): [number, number] {
  return [Math.min(0.5, CHART_BAR_STYLE.radius / Math.max(1, maxBarPx)), 0];
}

function buildStackedBarPaths(
  priorStackIndices: number[],
  followingStackIndices: number[],
  maxBarPx: number,
): uPlot.Series.PathBuilder {
  return (self, seriesIndex, idx0, idx1) => uPlot.orient(
    self,
    seriesIndex,
    (series, dataX, dataY, scaleX, scaleY, valToPosX, valToPosY, xOff, yOff, xDim, yDim) => {
      // RichTimeSeriesChart is an ordinary horizontal time/value chart. Keep a
      // safe fallback for a future vertical series rather than drawing it wrong.
      if (scaleX.ori !== 0) {
        return uPlot.paths.bars!({
          size: [CHART_BAR_STYLE.slotRatio, maxBarPx],
          radius: 0,
        })(self, seriesIndex, idx0, idx1);
      }

      const xPositions = dataX.map((value) => Math.round(valToPosX(value, scaleX, xDim, xOff)));
      let minimumSpacing = Number.POSITIVE_INFINITY;
      for (let index = 1; index < xPositions.length; index += 1) {
        const spacing = Math.abs(xPositions[index]! - xPositions[index - 1]!);
        if (spacing > 0 && spacing < minimumSpacing) minimumSpacing = spacing;
      }
      const barWidth = Math.max(1, Math.min(maxBarPx, Number.isFinite(minimumSpacing) ? minimumSpacing * CHART_BAR_STYLE.slotRatio : maxBarPx));
      const halfWidth = barWidth / 2;
      const fill = new Path2D();

      const stackBaseAt = (pointIndex: number) => priorStackIndices.reduce((total, priorIndex) => {
        const value = (self.data[priorIndex] as Array<number | null | undefined>)[pointIndex];
        return total + (value != null && Number.isFinite(value) ? value : 0);
      }, 0);
      const isTopOfStack = (pointIndex: number) => followingStackIndices.every((followingIndex) => {
        const value = (self.data[followingIndex] as Array<number | null | undefined>)[pointIndex];
        return value == null || !Number.isFinite(value);
      });

      for (let pointIndex = idx0; pointIndex <= idx1; pointIndex += 1) {
        const value = dataY[pointIndex];
        if (value == null || !Number.isFinite(value)) continue;

        const base = stackBaseAt(pointIndex);
        const left = xPositions[pointIndex]! - halfWidth;
        const right = xPositions[pointIndex]! + halfWidth;
        const yTop = Math.round(valToPosY(base + value, scaleY, yDim, yOff));
        const yBottom = Math.round(valToPosY(base, scaleY, yDim, yOff));
        const top = Math.min(yTop, yBottom);
        const bottom = Math.max(yTop, yBottom);
        const radius = isTopOfStack(pointIndex)
          ? Math.min(CHART_BAR_STYLE.radius, halfWidth, (bottom - top) / 2)
          : 0;

        fill.moveTo(left, bottom);
        fill.lineTo(left, top + radius);
        if (radius > 0) fill.quadraticCurveTo(left, top, left + radius, top);
        fill.lineTo(right - radius, top);
        if (radius > 0) fill.quadraticCurveTo(right, top, right, top + radius);
        fill.lineTo(right, bottom);
        fill.closePath();
      }

      return { fill, stroke: null };
    },
  );
}

/**
 * The narrowest the chart draws. A phone card is often under 320px wide, so a
 * higher floor pushed the right axis past the card's edge.
 */
const MIN_CHART_WIDTH = 240;

/**
 * Width of a Y axis from its measured labels: the widest label, the 4px gap
 * to the plot, and a 12px margin to the outer edge. Both axes use it, so the
 * right labels sit as far from the edge as the left ones.
 */
function estimateYLabelWidth(labels: string[]): number {
  let widest = 0;
  for (const label of labels) {
    widest = Math.max(widest, measureChartText(String(label)));
  }
  return Math.min(Math.ceil(Math.max(widest, 24)) + 16, 110);
}

export function buildRichTimeSeriesUPlotSeries(
  items: RichSeries[],
  {
    mode = 'line',
    barCount = 0,
    hiddenKeys = new Set<string>(),
    connectGaps = false,
    stepInterpolation = false,
    smoothness = DEFAULT_CURVE_SMOOTHNESS,
    showPoints = false,
    lonePoint = false,
    resolveColor,
  }: {
    mode?: RichTimeSeriesChartProps['mode'];
    barCount?: number;
    hiddenKeys?: ReadonlySet<string>;
    connectGaps?: boolean;
    stepInterpolation?: boolean;
    smoothness?: CurveSmoothness;
    showPoints?: boolean;
    lonePoint?: boolean;
    timeFilter?: TimeFilterWindow;
    resolveColor?: (color: string) => string;
  } = {},
): Series[] {
  return [
    {},
    ...items.map((item, index) => {
      const color = (resolveColor ?? ((value: string) => value))(
        item.color ?? (index === 0 ? CHART_COLORS.accent : CHART_COLORS.emerald),
      );
      const seriesMode = item.mode ?? mode;
      const hidden = hiddenKeys.has(item.key) || item.tooltipOnly === true;
      const next: Series = {
        label: item.label,
        show: !hidden,
        stroke: color,
        scale: item.yScale ?? 'y',
        width: seriesMode === 'scatter' ? 0 : seriesMode === 'bar' ? 1 : item.strokeWidth ?? 2,
        points: {
          // A line through one point draws nothing, so the point is marked.
          show: seriesMode === 'scatter' || showPoints || (lonePoint && seriesMode !== 'bar'),
          size: item.pointSize ?? 6,
          stroke: color,
          fill: item.pointFillOpacity == null ? color : withHexAlpha(color, item.pointFillOpacity),
        },
      };
      if (item.dash) next.dash = item.dash;
      if (seriesMode === 'area') next.fill = `${color}22`;
      if (connectGaps && (seriesMode === 'line' || seriesMode === 'area')) next.spanGaps = true;
      if (seriesMode === 'bar') {
        const maxBarPx = barCount > 30 ? 40 : barCount > 15 ? 60 : CHART_BAR_STYLE.maxWidth;
        next.fill = color;
        const priorStackIndices = items.flatMap((candidate, candidateIndex) => (
          candidateIndex < index && sharesBarStack(item, candidate, mode) ? [candidateIndex + 1] : []
        ));
        const followingStackIndices = items.flatMap((candidate, candidateIndex) => (
          candidateIndex > index && sharesBarStack(item, candidate, mode) ? [candidateIndex + 1] : []
        ));
        const stackBaseAt = (self: uPlot, seriesIndex: number, pointIndex: number) => {
          const ownValue = (self.data[seriesIndex] as Array<number | null | undefined>)[pointIndex];
          if (ownValue == null || !Number.isFinite(ownValue)) return null;
          return priorStackIndices.reduce((total, priorIndex) => {
            const value = (self.data[priorIndex] as Array<number | null | undefined>)[pointIndex];
            return total + (value != null && Number.isFinite(value) ? value : 0);
          }, 0);
        };
        const barOptions: uPlot.Series.BarsPathBuilderOpts = {
          size: [CHART_BAR_STYLE.slotRatio, maxBarPx],
          radius: item.stackId ? 0 : getUPlotBarRadius(maxBarPx),
        };
        if (item.stackId) {
          barOptions.disp = {
            y0: {
              unit: 1,
              values: (self, seriesIndex, idx0, idx1) => Array.from(
                { length: idx1 - idx0 + 1 },
                (_, offset) => stackBaseAt(self, seriesIndex, idx0 + offset),
              ),
            },
            y1: {
              unit: 1,
              values: (self, seriesIndex, idx0, idx1) => Array.from(
                { length: idx1 - idx0 + 1 },
                (_, offset) => {
                  const pointIndex = idx0 + offset;
                  const base = stackBaseAt(self, seriesIndex, pointIndex);
                  const value = (self.data[seriesIndex] as Array<number | null | undefined>)[pointIndex];
                  return base == null || value == null || !Number.isFinite(value) ? null : base + value;
                },
              ),
            },
          };
        }
        next.paths = item.stackId
          ? buildStackedBarPaths(priorStackIndices, followingStackIndices, maxBarPx)
          : uPlot.paths.bars!(barOptions);
      }
      if (seriesMode === 'scatter') next.paths = () => null;
      if ((item.interpolation === 'step' || stepInterpolation) && (seriesMode === 'line' || seriesMode === 'area')) {
        next.paths = uPlot.paths.stepped!({ align: 1 });
      } else if (
        normalizeCurveSmoothness(smoothness) !== 'straight'
        && item.smoothable !== false
        && (seriesMode === 'line' || seriesMode === 'area')
      ) {
        next.paths = NATIVE_SPLINE_PATH;
      }
      return next;
    }),
  ];
}

export function RichTimeSeriesChart({
  rendererId = 'rich-time-series',
  points,
  series,
  height = 280,
  loading = false,
  emptyTitle = 'No chart data',
  yUnit,
  yRightUnit,
  className,
  mode = 'line',
  xTime = true,
  xUnit,
  xValueFormatter,
  xSecondaryFormatter,
  yAxisValueFormatter,
  yRightAxisValueFormatter,
  yValueFormatter,
  timeFilter = 'raw',
  smoothness = DEFAULT_CURVE_SMOOTHNESS,
  xRange,
  yRange,
  yRightRange,
  stepInterpolation = false,
  xSplits,
  cursorSyncKey,
  onCursorIndexChange,
  onResolvedAxisRanges,
  connectGaps = false,
  interactionMode = 'standard',
  intervals = [],
  onIntervalClick,
  intervalBandRatio = 0.3,
  referenceLines = [],
  emptyDescription,
  xAxisLabel,
  yAxisLabel,
  yRightAxisLabel,
  showLegend = true,
  showGrid = true,
  showTooltip = true,
  showPoints = false,
}: RichTimeSeriesChartProps) {
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const chartRef = React.useRef<uPlot | null>(null);
  const [tooltip, setTooltip] = React.useState<{ left: number; top: number; headers: string[]; rows: TooltipRow[] } | null>(null);
  const [intervalHover, setIntervalHover] = React.useState<string | null>(null);
  const [overlay, setOverlay] = React.useState<{
    bars: Array<PackedRichTimeInterval & { left: number; top: number; width: number; height: number; hitTop: number; hitHeight: number }>;
    lines: Array<RichReferenceLine & { left: number; top: number; width: number }>;
    intervalBand: { top: number; height: number } | null;
  }>({ bars: [], lines: [], intervalBand: null });
  const [hiddenKeys, setHiddenKeys] = React.useState<Set<string>>(() => new Set());
  const [isZoomed, setIsZoomed] = React.useState(false);
  const palette = useDocumentPalette();
  const isDark = useDocumentTheme();
  const themeRevision = useThemeRevision();

  const seriesRef = React.useRef(series);
  const yUnitRef = React.useRef(yUnit);
  const yRightUnitRef = React.useRef(yRightUnit);
  const yAxisValueFormatterRef = React.useRef(yAxisValueFormatter);
  const yRightAxisValueFormatterRef = React.useRef(yRightAxisValueFormatter);
  const yValueFormatterRef = React.useRef(yValueFormatter);
  const xTimeRef = React.useRef(xTime);
  const xUnitRef = React.useRef(xUnit);
  const xValueFormatterRef = React.useRef(xValueFormatter);
  const xSecondaryFormatterRef = React.useRef(xSecondaryFormatter);
  const onCursorIndexChangeRef = React.useRef(onCursorIndexChange);
  const onResolvedAxisRangesRef = React.useRef(onResolvedAxisRanges);
  const onIntervalClickRef = React.useRef(onIntervalClick);
  const tooltipValuesRef = React.useRef<Array<Array<number | null>>>([]);
  const tooltipDetailsRef = React.useRef<Array<Array<string | null | undefined>>>([]);
  const yPrecisionRef = React.useRef(0);
  const yRightPrecisionRef = React.useRef(0);
  const alignedDataRef = React.useRef<AlignedData>([[], []]);
  const xLayoutRef = React.useRef<RichTimeSeriesXLayout | null>(null);
  seriesRef.current = series;
  yUnitRef.current = yUnit;
  yRightUnitRef.current = yRightUnit;
  yAxisValueFormatterRef.current = yAxisValueFormatter;
  yRightAxisValueFormatterRef.current = yRightAxisValueFormatter;
  yValueFormatterRef.current = yValueFormatter;
  xTimeRef.current = xTime;
  xUnitRef.current = xUnit;
  xValueFormatterRef.current = xValueFormatter;
  xSecondaryFormatterRef.current = xSecondaryFormatter;
  onCursorIndexChangeRef.current = onCursorIndexChange;
  onResolvedAxisRangesRef.current = onResolvedAxisRanges;
  onIntervalClickRef.current = onIntervalClick;

  const packedIntervals = React.useMemo(() => packRichTimeIntervals(intervals), [intervals]);
  const laneCount = packedIntervals.reduce((max, interval) => Math.max(max, interval.lane + 1), 0);

  const alignedData = React.useMemo<AlignedData>(() => {
    return buildRichTimeSeriesAlignedData(points, series, timeFilter, xTime, {
      mode,
      connectGaps,
      stepInterpolation,
    });
  }, [points, series, timeFilter, xTime, mode, connectGaps, stepInterpolation]);
  alignedDataRef.current = alignedData;
  const tooltipValues = React.useMemo<Array<Array<number | null>>>(
    () => alignedData.slice(1).map((values) => (
      connectGaps
        ? carryForwardTooltipValues(values as Array<number | null | undefined>)
        : Array.from(values as Array<number | null | undefined>, (value) => value ?? null)
    )),
    [alignedData, connectGaps],
  );
  tooltipValuesRef.current = tooltipValues;
  tooltipDetailsRef.current = series.map((item) => item.tooltipDetails ?? []);

  const hasData = alignedData.length > 1 && (alignedData[0]?.length ?? 0) > 0;
  const legendSeries = series.filter((item) => !item.tooltipOnly && item.showInLegend !== false);
  const legendMixesPointsAndLines =
    legendSeries.some((item) => (item.mode ?? mode) === 'scatter')
    && legendSeries.some((item) => ['line', 'area'].includes(item.mode ?? mode));
  const legendVisible = showLegend && legendSeries.length > 0;
  const chartHeight = Math.max(120, height - (legendVisible ? 34 : 0));
  const hiddenKeySignature = React.useMemo(() => [...hiddenKeys].sort().join('|'), [hiddenKeys]);
  // The x window, the zoom baseline and the date ticks follow the data through
  // this ref, so data that only extends the window (a live poll) is drawn with
  // `setData`. Only a change in the layout's kind rebuilds the chart.
  const xLayout = React.useMemo(
    () => getRichTimeSeriesXLayout(alignedData, series, { mode, xTime, xRange, xSplits, hiddenKeys }),
    [alignedData, series, mode, xTime, xRange, xSplits, hiddenKeys],
  );
  xLayoutRef.current = xLayout;
  const xLayoutKey = getRichTimeSeriesXLayoutKey(xLayout);

  const structureKey = React.useMemo(
    () =>
      `${chartHeight}|${xTime}|${xUnit ?? ''}|${mode}|${timeFilter}|${smoothness}|${stepInterpolation}|` +
      `${xRange ? xRange.join(',') : ''}|${yRange ? yRange.join(',') : ''}|${yRightRange ? yRightRange.join(',') : ''}|${xSplits ? xSplits.join(',') : ''}|` +
      `${xSecondaryFormatter ? '1' : '0'}|${yRightUnit ?? ''}|${xAxisLabel ?? ''}|${yAxisLabel ?? ''}|${yRightAxisLabel ?? ''}|${showLegend ? '1' : '0'}|${showGrid ? '1' : '0'}|${showTooltip ? '1' : '0'}|${showPoints ? '1' : '0'}|` +
      `${cursorSyncKey ?? ''}|${connectGaps ? 'connect-gaps' : ''}|` +
      `${interactionMode}|${intervalBandRatio}|` +
      `${packedIntervals.map((item) => `${item.id}:${item.start}:${item.end}:${item.lane}`).join('|')}|` +
      `${referenceLines.map((line) => `${line.value}:${line.color ?? ''}`).join('|')}|` +
      series.map((s) => `${s.key}:${s.label}:${s.mode ?? ''}:${s.color ?? ''}:${s.strokeWidth ?? ''}:${s.yScale ?? ''}:${s.stackId ?? ''}:${s.tooltipOnly ? 'tooltip' : ''}`).join('|') +
      `|${hiddenKeySignature}|${xLayoutKey}|${isDark ? 'dark' : 'light'}|${palette}|${themeRevision}`,
    [chartHeight, xTime, xUnit, mode, timeFilter, smoothness, stepInterpolation, xRange, yRange, yRightRange, xSplits, xSecondaryFormatter, yRightUnit, xAxisLabel, yAxisLabel, yRightAxisLabel, showLegend, showGrid, showTooltip, showPoints, cursorSyncKey, connectGaps, interactionMode, intervalBandRatio, series, hiddenKeySignature, xLayoutKey, packedIntervals, referenceLines, isDark, palette, themeRevision],
  );

  React.useEffect(() => {
    setHiddenKeys((current) => {
      const validKeys = new Set(series.map((item) => item.key));
      const next = new Set([...current].filter((key) => validKeys.has(key)));
      return next.size === current.size ? current : next;
    });
  }, [series]);

  React.useEffect(() => {
    const root = rootRef.current;
    if (!root || loading || !hasData) return undefined;

    const resolveColor = (value: string) => resolveChartColor(value, root);
    const chartMuted = resolveColor(CHART_COLORS.muted);
    const chartGrid = resolveColor(CHART_COLORS.grid);
    const width = Math.max(MIN_CHART_WIDTH, root.clientWidth || 320);

    // Read at build time only for what the structure key covers; anything that
    // moves with the data reads `xLayoutRef` when uPlot asks for it.
    const builtLayout = xLayoutRef.current!;
    const { isBarChart, calendarBars, usesCalendarDateSplits, lonePoint } = builtLayout;
    // A lone bar or point is labeled with its day, not with hours of the day around it.
    const dayTicks = calendarBars || (lonePoint && xTime && !xRange);
    const currentLayout = () => xLayoutRef.current ?? builtLayout;
    const hasRightDataAxis = seriesRef.current.some((s) => !s.tooltipOnly && s.yScale === 'y2');

    // uPlot's data range covers single values, so stacked bars add their totals.
    const stackExtent = (u: uPlot, scale: 'y' | 'y2') => {
      const [from, to] = u.series[0]?.idxs ?? [0, (u.data[0]?.length ?? 0) - 1];
      return getStackedBarExtent(u.data as ArrayLike<ArrayLike<number | null | undefined>>, seriesRef.current, {
        scale, chartMode: mode, hiddenKeys, from, to,
      });
    };

    const yScaleConfig: uPlot.Scale = yRange
      ? getExplicitScaleConfig(yRange)
      : isBarChart
        ? {
            auto: true,
            range: (u: uPlot, dmin: number, dmax: number) => {
              const [low, high] = stackExtent(u, 'y') ?? [0, 0];
              return [Math.min(0, dmin, low), Math.max(0, dmax, high)] as [number, number];
            },
          }
        : { auto: true };

    const xScaleConfig: uPlot.Scale = builtLayout.autoXRange
      ? {
          auto: true,
          time: xTime,
          // uPlot passes the whole data span when it autoscales and the
          // selected span when the user zooms; only the former is replaced.
          range: (_u: uPlot, min: number, max: number) => {
            const { xValues, autoXRange } = currentLayout();
            const dataXMin = xValues[0];
            const dataXMax = xValues[xValues.length - 1];
            return (
              !autoXRange
                ? [min, max]
                : min == null || max == null || !Number.isFinite(min) || !Number.isFinite(max)
                  || (dataXMin != null && dataXMax != null && min <= dataXMin && max >= dataXMax)
                  ? autoXRange
                  : [min, max]
            ) as [number, number];
          },
        }
      : getExplicitScaleConfig(xRange, { time: xTime });

    const rightYScaleConfig: uPlot.Scale | undefined = !hasRightDataAxis
      ? undefined
      : !yRightRange && hasStackedBars(seriesRef.current, 'y2', mode)
        ? {
            auto: true,
            range: (u: uPlot, dmin: number, dmax: number) => {
              if (dmin == null) return [null, null];
              const [low, high] = stackExtent(u, 'y2') ?? [dmin, dmax];
              // uPlot's own padding for an automatic scale.
              return uPlot.rangeNum(Math.min(dmin, low), Math.max(dmax, high), 0.1, true);
            },
          }
        : getExplicitScaleConfig(yRightRange);

    const xAxisConfig: uPlot.Axis = {
      stroke: chartMuted,
      grid: showGrid ? { stroke: chartGrid, width: 1 } : { show: false },
      font: `${CHART_FONT.fontWeight} ${CHART_FONT.fontSize}px ${CHART_FONT.fontFamily}`,
      size: isBarChart ? 54 : 44,
      gap: 6,
      ...(xAxisLabel ? { label: xAxisLabel, labelSize: 24, labelGap: 4 } : {}),
      ...(xSplits
        ? { splits: () => xSplits }
        : dayTicks
          ? {
              splits: (u, _axisIdx, scaleMin, scaleMax) =>
                getBarDateSplits(
                  // The current bars: data within the same extent arrives without a rebuild.
                  alignedDataRef.current[0] as number[],
                  scaleMin,
                  scaleMax,
                  // The plot's width in CSS pixels; `bbox` is in device pixels.
                  getResponsiveCalendarTickMaximum(u.bbox.width / (window.devicePixelRatio || 1))
                ),
            }
        : usesCalendarDateSplits
          ? {
              splits: (u, _axisIdx, scaleMin, scaleMax) => {
                const splits = getCalendarDateSplits(
                  scaleMin,
                  scaleMax,
                  // The plot's width in CSS pixels; `bbox` is in device pixels.
                  getResponsiveCalendarTickMaximum(u.bbox.width / (window.devicePixelRatio || 1))
                ) ?? [];
                // `bbox` is in device pixels; label widths are CSS pixels.
                const ratio = window.devicePixelRatio || 1;
                const plotRight = (u.bbox.left + u.bbox.width) / ratio;
                const label = (seconds: number) => xValueFormatterRef.current
                  ? xValueFormatterRef.current(seconds)
                  : formatAxisDateValuesForScale([seconds], scaleMin, scaleMax, currentLayout().xSpan)[0]!;
                return keepCalendarSplitsInside(
                  splits,
                  scaleMin,
                  scaleMax,
                  u.bbox.width / ratio,
                  Math.max(0, u.width - plotRight),
                  (seconds) => measureChartText(label(seconds)),
                );
              },
            }
        : {}),
      values: (u, vals) => {
        if (xValueFormatterRef.current) {
          return vals.map((v) => xValueFormatterRef.current!(v));
        }
        if (xTimeRef.current) {
          return formatAxisDateValuesForScale(
            vals,
            u.scales.x?.min,
            u.scales.x?.max,
            currentLayout().xSpan,
            dayTicks
          );
        }
        return vals.map((v) => formatChartNumber(v, xUnitRef.current, 0));
      },
    };

    const xSecondaryAxisConfig: uPlot.Axis | null = xSecondaryFormatterRef.current
      ? {
          scale: 'x', // share the primary X scale
          side: 0,    // top
          stroke: chartMuted,
          grid: { show: false }, // avoid duplicate grid lines
          font: `${CHART_FONT.fontWeight} ${CHART_FONT.fontSize}px ${CHART_FONT.fontFamily}`,
          size: 40,
          gap: 6,
          // Limit to ≤7 evenly spaced ticks so time labels don't crowd each other
          // regardless of how many data-point splits the primary axis uses.
          splits: (_u, _axisIdx, scaleMin, scaleMax) => {
            const count = 7;
            const step = (scaleMax - scaleMin) / (count - 1);
            return Array.from({ length: count }, (_, i) => scaleMin + i * step);
          },
          values: (_u, vals) =>
            vals.map((v) => xSecondaryFormatterRef.current!(v)),
        }
      : null;

    const yAxisConfig: uPlot.Axis = {
      stroke: chartMuted,
      grid: showGrid ? { stroke: chartGrid, width: 1 } : { show: false },
      font: `${CHART_FONT.fontWeight} ${CHART_FONT.fontSize}px ${CHART_FONT.fontFamily}`,
      size: (_self, values) => {
        if (!values || values.length === 0) return 50;
        return estimateYLabelWidth(values as string[]);
      },
      gap: 4,
      ...(yAxisLabel ? { label: yAxisLabel, labelSize: 24, labelGap: 4 } : {}),
      values: (_u, vals) => {
        const precision = getAdaptiveDecimalPrecision(vals);
        yPrecisionRef.current = precision;
        return vals.map((v) => {
          if (yAxisValueFormatterRef.current) {
            return yAxisValueFormatterRef.current(v, yUnitRef.current);
          }
          if (yValueFormatterRef.current) {
            return yValueFormatterRef.current(v, yUnitRef.current);
          }
          return formatChartNumber(v, yUnitRef.current, precision);
        });
      },
    };

    // Right Y axis — only added when at least one series uses scale 'y2'.
    const rightYAxisConfig: uPlot.Axis | null = hasRightDataAxis
      ? {
          scale: 'y2',
          side: 1, // right
          stroke: chartMuted,
          grid: { show: false },
          font: `${CHART_FONT.fontWeight} ${CHART_FONT.fontSize}px ${CHART_FONT.fontFamily}`,
          // Sized to its labels like the left axis, so the right labels sit as
          // far from the edge as the left ones and the plot keeps the rest.
          size: (_self, values) => {
            if (!values || values.length === 0) return 86;
            return estimateYLabelWidth(values as string[]);
          },
          gap: 4,
          ...(yRightAxisLabel ? { label: yRightAxisLabel, labelSize: 24, labelGap: 4 } : {}),
          values: (_u, vals) => {
            const precision = getAdaptiveDecimalPrecision(vals);
            yRightPrecisionRef.current = precision;
            return vals.map((v) => {
              if (yRightAxisValueFormatterRef.current) {
                return yRightAxisValueFormatterRef.current(v, yRightUnitRef.current);
              }
              if (yValueFormatterRef.current) {
                return yValueFormatterRef.current(v, yRightUnitRef.current);
              }
              return formatChartNumber(v, yRightUnitRef.current, precision);
            });
          },
        }
      : null;

    // When a secondary top axis is present we need extra top padding so its
    // labels are not clipped; otherwise keep the default small gutter.
    const topPadding = xSecondaryAxisConfig ? 44 : 10;
    // The last bar's date label is centered under that bar, which sits at the
    // plot's right edge, so half of it hangs past the plot. Leave room for it.
    // Worked out on each layout pass, so a new last bar gets room for its label.
    const rightPadding = () => {
      const { xValues, barXRange, xSpan } = currentLayout();
      const last = xValues[xValues.length - 1];
      const lastBarLabel = calendarBars && barXRange && last != null
        ? (xValueFormatterRef.current
            ? xValueFormatterRef.current(last)
            : formatAxisDateValuesForScale([last], barXRange[0], barXRange[1], xSpan, true)[0])
        : undefined;
      return Math.max(
        hasRightDataAxis ? 10 : 14,
        lastBarLabel ? Math.ceil(measureChartText(lastBarLabel) / 2) + 2 : 0
      );
    };

    const allAxes: uPlot.Axis[] = [xAxisConfig, yAxisConfig];
    if (xSecondaryAxisConfig) allAxes.push(xSecondaryAxisConfig);
    if (rightYAxisConfig) allAxes.push(rightYAxisConfig);

    const updateOverlay = () => {
      const chart = chartRef.current;
      if (!chart || !chart.bbox) return;
      // `bbox` is in device pixels; `valToPos` and the overlay are in CSS pixels.
      const ratio = window.devicePixelRatio || 1;
      const plotLeft = chart.bbox.left / ratio;
      const plotTop = chart.bbox.top / ratio;
      const plotWidth = chart.bbox.width / ratio;
      const plotHeight = chart.bbox.height / ratio;
      const xPosition = (value: number) => plotLeft + chart.valToPos(value, 'x');
      const primaryYPosition = (value: number) => plotTop + chart.valToPos(value, 'y');
      const intervalBand = packedIntervals.length > 0
        ? getRichTimeIntervalBandGeometry(0, laneCount, plotTop, plotHeight, intervalBandRatio)
        : null;
      const bars = packedIntervals.map((interval) => {
        const left = xPosition(toSeconds(interval.start));
        const right = xPosition(toSeconds(interval.end));
        const geometry = getRichTimeIntervalBandGeometry(
          interval.lane,
          laneCount,
          plotTop,
          plotHeight,
          intervalBandRatio,
        );
        return {
          ...interval,
          left: Math.min(left, right),
          top: geometry.top,
          width: Math.max(2, Math.abs(right - left)),
          height: geometry.height,
          hitTop: geometry.hitTop,
          hitHeight: geometry.hitHeight,
        };
      });
      const lines = referenceLines.map((line) => ({
        ...line,
        left: plotLeft,
        top: primaryYPosition(line.value),
        width: plotWidth,
      }));
      setOverlay({
        bars,
        lines,
        intervalBand: intervalBand ? { top: intervalBand.bandTop, height: intervalBand.bandHeight } : null,
      });
    };

    const opts: Options = {
      width,
      height: chartHeight,
      data: alignedDataRef.current,
      // Matching gutters on both sides, so a right axis mirrors the left one.
      padding: [topPadding, rightPadding, 0, 10],
      cursor: {
        drag: { x: interactionMode !== 'touch-explore', y: false },
        points: { size: 6 },
        ...(cursorSyncKey ? { sync: { key: cursorSyncKey, scales: ['x', null] } } : {}),
      },
      legend: { show: false },
      scales: {
        x: xScaleConfig,
        y: yScaleConfig,
        ...(hasRightDataAxis && rightYScaleConfig ? { y2: rightYScaleConfig } : {}),
      },
      axes: allAxes,
      series: buildRichTimeSeriesUPlotSeries(seriesRef.current, {
        mode,
        // The bar width band is part of the structure key.
        barCount: builtLayout.xValues.length,
        hiddenKeys,
        connectGaps,
        stepInterpolation,
        smoothness: normalizeCurveSmoothness(smoothness),
        showPoints,
        lonePoint,
        timeFilter,
        resolveColor,
      }),
      hooks: {
        setScale: [
          (u, key) => {
            if (key !== 'x') return;
            const scale = u.scales.x;
            if (scale?.min == null || scale.max == null) return;
            const nextZoomed = isZoomedXRange([scale.min, scale.max], currentLayout().fullXRange);
            setIsZoomed((current) => current === nextZoomed ? current : nextZoomed);
            requestAnimationFrame(updateOverlay);
          },
        ],
        setCursor: [
          (u) => {
            if (!showTooltip) {
              setTooltip(null);
              return;
            }
            const idx = u.cursor.idx;
            if (idx == null || idx < 0) {
              onCursorIndexChangeRef.current?.(null);
              setTooltip(null);
              return;
            }
            onCursorIndexChangeRef.current?.(idx);
            const data = alignedDataRef.current;
            const currentSeries = seriesRef.current;
            const timestamp = data[0]?.[idx];
            const rows = currentSeries
              .map((item, seriesIndex) => {
                if (hiddenKeys.has(item.key)) return null;
                const label = richTooltipLabel(item, idx);
                if (!label) return null;
                const value = tooltipValuesRef.current[seriesIndex]?.[idx] ?? null;
                const detail = tooltipDetailsRef.current[seriesIndex]?.[idx];
                const swatch = richTooltipSwatch(item, seriesIndex);
                const withDetail = (text: string): TooltipRow => ({ text: detail ? `${text} (${detail})` : text, color: swatch });
                if (item.tooltipFormatter) {
                  return withDetail(`${label}: ${item.tooltipFormatter(value)}`);
                }
                // Use the right-axis unit for y2 series, primary unit for y series.
                const unit = item.yScale === 'y2' ? yRightUnitRef.current : yUnitRef.current;
                const precision = item.yScale === 'y2' ? yRightPrecisionRef.current : yPrecisionRef.current;
                if (yValueFormatterRef.current) {
                  return withDetail(`${label}: ${yValueFormatterRef.current(value, unit)}`);
                }
                return withDetail(`${label}: ${formatChartNumber(value, unit, precision)}`);
              })
              .filter((row): row is TooltipRow => Boolean(row));

            let tooltipHeader = '';
            let tooltipSubHeader = '';
            if (timestamp != null) {
              if (xValueFormatterRef.current) {
                tooltipHeader = xValueFormatterRef.current(timestamp as number);
              } else if (xTimeRef.current) {
                // Use actual data span so tooltip granularity matches axis labels.
                const xs = u.data[0] as number[]; 
                const span = xs.length > 1 ? xs[xs.length - 1]! - xs[0]! : 86400;
                tooltipHeader = formatDateForSpan(timestamp as number, span);
              } else {
                tooltipHeader = formatChartNumber(timestamp as number, xUnitRef.current, 0);
              }
              if (xSecondaryFormatterRef.current) {
                tooltipSubHeader = xSecondaryFormatterRef.current(timestamp as number);
              }
            }

            const tooltipLineCount = rows.length + (tooltipHeader ? 1 : 0) + (tooltipSubHeader ? 1 : 0);
            setTooltip({
              left: Math.min(Math.max((u.cursor.left ?? 0) + 16, 12), Math.max(12, u.width - 180)),
              top: Math.max(12, Math.min((u.cursor.top ?? 0) + 12, u.height - tooltipLineCount * 18 - 16)),
              headers: [tooltipHeader, tooltipSubHeader].filter(Boolean),
              rows,
            });
          },
        ],
      },
    };

    chartRef.current = new uPlot(opts, alignedDataRef.current, root);
    setIsZoomed(false);

    const chart = chartRef.current;
    const rangeFromScale = (scale: uPlot.Scale | undefined): [number, number] | undefined => (
      scale?.min != null && scale.max != null && Number.isFinite(scale.min) && Number.isFinite(scale.max)
        ? [scale.min, scale.max]
        : undefined
    );
    onResolvedAxisRangesRef.current?.({
      ...(rangeFromScale(chart.scales.y) ? { y: rangeFromScale(chart.scales.y)! } : {}),
      ...(rangeFromScale(chart.scales.y2) ? { y2: rangeFromScale(chart.scales.y2)! } : {}),
    });
    requestAnimationFrame(updateOverlay);
    const touchCleanup = interactionMode === 'touch-explore'
      ? attachTouchExploration(root, chart, () => currentLayout().fullXRange)
      : undefined;

    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            chartRef.current?.setSize({ width: Math.max(MIN_CHART_WIDTH, root.clientWidth || 320), height: chartHeight });
            requestAnimationFrame(updateOverlay);
          })
        : null;
    observer?.observe(root);

    return () => {
      observer?.disconnect();
      touchCleanup?.();
      chartRef.current?.destroy();
      chartRef.current = null;
      setTooltip(null);
      setIntervalHover(null);
      setOverlay({ bars: [], lines: [], intervalBand: null });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [structureKey, loading, hasData]);

  React.useEffect(() => {
    if (chartRef.current && !loading && hasData) {
      chartRef.current.setData(alignedData);
    }
  }, [alignedData, loading, hasData]);

  if (loading) return <ChartSkeleton height={height} />;

  if (!hasData) {
    return (
      <div
        data-chart-renderer={rendererId}
        className={cn(
          'flex items-center justify-center rounded-lg border border-border bg-bg-elevated/50 text-sm text-fg-tertiary',
          className,
        )}
        style={{ height }}
      >
        {emptyTitle}
        {emptyDescription ? <span className="mt-1 block text-xs text-fg-tertiary">{emptyDescription}</span> : null}
      </div>
    );
  }

  return (
    <div
      data-chart-renderer={rendererId}
      className={cn(
        'relative flex min-w-0 flex-col overflow-hidden rounded-lg border border-border',
        interactionMode === 'touch-explore' ? 'bg-bg-surface shadow-xl' : 'bg-bg-elevated/40',
        className,
      )}
      style={{ height }}
    >
      <div className="relative min-h-0 flex-1" style={{ height: chartHeight }}>
        {overlay.bars.map((interval) => {
          const isActive = intervalHover === interval.id;
          const color = interval.color ?? CHART_COLORS.violet;
          return (
            <span
              key={`interval-visual-${interval.id}`}
              aria-hidden="true"
              className="pointer-events-none absolute z-0 border"
              style={{
                left: interval.left,
                top: interval.top,
                width: interval.width,
                height: interval.height,
                borderColor: color,
                borderRadius: CHART_BAR_STYLE.radius,
                backgroundColor: color,
                opacity: isActive ? CHART_BAR_STYLE.activeOpacity : CHART_BAR_STYLE.fillOpacity,
              }}
            />
          );
        })}
        <div
          ref={rootRef}
          className="relative z-10 rich-uplot-chart h-full w-full"
          data-chart-smoothness={smoothness}
        />
        {overlay.lines.map((line) => (
          <div
            key={`reference-${line.value}-${line.label ?? ''}`}
            className="pointer-events-none absolute z-10 border-t border-dashed"
            style={{
              left: line.left,
              top: line.top,
              width: line.width,
              borderColor: line.color ?? CHART_COLORS.muted,
            }}
            aria-hidden="true"
          />
        ))}
        {overlay.lines.map((line) => line.label ? (
          <span
            key={`reference-label-${line.value}-${line.label}`}
            className="pointer-events-none absolute z-10 -translate-y-full rounded-sm bg-bg-surface/80 px-1 text-[10px] text-fg-tertiary"
            style={{ left: Math.max(8, line.left + line.width - 58), top: line.top - 2 }}
          >
            {line.label}
          </span>
        ) : null)}
        {overlay.intervalBand && yRightUnit ? (
          <span
            className="pointer-events-none absolute right-2 z-10 rounded-sm bg-bg-surface/80 px-1 text-[10px] text-fg-tertiary"
            style={{ top: overlay.intervalBand.top + 4 }}
          >
            {yRightUnit}
          </span>
        ) : null}
        {overlay.bars.map((interval) => {
          const isActive = intervalHover === interval.id;
          return (
            <button
              key={interval.id}
              type="button"
              className={cn(
                'absolute z-20 overflow-visible border-0 bg-transparent p-0 text-left transition-[filter,opacity,transform] focus:outline-none focus:ring-2 focus:ring-accent focus:ring-offset-1 focus:ring-offset-bg-surface',
                isActive ? 'brightness-110' : 'hover:brightness-110',
              )}
              style={{
                left: interval.left,
                top: interval.hitTop,
                width: interval.width,
                height: interval.hitHeight,
                minWidth: 12,
              }}
              aria-label={`${interval.label}${interval.details ? `: ${interval.details}` : ''}`}
              title={`${interval.label}${interval.details ? ` — ${interval.details}` : ''}`}
              onMouseEnter={() => setIntervalHover(interval.id)}
              onMouseLeave={() => setIntervalHover(null)}
              onFocus={() => setIntervalHover(interval.id)}
              onBlur={() => setIntervalHover(null)}
              onClick={(event) => {
                event.stopPropagation();
                onIntervalClickRef.current?.(interval);
              }}
            >
              <span className="sr-only">{interval.label}</span>
            </button>
          );
        })}
        {intervalHover ? (() => {
          const active = overlay.bars.find((bar) => bar.id === intervalHover);
          if (!active) return null;
          return (
            <div
              className="pointer-events-none absolute z-30 max-w-[min(22rem,calc(100%-1rem))] whitespace-pre-wrap rounded-md border border-border-strong bg-bg-surface/95 px-2.5 py-1.5 text-[11px] leading-[1.5] text-fg shadow-xl"
              style={{ left: Math.min(active.left, Math.max(8, (rootRef.current?.clientWidth ?? 320) - 180)), top: Math.max(8, active.top - 48) }}
            >
              {active.label}{active.details ? `\n${active.details}` : ''}
            </div>
          );
        })() : null}
      </div>
      {isZoomed ? (
        <button
          type="button"
          onClick={() => {
            const chart = chartRef.current;
            const values = alignedDataRef.current[0] as number[];
            if (!chart || values.length === 0) return;
            chart.setScale('x', { min: xRange?.[0] ?? values[0]!, max: xRange?.[1] ?? values[values.length - 1]! });
          }}
          className="absolute right-3 top-3 z-20 flex h-8 w-8 items-center justify-center rounded-md border border-border bg-bg-surface/95 text-fg-secondary shadow-sm transition-colors hover:border-border-strong hover:text-fg focus:outline-none focus:ring-1 focus:ring-accent"
          aria-label="Reset zoom"
          title="Reset zoom"
        >
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
        </button>
      ) : null}
      {tooltip ? (
        <div
          className="pointer-events-none absolute z-30 whitespace-pre rounded-md border border-border-strong bg-bg-surface px-2.5 py-1.5 text-[11px] leading-[1.5] text-fg shadow-xl"
          style={{ left: tooltip.left, top: tooltip.top }}
        >
          {tooltip.headers.map((header, headerIndex) => (
            <div key={`h${headerIndex}`}>{header}</div>
          ))}
          {tooltip.rows.map((row, rowIndex) => {
            // Summary rows sit under a divider, below the drawn series.
            const startsSummary = row.color == null && rowIndex > 0 && tooltip.rows[rowIndex - 1]!.color != null;
            return (
              <div
                key={`r${rowIndex}`}
                className={`flex items-center gap-1.5${startsSummary ? ' mt-1 border-t border-border pt-1' : ''}`}
                data-testid="chart-tooltip-row"
              >
                {row.color != null ? (
                  <span
                    className="inline-block h-2.5 w-2.5 shrink-0 rounded-[3px]"
                    style={{ backgroundColor: row.color }}
                    data-testid="chart-tooltip-swatch"
                    aria-hidden="true"
                  />
                ) : null}
                <span className={row.color == null ? 'text-fg-secondary' : undefined}>{row.text}</span>
              </div>
            );
          })}
        </div>
      ) : null}
      {legendVisible ? (
        <div className="flex h-[34px] shrink-0 items-center justify-center gap-3 border-t border-border/60 px-3 text-[11px] text-fg-tertiary">
          {legendSeries.map((item, index) => {
            const color = item.color ?? (index === 0 ? CHART_COLORS.accent : CHART_COLORS.emerald);
            const isHidden = hiddenKeys.has(item.key);
            // When points and lines share a chart, a line swatch tells them apart.
            const lineSwatch = legendMixesPointsAndLines && (item.mode ?? mode) !== 'scatter' && (item.mode ?? mode) !== 'bar';
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => {
                  setHiddenKeys((current) => {
                    const next = new Set(current);
                    if (next.has(item.key)) next.delete(item.key);
                    else next.add(item.key);
                    return next;
                  });
                }}
                className={cn(
                  'flex items-center gap-1.5 rounded-md px-1.5 py-1 transition hover:bg-bg',
                  isHidden && 'opacity-45',
                )}
              >
                <span
                  className={lineSwatch ? 'h-0.5 w-3 rounded-full' : 'h-2 w-2 rounded-full'}
                  data-legend-swatch={lineSwatch ? 'line' : 'point'}
                  style={{ backgroundColor: color }}
                />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
