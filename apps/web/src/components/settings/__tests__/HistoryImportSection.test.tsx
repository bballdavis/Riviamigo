import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryImport, HistoryImportCatalog, HomeAssistantDiscovery, Vehicle } from '@riviamigo/types';

vi.mock('@riviamigo/ui/primitives', async () => import('../../../test/mockPrimitives'));
vi.mock('@riviamigo/ui/lib/dateTime', () => ({
  formatAppDateTime: (value: string) => `at ${value}`,
  formatAppDate: (value: string) => value,
  appDatePartsToDate: (parts: { year: number; month: number; day: number }) =>
    new Date(Date.UTC(parts.year, parts.month - 1, parts.day)),
}));
vi.mock('lucide-react', () => ({
  Play: () => <svg />,
  RotateCcw: () => <svg />,
  Search: () => <svg />,
  Upload: () => <svg />,
  X: () => <svg />,
}));

const api = vi.hoisted(() => ({
  getCatalog: vi.fn(),
  list: vi.fn(),
  discoverHomeAssistant: vi.fn(),
  startHomeAssistant: vi.fn(),
  importFile: vi.fn(),
  cancel: vi.fn(),
  undo: vi.fn(),
}));

vi.mock('@riviamigo/hooks', () => ({
  historyImportClient: api,
  queryKeys: {
    historyImports: {
      catalog: ['history-imports', 'catalog'],
      byVehicle: (vehicleId: string | null) => ['history-imports', 'vehicle', vehicleId],
    },
  },
}));

import { HistoryImportSection } from '../HistoryImportSection';

const catalog: HistoryImportCatalog = {
  format: 'riviamigo.history.v1',
  groups: [
    { id: 'battery', label: 'Battery and range', description: 'Charge level, limit and range.', default_selected: true },
    { id: 'odometer', label: 'Odometer', description: 'Distance driven.', default_selected: true },
    { id: 'location', label: 'Location and motion', description: 'Position and speed.', default_selected: false },
  ],
  metrics: [
    { id: 'battery_level', label: 'Battery level', group: 'battery', kind: 'number', unit: '%', home_assistant_keys: ['battery_level'], accepted_units: ['%'] },
    { id: 'odometer_miles', label: 'Odometer', group: 'odometer', kind: 'number', unit: 'mi', home_assistant_keys: ['vehicle_mileage'], accepted_units: ['mi', 'km'] },
    { id: 'latitude', label: 'Latitude', group: 'location', kind: 'number', unit: null, home_assistant_keys: ['gnss_location'], accepted_units: [] },
  ],
};

function historyImport(overrides: Partial<HistoryImport> = {}): HistoryImport {
  return {
    id: 'import-1',
    vehicle_id: 'vehicle-1',
    source: 'home_assistant',
    source_label: 'homeassistant.local',
    mode: 'before_native',
    metrics: ['battery_level', 'odometer_miles'],
    status: 'running',
    phase: 'Reading Home Assistant history',
    progress_done: 3,
    progress_total: 10,
    samples_read: 900,
    rows_written: 120,
    samples_skipped: 0,
    metric_counts: { battery_level: 600, odometer_miles: 300 },
    range_start: null,
    range_end: null,
    error: null,
    cancel_requested: false,
    created_at: '2026-12-01T10:00:00Z',
    started_at: '2026-12-01T10:00:00Z',
    finished_at: null,
    undone_at: null,
    ...overrides,
  };
}

const running = historyImport();
const completed = historyImport({
  id: 'import-2',
  source: 'file',
  source_label: 'castor-history.csv',
  status: 'completed',
  phase: null,
  progress_done: 1,
  progress_total: 1,
  rows_written: 42,
  range_start: '2025-03-01T00:00:00Z',
  range_end: '2025-09-30T00:00:00Z',
  created_at: '2026-11-20T09:00:00Z',
  finished_at: '2026-11-20T09:01:00Z',
});

const discovery: HomeAssistantDiscovery = {
  home_assistant_version: '2026.11.2',
  warnings: ['Two Rivian entities are disabled in Home Assistant.'],
  vehicles: [
    {
      device_id: 'device-other',
      name: 'Pollux',
      model: 'R1T',
      vin: '7FCTGAAL0NN000002',
      matches_vehicle: false,
      entities: [],
      unmapped_entities: 0,
    },
    {
      device_id: 'device-castor',
      name: 'Castor',
      model: 'R1S',
      vin: '7FCTGAAL0NN000001',
      matches_vehicle: true,
      entities: [
        { entity_id: 'sensor.castor_battery_level', key: 'battery_level', metrics: ['battery_level'], name: 'Battery level', unit: '%', has_statistics: true, disabled: false },
        { entity_id: 'sensor.castor_odometer', key: 'vehicle_mileage', metrics: ['odometer_miles'], name: 'Odometer', unit: 'mi', has_statistics: true, disabled: false },
        { entity_id: 'device_tracker.castor', key: 'gnss_location', metrics: ['latitude'], name: 'Location', unit: null, has_statistics: false, disabled: false },
      ],
      unmapped_entities: 2,
    },
  ],
};

function vehicle(id: string, name: string, role: Vehicle['membership_role'] | null = 'owner'): Vehicle {
  return { id, display_name: name, model: 'R1S', membership_role: role } as Vehicle;
}

let queryClient: QueryClient;

function renderSection(vehicles: Vehicle[] = [vehicle('vehicle-1', 'Castor')]) {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <HistoryImportSection vehicles={vehicles} />
    </QueryClientProvider>,
  );
}

/** The interval the imports list asks React Query to poll at, for the query's current state. */
function pollInterval() {
  const query = queryClient.getQueryCache().find({ queryKey: ['history-imports', 'vehicle', 'vehicle-1'] });
  const interval = (query?.options as { refetchInterval?: unknown } | undefined)?.refetchInterval;
  if (typeof interval !== 'function') throw new Error('expected a refetchInterval function');
  return (interval as (query: unknown) => number | false)(query);
}

const previewSummary = {
  read: 10,
  accepted: 8,
  rejected: 0,
  ignored: 0,
  errors: [],
  first_ts: '2025-01-01T00:00:00Z',
  last_ts: '2025-06-30T00:00:00Z',
  outside_mode: 0,
  metric_counts: { battery_level: 8 },
};

function chooseFile(name = 'history.csv') {
  const file = new File(['timestamp,metric,value\n'], name, { type: 'text/csv' });
  fireEvent.change(screen.getByLabelText('History file'), { target: { files: [file] } });
  return file;
}

async function rowFor(text: string) {
  return (await screen.findByText(text)).closest('li') as HTMLLIElement;
}

describe('HistoryImportSection', () => {
  beforeEach(() => {
    api.getCatalog.mockReset().mockResolvedValue(catalog);
    api.list.mockReset().mockResolvedValue({ imports: [running, completed], native_first_ts: '2026-01-05T08:00:00Z' });
    api.discoverHomeAssistant.mockReset();
    api.startHomeAssistant.mockReset();
    api.importFile.mockReset();
    api.cancel.mockReset();
    api.undo.mockReset();
  });

  it('lists imports with a running import’s phase and progress', async () => {
    renderSection();
    const row = await rowFor('Home Assistant (homeassistant.local)');
    expect(api.list).toHaveBeenCalledWith('vehicle-1');
    expect(within(row).getByText('Running')).toBeInTheDocument();
    expect(within(row).getByText('Reading Home Assistant history')).toBeInTheDocument();
    expect(within(row).getByText('3/10')).toBeInTheDocument();
    expect(within(row).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '3');
    expect(within(row).getByRole('button', { name: 'Cancel import from Home Assistant (homeassistant.local)' })).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: /^Undo/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Riviamigo's own history for this vehicle starts on 2026-01-05T08:00:00Z\./)).toBeInTheDocument();
  });

  it('asks before undoing a completed import, then undoes it', async () => {
    api.undo.mockResolvedValue({ ...completed, status: 'undoing' });
    renderSection();
    const row = await rowFor('castor-history.csv');
    expect(within(row).getByText('Completed')).toBeInTheDocument();
    expect(within(row).getByText(/42 rows written · Covers 2025-03-01T00:00:00Z – 2025-09-30T00:00:00Z/)).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: /^Cancel/ })).not.toBeInTheDocument();

    fireEvent.click(within(row).getByRole('button', { name: 'Undo import from castor-history.csv' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Remove the 42 rows this import added?')).toBeInTheDocument();
    expect(within(dialog).getByText('Data Riviamigo collected itself is not touched.')).toBeInTheDocument();
    expect(api.undo).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Undo import' }));
    await waitFor(() => expect(api.undo).toHaveBeenCalledWith('vehicle-1', 'import-2'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('cancels a running import', async () => {
    api.cancel.mockResolvedValue({ ...running, cancel_requested: true });
    renderSection();
    const row = await rowFor('Home Assistant (homeassistant.local)');
    fireEvent.click(within(row).getByRole('button', { name: 'Cancel import from Home Assistant (homeassistant.local)' }));
    await waitFor(() => expect(api.cancel).toHaveBeenCalledWith('vehicle-1', 'import-1'));
  });

  it('finds Home Assistant vehicles, preselects the matching one, and starts an import', async () => {
    api.discoverHomeAssistant.mockResolvedValue(discovery);
    api.startHomeAssistant.mockResolvedValue(historyImport({ id: 'import-3' }));
    renderSection();
    await rowFor('castor-history.csv');

    fireEvent.change(screen.getByLabelText('Home Assistant URL'), { target: { value: 'http://homeassistant.local:8123' } });
    const token = screen.getByLabelText('Long-lived access token');
    expect(token).toHaveAttribute('type', 'password');
    expect(token).toHaveAttribute('autocomplete', 'off');
    fireEvent.change(token, { target: { value: 'secret-token' } });
    fireEvent.click(screen.getByRole('button', { name: 'Find vehicles' }));

    await waitFor(() => expect(api.discoverHomeAssistant).toHaveBeenCalledWith('vehicle-1', {
      base_url: 'http://homeassistant.local:8123',
      access_token: 'secret-token',
    }));
    const castor = await screen.findByRole('radio', { name: 'Castor' });
    expect(castor).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Pollux' })).not.toBeChecked();
    expect(screen.getByText('Matches this vehicle')).toBeInTheDocument();
    expect(screen.getByText('R1S · VIN 7FCTGAAL0NN000001 · 3 entities')).toBeInTheDocument();
    expect(screen.getByText('Two Rivian entities are disabled in Home Assistant.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Start import' }));
    await waitFor(() => expect(api.startHomeAssistant).toHaveBeenCalledWith('vehicle-1', {
      base_url: 'http://homeassistant.local:8123',
      access_token: 'secret-token',
      device_id: 'device-castor',
      metrics: ['battery_level', 'odometer_miles'],
      mode: 'before_native',
      use_statistics: true,
    }));
    await waitFor(() => expect(screen.getByLabelText('Long-lived access token')).toHaveValue(''));
    expect(screen.getAllByRole('status').some((node) => node.textContent?.startsWith('Import started.'))).toBe(true);
  });

  it('shows the API message when Home Assistant cannot be reached', async () => {
    api.discoverHomeAssistant.mockRejectedValue(Object.assign(new Error('503 unavailable'), {
      detail: { status: 503, code: 'service_unavailable', message: 'Home Assistant did not answer at that address' },
    }));
    renderSection();
    fireEvent.change(screen.getByLabelText('Home Assistant URL'), { target: { value: 'http://homeassistant.local:8123' } });
    fireEvent.change(screen.getByLabelText('Long-lived access token'), { target: { value: 'secret-token' } });
    fireEvent.click(screen.getByRole('button', { name: 'Find vehicles' }));
    expect(await screen.findByText('Home Assistant did not answer at that address.')).toHaveAttribute('role', 'alert');
  });

  it('previews a file before importing it', async () => {
    api.importFile.mockResolvedValue({
      summary: {
        read: 123,
        accepted: 120,
        rejected: 2,
        ignored: 1,
        errors: [{ line: 3, message: 'Unknown metric "range_km"' }],
        first_ts: '2025-01-01T00:00:00Z',
        last_ts: '2025-06-30T00:00:00Z',
        outside_mode: 5,
        metric_counts: { battery_level: 80, odometer_miles: 40 },
      },
      import: null,
    });
    renderSection();
    await rowFor('castor-history.csv');

    const file = new File(['timestamp,metric,value\n'], 'history.csv', { type: 'text/csv' });
    fireEvent.change(screen.getByLabelText('History file'), { target: { files: [file] } });
    expect(screen.getByText('history.csv')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));

    await waitFor(() => expect(api.importFile).toHaveBeenCalledWith('vehicle-1', file, {
      format: 'csv',
      mode: 'before_native',
      dryRun: true,
      fileName: 'history.csv',
      metrics: ['battery_level', 'odometer_miles'],
    }));
    const preview = await screen.findByRole('region', { name: 'File preview' });
    expect(within(preview).getByText('120 accepted · 2 rejected · 1 ignored')).toBeInTheDocument();
    expect(within(preview).getByText("5 samples fall where Riviamigo's own history begins or later and will be skipped.")).toBeInTheDocument();
    expect(within(preview).getByText('Battery level: 80')).toBeInTheDocument();
    expect(within(preview).getByText('Line 3: Unknown metric "range_km"')).toBeInTheDocument();
  });

  it('imports a file without previewing it first', async () => {
    api.importFile.mockResolvedValue({ summary: previewSummary, import: historyImport({ id: 'import-4', source: 'file' }) });
    renderSection();
    await rowFor('castor-history.csv');
    const listCalls = api.list.mock.calls.length;

    const file = chooseFile();
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));

    await waitFor(() => expect(api.importFile).toHaveBeenCalledWith('vehicle-1', file, {
      format: 'csv',
      mode: 'before_native',
      dryRun: false,
      fileName: 'history.csv',
      metrics: ['battery_level', 'odometer_miles'],
    }));
    await waitFor(() => expect(screen.getAllByRole('status').some((node) => node.textContent?.startsWith('Import started.'))).toBe(true));
    expect(screen.getByText('No file chosen')).toBeInTheDocument();
    await waitFor(() => expect(api.list.mock.calls.length).toBeGreaterThan(listCalls));
  });

  it('describes skipped samples by mode and blocks an import with nothing to write', async () => {
    api.importFile.mockResolvedValue({ summary: { ...previewSummary, accepted: 8, outside_mode: 8 }, import: null });
    renderSection();
    await rowFor('castor-history.csv');

    chooseFile();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    const preview = await screen.findByRole('region', { name: 'File preview' });
    expect(within(preview).getByText("8 samples fall where Riviamigo's own history begins or later and will be skipped.")).toBeInTheDocument();
    const importButton = screen.getByRole('button', { name: 'Import' });
    expect(importButton).toBeDisabled();
    expect(screen.getByText(/Nothing to import: every sample falls where Riviamigo's own history begins or later\./)).toBeInTheDocument();
    expect(importButton).toHaveAccessibleDescription(/Nothing to import/);

    expect(screen.getByRole('group', { name: 'File import mode' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Fill gaps' }));
    expect(screen.queryByRole('region', { name: 'File preview' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Fill gaps' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(api.importFile).toHaveBeenLastCalledWith('vehicle-1', expect.any(File), expect.objectContaining({ mode: 'fill_gaps', dryRun: true })));
    const fillPreview = await screen.findByRole('region', { name: 'File preview' });
    expect(within(fillPreview).getByText('8 samples come after the latest data Riviamigo collected and will be skipped.')).toBeInTheDocument();
    expect(screen.getByText('Nothing to import: every sample comes after the latest data Riviamigo collected.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled();
  });

  it('allows the import when only some samples are skipped', async () => {
    api.importFile.mockResolvedValue({ summary: { ...previewSummary, accepted: 8, outside_mode: 3 }, import: null });
    renderSection();
    await rowFor('castor-history.csv');
    chooseFile();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('region', { name: 'File preview' });
    expect(screen.getByRole('button', { name: 'Import' })).toBeEnabled();
    expect(screen.queryByText(/Nothing to import/)).not.toBeInTheDocument();
  });

  it('shows the API message when an undo fails', async () => {
    api.undo.mockRejectedValue(Object.assign(new Error('409 conflict'), {
      detail: { status: 409, code: 'conflict', message: 'another import is already running for this vehicle' },
    }));
    renderSection();
    const row = await rowFor('castor-history.csv');
    fireEvent.click(within(row).getByRole('button', { name: 'Undo import from castor-history.csv' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Undo import' }));

    await waitFor(() => expect(api.undo).toHaveBeenCalledWith('vehicle-1', 'import-2'));
    const alert = await within(await rowFor('castor-history.csv')).findByRole('alert');
    expect(alert).toHaveTextContent('Another import is already running for this vehicle.');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('accepts a bare address in the URL field and starts with statistics off when switched off', async () => {
    api.discoverHomeAssistant.mockResolvedValue(discovery);
    api.startHomeAssistant.mockResolvedValue(historyImport({ id: 'import-3' }));
    renderSection();
    await rowFor('castor-history.csv');

    const url = screen.getByLabelText('Home Assistant URL');
    expect(url).toHaveAttribute('type', 'text');
    expect(url).toHaveAttribute('inputmode', 'url');
    expect(url).toHaveAttribute('placeholder', 'http://192.168.1.20:8123');
    fireEvent.change(url, { target: { value: '192.168.1.20:8123' } });
    fireEvent.change(screen.getByLabelText('Long-lived access token'), { target: { value: 'secret-token' } });
    fireEvent.click(screen.getByRole('button', { name: 'Find vehicles' }));
    await waitFor(() => expect(api.discoverHomeAssistant).toHaveBeenCalledWith('vehicle-1', {
      base_url: '192.168.1.20:8123',
      access_token: 'secret-token',
    }));

    const statistics = await screen.findByRole('switch', { name: 'Use long-term statistics for older history' });
    expect(statistics).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(statistics);
    expect(statistics).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'Start import' }));
    await waitFor(() => expect(api.startHomeAssistant).toHaveBeenCalledWith('vehicle-1', expect.objectContaining({ use_statistics: false })));
  });

  it('polls every 3 seconds only while an import is active, and never while the list errors', async () => {
    renderSection();
    await rowFor('castor-history.csv');
    expect(pollInterval()).toBe(3_000);

    api.list.mockResolvedValue({ imports: [completed], native_first_ts: null });
    await queryClient.invalidateQueries({ queryKey: ['history-imports', 'vehicle', 'vehicle-1'] });
    await waitFor(() => expect(screen.queryByText('Running')).not.toBeInTheDocument());
    expect(pollInterval()).toBe(false);

    api.list.mockRejectedValue(Object.assign(new Error('403 forbidden'), { detail: { status: 403, code: 'forbidden', message: 'owner or manager role required' } }));
    await queryClient.invalidateQueries({ queryKey: ['history-imports', 'vehicle', 'vehicle-1'] });
    expect(await screen.findByRole('alert')).toHaveTextContent('Owner or manager role required.');
    expect(pollInterval()).toBe(false);
  });

  it('does not poll an errored list even when its last data had an active import', async () => {
    api.list.mockRejectedValue(new Error('boom'));
    renderSection();
    await screen.findByRole('alert');
    expect(pollInterval()).toBe(false);
    expect(api.list).toHaveBeenCalledTimes(1);
  });

  it('asks for the owner or manager role instead of loading imports for viewer-only vehicles', () => {
    renderSection([vehicle('vehicle-1', 'Castor', 'viewer')]);
    expect(screen.getByText(/needs the owner or manager role/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Home Assistant URL')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('History file')).not.toBeInTheDocument();
    expect(api.list).not.toHaveBeenCalled();
    expect(api.getCatalog).not.toHaveBeenCalled();
  });

  it('skips viewer vehicles and treats a missing role as manageable', async () => {
    renderSection([vehicle('vehicle-1', 'Castor', 'viewer'), vehicle('vehicle-2', 'Pollux', null), vehicle('vehicle-3', 'Helix', 'manager')]);
    await waitFor(() => expect(api.list).toHaveBeenCalledWith('vehicle-2'));
    expect(api.list).not.toHaveBeenCalledWith('vehicle-1');
    expect(screen.getByLabelText('Vehicle')).toBeInTheDocument();
    expect(screen.queryByText(/needs the owner or manager role/)).not.toBeInTheDocument();
  });

  it('says so when there are no vehicles', () => {
    renderSection([]);
    expect(screen.getByText('No vehicles connected yet.')).toBeInTheDocument();
    expect(api.list).not.toHaveBeenCalled();
  });
});
