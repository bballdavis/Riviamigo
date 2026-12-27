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

/** A colored part of one bar that stays a single control, such as a trip in its day. */
export interface PeriodBarPiece {
  /** Sizes the piece against the bar's other pieces. */
  value: number;
  color: string;
}

/** One day, week, or month, already in display units. */
export interface PeriodBarDatum {
  /** First day of the period, `YYYY-MM-DD`. */
  start: string;
  /** Segment heights by segment key. */
  values: Record<string, number>;
  total: number;
  /** Cuts the bar into these, from the bottom up. Only for a chart with one segment. */
  pieces?: PeriodBarPiece[] | undefined;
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

/** Where each piece sits in a bar of this height, the first one at the bottom. */
function stackPieces(pieces: readonly PeriodBarPiece[], y: number, height: number) {
  const whole = pieces.reduce((total, piece) => total + piece.value, 0);
  const edge = (below: number) => y + height - (below / whole) * height;
  let below = 0;
  return pieces.map(({ value, color }) => {
    const bottom = edge(below);
    below += value;
    return { color, y: edge(below), height: bottom - edge(below) };
  });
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
  // Some React versions put characters in an id that `url(#…)` cannot hold.
  const clipId = `period-bar-${React.useId().replace(/[^\w-]/g, '')}`;
  if (!payload || !(height > 0) || !(width > 0)) return null;
  const isTop = topSegmentKey(payload, segments) === segment.key;
  const selected = highlighted === payload.start;
  const isMarked = marked?.has(payload.start) ?? false;
  const anyLit = highlighted != null || (marked?.size ?? 0) > 0;
  // One control per bar: its top segment stands for the whole of it.
  const select = isTop && onSelectPeriod ? () => onSelectPeriod(payload.start) : undefined;
  const outline = topRoundedBarPath(x, y, width, height, isTop ? CHART_BAR_STYLE.radius : 0);
  const opacity = !anyLit ? fillOpacity : selected || isMarked ? CHART_BAR_STYLE.activeOpacity : CHART_BAR_STYLE.unselectedOpacity;
  const pieces = payload.pieces ?? [];
  const bar = (
    <path
      data-testid="period-segment"
      data-segment={segment.key}
      d={outline}
      // Over pieces the path paints no color of its own, and still takes the pointer, focus, and outline.
      fill={pieces.length > 0 ? 'transparent' : fill}
      fillOpacity={opacity}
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
  if (pieces.length === 0) return bar;
  return (
    <g>
      <clipPath id={clipId}>
        <path d={outline} />
      </clipPath>
      <g clipPath={`url(#${clipId})`} opacity={opacity} pointerEvents="none" aria-hidden="true">
        {stackPieces(pieces, y, height).map((piece, index) => (
          // Crisp edges, so no seam shows between two pieces.
          <rect key={index} data-testid="period-piece" x={x} y={piece.y} width={width} height={piece.height} fill={piece.color} shapeRendering="crispEdges" />
        ))}
      </g>
      {bar}
    </g>
  );
}
