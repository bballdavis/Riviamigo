/**
 * Settings > Import history wire contract. Mirrors `apps/api/src/routes/history_imports.rs`;
 * see docs/architecture/history-import.md.
 */

export type HistoryImportSource = 'home_assistant' | 'file';
export type HistoryImportMode = 'before_native' | 'fill_gaps';
export type HistoryImportStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'undoing' | 'undone';
export type HistoryImportFileFormat = 'csv' | 'json';

export interface HistoryImportGroup {
  id: string;
  label: string;
  description: string;
  default_selected: boolean;
}

export interface HistoryImportMetric {
  /** The telemetry column the metric writes. */
  id: string;
  label: string;
  /** A `HistoryImportGroup` id. */
  group: string;
  kind: 'number' | 'text' | 'boolean';
  /** Canonical unit; null for text and booleans. */
  unit: string | null;
  home_assistant_keys: string[];
  accepted_units: string[];
}

/** `GET /v1/history-imports/catalog`. */
export interface HistoryImportCatalog {
  /** File format id, such as `riviamigo.history.v1`. */
  format: string;
  groups: HistoryImportGroup[];
  metrics: HistoryImportMetric[];
}

export interface HistoryImport {
  id: string;
  vehicle_id: string;
  source: HistoryImportSource;
  /** Home Assistant host or file name; never a secret. */
  source_label: string;
  mode: HistoryImportMode;
  metrics: string[];
  status: HistoryImportStatus;
  /** What a running import is doing, in words. */
  phase: string | null;
  progress_done: number;
  progress_total: number;
  samples_read: number;
  rows_written: number;
  samples_skipped: number;
  metric_counts: Record<string, number>;
  range_start: string | null;
  range_end: string | null;
  error: string | null;
  cancel_requested: boolean;
  created_at: string;
  started_at: string;
  finished_at: string | null;
  undone_at: string | null;
}

/** `GET /v1/vehicles/{id}/history-imports`. */
export interface HistoryImportList {
  /** Newest first. */
  imports: HistoryImport[];
  /** Earliest telemetry Riviamigo collected itself. */
  native_first_ts: string | null;
}

export interface HomeAssistantConnection {
  base_url: string;
  /** Long-lived access token. Sent per request; the API never stores it. */
  access_token: string;
}

export interface HomeAssistantEntity {
  entity_id: string;
  key: string;
  metrics: string[];
  name: string | null;
  unit: string | null;
  has_statistics: boolean;
  disabled: boolean;
}

export interface HomeAssistantVehicle {
  device_id: string;
  name: string;
  model: string | null;
  vin: string | null;
  /** The VIN matches the Riviamigo vehicle being imported into. */
  matches_vehicle: boolean;
  entities: HomeAssistantEntity[];
  unmapped_entities: number;
}

/** `POST /v1/vehicles/{id}/history-imports/home-assistant/discover`. */
export interface HomeAssistantDiscovery {
  home_assistant_version: string | null;
  vehicles: HomeAssistantVehicle[];
  warnings: string[];
}

/** `POST /v1/vehicles/{id}/history-imports/home-assistant`. */
export interface StartHomeAssistantImportBody extends HomeAssistantConnection {
  device_id?: string;
  metrics: string[];
  mode?: HistoryImportMode;
  /** ISO timestamp. */
  start?: string;
  /** ISO timestamp. */
  end?: string;
  use_statistics?: boolean;
}

export interface HistoryImportFileOptions {
  format: HistoryImportFileFormat;
  mode: HistoryImportMode;
  /** Preview only; nothing is written. */
  dryRun: boolean;
  fileName: string;
  metrics: string[];
}

export interface HistoryImportLineError {
  /** 1-based CSV line, or 1-based position in the JSON `samples` array. */
  line: number;
  message: string;
}

export interface HistoryImportFileSummary {
  read: number;
  accepted: number;
  rejected: number;
  ignored: number;
  /** The first rejected lines. */
  errors: HistoryImportLineError[];
  first_ts: string | null;
  last_ts: string | null;
  /** Accepted samples the mode skips because collected telemetry covers their time. */
  outside_mode: number;
  metric_counts: Record<string, number>;
}

/** `POST /v1/vehicles/{id}/history-imports/file`. */
export interface HistoryImportFileResponse {
  summary: HistoryImportFileSummary;
  /** Null for a preview. */
  import: HistoryImport | null;
}
