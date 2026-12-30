import type { BatteryHealthSummary, ChargingSummary, EfficiencySummary, VehicleStatus } from '@riviamigo/types';
import { buildAvailabilityTooltip, summarizeStatusAvailability } from '@riviamigo/ui/lib/vehicleStatus';
import { formatMiles } from '@riviamigo/ui/lib/utils';

/**
 * Why a card has no value, or an old one, in one place. Each reason follows
 * from data the app has; where the data says nothing about the cause, the
 * reason says only what is missing.
 */

/** Whether a card's data is here, on its way, or neither. */
export type LoadState = 'loaded' | 'loading' | 'absent';

export function loadStateOf(hasData: boolean, fetching: boolean): LoadState {
  return hasData ? 'loaded' : fetching ? 'loading' : 'absent';
}

/** Null once the data has loaded. */
export function loadReason(load: LoadState): string | null {
  if (load === 'loaded') return null;
  return load === 'loading'
    ? 'Still loading.'
    : "The data for this hasn't loaded. If it stays this way, reload the page.";
}

/** The metrics a trip tag filter applies to, as in the API (`is_trip_metric` in `routes/metrics.rs`). */
const TAG_FILTERED_METRICS = new Set([
  'total_miles', 'trip_miles', 'total_trips', 'avg_efficiency', 'avg_gross_efficiency', 'avg_outside_temp_c', 'avg_trip_duration', 'avg_trip_speed_mph',
]);

export function metricReason({
  metric,
  seriesRequested,
  outsideRange = false,
  range,
  tagFiltered,
}: {
  metric: string | null;
  /** The latest reading is known, and is not from the selected range. */
  outsideRange?: boolean;
  /** Whether the readings behind the value were asked for, so none means none exist. */
  seriesRequested: boolean;
  /** The value covers the dashboard's date range, not all time. */
  range: boolean;
  tagFiltered: boolean;
}): string {
  if (range && outsideRange) return 'The latest reading is from outside the selected date range.';
  const where = range ? 'in the selected date range' : 'yet';
  const filter = tagFiltered && metric && TAG_FILTERED_METRICS.has(metric) ? ' and tag filter' : '';
  return seriesRequested ? `There are no readings for this ${where}${filter}.` : `There is no value for this ${where}${filter}.`;
}

/** Why gross consumption is missing when net consumption is not. */
export function regenReason(range: boolean, tagFiltered: boolean): string {
  return `The vehicle hasn't reported regen${range ? ' for these dates' : ' yet'}${tagFiltered ? ' on trips that match the tag filter' : ''}.`;
}

export function averageSpeedReason(range: boolean, tagFiltered: boolean): string {
  return `There are no trips ${range ? 'in the selected date range' : 'yet'}${tagFiltered ? ' that match the tag filter' : ''} to work out a speed from.`;
}

export function efficiencyReason(summary: EfficiencySummary, tagFiltered: boolean): string | null {
  if (summary.total_miles <= 0) {
    if (summary.towing) return 'Every trip in this period had a trailer, and those are left out of this figure.';
    return `No distance was driven in this period${tagFiltered ? ' on trips that match the tag filter' : ''}.`;
  }
  return summary.efficiency_miles <= 0
    ? `None of the ${formatMiles(summary.total_miles)} driven has enough battery data for an estimate.`
    : null;
}

export function overallEfficiencyReason(summary: EfficiencySummary, tagFiltered: boolean): string | null {
  if (tagFiltered) return 'Parked energy belongs to no trip, so there is no figure while a tag filter is on.';
  return summary.overall
    ? null
    : 'This range is too short, or has too little driving or battery data, for a figure that means anything.';
}

export function chargingReason(summary: Pick<ChargingSummary, 'session_count'>): string {
  const count = summary.session_count;
  if (!count) return 'There are no charging sessions that added energy in the selected date range.';
  return count === 1
    ? "The one charging session in this range doesn't have the data for this figure."
    : `The ${count} charging sessions in this range don't have the data for this figure.`;
}

/** `needs` is the text of the value's path or formula, which names the readings it uses. */
export function batteryHealthReason(
  needs: string,
  health: BatteryHealthSummary,
  status: VehicleStatus | null | undefined,
): string {
  if (needs.includes('status.')) {
    if (!status) return "The vehicle's status hasn't loaded, and this figure needs its current range and battery level.";
    const missing = [
      status.range_miles == null ? 'range' : null,
      status.battery_level == null ? 'battery level' : null,
    ].filter(Boolean);
    if (missing.length > 0) return `This needs the vehicle's current ${missing.join(' and ')}, which it hasn't reported.`;
    if (status.battery_level === 0) return "This can't be worked out while the battery is at 0%.";
  }
  if (/usable_now|battery_health|degradation/.test(needs)) {
    if (health.usable_now_kwh == null) return 'There are no battery capacity readings from the last 30 days.';
    if (health.usable_new_kwh == null) return "This battery's capacity when new isn't known.";
  }
  if (needs.includes('charging_efficiency')) {
    return 'No charging session has both the energy delivered and the energy that reached the battery.';
  }
  if (needs.includes('energy_added')) return 'No charging session with an energy reading is stored yet.';
  return 'There is no value for this yet.';
}

/** Why a live reading is missing or old, or null when it is current. */
export function statusReason(
  label: string,
  status: VehicleStatus | null | undefined,
  fields: readonly string[],
  hasValue: boolean,
): string | null {
  if (!status) return `${label} is unavailable because the vehicle's status hasn't loaded.`;
  // Only some readings are tracked; the rest are known only by having a value or not.
  if (fields.some((field) => status.field_availability?.[field])) {
    const availability = summarizeStatusAvailability(status, [...fields]);
    // A live update can bring a first value before the stored history knows of it.
    const contradicts = hasValue && availability.availability === 'never_seen';
    const reason = contradicts ? null : buildAvailabilityTooltip(label, availability);
    if (reason) return reason;
  }
  return hasValue ? null : `The latest vehicle status has no value for ${label}.`;
}
