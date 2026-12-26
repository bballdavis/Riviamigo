import * as React from 'react';
import {
  useReactTable,
  getCoreRowModel,
  getSortedRowModel,
  flexRender,
  type ColumnDef,
  type VisibilityState,
  type SortingState,
  type OnChangeFn,
  type Row,
} from '@tanstack/react-table';
import { ChevronUp, ChevronDown, ChevronsUpDown } from 'lucide-react';
import { cn } from '../lib/utils';
import { Skeleton } from '../primitives/Skeleton';
import { EmptyState } from '../primitives/EmptyState';
import { SortHeaderLabel } from './SortHeaderLabel';
import type { TableColumnMeta } from './columnModel';

export interface DataTableProps<TData> {
  data: TData[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  columns: ColumnDef<TData, any>[];
  loading?: boolean;
  loadingRows?: number;
  onRowClick?: (row: Row<TData>) => void;
  getRowIsSelected?: (row: Row<TData>) => boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  className?: string;
  fixedLayout?: boolean;
  columnVisibilityMenu?: boolean;
  /** Columns to start without when the caller does not control `columnVisibility`. */
  defaultHiddenColumns?: string[];
  /**
   * The current sort, when the caller owns it. Clicking a header then switches
   * between ascending and descending and never clears the sort.
   */
  sorting?: SortingState;
  onSortingChange?: OnChangeFn<SortingState>;
  /** `data` is already sorted, by the server or across every page, so show it as given. */
  manualSorting?: boolean;
  /** Column ids in the order to show them. Columns left out follow in their own order. */
  columnOrder?: string[];
  columnVisibility?: VisibilityState;
  onColumnVisibilityChange?: OnChangeFn<VisibilityState>;
  /** Room the shown columns need. In a narrower space the table scrolls sideways instead of squeezing them. */
  minWidthRem?: number;
}

export function DataTable<TData>({
  data,
  columns,
  loading = false,
  loadingRows = 8,
  onRowClick,
  getRowIsSelected,
  emptyTitle = 'No data',
  emptyDescription,
  className,
  fixedLayout = false,
  columnVisibilityMenu = false,
  defaultHiddenColumns,
  sorting,
  onSortingChange,
  manualSorting = false,
  columnOrder,
  columnVisibility,
  onColumnVisibilityChange,
  minWidthRem,
}: DataTableProps<TData>) {
  const [ownSorting, setOwnSorting] = React.useState<SortingState>([]);
  const [ownVisibility, setOwnVisibility] = React.useState<VisibilityState>(() => {
    const hidden = defaultHiddenColumns ?? [];
    return hidden.reduce<VisibilityState>((acc, id) => {
      acc[id] = false;
      return acc;
    }, {});
  });
  const [menuPosition, setMenuPosition] = React.useState<{ x: number; y: number } | null>(null);

  React.useEffect(() => {
    if (!columnVisibilityMenu || !menuPosition) return;

    const close = () => setMenuPosition(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuPosition(null);
    };

    document.addEventListener('click', close);
    document.addEventListener('contextmenu', close);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('click', close);
      document.removeEventListener('contextmenu', close);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [columnVisibilityMenu, menuPosition]);

  const table = useReactTable({
    data,
    columns,
    state: {
      sorting: sorting ?? ownSorting,
      columnVisibility: columnVisibility ?? ownVisibility,
      ...(columnOrder ? { columnOrder } : {}),
    },
    onSortingChange: onSortingChange ?? setOwnSorting,
    onColumnVisibilityChange: onColumnVisibilityChange ?? setOwnVisibility,
    manualSorting,
    enableMultiSort: false,
    enableSortingRemoval: sorting === undefined,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const visibleColumns = table.getVisibleLeafColumns();
  const menuColumns = table
    .getAllLeafColumns()
    .filter((column) => {
      const header = column.columnDef.header;
      const meta = column.columnDef.meta as TableColumnMeta<TData> | undefined;
      return column.getCanHide() && (typeof header === 'string' || typeof meta?.columnLabel === 'string');
    });
  const shownMenuColumns = menuColumns.filter((column) => column.getIsVisible()).length;

  const openColumnMenu = (event: React.MouseEvent) => {
    if (!columnVisibilityMenu) return;
    event.preventDefault();
    event.stopPropagation();
    setMenuPosition({ x: event.clientX, y: event.clientY });
  };

  return (
    <div className={cn('relative w-full overflow-x-auto', className)}>
      <table
        className={cn('w-full text-sm', fixedLayout && 'table-fixed')}
        style={minWidthRem ? { minWidth: `${minWidthRem}rem` } : undefined}
      >
        <thead onContextMenu={openColumnMenu}>
          {table.getHeaderGroups().map((headerGroup) => (
            <tr key={headerGroup.id} className="border-b border-border">
              {headerGroup.headers.map((header) => {
                const canSort = header.column.getCanSort();
                const sorted = header.column.getIsSorted();
                const meta = header.column.columnDef.meta as TableColumnMeta<TData> | undefined;
                const headerDef = header.column.columnDef.header;
                return (
                  <th
                    key={header.id}
                    data-sorted={sorted || undefined}
                    aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined}
                    className={cn(
                      'group/th py-2 px-3 text-left text-xs font-medium text-fg-tertiary uppercase tracking-wider whitespace-nowrap',
                      canSort && 'cursor-pointer select-none hover:text-fg-secondary',
                      meta?.headerClassName
                    )}
                    onClick={canSort ? header.column.getToggleSortingHandler() : undefined}
                    onContextMenu={openColumnMenu}
                  >
                    <span className={cn('flex items-center gap-1', meta?.headerContentClassName)}>
                      {canSort && typeof headerDef === 'string'
                        ? <SortHeaderLabel text={headerDef} />
                        : flexRender(headerDef, header.getContext())}
                      {canSort && (
                        <span className={cn('shrink-0', sorted ? 'text-accent-text' : 'text-fg-tertiary')}>
                          {sorted === 'asc' ? (
                            <ChevronUp className="h-3 w-3" />
                          ) : sorted === 'desc' ? (
                            <ChevronDown className="h-3 w-3" />
                          ) : (
                            <ChevronsUpDown className="h-3 w-3 opacity-50" />
                          )}
                        </span>
                      )}
                    </span>
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody>
          {loading ? (
            Array.from({ length: loadingRows }).map((_, i) => (
              <tr key={i} className="border-b border-border/50">
                {visibleColumns.map((_, j) => (
                  <td key={j} className="py-2 px-3">
                    <Skeleton className="h-4 w-full" />
                  </td>
                ))}
              </tr>
            ))
          ) : table.getRowModel().rows.length === 0 ? (
            <tr>
              <td colSpan={Math.max(1, visibleColumns.length)}>
                <EmptyState
                  title={emptyTitle}
                  description={emptyDescription}
                  className="py-12"
                />
              </td>
            </tr>
          ) : (
            table.getRowModel().rows.map((row) => {
              const isSelected = getRowIsSelected?.(row) ?? false;

              return (
                <tr
                  key={row.id}
                  data-state={isSelected ? 'selected' : undefined}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  className={cn(
                    'border-b border-border/50 transition-colors',
                    onRowClick && 'cursor-pointer hover:bg-bg-elevated',
                    isSelected && 'bg-accent/10 ring-1 ring-inset ring-accent/35 hover:bg-accent/15'
                  )}
                >
                  {row.getVisibleCells().map((cell) => {
                    const meta = cell.column.columnDef.meta as TableColumnMeta<TData> | undefined;
                    return (
                    <td key={cell.id} className={cn('py-2 px-3 text-fg-secondary', isSelected && 'text-fg', meta?.cellClassName)}>
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                    );
                  })}
                </tr>
              );
            })
          )}
        </tbody>
      </table>

      {columnVisibilityMenu && menuPosition && (
        <div
          className="fixed z-50 min-w-[180px] rounded-lg border border-border bg-bg-surface p-2 shadow-lg"
          style={{ left: menuPosition.x, top: menuPosition.y }}
          onClick={(event) => event.stopPropagation()}
        >
          <p className="px-2 pb-1 text-xs font-medium uppercase tracking-wide text-fg-tertiary">Columns</p>
          {menuColumns.map((column) => {
            const meta = column.columnDef.meta as TableColumnMeta<TData> | undefined;
            const header = column.columnDef.header;
            const label = meta?.columnLabel ?? (typeof header === 'string' ? header : undefined);
            if (typeof label !== 'string') return null;
            return (
              <label
                key={column.id}
                className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-sm text-fg-secondary hover:bg-bg-elevated"
              >
                <input
                  type="checkbox"
                  checked={column.getIsVisible()}
                  // A table with no columns left has nothing to right-click to bring one back.
                  disabled={column.getIsVisible() && shownMenuColumns === 1}
                  onChange={column.getToggleVisibilityHandler()}
                  className="h-3.5 w-3.5 accent-accent"
                />
                <span>{label}</span>
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}
