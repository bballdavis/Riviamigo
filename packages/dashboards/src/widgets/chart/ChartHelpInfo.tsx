import { Info } from 'lucide-react';
import { Tooltip } from '@riviamigo/ui/primitives';
import { getChartHelp } from '../../charts/chartHelp';
import type { ChartView } from '../../charts/chartView';

/** Info icon beside the chart picker that explains how to read the active chart. */
export function ChartHelpInfo({ chartId, chartTitle, view }: { chartId: string; chartTitle: string; view?: ChartView | null }) {
  const help = getChartHelp(chartId, view);
  if (!help) return null;
  return (
    <Tooltip
      side="bottom"
      align="end"
      contentClassName="w-72 max-w-[calc(100vw-1.5rem)] text-xs"
      content={
        <span className="grid gap-2">
          <span className="font-semibold text-fg">How to read {chartTitle}</span>
          {help.paragraphs.map((paragraph) => (
            <span key={paragraph} className="text-fg-secondary">
              {paragraph}
            </span>
          ))}
          {help.more ? <span className="text-fg-tertiary">{help.more}</span> : null}
        </span>
      }
    >
      <button
        type="button"
        aria-label={`How to read ${chartTitle}`}
        className="flex h-9 w-9 items-center justify-center rounded-lg text-fg-tertiary transition-colors hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <Info className="h-4 w-4" />
      </button>
    </Tooltip>
  );
}
