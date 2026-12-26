import type { ChargeSession, ChargingSummary } from '@riviamigo/types';

type LiveChargeFields = Pick<
  ChargeSession,
  | 'live_soc_pct'
  | 'live_time_elapsed_seconds'
  | 'live_time_remaining_min'
  | 'live_charger_state'
  | 'live_charger_status'
  | 'live_started_at'
>;

export function liveFields(row: Record<string, unknown>): LiveChargeFields {
  return {
    live_soc_pct: finiteNumber(row.live_soc_pct) ?? finiteNumber(row.current_soc) ?? finiteNumber(row.soc_pct) ?? null,
    live_time_elapsed_seconds: finiteNumber(row.live_time_elapsed_seconds) ?? finiteNumber(row.time_elapsed_seconds) ?? null,
    live_time_remaining_min: finiteNumber(row.live_time_remaining_min) ?? finiteNumber(row.live_time_remaining_minutes) ?? finiteNumber(row.time_remaining_min) ?? null,
    live_charger_state: typeof row.live_charger_state === 'string'
      ? row.live_charger_state
      : typeof row.current_charger_state === 'string'
        ? row.current_charger_state
        : typeof row.vehicle_charger_state === 'string' ? row.vehicle_charger_state : null,
    live_charger_status: typeof row.live_charger_status === 'string'
      ? row.live_charger_status
      : typeof row.parallax_charger_status === 'string' ? row.parallax_charger_status : null,
    live_started_at: row.live_started_at == null ? row.live_session_started_at == null ? null : String(row.live_session_started_at) : String(row.live_started_at),
  };
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/** The `/v1/charging/summary` response as the API sends it. */
export interface RawChargingSummary {
  total_energy_kwh?: number;
  total_kwh?: number;
  total_cost_usd?: number;
  session_count?: number;
  home_kwh?: number;
  away_kwh?: number;
  unknown_location_kwh?: number;
  ac_kwh?: number;
  ac_l2_kwh?: number;
  dc_kwh?: number;
  by_type?: { ac_kwh?: number; ac_l2_kwh?: number; dc_kwh?: number };
  charging_cycles?: number | null;
  charging_cycles_exact?: number | null;
  charging_efficiency_pct?: number | null;
  total_energy_used_kwh?: number | null;
  total_delivered_kwh?: number | null;
  delivered_session_count?: number;
  total_into_battery_kwh?: number | null;
  estimated_into_battery_kwh?: number | null;
  into_battery_session_count?: number;
  max_charge_limit_pct?: number | null;
  max_charge_rate_kw?: number | null;
  typed_session_count?: number;
  known_cost_session_count?: number;
  unknown_cost_session_count?: number;
  free_session_count?: number;
  total_range_added_km?: number | null;
  rivian_paid_total_usd?: number | null;
  network_breakdown?: Array<{
    network_vendor: string | null;
    session_count: number;
    energy_kwh: number | null;
    cost_usd: number | null;
    free_sessions: number;
  }>;
  weekly?: Array<{ week_start: string; kwh?: number; energy_kwh?: number; sessions: number }>;
}

/** Rivian-reported delivered and into-battery totals (issue 234). */
export function chargingEnergyTotals(
  summary: RawChargingSummary,
): Pick<
  ChargingSummary,
  | 'total_delivered_kwh'
  | 'delivered_session_count'
  | 'total_into_battery_kwh'
  | 'estimated_into_battery_kwh'
  | 'into_battery_session_count'
> {
  return {
    total_delivered_kwh: summary.total_delivered_kwh ?? null,
    delivered_session_count: summary.delivered_session_count ?? 0,
    total_into_battery_kwh: summary.total_into_battery_kwh ?? null,
    estimated_into_battery_kwh: summary.estimated_into_battery_kwh ?? null,
    into_battery_session_count: summary.into_battery_session_count ?? 0,
  };
}
