import { getEfficiencyDisplay } from '@riviamigo/ui/lib/utils';
import {
  getTableInfo,
  sortDirectionLabels,
  type TableColumnInfo,
  type TableId,
  type TableSort,
} from '@riviamigo/ui/tables';
import { LinkedTableOptionSchema, type LinkedTableOption, type WidgetInstance } from '../../schema';

/** The table widgets a card can link to, and the table each one shows. */
const LINKABLE_TABLES: Readonly<Record<string, TableId>> = {
  'trips.table': 'trips',
  'charging.sessions.table': 'charging-sessions',
};

const EFFICIENCY_COLUMN = 'efficiency_wh_mi';

export function linkableTableId(widget: Pick<WidgetInstance, 'definitionId'>): TableId | null {
  return LINKABLE_TABLES[widget.definitionId] ?? null;
}

/** The stored link, or null when the option is missing or malformed. */
export function readLinkedTable(options: unknown): LinkedTableOption | null {
  if (!options || typeof options !== 'object') return null;
  const parsed = LinkedTableOptionSchema.safeParse((options as { linkedTable?: unknown }).linkedTable);
  return parsed.success ? parsed.data : null;
}

export function sortableColumns(tableId: TableId): TableColumnInfo[] {
  return getTableInfo(tableId).columns.filter((column) => column.sort);
}

/** How the two directions of a linked sort read, e.g. "Longest first". */
export function linkSortLabels(column: TableColumnInfo): { desc: string; asc: string } {
  // "Highest first" would mean opposite trips in mi/kWh and in Wh/mi.
  if (column.id === EFFICIENCY_COLUMN) return { desc: 'Least efficient first', asc: 'Most efficient first' };
  return sortDirectionLabels(column.sort ?? 'number');
}

/**
 * The sort a link asks its table for, or null when the table cannot sort by
 * that column. Tables sort efficiency by the figure they show, so the
 * direction flips when that is distance per energy.
 */
export function resolveLinkSort(tableId: TableId, sort: LinkedTableOption['sort']): TableSort | null {
  if (!sort || !sortableColumns(tableId).some((column) => column.id === sort.columnId)) return null;
  const flipped = sort.columnId === EFFICIENCY_COLUMN && getEfficiencyDisplay() === 'distance_per_energy';
  return { columnId: sort.columnId, desc: flipped ? !sort.desc : sort.desc };
}

/** The table as the page names it. */
export function linkedTableName(tableId: TableId, title: string | undefined): string {
  return title?.trim() || getTableInfo(tableId).label;
}

/** Accessible name of a card linked to a table. */
export function tableLinkLabel(tableId: TableId, title: string | undefined, sort: LinkedTableOption['sort']): string {
  const name = linkedTableName(tableId, title);
  const column = sort ? sortableColumns(tableId).find((entry) => entry.id === sort.columnId) : undefined;
  if (!sort || !column) return `Show ${name}`;
  const direction = linkSortLabels(column)[sort.desc ? 'desc' : 'asc'];
  return `Sort ${name} by ${column.label}, ${direction.charAt(0).toLowerCase()}${direction.slice(1)}`;
}
