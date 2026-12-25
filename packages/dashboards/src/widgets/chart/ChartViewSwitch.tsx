import * as React from 'react';
import { ChartBar, ChartNoAxesCombined } from 'lucide-react';
import { SegmentedControl } from '@riviamigo/ui/primitives';
import { CHART_VIEW_LABELS, CHART_VIEWS, type ChartView } from '../../charts/chartView';

/** The view the chart frame shows. Without a frame, as in the chart editor's preview, a chart opens in its default. */
export const ChartViewContext = React.createContext<ChartView | null>(null);

const VIEW_ICONS = { bar: ChartBar, 'bar-line': ChartNoAxesCombined } as const;

const VIEW_OPTIONS = CHART_VIEWS.map((view) => {
  const Icon = VIEW_ICONS[view];
  return { value: view, label: <Icon className="h-4 w-4" aria-hidden="true" />, title: CHART_VIEW_LABELS[view] };
});

/** The two-icon switch in the chart frame's controls, at their 36px height. */
export function ChartViewSwitch({ value, onChange }: { value: ChartView; onChange: (view: ChartView) => void }) {
  return (
    <SegmentedControl
      label="Chart view"
      value={value}
      options={VIEW_OPTIONS}
      onChange={onChange}
      className="h-9 rounded-lg bg-bg-surface p-0.5"
      optionClassName="flex h-full min-h-0 w-11 items-center justify-center rounded-md px-0 sm:w-8"
    />
  );
}
