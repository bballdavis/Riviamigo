import type { MiniSparklineType } from '@riviamigo/ui/charts';
import type { ChartColorDefinition, ChartColorToken, ThemePalette, TimeframeScope } from '@riviamigo/types';

/** Iconify-style id (e.g. "lucide:battery") OR legacy short key (resolved at render time). */
export type SensorIconKey = string;

/** Background-graph mode. `daily_delta` renders per-day activity or change. */
export type SensorChartType = MiniSparklineType | 'daily_delta' | 'none';
export type SensorDataSource = 'metric' | 'batteryHealth' | 'chargingSummary' | 'efficiencySummary' | 'vehicleStatus' | 'costPerMile';
export type SensorDataAccent = Extract<ChartColorToken, `series-${string}`>;
export type SensorValueColor = 'accent' | 'data' | 'default';

export interface SensorDefinition {
  id: string;
  title: string;
  metric?: string;
  icon: SensorIconKey;
  chartType: SensorChartType;
  valueMode: 'latest' | 'sum' | 'avg' | 'count';
  dataSource?: SensorDataSource;
  valuePath?: string;
  fallbackValuePath?: string;
  valueFormula?: string;
  unit?: string | null;
  inlineSecondaryPath?: string;
  inlineSecondaryFormula?: string;
  inlineSecondaryTemplate?: string;
  inlineSecondaryUnit?: string | null;
  inlineSecondaryPrefix?: string;
  secondaryTemplate?: string;
  helpText?: string;
  /** Earlier wordings of `helpText`, which added cards still store. */
  pastHelpText?: string[];
  labelSuffix?: string;
  valueColor?: SensorValueColor;
  /** Default data-category color. RAD resolves this through the active series slot. */
  dataAccent?: SensorDataAccent;
  accent?: boolean;
  timeframeScope?: TimeframeScope;
  /** Cumulative metrics (always-rising) auto-default to daily-delta sprite. */
  cumulative?: boolean;
}

const CYCLE_MEANING = "One cycle is one full battery's worth of energy. For example, four charges of 25% each make one cycle.";
/** The API's rule: a session that added more than 0.01 kWh (`charging_sql`). */
export const COUNT_MEANING = 'Counts charging sessions that added energy to the battery. Sessions that added none are left out, but still appear in the Charging Sessions table.';
const RANGE_CYCLES_MEANING = `${CYCLE_MEANING} The total includes every charge Riviamigo has recorded in the date range shown on the page.`;

export const SENSOR_DEFINITIONS: SensorDefinition[] = [
  { id: 'total_miles', title: 'Total Distance', metric: 'total_miles', icon: 'lucide:route', chartType: 'daily_delta', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-03', accent: true, cumulative: true },
  { id: 'total_trips', title: 'Total Trips', metric: 'total_trips', icon: 'lucide:calendar-days', chartType: 'bar', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-02', cumulative: true },
  { id: 'energy_charged', title: 'Energy Charged', metric: 'energy_charged', icon: 'lucide:bolt', chartType: 'daily_delta', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-01', cumulative: true },
  { id: 'avg_efficiency', title: 'Avg Efficiency', metric: 'avg_efficiency', icon: 'lucide:gauge', chartType: 'line', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-04', helpText: 'Total estimated battery energy used ÷ miles driven, distance-weighted for the selected range. Trips with a trailer are left out.' },
  { id: 'avg_gross_efficiency', title: 'Efficiency Without Regen', metric: 'avg_gross_efficiency', icon: 'lucide:zap', chartType: 'line', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-05' },
  { id: 'overall_efficiency', title: 'Overall Efficiency (incl. parked)', dataSource: 'efficiencySummary', valuePath: 'overall.wh_per_mi', unit: 'Wh/mi', icon: 'lucide:circle-parking', chartType: 'none', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-12', helpText: 'Miles driven for all the energy that left the battery in this range, driving and parked. It looks worse than the driving figures, more so the less you drive.' },
  { id: 'efficiency_coverage', title: 'Consumption Data Coverage', dataSource: 'efficiencySummary', valuePath: 'coverage_percent', unit: '%', inlineSecondaryTemplate: '[efficiency_miles:mi] / [total_miles:mi]', icon: 'lucide:database-zap', chartType: 'none', valueMode: 'latest', valueColor: 'default', helpText: 'Share of miles in this range with enough battery data to calculate average consumption. Trips without a consumption estimate, and trips with a trailer, are excluded from that average.' },
  { id: 'avg_outside_temp_c', title: 'Avg Outside (estimated)', metric: 'avg_outside_temp_c', icon: 'lucide:thermometer', chartType: 'line', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-06' },
  { id: 'trip_miles', title: 'Miles Driven', metric: 'trip_miles', icon: 'lucide:map', chartType: 'line', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-03', accent: true },
  { id: 'avg_trip_duration', title: 'Avg Duration', metric: 'avg_trip_duration', icon: 'lucide:clock-3', chartType: 'bar', valueMode: 'latest' },
  { id: 'avg_trip_speed_mph', title: 'Avg Speed', metric: 'avg_trip_speed_mph', icon: 'lucide:circle-gauge', chartType: 'line', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-07', helpText: "Distance driven ÷ total trip time, stops included, so it's lower than your cruising speed." },
  { id: 'cost_per_mile', title: 'Energy Cost per Mile', dataSource: 'costPerMile', unit: 'USD/mi', icon: 'lucide:dollar-sign', chartType: 'none', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-08' },
  { id: 'battery_level', title: 'Current SOC', metric: 'battery_level', icon: 'lucide:battery', chartType: 'area', valueMode: 'latest', accent: true },
  { id: 'range_miles', title: 'Estimated Range', metric: 'range_miles', icon: 'lucide:route', chartType: 'area', valueMode: 'latest' },
  { id: 'odometer_miles', title: 'Odometer', metric: 'odometer_miles', icon: 'lucide:route', chartType: 'daily_delta', valueMode: 'latest', cumulative: true },
  { id: 'outside_temp_c', title: 'Outside Temp', metric: 'outside_temp_c', icon: 'lucide:thermometer', chartType: 'line', valueMode: 'latest' },
  { id: 'speed_mph', title: 'Speed', metric: 'speed_mph', icon: 'lucide:gauge', chartType: 'line', valueMode: 'latest' },
  { id: 'power_kw', title: 'Power', metric: 'power_kw', icon: 'lucide:zap', chartType: 'line', valueMode: 'latest' },
  { id: 'charging_sessions', title: 'Charging Sessions', metric: 'charging_sessions', icon: 'lucide:calendar-days', chartType: 'bar', valueMode: 'latest', helpText: COUNT_MEANING },
  { id: 'total_cost', title: 'Total Cost', metric: 'total_cost', icon: 'lucide:activity', chartType: 'daily_delta', valueMode: 'latest', cumulative: true },
  { id: 'avg_session_energy', title: 'Avg Session', metric: 'avg_session_energy', icon: 'lucide:bolt', chartType: 'bar', valueMode: 'latest' },
  { id: 'battery_health_pct', title: 'Battery Health', dataSource: 'batteryHealth', valuePath: 'battery_health_pct', unit: '%', icon: 'lucide:shield-check', chartType: 'none', valueMode: 'latest', accent: true, valueColor: 'data', dataAccent: 'series-05', timeframeScope: 'current' },
  { id: 'estimated_degradation_pct', title: 'Estimated Degradation', dataSource: 'batteryHealth', valuePath: 'estimated_degradation_pct', unit: '%', icon: 'lucide:trending-down', chartType: 'none', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-06', timeframeScope: 'current' },
  {
    id: 'usable_capacity',
    title: 'Usable Capacity',
    dataSource: 'batteryHealth',
    valuePath: 'usable_now_kwh',
    unit: 'kWh',
    inlineSecondaryPath: 'usable_new_kwh',
    inlineSecondaryUnit: 'kWh',
    inlineSecondaryPrefix: '/',
    labelSuffix: 'now/new',
    icon: 'lucide:battery',
    chartType: 'none',
    valueMode: 'latest',
    valueColor: 'data',
    dataAccent: 'series-12',
    timeframeScope: 'current',
  },
  {
    id: 'max_range',
    title: 'Max Range',
    dataSource: 'batteryHealth',
    valueFormula: '([status.range_miles] / [status.battery_level]) * 100',
    unit: 'mi',
    inlineSecondaryFormula: '(([status.range_miles] / [status.battery_level]) * 100 / [battery_health_pct]) * 100',
    inlineSecondaryUnit: 'mi',
    inlineSecondaryPrefix: '/',
    labelSuffix: 'now/new',
    icon: 'lucide:route',
    chartType: 'none',
    valueMode: 'latest',
    valueColor: 'data',
    dataAccent: 'series-03',
    timeframeScope: 'current',
  },
  { id: 'charge_count', title: 'Charges', dataSource: 'batteryHealth', valuePath: 'charge_count', inlineSecondaryTemplate: '([charging_cycles:plural:cycle:cycles])', icon: 'lucide:refresh-cw', chartType: 'none', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-02', timeframeScope: 'lifetime', helpText: COUNT_MEANING },
  { id: 'charging_cycles_health', title: 'Charging Cycles', dataSource: 'batteryHealth', valuePath: 'charging_cycles', fallbackValuePath: 'charge_count', icon: 'lucide:refresh-ccw', chartType: 'none', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-13', timeframeScope: 'lifetime', helpText: `${CYCLE_MEANING} The total includes every charge Riviamigo has recorded, regardless of date range.` },
  { id: 'battery_energy_added', title: 'Energy Added', dataSource: 'batteryHealth', valuePath: 'total_energy_added_kwh', unit: 'kWh', icon: 'lucide:bolt', chartType: 'none', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-01', timeframeScope: 'lifetime' },
  { id: 'battery_charge_efficiency', title: 'Charge Efficiency', dataSource: 'batteryHealth', valuePath: 'charging_efficiency_pct', unit: '%', icon: 'lucide:zap', chartType: 'none', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-04', timeframeScope: 'lifetime' },
  { id: 'charging_sessions_summary', title: 'Sessions', dataSource: 'chargingSummary', valuePath: 'session_count', icon: 'lucide:calendar-days', chartType: 'none', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-02', helpText: COUNT_MEANING },
  { id: 'charging_total_energy', title: 'Total Energy', dataSource: 'chargingSummary', valuePath: 'total_delivered_kwh', fallbackValuePath: 'total_energy_kwh', secondaryTemplate: 'Into battery [total_into_battery_kwh:kWh]{ · [estimated_into_battery_kwh:number] est.}', unit: 'kWh', icon: 'lucide:bolt', chartType: 'none', valueMode: 'latest', accent: true, valueColor: 'data', dataAccent: 'series-01' },
  { id: 'charging_total_delivered', title: 'Energy Delivered', dataSource: 'chargingSummary', valuePath: 'total_delivered_kwh', unit: 'kWh', secondaryTemplate: '[delivered_session_count:plural:session:sessions] reported by Rivian', icon: 'lucide:plug-zap', chartType: 'none', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-01' },
  { id: 'charging_total_into_battery', title: 'Into Battery', dataSource: 'chargingSummary', valuePath: 'total_into_battery_kwh', unit: 'kWh', secondaryTemplate: 'incl. [estimated_into_battery_kwh:kWh] estimated', icon: 'lucide:battery-charging', chartType: 'none', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-01' },
  { id: 'charging_total_cost', title: 'Total Cost', dataSource: 'chargingSummary', valuePath: 'total_cost_usd', unit: 'USD', icon: 'lucide:dollar-sign', chartType: 'none', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-08' },
  { id: 'charging_avg_session', title: 'Avg / Session', dataSource: 'chargingSummary', valueFormula: '[total_energy_kwh] / [session_count]', unit: 'kWh', icon: 'lucide:zap', chartType: 'none', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-01' },
  { id: 'charging_cycles_summary', title: 'Charges', dataSource: 'chargingSummary', valuePath: 'session_count', secondaryTemplate: '[charging_cycles:plural:cycle:cycles]', icon: 'lucide:refresh-cw', chartType: 'none', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-13', helpText: `${RANGE_CYCLES_MEANING} ${COUNT_MEANING}`, pastHelpText: [RANGE_CYCLES_MEANING] },
  { id: 'charging_efficiency_summary', title: 'Charge Efficiency', dataSource: 'chargingSummary', valuePath: 'charging_efficiency_pct', unit: '%', icon: 'lucide:activity', chartType: 'none', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-04' },
  { id: 'charging_max_rate', title: 'Max Charge Rate', dataSource: 'chargingSummary', valuePath: 'max_charge_rate_kw', unit: 'kW', icon: 'lucide:gauge', chartType: 'none', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-11' },
  { id: 'charging_max_limit', title: 'Max Charge Limit', dataSource: 'chargingSummary', valuePath: 'max_charge_limit_pct', unit: '%', icon: 'lucide:battery', chartType: 'none', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-10' },
  // Enrichment sensors (require Rivian API backfill — from migration 0024)
  { id: 'charging_free_sessions', title: 'Free Sessions', dataSource: 'chargingSummary', valuePath: 'free_session_count', icon: 'lucide:gift', chartType: 'none', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-02' },
  { id: 'charging_range_added', title: 'Range Added', dataSource: 'chargingSummary', valuePath: 'total_range_added_km', unit: 'km', icon: 'lucide:route', chartType: 'none', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-03' },
  { id: 'charging_rivian_billed', title: 'Rivian Billed', dataSource: 'chargingSummary', valuePath: 'rivian_paid_total_usd', unit: 'USD', icon: 'lucide:receipt', chartType: 'none', valueMode: 'latest', valueColor: 'data', dataAccent: 'series-08' },
  {
    id: 'charging_home_share',
    title: 'Home Charging',
    dataSource: 'chargingSummary',
    valueFormula: '([home_kwh] / ([home_kwh] + [away_kwh_including_unknown])) * 100',
    unit: '%',
    secondaryTemplate: 'Home [home_kwh:kWh] / Away [away_kwh_including_unknown:kWh]',
    icon: 'lucide:home',
    chartType: 'none',
    valueMode: 'latest',
    valueColor: 'data',
    dataAccent: 'series-07',
  },
  {
    id: 'charging_dc_share',
    title: 'DC Fast Charging',
    dataSource: 'chargingSummary',
    valueFormula: '([dc_kwh] / [total_energy_kwh]) * 100',
    unit: '%',
    secondaryTemplate: 'AC [ac_kwh:kWh] / DC [dc_kwh:kWh]',
    icon: 'lucide:plug-zap',
    chartType: 'none',
    valueMode: 'latest',
    valueColor: 'data',
    dataAccent: 'series-09',
  },

  // ── Vehicle status sensors sourced from telemetry (warnings / OTA) ─────────
  { id: 'hv_thermal', title: 'HV Thermal', dataSource: 'vehicleStatus', valuePath: 'hv_thermal_event', icon: 'lucide:flame', chartType: 'none', valueMode: 'latest', valueColor: 'default' },
  { id: 'twelve_volt_health', title: '12V Health', dataSource: 'vehicleStatus', valuePath: 'twelve_volt_health', icon: 'lucide:battery-low', chartType: 'none', valueMode: 'latest', valueColor: 'default' },
  { id: 'ota_current_version', title: 'Current SW', dataSource: 'vehicleStatus', valuePath: 'ota_current_version', icon: 'lucide:cpu', chartType: 'none', valueMode: 'latest', valueColor: 'default' },
  { id: 'ota_available_version', title: 'Available Update', dataSource: 'vehicleStatus', valuePath: 'ota_available_version', icon: 'lucide:download', chartType: 'none', valueMode: 'latest', valueColor: 'default' },
  { id: 'ota_status', title: 'OTA Status', dataSource: 'vehicleStatus', valuePath: 'ota_status', icon: 'lucide:refresh-cw', chartType: 'none', valueMode: 'latest', valueColor: 'default', helpText: 'The stage of any over-the-air software update, in plain words, with the percent while it downloads or installs.' },
  { id: 'ota_progress', title: 'OTA Progress', dataSource: 'vehicleStatus', valuePath: 'ota_download_progress', unit: '%', icon: 'lucide:loader', chartType: 'none', valueMode: 'latest', valueColor: 'default', helpText: 'Download percent while an update downloads, install percent while it installs. Empty otherwise.' },

  // ── Extended vehicle state sensors (all dataSource: 'vehicleStatus') ──────
  { id: 'charge_port_open', title: 'Charge Port', dataSource: 'vehicleStatus', valuePath: 'charge_port_open', icon: 'lucide:plug', chartType: 'none', valueMode: 'latest', valueColor: 'default' },
  { id: 'charger_derate_active', title: 'Charger Derate', dataSource: 'vehicleStatus', valuePath: 'charger_derate_active', icon: 'lucide:thermometer', chartType: 'none', valueMode: 'latest', valueColor: 'default' },
  {
    id: 'cabin_precon',
    title: 'Cabin Precon',
    dataSource: 'vehicleStatus',
    valuePath: 'cabin_precon_status',
    secondaryTemplate: '[cabin_precon_type]',
    icon: 'lucide:wind',
    chartType: 'none',
    valueMode: 'latest',
    valueColor: 'default',
  },
  { id: 'defrost_active', title: 'Defrost', dataSource: 'vehicleStatus', valuePath: 'defrost_active', icon: 'lucide:snowflake', chartType: 'none', valueMode: 'latest', valueColor: 'default' },
  { id: 'pet_mode', title: 'Pet Mode', dataSource: 'vehicleStatus', valuePath: 'pet_mode_active', secondaryTemplate: 'temp ok: [pet_mode_temp_ok]', icon: 'lucide:paw-print', chartType: 'none', valueMode: 'latest', valueColor: 'default' },
  { id: 'seat_fl_heat', title: 'Seat FL Heat', dataSource: 'vehicleStatus', valuePath: 'seat_fl_heat', icon: 'lucide:armchair', chartType: 'none', valueMode: 'latest', valueColor: 'default' },
  { id: 'seat_fr_heat', title: 'Seat FR Heat', dataSource: 'vehicleStatus', valuePath: 'seat_fr_heat', icon: 'lucide:armchair', chartType: 'none', valueMode: 'latest', valueColor: 'default' },
  { id: 'seat_rl_heat', title: 'Seat RL Heat', dataSource: 'vehicleStatus', valuePath: 'seat_rl_heat', icon: 'lucide:armchair', chartType: 'none', valueMode: 'latest', valueColor: 'default' },
  { id: 'seat_rr_heat', title: 'Seat RR Heat', dataSource: 'vehicleStatus', valuePath: 'seat_rr_heat', icon: 'lucide:armchair', chartType: 'none', valueMode: 'latest', valueColor: 'default' },
  { id: 'seat_fl_vent', title: 'Seat FL Vent', dataSource: 'vehicleStatus', valuePath: 'seat_fl_vent', icon: 'lucide:wind', chartType: 'none', valueMode: 'latest', valueColor: 'default' },
  { id: 'seat_fr_vent', title: 'Seat FR Vent', dataSource: 'vehicleStatus', valuePath: 'seat_fr_vent', icon: 'lucide:wind', chartType: 'none', valueMode: 'latest', valueColor: 'default' },
  { id: 'steering_wheel_heat', title: 'Wheel Heat', dataSource: 'vehicleStatus', valuePath: 'steering_wheel_heat', icon: 'lucide:circle-dot', chartType: 'none', valueMode: 'latest', valueColor: 'default' },
  { id: 'tonneau_status', title: 'Tonneau', dataSource: 'vehicleStatus', valuePath: 'tonneau_closed', secondaryTemplate: 'locked: [tonneau_locked]', icon: 'lucide:package', chartType: 'none', valueMode: 'latest', valueColor: 'default' },
  { id: 'gear_guard_locked', title: 'Gear Guard', dataSource: 'vehicleStatus', valuePath: 'gear_guard_locked', secondaryTemplate: '[gear_guard_video_status]', icon: 'lucide:shield', chartType: 'none', valueMode: 'latest', valueColor: 'default' },
  { id: 'brake_fluid_warning', title: 'Brake Fluid', dataSource: 'vehicleStatus', valuePath: 'brake_fluid_low', icon: 'lucide:alert-triangle', chartType: 'none', valueMode: 'latest', valueColor: 'default' },
  { id: 'wiper_fluid_warning', title: 'Wiper Fluid', dataSource: 'vehicleStatus', valuePath: 'wiper_fluid_low', icon: 'lucide:droplets', chartType: 'none', valueMode: 'latest', valueColor: 'default' },
  { id: 'alarm_status', title: 'Alarm', dataSource: 'vehicleStatus', valuePath: 'alarm_active', icon: 'lucide:bell', chartType: 'none', valueMode: 'latest', valueColor: 'default' },
  { id: 'service_mode', title: 'Service Mode', dataSource: 'vehicleStatus', valuePath: 'service_mode', icon: 'lucide:wrench', chartType: 'none', valueMode: 'latest', valueColor: 'default' },
  {
    id: 'window_status',
    title: 'Windows',
    dataSource: 'vehicleStatus',
    valuePath: 'window_fl_closed',
    secondaryTemplate: 'FR: [window_fr_closed] RL: [window_rl_closed] RR: [window_rr_closed]',
    icon: 'lucide:square',
    chartType: 'none',
    valueMode: 'latest',
    valueColor: 'default',
  },
];

const DATA_ACCENT_BY_METRIC: Readonly<Record<string, SensorDataAccent>> = {
  total_miles: 'series-03',
  trip_miles: 'series-03',
  total_trips: 'series-02',
  energy_charged: 'series-01',
  avg_efficiency: 'series-04',
  avg_gross_efficiency: 'series-05',
  avg_outside_temp_c: 'series-06',
  avg_trip_speed_mph: 'series-07',
};

export function getSensorDataAccent(
  metric: string | null | undefined,
  definition?: Pick<SensorDefinition, 'dataAccent'> | null,
) {
  const metricAccent = metric ? DATA_ACCENT_BY_METRIC[metric] : undefined;
  return metricAccent ?? definition?.dataAccent ?? null;
}

/** Classic intentionally stays monochrome; RAD and RAD-derived themes use data slots. */
export function resolveSensorColorToken(
  metric: string | null | undefined,
  definition: Pick<SensorDefinition, 'dataAccent'> | null | undefined,
  palette: ThemePalette,
): ChartColorToken {
  return palette === 'rad' ? getSensorDataAccent(metric, definition) ?? 'accent' : 'accent';
}

/**
 * Keep sensor graphics vivid while giving light-mode numeric values a readable
 * companion derived from the same selected data accent. Custom colors remain
 * user-owned and are darkened only for the value presentation.
 */
export function resolveSensorValueColor(
  curveColor: ChartColorToken | ChartColorDefinition | undefined,
  automaticColor: ChartColorToken,
  metricColor: string,
  isDark: boolean,
) {
  if (isDark) return metricColor;
  const selectedToken = typeof curveColor === 'string'
    ? curveColor
    : typeof curveColor === 'object' && curveColor.mode === 'token'
      ? curveColor.token
      : automaticColor;
  if (/^series-(0[1-9]|1[0-6])$/.test(selectedToken)) return `var(--rm-${selectedToken}-text)`;
  if (typeof curveColor === 'object' && curveColor.mode === 'custom') {
    return `color-mix(in srgb, ${metricColor} 50%, var(--rm-text-primary) 50%)`;
  }
  return metricColor;
}

const definitionById = new Map(SENSOR_DEFINITIONS.map((definition) => [definition.id, definition]));

export function getSensorDefinition(id: string | null | undefined) {
  return id ? definitionById.get(id) : undefined;
}
