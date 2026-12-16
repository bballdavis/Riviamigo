import React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCcw, X } from 'lucide-react';
import { historyImportClient, queryKeys } from '@riviamigo/hooks';
import type { HistoryImport, HistoryImportStatus, Vehicle } from '@riviamigo/types';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, SelectPicker } from '@riviamigo/ui/primitives';
import { formatAppDate, formatAppDateTime } from '@riviamigo/ui/lib/dateTime';
import { SettingsConfirmationDialog, type SettingsConfirmation } from '../../features/settings/SettingsConfirmationDialog';
import { HomeAssistantImportCard, apiErrorMessage } from './HistoryImportForms';
import { FileImportCard } from './HistoryImportFileCard';
import { settingsTarget } from '@/features/settings/search/settingsTarget';

interface HistoryImportSectionProps {
  vehicles: Vehicle[];
}

/** Poll only while an import is running or undoing; start, cancel and undo refresh the list themselves. */
const ACTIVE_POLL_MS = 3_000;

/** Same rule as Settings > Jobs: a missing role counts as manageable. */
function canManageVehicle(vehicle: Vehicle) {
  return vehicle.membership_role == null || vehicle.membership_role === 'owner' || vehicle.membership_role === 'manager';
}

/** Settings > Import history: bring in history from Home Assistant or a file, and undo it. */
export function HistoryImportSection({ vehicles: allVehicles }: HistoryImportSectionProps) {
  const queryClient = useQueryClient();
  // The import routes are owner/manager only, so a viewer's vehicles would just answer 403.
  const vehicles = React.useMemo(() => allVehicles.filter(canManageVehicle), [allVehicles]);
  const [selectedId, setSelectedId] = React.useState<string | null>(vehicles[0]?.id ?? null);
  const vehicle = vehicles.find((candidate) => candidate.id === selectedId) ?? vehicles[0] ?? null;
  const vehicleId = vehicle?.id ?? '';

  const catalog = useQuery({
    queryKey: queryKeys.historyImports.catalog,
    queryFn: () => historyImportClient.getCatalog(),
    staleTime: 5 * 60_000,
    enabled: vehicle != null,
  });
  const refreshImports = React.useCallback(
    () => queryClient.invalidateQueries({ queryKey: queryKeys.historyImports.byVehicle(vehicleId) }),
    [queryClient, vehicleId],
  );

  if (vehicle == null) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Import history</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-fg-tertiary">
            {allVehicles.length === 0
              ? 'No vehicles connected yet.'
              : 'Importing history needs the owner or manager role on a vehicle. Ask a vehicle owner to change your role.'}
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="grid gap-6">
      <ImportsCard
        vehicles={vehicles}
        vehicleId={vehicleId}
        onVehicleChange={setSelectedId}
        onChanged={refreshImports}
      />
      <HomeAssistantImportCard
        key={`home-assistant-${vehicleId}`}
        vehicleId={vehicleId}
        catalog={catalog.data}
        catalogError={catalog.isError}
        onStarted={refreshImports}
      />
      <FileImportCard
        key={`file-${vehicleId}`}
        vehicleId={vehicleId}
        catalog={catalog.data}
        catalogError={catalog.isError}
        onStarted={refreshImports}
      />
    </div>
  );
}

function ImportsCard({
  vehicles,
  vehicleId,
  onVehicleChange,
  onChanged,
}: {
  vehicles: Vehicle[];
  vehicleId: string;
  onVehicleChange: (vehicleId: string) => void;
  onChanged: () => void;
}) {
  const [confirmation, setConfirmation] = React.useState<SettingsConfirmation | null>(null);
  const imports = useQuery({
    queryKey: queryKeys.historyImports.byVehicle(vehicleId),
    queryFn: () => historyImportClient.list(vehicleId),
    staleTime: 2_000,
    refetchInterval: (query) =>
      query.state.error == null && query.state.data?.imports.some((item) => isActive(item.status))
        ? ACTIVE_POLL_MS
        : false,
  });
  const cancel = useMutation({
    mutationFn: (importId: string) => historyImportClient.cancel(vehicleId, importId),
    onSettled: onChanged,
  });
  const undo = useMutation({
    mutationFn: (importId: string) => historyImportClient.undo(vehicleId, importId),
    onSettled: onChanged,
  });
  const nativeFirst = imports.data?.native_first_ts ?? null;

  return (
    <Card>
      <CardHeader className="flex-wrap gap-3">
        <div className="min-w-0">
          <CardTitle
            {...settingsTarget('imports-list', {
              label: 'Past imports',
              description: 'Imports that have run, with progress, cancel and undo.',
              keywords: ['history', 'status', 'progress'],
            })}>Imports</CardTitle>
          <p className="mt-1 max-w-prose text-sm text-fg-tertiary">
            History brought in from Home Assistant or a file. Undo removes only the rows an import added.
          </p>
        </div>
        {vehicles.length > 1 ? (
          <div
            {...settingsTarget('imports-vehicle', {
              label: 'Import vehicle',
              description: 'Choose which vehicle history is imported into.',
              keywords: ['select vehicle', 'picker'],
              fallback: 'imports-list',
            })}
            className="w-full sm:w-56">
          <SelectPicker
            aria-label="Vehicle"
            size="sm"
            align="right"
            className="w-full sm:w-56"
            value={vehicleId}
            options={vehicles.map((option) => ({
              value: option.id,
              label: option.display_name,
              description: option.model,
            }))}
            onChange={onVehicleChange}
          />
          </div>
        ) : null}
      </CardHeader>
      <CardContent>
        {nativeFirst ? (
          <p className="mb-3 text-sm text-fg-secondary">
            Riviamigo's own history for this vehicle starts on {formatAppDate(nativeFirst)}. Imports fill in before that by default.
          </p>
        ) : null}
        {imports.isError ? (
          <p role="alert" className="text-sm text-status-danger">
            {apiErrorMessage(imports.error, 'Could not load imports.')}
          </p>
        ) : imports.isLoading ? (
          <p className="text-sm text-fg-tertiary">Loading imports…</p>
        ) : (imports.data?.imports.length ?? 0) === 0 ? (
          <p className="text-sm text-fg-tertiary">No imports yet.</p>
        ) : (
          <ul className="divide-y divide-border">
            {(imports.data?.imports ?? []).map((item) => (
              <ImportRow
                key={item.id}
                item={item}
                cancelling={cancel.isPending && cancel.variables === item.id}
                undoing={undo.isPending && undo.variables === item.id}
                actionError={
                  cancel.isError && cancel.variables === item.id
                    ? apiErrorMessage(cancel.error, 'Could not cancel this import.')
                    : undo.isError && undo.variables === item.id
                      ? apiErrorMessage(undo.error, 'Could not undo this import.')
                      : null
                }
                onCancel={() => cancel.mutate(item.id)}
                onUndo={() => setConfirmation({
                  title: `Remove the ${rowCount(item.rows_written)} this import added?`,
                  description: 'Data Riviamigo collected itself is not touched.',
                  confirmLabel: 'Undo import',
                  run: () => undo.mutateAsync(item.id),
                })}
              />
            ))}
          </ul>
        )}
      </CardContent>
      {confirmation ? (
        <SettingsConfirmationDialog confirmation={confirmation} onClose={() => setConfirmation(null)} />
      ) : null}
    </Card>
  );
}

function ImportRow({
  item,
  cancelling,
  undoing,
  actionError,
  onCancel,
  onUndo,
}: {
  item: HistoryImport;
  cancelling: boolean;
  undoing: boolean;
  actionError: string | null;
  onCancel: () => void;
  onUndo: () => void;
}) {
  const source = sourceText(item);
  const active = isActive(item.status);
  const meta = [
    `${rowCount(item.rows_written)} written`,
    item.range_start && item.range_end
      ? `Covers ${formatAppDate(item.range_start)} – ${formatAppDate(item.range_end)}`
      : null,
    `Started ${formatAppDateTime(item.created_at)}`,
  ].filter(Boolean).join(' · ');

  return (
    <li className="flex flex-col gap-3 py-4 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
      <div className="min-w-0 flex-1">
        <div className="break-words text-sm font-medium text-fg">{source}</div>
        {active && item.phase ? <p className="mt-0.5 text-xs text-fg-tertiary">{item.phase}</p> : null}
        {active && item.progress_total > 0 ? <ImportProgress item={item} source={source} /> : null}
        <p className="mt-1.5 text-xs text-fg-secondary">{meta}</p>
        {item.error ? <p className="mt-1 text-xs text-status-danger">{item.error}</p> : null}
        {actionError ? <p role="alert" className="mt-1 text-xs text-status-danger">{actionError}</p> : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-3">
        <ImportStatusBadge item={item} />
        {item.status === 'running' ? (
          <Button
            variant="secondary"
            size="sm"
            iconLeft={<X className="h-3.5 w-3.5" />}
            {...settingsTarget('imports-cancel', {
              label: 'Cancel a running import',
              description: 'Stop an import that is in progress.',
              keywords: ['abort', 'stop'],
              fallback: 'imports-list',
            })}
            loading={cancelling}
            disabled={item.cancel_requested}
            onClick={onCancel}
            aria-label={`Cancel import from ${source}`}
          >
            Cancel
          </Button>
        ) : null}
        {canUndo(item.status) ? (
          <Button
            variant="secondary"
            size="sm"
            iconLeft={<RotateCcw className="h-3.5 w-3.5" />}
            {...settingsTarget('imports-undo', {
              label: 'Undo an import',
              description: 'Remove only the rows an import added.',
              keywords: ['rollback', 'revert', 'delete imported', 'remove'],
              fallback: 'imports-list',
            })}
            loading={undoing}
            onClick={onUndo}
            aria-label={`Undo import from ${source}`}
          >
            Undo
          </Button>
        ) : null}
      </div>
    </li>
  );
}

function ImportProgress({ item, source }: { item: HistoryImport; source: string }) {
  const done = Math.min(item.progress_done, item.progress_total);
  const percent = Math.round((done / item.progress_total) * 100);
  return (
    <div className="mt-2 flex items-center gap-3">
      <div
        className="h-2 flex-1 overflow-hidden rounded-full bg-bg-elevated"
        role="progressbar"
        aria-label={`Progress of import from ${source}`}
        aria-valuemin={0}
        aria-valuemax={item.progress_total}
        aria-valuenow={done}
      >
        <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${percent}%` }} />
      </div>
      <span className="shrink-0 font-mono text-xs text-fg-secondary">
        {done.toLocaleString()}/{item.progress_total.toLocaleString()}
      </span>
    </div>
  );
}

const STATUS_BADGES: Record<HistoryImportStatus, { label: string; variant: 'default' | 'success' | 'info' | 'danger' | 'warning' }> = {
  running: { label: 'Running', variant: 'info' },
  completed: { label: 'Completed', variant: 'success' },
  failed: { label: 'Failed', variant: 'danger' },
  cancelled: { label: 'Cancelled', variant: 'warning' },
  undoing: { label: 'Undoing', variant: 'info' },
  undone: { label: 'Undone', variant: 'default' },
};

function ImportStatusBadge({ item }: { item: HistoryImport }) {
  const badge = item.status === 'running' && item.cancel_requested
    ? { label: 'Cancelling', variant: 'warning' as const }
    : STATUS_BADGES[item.status] ?? { label: item.status, variant: 'default' as const };
  return <Badge variant={badge.variant} dot={badge.variant !== 'default'}>{badge.label}</Badge>;
}

function sourceText(item: HistoryImport) {
  return item.source === 'home_assistant' ? `Home Assistant (${item.source_label})` : item.source_label;
}

function rowCount(rows: number) {
  return `${rows.toLocaleString()} ${rows === 1 ? 'row' : 'rows'}`;
}

function isActive(status: HistoryImportStatus) {
  return status === 'running' || status === 'undoing';
}

function canUndo(status: HistoryImportStatus) {
  return status === 'completed' || status === 'failed' || status === 'cancelled';
}
