import { CHART_BAR_STYLE } from './ChartProvider';
import { measureChartText } from './chartLabelLayout';

/** The measurements of `PeriodBarChart`, as plain functions of its data and size. */

export interface PlotSize {
  width: number;
  height: number;
  /** The period control laid over the plot's top right corner. */
  control: { width: number; height: number };
}

export const FALLBACK_WIDTH = 640;
export const FALLBACK_CONTROL = { width: 180, height: 34 };
export const MIN_PLOT_HEIGHT = 120;
export const PLOT_MARGIN = { top: 22, right: 8, left: 4, bottom: 0 } as const;
export const BAR_CATEGORY_GAP = 0.17;
export const TICK_COUNT = 5;
export const X_AXIS_HEIGHT = 24;
export const X_AXIS_CAPTION_HEIGHT = 38;

const MIN_AXIS_WIDTH = 48;
// The rotated axis title, and the gap between the tick labels and the plot.
const AXIS_TITLE_ROOM = 20;
const AXIS_TICK_GAP = 8;
/** Clear space between the period control and the bars, and what a total above a bar takes. */
const CONTROL_GAP = 6;
const TOTAL_LABEL_ROOM = 20;

/** The next round number up, about where the top tick lands. */
function roundUp(value: number) {
  if (!(value > 0)) return 0;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  return Math.ceil(value / magnitude) * magnitude;
}

/** Wide enough that the tick labels stay clear of the axis title. */
export function axisWidthFor(max: number, formatAxis: (value: number) => string) {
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
 * Space above the plot. The period control sits over its top right corner, so
 * the bars move down only when one there would reach up under it.
 */
export function plotTopFor({ totals, axisMax, plotHeight, slot, control }: {
  totals: readonly number[];
  axisMax: number;
  /** Height for the bars and the space above them. */
  plotHeight: number;
  slot: number;
  control: PlotSize['control'];
}) {
  const covered = Math.ceil((control.width + CONTROL_GAP + TOTAL_LABEL_ROOM) / Math.max(1, slot));
  const tallest = Math.min(axisMax, Math.max(0, ...totals.slice(-covered)));
  const needed = control.height + CONTROL_GAP + TOTAL_LABEL_ROOM;
  if (!(axisMax > 0) || tallest <= 0) return PLOT_MARGIN.top;
  const share = tallest / axisMax;
  // The bar's top is at `top + (plotHeight - top) * (1 - share)`.
  return Math.round(Math.max(PLOT_MARGIN.top, Math.min(needed, (needed - plotHeight * (1 - share)) / share)));
}
