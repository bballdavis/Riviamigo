import { X } from 'lucide-react';
import type { WidgetCtx } from '../../registry';
import { chartBarFilterLabel } from './chartBarFilter';

/** Names the chart bars that narrow a list, and clears them. */
function BarFilterChip({ text, title, onClear }: { text: string; title: string; onClear: () => void }) {
  return (
    <div className="inline-flex h-9 items-center gap-1 rounded-lg border border-accent/30 bg-accent/10 pl-3 text-xs text-fg-secondary">
      <span className="whitespace-nowrap">{text}</span>
      <button
        type="button"
        onClick={onClear}
        aria-label={`Clear ${text} filter`}
        title={title}
        className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-accent transition-colors hover:bg-accent/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}

/** The Daily Charge Sessions days shown; nothing while every day is. */
export function ChargeFilterChip({ ctx }: { ctx: WidgetCtx }) {
  if (!ctx.chargeBarFilter) return null;
  return (
    <BarFilterChip
      text={chartBarFilterLabel(ctx.chargeBarFilter)}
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
      text={chartBarFilterLabel(ctx.tripBarFilter)}
      title="Show all trips in the date range"
      onClear={() => ctx.setTripBarFilter?.(null)}
    />
  );
}
