import type { ChartDefinitionV1 } from '@riviamigo/types';

/** The trailing windows the Efficiency Trend's rolling average can use. */
export const EFFICIENCY_TREND_WINDOWS = ['24h', '7d', '30d'] as const;
export type EfficiencyTrendWindow = (typeof EFFICIENCY_TREND_WINDOWS)[number];

/** A chart without a saved window, the bundled one included, averages over 7 days. */
export const DEFAULT_EFFICIENCY_TREND_WINDOW: EfficiencyTrendWindow = '7d';

const WINDOW_LABELS: Record<EfficiencyTrendWindow, { option: string; series: string }> = {
  '24h': { option: '24 hours', series: '24-hour avg' },
  '7d': { option: '7 days', series: '7-day avg' },
  '30d': { option: '30 days', series: '30-day avg' },
};

/** Labels the bundled definition and earlier versions gave the rolling series. */
const STOCK_SERIES_LABELS = new Set(Object.values(WINDOW_LABELS).map((labels) => labels.series));

export function isEfficiencyTrendWindow(value: unknown): value is EfficiencyTrendWindow {
  return typeof value === 'string' && (EFFICIENCY_TREND_WINDOWS as readonly string[]).includes(value);
}

/** The window a chart definition asks `efficiency.trend` for; anything else is the default. */
export function efficiencyTrendWindowOf(definition: Pick<ChartDefinitionV1, 'sources'>): EfficiencyTrendWindow {
  const window = definition.sources.find((source) => source.sourceId === 'efficiency.trend')?.params.window;
  return isEfficiencyTrendWindow(window) ? window : DEFAULT_EFFICIENCY_TREND_WINDOW;
}

/** Sets the window on every `efficiency.trend` binding of a definition. */
export function withEfficiencyTrendWindow<T extends Pick<ChartDefinitionV1, 'sources'>>(
  definition: T,
  window: EfficiencyTrendWindow,
): T {
  return {
    ...definition,
    sources: definition.sources.map((source) =>
      source.sourceId === 'efficiency.trend' ? { ...source, params: { ...source.params, window } } : source,
    ),
  };
}

export function efficiencyTrendWindowOptionLabel(window: EfficiencyTrendWindow) {
  return WINDOW_LABELS[window].option;
}

/**
 * The rolling series' legend and tooltip label. A stock label names the
 * window the line actually uses; a label the owner wrote is kept.
 */
export function efficiencyTrendSeriesLabel(label: string, window: EfficiencyTrendWindow) {
  return !label.trim() || STOCK_SERIES_LABELS.has(label) ? WINDOW_LABELS[window].series : label;
}
