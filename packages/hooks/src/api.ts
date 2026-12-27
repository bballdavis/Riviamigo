/**
 * Backward-compatible API facade. New code can import a domain client or query
 * key directly; existing callers retain the stable `api` object.
 */
export { resolveApiBaseUrl, setApiBaseUrl } from './api/transport';
export type {
  ChargingSchedule,
  ChargingScheduleInput,
  DepartureSchedule,
  DepartureScheduleInput,
  DepartureOccurrence,
  DepartureComfortSettings,
  LiveSession,
  BackfillStatus,
  MaintenanceJobStatus,
} from './api/transport';
export {
  analyticsClient,
  authClient,
  chargingClient,
  systemClient,
  telemetryClient,
  tripClient,
  vehicleClient,
} from './api/clients';
export { transport as api } from './api/transport';
export { themeClient } from './api/themeClient';
export { historyImportClient } from './api/historyImportClient';
export { drivingCostClient } from './api/drivingCostClient';
export { rangeSummaryClient } from './api/rangeSummaryClient';
export { vehicleRivianAccessClient } from './api/vehicleRivianAccessClient';
export type { VehicleRivianAccessResult } from './api/vehicleRivianAccessClient';
