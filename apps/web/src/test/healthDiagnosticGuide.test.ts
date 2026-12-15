import { describe, expect, it } from 'vitest';
import { diagnosticGuidance } from '../features/health/healthDiagnosticGuide';

describe('diagnostic guidance', () => {
  it('explains what to do when a row needs a look', () => {
    const port = diagnosticGuidance('charge_port', 'warning');
    expect(port.now).toBe('The charge port door is open.');
    expect(port.actions.join(' ')).toMatch(/Close it/);
    const brakes = diagnosticGuidance('brake_fluid', 'danger');
    expect(brakes.actions.join(' ')).toMatch(/Rivian Service/);
  });

  it('describes an active but harmless state without alarming', () => {
    const defrost = diagnosticGuidance('defrost', 'info');
    expect(defrost.now).toMatch(/Defrost is running/);
    expect(defrost.actions).toEqual([]);
  });

  it('confirms a normal reading and has nothing to do', () => {
    const wiper = diagnosticGuidance('wiper_fluid', 'success');
    expect(wiper.now).toBe('There is enough washer fluid.');
    expect(wiper.actions).toEqual([]);
  });

  it('only gives the meaning when there is no reading', () => {
    const alarm = diagnosticGuidance('alarm', 'default');
    expect(alarm.now).toBeNull();
    expect(alarm.actions).toEqual([]);
    expect(alarm.meaning).toMatch(/security alarm/);
  });
});
