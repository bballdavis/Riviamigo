import type { ChargingChartSessionPoint } from '@riviamigo/types';

/**
 * The average price of a kWh over these sessions, fees included. Only sessions
 * with both a cost and an energy reading count: one without a cost would make
 * the rest look cheap, and one without energy would make it look dear. Null
 * when there is nothing to average.
 */
export function pricePerKwh(sessions: readonly ChargingChartSessionPoint[]): number | null {
  let cost = 0;
  let energy = 0;
  for (const session of sessions) {
    if (session.cost_usd == null || !((session.energy_added_kwh ?? 0) > 0)) continue;
    cost += session.cost_usd;
    energy += session.energy_added_kwh ?? 0;
  }
  return energy > 0 ? cost / energy : null;
}
