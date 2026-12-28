import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeUnitPreferences } from '@riviamigo/ui/lib/utils';

const hooks = vi.hoisted(() => ({
  // One stable object, as React Query returns: the widget records trips whenever they change.
  data: {
    items: [{ id: 'trip-1', started_at: '2026-01-01T12:00:00Z', ended_at: '2026-01-01T13:00:00Z', distance_mi: 10, duration_min: 20, efficiency_wh_mi: 400, soc_start: 80, soc_end: 70, start_place: 'Home', end_place: 'Office', tags: [] }],
    total: 40, page: 1, per_page: 15,
  },
  places: { data: [] },
  request: vi.fn(),
  preferences: { data: { table_layouts: {} }, fetchStatus: 'idle' } as { data: unknown; fetchStatus: string },
}));

vi.mock('@riviamigo/ui/primitives', async () => await import('./mockPrimitives'));
vi.mock('@riviamigo/ui/charts', () => ({ TripMapChart: () => null }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@tanstack/react-query', () => ({ useQuery: () => hooks.places }));
vi.mock('@riviamigo/hooks', () => ({
  api: {},
  queryKeys: { places: { all: ['places'] } },
  useUserPreferences: () => hooks.preferences,
  useUpdateTripTagAssignments: () => ({ mutateAsync: vi.fn(), isPending: false, isError: false }),
  useTrips: (...args: unknown[]) => {
    hooks.request(...args);
    return { data: args[0] ? hooks.data : undefined, isLoading: false };
  },
}));

import { TripsTableWidget } from '../../../../packages/dashboards/src/widgets/table/TripsTableWidget';
import { setTableSort } from '../../../../packages/dashboards/src/tables/tableSortStore';

const ctx = { vehicleId: 'vehicle-1', from: '2026-01-01', to: '2026-01-31' };
const widget = () => <TripsTableWidget instance={{ id: 'trip-table' } as never} ctx={ctx} />;
const lastRequest = () => {
  const args = hooks.request.mock.lastCall ?? [];
  return { vehicle: args[0], page: args[3], sort: args[7] };
};

describe('TripsTableWidget sorting and layout', () => {
  beforeEach(() => {
    hooks.request.mockClear();
    hooks.preferences = { data: { table_layouts: {} }, fetchStatus: 'idle' };
    mergeUnitPreferences({ efficiency_display: 'distance_per_energy' });
    act(() => setTableSort('trip-table', null));
  });

  it('asks the API for the sort and goes back to page 1', () => {
    render(widget());
    expect(lastRequest()).toEqual({ vehicle: 'vehicle-1', page: 1, sort: { by: 'started_at', direction: 'desc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(lastRequest().page).toBe(2);
    hooks.request.mockClear();
    fireEvent.click(screen.getByRole('columnheader', { name: 'Distance' }));
    expect(lastRequest()).toMatchObject({ page: 1, sort: { by: 'distance_mi', direction: 'desc' } });
    expect(hooks.request.mock.calls.every((args) => args[3] === 1)).toBe(true);
    fireEvent.click(screen.getByRole('columnheader', { name: 'Distance' }));
    expect(lastRequest().sort).toEqual({ by: 'distance_mi', direction: 'asc' });
  });

  it('sorts efficiency by the figure on screen', () => {
    render(widget());
    fireEvent.click(screen.getByRole('columnheader', { name: 'Avg. Eff.' }));
    expect(lastRequest().sort).toEqual({ by: 'efficiency_mi_kwh', direction: 'desc' });
    act(() => mergeUnitPreferences({ efficiency_display: 'energy_per_distance' }));
    expect(lastRequest().sort).toEqual({ by: 'efficiency_wh_mi', direction: 'desc' });
  });

  it('takes a sort from elsewhere on the page, even before it mounts', () => {
    act(() => setTableSort('trip-table', { columnId: 'duration_min', desc: true }));
    render(widget());
    expect(lastRequest().sort).toEqual({ by: 'duration_min', direction: 'desc' });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    act(() => setTableSort('trip-table', { columnId: 'distance_mi', desc: false }));
    expect(lastRequest()).toMatchObject({ page: 1, sort: { by: 'distance_mi', direction: 'asc' } });
    // A column the table does not have leaves the default in place.
    act(() => setTableSort('trip-table', { columnId: 'nope', desc: false }));
    expect(lastRequest().sort).toEqual({ by: 'started_at', direction: 'desc' });
  });

  it('forgets the sort once the table is gone', async () => {
    const first = render(widget());
    fireEvent.click(screen.getByRole('columnheader', { name: 'Distance' }));
    first.unmount();
    await new Promise((done) => { window.setTimeout(done, 5); });
    render(widget());
    expect(lastRequest().sort).toEqual({ by: 'started_at', direction: 'desc' });
  });

  it('waits for the saved layout, then uses its columns, order and sort', () => {
    hooks.preferences = { data: undefined, fetchStatus: 'fetching' };
    const view = render(widget());
    expect(lastRequest().vehicle).toBeNull();
    expect(screen.queryByText('No trips found')).not.toBeInTheDocument();

    hooks.preferences = {
      data: { table_layouts: { trips: {
        columns: [{ id: 'max_speed_mph', visible: true }, { id: 'avg_speed_mph', visible: true }, { id: 'started_at', visible: true }, { id: 'drive_mode', visible: false }],
        sort: { column_id: 'max_speed_mph', desc: true },
      } } },
      fetchStatus: 'idle',
    };
    hooks.request.mockClear();
    view.rerender(widget());
    expect(hooks.request.mock.calls.every((args) => (args[7] as { by: string }).by === 'max_speed_mph')).toBe(true);
    const headers = screen.getAllByRole('columnheader').map((header) => header.textContent);
    expect(headers.filter((header) => ['Top Speed', 'Avg. Speed', 'Date'].includes(header ?? ''))).toEqual(['Top Speed', 'Avg. Speed', 'Date']);
    expect(headers).not.toContain('Mode');
    // Without tags on the page: 55.75 less Mode, plus both speeds and full-width places.
    expect(screen.getByRole('table').style.minWidth).toBe('68.75rem');
  });
});

describe('TripsTableWidget filtered to a Daily Driving bar', () => {
  beforeEach(() => {
    hooks.request.mockClear();
    hooks.preferences = { data: { table_layouts: {} }, fetchStatus: 'idle' };
    act(() => setTableSort('trip-table', null));
  });
  const picked = { period: 'day' as const, picked: '2026-01-05', zoom: null };
  const filtered = (selection: typeof picked | null, clear = vi.fn()) => (
    <TripsTableWidget
      instance={{ id: 'trip-table' } as never}
      ctx={{ ...ctx, from: null, to: null, tripBarFilter: selection, setTripBarFilter: clear }}
    />
  );
  const request = () => {
    const [, from, to, page, , search, , sort] = hooks.request.mock.lastCall ?? [];
    return { from, to, page, search, sort };
  };

  it('asks for that day alone from page 1, keeping search and sort, and names it', () => {
    const clear = vi.fn();
    const view = render(filtered(null));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Office' } });
    fireEvent.click(screen.getByRole('columnheader', { name: 'Distance' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));

    view.rerender(filtered(picked, clear));
    expect(request()).toMatchObject({
      from: '2026-01-05T00:00:00.000Z',
      to: '2026-01-05T23:59:59.999999Z',
      page: 1,
      search: 'Office',
      sort: { by: 'distance_mi', direction: 'desc' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Clear Jan 5.* filter$/ }));
    expect(clear).toHaveBeenCalledWith(null);

    view.rerender(filtered(null));
    expect(request()).toMatchObject({ from: null, to: null, page: 1, search: 'Office' });
    expect(screen.queryByRole('button', { name: /filter$/ })).not.toBeInTheDocument();
  });
});
