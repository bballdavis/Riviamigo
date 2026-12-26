import type { ColumnDef } from '@tanstack/react-table';
import { chargingColumns, type ChargeSessionRow } from './chargingColumns';
import { phantomDrainColumns, type PhantomDrainRow } from './phantomDrainColumns';
import type { TableId } from './tableCatalog';
import { createTripColumns, type TripRow } from './tripColumns';

/** A table's real columns with made-up rows, for Settings > Tables. */
export interface TablePreview {
  // The editor only passes rows back to the columns they came with.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  columns: ColumnDef<any, any>[];
  rows: object[];
  /** Lay the table out as its page does. */
  fixedLayout: boolean;
}

const TAG = { vehicle_id: '', color_token: 'accent' as const, created_by: '', created_at: '', updated_at: '' };

function trip(day: number, start: string, end: string, minutes: number, miles: number, whPerMile: number, topSpeed: number | null, soc: [number, number], mode: string, tag?: string): TripRow {
  const startedAt = Date.UTC(2026, 4, day, 14 + day, 5 * day);
  return {
    id: `trip-${day}`,
    started_at: new Date(startedAt).toISOString(),
    ended_at: new Date(startedAt + minutes * 60_000).toISOString(),
    distance_mi: miles,
    duration_min: minutes,
    energy_used_kwh: (miles * whPerMile) / 1000,
    efficiency_wh_mi: whPerMile,
    max_speed_mph: topSpeed,
    soc_start: soc[0],
    soc_end: soc[1],
    drive_mode: mode,
    driver_name: day % 2 ? 'Alex' : 'Sam',
    trailer_connected: mode === 'towing',
    pack_temp_avg_c: 18 + day * 2,
    start_place: start,
    end_place: end,
    tags: tag ? [{ ...TAG, id: tag, name: tag }] : [],
  };
}

function session(day: number, location: string, network: string | null, type: string, delivered: number, battery: number, soc: [number, number], peak: number, minutes: number, cost: number | null): ChargeSessionRow {
  const startedAt = Date.UTC(2026, 4, day, 16 + day);
  return {
    id: `session-${day}`,
    started_at: new Date(startedAt).toISOString(),
    ended_at: new Date(startedAt + minutes * 60_000).toISOString(),
    duration_min: minutes,
    energy_added_kwh: delivered,
    delivered_kwh: delivered,
    into_battery_kwh: battery,
    energy_source: 'rivian_history',
    soc_start: soc[0],
    soc_end: soc[1],
    peak_power_kw: peak,
    cost_usd: cost,
    charger_type: type,
    location_name: location,
    network_vendor: network,
    range_added_km: null,
    is_free_session: false,
    is_rivian_network: null,
    rivian_paid_total: null,
  };
}

function period(day: number, hours: number, sleep: number | null, soc: [number, number], miles: number, reducedRange = false): PhantomDrainRow {
  const startedAt = Date.UTC(2026, 4, day, 22 + day);
  const lost = soc[0] - soc[1];
  const kwh = lost * 1.31;
  const end = new Date(startedAt + hours * 3_600_000).toISOString();
  return {
    period_start: new Date(startedAt).toISOString(),
    period_end: end,
    duration_hours: hours,
    sleep_share_pct: sleep,
    state_coverage_pct: sleep === null ? 0.31 : 0.98,
    soc_start: soc[0],
    soc_end: soc[1],
    soc_lost_pct: lost,
    drain_pct_per_hour: lost / hours,
    range_start_mi: null,
    range_end_mi: null,
    range_lost_mi: miles,
    range_lost_per_hour_mi: miles / hours,
    energy_drained_kwh: kwh,
    avg_power_w: (kwh * 1000) / hours,
    has_reduced_range: reducedRange,
    validation_status: 'validated',
    validation_reason: null,
    sample_count: 24,
    start_sample_at: null,
    end_sample_at: end,
    movement_detected: false,
    overlaps_trip: false,
    overlaps_charge: false,
  };
}

/** Keyed by every table id, so a table cannot join the catalog without a preview. */
const PREVIEWS: Record<TableId, () => TablePreview> = {
  trips: () => ({
    columns: createTripColumns(),
    fixedLayout: true,
    rows: [
      trip(1, 'Home', 'Office', 34, 18.4, 372, 71, [82, 76], 'everyday', 'Commute'),
      trip(2, 'Office', 'Trailhead', 96, 61.2, 418, 78, [76, 55], 'all_purpose'),
      trip(3, 'Trailhead', 'Home', 88, 58.9, 341, null, [55, 39], 'conserve', 'Weekend'),
      trip(4, 'Home', 'Grocery store', 9, 3.1, 455, 42, [90, 89], 'everyday'),
    ],
  }),
  'charging-sessions': () => ({
    columns: chargingColumns,
    fixedLayout: false,
    rows: [
      session(1, 'Home', null, 'ac_l2', 42.6, 38.9, [48, 78], 11.4, 236, 5.11),
      session(2, 'Highway rest stop', 'Rivian', 'dc', 71.3, 66.8, [12, 63], 198.2, 38, 34.22),
      session(3, 'Office', 'ChargePoint', 'ac_l2', 19.8, 17.6, [61, 74], 7.2, 171, null),
      session(4, 'Home', null, 'ac_l2', 12.4, 11.2, [70, 79], 11.3, 68, 1.49),
    ],
  }),
  'phantom-drain-periods': () => ({
    columns: phantomDrainColumns,
    fixedLayout: true,
    rows: [
      period(1, 11.5, 0.94, [78, 77.4], 1.8),
      period(2, 38.2, 0.88, [64, 61.1], 8.7, true),
      period(3, 9.1, null, [82, 81.7], 0.9),
      period(4, 62.4, 0.97, [71, 68.9], 6.2),
    ],
  }),
};

export function getTablePreview(tableId: TableId): TablePreview {
  return PREVIEWS[tableId]();
}
