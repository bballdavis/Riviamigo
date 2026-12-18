/**
 * How a charging session's energy is presented (issue 234).
 *
 * Rivian reports the energy delivered to a session and splits it into the
 * battery, heating (thermal) and the rest of the vehicle. Without Rivian's
 * figures, the only number is the state-of-charge estimate (SoC change ×
 * pack capacity), which stands for energy into the battery and is labelled
 * as estimated.
 */

import type { ChargeEnergySource } from '@riviamigo/types';

export type { ChargeEnergySource };

export interface ChargeEnergyFields {
  ended_at?: string | null;
  energy_added_kwh: number | null;
  live_total_charged_kwh?: number | null;
  delivered_kwh?: number | null;
  into_battery_kwh?: number | null;
  thermal_kwh?: number | null;
  vehicle_kwh?: number | null;
  estimated_battery_kwh?: number | null;
  energy_source?: ChargeEnergySource | null;
  charge_efficiency_pct?: number | null;
}

export interface ChargeEnergyFigure {
  kwh: number | null;
  /** The figure is the state-of-charge estimate, not Rivian's. */
  estimated: boolean;
  /** The figure is the live session's running value. */
  live: boolean;
}

const RIVIAN_DELIVERED_SOURCES = new Set<ChargeEnergySource>(['parallax', 'rivian_history', 'rivian_live']);

function finite(value: number | null | undefined): number | null {
  return value != null && Number.isFinite(value) ? value : null;
}

/**
 * Energy Rivian reports delivered to the session. For an open session the API
 * sends this session's share of Rivian's running total so far; the raw live
 * total is not used, since on a top-up it counts the whole plug-in.
 */
export function deliveredEnergy(session: ChargeEnergyFields): ChargeEnergyFigure {
  const open = session.ended_at == null;
  const delivered = finite(session.delivered_kwh);
  if (delivered != null) return { kwh: delivered, estimated: false, live: open };
  if (open) return { kwh: null, estimated: false, live: false };
  if (session.energy_source && RIVIAN_DELIVERED_SOURCES.has(session.energy_source)) {
    return { kwh: finite(session.energy_added_kwh), estimated: false, live: false };
  }
  return { kwh: null, estimated: false, live: false };
}

/**
 * Energy into the battery: Rivian's figure, or else the state-of-charge
 * estimate, marked as estimated.
 */
export function batteryEnergy(session: ChargeEnergyFields): ChargeEnergyFigure {
  const battery = finite(session.into_battery_kwh);
  if (battery != null) return { kwh: battery, estimated: false, live: false };
  // Without a stated source (an older API), the session's figure is not
  // known to be Rivian's, so it is shown as an estimate.
  const estimate =
    finite(session.estimated_battery_kwh) ??
    (session.energy_source == null || session.energy_source === 'soc_estimate'
      ? finite(session.energy_added_kwh)
      : null);
  return { kwh: estimate, estimated: estimate != null, live: false };
}

export interface ChargeEnergyBreakdownPart {
  key: 'battery' | 'thermal' | 'vehicle';
  label: string;
  kwh: number;
}

/** Rivian's split of delivered energy, when it reported the battery share. */
export function energyBreakdown(session: ChargeEnergyFields): ChargeEnergyBreakdownPart[] {
  const battery = finite(session.into_battery_kwh);
  if (battery == null) return [];
  const parts: ChargeEnergyBreakdownPart[] = [{ key: 'battery', label: 'Battery', kwh: battery }];
  const thermal = finite(session.thermal_kwh);
  if (thermal != null) parts.push({ key: 'thermal', label: 'Heating', kwh: thermal });
  const vehicle = finite(session.vehicle_kwh);
  if (vehicle != null) parts.push({ key: 'vehicle', label: 'Vehicle', kwh: vehicle });
  return parts;
}

/** The one way an estimated energy figure is marked: `≈` before it, with this hint. */
export const ESTIMATE_MARK = '≈';
export const ESTIMATE_HINT = 'Estimated from battery level';

/** An energy figure as text, marked when it is the state-of-charge estimate. */
export function formatEnergyFigure(figure: ChargeEnergyFigure, formatKwh: (kwh: number) => string): string {
  if (figure.kwh == null) return '';
  return `${figure.estimated ? `${ESTIMATE_MARK} ` : ''}${formatKwh(figure.kwh)}`;
}

export const CHARGE_ENERGY_SOURCE_LABEL: Record<ChargeEnergySource, string> = {
  parallax: 'Rivian charge breakdown',
  rivian_history: 'Rivian charging history',
  rivian_live: 'Rivian live session',
  soc_estimate: ESTIMATE_HINT,
};
