/**
 * Chart placements name the pages that list a chart. They match the dashboard
 * slugs, except that the Overview dashboard is saved as `dashboard` while its
 * charts are placed on `overview`.
 */
const OVERVIEW_DASHBOARD_SLUG = 'dashboard';
const OVERVIEW_PLACEMENT = 'overview';

/** The placement for a dashboard slug, or for a placement saved with that slug. */
export function chartPlacementSlug(slug: string): string {
  return slug === OVERVIEW_DASHBOARD_SLUG ? OVERVIEW_PLACEMENT : slug;
}

/** Every spelling a saved chart may use for a placement, the current one first. */
export function storedPlacementSlugs(placement: string): string[] {
  return placement === OVERVIEW_PLACEMENT ? [placement, OVERVIEW_DASHBOARD_SLUG] : [placement];
}

/** Saved placements with each one spelled the current way, once, in order. */
export function normalizeChartPlacements(
  placements: ReadonlyArray<{ dashboardSlug: string }>,
): Array<{ dashboardSlug: string }> {
  return [...new Set(placements.map((placement) => chartPlacementSlug(placement.dashboardSlug)))]
    .sort()
    .map((dashboardSlug) => ({ dashboardSlug }));
}
