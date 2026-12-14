import type {
  HistoryImport,
  HistoryImportCatalog,
  HistoryImportFileOptions,
  HistoryImportFileResponse,
  HistoryImportList,
  HomeAssistantConnection,
  HomeAssistantDiscovery,
  StartHomeAssistantImportBody,
} from '@riviamigo/types';
import { transport } from './transport';

const json = <T>(response: Response) => response.json() as Promise<T>;
const vehiclePath = (vehicleId: string) => `/v1/vehicles/${encodeURIComponent(vehicleId)}/history-imports`;

/** Settings > Import history. Shares the authenticated transport; see docs/architecture/history-import.md. */
export const historyImportClient = {
  async getCatalog(): Promise<HistoryImportCatalog> {
    return json(await transport.requestResponse('GET', '/v1/history-imports/catalog'));
  },
  async list(vehicleId: string): Promise<HistoryImportList> {
    return json(await transport.requestResponse('GET', vehiclePath(vehicleId)));
  },
  async discoverHomeAssistant(vehicleId: string, connection: HomeAssistantConnection): Promise<HomeAssistantDiscovery> {
    return json(await transport.requestResponse('POST', `${vehiclePath(vehicleId)}/home-assistant/discover`, connection));
  },
  async startHomeAssistant(vehicleId: string, body: StartHomeAssistantImportBody): Promise<HistoryImport> {
    return json(await transport.requestResponse('POST', `${vehiclePath(vehicleId)}/home-assistant`, body));
  },
  /** Sends the file as the raw request body; `dryRun` previews without writing. */
  async importFile(vehicleId: string, file: Blob, options: HistoryImportFileOptions): Promise<HistoryImportFileResponse> {
    const params: Record<string, string> = {
      format: options.format,
      mode: options.mode,
      dry_run: String(options.dryRun),
      file_name: options.fileName,
      metrics: options.metrics.join(','),
    };
    const contentType = options.format === 'json' ? 'application/json' : 'text/csv';
    return json(await transport.requestResponse(
      'POST', `${vehiclePath(vehicleId)}/file`, file, params, true, true, { 'Content-Type': contentType },
    ));
  },
  async cancel(vehicleId: string, importId: string): Promise<HistoryImport> {
    return json(await transport.requestResponse('POST', `${vehiclePath(vehicleId)}/${encodeURIComponent(importId)}/cancel`));
  },
  /** Undo: removes only the rows this import wrote. */
  async undo(vehicleId: string, importId: string): Promise<HistoryImport> {
    return json(await transport.requestResponse('DELETE', `${vehiclePath(vehicleId)}/${encodeURIComponent(importId)}`));
  },
};
