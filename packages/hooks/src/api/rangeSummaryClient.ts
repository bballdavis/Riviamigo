import type {
  ChargingSummaryDetails,
  InstalledSoftwareVersion,
  OverviewRangeSummary,
  SummarySession,
  SummarySessionEnergy,
} from '@riviamigo/types';
import { finiteNumber, isRecord } from './normalizers';
import { buildTimeframeParams, transport } from './transport';

const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
const records = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : []);
const number = (value: unknown) => finiteNumber(value) ?? null;
const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : null);

function softwareVersion(value: unknown): InstalledSoftwareVersion | null {
  const row = record(value);
  const version = text(row.version);
  if (version === null) return null;
  return {
    version,
    git_hash: text(row.git_hash),
    installed_at: text(row.installed_at),
    first_recorded: row.first_recorded === true,
  };
}

export function normalizeOverviewRangeSummary(raw: unknown): OverviewRangeSummary {
  const body = record(raw);
  const altitude = record(body.altitude);
  const lowest = number(altitude.lowest_m);
  const highest = number(altitude.highest_m);
  const cabin = record(body.cabin);
  const cabinLowest = number(cabin.lowest_c);
  const cabinHighest = number(cabin.highest_c);
  const cabinAverage = number(cabin.average_c);
  const speed = record(body.speed);
  const top = number(speed.top_mph);
  const average = number(speed.average_mph);
  const software = record(body.software);
  return {
    drive_modes: records(body.drive_modes).map((mode) => ({
      drive_mode: text(mode.drive_mode) ?? 'unknown',
      trip_count: number(mode.trip_count) ?? 0,
      distance_miles: number(mode.distance_miles) ?? 0,
      duration_seconds: number(mode.duration_seconds) ?? 0,
      distance_pct: number(mode.distance_pct) ?? 0,
    })),
    altitude: lowest !== null && highest !== null ? { lowest_m: lowest, highest_m: highest } : null,
    cabin: cabinLowest !== null && cabinHighest !== null && cabinAverage !== null
      ? {
        lowest_c: cabinLowest,
        highest_c: cabinHighest,
        average_c: cabinAverage,
        covered_minutes: number(cabin.covered_minutes) ?? 0,
      }
      : null,
    speed: top !== null || average !== null ? { top_mph: top, average_mph: average } : null,
    software: {
      current: softwareVersion(software.current),
      others: records(software.others).flatMap((row) => softwareVersion(row) ?? []),
    },
  };
}

function summarySession(value: unknown): SummarySession | null {
  const row = record(value);
  const id = text(row.session_id);
  const startedAt = text(row.started_at);
  if (id === null || startedAt === null) return null;
  return {
    session_id: id,
    started_at: startedAt,
    ended_at: text(row.ended_at),
    location_name: text(row.location_name),
  };
}

function sessionEnergy(value: unknown): SummarySessionEnergy | null {
  const row = record(value);
  const energy = number(row.energy_kwh);
  const session = summarySession(row.session);
  return energy !== null && session ? { energy_kwh: energy, session } : null;
}

export function normalizeChargingSummaryDetails(raw: unknown): ChargingSummaryDetails {
  const body = record(raw);
  const limit = record(body.max_charge_limit);
  const limitPct = number(limit.limit_pct);
  const limitSession = summarySession(limit.session);
  const current = record(body.current_charge_limit);
  const currentPct = number(current.limit_pct);
  const efficiency = record(body.charge_efficiency);
  const efficiencyPct = number(efficiency.efficiency_pct);
  const delivered = number(efficiency.delivered_kwh);
  const intoBattery = number(efficiency.into_battery_kwh);
  const rate = record(body.max_charge_rate);
  const rateKw = number(rate.rate_kw);
  const rateSession = summarySession(rate.session);
  const sessions = record(body.sessions);
  return {
    max_charge_limit: limitPct !== null && limitSession
      ? { limit_pct: limitPct, session: limitSession }
      : null,
    current_charge_limit: currentPct !== null
      ? { limit_pct: currentPct, reported_at: text(current.reported_at) }
      : null,
    charge_efficiency: efficiencyPct !== null && delivered !== null && intoBattery !== null
      ? {
        efficiency_pct: efficiencyPct,
        delivered_kwh: delivered,
        into_battery_kwh: intoBattery,
        difference_kwh: number(efficiency.difference_kwh) ?? Math.max(0, delivered - intoBattery),
        session_count: number(efficiency.session_count) ?? 0,
      }
      : null,
    max_charge_rate: rateKw !== null && rateSession
      ? {
        rate_kw: rateKw,
        current_type: rate.current_type === 'ac' || rate.current_type === 'dc' ? rate.current_type : null,
        session: rateSession,
      }
      : null,
    sessions: {
      session_count: number(sessions.session_count) ?? 0,
      energy_session_count: number(sessions.energy_session_count) ?? 0,
      empty_session_count: number(sessions.empty_session_count) ?? 0,
      total_energy_kwh: number(sessions.total_energy_kwh) ?? 0,
      average_kwh: number(sessions.average_kwh),
      smallest: sessionEnergy(sessions.smallest),
      largest: sessionEnergy(sessions.largest),
    },
  };
}

/** What is behind the Overview stat rows and the charging cards for a date range. */
export const rangeSummaryClient = {
  async getOverview(vehicleId: string, from: string | null, to: string | null, signal?: AbortSignal): Promise<OverviewRangeSummary> {
    const response = await transport.requestResponse(
      'GET',
      `/v1/dashboard/overview/${encodeURIComponent(vehicleId)}/range-summary`,
      undefined,
      buildTimeframeParams(from, to),
      true,
      true,
      undefined,
      signal,
    );
    return normalizeOverviewRangeSummary(await response.json());
  },
  async getCharging(vehicleId: string, from: string | null, to: string | null, signal?: AbortSignal): Promise<ChargingSummaryDetails> {
    const response = await transport.requestResponse('GET', '/v1/charging/summary/details', undefined, {
      vehicle_id: vehicleId,
      ...buildTimeframeParams(from, to),
    }, true, true, undefined, signal);
    return normalizeChargingSummaryDetails(await response.json());
  },
};
