import { readOtaStage } from '@riviamigo/ui/lib/ota';
import type { HealthTileState } from './healthTypes';

const titleCase = (value: string) =>
  value.replace(/[_-]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());

/**
 * Plain-language readings for the three Health status panels: the 12V
 * battery, the high-voltage battery thermal event flag, and software updates.
 * Rivian reports these as raw enum strings (`NORMAL_OPERATION`, `off`,
 * `Ready_To_Download`). The values below are the ones vehicles have been seen
 * to send. An unknown value is shown as Rivian sent it, title-cased, and
 * treated as needing a look rather than assumed fine.
 */

export type SignalReading = HealthTileState & {
  /** One sentence on what the current value means. */
  now: string;
};

const norm = (value: string | null | undefined) => value?.trim().toLowerCase().replace(/[\s-]+/g, '_') ?? '';

// --- 12V battery -------------------------------------------------------------

const TWELVE_VOLT_NORMAL = new Set(['normal_operation', 'normal', 'ok', 'good']);

export function readTwelveVolt(raw: string | null | undefined): SignalReading {
  const value = norm(raw);
  if (!value) {
    return { label: 'Not reported', variant: 'default', now: 'Rivian has not reported 12V battery health yet.' };
  }
  if (TWELVE_VOLT_NORMAL.has(value)) {
    return { label: 'Normal', variant: 'success', now: "The vehicle's 12V monitor sees no problem." };
  }
  const severe = /fault|fail|critical|replace|dead/.test(value);
  return {
    label: titleCase(raw!.trim().toLowerCase()),
    variant: severe ? 'danger' : 'warning',
    now: 'The vehicle has flagged its 12V battery. Rivian uses this to tell owners the battery is weak and may need replacing.',
  };
}

export const TWELVE_VOLT_MEANING =
  'The small 12V battery runs the computers, locks, lights, and door handles, and wakes the vehicle. The high-voltage pack keeps it charged, so it never needs plugging in.';

export const TWELVE_VOLT_NOTES = [
  'Rivian reports a pass or fault flag only, not a voltage, so there is no charge level to show.',
  'A Normal reading is not a guarantee: a 12V battery can still fail without warning.',
];

export function twelveVoltActions(reading: SignalReading): string[] {
  if (reading.variant !== 'warning' && reading.variant !== 'danger') return [];
  return [
    'Book a Rivian Service visit. Rivian treats a weak 12V battery as urgent, because it can keep the vehicle from waking or opening.',
    'Until then, drive regularly or keep the vehicle plugged in so the 12V keeps charging.',
  ];
}

// --- High-voltage battery thermal event --------------------------------------

/** Values Rivian sends while no thermal event is active. Matches the API's event count. */
const THERMAL_IDLE = new Set(['off', 'none', 'undefined', 'inactive', 'normal', 'ok']);

export function readThermal(raw: string | null | undefined): SignalReading {
  const value = norm(raw);
  if (!value) {
    return { label: 'Not reported', variant: 'default', now: 'Rivian has not reported a thermal state yet.' };
  }
  if (THERMAL_IDLE.has(value)) {
    return {
      label: 'No event',
      variant: 'success',
      now: `Rivian reports "${titleCase(value)}": no thermal event is active in the high-voltage battery.`,
    };
  }
  return {
    label: titleCase(raw!.trim().toLowerCase()),
    variant: 'warning',
    now: `Rivian is reporting a thermal event on the high-voltage battery: "${titleCase(raw!.trim().toLowerCase())}".`,
  };
}

export const THERMAL_MEANING =
  "Rivian's alert for a thermal event in the high-voltage battery, the large pack that drives the vehicle. It reads Off, None, or Undefined while nothing is happening.";

export function thermalNotes(events30d: number): string[] {
  return [
    events30d === 0
      ? 'No thermal events were reported in the last 30 days.'
      : `${events30d} ${events30d === 1 ? 'reading' : 'readings'} reported a thermal event in the last 30 days.`,
  ];
}

export function thermalActions(reading: SignalReading): string[] {
  if (reading.variant !== 'warning' && reading.variant !== 'danger') return [];
  return [
    'Follow any warning on the vehicle display.',
    'If it warns about battery temperature, stop when it is safe, get everyone out, and call Rivian Roadside.',
  ];
}

// --- Software updates --------------------------------------------------------
// The stage vocabulary is shared with the OTA sensors (`@riviamigo/ui/lib/ota`);
// the facts and next steps live in `softwareSummary.ts`.

type UpdateStage = { label: string; variant: HealthTileState['variant']; action?: string };

export function readUpdateStage(raw: string | null | undefined): UpdateStage | null {
  const stage = readOtaStage(raw);
  if (!stage) return null;
  return { label: stage.label, variant: stage.tone, ...(stage.action ? { action: stage.action } : {}) };
}

export const SOFTWARE_MEANING =
  'The software version running on the vehicle, and the progress of any over-the-air update Rivian has sent.';
