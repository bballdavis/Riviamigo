import * as React from 'react';
import { PeriodControl, PeriodLegend } from './PeriodBarControls';
import { MIN_PLOT_HEIGHT, PLOT_MARGIN } from './periodBarLayout';
import { PeriodBarPlot } from './PeriodBarPlot';
import {
  BarSelectionContext,
  type PeriodBarDatum,
  type PeriodBarPiece,
  type PeriodBarSegment,
  type PeriodBarTooltipRow,
} from './periodBarShape';
import { usePeriodBarLayout, usePlotSize } from './usePeriodBarLayout';
import { usePeriodZoom } from './usePeriodZoom';
import { ChartSkeleton } from '../primitives/Skeleton';
import { holdTextSelection } from '../lib/holdTextSelection';
import { periodLabel, type ChartPeriod, type ChartZoom } from '../lib/chartPeriods';
import { cn, formatSmartNumber } from '../lib/utils';

export type { PeriodBarDatum, PeriodBarPiece, PeriodBarSegment, PeriodBarTooltipRow };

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
  /** The bars zoomed to, when the page keeps them. Without `onZoomChange` the chart does. */
  zoom?: ChartZoom | null | undefined;
  /** Called with the bars dragged across, or null to show all again and let go of a picked one. */
  onZoomChange?: ((zoom: ChartZoom | null) => void) | undefined;
  axisLabel: string;
  formatAxis?: (value: number) => string;
  height?: number;
  loading?: boolean;
  emptyTitle?: string | undefined;
  yRange?: [number, number] | undefined;
  /** Touch exploration in the expanded viewer: a drag moves the tooltip, not the page. */
  interactionMode?: 'standard' | 'touch-explore' | undefined;
}

const formatAxisValue = (value: number) => formatSmartNumber(value, Math.abs(value) >= 10 ? 0 : 1);
/** Whether anything happened in a period, even if it adds up to zero. */
const hasContent = (datum: PeriodBarDatum) => datum.total > 0 || datum.tooltip.rows.length > 0;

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
  zoom: pageZoom = null,
  onZoomChange,
  axisLabel,
  formatAxis = formatAxisValue,
  height = 280,
  loading = false,
  emptyTitle = 'No data for this period',
  yRange,
  interactionMode = 'standard',
}: PeriodBarChartProps) {
  const zoom = usePeriodZoom(data, period, onZoomChange && { zoom: pageZoom, onZoomChange });
  const { visible } = zoom;
  // Another filter can leave the bars zoomed to with nothing in them.
  const showPlot = !loading && visible.some(hasContent);
  const { plotRef, controlRef, size } = usePlotSize(height, showPlot);
  const layout = usePeriodBarLayout({ visible, period, size, yMax: yRange?.[1], formatAxis });
  const columnsLeft = PLOT_MARGIN.left + layout.axisWidth;

  const clearPick = selectedStart && onSelectPeriod ? () => onSelectPeriod(selectedStart) : undefined;

  // In the same place with bars, while loading, and with nothing to show.
  const control = (
    <PeriodControl
      ref={controlRef}
      period={period}
      onPeriodChange={onPeriodChange}
      onReset={zoom.zoomed ? zoom.resetZoom : clearPick}
      besideClose={interactionMode === 'touch-explore'}
      resetLabel={zoom.zoomed ? 'Reset zoom' : 'Clear selection'}
    />
  );

  if (!showPlot) {
    const minHeight = Math.max(MIN_PLOT_HEIGHT, height);
    return (
      <div data-chart-renderer={renderer} className="flex h-full min-w-0 flex-col" style={{ maxHeight: height }}>
        <div className="relative flex min-h-0 flex-1 flex-col">
          {control}
          {loading ? (
            <ChartSkeleton height={minHeight} />
          ) : (
            <div
              className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-border px-4 text-center text-xs text-fg-tertiary"
              style={{ minHeight }}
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
  // A period's whole column takes the click, so a short bar is as easy to hit
  // on a phone as a tall one. Worked out from the pointer: a tap reaches here
  // before the chart has caught up with where it landed.
  const selectColumnAt = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!zoom.endPress(event.clientX) || !onSelectPeriod) return;
    const left = event.currentTarget.getBoundingClientRect().left + columnsLeft;
    const datum = visible[Math.floor((event.clientX - left) / layout.slot)];
    if (datum && hasContent(datum)) onSelectPeriod(datum.start);
  };
  const highlighted = visible.some((datum) => datum.start === selectedStart) ? selectedStart : null;
  const marked = new Set(markedStarts?.filter((start) => visible.some((datum) => datum.start === start)));

  return (
    <div data-chart-renderer={renderer} className="flex h-full min-w-0 flex-col" style={{ maxHeight: height }}>
      <PeriodLegend segments={segments} />
      <div className="relative flex min-h-[120px] flex-1 flex-col">
        {control}
        <div
          ref={plotRef}
          className={cn('relative min-h-[120px] flex-1 select-none', onSelectPeriod && 'cursor-pointer', interactionMode === 'touch-explore' && 'touch-none')}
          role="group"
          aria-label={`${label} by ${period}. ${summary}`}
          onPointerDown={(event) => {
            if (event.pointerType === 'mouse') holdTextSelection();
            zoom.startPress(event.clientX);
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
              style={{ left: columnsLeft + layout.slot * index, width: layout.slot, top: layout.margin.top, bottom: layout.xAxisHeight }}
            />
          ) : null))}
          <BarSelectionContext.Provider value={{ period, highlighted, marked, markedLabel, onSelectPeriod }}>
            <PeriodBarPlot
              visible={visible}
              segments={segments}
              period={period}
              layout={layout}
              zoom={zoom}
              axisLabel={axisLabel}
              formatAxis={formatAxis}
              height={height}
              yRange={yRange}
            />
          </BarSelectionContext.Provider>
        </div>
      </div>
    </div>
  );
}
