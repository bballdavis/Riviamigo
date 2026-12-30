import type { DriveMode } from './vehicle';

/** One drive mode's share of the range. Each trip counts whole, as its most-used mode. */
export interface DriveModeShare {
  /** `unknown` for trips saved without a mode. */
  drive_mode: DriveMode | (string & {});
  trip_count: number;
  distance_miles: number;
  /** Time from start to end of each trip, stops included. */
  duration_seconds: number;
  /** Share of all miles in the range, 0 to 100. */
  distance_pct: number;
}

export interface InstalledSoftwareVersion {
  version: string;
  /** Tells apart two builds shipped under one version number. */
  git_hash: string | null;
  /** Null when only the version is known. */
  installed_at: string | null;
  /** The first version on record: it was first seen at `installed_at`, and may be older. */
  first_recorded: boolean;
}

/** `/v1/dashboard/overview/{vehicle_id}/range-summary`. Null means no data in the range. */
export interface OverviewRangeSummary {
  /** Most miles first, `unknown` last. Empty without trips. */
  drive_modes: DriveModeShare[];
  altitude: { lowest_m: number; highest_m: number } | null;
  cabin: {
    lowest_c: number;
    highest_c: number;
    /** Average over the time the vehicle was reporting a cabin temperature. */
    average_c: number;
    /** That time, to the 5-minute period. */
    covered_minutes: number;
  } | null;
  speed: {
    /** Null when no trip in the range has speed readings. */
    top_mph: number | null;
    /** Distance over driving time, stops included. */
    average_mph: number | null;
  } | null;
  software: {
    /** What the vehicle runs now, whatever the range. */
    current: InstalledSoftwareVersion | null;
    /** Other versions installed in the range, newest first. */
    others: InstalledSoftwareVersion[];
  };
}

/** The charging session a summary value came from. */
export interface SummarySession {
  session_id: string;
  started_at: string;
  /** Null while the session is still charging. */
  ended_at: string | null;
  location_name: string | null;
}

export interface SummarySessionEnergy {
  energy_kwh: number;
  session: SummarySession;
}

/**
 * `/v1/charging/summary/details`: what is behind the charging summary's cards
 * for the same range. Null means no session in the range has the value.
 */
export interface ChargingSummaryDetails {
  /** `session` is the newest one that used the limit. */
  max_charge_limit: { limit_pct: number; session: SummarySession } | null;
  /** The vehicle's limit now, whatever the range. */
  current_charge_limit: { limit_pct: number; reported_at: string | null } | null;
  /** Over the sessions where Rivian reported both figures; null whenever the card is empty. */
  charge_efficiency: {
    efficiency_pct: number;
    delivered_kwh: number;
    into_battery_kwh: number;
    difference_kwh: number;
    session_count: number;
  } | null;
  /** `current_type` is null when the session's charger type is unknown. */
  max_charge_rate: { rate_kw: number; current_type: 'ac' | 'dc' | null; session: SummarySession } | null;
  sessions: {
    /** Sessions that added energy to the battery. */
    session_count: number;
    /** The counted sessions with a known energy, which is all of them. */
    energy_session_count: number;
    /** Sessions that added none, left out of the count and the average. */
    empty_session_count: number;
    total_energy_kwh: number;
    average_kwh: number | null;
    smallest: SummarySessionEnergy | null;
    largest: SummarySessionEnergy | null;
  };
}
