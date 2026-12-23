import type { ColumnDef } from '@tanstack/react-table';
import { getTableInfo, sortsDescendingFirst, type TableId, type TableSort } from './tableCatalog';

export interface TableColumnMeta<TData> {
  headerClassName?: string;
  cellClassName?: string;
  headerContentClassName?: string;
  /** Name in the Columns menu. Comes from the catalog. */
  columnLabel?: string;
  /** What to sort by when it is not the accessor's value: always the figure the cell shows. */
  sortValue?: (row: TData) => SortValue;
}

type SortValue = string | number | boolean | null | undefined;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyColumn<TData> = ColumnDef<TData, any>;

export function columnIdOf<TData>(column: AnyColumn<TData>): string | undefined {
  return column.id ?? ('accessorKey' in column ? String(column.accessorKey) : undefined);
}

function metaOf<TData>(column: AnyColumn<TData>): TableColumnMeta<TData> {
  return (column.meta ?? {}) as TableColumnMeta<TData>;
}

/** Gives each column its label and sort behavior from the catalog. A column the catalog does not list cannot be sorted or hidden. */
export function withCatalog<TData>(tableId: TableId, columns: AnyColumn<TData>[]): AnyColumn<TData>[] {
  const known = new Map(getTableInfo(tableId).columns.map((column) => [column.id, column]));
  return columns.map((column) => {
    const info = known.get(columnIdOf(column) ?? '');
    return {
      ...column,
      enableSorting: info?.sort !== undefined,
      enableHiding: info !== undefined,
      ...(info?.sort ? { sortDescFirst: sortsDescendingFirst(info.sort) } : {}),
      ...(info ? { meta: { ...metaOf(column), columnLabel: info.label } } : {}),
    };
  });
}

function sortValueOf<TData>(column: AnyColumn<TData>, row: TData): SortValue {
  const { sortValue } = metaOf(column);
  if (sortValue) return sortValue(row);
  if ('accessorFn' in column && column.accessorFn) return column.accessorFn(row, 0) as SortValue;
  return 'accessorKey' in column ? (row[column.accessorKey as keyof TData] as SortValue) : undefined;
}

function isMissing(value: SortValue): value is null | undefined {
  return value === null || value === undefined || value === '' || Number.isNaN(value);
}

/**
 * Sorts rows held in the browser the way the list endpoints sort theirs: by
 * the value shown, rows without one last in both directions, ties in their
 * original order. Sort before slicing a page out.
 */
export function sortTableRows<TData>(rows: readonly TData[], columns: AnyColumn<TData>[], sort: TableSort): TData[] {
  const column = columns.find((candidate) => columnIdOf(candidate) === sort.columnId);
  if (!column) return [...rows];
  const direction = sort.desc ? -1 : 1;
  return rows
    .map((row) => ({ row, value: sortValueOf(column, row) }))
    .sort((left, right) => {
      if (isMissing(left.value) || isMissing(right.value)) {
        return Number(isMissing(left.value)) - Number(isMissing(right.value));
      }
      return direction * (typeof left.value === 'string' && typeof right.value === 'string'
        ? left.value.localeCompare(right.value)
        : Number(left.value) - Number(right.value));
    })
    .map(({ row }) => row);
}
