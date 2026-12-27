import React from 'react';
import type { BatteryHealthSummary, ChargingSummary, EfficiencySummary, VehicleStatus } from '@riviamigo/types';
import { InfoNumber } from '@riviamigo/ui/primitives';
import { formatEfficiency, formatKwh, formatMiles, getEfficiencyDisplay, getUnitPreferences } from '@riviamigo/ui/lib/utils';
import { getStatusDefinitionFields } from '@riviamigo/ui/lib/vehicleStatus';
import type { SensorChipInfo } from './SensorChipCard';
import type { SensorDataSource, SensorDefinition } from './sensorDefinitions';
import {
  averageSpeedReason,
  batteryHealthReason,
  chargingReason,
  efficiencyReason,
  loadReason,
  metricReason,
  overallEfficiencyReason,
  regenReason,
  statusReason,
  type LoadState,
} from './missingValueReasons';

/**
 * What a sensor chip's info popup says: the value, what it means in the unit
 * on screen, the numbers behind it, and why it is missing or old. Null when
 * there is nothing to explain, so the chip shows no "i".
 */

export const OVERALL_EFFICIENCY_PATH = 'overall.wh_per_mi';
const COVERAGE_PATH = 'coverage_percent';

export interface SensorInfoInput {
  title: string;
  definition: SensorDefinition | undefined;
  options: {
    dataSource: SensorDataSource;
    valuePath: string;
    fallbackValuePath: string;
    valueFormula: string;
    helpText: string;
    chartType: string;
  };
  metric: string | null;
  displayValue: string;
  /** The chip shows a dash or an Unavailable badge. */
  missing: boolean;
  load: LoadState;
  /** The figure covers a date range rather than all time. */
  range: boolean;
  tagFiltered: boolean;
  /** A reading exists, but not from the selected range. */
  outsideRange?: boolean;
  /** Trips picked in the table, when they are what the chip shows. */
  selectedTrips: number;
  efficiency: EfficiencySummary | null | undefined;
  charging: ChargingSummary | null | undefined;
  health: BatteryHealthSummary | null | undefined;
  status: VehicleStatus | null | undefined;
  /** "Last updated …" for a reading that is not current. */
  updated: string | null;
  /** What the Cost per Mile card says, when this is that card. */
  cost?: Omit<SensorChipInfo, 'value'> | null;
}

type Help = Pick<SensorChipInfo, 'meaning' | 'numbers' | 'notes' | 'caveat'>;

export function buildSensorInfo(input: SensorInfoInput): SensorChipInfo | null {
  if (input.cost) {
    const custom = helpFor(input)?.meaning;
    return {
      value: input.load === 'loading' && input.missing ? null : input.displayValue,
      ...input.cost,
      ...(custom ? { meaning: custom } : {}),
    };
  }
  const help = helpFor(input);
  const reason = reasonFor(input);
  if (!help && !reason) return null;
  return {
    value: input.load === 'loading' && input.missing ? null : input.displayValue,
    ...help,
    ...(reason ? { reasons: [reason] } : {}),
    updated: input.updated,
  };
}

function helpFor(input: SensorInfoInput): Help | null {
  const { definition, options } = input;
  // Added cards store the help text of their day. One that still matches the
  // definition gets the live wording; text someone wrote for a card stays.
  const custom = options.helpText && options.helpText !== definition?.helpText ? options.helpText : null;
  if (custom) return { meaning: custom };
  if (input.metric === 'avg_efficiency') return averageEfficiencyHelp(input);
  if (options.dataSource === 'efficiencySummary' && options.valuePath === OVERALL_EFFICIENCY_PATH) return overallHelp(input);
  if (options.dataSource === 'efficiencySummary' && options.valuePath === COVERAGE_PATH) return coverageHelp(input);
  return options.helpText ? { meaning: options.helpText } : null;
}

function distanceWord() {
  return getUnitPreferences().distance_unit === 'kilometers' ? 'kilometers' : 'miles';
}

function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function averageEfficiencyHelp({ efficiency, tagFiltered, range, selectedTrips }: SensorInfoInput): Help {
  const distance = `${distanceWord()} driven`;
  const energy = 'estimated battery energy used';
  const ratio = getEfficiencyDisplay() === 'distance_per_energy'
    ? `${capitalize(distance)} ÷ ${energy}`
    : `${capitalize(energy)} ÷ ${distance}`;
  const trips = selectedTrips > 0
    ? 'the trips you selected'
    : `all trips${range ? ' in this range' : ''}${tagFiltered ? ' that match the tag filter' : ''}`;
  const numbers = selectedTrips > 0 || !efficiency || efficiency.total_miles <= 0 ? null : (
    <>
      Based on <InfoNumber>{formatMiles(efficiency.efficiency_miles)}</InfoNumber> of{' '}
      <InfoNumber>{formatMiles(efficiency.total_miles)}</InfoNumber> driven
    </>
  );
  return {
    meaning: `${ratio}, across ${trips}.`,
    numbers,
    ...(selectedTrips > 0 ? {} : towingNote(efficiency)),
    caveat: 'Longer trips count for more.',
  };
}

/** The average describes the vehicle by itself, so trips with a trailer are not in it. */
function towingNote(efficiency: SensorInfoInput['efficiency']): Pick<Help, 'notes'> {
  const towing = efficiency?.towing;
  if (!towing) return {};
  const average = towing.avg_wh_per_mi == null ? '' : `, at ${formatEfficiency(towing.avg_wh_per_mi)}`;
  return { notes: [`${formatMiles(towing.miles)} driven with a trailer ${towing.trip_count === 1 ? 'on 1 trip is' : `on ${towing.trip_count} trips are`} left out${average}.`] };
}

function overallHelp({ efficiency, tagFiltered }: SensorInfoInput): Help {
  const overall = tagFiltered ? null : efficiency?.overall;
  const distance = distanceWord();
  return {
    meaning: getEfficiencyDisplay() === 'distance_per_energy'
      ? `${capitalize(distance)} driven for all the energy that left the battery, driving and parked.`
      : `All the energy that left the battery, driving and parked, ÷ ${distance} driven.`,
    numbers: overall ? (
      <>
        <InfoNumber>{formatKwh(overall.energy_used_kwh)}</InfoNumber> used over{' '}
        <InfoNumber>{formatMiles(overall.miles)}</InfoNumber>
      </>
    ) : null,
    caveat: 'Looks worse than the driving figures, more so the less you drive.',
  };
}

function coverageHelp({ efficiency }: SensorInfoInput): Help {
  const average = getEfficiencyDisplay() === 'distance_per_energy' ? 'average efficiency' : 'average consumption';
  return {
    meaning: `Share of ${distanceWord()} in this range with enough battery data to calculate ${average}.`,
    numbers: efficiency && efficiency.total_miles > 0 ? (
      <>
        <InfoNumber>{formatMiles(efficiency.efficiency_miles)}</InfoNumber> of{' '}
        <InfoNumber>{formatMiles(efficiency.total_miles)}</InfoNumber> driven
      </>
    ) : null,
    ...towingNote(efficiency),
    caveat: 'Trips without an estimate are left out of that average.',
  };
}

function reasonFor(input: SensorInfoInput): string | null {
  const { definition, options, missing, title, status, efficiency, charging, health, tagFiltered } = input;
  if (options.dataSource === 'vehicleStatus') {
    if (input.load === 'loading') return missing ? loadReason('loading') : null;
    return statusReason(title, status, getStatusDefinitionFields(definition?.id ?? ''), !missing);
  }
  if (input.selectedTrips > 0) return missing ? "The trips you selected don't have the data for this figure." : null;
  // An average over no trips can still arrive as a zero.
  if (input.metric === 'avg_efficiency' && efficiency) {
    const reason = efficiencyReason(efficiency, tagFiltered);
    if (reason) return reason;
  }
  if (!missing) return null;
  const loading = loadReason(input.load);
  if (loading) return loading;
  if (options.dataSource === 'efficiencySummary' && efficiency) {
    return (options.valuePath === OVERALL_EFFICIENCY_PATH
      ? overallEfficiencyReason(efficiency, tagFiltered)
      : efficiencyReason(efficiency, tagFiltered)) ?? 'There is no value for this in the selected date range.';
  }
  if (options.dataSource === 'chargingSummary' && charging) return chargingReason(charging);
  if (options.dataSource === 'batteryHealth' && health) {
    return batteryHealthReason(`${options.valuePath} ${options.fallbackValuePath} ${options.valueFormula}`, health, status);
  }
  if (input.metric === 'avg_gross_efficiency') {
    // Until the summary says there were trips to compare, missing regen is only a guess.
    if (!efficiency) return loadReason('loading');
    return efficiencyReason(efficiency, tagFiltered) || regenReason(input.range, tagFiltered);
  }
  if (input.metric === 'avg_trip_speed_mph') return averageSpeedReason(input.range, tagFiltered);
  return metricReason({ metric: input.metric, outsideRange: input.outsideRange === true, seriesRequested: options.chartType !== 'none', range: input.range, tagFiltered });
}
