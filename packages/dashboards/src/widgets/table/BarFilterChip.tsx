import { X } from 'lucide-react';
import type { WidgetCtx } from '../../registry';
import { tripPeriodLabel } from './tripPeriodFilter';

/** Names the chart bar that narrows a table, and clears it. */
export function BarFilterChip({ text, title, onClear }: { text: string; title: string; onClear: () => void }) {
  return (
    <div className="inline-flex h-9 items-center gap-1 rounded-lg border border-accent/30 bg-accent/10 pl-3 text-xs text-fg-secondary">
      <span>{text}</span>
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

/** The picked Daily Charge Sessions day; nothing while no day is picked. */
export function ChargeDayChip({ ctx }: { ctx: WidgetCtx }) {
  if (!ctx.chargeSessionDayLocal) return null;
  return (
    <BarFilterChip
      text={tripPeriodLabel({ period: 'day', start: ctx.chargeSessionDayLocal })}
      title="Show all sessions in the date range"
      onClear={() => ctx.setChargeSessionDayLocal?.(null)}
    />
  );
}
