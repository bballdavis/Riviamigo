import React from 'react';
import { DASHBOARD_GRID_COLUMNS, DASHBOARD_ROW_HEIGHT } from './dashboardModel';
import { WidgetChrome } from './WidgetChrome';
import { getWidgetForInstance, type WidgetCtx } from './registry';
import type { WidgetInstance } from './schema';
import { findTripsViewPair, foldTripsViewPair, TripsViewToggle, useTripsView, type TripsViewPair } from './tripsView';
import { DashboardChartLinkProvider } from './widgets/chart/chartLinks';
import { ChartPickMemoryContext } from './widgets/chart/useFavoriteChartSelection';
import { TripPeriodChip } from './widgets/table/TripPeriodChip';

/*
 * The view grid has three tiers, chosen by the grid's own width (a container
 * query on `dashboard`), not the viewport, because the app sidebar takes
 * width from the dashboard on wide screens:
 *
 * - Stack, under 34rem: one column. Charts get a capped height and other
 *   widgets grow to fit their content.
 * - Reflow, from 34rem: widgets flow in reading order across 12 columns,
 *   each spanning a third, half or the full width by its saved size (see
 *   `reflowColumnSpan`); a row they do not fill is shared equally. Every cell starts at its saved height, and widgets
 *   other than charts grow taller to fit, so content never clips. This is the tier for
 *   foldables, tablets, phones in landscape and narrow desktop windows.
 * - Layout, from 58rem: the saved 12-column layout with fixed row heights.
 *   58rem is where the Vehicle Overview card reaches its full layout and four
 *   quarter-width sensor chips fit their values. The one exception is a
 *   widget that grows to fit (`growsToFit`, such as a table with a long page of
 *   rows): the rows under it grow to hold its content, so it never runs past
 *   its cell over what lies below. The other cells are size-contained, so
 *   only that content can change a row's height.
 */
const DASHBOARD_GRID_GAP = 16;
const STACK_CELL_MAX_HEIGHT = 480;

/**
 * The columns, out of 12, a widget spans in the reflow tier: a third for the
 * narrowest widgets, half for quarter- and third-width ones and for short
 * half-width ones such as sensor chips, and the full width for everything
 * else, since a half-width chart, map or table is too cramped at these sizes.
 */
export function reflowColumnSpan({ w, h }: Pick<WidgetInstance['layout'], 'w' | 'h'>): number {
  if (w <= 2) return 4;
  if (w <= 4) return 6;
  if (w <= 6 && h <= 3) return 6;
  return DASHBOARD_GRID_COLUMNS;
}

/**
 * The span of each widget, in order, in the reflow tier. Widgets that end up on
 * a row they do not fill share it equally, so one left by itself takes the
 * full width instead of leaving a hole beside it.
 */
export function reflowColumnSpans(ordered: readonly WidgetInstance[]): number[] {
  const spans = ordered.map((widget) => reflowColumnSpan(widget.layout));
  const filled: number[] = [];
  let row: number[] = [];
  let used = 0;
  const closeRow = () => {
    filled.push(...(used < DASHBOARD_GRID_COLUMNS ? row.map(() => DASHBOARD_GRID_COLUMNS / row.length) : row));
    row = [];
    used = 0;
  };
  for (const span of spans) {
    if (used + span > DASHBOARD_GRID_COLUMNS) closeRow();
    row.push(span);
    used += span;
  }
  if (row.length > 0) closeRow();
  return filled;
}

/**
 * Widgets in reading order: top to bottom, then left to right, except that
 * of widgets starting on the same row the taller comes first. A tall card
 * saved beside a block of chips (the Charging page's live charging card)
 * then leads the stack on a narrow screen instead of landing between chips.
 */
export function orderWidgetsForReading(widgets: readonly WidgetInstance[]): WidgetInstance[] {
  return [...widgets].sort(
    (a, b) => a.layout.y - b.layout.y || b.layout.h - a.layout.h || a.layout.x - b.layout.x,
  );
}

const GRID_CLASS = [
  'grid grid-cols-1 gap-4',
  '@min-[34rem]/dashboard:grid-cols-12',
  // Rows are at least one row high and grow only for a `growsToFit` widget.
  '@min-[58rem]/dashboard:auto-rows-[minmax(var(--dashboard-row-height),auto)]',
].join(' ');

const CELL_PLACEMENT_CLASS = [
  '@min-[34rem]/dashboard:[grid-column:span_var(--dashboard-reflow-span)]',
  '@min-[58rem]/dashboard:[grid-column:var(--dashboard-layout-column)]',
  '@min-[58rem]/dashboard:[grid-row:var(--dashboard-layout-row)]',
].join(' ');

// Charts take a definite height, since they fill whatever box they are
// given; other widgets take a minimum and grow to fit their content.
const CHART_CELL_SIZE_CLASS = 'h-[var(--dashboard-stack-height)] @min-[34rem]/dashboard:h-[var(--dashboard-cell-height)] @min-[58rem]/dashboard:h-auto';
// A linked card scrolls its Charts section into view; the margin keeps the
// section clear of the fixed mobile header (3.5rem plus the top safe area).
const CHART_CELL_SCROLL_CLASS = 'scroll-mt-[calc(4.5rem+env(safe-area-inset-top,0px))] lg:scroll-mt-4';
const CONTENT_CELL_SIZE_CLASS = 'min-h-[var(--dashboard-stack-height)] @min-[34rem]/dashboard:min-h-[var(--dashboard-cell-height)] @min-[58rem]/dashboard:min-h-0';
// In the layout tier a cell that does not grow to fit takes no height from its
// content, so it fills the rows it spans, and a row grows only for a widget
// that asked to.
const FIXED_CELL_CLASS = '@min-[58rem]/dashboard:[contain:size]';

/*
 * Two cards sharing a place get one cell with the toggle in a row above the
 * card. The row adds to the saved height rather than taking it from the card,
 * and the height is definite in every tier, so both cards fill the same box.
 */
const SHARED_CELL_CLASS = [
  'flex flex-col [--dashboard-toggle-row:3.75rem] sm:[--dashboard-toggle-row:3rem]',
  'h-[calc(var(--dashboard-stack-height)+var(--dashboard-toggle-row))]',
  '@min-[34rem]/dashboard:h-[calc(var(--dashboard-cell-height)+var(--dashboard-toggle-row))]',
  '@min-[58rem]/dashboard:h-auto @min-[58rem]/dashboard:min-h-[calc(var(--dashboard-cell-height)+var(--dashboard-toggle-row))]',
  CHART_CELL_SCROLL_CLASS,
].join(' ');

function cellStyle(widget: WidgetInstance, reflowSpan: number): React.CSSProperties {
  const { x, y, w, h } = widget.layout;
  return {
    '--dashboard-stack-height': `${Math.min(h * DASHBOARD_ROW_HEIGHT, STACK_CELL_MAX_HEIGHT)}px`,
    '--dashboard-cell-height': `${h * DASHBOARD_ROW_HEIGHT + (h - 1) * DASHBOARD_GRID_GAP}px`,
    '--dashboard-reflow-span': String(reflowSpan),
    '--dashboard-layout-column': `${x + 1} / span ${w}`,
    '--dashboard-layout-row': `${y + 1} / span ${h}`,
  } as React.CSSProperties;
}

function growsToFit(widget: WidgetInstance) {
  return widget.componentType !== 'chart' && getWidgetForInstance(widget)?.growsToFit === true;
}

export interface DashboardGridProps {
  widgets: readonly WidgetInstance[];
  ctx: WidgetCtx;
}

const DEFERRED_CUSTOM_WIDGETS = new Set([
  'trips.map',
  'trips.table',
  'charging.sessions.table',
]);

function shouldDeferWidget(widget: WidgetInstance) {
  return widget.componentType === 'chart' ||
    (widget.componentType === 'custom' && DEFERRED_CUSTOM_WIDGETS.has(widget.definitionId));
}

function DeferredWidget({
  enabled,
  children,
}: {
  enabled: boolean;
  children: React.ReactNode;
}) {
  const [visible, setVisible] = React.useState(!enabled);
  const boundaryRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    if (!enabled || visible) return;
    const element = boundaryRef.current;
    if (!element || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '320px 0px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [enabled, visible]);

  return (
    <div ref={boundaryRef} className="h-full min-h-[inherit]">
      {visible ? children : (
        <WidgetLoading />
      )}
    </div>
  );
}

function WidgetLoading() {
  return (
    <div className="h-full min-h-[10rem] animate-pulse rounded-xl border border-border bg-bg-surface" aria-label="Widget loading" />
  );
}

export function DashboardGrid({ widgets, ctx }: DashboardGridProps) {
  const pair = React.useMemo(() => findTripsViewPair(ctx.dashboardSlug, widgets), [ctx.dashboardSlug, widgets]);
  return pair
    ? <TripsDashboardGrid widgets={widgets} ctx={ctx} pair={pair} />
    : <DashboardGridCells widgets={widgets} linkWidgets={widgets} ctx={ctx} />;
}

/** The Trips dashboard, with its charts and map taking turns in one cell. */
function TripsDashboardGrid({ widgets, ctx, pair }: DashboardGridProps & { pair: TripsViewPair }) {
  const { view, choose, showCharts } = useTripsView(ctx);
  const [chartPicks] = React.useState(() => new Map());
  const shown = view === 'map' ? pair.map : pair.charts;
  const cells = React.useMemo(() => {
    const { slot, others } = foldTripsViewPair(widgets, pair);
    return [...others, { ...shown, layout: slot }];
  }, [widgets, pair, shown]);
  const onOpenSection = React.useCallback((sectionWidgetId: string) => {
    if (sectionWidgetId === pair.charts.id) showCharts();
  }, [pair.charts.id, showCharts]);
  // Trip History names and clears a picked bar; without it that has to happen here.
  const hasTripTable = widgets.some((widget) => widget.definitionId === 'trips.table');

  return (
    <ChartPickMemoryContext.Provider value={chartPicks}>
      <DashboardGridCells
        widgets={cells}
        linkWidgets={widgets}
        ctx={ctx}
        onOpenSection={onOpenSection}
        shared={{
          widgetId: shown.id,
          memberIds: [pair.charts.id, pair.map.id],
          loading: view === null,
          toolbar: view === null ? null : (
            <>
              <TripsViewToggle view={view} onChange={choose} />
              {hasTripTable ? null : <TripPeriodChip ctx={ctx} />}
            </>
          ),
        }}
      />
    </ChartPickMemoryContext.Provider>
  );
}

interface SharedCell {
  /** The widget showing in the cell. */
  widgetId: string;
  /** Every widget that takes turns in it. */
  memberIds: string[];
  loading: boolean;
  toolbar: React.ReactNode;
}

function DashboardGridCells({
  widgets,
  linkWidgets,
  ctx,
  onOpenSection,
  shared,
}: DashboardGridProps & {
  /** Widgets a card can link to, including one that is not showing. */
  linkWidgets: readonly WidgetInstance[];
  onOpenSection?: (sectionWidgetId: string) => void;
  shared?: SharedCell;
}) {
  // Reading order in the DOM is the flow order for the stack and reflow
  // tiers, and the keyboard order in every tier.
  const ordered = React.useMemo(() => orderWidgetsForReading(widgets), [widgets]);
  const reflowSpans = React.useMemo(() => reflowColumnSpans(ordered), [ordered]);
  const gridRef = React.useRef<HTMLDivElement | null>(null);

  return (
    <DashboardChartLinkProvider
      widgets={linkWidgets}
      dashboardSlug={ctx.dashboardSlug}
      rootRef={gridRef}
      onOpenSection={onOpenSection}
    >
      <div className="@container/dashboard">
        <div
          ref={gridRef}
          className={GRID_CLASS}
          data-dashboard-grid="view"
          style={{ '--dashboard-row-height': `${DASHBOARD_ROW_HEIGHT}px` } as React.CSSProperties}
        >
          {ordered.map((widget, index) => {
            const cellProps = {
              'data-widget-id': widget.id,
              'data-widget-type': widget.componentType,
              'data-widget-definition': widget.definitionId,
              style: cellStyle(widget, reflowSpans[index]!),
            };
            if (shared?.widgetId === widget.id) {
              // The toggle already names the map, so its title is not repeated. A
              // Charts section keeps its own: its header shows it without a picker.
              const instance = { ...widget };
              if (widget.componentType !== 'chart') delete instance.title;
              return (
                // One key for both cards keeps the toggle, and focus on it, in place.
                <div
                  key={shared.memberIds.join(' ')}
                  {...cellProps}
                  data-widget-slot={shared.memberIds.join(' ')}
                  aria-busy={shared.loading || undefined}
                  className={`${CELL_PLACEMENT_CLASS} ${SHARED_CELL_CLASS} ${FIXED_CELL_CLASS}`}
                >
                  <div className="flex h-[var(--dashboard-toggle-row)] shrink-0 items-start justify-between gap-3">
                    {shared.toolbar}
                  </div>
                  <div className="min-h-0 flex-1">
                    <DeferredWidget enabled={shouldDeferWidget(widget)}>
                      {shared.loading
                        ? <WidgetLoading />
                        : <WidgetChrome key={widget.id} instance={instance} ctx={ctx} mode="view" />}
                    </DeferredWidget>
                  </div>
                </div>
              );
            }
            return (
              <div
                key={widget.id}
                {...cellProps}
                className={[
                  CELL_PLACEMENT_CLASS,
                  widget.componentType === 'chart' ? `${CHART_CELL_SIZE_CLASS} ${CHART_CELL_SCROLL_CLASS}` : CONTENT_CELL_SIZE_CLASS,
                  growsToFit(widget) ? '' : FIXED_CELL_CLASS,
                ].filter(Boolean).join(' ')}
                data-grows-to-fit={growsToFit(widget) ? 'true' : undefined}
              >
                <DeferredWidget enabled={shouldDeferWidget(widget)}>
                  <WidgetChrome instance={widget} ctx={ctx} mode="view" />
                </DeferredWidget>
              </div>
            );
          })}
        </div>
      </div>
    </DashboardChartLinkProvider>
  );
}
