import * as React from 'react';
import { CHART_BAR_STYLE } from './ChartProvider';
import { topRoundedBarPath } from './DailyChargeSessionsChart';
import { periodLabel, type ChartPeriod } from '../lib/chartPeriods';

/** The bars of `PeriodBarChart`: their data, and how one is drawn and picked. */

export interface PeriodBarSegment {
  key: string;
  label: string;
  color: string;
}

export interface PeriodBarTooltipRow {
  label: string;
  value: string;
  /** The columns after the value, one per remaining tooltip column. A row without them spans the table. */
  cells?: string[];
  color?: string;
}

/** One day, week, or month, already in display units. */
export interface PeriodBarDatum {
  /** First day of the period, `YYYY-MM-DD`. */
  start: string;
  /** Segment heights by segment key. */
  values: Record<string, number>;
  total: number;
  /** Text above the bar; omitted for a period with nothing in it. */
  totalLabel?: string | undefined;
  /** A second line under the period's axis label. */
  caption?: string | undefined;
  tooltip: {
    /** Headings for the value and its cells. */
    columns?: string[];
    rows: PeriodBarTooltipRow[];
    summary: PeriodBarTooltipRow[];
    /** What is inside the totals, on a line of its own below them. */
    detail?: string | undefined;
    note?: string | undefined;
  };
}

/**
 * What the bar shapes need and may change under them. Recharts remounts every
 * bar when a `Bar` renders again, which loses a click or keyboard focus on one,
 * so this reaches the shapes around the `Bar`s rather than through them.
 */
export const BarSelectionContext = React.createContext<{
  period: ChartPeriod;
  highlighted: string | null;
  /** Periods that hold something selected elsewhere on the page, and how to say so. */
  marked?: ReadonlySet<string> | undefined;
  markedLabel?: string | undefined;
  onSelectPeriod?: ((start: string) => void) | undefined;
}>({ period: 'day', highlighted: null });

/** The segment that ends a bar at the top, which is the one with rounded corners. */
function topSegmentKey(datum: PeriodBarDatum, segments: readonly PeriodBarSegment[]) {
  return segments.filter((segment) => (datum.values[segment.key] ?? 0) > 0).at(-1)?.key;
}

export interface PeriodBarShapeProps {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  fill?: string;
  fillOpacity?: number;
  payload?: PeriodBarDatum;
  segment: PeriodBarSegment;
  segments: readonly PeriodBarSegment[];
}

export function PeriodBarShape({ x = 0, y = 0, width = 0, height = 0, fill, fillOpacity, payload, segment, segments }: PeriodBarShapeProps) {
  const { period, highlighted, marked, markedLabel, onSelectPeriod } = React.useContext(BarSelectionContext);
  if (!payload || !(height > 0) || !(width > 0)) return null;
  const isTop = topSegmentKey(payload, segments) === segment.key;
  const selected = highlighted === payload.start;
  const isMarked = marked?.has(payload.start) ?? false;
  const anyLit = highlighted != null || (marked?.size ?? 0) > 0;
  // One control per bar: its top segment stands for the whole of it.
  const select = isTop && onSelectPeriod ? () => onSelectPeriod(payload.start) : undefined;
  return (
    <path
      data-testid="period-segment"
      data-segment={segment.key}
      d={topRoundedBarPath(x, y, width, height, isTop ? CHART_BAR_STYLE.radius : 0)}
      fill={fill}
      fillOpacity={!anyLit ? fillOpacity : selected || isMarked ? CHART_BAR_STYLE.activeOpacity : CHART_BAR_STYLE.unselectedOpacity}
      {...(selected ? { stroke: 'var(--rm-text-primary)', strokeWidth: 2 } : {})}
      {...(select
        ? {
            role: 'button',
            tabIndex: 0,
            'aria-pressed': selected,
            'aria-label': `${periodLabel(payload.start, period)}: ${payload.totalLabel ?? '0'}${isMarked && markedLabel ? `, ${markedLabel}` : ''}`,
            className: 'cursor-pointer focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
            onClick: (event: React.MouseEvent) => {
              event.stopPropagation();
              select();
            },
            onKeyDown: (event: React.KeyboardEvent) => {
              if (event.key !== 'Enter' && event.key !== ' ') return;
              event.preventDefault();
              select();
            },
          }
        : {})}
    />
  );
}
