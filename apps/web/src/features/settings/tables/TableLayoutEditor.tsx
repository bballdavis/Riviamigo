import React from 'react';
import { ChevronDown, ChevronUp, GripVertical } from 'lucide-react';
import {
  DataTable,
  defaultTableWidthRem,
  getTablePreview,
  sortDirectionLabels,
  sortTableRows,
  tableWidthRem,
  type ResolvedTableColumn,
  type ResolvedTableLayout,
  type TableInfo,
} from '@riviamigo/ui/tables';
import { useUnitPreferencesVersion } from '@riviamigo/ui/lib/useUnitPreferencesVersion';
import { Button, SegmentedControl, SelectPicker, Switch } from '@riviamigo/ui/primitives';
import { settingsTarget } from '@/features/settings/search/settingsTarget';

function moveColumn(columns: ResolvedTableColumn[], from: number, to: number) {
  const moved = columns[from];
  if (!moved || to < 0 || to >= columns.length || from === to) return columns;
  const next = columns.filter((_, index) => index !== from);
  next.splice(to, 0, moved);
  return next;
}

/** Edits one table's columns, order and default sort, over a preview that follows every change. */
export function TableLayoutEditor({ table, layout, disabled, onChange }: {
  table: TableInfo;
  layout: ResolvedTableLayout;
  disabled: boolean;
  onChange: (layout: ResolvedTableLayout) => void;
}) {
  // The preview's figures follow Settings > Units.
  const unitsVersion = useUnitPreferencesVersion();
  const [dragged, setDragged] = React.useState<string | null>(null);
  const [announcement, setAnnouncement] = React.useState('');
  const { columns, sort } = layout;
  const shownCount = columns.filter((column) => column.visible).length;
  const sortable = table.columns.filter((column) => column.sort);
  const sortLabels = sortDirectionLabels(sortable.find((column) => column.id === sort.columnId)?.sort ?? 'number');

  const preview = React.useMemo(() => getTablePreview(table.id), [table.id]);
  const previewRows = React.useMemo(
    () => sortTableRows(preview.rows, preview.columns, sort),
    // Efficiency sorts by the figure shown, which depends on the units.
    [preview, sort, unitsVersion],
  );
  const widthRem = tableWidthRem(table.id, columns);

  function move(from: number, to: number) {
    const next = moveColumn(columns, from, to);
    if (next === columns) return;
    onChange({ ...layout, columns: next });
    setAnnouncement(`${columns[from]?.label ?? ''} moved to position ${to + 1} of ${columns.length}`);
  }

  return (
    <div className="grid min-w-0 gap-5">
      <section className="min-w-0" aria-label="Preview"
        {...settingsTarget('tables-preview', {
          label: 'Table preview',
          description: 'See the table with your changes before you save them.',
          keywords: ['example', 'sample', 'try'],
          reveal: 'tables-edit',
        })}>
        <h4 className="mb-2 text-xs font-medium uppercase tracking-wider text-fg-tertiary">Preview</h4>
        <div className="min-w-0 rounded-xl border border-border p-3">
          <DataTable
            // Rows with a tag button would otherwise be taller than the rest.
            className="[&_tbody_tr]:h-[2.875rem]"
            data={previewRows}
            columns={preview.columns}
            fixedLayout={preview.fixedLayout}
            manualSorting
            sorting={[{ id: sort.columnId, desc: sort.desc }]}
            onSortingChange={(update) => {
              const next = (typeof update === 'function' ? update([{ id: sort.columnId, desc: sort.desc }]) : update)[0];
              if (next && !disabled) onChange({ ...layout, sort: { columnId: next.id, desc: next.desc } });
            }}
            columnOrder={columns.map((column) => column.id)}
            columnVisibility={Object.fromEntries(columns.map((column) => [column.id, column.visible]))}
            minWidthRem={widthRem}
          />
        </div>
        <p className="mt-2 text-xs text-fg-tertiary">
          Example data.{' '}
          {widthRem > defaultTableWidthRem(table.id)
            ? 'These columns take more room than the app default, so the table scrolls sideways where they do not fit. '
            : ''}
          On a narrow screen the page shows cards instead, sorted the same way but always with the same details.
        </p>
      </section>

      <section className="grid gap-2" aria-label="Default sort">
        <h4 className="text-xs font-medium uppercase tracking-wider text-fg-tertiary">Default sort</h4>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="sm:w-56"
            {...settingsTarget('tables-sort-column', {
              label: 'Default sort column',
              description: 'The column a table is sorted by when you open its page.',
              keywords: ['order by', 'sort by', 'initial sort'],
              reveal: 'tables-edit',
            })}>
            <SelectPicker
              className="w-full"
              aria-label="Default sort column"
              value={sort.columnId}
              disabled={disabled}
              options={sortable.map((column) => ({ value: column.id, label: column.label }))}
              onChange={(columnId) => onChange({ ...layout, sort: { ...sort, columnId } })}
            />
          </div>
          <div
            {...settingsTarget('tables-sort-direction', {
              label: 'Default sort direction',
              description: 'Highest, newest or longest first, or the other way round.',
              keywords: ['ascending', 'descending', 'newest first', 'oldest first', 'reverse'],
              reveal: 'tables-edit',
            })}>
            <SegmentedControl
              label="Default sort direction"
              value={sort.desc ? 'desc' : 'asc'}
              options={[
                { value: 'desc', label: sortLabels.desc },
                { value: 'asc', label: sortLabels.asc },
              ]}
              onChange={(direction) => { if (!disabled) onChange({ ...layout, sort: { ...sort, desc: direction === 'desc' } }); }}
              optionClassName="sm:h-7"
            />
          </div>
        </div>
      </section>

      <section className="min-w-0" aria-label="Columns"
        {...settingsTarget('tables-columns', {
          label: 'Table columns and order',
          description: 'Show, hide and reorder a table\'s columns, such as Average Speed and Top Speed in Trip History.',
          keywords: ['show column', 'hide column', 'reorder', 'move', 'average speed', 'top speed', 'fields'],
          reveal: 'tables-edit',
        })}>
        <h4 className="mb-2 text-xs font-medium uppercase tracking-wider text-fg-tertiary">Columns</h4>
        <ol className="overflow-hidden rounded-xl border border-border">
          {columns.map((column, index) => (
            <li
              key={column.id}
              data-column-id={column.id}
              draggable={!disabled}
              onDragStart={(event) => {
                setDragged(column.id);
                event.dataTransfer.effectAllowed = 'move';
                // Firefox starts a drag only when it carries data.
                event.dataTransfer.setData('text/plain', column.id);
              }}
              onDragOver={(event) => {
                if (!dragged) return;
                event.preventDefault();
                if (dragged !== column.id) move(columns.findIndex((entry) => entry.id === dragged), index);
              }}
              onDrop={(event) => event.preventDefault()}
              onDragEnd={() => setDragged(null)}
              className={`flex items-center gap-2 border-b border-border bg-bg px-3 py-2 last:border-0 ${dragged === column.id ? 'opacity-50' : ''}`}
            >
              <GripVertical className="hidden h-4 w-4 shrink-0 cursor-grab text-fg-tertiary sm:block" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className={`text-sm font-medium ${column.visible ? 'text-fg' : 'text-fg-tertiary'}`}>{column.label}</p>
                {column.note ? <p className="text-xs text-fg-tertiary">{column.note}</p> : null}
              </div>
              <Button variant="secondary" size="sm" className="h-11 w-11 px-0 sm:h-8 sm:w-8" aria-label={`Move ${column.label} up`} title="Move up"
                disabled={disabled || index === 0} iconLeft={<ChevronUp className="h-4 w-4" aria-hidden="true" />} onClick={() => move(index, index - 1)} />
              <Button variant="secondary" size="sm" className="h-11 w-11 px-0 sm:h-8 sm:w-8" aria-label={`Move ${column.label} down`} title="Move down"
                disabled={disabled || index === columns.length - 1} iconLeft={<ChevronDown className="h-4 w-4" aria-hidden="true" />} onClick={() => move(index, index + 1)} />
              <Switch
                checked={column.visible}
                aria-label={`Show ${column.label}`}
                disabled={disabled || (column.visible && shownCount === 1)}
                {...(column.visible && shownCount === 1 ? { title: 'At least one column must stay visible' } : {})}
                onChange={(visible) => onChange({
                  ...layout,
                  columns: columns.map((entry) => (entry.id === column.id ? { ...entry, visible } : entry)),
                })}
              />
            </li>
          ))}
        </ol>
        <p className="sr-only" aria-live="polite">{announcement}</p>
      </section>
    </div>
  );
}
