import { describe, expect, it } from 'vitest';
import {
  readThermal,
  readTwelveVolt,
  readUpdateStage,
  softwareActions,
  softwareFacts,
  twelveVoltActions,
} from '../features/health/healthSignalGuide';

describe('health signal guide', () => {
  it('reads the 12V values Rivian sends', () => {
    expect(readTwelveVolt('NORMAL_OPERATION')).toMatchObject({ label: 'Normal', variant: 'success' });
    expect(readTwelveVolt('normal')).toMatchObject({ label: 'Normal', variant: 'success' });
    expect(readTwelveVolt(null)).toMatchObject({ label: 'Not reported', variant: 'default' });
    const flagged = readTwelveVolt('LOW_VOLTAGE');
    expect(flagged).toMatchObject({ label: 'Low Voltage', variant: 'warning' });
    expect(twelveVoltActions(flagged).join(' ')).toMatch(/Rivian Service/);
    expect(readTwelveVolt('FAULT').variant).toBe('danger');
  });

  it('treats off, none, and undefined as no thermal event', () => {
    for (const value of ['off', 'none', 'undefined', 'OFF']) {
      expect(readThermal(value)).toMatchObject({ label: 'No event', variant: 'success' });
    }
    expect(readThermal('overheat')).toMatchObject({ label: 'Overheat', variant: 'warning' });
  });

  it('names every update stage vehicles have been seen to send', () => {
    expect(readUpdateStage('Idle')?.label).toBe('No update in progress');
    expect(readUpdateStage('Ready_To_Download')?.label).toBe('Ready to download');
    expect(readUpdateStage('Scheduled_To_Install')?.label).toBe('Scheduled to install');
    expect(readUpdateStage('Connection_Lost')).toMatchObject({ variant: 'warning' });
    expect(readUpdateStage('Install_Success')).toMatchObject({ label: 'Installed', variant: 'success' });
    expect(readUpdateStage('Something_New')?.label).toBe('Something New');
    expect(readUpdateStage(null)).toBeNull();
  });

  it('builds the software facts and next steps', () => {
    const facts = softwareFacts({
      currentVersion: '2026.18.0',
      availableVersion: '2026.20.1',
      otaStatus: 'Ready_To_Download',
      otaCurrentStatus: 'Install_Success',
    });
    expect(facts).toContainEqual({ label: 'Available', value: '2026.20.1', tone: 'info' });
    expect(facts).toContainEqual({ label: 'Last install', value: 'Installed', tone: 'success' });
    expect(softwareActions('Ready_To_Download', 'Install_Success')[0]).toMatch(/Start the download/);
    expect(softwareActions('Idle', 'Install_Success')).toEqual([]);
  });
});
