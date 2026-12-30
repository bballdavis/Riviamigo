import type * as React from 'react';
import type { WidgetInstance } from '../schema';

/** Pieces shared by the Linked chart, Linked table, and Charts section settings. */
export function Labeled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1 text-xs font-medium text-fg-secondary">
      <span>{label}</span>
      {children}
    </div>
  );
}

export function MissingNote({ children, onClear }: { children: React.ReactNode; onClear: () => void }) {
  return (
    <div className="flex items-start justify-between gap-2" data-testid="linked-chart-missing">
      <p className="text-[11px] text-status-warning">{children}</p>
      <button
        type="button"
        onClick={onClear}
        className="-my-1 shrink-0 py-1 text-[11px] font-medium text-fg-tertiary underline-offset-2 hover:text-fg hover:underline"
      >
        Remove link
      </button>
    </div>
  );
}

/** Widget names for a picker; same-named ones get a number. */
export function widgetLabels(widgets: readonly WidgetInstance[], fallback: (widget: WidgetInstance) => string) {
  const base = widgets.map((widget) => widget.title?.trim() || fallback(widget));
  const counts = new Map<string, number>();
  for (const name of base) counts.set(name, (counts.get(name) ?? 0) + 1);
  const seen = new Map<string, number>();
  const labels = new Map<string, string>();
  widgets.forEach((widget, index) => {
    const name = base[index]!;
    if ((counts.get(name) ?? 0) > 1) {
      const nth = (seen.get(name) ?? 0) + 1;
      seen.set(name, nth);
      labels.set(widget.id, `${name} (${nth})`);
    } else {
      labels.set(widget.id, name);
    }
  });
  return labels;
}
