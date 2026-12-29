import React from 'react';
import { Compass, Cpu, Gauge, MapPin, Power, Route, Thermometer, Car, CircleGauge, BatteryCharging, BatteryFull, Battery, Plug, Timer, Lock, DoorOpen, Wifi } from 'lucide-react';
import { formatDriveMode } from '@riviamigo/ui/lib/driveMode';
import { formatAltitude, formatDuration, formatMiles, formatMph, formatTemp } from '@riviamigo/ui/lib/utils';
import { formatTireLabel } from '@riviamigo/ui/lib/vehicleTires';
import type { VehicleStatus } from '@riviamigo/types';
import { SENSOR_DEFINITIONS, type SensorDefinition } from '../sensor/sensorDefinitions';

/** Number of stat rows the Vehicle Overview widget shows beside the vehicle art. */
export const OVERVIEW_STAT_SLOT_COUNT = 5;

export interface OverviewStatDefinition {
  id: string;
  label: string;
  /** Longer name used in the editor picker. */
  description: string;
  icon: (props: { className?: string; style?: React.CSSProperties }) => React.ReactElement;
  format: (status: VehicleStatus | null | undefined, decimals?: number) => React.ReactNode;
}

function icon(Icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>, color: string) {
  return function StatIcon({ className = 'h-3.5 w-3.5', style }: { className?: string; style?: React.CSSProperties }) {
    return <Icon className={className} style={{ color, ...style }} />;
  };
}

export const OVERVIEW_STAT_DEFINITIONS: readonly OverviewStatDefinition[] = [
  { id: 'driver_mode', label: 'Driver mode', description: 'Driver mode', icon: icon(Car, 'var(--rm-dm-everyday)'), format: (s) => renderDriverMode(s?.drive_mode, s?.gear_status) },
  { id: 'altitude', label: 'Altitude', description: 'Altitude', icon: icon(MapPin, 'var(--rm-chart-teal)'), format: (s, d) => formatAltitude(s?.altitude_m, d) },
  { id: 'cabin_temp', label: 'Cabin', description: 'Cabin temperature', icon: icon(Thermometer, 'var(--rm-chart-sky)'), format: (s, d) => formatTemp(s?.cabin_temp_c, d) },
  { id: 'speed', label: 'Speed', description: 'Speed', icon: icon(Gauge, 'var(--rm-chart-sky)'), format: (s, d) => formatMph(s?.speed_mph, d) },
  { id: 'software', label: 'Software', description: 'Software update status', icon: icon(Cpu, 'var(--rm-status-positive)'), format: (s) => formatSoftware(s) },
  { id: 'outside_temp', label: 'Outside', description: 'Outside temperature', icon: icon(Thermometer, 'var(--rm-chart-amber)'), format: (s, d) => formatTemp(s?.outside_temp_c, d) },
  { id: 'driver_temp', label: 'Driver zone', description: 'Driver zone temperature', icon: icon(Thermometer, 'var(--rm-chart-orange)'), format: (s, d) => formatTemp(s?.driver_temp_c, d) },
  { id: 'odometer', label: 'Odometer', description: 'Odometer', icon: icon(Route, 'var(--rm-chart-violet)'), format: (s, d) => formatMiles(s?.odometer_miles, d) },
  { id: 'power_state', label: 'Power', description: 'Power state', icon: icon(Power, 'var(--rm-chart-emerald)'), format: (s) => prettify(s?.power_state) },
  { id: 'heading', label: 'Heading', description: 'Compass heading', icon: icon(Compass, 'var(--rm-chart-teal)'), format: (s) => formatHeading(s?.heading_deg) },
  { id: 'tire_min', label: 'Lowest tire', description: 'Lowest tire pressure', icon: icon(CircleGauge, 'var(--rm-chart-amber)'), format: (s, d) => formatTireLabel(s?.tire_min_psi, null, d, d) },
  { id: 'twelve_volt', label: '12V battery', description: '12V battery health', icon: icon(BatteryCharging, 'var(--rm-chart-rose)'), format: (s) => prettify(s?.twelve_volt_health) },
  { id: 'charge_limit', label: 'Charge limit', description: 'Charge limit', icon: icon(BatteryFull, 'var(--rm-chart-emerald)'), format: (s, d) => formatPercentValue(s?.battery_limit, d) },
  { id: 'charger_state', label: 'Charger', description: 'Charger state', icon: icon(Plug, 'var(--rm-chart-sky)'), format: (s) => prettify(s?.charger_state ?? s?.charger_status) },
  { id: 'time_to_full', label: 'Charged In', description: 'Charged In (time left to the charge limit)', icon: icon(Timer, 'var(--rm-chart-amber)'), format: (s) => formatDuration(s?.time_to_end_of_charge_min) },
  { id: 'doors_locked', label: 'Doors', description: 'Door lock state', icon: icon(Lock, 'var(--rm-status-positive)'), format: (s) => formatDoorsLocked(s?.doors_locked) },
  { id: 'open_closures', label: 'Open', description: 'Open doors and closures', icon: icon(DoorOpen, 'var(--rm-chart-orange)'), format: (s) => formatOpenClosures(s?.open_closures) },
  { id: 'battery_level', label: 'Battery', description: 'Battery level', icon: icon(Battery, 'var(--rm-status-positive)'), format: (s, d) => formatPercentValue(s?.battery_level, d) },
  { id: 'range', label: 'Range', description: 'Estimated range', icon: icon(Route, 'var(--rm-chart-teal)'), format: (s, d) => formatMiles(s?.range_miles, d) },
  { id: 'tire_fl', label: 'Tire FL', description: 'Front left tire pressure', icon: icon(CircleGauge, 'var(--rm-chart-amber)'), format: (s, d) => formatTireLabel(s?.tire_fl_psi, s?.tire_fl_status, d, d) },
  { id: 'tire_fr', label: 'Tire FR', description: 'Front right tire pressure', icon: icon(CircleGauge, 'var(--rm-chart-amber)'), format: (s, d) => formatTireLabel(s?.tire_fr_psi, s?.tire_fr_status, d, d) },
  { id: 'tire_rl', label: 'Tire RL', description: 'Rear left tire pressure', icon: icon(CircleGauge, 'var(--rm-chart-amber)'), format: (s, d) => formatTireLabel(s?.tire_rl_psi, s?.tire_rl_status, d, d) },
  { id: 'tire_rr', label: 'Tire RR', description: 'Rear right tire pressure', icon: icon(CircleGauge, 'var(--rm-chart-amber)'), format: (s, d) => formatTireLabel(s?.tire_rr_psi, s?.tire_rr_status, d, d) },
  { id: 'tire_status', label: 'Tires', description: 'Tire pressure status', icon: icon(CircleGauge, 'var(--rm-chart-amber)'), format: (s) => prettify(s?.tire_pressure_status) },
  { id: 'connection', label: 'Connection', description: 'Vehicle connection', icon: icon(Wifi, 'var(--rm-chart-sky)'), format: (s) => formatOnline(s?.is_online) },
];

export const DEFAULT_OVERVIEW_STAT_IDS: readonly string[] = [
  'driver_mode',
  'altitude',
  'cabin_temp',
  'speed',
  'software',
];

const DEFINITIONS_BY_ID = new Map(OVERVIEW_STAT_DEFINITIONS.map((definition) => [definition.id, definition]));

/**
 * Sensors whose reading the live-status rows above already present, so the
 * picker lists each of these once.
 */
const DUPLICATE_SENSOR_IDS: ReadonlySet<string> = new Set(['twelve_volt_health']);

/**
 * Rows show current values, never statistics over a date range. A sensor
 * qualifies when it reads the live vehicle status or the current battery health;
 * totals, averages and session counts (metric, charging and efficiency summaries)
 * depend on the dashboard's range and belong on a sensor chip instead.
 */
function isCurrentValueSensor(definition: SensorDefinition) {
  const source = definition.dataSource ?? 'metric';
  return (source === 'vehicleStatus' || source === 'batteryHealth') && !DUPLICATE_SENSOR_IDS.has(definition.id);
}

const SENSORS_BY_ID = new Map<string, SensorDefinition>(
  SENSOR_DEFINITIONS.filter(isCurrentValueSensor).map((definition) => [definition.id, definition]),
);

export function getOverviewSensorDefinition(id: string): SensorDefinition | undefined {
  return SENSORS_BY_ID.get(id);
}

/** Whether `id` can fill a row: a live vehicle-state reading or a current-value sensor. */
export function isKnownOverviewStatId(id: string) {
  return DEFINITIONS_BY_ID.has(id) || SENSORS_BY_ID.has(id);
}

export interface OverviewStatOption {
  id: string;
  label: string;
  /** Section heading the picker lists this stat under. */
  group: string;
  /** Extra lowercase text the picker search matches against. */
  keywords: string;
}

const SENSOR_GROUP_BY_SOURCE: Partial<Record<NonNullable<SensorDefinition['dataSource']>, string>> = {
  batteryHealth: 'Battery health',
  vehicleStatus: 'Vehicle systems',
};

/**
 * Every current reading that can fill an overview row: live vehicle state plus each
 * status and battery-health sensor. A new sensor of either kind appears here without
 * further wiring.
 */
export function getOverviewStatOptions(): OverviewStatOption[] {
  const options: OverviewStatOption[] = [];
  for (const definition of OVERVIEW_STAT_DEFINITIONS) {
    options.push({ id: definition.id, label: definition.description, group: 'Vehicle state', keywords: `${definition.label} ${definition.id}`.toLowerCase() });
  }
  for (const definition of SENSORS_BY_ID.values()) {
    options.push({
      id: definition.id,
      label: definition.title,
      group: SENSOR_GROUP_BY_SOURCE[definition.dataSource ?? 'metric'] ?? 'Sensors',
      keywords: `${definition.id} ${definition.labelSuffix ?? ''}`.toLowerCase(),
    });
  }
  return options;
}

export function getOverviewStatDefinition(id: string): OverviewStatDefinition | undefined {
  return DEFINITIONS_BY_ID.get(id);
}

/**
 * Resolve the saved `stats` option to exactly {@link OVERVIEW_STAT_SLOT_COUNT} known,
 * unique stat ids. Unknown or duplicate entries fall back to the default for their slot
 * (or the next unused default), so a stale or hand-edited config can never blank a row.
 */
export function resolveOverviewStatIds(value: unknown): string[] {
  const saved = Array.isArray(value) ? value : [];
  const used = new Set<string>();
  const result: string[] = [];
  for (let slot = 0; slot < OVERVIEW_STAT_SLOT_COUNT; slot += 1) {
    const candidate = saved[slot];
    const id = typeof candidate === 'string' && isKnownOverviewStatId(candidate) && !used.has(candidate)
      ? candidate
      : undefined;
    if (id) {
      used.add(id);
      result[slot] = id;
    }
  }
  const fallbacks = [
    ...DEFAULT_OVERVIEW_STAT_IDS,
    ...OVERVIEW_STAT_DEFINITIONS.map((definition) => definition.id),
  ].filter((id) => !used.has(id));
  for (let slot = 0; slot < OVERVIEW_STAT_SLOT_COUNT; slot += 1) {
    if (result[slot]) continue;
    const preferred = DEFAULT_OVERVIEW_STAT_IDS[slot];
    const id = preferred && !used.has(preferred) ? preferred : fallbacks.find((entry) => !used.has(entry))!;
    used.add(id);
    result[slot] = id;
  }
  return result;
}

function formatOnline(online: boolean | null | undefined) {
  if (online === null || online === undefined) return '-';
  return online ? 'Online' : 'Offline';
}

function formatPercentValue(value: number | null | undefined, decimals?: number) {
  if (value === null || value === undefined || Number.isNaN(value)) return '-';
  return decimals ? `${value.toFixed(decimals)}%` : `${Math.round(value)}%`;
}

function formatDoorsLocked(locked: boolean | null | undefined) {
  if (locked === null || locked === undefined) return '-';
  return locked ? 'Locked' : 'Unlocked';
}

function formatOpenClosures(closures: string[] | null | undefined) {
  if (!closures) return '-';
  if (closures.length === 0) return 'All closed';
  return closures.map((closure) => prettify(closure)).join(', ');
}

function renderDriverMode(driveMode: string | null | undefined, gearStatus: string | null | undefined) {
  const rawValue = driveMode ?? gearStatus;
  if (!rawValue) return '-';

  return formatDriveMode(rawValue);
}

function formatSoftware(status: VehicleStatus | null | undefined) {
  const otaStatus = status?.ota_status ?? status?.software_update_status ?? status?.ota_current_status;
  const available = status?.ota_available_version;
  const current = status?.ota_current_version;
  if (!otaStatus && !available && !current) return '-';
  if (!available || available === '0.0.0' || available === current) return 'Up to date';
  if (otaStatus && !['idle', 'unknown'].includes(otaStatus.toLowerCase())) return prettify(otaStatus);
  return `Available ${available}`;
}

function formatHeading(degrees: number | null | undefined) {
  if (degrees === null || degrees === undefined || Number.isNaN(degrees)) return '-';
  const points = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const normalized = ((degrees % 360) + 360) % 360;
  return `${points[Math.round(normalized / 45) % 8]} ${Math.round(normalized)}°`;
}

function prettify(value: string | null | undefined) {
  if (!value) return '-';
  return value.replace(/^chrgr_sts_/, '').replace(/_/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase());
}
