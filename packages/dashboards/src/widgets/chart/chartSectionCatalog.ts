import { useEffectiveCharts } from '@riviamigo/hooks';
import type { ChartRecord } from '@riviamigo/types';
import { chartPlacementSlug } from '@riviamigo/ui/lib/chartPlacement';
import { useUnitPreferencesVersion } from '@riviamigo/ui/lib/useUnitPreferencesVersion';
import {
  getChartDefinitions,
  getChartOptions,
  type DashboardChartPage,
} from '../../charts/catalog';
import { unitAwareTitle } from '../../charts/unitAwareTitle';
import type { WidgetInstance } from '../../schema';

/**
 * Which charts a dashboard Charts section (`chart/catalog` widget) can show.
 *
 * The section widget, the Linked chart editor on sensor cards, and the card's
 * view-mode link all read availability from here, so a card can only link to a
 * chart its section would actually list in its dropdown.
 */

export const CHART_SECTION_COMPONENT_TYPE = 'chart';
export const CHART_SECTION_DEFINITION_ID = 'catalog';

export type ChartSectionCatalogMode = 'assigned' | 'fixed' | 'legacy';

export interface ChartSectionCatalog {
  page?: DashboardChartPage;
  catalogMode: ChartSectionCatalogMode;
  /** Bundled chart ids a fixed or legacy section lists (its Available charts). */
  chartIds: string[];
  /** The section's configured Default chart, before any viewer favorite. */
  chartId: string;
  /** Slugs an assigned section shows even while the chart is disabled. */
  requiredChartSlugs: string[];
}

export interface ChartSectionChartOption {
  value: string;
  label: string;
}

export type ChartSectionChartsStatus = 'none' | 'loading' | 'error' | 'ready';

export interface ChartSectionCharts {
  status: ChartSectionChartsStatus;
  charts: ChartSectionChartOption[];
}

const LEGACY_CHART_ID_ALIASES: Record<string, string> = {
  'range-history': 'soc-history',
};

export function normalizeChartId(chartId: string) {
  return LEGACY_CHART_ID_ALIASES[chartId] ?? chartId;
}

export function isDashboardChartPage(value: unknown): value is DashboardChartPage {
  return (
    value === 'overview' ||
    value === 'battery' ||
    value === 'charging' ||
    value === 'efficiency' ||
    value === 'trips'
  );
}

export function isChartSectionWidget(widget: WidgetInstance): boolean {
  return (
    widget.componentType === CHART_SECTION_COMPONENT_TYPE &&
    widget.definitionId === CHART_SECTION_DEFINITION_ID
  );
}

interface RawChartSectionOptions {
  chartId?: unknown;
  chartIds?: unknown;
  page?: unknown;
  managed?: unknown;
  catalogMode?: unknown;
  requiredChartSlugs?: unknown;
}

export function readChartSectionCatalog(instance: WidgetInstance): ChartSectionCatalog {
  const options = (instance.options ?? {}) as RawChartSectionOptions;
  const managed = instance.managed === true || options.managed === true;
  const page = isDashboardChartPage(options.page) ? options.page : undefined;
  const catalogMode: ChartSectionCatalogMode =
    options.catalogMode === 'assigned' ||
    options.catalogMode === 'fixed' ||
    options.catalogMode === 'legacy'
      ? options.catalogMode
      : page
        ? 'assigned'
        : options.chartIds
          ? 'fixed'
          : managed
            ? 'assigned'
            : 'legacy';
  const pageDefinitions = getChartDefinitions(page);
  const validIds = new Set(pageDefinitions.map((definition) => definition.id));
  const chartIds = managed
    ? pageDefinitions.map((definition) => definition.id)
    : Array.isArray(options.chartIds)
      ? [
          ...new Set(
            options.chartIds
              .filter((id): id is string => typeof id === 'string')
              .map(normalizeChartId)
              .filter((id) => validIds.has(id))
          ),
        ]
      : [];
  const fallbackIds =
    chartIds.length > 0 ? chartIds : pageDefinitions.map((definition) => definition.id);
  const pageDefaultChartId = page === 'overview' ? 'projected-range-mileage' : undefined;
  const fallbackChartId =
    (pageDefaultChartId && fallbackIds.includes(pageDefaultChartId)
      ? pageDefaultChartId
      : fallbackIds[0]) ??
    getChartDefinitions()[0]?.id ??
    'projected-range-mileage';
  const configuredChartId =
    typeof options.chartId === 'string' ? normalizeChartId(options.chartId) : undefined;
  const chartId =
    configuredChartId && validIds.has(configuredChartId) ? configuredChartId : fallbackChartId;

  return {
    ...(page ? { page } : {}),
    catalogMode,
    chartIds: fallbackIds,
    chartId,
    requiredChartSlugs: Array.isArray(options.requiredChartSlugs)
      ? options.requiredChartSlugs.filter((slug): slug is string => typeof slug === 'string')
      : [],
  };
}

/** The chart placement an assigned section resolves its charts from. */
export function chartSectionPlacement(
  catalog: Pick<ChartSectionCatalog, 'page'>,
  dashboardSlug: string | null | undefined
): string | null {
  const slug = catalog.page ?? dashboardSlug;
  return slug ? chartPlacementSlug(slug) : null;
}

/** Assigned records the section lists: enabled ones, plus any it requires. */
export function availableAssignedCharts(
  records: readonly ChartRecord[],
  requiredChartSlugs: readonly string[]
): ChartRecord[] {
  return records.filter(
    (chart) => chart.isEnabled || requiredChartSlugs.includes(chart.slug)
  );
}

/** Bundled chart options a fixed or legacy section lists. */
export function fixedChartSectionOptions(
  catalog: Pick<ChartSectionCatalog, 'page' | 'chartIds'>
): ChartSectionChartOption[] {
  return getChartOptions(catalog.page).filter((option) => catalog.chartIds.includes(option.value))
    .map((option) => ({ ...option, label: unitAwareTitle(option.label) }));
}

/**
 * The charts a Charts section offers in its dropdown. An assigned section reads
 * the signed-in user's effective charts for its placement (bundled charts and
 * personal charts from Settings > Charts assigned to that group), shared with
 * the section's own query.
 */
export function useChartSectionCharts(
  section: WidgetInstance | null,
  dashboardSlug: string | null | undefined
): ChartSectionCharts {
  const catalog = section && isChartSectionWidget(section) ? readChartSectionCatalog(section) : null;
  const assigned = catalog?.catalogMode === 'assigned';
  const effective = useEffectiveCharts(
    catalog && assigned ? chartSectionPlacement(catalog, dashboardSlug) : null
  );

  // Chart names can carry the distance unit.
  useUnitPreferencesVersion();

  if (!catalog) return { status: 'none', charts: [] };
  if (!assigned) return { status: 'ready', charts: fixedChartSectionOptions(catalog) };
  if (effective.data !== undefined) {
    return {
      status: 'ready',
      charts: availableAssignedCharts(effective.data, catalog.requiredChartSlugs).map((chart) => ({
        value: chart.slug,
        label: unitAwareTitle(chart.name),
      })),
    };
  }
  return { status: effective.isError ? 'error' : 'loading', charts: [] };
}
