import { describe, expect, it } from 'vitest';
import type { VehicleStatus } from '@riviamigo/types';
import { resolveGearGuardCableCapability } from '@riviamigo/types';
import { summarizeDiagnostics } from '../features/health/healthDiagnostics';

const status = (overrides: Partial<VehicleStatus> = {}) =>
  ({
    brake_fluid_low: false,
    wiper_fluid_low: false,
    service_mode: false,
    alarm_active: false,
    gear_guard_locked: false,
    charge_port_open: false,
    charger_derate_active: false,
    defrost_active: false,
    cabin_precon_status: 'undefined',
    ...overrides,
  }) as VehicleStatus;

const row = (result: ReturnType<typeof summarizeDiagnostics>, label: string) =>
  result.rows.find((candidate) => candidate.label === label)!;

describe('Health diagnostics', () => {
  it('knows which models have the Gear Guard cable port', () => {
    expect(resolveGearGuardCableCapability('R1T')).toBe(true);
    expect(resolveGearGuardCableCapability('2023 R1S')).toBe(false);
    expect(resolveGearGuardCableCapability('R2')).toBe(false);
    expect(resolveGearGuardCableCapability(null)).toBeNull();
  });

  it('marks the cable not applicable on an R1S and leaves it out of the badge', () => {
    const result = summarizeDiagnostics(status(), 'R1S');
    expect(row(result, 'Gear Guard Cable').state).toMatchObject({ label: 'N/A', notApplicable: true, lastUpdatedLabel: 'No cable port on this model' });
    expect(row(result, 'Gear Guard Cable').hint).toContain('no cable port');
    expect(result.overall).toMatchObject({ label: 'All clear', causes: [] });
  });

  it('keeps the unlocked cable as a Check on an R1T and says why', () => {
    const result = summarizeDiagnostics(status(), 'R1T');
    expect(row(result, 'Gear Guard Cable').state.label).toBe('Unlocked');
    expect(result.overall).toMatchObject({ label: 'Check', causes: ['Gear Guard Cable: Unlocked'] });
  });

  it('keeps the current behaviour for an unknown model', () => {
    expect(summarizeDiagnostics(status(), null).overall.label).toBe('Check');
  });

  it('lists every row behind an Attention or Check badge', () => {
    const result = summarizeDiagnostics(status({ brake_fluid_low: true, gear_guard_locked: true }), 'R1T');
    expect(result.overall).toMatchObject({ label: 'Check', causes: ['Brake Fluid: Warning'] });
  });

  it('shows an idle precondition as Idle', () => {
    expect(row(summarizeDiagnostics(status(), 'R1S'), 'Cabin Precondition').state.label).toBe('Idle');
    expect(
      row(summarizeDiagnostics(status({ cabin_precon_status: 'active' }), 'R1S'), 'Cabin Precondition').state.label
    ).toBe('Active');
  });
});
