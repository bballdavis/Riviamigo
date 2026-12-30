import type { ChargingChartSeries } from '@riviamigo/types';
import { finiteNumber } from './normalizers';

export interface RawChargingChartSeries {
  daily?: Array<{
    day_local?: string;
    day_start?: string;
    total_energy_kwh?: number | null;
    session_count?: number | null;
    home_cost_usd?: number | null;
    away_ac_cost_usd?: number | null;
    dc_cost_usd?: number | null;
    unknown_cost_usd?: number | null;
  }>;
  daily_sessions?: Array<Record<string, unknown>>;
}

export function normalizeChargingChartSeries(response: RawChargingChartSeries): ChargingChartSeries {
  return {
    daily: (response.daily ?? []).map((point) => ({
      day_local: typeof point.day_local === 'string' ? point.day_local : '',
      day_start: typeof point.day_start === 'string' ? point.day_start : new Date().toISOString(),
      total_energy_kwh: finiteNumber(point.total_energy_kwh) ?? 0,
      session_count: finiteNumber(point.session_count) ?? 0,
      home_cost_usd: finiteNumber(point.home_cost_usd) ?? 0,
      away_ac_cost_usd: finiteNumber(point.away_ac_cost_usd) ?? 0,
      dc_cost_usd: finiteNumber(point.dc_cost_usd) ?? 0,
      unknown_cost_usd: finiteNumber(point.unknown_cost_usd) ?? 0,
    })),
    daily_sessions: (response.daily_sessions ?? []).map((row) => ({
      session_id: typeof row.session_id === 'string' ? row.session_id : '',
      day_local: typeof row.day_local === 'string' ? row.day_local : '',
      day_start: typeof row.day_start === 'string' ? row.day_start : new Date().toISOString(),
      started_at: typeof row.started_at === 'string' ? row.started_at : new Date().toISOString(),
      energy_added_kwh: finiteNumber(row.energy_added_kwh) ?? null,
      counts_as_charge: row.counts_as_charge !== false,
      cost_usd: finiteNumber(row.cost_usd) ?? null,
      session_fee_usd: finiteNumber(row.session_fee_usd) ?? null,
      charger_type:
        typeof row.charger_type === 'string'
          ? (row.charger_type as ChargingChartSeries['daily_sessions'][number]['charger_type'])
          : null,
      location_name: typeof row.location_name === 'string' ? row.location_name : null,
      delivered_kwh: finiteNumber(row.delivered_kwh) ?? null,
      into_battery_kwh: finiteNumber(row.into_battery_kwh) ?? null,
      thermal_kwh: finiteNumber(row.thermal_kwh) ?? null,
      vehicle_kwh: finiteNumber(row.vehicle_kwh) ?? null,
      cost_group:
        row.cost_group === 'home' || row.cost_group === 'away_ac' || row.cost_group === 'dc'
          ? row.cost_group
          : 'unknown',
    })),
  } satisfies ChargingChartSeries;
}
