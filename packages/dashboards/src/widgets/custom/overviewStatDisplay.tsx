import React from 'react';
import { AppIcon as Icon } from '../../icons/AppIcon';
import type { BatteryHealthSummary, VehicleStatus } from '@riviamigo/types';
import { getChartColor } from '@riviamigo/ui/charts';
import { getStatusDefinitionFields, presentVehicleStatusDefinition } from '@riviamigo/ui/lib/vehicleStatus';
import type { DashboardDataRequirements } from '../../registry';
import { resolveIconId } from '../../editor/iconMigration';
import { getSensorDataAccent, type SensorDefinition } from '../sensor/sensorDefinitions';
import {
  buildSourceValues,
  configuredValuePath,
  formatMetricValue,
  resolveConfiguredValue,
} from '../sensor/sensorValueResolution';
import { figureDigits, withExactCycles, type CardDecimals } from '../decimals';
import { batteryHealthReason, loadReason, statusReason } from '../sensor/missingValueReasons';
import { getOverviewSensorDefinition, getOverviewStatDefinition } from './overviewStats';

/**
 * Overview rows show current values. Live vehicle state comes from the status;
 * battery-health sensors read the current battery health. Distances, speeds,
 * temperatures and pressures all pass through the shared formatters, so they
 * follow the user's unit preferences.
 */
export interface OverviewStatData {
  batteryHealth?: BatteryHealthSummary | undefined;
}

export interface PresentedOverviewStat {
  label: string;
  value: React.ReactNode;
  icon: React.ReactElement;
  /** Why the value is missing or old, or null when it is current. */
  reason: string | null;
}

/** Whether any chosen row reads the battery health summary. */
export function overviewStatsNeedBatteryHealth(ids: readonly string[]) {
  return ids.some((id) => getOverviewSensorDefinition(id)?.dataSource === 'batteryHealth');
}

export function getOverviewStatRequirements(ids: readonly string[]): DashboardDataRequirements {
  return {
    status: true,
    ...(overviewStatsNeedBatteryHealth(ids) ? { batteryHealth: true } : {}),
  };
}

function sensorIcon(sensor: SensorDefinition) {
  const accent = getSensorDataAccent(sensor.metric, sensor);
  return (
    <Icon
      icon={resolveIconId(sensor.icon)}
      className="h-3.5 w-3.5"
      style={{ color: accent ? getChartColor(accent) : 'var(--rm-accent)' }}
    />
  );
}

function presentSensor(
  sensor: SensorDefinition,
  status: VehicleStatus | null | undefined,
  data: OverviewStatData,
  decimals: CardDecimals | undefined,
): React.ReactNode {
  if (sensor.dataSource === 'vehicleStatus') return presentVehicleStatusDefinition(sensor.id, status).label;
  const values = buildSourceValues('batteryHealth', withExactCycles(data.batteryHealth, decimals), undefined, undefined, status);
  const spec = {
    valuePath: sensor.valuePath ?? '',
    fallbackValuePath: sensor.fallbackValuePath ?? '',
    valueFormula: sensor.valueFormula ?? '',
  };
  return formatMetricValue(
    resolveConfiguredValue(spec, values),
    sensor.unit,
    figureDigits(configuredValuePath(spec, values), decimals),
  );
}

/** The tracked readings behind a live row; rows without any are known only by having a value or not. */
const ROW_FIELDS: Readonly<Record<string, readonly string[]>> = {
  twelve_volt: ['twelve_volt_health'],
  tire_fl: ['tire_fl_psi', 'tire_fl_valid'],
  tire_fr: ['tire_fr_psi', 'tire_fr_valid'],
  tire_rl: ['tire_rl_psi', 'tire_rl_valid'],
  tire_rr: ['tire_rr_psi', 'tire_rr_valid'],
};

function sensorReason(
  sensor: SensorDefinition,
  status: VehicleStatus | null | undefined,
  data: OverviewStatData,
  value: React.ReactNode,
): string | null {
  if (sensor.dataSource === 'vehicleStatus') {
    const missing = presentVehicleStatusDefinition(sensor.id, status).renderUnavailableChip;
    return statusReason(sensor.title, status, getStatusDefinitionFields(sensor.id), !missing);
  }
  if (value !== '-') return null;
  if (!data.batteryHealth) return loadReason('absent');
  return batteryHealthReason(
    `${sensor.valuePath ?? ''} ${sensor.fallbackValuePath ?? ''} ${sensor.valueFormula ?? ''}`,
    data.batteryHealth,
    status,
  );
}

/** Resolve one overview row id to the label, value and icon it displays. */
export function presentOverviewStat(
  id: string,
  status: VehicleStatus | null | undefined,
  data: OverviewStatData = {},
  decimals?: CardDecimals,
): PresentedOverviewStat {
  const legacy = getOverviewStatDefinition(id);
  if (legacy) {
    const StatIcon = legacy.icon;
    const value = legacy.format(status, decimals);
    return {
      label: legacy.label,
      value,
      icon: <StatIcon />,
      reason: statusReason(legacy.description, status, ROW_FIELDS[id] ?? [], value !== '-'),
    };
  }

  const sensor = getOverviewSensorDefinition(id)!;
  const value = presentSensor(sensor, status, data, decimals);
  return { label: sensor.title, value, icon: sensorIcon(sensor), reason: sensorReason(sensor, status, data, value) };
}
