import React from 'react';
import { LinkedChartOptionSchema, type LinkedChartOption, type WidgetInstance } from '../../schema';
import { isChartSectionWidget, useChartSectionCharts } from './chartSectionCatalog';

/**
 * Linked charts: a dashboard card that opens a chart in a Charts section on
 * the same dashboard.
 *
 * The card stores `options.linkedChart = { sectionWidgetId, chartSlug }`. In
 * view mode the dashboard grid provides a small channel scoped to that one
 * dashboard; a linked card posts a request on it and the named Charts section
 * switches its on-screen chart. The request only drives the section's
 * session selection, never its Default chart or the viewer's starred
 * favorite. Edit mode renders no channel, so cards there are not links.
 */

export type { LinkedChartOption };

/** The stored link, or null when the option is missing or malformed. */
export function readLinkedChart(options: unknown): LinkedChartOption | null {
  if (!options || typeof options !== 'object') return null;
  const parsed = LinkedChartOptionSchema.safeParse((options as { linkedChart?: unknown }).linkedChart);
  return parsed.success ? parsed.data : null;
}

interface ChartLinkRequest {
  chartSlug: string;
  seq: number;
}

interface DashboardChartLinkChannel {
  /** Widgets shown on this dashboard right now. */
  widgets: readonly WidgetInstance[];
  dashboardSlug: string | undefined;
  requests: Readonly<Record<string, ChartLinkRequest>>;
  open: (link: LinkedChartOption) => void;
  settle: (sectionWidgetId: string, seq: number) => void;
}

const DashboardChartLinkContext = React.createContext<DashboardChartLinkChannel | null>(null);

export interface DashboardChartLinkProviderProps {
  widgets: readonly WidgetInstance[];
  dashboardSlug: string | undefined;
  /** The dashboard's grid; a section is found by its `data-widget-id` cell inside it. */
  rootRef: React.RefObject<HTMLElement | null>;
  children: React.ReactNode;
}

export function DashboardChartLinkProvider({
  widgets,
  dashboardSlug,
  rootRef,
  children,
}: DashboardChartLinkProviderProps) {
  const [requests, setRequests] = React.useState<Record<string, ChartLinkRequest>>({});
  const seqRef = React.useRef(0);

  const open = React.useCallback(
    (link: LinkedChartOption) => {
      seqRef.current += 1;
      const seq = seqRef.current;
      setRequests((current) => ({
        ...current,
        [link.sectionWidgetId]: { chartSlug: link.chartSlug, seq },
      }));
      const cell = findSectionCell(rootRef.current, link.sectionWidgetId);
      if (cell) scrollSectionIntoView(cell);
    },
    [rootRef]
  );

  const settle = React.useCallback((sectionWidgetId: string, seq: number) => {
    setRequests((current) => {
      if (current[sectionWidgetId]?.seq !== seq) return current;
      const next = { ...current };
      delete next[sectionWidgetId];
      return next;
    });
  }, []);

  const value = React.useMemo(
    () => ({ widgets, dashboardSlug, requests, open, settle }),
    [widgets, dashboardSlug, requests, open, settle]
  );

  return (
    <DashboardChartLinkContext.Provider value={value}>{children}</DashboardChartLinkContext.Provider>
  );
}

/**
 * Applies a linked card's request to a Charts section. The request waits
 * while the section is deferred or still loading its charts, is applied
 * through `selectChart` once the chart is listed, and is dropped silently
 * when the section cannot show that chart.
 */
export function useLinkedChartRequest({
  sectionWidgetId,
  chartIds,
  selectChart,
}: {
  /** Null opts this render out, such as an assigned section's outer shell. */
  sectionWidgetId: string | null;
  chartIds: readonly string[];
  selectChart: (chartId: string) => void;
}) {
  const channel = React.useContext(DashboardChartLinkContext);
  const request = sectionWidgetId ? channel?.requests[sectionWidgetId] : undefined;
  const available = request ? chartIds.includes(request.chartSlug) : false;
  const settle = channel?.settle;

  React.useEffect(() => {
    if (!request || !sectionWidgetId || !settle) return;
    if (available) selectChart(request.chartSlug);
    settle(sectionWidgetId, request.seq);
  }, [request, available, sectionWidgetId, selectChart, settle]);
}

export interface ResolvedChartLink {
  /** Accessible name of the card's link, e.g. "Show Battery Health chart in Battery Charts". */
  label: string;
  activate: () => void;
}

/**
 * Resolves a card's link in view mode and hands it to `children`, or null when
 * the card is not a link: no link stored, edit mode (no channel), or the
 * section or chart is gone, hidden, disabled, or unassigned. A stale link
 * never errors. Cards without a link skip the section's chart lookup entirely.
 */
export function ChartLinkResolver({
  instance,
  children,
}: {
  instance: WidgetInstance;
  children: (link: ResolvedChartLink | null) => React.ReactNode;
}) {
  const channel = React.useContext(DashboardChartLinkContext);
  const link = channel ? readLinkedChart(instance.options) : null;
  const section = link
    ? channel?.widgets.find(
        (widget) => widget.id === link.sectionWidgetId && isChartSectionWidget(widget)
      ) ?? null
    : null;
  if (!channel || !link || !section) return <>{children(null)}</>;
  return (
    <SectionChartLink
      section={section}
      chartSlug={link.chartSlug}
      dashboardSlug={channel.dashboardSlug}
      open={channel.open}
    >
      {children}
    </SectionChartLink>
  );
}

function SectionChartLink({
  section,
  chartSlug,
  dashboardSlug,
  open,
  children,
}: {
  section: WidgetInstance;
  chartSlug: string;
  dashboardSlug: string | undefined;
  open: (link: LinkedChartOption) => void;
  children: (link: ResolvedChartLink | null) => React.ReactNode;
}) {
  const { charts } = useChartSectionCharts(section, dashboardSlug);
  const chart = charts.find((option) => option.value === chartSlug);
  const sectionWidgetId = section.id;
  const label = chart
    ? `Show ${chart.label} chart in ${section.title?.trim() || 'Charts'}`
    : null;
  const resolved = React.useMemo<ResolvedChartLink | null>(
    () => (label ? { label, activate: () => open({ sectionWidgetId, chartSlug }) } : null),
    [label, open, sectionWidgetId, chartSlug]
  );
  return <>{children(resolved)}</>;
}

function findSectionCell(root: HTMLElement | null, sectionWidgetId: string): HTMLElement | null {
  if (!root) return null;
  for (const cell of root.querySelectorAll<HTMLElement>('[data-widget-id]')) {
    if (cell.dataset.widgetId === sectionWidgetId) return cell;
  }
  return null;
}

function prefersReducedMotion() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** Scrolls the section into view only when it is not already on screen. */
export function scrollSectionIntoView(cell: HTMLElement) {
  if (typeof window === 'undefined' || typeof cell.scrollIntoView !== 'function') return;
  const rect = cell.getBoundingClientRect();
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
  // The mobile header covers the top of the page; the cell's scroll margin
  // says by how much, so a section tucked under it counts as off screen.
  const topInset = Number.parseFloat(window.getComputedStyle(cell).scrollMarginTop) || 0;
  const visibleHeight = viewportHeight - topInset;
  const fits = rect.height <= visibleHeight;
  const onScreen = fits
    ? rect.top >= topInset && rect.bottom <= viewportHeight
    : rect.top >= topInset && rect.top <= topInset + visibleHeight / 2;
  if (onScreen) return;
  cell.scrollIntoView({
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    block: fits ? 'nearest' : 'start',
  });
}
