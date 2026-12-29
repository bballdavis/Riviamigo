import type { DashboardConfig, WidgetInstance } from './schema';
import { getSensorDefinition } from './widgets/sensor/sensorDefinitions';

/** Names a card was saved with before its figure was renamed, by the figure it shows. */
const RENAMED_TITLES: Record<string, { old: readonly string[]; now: string }> = {
  avg_efficiency: { old: ['Avg Consumption (net)', 'Avg Consumption'], now: 'Avg Efficiency' },
  avg_gross_efficiency: { old: ['Avg Consumption (gross)', 'Avg Gross Efficiency'], now: 'Efficiency Without Regen' },
  cost_per_mile: { old: ['Cost per Mile'], now: 'Energy Cost per Mile' },
};

function shownFigure(widget: WidgetInstance): string | null {
  const options = (widget.options ?? {}) as { dataSource?: unknown; metric?: unknown };
  const dataSource = options.dataSource ?? getSensorDefinition(widget.definitionId)?.dataSource ?? 'metric';
  if (dataSource === 'costPerMile') return 'cost_per_mile';
  if (dataSource !== 'metric') return null;
  return typeof options.metric === 'string' && options.metric ? options.metric : widget.definitionId;
}

/**
 * Titles are saved with each card, so a card keeps its old name after a rename.
 * A stock name for the figure the card shows becomes the current one; a title
 * someone wrote stays.
 */
export function upgradeStockTitles(config: DashboardConfig): DashboardConfig {
  return {
    ...config,
    widgets: config.widgets.map((widget) => {
      if (widget.componentType !== 'sensor' || !widget.title) return widget;
      const figure = shownFigure(widget);
      const renamed = figure ? RENAMED_TITLES[figure] : undefined;
      return renamed?.old.includes(widget.title) ? { ...widget, title: renamed.now } : widget;
    }),
  };
}
