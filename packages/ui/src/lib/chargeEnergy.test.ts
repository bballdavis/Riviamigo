import { describe, expect, it } from 'vitest';
import { batteryEnergy, deliveredEnergy, energyBreakdown, formatEnergyFigure } from './chargeEnergy';

const ended = '2026-12-17T02:18:00Z';

describe('charge session energy presentation', () => {
  it('shows Rivian delivered and battery figures with the breakdown', () => {
    const session = {
      ended_at: ended,
      energy_added_kwh: 9,
      delivered_kwh: 9,
      into_battery_kwh: 8.1,
      thermal_kwh: 0.6,
      vehicle_kwh: 0.3,
      estimated_battery_kwh: 7.9,
      energy_source: 'parallax' as const,
    };
    expect(deliveredEnergy(session)).toEqual({ kwh: 9, estimated: false, live: false });
    expect(batteryEnergy(session)).toEqual({ kwh: 8.1, estimated: false, live: false });
    expect(energyBreakdown(session).map((part) => [part.label, part.kwh])).toEqual([
      ['Battery', 8.1],
      ['Heating', 0.6],
      ['Vehicle', 0.3],
    ]);
  });

  it('marks the state-of-charge estimate and leaves delivered unknown', () => {
    const session = {
      ended_at: ended,
      energy_added_kwh: 7.9,
      estimated_battery_kwh: 7.9,
      energy_source: 'soc_estimate' as const,
    };
    expect(deliveredEnergy(session).kwh).toBeNull();
    expect(batteryEnergy(session)).toEqual({ kwh: 7.9, estimated: true, live: false });
    expect(energyBreakdown(session)).toEqual([]);
  });

  it('treats a charging-history total as delivered energy', () => {
    const session = { ended_at: ended, energy_added_kwh: 52.9, energy_source: 'rivian_history' as const };
    expect(deliveredEnergy(session).kwh).toBe(52.9);
    expect(batteryEnergy(session).kwh).toBeNull();
  });

  it('uses the session share, never the running plug-in total, while a session is open', () => {
    // A top-up on a plug-in that already delivered 27 kWh: the API sends 4.2.
    const topUp = { ended_at: null, energy_added_kwh: null, delivered_kwh: 4.2, live_total_charged_kwh: 31.2 };
    expect(deliveredEnergy(topUp)).toEqual({ kwh: 4.2, estimated: false, live: true });
    const noShareYet = { ended_at: null, energy_added_kwh: null, live_total_charged_kwh: 31.2 };
    expect(deliveredEnergy(noShareYet).kwh).toBeNull();
  });

  it('marks an estimate the one way, with ≈', () => {
    const estimate = { ended_at: '2026-12-16T09:00:00Z', energy_added_kwh: 7.9, energy_source: 'soc_estimate' as const };
    expect(formatEnergyFigure(batteryEnergy(estimate), (kwh) => `${kwh.toFixed(1)} kWh`)).toBe('≈ 7.9 kWh');
  });
});
