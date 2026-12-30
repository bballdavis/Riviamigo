import type * as React from 'react';
import { useEffectiveCharts } from '@riviamigo/hooks';
import { SelectPicker } from '@riviamigo/ui/primitives';
import { useUnitPreferencesVersion } from '@riviamigo/ui/lib/useUnitPreferencesVersion';
import { getChartDefinitions } from '../charts/catalog';
import { unitAwareTitle } from '../charts/unitAwareTitle';
import type { WidgetInstance } from '../schema';
import {
  assignedDefaultChartId,
  availableAssignedCharts,
  chartSectionPlacement,
  listedAssignedCharts,
  readChartSectionCatalog,
  toggleAssignedChart,
} from '../widgets/chart/chartSectionCatalog';
import { Labeled } from './linkFieldParts';

interface ChartChoice {
  id: string;
  title: string;
  description?: string | undefined;
}

interface ChartSectionFieldsProps {
  widget: WidgetInstance;
  dashboardSlug: string | undefined;
  /** Replaces the widget's options. */
  onChange: (options: Record<string, unknown>) => void;
  /** Settings shown between the default chart and the list. */
  children?: React.ReactNode;
}

/**
 * The Chart settings of a Charts section. With a Group, the choices are the
 * charts assigned to it, read the way the section reads them, so personal
 * charts are listed too, and only ticked ones can be the default. Without one,
 * they are the bundled charts.
 */
export function ChartSectionFields({ widget, dashboardSlug, onChange, children }: ChartSectionFieldsProps) {
  const options = (widget.options ?? {}) as Record<string, unknown>;
  const catalog = readChartSectionCatalog(widget);
  const assigned = catalog.catalogMode === 'assigned' && catalog.page !== undefined;
  const effective = useEffectiveCharts(assigned ? chartSectionPlacement(catalog, dashboardSlug) : null);
  // Chart names can carry the distance unit.
  useUnitPreferencesVersion();

  // Right after the Group changes, `data` can still be the previous group's charts.
  const records = effective.isPlaceholderData ? undefined : effective.data;
  const choices: ChartChoice[] = assigned
    ? availableAssignedCharts(records ?? [], catalog.requiredChartSlugs).map((chart) => ({
        id: chart.slug,
        title: unitAwareTitle(chart.name),
        description: chart.description,
      }))
    : getChartDefinitions(catalog.page);
  const savedIds = Array.isArray(options.chartIds)
    ? options.chartIds.filter(
        (id): id is string => typeof id === 'string' && choices.some((choice) => choice.id === id)
      )
    : [];
  const tickedIds = assigned
    ? listedAssignedCharts(records ?? [], catalog).map((chart) => chart.slug)
    : savedIds.length > 0
      ? savedIds
      : choices.map((choice) => choice.id);
  const defaultChartId = assigned
    ? assignedDefaultChartId(catalog, tickedIds)
    : typeof options.chartId === 'string' && tickedIds.includes(options.chartId)
      ? options.chartId
      : tickedIds[0] ?? '';
  const ready = !assigned || records !== undefined;

  function selectGroup(value: string) {
    // Picking the same Group again keeps what was unticked in it.
    if (value && value === catalog.page) return;
    const next = { ...options };
    delete next.chartIds;
    delete next.hiddenChartIds;
    if (value) next.page = value;
    else delete next.page;
    onChange(next);
  }

  function toggleChart(id: string) {
    if (assigned) {
      onChange(toggleAssignedChart(options, catalog, records ?? [], id));
      return;
    }
    const nextIds = tickedIds.includes(id)
      ? tickedIds.filter((ticked) => ticked !== id)
      : [...tickedIds, id];
    const chartIds = nextIds.length > 0 ? nextIds : [id];
    onChange({
      ...options,
      chartIds,
      chartId: chartIds.includes(defaultChartId) ? defaultChartId : chartIds[0],
    });
  }

  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <Labeled label="Group">
          <SelectPicker
            className="w-full"
            value={catalog.page ?? ''}
            onChange={selectGroup}
            aria-label="Chart group"
            options={[
              { value: '', label: 'All charts' },
              { value: 'overview', label: 'Overview' },
              { value: 'battery', label: 'Battery' },
              { value: 'charging', label: 'Charging' },
              { value: 'efficiency', label: 'Efficiency' },
              { value: 'trips', label: 'Trips' },
            ]}
          />
        </Labeled>
        <Labeled label="Default chart">
          <SelectPicker
            className="w-full"
            value={defaultChartId}
            onChange={(value) => onChange({ ...options, chartId: value })}
            aria-label="Default chart"
            disabled={!ready}
            options={choices
              .filter((choice) => !assigned || tickedIds.includes(choice.id))
              .map((choice) => ({ value: choice.id, label: choice.title }))}
          />
        </Labeled>
      </div>
      {children}
      <div className="rounded-lg border border-border bg-bg-elevated p-2">
        <div className="mb-1 flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-fg-secondary">Available charts</span>
          {ready ? (
            <span className="text-[10px] text-fg-tertiary">{tickedIds.length} selected</span>
          ) : null}
        </div>
        {ready ? (
          <div className="grid max-h-44 gap-1 overflow-y-auto pr-1">
            {choices.map((choice) => (
              <label
                key={choice.id}
                className="flex cursor-pointer items-start gap-2 rounded-md px-1.5 py-1.5 text-xs text-fg-secondary hover:bg-bg-surface/30"
              >
                <input
                  type="checkbox"
                  checked={tickedIds.includes(choice.id)}
                  onChange={() => toggleChart(choice.id)}
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--rm-accent)]"
                />
                <span className="grid gap-0.5">
                  <span className="font-medium text-fg">{choice.title}</span>
                  {choice.description ? (
                    <span className="text-[11px] text-fg-tertiary">{choice.description}</span>
                  ) : null}
                </span>
              </label>
            ))}
          </div>
        ) : (
          <p className="px-1.5 py-1.5 text-[11px] text-fg-tertiary">
            {effective.isError ? 'Charts unavailable' : 'Loading charts…'}
          </p>
        )}
      </div>
    </>
  );
}
