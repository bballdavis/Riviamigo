import { X } from 'lucide-react';
import type { WidgetCtx } from '../../registry';
import { tripPeriodLabel } from './tripPeriodFilter';

/** Names the picked Daily Driving bar and clears it; nothing while no bar is picked. */
export function TripPeriodChip({ ctx }: { ctx: WidgetCtx }) {
  if (!ctx.tripPeriodSelection) return null;
  const text = tripPeriodLabel(ctx.tripPeriodSelection);
  return (
    <div className="inline-flex h-9 items-center gap-1 rounded-lg border border-accent/30 bg-accent/10 pl-3 text-xs text-fg-secondary">
      <span>{text}</span>
      <button
        type="button"
        onClick={() => ctx.setTripPeriodSelection?.(null)}
        aria-label={`Clear ${text} filter`}
        title="Show all trips in the date range"
        className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-accent transition-colors hover:bg-accent/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
