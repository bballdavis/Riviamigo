import * as React from 'react';
import { RotateCcw } from 'lucide-react';
import type { PeriodBarSegment } from './periodBarShape';
import { SegmentedControl } from '../primitives/SegmentedControl';
import { CHART_PERIODS, type ChartPeriod } from '../lib/chartPeriods';
import { cn } from '../lib/utils';

const PERIOD_OPTIONS = CHART_PERIODS.map((value) => ({
  value,
  label: { day: 'Day', week: 'Week', month: 'Month' }[value],
}));
/** Drawn small to leave room for the bars, but still a 44px target for a finger. */
const TOUCH_TARGET = "relative after:absolute after:-inset-y-2 after:inset-x-0 after:content-[''] sm:after:hidden";

/** Day, Week and Month over the plot's top right corner, never in a row of their own. */
export const PeriodControl = React.forwardRef<HTMLDivElement, {
  period: ChartPeriod;
  onPeriodChange: (period: ChartPeriod) => void;
  /** Set while the chart is zoomed or a bar is picked. */
  onReset?: (() => void) | undefined;
  resetLabel?: string | undefined;
  /** Leaves the corner to the expanded viewer's Close button. */
  besideClose?: boolean | undefined;
}>(function PeriodControl({ period, onPeriodChange, onReset, resetLabel, besideClose = false }, ref) {
  return (
    <div ref={ref} className={cn('absolute top-0 z-[1] flex items-center gap-2', besideClose ? 'right-[calc(max(0.75rem,env(safe-area-inset-right))+3.25rem)]' : 'right-0')}>
      {onReset ? (
        <button
          type="button"
          onClick={onReset}
          className={cn(
            'flex h-[34px] w-[34px] items-center justify-center rounded-lg border border-border bg-bg-surface text-fg-secondary transition-colors hover:border-border-strong hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent',
            TOUCH_TARGET,
          )}
          aria-label={resetLabel}
          title={resetLabel}
        >
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
        </button>
      ) : null}
      <SegmentedControl
        label="Group by"
        value={period}
        options={PERIOD_OPTIONS}
        onChange={onPeriodChange}
        className="h-[34px] bg-bg-surface p-[3px]"
        optionClassName={cn('min-h-0 px-2.5', TOUCH_TARGET)}
      />
    </div>
  );
});

/** Names the parts of a stacked bar. A single part needs no legend. */
export function PeriodLegend({ segments }: { segments: PeriodBarSegment[] }) {
  if (segments.length < 2) return null;
  return (
    <div className="mb-1 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-fg-secondary">
      {segments.map((segment) => (
        <span key={segment.key} className="flex items-center gap-1.5">
          <span aria-hidden="true" className="h-2.5 w-2.5 rounded-[3px]" style={{ backgroundColor: segment.color }} />
          {segment.label}
        </span>
      ))}
    </div>
  );
}
