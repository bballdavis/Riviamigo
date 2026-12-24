import type { ChartDefinitionV1 } from '@riviamigo/types';
import { CHART_PERIODS, type ChartPeriod } from '@riviamigo/ui/lib/chartPeriods';
import { BUNDLED_RENDERER_CAPABILITIES } from './catalog';

const PERIOD_CHART_SLUGS = new Set(
  BUNDLED_RENDERER_CAPABILITIES.filter((capability) => capability.periodGrouping).map((capability) => capability.slug),
);

/** Whether a chart adds days up into weeks and months, and so has a default period to set. */
export function supportsPeriodGrouping(slug: string | null | undefined): boolean {
  return slug != null && PERIOD_CHART_SLUGS.has(slug);
}

export function isChartPeriod(value: unknown): value is ChartPeriod {
  return typeof value === 'string' && (CHART_PERIODS as readonly string[]).includes(value);
}

/** The period a chart opens with. Charts saved without one open by day. */
export function periodGroupingOf(definition: Pick<ChartDefinitionV1, 'sources'>): ChartPeriod {
  const grouping = definition.sources[0]?.params.grouping;
  return isChartPeriod(grouping) ? grouping : 'day';
}

export function withPeriodGrouping<T extends Pick<ChartDefinitionV1, 'sources'>>(definition: T, grouping: ChartPeriod): T {
  return {
    ...definition,
    sources: definition.sources.map((source, index) =>
      index === 0 ? { ...source, params: { ...source.params, grouping } } : source,
    ),
  };
}
