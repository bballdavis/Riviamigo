import { describe, expect, it } from 'vitest';
import type { TireWheel } from '@riviamigo/ui/lib/vehicleTires';
import {
  explainCollectorTile,
  formatAge,
  explainThermalTile,
  explainTires,
  explainTwelveVoltTile,
  HEALTH_TILE_TARGETS,
} from '../features/health/healthTileReasons';

const wheels = (psis: Array<number | null>, overrides: Partial<TireWheel>[] = []): TireWheel[] =>
  (['fl', 'fr', 'rl', 'rr'] as const).map((position, index) => ({
    position,
    label: ['Front Left', 'Front Right', 'Rear Left', 'Rear Right'][index]!,
    psi: psis[index] ?? null,
    status: 'normal',
    valid: true,
    ...overrides[index],
  }));

describe('health tile reasons', () => {
  it('points each tile at the card that holds its details', () => {
    expect(Object.values(HEALTH_TILE_TARGETS).map((target) => target.label)).toEqual([
      'Signal Freshness',
      '12V Battery',
      'HV Thermal Activity',
      'Tire Pressure',
    ]);
  });

  describe('tires', () => {
    it('compares the range as shown, and shows a decimal only where asked', () => {
      const uneven = wheels([42.06, 41.7, 42.42, 42.06]);
      expect(explainTires(uneven, 48, 'Check', false).reasons[0]).toBe(
        'All four tires are below the 48 psi target (42 psi).'
      );
      const precise = explainTires(uneven, 48, 'Check', false, null, 1);
      expect(precise.reasons[0]).toBe(
        'All four tires are below the 48 psi target (41.7 psi to 42.4 psi).'
      );
      expect(precise.findings[0]?.line).toBe('Front Left: 42.1 psi, 5.9 psi below target');
      expect(precise.findings[0]?.badge).toBe('5.9 psi low');
      expect(precise.targetLabel).toBe('48 psi');
    });

    it('says all four tires are below the target, with the readings', () => {
      const result = explainTires(wheels([43, 43, 43, 43]), 48, 'Check', false);
      expect(result.reasons).toEqual(['All four tires are below the 48 psi target (43 psi).']);
      expect(result.targetLabel).toBe('48 psi');
      expect(result.findings.map((finding) => finding.line)).toEqual([
        'Front Left: 43 psi, 5 psi below target',
        'Front Right: 43 psi, 5 psi below target',
        'Rear Left: 43 psi, 5 psi below target',
        'Rear Right: 43 psi, 5 psi below target',
      ]);
      expect(result.meaning).toContain('48 psi target');
    });

    it('gives a range when the low tires differ', () => {
      const result = explainTires(wheels([43, 44, 42, 45]), 48, 'Check', false);
      expect(result.reasons).toEqual(['All four tires are below the 48 psi target (42 psi to 45 psi).']);
    });

    it('names only the tires that are off', () => {
      const result = explainTires(wheels([48, 41, 49, 47]), 48, 'Check', false);
      expect(result.reasons).toEqual(['Front Right: 41 psi, 7 psi below target.']);
      expect(result.findings.map((finding) => finding.position)).toEqual(['fr']);
    });

    it('treats a tire within 2 psi of the target as fine', () => {
      const result = explainTires(wheels([46, 47, 48, 52]), 48, 'Normal', true);
      expect(result).toMatchObject({ isNormal: true, reasons: [], findings: [] });
    });

    it('explains an invalid sensor', () => {
      const result = explainTires(wheels([48, 48, 48, null], [{}, {}, {}, { valid: false }]), 48, 'Unavailable', false);
      expect(result.reasons).toEqual(['Rear Right: sensor is reporting invalid data.']);
      expect(result.findings[0]?.badge).toBe('Check sensor');
    });

    it('explains a tire that has only a status', () => {
      const result = explainTires(wheels([48, 48, 48, null], [{}, {}, {}, { status: 'low' }]), 48, 'Check', false);
      expect(result.reasons).toEqual(['Rear Right reports "Low".']);
      expect(result.findings[0]?.badge).toBe('Check tire');
    });

    it('explains missing and partial readings', () => {
      expect(explainTires(wheels([null, null, null, null]), 48, 'Unavailable', false).reasons).toEqual([
        'Riviamigo has not stored tire pressure readings yet.',
      ]);
      expect(explainTires(wheels([48, 48, null, null]), 48, 'Partial', false).reasons).toEqual([
        'Only 2 of 4 tires have a reading, so the rest cannot be compared with the target.',
      ]);
    });
  });

  describe('collector', () => {
    const runtime = (overrides = {}) => ({
      worker_health: 'connected',
      worker_health_msg: null,
      auth_state: 'authorized',
      auth_reason_code: null,
      ...overrides,
    });

    it('has no reasons when connected', () => {
      expect(explainCollectorTile({ label: 'Connected', variant: 'success' }, runtime(), null)).toMatchObject({
        isNormal: true,
        reasons: [],
      });
    });

    it('reports the collector status, sign-in state, and stale events', () => {
      const result = explainCollectorTile(
        { label: 'Needs Reauth', variant: 'danger' },
        runtime({ worker_health: 'auth_error', worker_health_msg: 'Token expired', auth_state: 'needs_reauth', auth_reason_code: 'token_expired' }),
        { label: 'Stale', variant: 'warning' }
      );
      expect(result.reasons).toEqual([
        'The collector reports "Auth Error": Token expired',
        'Rivian sign-in is "Needs Reauth" (Token Expired).',
        'The last vehicle event is stale.',
      ]);
    });

    it('says so when the collector has not reported', () => {
      expect(explainCollectorTile({ label: 'Unknown', variant: 'default' }, null, null).reasons).toEqual([
        'The collector has not reported a status yet.',
      ]);
    });
  });

  it('explains 12V and thermal states', () => {
    expect(explainTwelveVoltTile({ label: 'Normal', variant: 'success' }, 'NORMAL_OPERATION').reasons).toEqual([]);
    expect(explainTwelveVoltTile({ label: 'Low', variant: 'warning' }, 'low').reasons[0]).toMatch(
      /flagged its 12V battery/
    );
    expect(explainTwelveVoltTile({ label: 'Not reported', variant: 'default' }, null).reasons).toEqual([
      'Rivian has not reported 12V battery health yet.',
    ]);
    expect(explainThermalTile({ label: 'No event', variant: 'success' }, 'off', 0).reasons).toEqual([]);
    expect(explainThermalTile({ label: 'Cooling', variant: 'warning' }, 'cooling', 1).reasons).toEqual([
      'Rivian is reporting a thermal event on the high-voltage battery: "Cooling".',
    ]);
    const thermal = explainThermalTile({ label: 'Cooling', variant: 'warning' }, 'cooling', 1);
    expect(thermal.facts).toContainEqual({ label: 'Events, last 30 days', value: '1', tone: 'warning' });
    expect(thermal.actions.join(' ')).toMatch(/Rivian Roadside/);
  });


  it('gives practical next steps only when a tile needs a look', () => {
    expect(explainTwelveVoltTile({ label: 'Normal', variant: 'success' }, 'normal').actions).toEqual([]);
    expect(explainTwelveVoltTile({ label: 'Low', variant: 'warning' }, 'low').actions.join(' ')).toMatch(
      /Rivian Service/
    );
    const collector = explainCollectorTile(
      { label: 'Auth Error', variant: 'danger' },
      { worker_health: 'auth_error', worker_health_msg: null, auth_state: 'needs_reauth', auth_reason_code: null },
      null
    );
    expect(collector.actions).toContain('Sign in to Rivian again from Settings > Vehicles.');
    expect(collector.facts).toContainEqual({ label: 'Rivian sign-in', value: 'Needs Reauth', tone: 'warning' });
  });

  it('formats ages for the update footer', () => {
    const now = Date.parse('2026-12-15T12:00:00Z');
    expect(formatAge(null, now)).toBeNull();
    expect(formatAge('2026-12-15T11:59:50Z', now)).toBe('just now');
    expect(formatAge('2026-12-15T11:48:00Z', now)).toBe('12 min ago');
    expect(formatAge('2026-12-15T09:00:00Z', now)).toBe('3 h ago');
    expect(formatAge('2026-12-12T12:00:00Z', now)).toBe('3 days ago');
  });
});
