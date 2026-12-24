import React from 'react';
import { SelectPicker } from '@riviamigo/ui/primitives';
import { getTableInfo } from '@riviamigo/ui/tables';
import type { LinkedTableOption, WidgetInstance } from '../schema';
import { linkableTableId, linkSortLabels, readLinkedTable, sortableColumns } from '../widgets/table/tableLinks';
import { Labeled, MissingNote, widgetLabels } from './linkFieldParts';

const NO_TABLE = '';
const MISSING_TABLE = '__missing-table__';
const KEEP_SORT = 'keep';

/** Whether a card's settings have anything to show here: a table on the dashboard, or a stored link to repair. */
export function offersLinkedTable(options: unknown, dashboardWidgets: readonly WidgetInstance[]) {
  return readLinkedTable(options) !== null || dashboardWidgets.some((widget) => linkableTableId(widget) !== null);
}

/**
 * The Linked table setting on a card: which table on this dashboard it opens,
 * and how that table is sorted when it does.
 */
export function LinkedTableField({
  options,
  dashboardWidgets,
  onChange,
}: {
  /** The card's stored options. */
  options: Record<string, unknown>;
  /** Every widget on the dashboard being edited, including ones a preview hides. */
  dashboardWidgets: readonly WidgetInstance[];
  onChange: (next: LinkedTableOption | null) => void;
}) {
  const link = readLinkedTable(options);
  const tables = [...dashboardWidgets]
    .filter((widget) => linkableTableId(widget) !== null)
    .sort((a, b) => a.layout.y - b.layout.y || a.layout.x - b.layout.x);

  const labels = widgetLabels(tables, (table) => getTableInfo(linkableTableId(table)!).label);
  const linked = link ? tables.find((table) => table.id === link.tableWidgetId) : undefined;
  const missing = Boolean(link && !linked);
  const linkedTableId = linked ? linkableTableId(linked) : null;
  const columns = linkedTableId ? sortableColumns(linkedTableId) : [];
  const sortValue = link?.sort && columns.some((column) => column.id === link.sort?.columnId)
    ? `${link.sort.columnId}:${link.sort.desc ? 'desc' : 'asc'}`
    : KEEP_SORT;

  function selectTable(tableWidgetId: string) {
    if (tableWidgetId === MISSING_TABLE || tableWidgetId === link?.tableWidgetId) return;
    // Another table has other columns, so the sort starts over.
    onChange(tableWidgetId ? { tableWidgetId } : null);
  }

  function selectSort(value: string) {
    if (!linked) return;
    const [columnId, direction] = value.split(':');
    onChange({
      tableWidgetId: linked.id,
      ...(value !== KEEP_SORT && columnId ? { sort: { columnId, desc: direction === 'desc' } } : {}),
    });
  }

  return (
    <div className="grid gap-2" data-testid="linked-table-field" data-state={missing ? 'missing' : link ? 'linked' : 'unlinked'}>
      <div className="grid grid-cols-2 gap-2">
        <Labeled label="Table">
          <SelectPicker
            className="w-full"
            value={missing ? MISSING_TABLE : linked?.id ?? NO_TABLE}
            onChange={selectTable}
            aria-label="Linked table"
            options={[
              { value: NO_TABLE, label: 'No linked table' },
              ...(missing ? [{ value: MISSING_TABLE, label: 'Missing table', disabled: true }] : []),
              ...tables.map((table) => ({ value: table.id, label: labels.get(table.id) ?? 'Table' })),
            ]}
          />
        </Labeled>
        <Labeled label="Sort">
          <SelectPicker
            className="w-full"
            value={sortValue}
            onChange={selectSort}
            disabled={!linked}
            aria-label="Linked table sort"
            searchable={columns.length > 4}
            searchPlaceholder="Search columns"
            options={[
              { value: KEEP_SORT, label: 'Keep current sort' },
              ...columns.flatMap((column) => {
                const directions = linkSortLabels(column);
                return [
                  { value: `${column.id}:desc`, label: `${column.label}: ${directions.desc}` },
                  { value: `${column.id}:asc`, label: `${column.label}: ${directions.asc}` },
                ];
              }),
            ]}
          />
        </Labeled>
      </div>
      {missing ? (
        <MissingNote onClear={() => onChange(null)}>
          The linked table is no longer on this dashboard. Choose another table or remove the link.
        </MissingNote>
      ) : (
        <p className="text-[11px] text-fg-tertiary">
          Outside edit mode, selecting this card brings up the table in that order. A card links to a
          chart or a table, so choosing one removes the other. The table&apos;s saved default sort stays.
        </p>
      )}
    </div>
  );
}
