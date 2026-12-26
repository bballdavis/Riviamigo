import React from 'react';
import { ChartColumn, Map as MapIcon } from 'lucide-react';
import { useUpdateTripsView, useUserPreferences } from '@riviamigo/hooks';
import type { TripsViewPreference } from '@riviamigo/types';
import { SegmentedControl } from '@riviamigo/ui/primitives';
import { getDefaultBySlug } from './defaults/index';
import { DASHBOARD_GRID_COLUMNS, layoutsOverlap } from './dashboardModel';
import type { WidgetCtx } from './registry';
import type { WidgetInstance, WidgetLayout } from './schema';
import { isChartSectionWidget } from './widgets/chart/chartSectionCatalog';

/**
 * The Trips dashboard shows its Charts section or its Trip Map, one at a time
 * in one place. Both stay in the saved layout: only the view grid folds them
 * together, so edit mode and saving never see it.
 */

const TRIPS_DASHBOARD_SLUG = 'trips';

export interface TripsViewPair {
  charts: WidgetInstance;
  map: WidgetInstance;
}

/**
 * The two cards that share a place, or null when there is nothing to swap. A
 * layout with a map but no charts, such as a personal copy saved before Trips
 * had any, borrows the built-in Charts section in the map's place.
 */
export function findTripsViewPair(
  dashboardSlug: string | undefined,
  widgets: readonly WidgetInstance[],
): TripsViewPair | null {
  if (dashboardSlug !== TRIPS_DASHBOARD_SLUG) return null;
  const sections = widgets.filter(isChartSectionWidget);
  const map = widgets.find((widget) => widget.definitionId === 'trips.map');
  if (!map) return null;
  const charts = sections.find((widget) => widget.options?.['page'] === 'trips') ?? sections[0];
  if (charts) return { charts, map };
  const builtIn = getDefaultBySlug(TRIPS_DASHBOARD_SLUG)?.widgets.find(isChartSectionWidget);
  return builtIn ? { charts: { ...builtIn, layout: map.layout }, map } : null;
}

/**
 * The layout with the pair folded into one full-width place where the upper
 * card starts. It is as tall as the taller card, so nothing below moves when
 * the view changes. Cards above stay put; the rest close up under it. Borrowed
 * charts take the map's own place, and nothing else moves.
 */
export function foldTripsViewPair(
  widgets: readonly WidgetInstance[],
  { charts, map }: TripsViewPair,
): { slot: WidgetLayout; others: WidgetInstance[] } {
  const top = Math.min(charts.layout.y, map.layout.y);
  const rest = widgets.filter((widget) => widget.id !== charts.id && widget.id !== map.id);
  if (!widgets.some((widget) => widget.id === charts.id)) return { slot: map.layout, others: rest };
  const above = rest.filter((widget) => widget.layout.y < top);
  const placed = above.map((widget) => widget.layout);
  const isFree = (layout: WidgetLayout) => !placed.some((other) => layoutsOverlap(layout, other));
  const settle = (layout: WidgetLayout, minY: number) => {
    let y = layout.y;
    while (!isFree({ ...layout, y })) y += 1;
    while (y > minY && isFree({ ...layout, y: y - 1 })) y -= 1;
    const next = { ...layout, y };
    placed.push(next);
    return next;
  };

  const slot = settle(
    { x: 0, y: top, w: DASHBOARD_GRID_COLUMNS, h: Math.max(charts.layout.h, map.layout.h) },
    top,
  );
  const below = rest
    .filter((widget) => widget.layout.y >= top)
    .sort((a, b) => a.layout.y - b.layout.y || a.layout.x - b.layout.x)
    .map((widget) => ({ ...widget, layout: settle(widget.layout, top) }));
  return { slot, others: [...above, ...below] };
}

/** How long the place may stay empty for the saved choice before opening without it. */
export const TRIPS_VIEW_WAIT_MS = 3_000;

/**
 * The view on screen: null while the account's saved choice loads, so the
 * wrong card does not show first. Once a view shows, only the person changes
 * it, so a late answer never swaps it. The page keeps it for the visit.
 */
export function useTripsView({ tripsView, setTripsView }: Pick<WidgetCtx, 'tripsView' | 'setTripsView'>) {
  const preferences = useUserPreferences();
  const { mutate: save } = useUpdateTripsView();
  // For a dashboard rendered outside the page shell.
  const [localView, setLocalView] = React.useState<TripsViewPreference | null>(null);
  const current = (setTripsView ? tripsView : localView) ?? null;
  const setView = setTripsView ?? setLocalView;

  // The browser's saved copy can be older than a choice made on another device.
  const waiting = current === null
    && preferences.isFetching && (preferences.data === undefined || preferences.isStale);
  const [waitedOut, setWaitedOut] = React.useState(false);
  React.useEffect(() => {
    setWaitedOut(false);
    if (!waiting) return;
    const timer = setTimeout(() => setWaitedOut(true), TRIPS_VIEW_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waiting]);

  // Older servers do not send the field.
  const saved: TripsViewPreference = preferences.data?.trips_view === 'charts' ? 'charts' : 'map';
  const view = current ?? (waiting && !waitedOut ? null : saved);
  React.useLayoutEffect(() => {
    if (current === null && view !== null) setView(view);
  }, [current, view, setView]);

  const choose = React.useCallback((next: TripsViewPreference) => {
    setView(next);
    save(next);
  }, [save, setView]);
  /** Shows the charts for this visit without saving that. */
  const showCharts = React.useCallback(() => setView('charts'), [setView]);
  return { view, choose, showCharts };
}

const VIEW_OPTIONS = ([
  { value: 'charts', text: 'Charts', Icon: ChartColumn },
  { value: 'map', text: 'Map', Icon: MapIcon },
] as const).map(({ value, text, Icon }) => ({
  value,
  title: text,
  label: (
    <span className="flex items-center justify-center gap-1.5">
      <Icon className="h-4 w-4" aria-hidden="true" />
      {/* A phone's row has the search field beside it, so there the icons stand alone. */}
      <span className="hidden @min-[34rem]/dashboard:inline">{text}</span>
    </span>
  ),
}));

/**
 * The Charts and Map toggle. It is drawn inside whichever card is showing, so
 * a switch replaces it. `focusHandoff`, shared by both, carries keyboard focus
 * from the one leaving to the one arriving.
 */
export function TripsViewToggle({
  view,
  onChange,
  focusHandoff,
}: {
  view: TripsViewPreference;
  onChange: (view: TripsViewPreference) => void;
  focusHandoff: React.RefObject<boolean>;
}) {
  const ref = React.useRef<HTMLDivElement | null>(null);
  React.useLayoutEffect(() => {
    const element = ref.current;
    if (focusHandoff.current) {
      focusHandoff.current = false;
      // Unless focus has gone somewhere else in the meantime.
      if (!document.activeElement || document.activeElement === document.body) {
        element?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
      }
    }
    return () => {
      if (element?.contains(document.activeElement)) focusHandoff.current = true;
    };
  }, [focusHandoff]);

  return (
    <div ref={ref} className="flex shrink-0">
      <SegmentedControl
        label="Trips view"
        value={view}
        options={VIEW_OPTIONS}
        onChange={onChange}
        className="h-11 gap-0 rounded-lg border-0 bg-bg-surface p-0 ring-1 ring-inset ring-border-strong sm:h-9"
        optionClassName="h-full min-h-0 w-11 px-0 focus-visible:ring-inset @min-[34rem]/dashboard:w-24"
      />
    </div>
  );
}
