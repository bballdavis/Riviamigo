import React from 'react';
import { ChartColumn, Map as MapIcon } from 'lucide-react';
import { useUpdateTripsView, useUserPreferences } from '@riviamigo/hooks';
import type { TripsViewPreference } from '@riviamigo/types';
import { SegmentedControl } from '@riviamigo/ui/primitives';
import { DASHBOARD_GRID_COLUMNS, layoutsOverlap } from './dashboardModel';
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

/** The two cards that share a place, or null when there is nothing to swap. */
export function findTripsViewPair(
  dashboardSlug: string | undefined,
  widgets: readonly WidgetInstance[],
): TripsViewPair | null {
  if (dashboardSlug !== TRIPS_DASHBOARD_SLUG) return null;
  const sections = widgets.filter(isChartSectionWidget);
  const charts = sections.find((widget) => widget.options?.['page'] === 'trips') ?? sections[0];
  const map = widgets.find((widget) => widget.definitionId === 'trips.map');
  return charts && map ? { charts, map } : null;
}

/**
 * The layout with the pair folded into one full-width place where the upper
 * card starts. It is as tall as the taller card, so nothing below moves when
 * the view changes. Cards above stay put; the rest close up under it.
 */
export function foldTripsViewPair(
  widgets: readonly WidgetInstance[],
  { charts, map }: TripsViewPair,
): { slot: WidgetLayout; others: WidgetInstance[] } {
  const top = Math.min(charts.layout.y, map.layout.y);
  const rest = widgets.filter((widget) => widget.id !== charts.id && widget.id !== map.id);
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

/**
 * The view on screen: null until the account's saved choice is known, so the
 * wrong card never shows first. After that only the person changes it.
 */
export function useTripsView() {
  const preferences = useUserPreferences();
  const { mutate: save } = useUpdateTripsView();
  const [view, setView] = React.useState<TripsViewPreference | null>(null);
  // The browser's saved copy can be older than a choice made on another device.
  const waiting = preferences.isFetching && (preferences.data === undefined || preferences.isStale);
  if (view === null && !waiting) {
    // Older servers do not send the field.
    setView(preferences.data?.trips_view === 'map' ? 'map' : 'charts');
  }

  const choose = React.useCallback((next: TripsViewPreference) => {
    setView(next);
    save(next);
  }, [save]);
  /** Shows the charts for this visit without saving that. */
  const showCharts = React.useCallback(() => setView('charts'), []);
  return { view, choose, showCharts };
}

const VIEW_OPTIONS = ([
  { value: 'charts', text: 'Charts', Icon: ChartColumn },
  { value: 'map', text: 'Map', Icon: MapIcon },
] as const).map(({ value, text, Icon }) => ({
  value,
  label: (
    <span className="inline-flex items-center justify-center gap-1.5">
      <Icon className="h-4 w-4" aria-hidden="true" />
      {text}
    </span>
  ),
}));

export function TripsViewToggle({
  view,
  onChange,
}: {
  view: TripsViewPreference;
  onChange: (view: TripsViewPreference) => void;
}) {
  return (
    <SegmentedControl
      label="Trips view"
      value={view}
      options={VIEW_OPTIONS}
      onChange={onChange}
      className="rounded-lg p-0.5 sm:h-9"
      optionClassName="min-w-24 rounded-md sm:h-full"
    />
  );
}
