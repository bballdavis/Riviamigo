import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DataTable,
  TABLE_CATALOG,
  columnIdOf,
  createTripColumns,
  defaultTableLayout,
  defaultTableWidthRem,
  getTablePreview,
  resolveTableLayout,
  sortTableRows,
  toSavedTableLayout,
  type TripRow,
} from '@riviamigo/ui/tables';
import { mergeUnitPreferences } from '@riviamigo/ui/lib/utils';

function trip(id: string, values: Partial<TripRow> = {}): TripRow {
  return {
    id,
    started_at: '2026-01-01T12:00:00Z',
    ended_at: '2026-01-01T13:00:00Z',
    distance_mi: 30,
    duration_min: 30,
    energy_used_kwh: null,
    efficiency_wh_mi: 400,
    soc_start: 80,
    soc_end: 70,
    ...values,
  };
}

afterEach(() => mergeUnitPreferences({ speed_unit: 'mph', efficiency_display: 'distance_per_energy' }));

describe('table catalog', () => {
  it.each(TABLE_CATALOG.map((table) => [table.id, table] as const))('describes every column of %s', (_id, table) => {
    const columns = getTablePreview(table.id).columns.map(columnIdOf);
    expect([...columns].sort()).toEqual(table.columns.map((column) => column.id).sort());
    expect(table.columns.find((column) => column.id === table.defaultSort.columnId)?.sort).toBeDefined();
  });

  it('keeps the width at which each table gives way to cards', () => {
    expect(TABLE_CATALOG.map((table) => defaultTableWidthRem(table.id))).toEqual([59, 59, 56]);
  });

  it('lists the same tables and sort columns as the API', () => {
    const source = (file: string) => readFileSync(resolve(process.cwd(), `../api/src/${file}`), 'utf8');
    const ids = /TABLE_IDS: &\[&str\] = &\[([^\]]*)\]/.exec(source('routes/auth/table_layouts.rs'))?.[1]?.match(/[a-z-]+/g);
    expect(ids).toEqual(TABLE_CATALOG.map((table) => table.id));

    const sortColumns = (name: string) => (new RegExp(`enum ${name} \\{([^}]*)\\}`).exec(source('services/table_sort.rs'))?.[1] ?? '')
      .split('\n')
      .flatMap((line) => /^\s*([A-Z]\w*),/.exec(line)?.[1] ?? [])
      .map((variant) => variant.replace(/(?!^)([A-Z])/g, '_$1').toLowerCase());
    const sortable = (id: string) => TABLE_CATALOG.find((table) => table.id === id)?.columns.filter((column) => column.sort).map((column) => column.id);
    expect(sortColumns('TripSortColumn')).toEqual(expect.arrayContaining(sortable('trips') ?? []));
    expect(sortColumns('ChargeSortColumn')).toEqual(expect.arrayContaining(sortable('charging-sessions') ?? []));
  });
});

describe('saved table layouts', () => {
  it('ignores removed columns and places new ones at their default', () => {
    const layout = resolveTableLayout('trips', {
      columns: [{ id: 'distance_mi', visible: true }, { id: 'retired', visible: true }, { id: 'started_at', visible: false }],
      sort: { column_id: 'distance_mi', desc: false },
    });
    expect(layout.columns.map((column) => column.id).slice(0, 2)).toEqual(['distance_mi', 'avg_speed_mph']);
    expect(layout.columns).toHaveLength(13);
    expect(layout.columns.find((column) => column.id === 'started_at')?.visible).toBe(false);
    expect(layout.columns.find((column) => column.id === 'max_speed_mph')?.visible).toBe(false);
    expect(layout.columns.find((column) => column.id === 'drive_mode')?.visible).toBe(true);
    expect(layout.sort).toEqual({ columnId: 'distance_mi', desc: false });
  });

  it('falls back to the default sort and columns it can show', () => {
    expect(resolveTableLayout('trips', { columns: [{ id: 'start', visible: true }], sort: { column_id: 'retired', desc: false } }).sort)
      .toEqual({ columnId: 'started_at', desc: true });
    const allHidden = defaultTableLayout('trips').columns.map(({ id }) => ({ id, visible: false }));
    expect(resolveTableLayout('trips', { columns: allHidden })).toEqual(defaultTableLayout('trips'));
  });

  it('stores nothing for the app default and otherwise round-trips', () => {
    const layout = defaultTableLayout('trips');
    expect(toSavedTableLayout('trips', layout)).toBeNull();
    const reversed = { ...layout, columns: [...layout.columns].reverse() };
    expect(resolveTableLayout('trips', toSavedTableLayout('trips', reversed))).toEqual(reversed);
  });
});

describe('sorting by the value shown', () => {
  it('follows the efficiency unit and leaves missing values last', () => {
    const rows = [trip('a', { efficiency_wh_mi: 500 }), trip('b', { efficiency_wh_mi: null }), trip('c', { efficiency_wh_mi: 300 }), trip('d', { efficiency_wh_mi: -5 })];
    const order = (desc: boolean) => sortTableRows(rows, createTripColumns(), { columnId: 'efficiency_wh_mi', desc }).map((row) => row.id);
    expect(order(true)).toEqual(['c', 'a', 'b', 'd']);
    mergeUnitPreferences({ efficiency_display: 'energy_per_distance' });
    expect(order(true)).toEqual(['a', 'c', 'd', 'b']);
    expect(order(false)).toEqual(['d', 'c', 'a', 'b']);
  });
});

describe('pressing a header', () => {
  const sortable = TABLE_CATALOG.flatMap((table) => table.columns.flatMap((column) => (
    column.sort ? [[table.id, column.id, column.sort] as const] : []
  )));

  function SortedTable({ tableId, columnId }: { tableId: (typeof sortable)[number][0]; columnId: string }) {
    // Sorted by another column, as after pressing a different header.
    const [sorting, setSorting] = React.useState([{ id: 'another', desc: true }]);
    const columns = getTablePreview(tableId).columns.filter((column) => columnIdOf(column) === columnId);
    return <DataTable columns={columns} data={[]} sorting={sorting} onSortingChange={setSorting} manualSorting />;
  }

  it.each(sortable)('%s: %s (%s) starts with the newest or highest, and text with A', (tableId, columnId, kind) => {
    render(<SortedTable tableId={tableId} columnId={columnId} />);
    const header = screen.getByRole('columnheader');
    const [first, second] = kind === 'text' ? ['ascending', 'descending'] : ['descending', 'ascending'];
    fireEvent.click(header);
    expect(header).toHaveAttribute('aria-sort', first);
    fireEvent.click(header);
    expect(header).toHaveAttribute('aria-sort', second);
  });

  it('covers the date columns of every table', () => {
    expect(sortable.filter(([, , kind]) => kind === 'date').map(([tableId, columnId]) => `${tableId}.${columnId}`)).toEqual([
      'trips.started_at',
      'charging-sessions.started_at',
      'phantom-drain-periods.period_start',
      'phantom-drain-periods.period_end',
    ]);
  });
});

describe('trip speed columns', () => {
  it('shows average and top speed in the chosen unit, and a dash without a reading', () => {
    mergeUnitPreferences({ speed_unit: 'kmh' });
    render(<DataTable columns={createTripColumns()} data={[
      trip('a', { max_speed_mph: 100 }),
      trip('b', { max_speed_mph: 0, distance_mi: 0 }),
      trip('c', { max_speed_mph: null, duration_min: 0 }),
    ]} />);
    const [, first, second, third] = screen.getAllByRole('row');
    expect(first).toHaveTextContent('97 km/h');
    expect(first).toHaveTextContent('161 km/h');
    for (const row of [second, third]) expect(within(row!).getAllByText('—')).toHaveLength(3); // both speeds and tags
  });
});

describe('column menu', () => {
  it('names columns from the catalog and keeps the last one on', () => {
    render(<DataTable columns={createTripColumns([], { onInfoClick: () => undefined })} data={[trip('a')]} columnVisibilityMenu
      defaultHiddenColumns={defaultTableLayout('trips').columns.map((column) => column.id).filter((id) => id !== 'started_at')} />);
    fireEvent.contextMenu(screen.getByRole('columnheader', { name: 'Date' }));
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes).toHaveLength(13);
    expect(screen.getByRole('checkbox', { name: 'Date' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Top Speed' }));
    expect(screen.getByRole('columnheader', { name: 'Top Speed' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Date' })).toBeEnabled();
  });
});
