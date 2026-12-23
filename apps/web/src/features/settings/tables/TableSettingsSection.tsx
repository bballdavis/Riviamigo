import React from 'react';
import { ArrowLeft, Pencil } from 'lucide-react';
import { useUpdateTableLayout, useUserPreferences } from '@riviamigo/hooks';
import {
  TABLE_CATALOG,
  resolveTableLayout,
  sameTableLayout,
  sortDirectionLabels,
  toSavedTableLayout,
  type ResolvedTableLayout,
  type TableId,
  type TableInfo,
} from '@riviamigo/ui/tables';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle } from '@riviamigo/ui/primitives';
import { defineSettingsTargets } from '@/features/settings/search/settingsTarget';
import { appDefaultResetCopy, RESET_TO_APP_DEFAULT_ICON, ResetToAppDefaultDialog, ResetToAppDefaultTooltip } from '../ResetToAppDefault';
import { saveFailure } from '../drafts/saveFailure';
import { useSettingsDraft } from '../drafts/SettingsDraftProvider';
import { TableLayoutEditor } from './TableLayoutEditor';

/** Search metadata for the row actions, which every table repeats. */
defineSettingsTargets({
  'tables-edit': {
    label: 'Edit a table',
    description: 'Choose the columns, their order and the default sort of Trip History, Charging Sessions or Phantom Drain periods.',
    keywords: ['customize table', 'trip history', 'charging sessions', 'phantom drain', 'columns', 'list'],
  },
  'tables-reset-app-default': {
    label: 'Reset a table to the app default',
    description: 'Put a table\'s columns, order and default sort back to how they ship with Riviamigo.',
    keywords: ['restore', 'revert', 'original', 'undo', 'default columns'],
    fallback: 'tables-edit',
  },
});

type TableEdits = Partial<Record<TableId, ResolvedTableLayout>>;

function summarize(info: TableInfo, layout: ResolvedTableLayout) {
  const shown = layout.columns.filter((column) => column.visible).length;
  const sorted = info.columns.find((column) => column.id === layout.sort.columnId);
  const labels = sorted?.sort ? sortDirectionLabels(sorted.sort) : null;
  const direction = labels ? `, ${(layout.sort.desc ? labels.desc : labels.asc).toLowerCase()}` : '';
  return `${shown} of ${layout.columns.length} columns · Sorted by ${sorted?.label ?? ''}${direction}`;
}

/** Settings > Tables: every table in the catalog, each with an editor. Edits are held until the Settings bar saves them. */
export function TableSettingsSection() {
  const preferences = useUserPreferences();
  const updateLayout = useUpdateTableLayout();
  const [edits, setEdits] = React.useState<TableEdits>({});
  const [openTable, setOpenTable] = React.useState<TableId | null>(null);
  const [resetTable, setResetTable] = React.useState<TableInfo | null>(null);
  const [resetError, setResetError] = React.useState<string | null>(null);

  const savedLayouts = preferences.data?.table_layouts;
  const savedLayout = (tableId: TableId) => resolveTableLayout(tableId, savedLayouts?.[tableId]);
  const isEdited = (tableId: TableId) => {
    const edit = edits[tableId];
    return edit !== undefined && !sameTableLayout(edit, savedLayout(tableId));
  };
  const dropEdit = (tableId: TableId, saved?: ResolvedTableLayout) => setEdits((current) => {
    // Keep an edit made while the save was running.
    if (saved && current[tableId] !== saved) return current;
    const rest = { ...current };
    delete rest[tableId];
    return rest;
  });

  const { saving } = useSettingsDraft('tables', {
    isDirty: TABLE_CATALOG.some((table) => isEdited(table.id)),
    save: async () => {
      for (const table of TABLE_CATALOG) {
        const edit = edits[table.id];
        if (!edit || !isEdited(table.id)) continue;
        try {
          await updateLayout.mutateAsync({ tableId: table.id, layout: toSavedTableLayout(table.id, edit) });
        } catch (error) {
          throw saveFailure(error, `${table.label} could not be saved. Try again.`);
        }
        dropEdit(table.id, edit);
      }
    },
    discard: () => setEdits({}),
  });

  async function confirmReset(table: TableInfo) {
    try {
      await updateLayout.mutateAsync({ tableId: table.id, layout: null });
      dropEdit(table.id);
      setResetError(null);
    } catch {
      setResetError(`${table.label} could not be reset. Try again.`);
    } finally {
      setResetTable(null);
    }
  }

  if (!preferences.data) {
    return (
      <Card>
        <CardContent className="grid gap-3 p-5">
          {preferences.isError ? (
            <>
              <p className="text-sm text-fg-secondary">Your table settings could not be loaded.</p>
              <Button variant="secondary" size="sm" onClick={() => { void preferences.refetch(); }}>Retry</Button>
            </>
          ) : TABLE_CATALOG.map((table) => <div key={table.id} className="h-16 animate-pulse rounded-xl bg-bg-elevated" />)}
        </CardContent>
      </Card>
    );
  }

  const ResetIcon = RESET_TO_APP_DEFAULT_ICON;
  const openInfo = TABLE_CATALOG.find((table) => table.id === openTable);
  const statusBadges = (table: TableInfo) => (
    <>
      <Badge variant={savedLayouts?.[table.id] ? 'default' : 'info'} size="sm">{savedLayouts?.[table.id] ? 'Customized' : 'App default'}</Badge>
      {isEdited(table.id) ? <Badge variant="accent" size="sm">Unsaved</Badge> : null}
    </>
  );
  const resetButton = (table: TableInfo) => savedLayouts?.[table.id] ? (
    <ResetToAppDefaultTooltip kind="table" name={table.label}>
      <Button
        variant="secondary"
        size="sm"
        className="h-11 w-11 px-0 sm:h-8 sm:w-8"
        aria-label={appDefaultResetCopy('table', table.label).ariaLabel}
        data-settings-anchor="tables-reset-app-default"
        disabled={saving}
        iconLeft={<ResetIcon className="h-4 w-4 sm:h-3.5 sm:w-3.5" aria-hidden="true" />}
        onClick={() => setResetTable(table)}
      />
    </ResetToAppDefaultTooltip>
  ) : null;

  return (
    <div className="grid min-w-0 gap-5">
      <Card>
        {openInfo ? (
          <>
            <CardHeader>
              <div className="flex min-w-0 flex-1 items-start justify-between gap-3">
                <div className="min-w-0">
                  <Button variant="ghost" size="sm" className="-ml-3 mb-1 h-11 sm:h-7" iconLeft={<ArrowLeft className="h-4 w-4" aria-hidden="true" />} onClick={() => setOpenTable(null)}>All tables</Button>
                  <div className="flex flex-wrap items-center gap-2"><CardTitle>{openInfo.label}</CardTitle>{statusBadges(openInfo)}</div>
                  <p className="mt-1 text-sm text-fg-tertiary">{openInfo.description}</p>
                </div>
                {resetButton(openInfo)}
              </div>
            </CardHeader>
            <CardContent className="min-w-0">
              <TableLayoutEditor
                key={openInfo.id}
                table={openInfo}
                layout={edits[openInfo.id] ?? savedLayout(openInfo.id)}
                disabled={saving}
                onChange={(next) => setEdits((current) => ({ ...current, [openInfo.id]: next }))}
              />
            </CardContent>
          </>
        ) : (
          <>
            <CardHeader>
              <div className="min-w-0">
                <CardTitle>Tables</CardTitle>
                <p className="mt-1 text-sm text-fg-tertiary">Choose which columns each table shows, their order, and how it is sorted when you open it.</p>
              </div>
            </CardHeader>
            <CardContent>
              <div className="overflow-hidden rounded-xl border border-border">
                {TABLE_CATALOG.map((table) => (
                  <div key={table.id} className="flex items-center justify-between gap-3 border-b border-border bg-bg p-3 last:border-0">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2"><h3 className="text-sm font-medium text-fg">{table.label}</h3>{statusBadges(table)}</div>
                      <p className="mt-1 text-xs text-fg-tertiary">{summarize(table, edits[table.id] ?? savedLayout(table.id))}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        variant="secondary"
                        size="sm"
                        className="h-11 w-11 px-0 sm:h-8 sm:w-8"
                        aria-label={`Edit ${table.label}`}
                        title={`Edit ${table.label}`}
                        data-settings-anchor="tables-edit"
                        iconLeft={<Pencil className="h-4 w-4 sm:h-3.5 sm:w-3.5" aria-hidden="true" />}
                        onClick={() => setOpenTable(table.id)}
                      />
                      {resetButton(table)}
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </>
        )}
      </Card>
      {resetError ? <p role="alert" className="rounded-lg border border-status-danger/40 bg-status-danger/10 px-3 py-2 text-sm text-status-danger">{resetError}</p> : null}
      {resetTable ? (
        <ResetToAppDefaultDialog
          kind="table"
          name={resetTable.label}
          pending={updateLayout.isPending}
          onCancel={() => { if (!updateLayout.isPending) setResetTable(null); }}
          onConfirm={() => { void confirmReset(resetTable); }}
        />
      ) : null}
    </div>
  );
}
