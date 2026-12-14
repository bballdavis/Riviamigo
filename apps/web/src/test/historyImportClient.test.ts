import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, historyImportClient } from '@riviamigo/hooks';

const jsonResponse = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

describe('history import client', () => {
  beforeEach(() => {
    api.setToken('history-token');
    vi.restoreAllMocks();
  });

  function mockFetch(body: unknown = {}) {
    return vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(body));
  }

  it('reads the catalog and the per-vehicle list from their routes', async () => {
    const fetchMock = mockFetch({ imports: [], native_first_ts: null });

    await historyImportClient.getCatalog();
    await historyImportClient.list('vehicle 1');

    expect(fetchMock.mock.calls[0]?.[0]).toMatch(/\/v1\/history-imports\/catalog$/);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: 'GET' });
    expect(fetchMock.mock.calls[1]?.[0]).toMatch(/\/v1\/vehicles\/vehicle%201\/history-imports$/);
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ method: 'GET' });
  });

  it('sends the Home Assistant connection as a JSON body', async () => {
    const fetchMock = mockFetch({ vehicles: [], warnings: [], home_assistant_version: null });

    await historyImportClient.discoverHomeAssistant('v1', { base_url: '192.168.1.20:8123', access_token: 'tok' });

    expect(fetchMock.mock.calls[0]?.[0]).toMatch(/\/v1\/vehicles\/v1\/history-imports\/home-assistant\/discover$/);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ base_url: '192.168.1.20:8123', access_token: 'tok' }),
    });
  });

  it('starts a Home Assistant import with POST to the import route', async () => {
    const fetchMock = mockFetch({ id: 'import-1' });
    const body = {
      base_url: 'http://192.168.1.20:8123',
      access_token: 'tok',
      metrics: ['battery_level'],
      mode: 'fill_gaps' as const,
      use_statistics: false,
    };

    await historyImportClient.startHomeAssistant('v1', body);

    expect(fetchMock.mock.calls[0]?.[0]).toMatch(/\/v1\/vehicles\/v1\/history-imports\/home-assistant$/);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: 'POST', body: JSON.stringify(body) });
  });

  it('uploads a CSV file as the raw body with query parameters and a text/csv content type', async () => {
    const fetchMock = mockFetch({ summary: {}, import: null });
    const file = new Blob(['timestamp,metric,value\n']);

    await historyImportClient.importFile('v1', file, {
      format: 'csv',
      mode: 'before_native',
      dryRun: true,
      fileName: 'my history.csv',
      metrics: ['battery_level', 'odometer_miles'],
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const parsed = new URL(url, 'http://localhost');
    expect(parsed.pathname).toMatch(/\/v1\/vehicles\/v1\/history-imports\/file$/);
    expect(Object.fromEntries(parsed.searchParams)).toEqual({
      format: 'csv',
      mode: 'before_native',
      dry_run: 'true',
      file_name: 'my history.csv',
      metrics: 'battery_level,odometer_miles',
    });
    expect(init.method).toBe('POST');
    expect(init.body).toBe(file);
    expect(init.headers).toMatchObject({ 'Content-Type': 'text/csv', Authorization: 'Bearer history-token' });
  });

  it('uploads JSON with an application/json content type and dry_run=false for a real import', async () => {
    const fetchMock = mockFetch({ summary: {}, import: {} });
    const file = new Blob(['[]']);

    await historyImportClient.importFile('v1', file, {
      format: 'json',
      mode: 'fill_gaps',
      dryRun: false,
      fileName: 'history.json',
      metrics: ['battery_level'],
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const params = new URL(url, 'http://localhost').searchParams;
    expect(params.get('dry_run')).toBe('false');
    expect(params.get('format')).toBe('json');
    expect(params.get('mode')).toBe('fill_gaps');
    expect(init.body).toBe(file);
    expect(init.headers).toMatchObject({ 'Content-Type': 'application/json' });
  });

  it('cancels with POST and undoes with DELETE on the import id', async () => {
    const fetchMock = mockFetch({ id: 'import/1' });

    await historyImportClient.cancel('v1', 'import/1');
    await historyImportClient.undo('v1', 'import/1');

    expect(fetchMock.mock.calls[0]?.[0]).toMatch(/\/v1\/vehicles\/v1\/history-imports\/import%2F1\/cancel$/);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: 'POST' });
    expect(fetchMock.mock.calls[1]?.[0]).toMatch(/\/v1\/vehicles\/v1\/history-imports\/import%2F1$/);
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ method: 'DELETE' });
  });
});
