/**
 * The Trips page shows its Charts section or its Trip Map, one at a time, with
 * a toggle between them that is remembered on the account.
 */
import React from 'react';
import { act, render as baseRender, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TripRow } from '@riviamigo/ui/tables';
import chartSeeds from '../../../../packages/dashboards/src/charts/defaults/defaults.json';
import { DashboardRenderer, getDefaultBySlug, type DashboardConfig, type WidgetInstance } from '@riviamigo/dashboards';
import { findTripsViewPair, foldTripsViewPair, TRIPS_VIEW_WAIT_MS } from '../../../../packages/dashboards/src/tripsView';
import {
  getTripSelectionSnapshot,
  registerTripsInStore,
  resetTripSelection,
  toggleTripSelection,
  useTripSelection,
} from '../../../../packages/dashboards/src/widgets/table/tripSelectionStore';

const mocks = vi.hoisted(() => ({
  preferences: {} as { data?: Record<string, unknown> | undefined; isFetching?: boolean; isStale?: boolean },
  save: vi.fn(),
  mapRoutes: vi.fn(),
  drivingDays: vi.fn(),
  charts: {} as { chartIds?: readonly string[]; loading?: boolean; none?: boolean },
}));

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => vi.fn(),
}));

vi.mock('@riviamigo/ui/charts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@riviamigo/ui/charts')>()),
  TripMapChart: ({ selectedRouteIds }: { selectedRouteIds: string[] }) => (
    <div data-testid="trip-map">{selectedRouteIds.join(',')}</div>
  ),
}));

vi.mock('@riviamigo/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@riviamigo/hooks')>();
  const empty = { data: undefined, isLoading: false, isFetching: false, isError: false };
  // The same objects every render, as queries give.
  const charts = {
    data: chartSeeds
      .filter((seed) => seed.enabled && seed.definition.placements.some((entry) => entry.dashboardSlug === 'trips'))
      .map((seed) => ({ id: seed.slug, slug: seed.slug, name: seed.name, isEnabled: true, config: seed.definition })),
    isLoading: false,
    isError: false,
  };
  const oneChart = { ...charts, data: charts.data.filter((chart) => chart.slug === 'daily-driving') };
  const noCharts = { ...charts, data: [] };
  const loadingCharts = { data: undefined, isLoading: true, isError: false };
  const days = { data: [], isLoading: false };
  const tripPage = { ...empty, data: { items: [], total: 0, page: 1, per_page: 15 } };
  const routes = {
    ...empty,
    data: { routes: [{ trip_id: 'trip-1', coordinates: [[-73, 40], [-72, 41]] }], total_trips: 1, missing_route_count: 0 },
  };
  return {
    ...actual,
    useUserPreferences: () => mocks.preferences,
    useUpdateTripsView: () => ({ mutate: mocks.save }),
    useEffectiveCharts: (placement: string | null) => {
      if (!placement) return empty;
      if (mocks.charts.loading) return loadingCharts;
      if (mocks.charts.none) return noCharts;
      return mocks.charts.chartIds ? oneChart : charts;
    },
    useDashboardChartFavorites: () => ({ data: { chart_favorites: {} }, isLoading: false }),
    useUpdateDashboardChartFavorite: () => ({ mutate: vi.fn() }),
    useChartDatasets: () => ({ datasets: [], isLoading: false, isFetching: false, isPartial: false, errors: [] }),
    useDrivingDays: (...args: unknown[]) => {
      mocks.drivingDays(...args);
      return days;
    },
    useTripMapRoutes: (...args: unknown[]) => {
      mocks.mapRoutes(...args);
      return routes;
    },
    useTrips: () => tripPage,
    useBasemapConfig: () => empty,
    useVehicles: () => ({ data: [] }),
    useMetricCatalog: () => ({ data: [] }),
    useMetricValue: () => empty,
    useMetricSeries: () => ({ data: [] }),
    useMetricBatch: () => ({ data: { values: [], series: [] }, isFetching: false }),
    useBatteryHealth: () => empty,
    useChargingSummary: () => empty,
    useEfficiencySummary: () => empty,
    useCurrentVehicleStatus: () => empty,
  };
});

const trips = getDefaultBySlug('trips')!;
const CHARTS_ID = 'd5000005-0000-0000-0000-000000000008';
const MAP_ID = 'd5000005-0000-0000-0000-000000000005';
const TABLE_ID = 'd5000005-0000-0000-0000-000000000006';
const LINK_NAME = 'Show Daily Driving chart in Trip Charts';
const ctx = {
  vehicleId: 'vehicle-1',
  dashboardSlug: 'trips',
  from: '2026-12-01T00:00:00Z',
  to: '2026-12-25T00:00:00Z',
  setTripBarFilter: vi.fn(),
};

function render(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  return baseRender(ui, {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}

const cell = (id: string) => document.querySelector<HTMLElement>(`[data-dashboard-grid="view"] > [data-widget-id="${id}"]`);
const row = (id: string) => cell(id)!.style.getPropertyValue('--dashboard-layout-row');
const option = (name: 'Charts' | 'Map') =>
  within(screen.getByRole('group', { name: 'Trips view' })).getByRole('button', { name });
const without = (...ids: string[]): DashboardConfig => ({ ...trips, widgets: trips.widgets.filter((widget) => !ids.includes(widget.id)) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.preferences = { data: { trips_view: 'charts' } };
  mocks.charts = {};
  resetTripSelection('test', { force: true });
});

describe('Trips view toggle', () => {
  it('opens on the map when the account or the API has no choice', () => {
    mocks.preferences = { data: {} };
    render(<DashboardRenderer config={trips} ctx={ctx} />);
    expect(option('Map')).toHaveAttribute('aria-pressed', 'true');
    expect(cell(CHARTS_ID)).toBeNull();
    expect(mocks.drivingDays).not.toHaveBeenCalled();
  });

  it('opens on the saved charts, without mounting or fetching the map', () => {
    render(<DashboardRenderer config={trips} ctx={ctx} />);
    expect(option('Charts')).toHaveAttribute('aria-pressed', 'true');
    expect(option('Map')).toHaveAttribute('aria-pressed', 'false');
    expect(cell(CHARTS_ID)).not.toBeNull();
    expect(cell(MAP_ID)).toBeNull();
    expect(mocks.mapRoutes).not.toHaveBeenCalled();
    expect(row(CHARTS_ID)).toBe('3 / span 10');
    expect(row(TABLE_ID)).toBe('13 / span 14');
  });

  it('shows the Energy Cost per Mile chart from its card once added', async () => {
    mocks.preferences = { data: { trips_view: 'map' } };
    // The default page has no such card, so add one the way a person would.
    const card = {
      ...trips.widgets[0]!,
      id: 'cost-card',
      definitionId: 'cost_per_mile',
      title: 'Energy Cost per Mile',
      options: { linkedChart: { sectionWidgetId: CHARTS_ID, chartSlug: 'cost-per-mile' } },
    };
    render(<DashboardRenderer config={{ ...trips, widgets: [...trips.widgets, card] }} ctx={ctx} />);
    await userEvent.click(screen.getByRole('button', { name: 'Show Energy Cost per Mile chart in Trip Charts' }));
    expect(option('Charts')).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Chart' })).toHaveTextContent('Energy Cost per Mile'));
  });

  it('opens on the saved map, without mounting or fetching the charts', () => {
    mocks.preferences = { data: { trips_view: 'map' } };
    render(<DashboardRenderer config={trips} ctx={ctx} />);
    expect(option('Map')).toHaveAttribute('aria-pressed', 'true');
    expect(cell(CHARTS_ID)).toBeNull();
    expect(mocks.drivingDays).not.toHaveBeenCalled();
    expect(row(MAP_ID)).toBe('3 / span 10');
    expect(row(TABLE_ID)).toBe('13 / span 14');
  });

  it.each([
    ['nothing loaded yet', undefined],
    ['an old copy is being refreshed', { trips_view: 'charts' }],
  ])('holds the place while %s, then opens on the saved view', (_name, data) => {
    mocks.preferences = { data, isFetching: true, isStale: true };
    const { rerender } = render(<DashboardRenderer config={trips} ctx={ctx} />);
    const place = document.querySelector<HTMLElement>('[data-widget-slot]')!;
    expect(place).toHaveAttribute('aria-busy', 'true');
    const held = place.style.cssText;
    expect(screen.queryByRole('group', { name: 'Trips view' })).toBeNull();
    expect(mocks.drivingDays).not.toHaveBeenCalled();
    expect(mocks.mapRoutes).not.toHaveBeenCalled();

    mocks.preferences = { data: { trips_view: 'map' }, isFetching: false, isStale: false };
    rerender(<DashboardRenderer config={trips} ctx={{ ...ctx }} />);
    expect(option('Map')).toHaveAttribute('aria-pressed', 'true');
    expect(cell(MAP_ID)).toBe(place);
    expect(place.style.cssText).toBe(held);
    expect(mocks.drivingDays).not.toHaveBeenCalled();
  });

  it.each([
    ['the map without a cached choice', undefined, 'Map', 'charts'],
    ['the cached choice', { trips_view: 'charts' }, 'Charts', 'map'],
  ] as const)('stops waiting after three seconds on %s, and a late answer does not swap it', (_name, data, opened, late) => {
    vi.useFakeTimers();
    try {
      mocks.preferences = { data, isFetching: true, isStale: true };
      const { rerender } = render(<DashboardRenderer config={trips} ctx={ctx} />);
      act(() => vi.advanceTimersByTime(TRIPS_VIEW_WAIT_MS - 1));
      expect(screen.queryByRole('group', { name: 'Trips view' })).toBeNull();
      act(() => vi.advanceTimersByTime(1));
      expect(option(opened)).toHaveAttribute('aria-pressed', 'true');

      mocks.preferences = { data: { trips_view: late }, isFetching: false, isStale: false };
      rerender(<DashboardRenderer config={trips} ctx={{ ...ctx }} />);
      expect(option(opened)).toHaveAttribute('aria-pressed', 'true');
      expect(mocks.save).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops the selected trips when another dashboard takes over in place', () => {
    const custom = (slug: string): DashboardConfig => ({ ...trips, id: slug, slug });
    const { rerender } = render(<DashboardRenderer config={custom('a')} ctx={{ ...ctx, dashboardSlug: 'a' }} />);
    act(() => toggleTripSelection('trip-1'));
    rerender(<DashboardRenderer config={custom('b')} ctx={{ ...ctx, dashboardSlug: 'b' }} />);
    expect(getTripSelectionSnapshot().selectedIds).toEqual([]);
  });

  it('keeps the loaded and selected trips when a saved copy replaces the bundled dashboard', () => {
    const { rerender } = render(<DashboardRenderer config={trips} ctx={ctx} />);
    const { result } = renderHook(() => useTripSelection());
    act(() => {
      registerTripsInStore([{ id: 'trip-1' } as TripRow]);
      toggleTripSelection('trip-1');
    });
    rerender(<DashboardRenderer config={{ ...trips, id: 'saved-copy' }} ctx={{ ...ctx }} />);
    expect(result.current.selectedIds).toEqual(['trip-1']);
    expect(result.current.tripRegistry).toHaveProperty('trip-1');
  });

  it('saves a pick, keeps focus on the toggle, and keeps the selected trips and the picked chart', async () => {
    const user = userEvent.setup();
    render(<DashboardRenderer config={trips} ctx={ctx} />);
    act(() => toggleTripSelection('trip-1'));
    await user.click(screen.getByRole('button', { name: 'Chart' }));
    await user.click(screen.getByRole('option', { name: /^Efficiency Trend/ }));

    await user.click(option('Map'));
    expect(mocks.save).toHaveBeenLastCalledWith('map');
    expect(option('Map')).toHaveFocus();
    expect(screen.getByTestId('trip-map')).toHaveTextContent('trip-1');

    option('Charts').focus();
    await user.keyboard('{Enter}');
    expect(mocks.save).toHaveBeenLastCalledWith('charts');
    expect(option('Charts')).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Chart' })).toHaveTextContent('Efficiency Trend');
    expect(getTripSelectionSnapshot().selectedIds).toEqual(['trip-1']);
  });

  it('gives the map the picked bar and still drops the selected trips on a new date range', () => {
    mocks.preferences = { data: { trips_view: 'map' } };
    const tripBarFilter = { period: 'day' as const, picked: '2026-12-19', zoom: null };
    const { rerender } = render(<DashboardRenderer config={trips} ctx={{ ...ctx, tripBarFilter }} />);
    expect(mocks.mapRoutes.mock.lastCall?.[1]).toMatch(/^2026-12-19T/);
    // Once: Trip History already names it.
    expect(screen.getAllByRole('button', { name: /^Clear .+ filter$/ })).toHaveLength(1);
    act(() => toggleTripSelection('trip-1'));
    rerender(<DashboardRenderer config={trips} ctx={{ ...ctx, from: '2026-11-01T00:00:00Z' }} />);
    expect(getTripSelectionSnapshot().selectedIds).toEqual([]);
  });

  it.each(['map', 'charts'])('names and clears the picked bar under the toggle when there is no Trip History (%s)', async (saved) => {
    mocks.preferences = { data: { trips_view: saved } };
    render(
      <DashboardRenderer
        config={without(TABLE_ID)}
        ctx={{ ...ctx, tripBarFilter: { period: 'day', picked: '2026-12-19', zoom: null } }}
      />,
    );
    expect(screen.getByTestId('bar-filter-label')).toHaveTextContent('Dec 19');
    // One reset: the chart's, or the label's while the map is in its place.
    await userEvent.click(screen.getByRole('button', { name: /^Clear / }));
    expect(ctx.setTripBarFilter).toHaveBeenCalledWith(null);
  });

  it('switches to a linked chart for the visit only, and scrolls to it', async () => {
    mocks.preferences = { data: { trips_view: 'map' } };
    const scrollIntoView = vi.fn();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 5000, 300, 400));
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView });
    try {
      const view = render(<DashboardRenderer config={trips} ctx={ctx} />);
      await userEvent.click(screen.getByRole('button', { name: LINK_NAME }));
      expect(option('Charts')).toHaveAttribute('aria-pressed', 'true');
      expect(option('Charts')).not.toHaveFocus();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Chart' })).toHaveTextContent('Daily Driving'));
      expect(scrollIntoView.mock.contexts[0]).toBe(cell(CHARTS_ID));
      expect(mocks.save).not.toHaveBeenCalled();

      view.unmount();
      render(<DashboardRenderer config={trips} ctx={ctx} />);
      expect(option('Map')).toHaveAttribute('aria-pressed', 'true');
    } finally {
      vi.restoreAllMocks();
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
    }
  });

  it('shows only the charts, with no toggle, once the map is removed', () => {
    mocks.preferences = { data: { trips_view: 'map' } };
    render(<DashboardRenderer config={without(MAP_ID)} ctx={ctx} />);
    expect(cell(CHARTS_ID)).not.toBeNull();
    expect(screen.queryByRole('group', { name: 'Trips view' })).toBeNull();
  });

  it.each([
    ['several charts', {}, 'Search charts'],
    ['a single chart', { chartIds: ['daily-driving'] }, null],
    ['charts still loading', { loading: true }, null],
    ['no charts', { none: true }, null],
  ] as const)('starts the section with the toggle, and no caption, with %s', (_name, state, search) => {
    mocks.charts = state;
    render(<DashboardRenderer config={trips} ctx={ctx} />);
    const slot = within(cell(CHARTS_ID)!);
    expect(slot.queryByText('Trip Charts')).toBeNull();
    const toggle = slot.getByRole('group', { name: 'Trips view' });
    expect(slot.getAllByRole('button')[0]).toBe(option('Charts'));
    if (search) expect(toggle.compareDocumentPosition(slot.getByPlaceholderText(search))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    else expect(slot.queryByPlaceholderText('Search charts')).toBeNull();
  });

  it('borrows the built-in charts for a saved page that has only the map', async () => {
    mocks.preferences = { data: {} };
    const saved = without(CHARTS_ID);
    const before = structuredClone(saved);
    render(<DashboardRenderer config={saved} ctx={ctx} />);
    expect(option('Map')).toHaveAttribute('aria-pressed', 'true');
    const place = row(MAP_ID);
    const table = row(TABLE_ID);
    await userEvent.click(option('Charts'));
    expect(mocks.save).toHaveBeenCalledWith('charts');
    expect(within(cell(CHARTS_ID)!).getByPlaceholderText('Search charts')).toBeInTheDocument();
    expect(cell(MAP_ID)).toBeNull();
    expect(row(CHARTS_ID)).toBe(place);
    expect(row(TABLE_ID)).toBe(table);
    expect(saved).toEqual(before);
  });

  it('never adds the borrowed charts to a page being edited', async () => {
    const onConfigChange = vi.fn();
    render(<DashboardRenderer config={without(CHARTS_ID)} ctx={ctx} mode="edit" onConfigChange={onConfigChange} />);
    await waitFor(() => expect(document.querySelector(`[data-widget-frame="edit"][data-widget-id="${MAP_ID}"]`)).not.toBeNull());
    expect(document.querySelector(`[data-widget-id="${CHARTS_ID}"]`)).toBeNull();
    for (const [next] of onConfigChange.mock.calls) {
      expect((next as DashboardConfig).widgets.some((widget) => widget.id === CHARTS_ID)).toBe(false);
    }
  });

  it('gives the other chart sections no leading control', () => {
    render(<DashboardRenderer config={{ ...trips, slug: 'my-trips' }} ctx={{ ...ctx, dashboardSlug: 'my-trips' }} />);
    const section = cell(CHARTS_ID)!;
    expect(within(section).getByText('Trip Charts')).toBeInTheDocument();
    expect(within(section).getByPlaceholderText('Search charts').closest('label')!.previousElementSibling).toBeNull();
  });

  it('leaves both cards on any other dashboard', () => {
    render(<DashboardRenderer config={{ ...trips, slug: 'my-trips' }} ctx={{ ...ctx, dashboardSlug: 'my-trips' }} />);
    expect(cell(CHARTS_ID)).not.toBeNull();
    expect(cell(MAP_ID)).not.toBeNull();
    expect(screen.queryByRole('group', { name: 'Trips view' })).toBeNull();
  });

  it('shows both cards in edit mode, with no toggle, and drops neither from the draft', async () => {
    mocks.preferences = { data: { trips_view: 'map' } };
    const onConfigChange = vi.fn();
    const before = structuredClone(trips);
    render(<DashboardRenderer config={trips} ctx={ctx} mode="edit" onConfigChange={onConfigChange} />);
    await waitFor(() => expect(document.querySelector(`[data-widget-frame="edit"][data-widget-id="${CHARTS_ID}"]`)).not.toBeNull());
    expect(document.querySelector(`[data-widget-frame="edit"][data-widget-id="${MAP_ID}"]`)).not.toBeNull();
    expect(screen.queryByRole('group', { name: 'Trips view' })).toBeNull();
    for (const [next] of onConfigChange.mock.calls) expect((next as DashboardConfig).widgets).toEqual(before.widgets);
    expect(trips).toEqual(before);
  });
});

describe('foldTripsViewPair', () => {
  const at = (id: string, x: number, y: number, w: number, h: number) =>
    ({ id, componentType: 'sensor', definitionId: id, layout: { x, y, w, h } }) as WidgetInstance;
  const charts = (x: number, y: number, w: number, h: number) =>
    ({ ...at('charts', x, y, w, h), componentType: 'chart', definitionId: 'catalog', options: { page: 'trips' } }) as WidgetInstance;
  const map = (x: number, y: number, w: number, h: number) =>
    ({ ...at('map', x, y, w, h), componentType: 'custom', definitionId: 'trips.map' }) as WidgetInstance;
  const fold = (...widgets: WidgetInstance[]) => {
    const { slot, others } = foldTripsViewPair(widgets, findTripsViewPair('trips', widgets)!);
    return { slot, others: Object.fromEntries(others.map(({ id, layout }) => [id, [layout.x, layout.y, layout.w, layout.h]])) };
  };

  it('takes the upper place, whichever card is there, at the taller height', () => {
    expect(fold(at('chip', 0, 0, 12, 2), map(0, 2, 12, 8), at('between', 0, 10, 12, 3), charts(0, 13, 12, 10), at('table', 0, 23, 12, 14))).toEqual({
      slot: { x: 0, y: 2, w: 12, h: 10 },
      others: { chip: [0, 0, 12, 2], between: [0, 12, 12, 3], table: [0, 15, 12, 14] },
    });
  });

  it('puts borrowed charts exactly where a map without charts is, and moves nothing', () => {
    expect(fold(at('chip', 0, 0, 12, 2), map(0, 2, 7, 8), at('side', 7, 2, 5, 8), at('table', 0, 12, 12, 14))).toEqual({
      slot: { x: 0, y: 2, w: 7, h: 8 },
      others: { chip: [0, 0, 12, 2], side: [7, 2, 5, 8], table: [0, 12, 12, 14] },
    });
  });

  it('never lands on a card beside it', () => {
    expect(fold(at('tall', 9, 0, 3, 6), charts(0, 2, 9, 10), map(0, 12, 6, 10), at('side', 6, 12, 6, 10))).toEqual({
      slot: { x: 0, y: 6, w: 12, h: 10 },
      others: { tall: [9, 0, 3, 6], side: [6, 16, 6, 10] },
    });
  });
});
