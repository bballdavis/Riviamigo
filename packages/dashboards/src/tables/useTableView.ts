import * as React from 'react';
import type { SortingState, Updater, VisibilityState } from '@tanstack/react-table';
import { useUserPreferences } from '@riviamigo/hooks';
import {
  defaultTableWidthRem,
  getTableInfo,
  resolveTableLayout,
  tableWidthRem,
  type TableId,
  type TableSort,
} from '@riviamigo/ui/tables';
import { useVisitState } from '../pageVisit';
import { setTableSort, useTableSort } from './tableSortStore';

function applyUpdate<T>(update: Updater<T>, current: T): T {
  return typeof update === 'function' ? (update as (value: T) => T)(current) : update;
}

/**
 * Everything a table page needs from the user's saved layout: columns, order
 * and sort. Spread `tableProps` onto `DataTable`. Column changes from the
 * right-click menu and sort changes from the headers stay on the page. With a
 * `visitId`, going back to the page finds the sort again.
 */
export function useTableView(tableId: TableId, instanceId?: string, visitId?: string) {
  const preferences = useUserPreferences();
  const saved = preferences.data?.table_layouts?.[tableId];
  const layout = React.useMemo(() => resolveTableLayout(tableId, saved), [saved, tableId]);
  const savedVisibility = React.useMemo<VisibilityState>(
    () => Object.fromEntries(layout.columns.map((column) => [column.id, column.visible])),
    [layout],
  );

  // A menu choice lasts until the saved layout itself changes.
  const [menuChoice, setMenuChoice] = React.useState<{ basis: VisibilityState; visibility: VisibilityState } | null>(null);
  const columnVisibility = menuChoice?.basis === savedVisibility ? menuChoice.visibility : savedVisibility;

  const sortKey = instanceId ?? tableId;
  const current = useTableSort(sortKey);
  const [remembered, setRemembered] = useVisitState<TableSort | null>(visitId, `sort:${sortKey}`, '', null);
  // The live sort belongs to the table, which can stay while the visit under it changes.
  const [sortedVisit, setSortedVisit] = React.useState(visitId);
  const fromOtherVisit = sortedVisit !== visitId;
  React.useEffect(() => {
    if (fromOtherVisit) {
      setTableSort(sortKey, null);
      setSortedVisit(visitId);
    } else if (current) setRemembered(current);
  }, [current, fromOtherVisit, setRemembered, sortKey, visitId]);
  const requested = (fromOtherVisit ? null : current) ?? remembered;
  const known = requested !== null
    && getTableInfo(tableId).columns.some((column) => column.id === requested.columnId && column.sort);
  const sort: TableSort = known ? requested : layout.sort;
  const sorting = React.useMemo<SortingState>(() => [{ id: sort.columnId, desc: sort.desc }], [sort.columnId, sort.desc]);

  return {
    /** False while a saved layout may still be on its way. Hold the first request so it already has the right sort. */
    ready: preferences.data !== undefined || preferences.fetchStatus !== 'fetching',
    sort,
    /** Changes with the sort; pass to `usePageForSort`. */
    sortId: `${sort.columnId}:${sort.desc}`,
    columnVisibility,
    /** Narrower than this, show cards. Based on the default columns, so adding one never takes the table away. */
    cardsBelowRem: defaultTableWidthRem(tableId),
    tableProps: {
      manualSorting: true,
      sorting,
      onSortingChange: (update: Updater<SortingState>) => {
        const next = applyUpdate(update, sorting)[0];
        if (next) setTableSort(sortKey, { columnId: next.id, desc: next.desc });
      },
      columnOrder: layout.columns.map((column) => column.id),
      columnVisibility,
      onColumnVisibilityChange: (update: Updater<VisibilityState>) => {
        setMenuChoice({ basis: savedVisibility, visibility: applyUpdate(update, columnVisibility) });
      },
      minWidthRem: tableWidthRem(tableId, layout.columns, (column) => columnVisibility[column.id] !== false),
    },
  };
}

/**
 * The page to show: back to the first as soon as the sort changes, without first
 * asking for the old page in the new order. Another visit has its own page and sort.
 */
export function usePageForSort(page: number, setPage: (page: number) => void, sortId: string, visitId?: string): number {
  const [paged, setPaged] = React.useState({ sortId, visitId });
  const otherVisit = paged.visitId !== visitId;
  const stale = !otherVisit && paged.sortId !== sortId;
  React.useEffect(() => {
    if (stale) setPage(1);
    if (stale || otherVisit) setPaged({ sortId, visitId });
  }, [otherVisit, setPage, sortId, stale, visitId]);
  return stale ? 1 : page;
}
