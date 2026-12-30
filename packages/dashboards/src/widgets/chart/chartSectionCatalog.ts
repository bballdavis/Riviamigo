import { useEffectiveCharts } from '@riviamigo/hooks';
import type { ChartRecord } from '@riviamigo/types';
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
  /** The Default chart as saved, which can be a personal chart `chartId` cannot name. */
  configuredChartId?: string;
  /**
   * Slugs an assigned section was narrowed to, or null while it lists its whole
   * group. Only a list saved with `chartIdsNarrowed` counts: sections saved
   * before Available charts applied to groups hold partial `chartIds` that never
   * hid anything, and must keep listing everything.
   */
  narrowedTo: string[] | null;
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
  chartIdsNarrowed?: unknown;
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

  const narrowedTo =
    catalogMode === 'assigned' && options.chartIdsNarrowed === true && Array.isArray(options.chartIds)
      ? [...new Set(options.chartIds.filter((id): id is string => typeof id === 'string'))]
      : [];

  return {
    ...(page ? { page } : {}),
    catalogMode,
    chartIds: fallbackIds,
    chartId,
    ...(typeof options.chartId === 'string' ? { configuredChartId: options.chartId } : {}),
    narrowedTo: narrowedTo.length > 0 ? narrowedTo : null,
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
  return catalog.page ?? dashboardSlug ?? null;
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

/**
 * The available records an assigned section lists in its dropdown: all of them,
 * or the ones it was narrowed to. A section whose chosen charts are all gone,
 * disabled, or someone else's lists its whole group rather than nothing.
 */
export function listedAssignedCharts(
  records: readonly ChartRecord[],
  catalog: Pick<ChartSectionCatalog, 'narrowedTo' | 'requiredChartSlugs'>
): ChartRecord[] {
  const available = availableAssignedCharts(records, catalog.requiredChartSlugs);
  const { narrowedTo } = catalog;
  if (!narrowedTo) return available;
  const listed = available.filter((chart) => narrowedTo.includes(chart.slug));
  return listed.length > 0 ? listed : available;
}

/** The chart an assigned section opens on, before any viewer favorite. */
export function assignedDefaultChartId(
  catalog: Pick<ChartSectionCatalog, 'chartId' | 'configuredChartId'>,
  listedSlugs: readonly string[]
): string {
  const preferred = [catalog.configuredChartId, catalog.chartId];
  return preferred.find((slug) => slug !== undefined && listedSlugs.includes(slug)) ?? listedSlugs[0] ?? '';
}

/** Options with no Available charts choice, so the section lists its whole group. */
export function clearAvailableCharts(options: Record<string, unknown>): Record<string, unknown> {
  const next = { ...options };
  delete next.chartIds;
  delete next.chartIdsNarrowed;
  return next;
}

/**
 * An assigned section's options after ticking or unticking one of its
 * Available charts. Ticking every chart goes back to following the group, so
 * charts added later are listed again. The last ticked chart stays ticked.
 */
export function toggleAssignedChart(
  options: Record<string, unknown>,
  catalog: ChartSectionCatalog,
  records: readonly ChartRecord[],
  slug: string
): Record<string, unknown> {
  const available = availableAssignedCharts(records, catalog.requiredChartSlugs).map((chart) => chart.slug);
  const listed = listedAssignedCharts(records, catalog).map((chart) => chart.slug);
  const next = available.filter((id) => (id === slug ? !listed.includes(id) : listed.includes(id)));
  if (next.length === 0) return options;

  const defaultChartId = assignedDefaultChartId(catalog, listed);
  const base = next.includes(defaultChartId) ? options : { ...options, chartId: next[0] };
  if (next.length === available.length) return clearAvailableCharts(base);
  // Keep choices this editor cannot see, such as a chart that is disabled for now.
  const unseen = (catalog.narrowedTo ?? []).filter((id) => !available.includes(id));
  return { ...base, chartIds: [...next, ...unseen], chartIdsNarrowed: true };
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
 * personal charts from Settings > Charts assigned to that group), narrowed to
 * its Available charts, and shares the section's own query.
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
      charts: listedAssignedCharts(effective.data, catalog).map((chart) => ({
        value: chart.slug,
        label: unitAwareTitle(chart.name),
      })),
    };
  }
  return { status: effective.isError ? 'error' : 'loading', charts: [] };
}
