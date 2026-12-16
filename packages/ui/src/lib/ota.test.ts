import { describe, expect, it } from 'vitest';
import type { VehicleHealthOtaState } from '@riviamigo/types';
import {
  formatOtaIntent,
  formatOtaMinutes,
  formatOtaPendingReasons,
  formatOtaSeconds,
  formatOtaStageWithProgress,
  formatOtaTimeOfDay,
  otaStageProgress,
  readOtaLastInstall,
  readOtaStage,
  resolveAvailableUpdate,
  resolveOtaState,
  shortGitHash,
} from './ota';

const latest = (overrides: Record<string, unknown> = {}) => ({
  ts: '2026-12-16T10:00:00Z',
  ota_current_version: '2026.12.0',
  ota_available_version: null,
  ota_status: 'idle',
  ota_current_status: null,
  ...overrides,
});

const parallax = (overrides: Partial<VehicleHealthOtaState> = {}): VehicleHealthOtaState => ({
  source_at: '2026-12-16T10:05:00Z',
  status: null,
  update_in_progress: false,
  download_progress: null,
  install_progress: null,
  time_remaining_s: null,
  install_duration_min: null,
  install_time_of_day_min: null,
  install_ready: null,
  last_install_result: null,
  deployment_intent: null,
  pending_reasons: [],
  current_version: null,
  current_git_hash: null,
  available_version: null,
  available_git_hash: null,
  ...overrides,
});

describe('resolveOtaState', () => {
  it('takes each fact from the newer source', () => {
    const state = resolveOtaState(
      latest({ ota_status: 'Ready_To_Download', ota_download_progress: 5 }),
      parallax({ status: 'downloading', download_progress: 42 }),
    );
    expect(state.status).toBe('downloading');
    expect(state.downloadProgress).toBe(42);
  });

  it('prefers GraphQL when its reading is newer', () => {
    const state = resolveOtaState(
      latest({ ts: '2026-12-16T11:00:00Z', ota_status: 'installing', ota_install_progress: 70 }),
      parallax({ status: 'downloading', download_progress: 100, install_progress: 10 }),
    );
    expect(state.status).toBe('installing');
    expect(state.installProgress).toBe(70);
    // A fact only the older source has still counts.
    expect(state.downloadProgress).toBe(100);
  });

  it('treats a fact the newer source left out as unknown, not cleared', () => {
    const state = resolveOtaState(
      latest({ ota_install_duration_min: 25, ota_current_version_git_hash: 'abcdef0123' }),
      parallax({ install_duration_min: null, current_git_hash: null }),
    );
    expect(state.installDurationMin).toBe(25);
    expect(state.currentGitHash).toBe('abcdef0123');
  });

  it('carries the Parallax-only facts and reads either install-ready form', () => {
    const state = resolveOtaState(
      latest({ ota_install_ready: 'ota_not_available' }),
      parallax({
        install_time_of_day_min: 120,
        time_remaining_s: 90,
        deployment_intent: 'bug_fix',
        pending_reasons: ['not_parked'],
        last_install_result: 'install_success',
      }),
    );
    expect(state.installTimeOfDayMin).toBe(120);
    expect(state.timeRemainingS).toBe(90);
    expect(state.deploymentIntent).toBe('bug_fix');
    expect(state.pendingReasons).toEqual(['not_parked']);
    expect(state.lastInstallResult).toBe('install_success');
    expect(state.installReady).toBe(false);
    expect(resolveOtaState(latest({ ota_install_ready: 'ota_available' }), null).installReady).toBe(true);
  });

  it('works with either source missing', () => {
    expect(resolveOtaState(null, null)).toMatchObject({ status: null, pendingReasons: [], updateInProgress: null });
    expect(resolveOtaState(null, parallax({ status: 'installing' })).status).toBe('installing');
    expect(resolveOtaState(latest({ ota_status: 'downloading' }), null).status).toBe('downloading');
  });
});

describe('resolveAvailableUpdate', () => {
  it('reports a different version as available', () => {
    expect(resolveAvailableUpdate({ currentVersion: '2026.10.2', availableVersion: '2026.12.0' })).toMatchObject({
      version: '2026.12.0',
      label: '2026.12.0',
      sameVersionRebuild: false,
    });
  });

  it('reports a same-version build with a different known hash, labelled with the short hash', () => {
    expect(
      resolveAvailableUpdate({
        currentVersion: '2026.12.0',
        currentGitHash: 'ffffffffffff',
        availableVersion: '2026.12.0',
        availableGitHash: '0a1b2c3d4e5f',
      }),
    ).toMatchObject({ label: '2026.12.0 (0a1b2c3)', sameVersionRebuild: true });
  });

  it('ignores the same version when a hash is unknown or the hashes match', () => {
    const base = { currentVersion: '2026.12.0', availableVersion: '2026.12.0' };
    expect(resolveAvailableUpdate(base)).toBeNull();
    expect(resolveAvailableUpdate({ ...base, currentGitHash: 'abc1234' })).toBeNull();
    expect(resolveAvailableUpdate({ ...base, availableGitHash: 'abc1234' })).toBeNull();
    expect(resolveAvailableUpdate({ ...base, currentGitHash: 'ABC1234', availableGitHash: 'abc1234' })).toBeNull();
  });

  it('ignores the no-update sentinel and empty values', () => {
    expect(resolveAvailableUpdate({ currentVersion: '2026.12.0', availableVersion: '0.0.0' })).toBeNull();
    expect(resolveAvailableUpdate({ currentVersion: '2026.12.0', availableVersion: '  ' })).toBeNull();
    expect(resolveAvailableUpdate({ currentVersion: '2026.12.0', availableVersion: null })).toBeNull();
  });
});

describe('OTA wording', () => {
  it('names the stages, including the Parallax ones', () => {
    expect(readOtaStage('Ready_To_Download')?.label).toBe('Ready to download');
    expect(readOtaStage('ready_to_install')?.label).toBe('Downloaded, ready to install');
    expect(readOtaStage('download_failed')?.tone).toBe('danger');
    expect(readOtaStage('fault')?.tone).toBe('danger');
    expect(readOtaStage('Brand_New')?.label).toBe('Brand New');
  });

  it('shows the percent only while downloading or installing', () => {
    expect(formatOtaStageWithProgress('downloading', 42, null)).toBe('Downloading · 42%');
    expect(formatOtaStageWithProgress('Installing', 10, 63.4)).toBe('Installing · 63%');
    expect(formatOtaStageWithProgress('downloading', null, null)).toBe('Downloading');
    expect(formatOtaStageWithProgress('scheduled_to_install', 100, null)).toBe('Scheduled to install');
    expect(otaStageProgress('installing', 100, 140)).toEqual({ kind: 'install', percent: 100 });
    expect(otaStageProgress('idle', 50, 50)).toBeNull();
  });

  it('formats the schedule, durations, intent, blockers and last result', () => {
    expect(formatOtaTimeOfDay(120, 'en-US')).toBe('2:00 AM');
    expect(formatOtaTimeOfDay(13 * 60 + 5, 'en-US')).toBe('1:05 PM');
    expect(formatOtaTimeOfDay(null)).toBeNull();
    expect(formatOtaMinutes(25)).toBe('25 min');
    expect(formatOtaMinutes(70)).toBe('1 h 10 min');
    expect(formatOtaMinutes(0)).toBeNull();
    expect(formatOtaSeconds(45)).toBe('45 s');
    expect(formatOtaSeconds(270)).toBe('4 min 30 s');
    expect(formatOtaIntent('security_update')).toBe('Security update');
    expect(formatOtaIntent('feature_addition')).toBe('New features');
    expect(formatOtaIntent('something_else')).toBe('Something else');
    expect(formatOtaPendingReasons(['not_parked', 'unplugged'])).toBe('Waiting for: park the vehicle, plug in');
    expect(formatOtaPendingReasons(['mystery_reason'])).toBe('Waiting for: mystery reason');
    expect(formatOtaPendingReasons([])).toBeNull();
    expect(readOtaLastInstall('install_unable_to_start')?.label).toBe("Last update couldn't start installing");
    expect(readOtaLastInstall('idle')).toBeNull();
    expect(shortGitHash(' 0a1b2c3d4e ')).toBe('0a1b2c3');
  });
});

describe('review fixes', () => {
  it('reads the TitleCase stages Rivian actually sends over GraphQL', () => {
    // Values seen in stored telemetry: Idle, Ready_To_Download, Downloading,
    // Install_Countdown, Installing, Install_Success.
    expect(readOtaStage('Ready_To_Download')?.label).toBe(readOtaStage('ready_to_download')?.label);
    expect(otaStageProgress('Downloading', 42, null)).toEqual({ kind: 'download', percent: 42 });
    expect(otaStageProgress('Installing', null, 70)).toEqual({ kind: 'install', percent: 70 });
    expect(formatOtaStageWithProgress('Downloading', 42, null)).toContain('42%');
  });

  it('says nothing about a successful last install, and words a failure plainly', () => {
    expect(readOtaLastInstall('Install_Success')).toBeNull();
    expect(readOtaLastInstall('install_failed')?.label).toBe('Last update failed to install');
    expect(readOtaLastInstall('Install_Unable_To_Start')?.label).toBe("Last update couldn't start installing");
  });

  it('compares hashes of different lengths on the shorter one', () => {
    expect(resolveAvailableUpdate({ currentVersion: '2026.12.0', currentGitHash: '9f8e7d6c', availableVersion: '2026.12.0', availableGitHash: '9f8e7d6c5b4a' })).toBeNull();
    expect(resolveAvailableUpdate({ currentVersion: '2026.12.0', currentGitHash: '9f8e7d6c', availableVersion: '2026.12.0', availableGitHash: '0a1b2c3d4e5f' })).not.toBeNull();
  });

  it('uses the OTA timestamp, not the newest frame of any kind', () => {
    // A battery frame moved ts past the Parallax reading; the OTA fields are older.
    const state = resolveOtaState(
      latest({ ts: '2026-12-16T11:00:00Z', ota_ts: '2026-12-16T09:00:00Z', ota_status: 'Idle' }),
      parallax({ source_at: '2026-12-16T10:05:00Z', status: 'downloading', download_progress: 42 }),
    );
    expect(state.status).toBe('downloading');
  });

  it('lets Parallax lead while it says an update is in flight', () => {
    const state = resolveOtaState(
      latest({ ts: '2026-12-16T11:00:00Z', ota_ts: '2026-12-16T11:00:00Z', ota_status: 'Downloading', ota_download_progress: 100 }),
      parallax({ source_at: '2026-12-16T10:55:00Z', update_in_progress: true, status: 'installing', install_progress: 30 }),
    );
    expect(state.status).toBe('installing');
    expect(state.installProgress).toBe(30);
  });

  it('stops letting a stale in-flight Parallax reading lead', () => {
    const state = resolveOtaState(
      latest({ ts: '2026-12-16T11:00:00Z', ota_ts: '2026-12-16T11:00:00Z', ota_status: 'Idle' }),
      parallax({ source_at: '2026-12-16T10:05:00Z', update_in_progress: true, status: 'downloading', download_progress: 40 }),
    );
    expect(state.status).toBe('Idle');
  });
});
