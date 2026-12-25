import React from 'react';
import { formatAppDateTime } from '@riviamigo/ui/lib/dateTime';
import { getTimeframeLabel } from '@riviamigo/ui/lib/timeframe';
import type { WidgetCtx } from '../../registry';

/** The parts of an info popup that summarize the page's date range. */

export function rangeLabelOf({ timeframe, from, to }: Pick<WidgetCtx, 'timeframe' | 'from' | 'to'>): string {
  if (timeframe) return getTimeframeLabel(timeframe);
  if (!from && !to) return 'Lifetime';
  return [from, to].flatMap((value) => (value ? [formatAppDateTime(value)] : [])).join(' - ');
}

/** The range's name over what happened in it, so it is not read as the live value. */
export function RangeBlock({ label, note, children }: { label: string; note?: React.ReactNode; children: React.ReactNode }) {
  return (
    <span className="grid gap-1" data-testid="info-range">
      <span className="text-[11px] font-semibold uppercase tracking-wide text-fg-tertiary" data-testid="info-range-label">
        {label}
      </span>
      <SummaryBox>{children}</SummaryBox>
      {note ? <span className="text-[11px] leading-4 text-fg-tertiary">{note}</span> : null}
    </span>
  );
}

export function SummaryBox({ children }: { children: React.ReactNode }) {
  return <span className="grid gap-1 rounded-lg border border-border bg-bg-elevated/60 px-2.5 py-2">{children}</span>;
}

/** A label and its figure. Unlike `InfoCard`'s facts, a long name wraps instead of being cut. */
export function SummaryRow({ label, value, sub }: { label: React.ReactNode; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <span className="flex items-baseline justify-between gap-3">
      <span className="min-w-0 text-fg-tertiary">{label}</span>
      <span className="min-w-0 text-right font-mono tabular-nums text-fg [overflow-wrap:anywhere]">
        {value}
        {sub ? <span className="block font-sans text-[11px] leading-4 text-fg-tertiary">{sub}</span> : null}
      </span>
    </span>
  );
}
