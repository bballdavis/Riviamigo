import type { TableLayout } from '@riviamigo/types';
import { getTableInfo, type TableColumnInfo, type TableId, type TableInfo, type TableSort } from './tableCatalog';

export interface ResolvedTableColumn extends TableColumnInfo {
  visible: boolean;
}

/** A table's columns in order, each shown or hidden, and its default sort. */
export interface ResolvedTableLayout {
  columns: ResolvedTableColumn[];
  sort: TableSort;
}

export function defaultTableLayout(tableId: TableId): ResolvedTableLayout {
  const info = getTableInfo(tableId);
  return {
    columns: info.columns.map((column) => ({ ...column, visible: !column.hidden })),
    sort: info.defaultSort,
  };
}

/**
 * A saved layout applied to the columns the table has today. Columns it names
 * that no longer exist are ignored. Columns added since it was saved keep
 * their default visibility and follow the column the catalog lists before them.
 */
export function resolveTableLayout(tableId: TableId, saved: TableLayout | null | undefined): ResolvedTableLayout {
  const defaults = defaultTableLayout(tableId);
  if (!saved) return defaults;

  const known = new Map(defaults.columns.map((column) => [column.id, column]));
  const columns: ResolvedTableColumn[] = [];
  for (const entry of saved.columns) {
    const column = known.get(entry.id);
    if (!column) continue;
    known.delete(entry.id);
    columns.push({ ...column, visible: entry.visible });
  }
  defaults.columns.forEach((column, index) => {
    if (!known.has(column.id)) return;
    const previous = defaults.columns[index - 1];
    const after = previous ? columns.findIndex((entry) => entry.id === previous.id) : -1;
    columns.splice(after + 1, 0, column);
  });
  if (!columns.some((column) => column.visible)) return defaults;

  return { columns, sort: resolveSavedSort(getTableInfo(tableId), saved) };
}

function resolveSavedSort(info: TableInfo, saved: TableLayout): TableSort {
  const columnId = saved.sort?.column_id;
  return saved.sort && info.columns.some((column) => column.id === columnId && column.sort)
    ? { columnId: saved.sort.column_id, desc: saved.sort.desc }
    : info.defaultSort;
}

/** The layout as the API stores it, or null when it is the app default, so the table keeps following the default. */
export function toSavedTableLayout(tableId: TableId, layout: ResolvedTableLayout): TableLayout | null {
  if (sameTableLayout(layout, defaultTableLayout(tableId))) return null;
  return {
    columns: layout.columns.map(({ id, visible }) => ({ id, visible })),
    sort: { column_id: layout.sort.columnId, desc: layout.sort.desc },
  };
}

export function sameTableLayout(left: ResolvedTableLayout, right: ResolvedTableLayout): boolean {
  return left.sort.columnId === right.sort.columnId
    && left.sort.desc === right.sort.desc
    && left.columns.length === right.columns.length
    && left.columns.every((column, index) => {
      const other = right.columns[index];
      return column.id === other?.id && column.visible === other.visible;
    });
}

/** Room the default columns need. A page narrower than this shows cards instead of the table. */
export function defaultTableWidthRem(tableId: TableId): number {
  const { columns, fixedWidthRem = 0 } = getTableInfo(tableId);
  return columns.reduce((total, column) => (column.hidden ? total : total + column.widthRem), fixedWidthRem);
}

/** Room the shown columns need. A table narrower than this scrolls sideways. */
export function tableWidthRem(
  tableId: TableId,
  columns: readonly ResolvedTableColumn[],
  isShown: (column: ResolvedTableColumn) => boolean = (column) => column.visible,
): number {
  const shown = columns.filter(isShown);
  const fixed = getTableInfo(tableId).fixedWidthRem ?? 0;
  const tight = shown.reduce((total, column) => total + column.widthRem, fixed);
  if (tight <= defaultTableWidthRem(tableId)) return tight;
  return shown.reduce((total, column) => total + (column.roomyWidthRem ?? column.widthRem), fixed);
}
