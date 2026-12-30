import * as React from 'react';
import { getNiceTickValues } from 'recharts';
import { measureChartText, selectAdaptiveAxisLabelIndices, selectValueLabelIndices } from './chartLabelLayout';
import {
  FALLBACK_CONTROL,
  FALLBACK_WIDTH,
  MIN_PLOT_HEIGHT,
  PLOT_MARGIN,
  TICK_COUNT,
  X_AXIS_CAPTION_HEIGHT,
  X_AXIS_HEIGHT,
  axisWidthFor,
  labelHitsTallerBar,
  plotTopFor,
  type PlotSize,
} from './periodBarLayout';
import type { PeriodBarDatum } from './periodBarShape';
import { periodAxisLabel, type ChartPeriod } from '../lib/chartPeriods';

/** Space kept between two totals above the bars. */
const TOTAL_LABEL_PADDING = 3;

/** Measures the plot and the period control over it, and keeps up as they resize. */
export function usePlotSize(height: number, showPlot: boolean) {
  const plotRef = React.useRef<HTMLDivElement | null>(null);
  const controlRef = React.useRef<HTMLDivElement | null>(null);
  const [size, setSize] = React.useState<PlotSize>({
    width: FALLBACK_WIDTH,
    height: Math.max(MIN_PLOT_HEIGHT, height),
    control: FALLBACK_CONTROL,
  });
  React.useEffect(() => {
    const plot = plotRef.current;
    const control = controlRef.current;
    if (!plot) return undefined;
    // Whatever has no size yet, as in jsdom, keeps the last one known.
    const update = () => setSize((current) => {
      const next: PlotSize = {
        width: plot.clientWidth || current.width,
        height: plot.clientHeight || current.height,
        control: {
          // From its left edge to the plot's right one: in the expanded viewer it stands in from the corner.
          width: (control?.offsetWidth && Math.round(plot.getBoundingClientRect().right - control.getBoundingClientRect().left)) || current.control.width,
          height: control?.offsetHeight || current.control.height,
        },
      };
      const same = next.width === current.width && next.height === current.height
        && next.control.width === current.control.width && next.control.height === current.control.height;
      return same ? current : next;
    });
    update();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(update);
    observer.observe(plot);
    if (control) observer.observe(control);
    return () => observer.disconnect();
  }, [showPlot]);
  return { plotRef, controlRef, size };
}

/** Where everything in the plot goes, for the periods in view. */
export interface PeriodBarLayout {
  width: number;
  /** Width of the value axis, and of one period's column. */
  axisWidth: number;
  slot: number;
  xAxisHeight: number;
  margin: { top: number; right: number; bottom: number; left: number };
  /** The periods with a label on the axis, and every period's label by index. */
  ticks: string[];
  axisLabels: string[];
  /** The wider of each period's label and caption. */
  widestLabels: string[];
  /** The bars with room for their total above them. */
  totalLabelIndices: ReadonlySet<number>;
}

/**
 * Recharts compares axis props by reference and remounts every bar when one
 * changes, which loses a click or focus on a bar. So `ticks`, `margin` and the
 * labels stay the same objects until what they hold changes.
 */
export function usePeriodBarLayout({ visible, period, size, yMax, formatAxis }: {
  visible: PeriodBarDatum[];
  period: ChartPeriod;
  size: PlotSize;
  /** The top of a fixed value range. */
  yMax?: number | undefined;
  formatAxis: (value: number) => string;
}): PeriodBarLayout {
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
  const highest = Math.max(0, ...totals);
  const axisWidth = axisWidthFor(yMax ?? highest, formatAxis);
  const slot = Math.max(1, (size.width - axisWidth - PLOT_MARGIN.left - PLOT_MARGIN.right) / Math.max(1, visible.length));
  const centers = visible.map((_, index) => slot * (index + 0.5));

  const tickKey = selectAdaptiveAxisLabelIndices(widestLabels, centers).join(',');
  const ticks = React.useMemo(
    () => (tickKey ? tickKey.split(',').map((index) => visible[Number(index)]!.start) : []),
    [tickKey, visible],
  );

  const totalLabelIndices = new Set(
    selectValueLabelIndices(
      visible.flatMap((datum, index) => {
        if (!datum.totalLabel) return [];
        const labelWidth = measureChartText(datum.totalLabel);
        if (labelHitsTallerBar(totals, index, labelWidth, slot)) return [];
        return [{ index, value: datum.total, x: centers[index] ?? 0, y: 0, width: labelWidth }];
      }),
      TOTAL_LABEL_PADDING,
    ),
  );

  const xAxisHeight = visible.some((datum) => datum.caption) ? X_AXIS_CAPTION_HEIGHT : X_AXIS_HEIGHT;
  const top = plotTopFor({
    totals,
    axisMax: yMax ?? getNiceTickValues([0, highest], TICK_COUNT).at(-1) ?? 0,
    plotHeight: size.height - xAxisHeight,
    slot,
    control: size.control,
  });
  const margin = React.useMemo(() => ({ ...PLOT_MARGIN, top }), [top]);

  return { width: size.width, axisWidth, slot, xAxisHeight, margin, ticks, axisLabels, widestLabels, totalLabelIndices };
}
