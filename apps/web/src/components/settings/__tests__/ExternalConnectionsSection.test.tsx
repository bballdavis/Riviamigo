import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExternalConnectionsResponse } from '@riviamigo/types';

const apiMocks = vi.hoisted(() => ({
  getExternalConnections: vi.fn(),
  getAppVersion: vi.fn(),
  getUpdateCheckSettings: vi.fn(),
  updateUpdateCheckSettings: vi.fn(),
  updateExternalConnection: vi.fn(),
  testExternalConnection: vi.fn(),
  purgeExternalConnectionCache: vi.fn(),
  disableOptionalExternalConnections: vi.fn(),
}));

vi.mock('@riviamigo/hooks', () => ({
  api: apiMocks,
  queryKeys: {
    appVersion: { current: ['app-version'] },
    updateCheck: { current: ['update-check-settings'] },
    externalConnections: { all: ['external-connections'] },
  },
  BASEMAP_CONFIG_QUERY_KEY: ['external', 'basemap', 'config', 'v2'],
}));

vi.mock('@tanstack/react-router', () => ({ useBlocker: () => ({ status: 'idle' }) }));

import { SettingsDraftProvider } from '../../../features/settings/drafts/SettingsDraftProvider';
import { ExternalConnectionsSection } from '../ExternalConnectionsSection';

function response(canManage: boolean): ExternalConnectionsResponse {
  return {
    can_manage: canManage,
    connections: [{
      id: 'open_meteo',
      name: 'Open-Meteo weather',
      purpose: 'Estimated outside temperature along completed drives.',
      data_shared: ['Rounded drive coordinates by default', 'Drive date'],
      disabled_effect: 'No new estimated exterior temperatures; stored history remains.',
      execution: 'Server',
      privacy_url: 'https://open-meteo.com/en/terms',
      terms_url: 'https://open-meteo.com/en/terms',
      editable: canManage,
      enabled: true,
      mode: 'remote',
      endpoint: 'https://api.open-meteo.com/v1/forecast',
      endpoint_is_private: false,
      weather_precision: 'approximate',
      forecast_url: 'https://api.open-meteo.com/v1/forecast',
      archive_url: 'https://archive-api.open-meteo.com/v1/archive',
      base_url: null,
      light_url_template: null,
      dark_url_template: null,
      attribution: 'Weather data by Open-Meteo',
      attribution_url: 'https://open-meteo.com/',
      request_identifier: null,
      custom_autocomplete: false,
      allow_private_network: false,
      has_api_key: false,
      has_bearer_token: false,
      updated_at: '2026-07-14T12:00:00Z',
      last_attempt_at: null,
      last_success_at: null,
      last_error: null,
      last_test_at: null,
      last_test_ok: null,
      last_test_error: null,
      cache: {
        entries: 24,
        bytes: 4096,
        persistent: true,
        purgeable: true,
        description: 'Persistent address search results and reverse-geocoded addresses.',
      },
      request_count_today: 12,
    }],
  };
}

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <SettingsDraftProvider>
          <ExternalConnectionsSection />
        </SettingsDraftProvider>
      </QueryClientProvider>,
    ),
  };
}

function basemapResponse(overrides: Partial<ExternalConnectionsResponse['connections'][number]> = {}) {
  const data = response(true);
  const connection = data.connections[0]!;
  Object.assign(connection, {
    id: 'basemap',
    name: 'Map basemap',
    mode: 'remote',
    basemap_provider: 'auto',
    has_api_key: true,
    light_url_template: 'https://basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png',
    dark_url_template: 'https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png',
    ...overrides,
  });
  return data;
}

describe('ExternalConnectionsSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.getAppVersion.mockResolvedValue({ version: '2026.09.4+dev' });
    apiMocks.getUpdateCheckSettings.mockResolvedValue({ enabled: false, frequency: 'daily' });
    apiMocks.updateUpdateCheckSettings.mockImplementation(async (settings) => settings);
  });

  it('lists GitHub Releases as a connection and leaves checks disabled for read-only users', async () => {
    apiMocks.getExternalConnections.mockResolvedValue(response(false));
    renderSection();

    const nav = await screen.findByRole('navigation', { name: 'External connections' });
    const releasesEntry = within(nav).getByRole('button', { name: /GitHub Releases/ });
    expect(releasesEntry).toHaveTextContent('Disabled');
    fireEvent.click(releasesEntry);
    expect(screen.getByRole('switch', { name: 'Enable GitHub release checks' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('switch', { name: 'Enable GitHub release checks' })).toBeDisabled();
    const releaseLink = screen.getByRole('link', { name: 'View releases' });
    expect(releaseLink).toHaveAttribute('href', 'https://github.com/bballdavis/Riviamigo/releases');
    expect(releaseLink).toHaveAttribute('target', '_blank');
  });

  it('lets administrators enable release checks and select a frequency', async () => {
    apiMocks.getExternalConnections.mockResolvedValue(response(true));
    renderSection();

    fireEvent.click(await screen.findByRole('button', { name: /GitHub Releases/ }));
    const enabledSwitch = await screen.findByRole('switch', { name: 'Enable GitHub release checks' });
    await waitFor(() => expect(enabledSwitch).toBeEnabled());
    fireEvent.click(enabledSwitch);
    expect(apiMocks.updateUpdateCheckSettings).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(apiMocks.updateUpdateCheckSettings).toHaveBeenCalledWith({ enabled: true, frequency: 'daily' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Unsaved changes' })).not.toBeInTheDocument());

    fireEvent.click(await screen.findByRole('button', { name: 'GitHub release check frequency' }));
    fireEvent.click(screen.getByRole('option', { name: 'Hourly' }));
    expect(apiMocks.updateUpdateCheckSettings).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(apiMocks.updateUpdateCheckSettings).toHaveBeenLastCalledWith({ enabled: true, frequency: 'hourly' }));
  });

  it('discards staged release check changes without calling the API', async () => {
    apiMocks.getExternalConnections.mockResolvedValue(response(true));
    renderSection();

    fireEvent.click(await screen.findByRole('button', { name: /GitHub Releases/ }));
    const enabledSwitch = await screen.findByRole('switch', { name: 'Enable GitHub release checks' });
    await waitFor(() => expect(enabledSwitch).toBeEnabled());
    fireEvent.click(enabledSwitch);
    expect(enabledSwitch).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByRole('switch', { name: 'Enable GitHub release checks' })).toHaveAttribute('aria-checked', 'false');
    expect(apiMocks.updateUpdateCheckSettings).not.toHaveBeenCalled();
  });

  it('keeps the release check bar open with the failure message when the save is rejected', async () => {
    apiMocks.getExternalConnections.mockResolvedValue(response(true));
    apiMocks.updateUpdateCheckSettings.mockRejectedValueOnce(new Error('Network down'));
    renderSection();

    fireEvent.click(await screen.findByRole('button', { name: /GitHub Releases/ }));
    const enabledSwitch = await screen.findByRole('switch', { name: 'Enable GitHub release checks' });
    await waitFor(() => expect(enabledSwitch).toBeEnabled());
    fireEvent.click(enabledSwitch);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('GitHub release check settings could not be saved. The previous settings remain active.');
    expect(screen.getByRole('switch', { name: 'Enable GitHub release checks' })).toHaveAttribute('aria-checked', 'true');
  });

  it('shows disclosures and feature loss without controls to read-only users', async () => {
    apiMocks.getExternalConnections.mockResolvedValue(response(false));
    renderSection();

    expect((await screen.findAllByText('Open-Meteo weather')).length).toBeGreaterThan(0);
    expect(screen.getByText(/Rounded drive coordinates by default/)).toBeInTheDocument();
    expect(screen.getByText(/No new estimated exterior temperatures/)).toBeInTheDocument();
    expect(screen.getByText(/administrator controls the installation policy/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

  it('confirms and disables optional connections for administrators', async () => {
    const initial = response(true);
    const disabled = { ...initial, connections: initial.connections.map((item) => ({ ...item, enabled: false, mode: 'disabled' })) };
    apiMocks.getExternalConnections.mockResolvedValue(initial);
    apiMocks.disableOptionalExternalConnections.mockResolvedValue(disabled);
    const { client } = renderSection();
    const invalidateQueries = vi.spyOn(client, 'invalidateQueries');

    fireEvent.click(await screen.findByRole('button', { name: 'Disable optional' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Disable every optional external connection?' })).toBeInTheDocument();
    expect(apiMocks.disableOptionalExternalConnections).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Disable optional' }));
    await waitFor(() => expect(apiMocks.disableOptionalExternalConnections).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['external', 'basemap', 'config', 'v2'] });
  });

  it('shows persistent cache usage and lets administrators purge it', async () => {
    const data = response(true);
    const connection = data.connections[0]!;
    connection.id = 'nominatim';
    connection.name = 'OpenStreetMap Nominatim';
    apiMocks.getExternalConnections.mockResolvedValue(data);
    apiMocks.purgeExternalConnectionCache.mockResolvedValue({ purged_entries: 24, message: 'Persistent cache purged.' });
    renderSection();

    expect(await screen.findByText(/24 entries/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Purge cache' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Purge the OpenStreetMap Nominatim cache?' })).toBeInTheDocument();
    expect(apiMocks.purgeExternalConnectionCache).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Purge cache' }));
    await waitFor(() => expect(apiMocks.purgeExternalConnectionCache).toHaveBeenCalledWith('nominatim'));
  });

  it('explains both Weather location options from the info button', async () => {
    apiMocks.getExternalConnections.mockResolvedValue(response(true));
    renderSection();

    const info = await screen.findByRole('button', { name: 'About the Weather location setting' });
    expect(info.tagName).toBe('BUTTON');
    act(() => info.focus());

    const tip = await screen.findByRole('tooltip');
    expect(within(tip).getByText('Approximate (~1 km)')).toBeInTheDocument();
    expect(within(tip).getByText('Exact (~1 m)')).toBeInTheDocument();
    expect(tip).toHaveTextContent('including where drives start and end');
    expect(tip).toHaveTextContent('every 15 minutes');
  });

  it('does not refresh basemap config after a non-basemap save', async () => {
    const data = response(true);
    apiMocks.getExternalConnections.mockResolvedValue(data);
    apiMocks.updateExternalConnection.mockResolvedValue(data);
    const { client } = renderSection();
    const invalidateQueries = vi.spyOn(client, 'invalidateQueries');

    fireEvent.click(await screen.findByRole('button', { name: 'Weather location precision' }));
    fireEvent.click(screen.getByRole('option', { name: 'Exact (~1 m)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(apiMocks.updateExternalConnection).toHaveBeenCalledWith('open_meteo', expect.objectContaining({ weather_precision: 'exact' })));
    expect(apiMocks.updateExternalConnection.mock.calls[0]?.[1]).not.toHaveProperty('basemap_provider');
    expect(invalidateQueries).not.toHaveBeenCalledWith({ queryKey: ['external', 'basemap', 'config', 'v2'] });
  });

  it('refreshes basemap config after administrators add a write-only CARTO Basemap key', async () => {
    const data = response(true);
    const connection = data.connections[0]!;
    connection.id = 'basemap';
    connection.name = 'Map basemap';
    connection.mode = 'remote';
    connection.light_url_template = 'https://basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png';
    connection.dark_url_template = 'https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png';
    apiMocks.getExternalConnections.mockResolvedValue(data);
    apiMocks.updateExternalConnection.mockResolvedValue(data);
    const { client } = renderSection();
    const invalidateQueries = vi.spyOn(client, 'invalidateQueries');

    const apiKey = await screen.findByLabelText('CARTO Basemap key');
    fireEvent.change(apiKey, { target: { value: 'carto-secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(apiMocks.updateExternalConnection).toHaveBeenCalledWith('basemap', expect.objectContaining({
      api_key: 'carto-secret',
      basemap_provider: 'auto',
      mode: 'remote',
    })));
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['external', 'basemap', 'config', 'v2'] });
  });

  it('stages and saves an EIA API key typed for fuel prices', async () => {
    const data = response(true);
    const connection = data.connections[0]!;
    connection.id = 'fuel_prices';
    connection.name = 'Fuel prices';
    connection.mode = 'remote';
    apiMocks.getExternalConnections.mockResolvedValue(data);
    apiMocks.updateExternalConnection.mockResolvedValue(data);
    renderSection();

    const apiKey = await screen.findByLabelText('EIA API key');
    fireEvent.change(apiKey, { target: { value: 'eia-secret' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));

    await waitFor(() => expect(apiMocks.updateExternalConnection).toHaveBeenCalledWith('fuel_prices', expect.objectContaining({
      api_key: 'eia-secret',
    })));
  });

  it('lets administrators pin OpenFreeMap without exposing CARTO key controls', async () => {
    const data = basemapResponse({ has_api_key: true, basemap_provider: 'auto' });
    const updated = basemapResponse({
      has_api_key: true,
      basemap_provider: 'openfreemap',
      endpoint: 'https://tiles.openfreemap.org',
    });
    apiMocks.getExternalConnections.mockResolvedValue(data);
    apiMocks.updateExternalConnection.mockResolvedValue(updated);
    apiMocks.testExternalConnection.mockResolvedValue({ checks: [{ label: 'Basemap', message: 'OK' }], preview_data_url: null });
    renderSection();

    const mode = await screen.findByRole('button', { name: 'Map basemap mode' });
    const provider = screen.getByRole('button', { name: 'Basemap provider' });
    expect(mode).toHaveClass('h-9');
    expect(provider).toHaveClass('h-9');
    expect(mode.closest('label')).toHaveClass('content-start');
    expect(provider.closest('label')).toHaveClass('content-start');
    expect(mode.closest('label')?.parentElement).toHaveClass('items-start');

    fireEvent.click(provider);
    expect(screen.getByRole('option', { name: 'Automatic (recommended)' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: 'OpenFreeMap' }));

    expect(screen.queryByLabelText('CARTO Basemap key')).not.toBeInTheDocument();
    expect(screen.getByText(/Save to apply this provider to maps/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Test with synthetic data' }));
    await waitFor(() => expect(apiMocks.testExternalConnection).toHaveBeenCalledWith('basemap', expect.objectContaining({
      basemap_provider: 'openfreemap',
      mode: 'remote',
    })));
    expect(apiMocks.testExternalConnection.mock.calls[0]?.[1]).not.toHaveProperty('api_key');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(apiMocks.updateExternalConnection).toHaveBeenCalledWith('basemap', expect.objectContaining({
      basemap_provider: 'openfreemap',
      mode: 'remote',
    })));
    expect(apiMocks.updateExternalConnection.mock.calls[0]?.[1]).not.toHaveProperty('api_key');
    await waitFor(() => expect(screen.queryByText(/Save to apply this provider to maps/)).not.toBeInTheDocument());
  });

  it('requires an explicit write-only key entry when CARTO is pinned', async () => {
    const data = basemapResponse({ has_api_key: false, basemap_provider: 'openfreemap' });
    apiMocks.getExternalConnections.mockResolvedValue(data);
    apiMocks.updateExternalConnection.mockResolvedValue(data);
    renderSection();

    fireEvent.click(await screen.findByRole('button', { name: 'Basemap provider' }));
    fireEvent.click(screen.getByRole('option', { name: 'CARTO' }));
    const apiKey = screen.getByLabelText('CARTO Basemap key');
    expect(apiKey).toHaveAttribute('placeholder', 'Required for CARTO');
    fireEvent.change(apiKey, { target: { value: 'carto-secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(apiMocks.updateExternalConnection).toHaveBeenCalledWith('basemap', expect.objectContaining({
      api_key: 'carto-secret',
      basemap_provider: 'carto',
      mode: 'remote',
    })));
  });

  it('shows a not-verified indicator when a saved key has no current test', async () => {
    apiMocks.getExternalConnections.mockResolvedValue(basemapResponse());
    renderSection();

    expect((await screen.findAllByText('Not verified')).length).toBeGreaterThan(0);
  });

  it('shows a verified indicator after a current successful key test', async () => {
    apiMocks.getExternalConnections.mockResolvedValue(basemapResponse({
      last_test_at: '2026-07-14T12:01:00Z',
      last_test_ok: true,
    }));
    renderSection();

    expect(await screen.findByText('Key verified')).toBeInTheDocument();
  });

  it('shows a rejected indicator after a current unauthorized key test', async () => {
    apiMocks.getExternalConnections.mockResolvedValue(basemapResponse({
      last_test_at: '2026-07-14T12:01:00Z',
      last_test_ok: false,
      last_test_error: 'HTTP 401 Unauthorized',
    }));
    renderSection();

    expect(await screen.findByText('Key rejected')).toBeInTheDocument();
  });

  it('treats a test from before the key was saved as not verified', async () => {
    apiMocks.getExternalConnections.mockResolvedValue(basemapResponse({
      updated_at: '2026-07-14T12:02:00Z',
      last_test_at: '2026-07-14T12:01:00Z',
      last_test_ok: true,
    }));
    renderSection();

    expect((await screen.findAllByText('Not verified')).length).toBeGreaterThan(0);
  });

  it('verifies a saved basemap key and refreshes the persisted indicator', async () => {
    const data = basemapResponse();
    apiMocks.getExternalConnections.mockResolvedValue(data);
    apiMocks.testExternalConnection.mockResolvedValue({ checks: [{ label: 'Basemap', message: 'OK' }], preview_data_url: null });
    const { client } = renderSection();
    const invalidateQueries = vi.spyOn(client, 'invalidateQueries');

    expect((await screen.findAllByText('Not verified')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Test with synthetic data' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Verify key' }));

    await waitFor(() => expect(apiMocks.testExternalConnection).toHaveBeenCalledWith('basemap', expect.objectContaining({ mode: 'remote' })));
    expect(apiMocks.testExternalConnection.mock.calls[0]?.[1]).not.toHaveProperty('api_key');
    await waitFor(() => expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['external-connections'] }));
  });

  it('lets administrators explicitly clear a stored CARTO Basemap key', async () => {
    const data = response(true);
    const connection = data.connections[0]!;
    connection.id = 'basemap';
    connection.name = 'Map basemap';
    connection.mode = 'remote';
    connection.has_api_key = true;
    apiMocks.getExternalConnections.mockResolvedValue(data);
    apiMocks.updateExternalConnection.mockResolvedValue(data);
    renderSection();

    expect(screen.queryByLabelText('CARTO Basemap key')).not.toBeInTheDocument();
    expect(await screen.findByText('Key saved')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Clear stored CARTO Basemap key' }));
    expect(screen.getByText(/Clear the saved key/)).toBeInTheDocument();
    expect(apiMocks.updateExternalConnection).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Clear key' }));

    await waitFor(() => expect(apiMocks.updateExternalConnection).toHaveBeenCalledWith('basemap', expect.objectContaining({
      basemap_provider: 'auto',
      clear_api_key: true,
    })));
  });

  it('reveals a replacement field from the saved-key state without rendering the secret', async () => {
    const data = response(true);
    const connection = data.connections[0]!;
    connection.id = 'basemap';
    connection.name = 'Map basemap';
    connection.mode = 'remote';
    connection.has_api_key = true;
    apiMocks.getExternalConnections.mockResolvedValue(data);
    apiMocks.updateExternalConnection.mockResolvedValue(data);
    renderSection();

    fireEvent.click(await screen.findByRole('button', { name: 'Replace stored CARTO Basemap key' }));
    const replacement = await screen.findByLabelText('Replace CARTO Basemap key');
    expect(screen.queryByRole('button', { name: 'Clear stored CARTO Basemap key' })).not.toBeInTheDocument();
    fireEvent.change(replacement, { target: { value: 'carto-replacement' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(apiMocks.updateExternalConnection).toHaveBeenCalledWith('basemap', expect.objectContaining({ api_key: 'carto-replacement', clear_api_key: false })));
    expect(screen.queryByDisplayValue('carto-replacement')).not.toBeInTheDocument();
    expect(screen.queryByText('carto-replacement')).not.toBeInTheDocument();
  });

  it('stages connection edits behind the bar and Discard reverts them', async () => {
    apiMocks.getExternalConnections.mockResolvedValue(response(true));
    renderSection();

    fireEvent.click(await screen.findByRole('button', { name: 'Weather location precision' }));
    fireEvent.click(screen.getByRole('option', { name: 'Exact (~1 m)' }));
    expect(screen.getByRole('region', { name: 'Unsaved changes' })).toBeInTheDocument();
    expect(apiMocks.updateExternalConnection).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByRole('button', { name: 'Weather location precision' })).toHaveTextContent('Approximate');
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).not.toBeInTheDocument();
    expect(apiMocks.updateExternalConnection).not.toHaveBeenCalled();
  });

  it('keeps a non-secret edit made while the save is in flight', async () => {
    apiMocks.getExternalConnections.mockResolvedValue(response(true));
    let finish!: (value: ExternalConnectionsResponse) => void;
    apiMocks.updateExternalConnection.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    renderSection();

    fireEvent.click(await screen.findByRole('button', { name: 'Weather location precision' }));
    fireEvent.click(screen.getByRole('option', { name: 'Exact (~1 m)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(apiMocks.updateExternalConnection).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: 'Weather location precision' }));
    fireEvent.click(screen.getByRole('option', { name: 'Approximate (~1 km)' }));
    const saved = response(true);
    saved.connections[0]!.weather_precision = 'exact';
    await act(async () => finish(saved));

    expect(apiMocks.updateExternalConnection).toHaveBeenCalledWith('open_meteo', expect.objectContaining({ weather_precision: 'exact' }));
    expect(screen.getByRole('button', { name: 'Weather location precision' })).toHaveTextContent('Approximate');
    expect(screen.getByRole('region', { name: 'Unsaved changes' })).toBeInTheDocument();
  });

  it('keeps a secret typed while the save is in flight and clears only the submitted one', async () => {
    const data = basemapResponse({ has_api_key: false, basemap_provider: 'auto' });
    apiMocks.getExternalConnections.mockResolvedValue(data);
    let finish!: (value: ExternalConnectionsResponse) => void;
    apiMocks.updateExternalConnection.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    renderSection();

    fireEvent.change(await screen.findByLabelText('CARTO Basemap key'), { target: { value: 'first-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(apiMocks.updateExternalConnection).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText('CARTO Basemap key'), { target: { value: 'second-key' } });
    await act(async () => finish(data));

    expect(apiMocks.updateExternalConnection).toHaveBeenCalledWith('basemap', expect.objectContaining({ api_key: 'first-key' }));
    expect(screen.getByLabelText('CARTO Basemap key')).toHaveValue('second-key');
    expect(screen.getByRole('region', { name: 'Unsaved changes' })).toBeInTheDocument();
  });

  it('clears the submitted secret once the save succeeds', async () => {
    const data = basemapResponse({ has_api_key: false, basemap_provider: 'auto' });
    apiMocks.getExternalConnections.mockResolvedValue(data);
    apiMocks.updateExternalConnection.mockResolvedValue(data);
    renderSection();

    fireEvent.change(await screen.findByLabelText('CARTO Basemap key'), { target: { value: 'first-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.queryByRole('region', { name: 'Unsaved changes' })).not.toBeInTheDocument());
    expect(screen.getByLabelText('CARTO Basemap key')).toHaveValue('');
  });

  it('keeps the connection staged with the API message when the save is rejected', async () => {
    apiMocks.getExternalConnections.mockResolvedValue(response(true));
    apiMocks.updateExternalConnection.mockRejectedValueOnce(Object.assign(new Error('400 validation_failed: Endpoint is not allowed'), {
      code: 'validation_failed',
      detail: { status: 400, code: 'validation_failed', message: 'Endpoint is not allowed', method: 'PUT', path: '/v1/external-connections/open_meteo' },
    }));
    renderSection();

    fireEvent.click(await screen.findByRole('button', { name: 'Weather location precision' }));
    fireEvent.click(screen.getByRole('option', { name: 'Exact (~1 m)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Endpoint is not allowed');
    expect(alert).not.toHaveTextContent('400');
    expect(screen.getByRole('button', { name: 'Weather location precision' })).toHaveTextContent('Exact');
    expect(screen.getByRole('region', { name: 'Unsaved changes' })).toBeInTheDocument();
  });

  it('shows the connection fallback instead of a raw transport message when the save fails without an API message', async () => {
    apiMocks.getExternalConnections.mockResolvedValue(response(true));
    apiMocks.updateExternalConnection.mockRejectedValueOnce(new Error('400 code: raw transport text'));
    renderSection();

    fireEvent.click(await screen.findByRole('button', { name: 'Weather location precision' }));
    fireEvent.click(screen.getByRole('option', { name: 'Exact (~1 m)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not save connection.');
    expect(alert).not.toHaveTextContent('raw transport text');
  });

  it('keeps unsaved CARTO key edits when the connection refetches', async () => {
    apiMocks.getExternalConnections.mockResolvedValue(basemapResponse({ has_api_key: false, basemap_provider: 'auto' }));
    const { client } = renderSection();

    fireEvent.change(await screen.findByLabelText('CARTO Basemap key'), { target: { value: 'carto-secret' } });
    apiMocks.getExternalConnections.mockResolvedValue(basemapResponse({ has_api_key: false, basemap_provider: 'auto', request_count_today: 99 }));
    await client.refetchQueries({ queryKey: ['external-connections'] });

    expect(await screen.findByText('99')).toBeInTheDocument();
    expect(screen.getByLabelText('CARTO Basemap key')).toHaveValue('carto-secret');
    expect(screen.getByRole('region', { name: 'Unsaved changes' })).toBeInTheDocument();
  });

  it('asks before switching to another connection while this one has unsaved changes', async () => {
    const data = response(true);
    data.connections.push({ ...data.connections[0]!, id: 'nominatim', name: 'OpenStreetMap Nominatim', editable: false });
    apiMocks.getExternalConnections.mockResolvedValue(data);
    renderSection();

    fireEvent.click(await screen.findByRole('button', { name: 'Weather location precision' }));
    fireEvent.click(screen.getByRole('option', { name: 'Exact (~1 m)' }));
    fireEvent.click(within(screen.getByRole('navigation', { name: 'External connections' })).getByRole('button', { name: /OpenStreetMap Nominatim/ }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Save your changes?')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stay' }));
    expect(screen.getByRole('button', { name: 'Weather location precision' })).toHaveTextContent('Exact');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('asks before staging a disable of a live connection and stages nothing when the user cancels', async () => {
    apiMocks.getExternalConnections.mockResolvedValue(response(true));
    renderSection();

    fireEvent.click(await screen.findByRole('button', { name: 'Open-Meteo weather mode' }));
    fireEvent.click(screen.getByRole('option', { name: 'Disabled' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Disable Open-Meteo weather?' })).toBeInTheDocument();
    expect(within(dialog).getByText('No new estimated exterior temperatures; stored history remains.')).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open-Meteo weather mode' })).toHaveTextContent('Remote Open-Meteo');
    expect(apiMocks.updateExternalConnection).not.toHaveBeenCalled();
  });

  it('stages a confirmed disable and saves it without a second prompt', async () => {
    apiMocks.getExternalConnections.mockResolvedValue(response(true));
    const disabled = response(true);
    disabled.connections[0] = { ...disabled.connections[0]!, enabled: false, mode: 'disabled' };
    apiMocks.updateExternalConnection.mockResolvedValue(disabled);
    renderSection();

    fireEvent.click(await screen.findByRole('button', { name: 'Open-Meteo weather mode' }));
    fireEvent.click(screen.getByRole('option', { name: 'Disabled' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Disable' }));
    expect(screen.getByRole('region', { name: 'Unsaved changes' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(apiMocks.updateExternalConnection).toHaveBeenCalledWith('open_meteo', expect.objectContaining({
      enabled: false,
      mode: 'disabled',
    })));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
