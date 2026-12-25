import { InfoTip } from '@riviamigo/ui/primitives';
import { getChartHelp } from '../../charts/chartHelp';
import type { ChartView } from '../../charts/chartView';

/** Info icon beside the chart picker that explains how to read the active chart. */
export function ChartHelpInfo({ chartId, chartTitle, view }: { chartId: string; chartTitle: string; view?: ChartView | null }) {
  const help = getChartHelp(chartId, view);
  if (!help) return null;
  return (
    <InfoTip
      label={`How to read ${chartTitle}`}
      side="bottom"
      align="end"
      surfaceClassName="w-72 px-3 py-2"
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
    />
  );
}
