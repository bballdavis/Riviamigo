import React from 'react';
import { useMutation } from '@tanstack/react-query';
import { Upload } from 'lucide-react';
import { historyImportClient } from '@riviamigo/hooks';
import type { HistoryImportCatalog, HistoryImportFileSummary, HistoryImportMode } from '@riviamigo/types';
import { Button, Card, CardContent, CardHeader, CardTitle } from '@riviamigo/ui/primitives';
import { formatAppDateTime } from '@riviamigo/ui/lib/dateTime';
import {
  ImportOptions,
  STARTED_NOTICE,
  apiErrorMessage,
  count,
  metricIds,
  useGroupSelection,
  type ImportFormProps,
} from './HistoryImportForms';
import { settingsTarget } from '@/features/settings/search/settingsTarget';

export function FileImportCard({ vehicleId, catalog, catalogError, onStarted }: ImportFormProps) {
  const id = React.useId();
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const [file, setFile] = React.useState<File | null>(null);
  const [groups, setGroups] = useGroupSelection(catalog);
  const [mode, setMode] = React.useState<HistoryImportMode>('before_native');
  const [notice, setNotice] = React.useState<string | null>(null);
  const metrics = metricIds(catalog, groups);

  const send = (picked: File, dryRun: boolean) => historyImportClient.importFile(vehicleId, picked, {
    format: picked.name.toLowerCase().endsWith('.json') ? 'json' : 'csv',
    mode,
    dryRun,
    fileName: picked.name,
    metrics,
  });
  const preview = useMutation({ mutationFn: (picked: File) => send(picked, true) });
  const run = useMutation({
    mutationFn: (picked: File) => send(picked, false),
    onSuccess: () => {
      setFile(null);
      setNotice(STARTED_NOTICE);
      onStarted();
    },
  });
  const changed = () => { preview.reset(); run.reset(); setNotice(null); };
  const summary = run.data?.summary ?? preview.data?.summary ?? null;
  const error = run.isError ? run.error : preview.isError ? preview.error : null;
  const busy = preview.isPending || run.isPending;
  const previewed = preview.data?.summary ?? null;
  const nothingToImport = previewed != null && previewed.accepted === previewed.outside_mode;
  const nothingId = `${id}-nothing`;

  return (
    <Card>
      <CardHeader className="flex-col items-start gap-1">
        <CardTitle>File</CardTitle>
        <p className="text-sm text-fg-tertiary">Bring in history from a CSV or JSON file.</p>
      </CardHeader>
      <CardContent>
        <div className="grid gap-5">
          <div className="grid gap-1.5">
            <label htmlFor={`${id}-file`} className="text-sm font-medium text-fg-secondary">History file</label>
            <input
              ref={fileInputRef}
              id={`${id}-file`}
              type="file"
              accept=".csv,.json"
              className="sr-only"
              onChange={(event) => {
                setFile(event.target.files?.[0] ?? null);
                changed();
                event.target.value = '';
              }}
            />
            <div className="flex flex-wrap items-center gap-3">
              <Button
                variant="secondary"
                size="sm"
                iconLeft={<Upload className="h-3.5 w-3.5" />}
                {...settingsTarget('imports-file-choose', {
                  label: 'Choose a history file',
                  description: 'Pick a CSV or JSON file to import.',
                  keywords: ['upload', 'csv', 'json', 'file import', 'browse'],
                })}
                onClick={() => fileInputRef.current?.click()}
              >
                Choose file
              </Button>
              <span className="min-w-0 break-all text-sm text-fg-secondary">{file ? file.name : 'No file chosen'}</span>
            </div>
            <p className="text-xs text-fg-tertiary">Format: see the Importing history guide.</p>
          </div>
          <ImportOptions
            idPrefix={`${id}-options`}
            catalog={catalog}
            catalogError={catalogError}
            groups={groups}
            onGroupsChange={(next) => { setGroups(next); changed(); }}
            mode={mode}
            onModeChange={(next) => { setMode(next); changed(); }}
            modeLabel="File import mode"
          />
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              {...settingsTarget('imports-file-preview', {
                label: 'Preview a file import',
                description: 'See what a file would add before importing.',
                keywords: ['dry run', 'check', 'csv', 'json'],
              })}
              loading={preview.isPending}
              disabled={file == null || metrics.length === 0 || busy}
              onClick={() => { if (file) preview.mutate(file); }}
            >
              Preview
            </Button>
            <Button
              variant="primary"
              size="sm"
              {...settingsTarget('imports-file-import', {
                label: 'Import a history file',
                description: 'Import the chosen file.',
                keywords: ['upload', 'csv', 'json', 'run import'],
              })}
              loading={run.isPending}
              disabled={file == null || metrics.length === 0 || busy || nothingToImport}
              aria-describedby={nothingToImport ? nothingId : undefined}
              onClick={() => { if (file) run.mutate(file); }}
            >
              Import
            </Button>
          </div>
          {error ? (
            <p role="alert" className="text-sm text-status-danger">{apiErrorMessage(error, 'Could not read this file.')}</p>
          ) : null}
          {summary ? <FileSummary summary={summary} catalog={catalog} mode={mode} /> : null}
          {nothingToImport ? (
            <p id={nothingId} className="text-sm text-fg-secondary">{nothingToImportText(previewed, mode)}</p>
          ) : null}
          {notice ? <p role="status" className="text-sm text-fg-secondary">{notice}</p> : null}
        </div>
      </CardContent>
    </Card>
  );
}

function outsideModeText(summary: HistoryImportFileSummary, mode: HistoryImportMode) {
  const samples = `${count(summary.outside_mode)} ${summary.outside_mode === 1 ? 'sample' : 'samples'}`;
  return mode === 'fill_gaps'
    ? `${samples} ${summary.outside_mode === 1 ? 'comes' : 'come'} after the latest data Riviamigo collected and will be skipped.`
    : `${samples} ${summary.outside_mode === 1 ? 'falls' : 'fall'} where Riviamigo's own history begins or later and will be skipped.`;
}

function nothingToImportText(summary: HistoryImportFileSummary, mode: HistoryImportMode) {
  if (summary.accepted === 0) return 'Nothing to import: this file has no usable samples for the chosen metrics.';
  return mode === 'fill_gaps'
    ? 'Nothing to import: every sample comes after the latest data Riviamigo collected.'
    : "Nothing to import: every sample falls where Riviamigo's own history begins or later. Try Fill gaps to add history inside it.";
}

function FileSummary({
  summary,
  catalog,
  mode,
}: {
  summary: HistoryImportFileSummary;
  catalog: HistoryImportCatalog | undefined;
  mode: HistoryImportMode;
}) {
  const labels = new Map((catalog?.metrics ?? []).map((metric) => [metric.id, metric.label]));
  const counts = Object.entries(summary.metric_counts);
  return (
    <section aria-label="File preview" className="grid gap-2 rounded-lg border border-border p-3 text-sm">
      <p className="text-fg">
        {count(summary.accepted)} accepted · {count(summary.rejected)} rejected · {count(summary.ignored)} ignored
      </p>
      {summary.first_ts && summary.last_ts ? (
        <p className="text-xs text-fg-secondary">
          From {formatAppDateTime(summary.first_ts)} to {formatAppDateTime(summary.last_ts)}
        </p>
      ) : null}
      {summary.outside_mode > 0 ? (
        <p className="text-xs text-status-warning">{outsideModeText(summary, mode)}</p>
      ) : null}
      {counts.length > 0 ? (
        <ul className="grid gap-0.5 text-xs text-fg-secondary sm:grid-cols-2">
          {counts.map(([metric, value]) => <li key={metric}>{labels.get(metric) ?? metric}: {count(value)}</li>)}
        </ul>
      ) : null}
      {summary.errors.length > 0 ? (
        <ul className="grid gap-0.5 text-xs text-status-danger">
          {summary.errors.map((lineError) => (
            <li key={`${lineError.line}-${lineError.message}`}>Line {lineError.line}: {lineError.message}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
