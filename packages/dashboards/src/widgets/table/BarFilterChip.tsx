import { RotateCcw } from 'lucide-react';
import type { WidgetCtx } from '../../registry';
import { chartBarFilterLabel, type ChartBarFilter } from './chartBarFilter';
import { useChartResetShown } from './chartResetStore';

/** Names the chart bars that narrow a list, and resets them while the chart is not there to do it. */
function BarFilterChip({ list, filter, title, onClear }: {
  list: 'trips' | 'charging' | 'drain';
  filter: ChartBarFilter;
  title: string;
  onClear: () => void;
}) {
  const chartHasReset = useChartResetShown(list);
  const text = chartBarFilterLabel(filter);
  return (
    <div
      data-testid="bar-filter-label"
      className="inline-flex h-9 items-center gap-1 rounded-lg border border-accent/30 bg-accent/10 pl-3 text-xs text-fg-secondary"
    >
      <span className={chartHasReset ? 'whitespace-nowrap pr-3' : 'whitespace-nowrap'}>{text}</span>
      {chartHasReset ? null : (
        <button
          type="button"
          onClick={onClear}
          aria-label={`Clear ${text} filter`}
          title={title}
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-accent transition-colors hover:bg-accent/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

/** The Daily Charge Sessions days shown; nothing while every day is. */
export function ChargeFilterChip({ ctx }: { ctx: WidgetCtx }) {
  if (!ctx.chargeBarFilter) return null;
  return (
    <BarFilterChip
      list="charging"
      filter={ctx.chargeBarFilter}
      title="Show all sessions in the date range"
      onClear={() => ctx.setChargeBarFilter?.(null)}
    />
  );
}

/** The Daily Driving bars shown; nothing while every bar is. */
export function TripFilterChip({ ctx }: { ctx: WidgetCtx }) {
  if (!ctx.tripBarFilter) return null;
  return (
    <BarFilterChip
      list="trips"
      filter={ctx.tripBarFilter}
      title="Show all trips in the date range"
      onClear={() => ctx.setTripBarFilter?.(null)}
    />
  );
}

/** The Daily Phantom Drain days shown; nothing while every day is. */
export function DrainFilterChip({ ctx }: { ctx: WidgetCtx }) {
  if (!ctx.drainBarFilter) return null;
  return (
    <BarFilterChip
      list="drain"
      filter={ctx.drainBarFilter}
      title="Show all parked periods in the date range"
      onClear={() => ctx.setDrainBarFilter?.(null)}
    />
  );
}
