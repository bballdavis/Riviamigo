import type { ChartDefinitionV1 } from '@riviamigo/types';
import { BUNDLED_RENDERER_CAPABILITIES } from './catalog';

/** The ways a chart with a view switch can be drawn: ranked bars, or distance bars under an efficiency line. */
export const CHART_VIEWS = ['bar', 'bar-line'] as const;
export type ChartView = (typeof CHART_VIEWS)[number];

export const CHART_VIEW_LABELS: Record<ChartView, string> = {
  bar: 'Bar chart',
  'bar-line': 'Bar + line chart',
};

const VIEW_CHART_SLUGS = new Set(
  BUNDLED_RENDERER_CAPABILITIES.filter((capability) => capability.viewSwitch).map((capability) => capability.slug),
);

/** Whether a chart can be switched between views, and so has a default view to set. */
export function supportsChartView(slug: string | null | undefined): boolean {
  return slug != null && VIEW_CHART_SLUGS.has(slug);
}

export function isChartView(value: unknown): value is ChartView {
  return typeof value === 'string' && (CHART_VIEWS as readonly string[]).includes(value);
}

/** The view a chart opens with. Charts saved without one, the app default included, open as bars. */
export function chartViewOf(definition: Pick<ChartDefinitionV1, 'sources'>): ChartView {
  const view = definition.sources[0]?.params.view;
  return isChartView(view) ? view : 'bar';
}

/** Sets the default view. Bars are stored as no setting, so choosing them again matches the app default. */
export function withChartView<T extends Pick<ChartDefinitionV1, 'sources'>>(definition: T, view: ChartView): T {
  return {
    ...definition,
    sources: definition.sources.map((source, index) => {
      if (index !== 0) return source;
      const params = { ...source.params };
      delete params.view;
      return { ...source, params: view === 'bar' ? params : { ...params, view } };
    }),
  };
}
