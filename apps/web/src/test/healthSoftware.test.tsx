import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { VehicleHealth, VehicleHealthOtaState } from '@riviamigo/types';
import { SoftwareCard } from '../features/health/SoftwareCard';
import {
  buildSoftwareSummary,
  mergeSoftwareHistory,
  softwareActions,
  softwareFacts,
} from '../features/health/softwareSummary';

const NOW = Date.parse('2026-12-16T12:00:00Z');

const ota = (overrides: Partial<VehicleHealthOtaState> = {}): VehicleHealthOtaState => ({
  source_at: '2026-12-16T11:59:00Z',
  status: 'idle',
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
  current_version: '2026.10.2',
  current_git_hash: null,
  available_version: null,
  available_git_hash: null,
  ...overrides,
});

function health(overrides: {
  latest?: Partial<NonNullable<VehicleHealth['latest']>>;
  ota?: VehicleHealthOtaState | null;
  history?: VehicleHealth['software_history'];
} = {}): VehicleHealth {
  return {
    current_software_version: overrides.history?.find((entry) => !entry.observed_until)?.version ?? '2026.10.2',
    ota_release_notes_url: 'https://example.com/notes',
    software_history: overrides.history ?? [
      { version: '2026.10.2', installed_at: '2026-11-10T00:00:00Z', observed_until: null, git_hash: null },
    ],
    latest: {
      ts: '2026-12-16T11:00:00Z',
      twelve_volt_health: null,
      hv_thermal_event: null,
      ota_current_version: '2026.10.2',
      ota_available_version: null,
      ota_status: 'idle',
      ota_current_status: null,
      is_online: true,
      ...overrides.latest,
    },
    extended_telemetry: { ota: overrides.ota ?? null },
  } as unknown as VehicleHealth;
}

const labels = (facts: ReturnType<typeof softwareFacts>) => facts.map((fact) => fact.label);

describe('software summary', () => {
  it('is up to date with only the version rows when nothing is pending', () => {
    const summary = buildSoftwareSummary(health(), NOW);
    expect(summary.state).toEqual({ label: 'Up to date', variant: 'success' });
    expect(summary.pending).toBe(false);
    expect(labels(softwareFacts(summary))).toEqual(['Installed', 'Available', 'Update']);
    expect(softwareActions(summary)).toEqual([]);
  });

  it('shows the download percent while downloading', () => {
    const summary = buildSoftwareSummary(
      health({
        latest: { ota_available_version: '2026.12.0' },
        ota: ota({ status: 'downloading', download_progress: 42, available_version: '2026.12.0', deployment_intent: 'bug_fix' }),
      }),
      NOW,
    );
    expect(summary.state).toEqual({ label: 'Downloading 42%', variant: 'info' });
    expect(summary.progress).toEqual({ kind: 'download', percent: 42 });
    const facts = softwareFacts(summary);
    expect(facts).toContainEqual({ label: 'Update', value: 'Downloading · 42%', tone: 'info' });
    expect(facts).toContainEqual({ label: 'Available', value: '2026.12.0', tone: 'info' });
    expect(facts).toContainEqual({ label: 'Update type', value: 'Bug fix' });
  });

  it('shows the schedule, duration, blockers and countdown only when reported', () => {
    const scheduled = buildSoftwareSummary(
      health({
        latest: { ota_available_version: '2026.12.0', ota_install_duration_min: 25 },
        ota: ota({
          status: 'scheduled_to_install',
          install_time_of_day_min: 120,
          pending_reasons: ['not_parked', 'unplugged'],
          available_version: '2026.12.0',
          // Rivian's raw install time is never shown.
        }),
      }),
      NOW,
    );
    const facts = softwareFacts(scheduled);
    expect(facts).toContainEqual({ label: 'Scheduled for', value: '2:00 AM' });
    expect(facts).toContainEqual({ label: 'Install takes', value: 'About 25 min' });
    expect(labels(facts)).not.toContain('Starts in');
    expect(scheduled.blockers).toBe('Waiting for: park the vehicle, plug in');

    const countdown = buildSoftwareSummary(
      health({ ota: ota({ status: 'install_countdown', time_remaining_s: 270, available_version: '2026.12.0' }) }),
      NOW,
    );
    expect(softwareFacts(countdown)).toContainEqual({ label: 'Starts in', value: '4 min 30 s', tone: 'info' });

    // The same countdown seconds outside install_countdown are ignored.
    const idle = buildSoftwareSummary(health({ ota: ota({ time_remaining_s: 270, install_time_of_day_min: 120 }) }), NOW);
    expect(labels(softwareFacts(idle))).toEqual(['Installed', 'Available', 'Update']);
  });

  it('reports a same-version rebuild with its short hash', () => {
    const summary = buildSoftwareSummary(
      health({
        latest: {
          ota_available_version: '2026.10.2',
          ota_current_version_git_hash: 'ffffffff00',
          ota_available_version_git_hash: '0a1b2c3d4e',
        },
      }),
      NOW,
    );
    expect(summary.update?.label).toBe('2026.10.2 (0a1b2c3)');
    expect(summary.currentLabel).toBe('2026.10.2 (fffffff)');
    expect(summary.state.label).toBe('Update available');
  });

  it('adds the failed install step', () => {
    const summary = buildSoftwareSummary(health({ ota: ota({ last_install_result: 'install_failed' }) }), NOW);
    expect(softwareFacts(summary)).toContainEqual({ label: 'Last update', value: 'Last update failed to install', tone: 'danger' });
    expect(softwareActions(summary).join(' ')).toMatch(/Rivian Service/);
  });

  it('keeps re-shipped builds apart in the history and fills in a missing hash', () => {
    const merged = mergeSoftwareHistory([
      { version: '2026.12.0', installed_at: '2026-12-10T00:00:00Z', observed_until: null, git_hash: 'bbbbbbb1' },
      { version: '2026.12.0', installed_at: '2026-12-01T00:00:00Z', observed_until: '2026-12-10T00:00:00Z', git_hash: 'aaaaaaa1' },
      { version: '2026.12.0', installed_at: '2026-11-28T00:00:00Z', observed_until: '2026-12-01T00:00:00Z', git_hash: null },
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[1]).toMatchObject({ git_hash: 'aaaaaaa1', installed_at: '2026-11-28T00:00:00Z' });
  });
});

describe('Software card', () => {
  const longHistory = Array.from({ length: 7 }, (_, index) => ({
    version: `2026.${String(12 - index).padStart(2, '0')}.0`,
    installed_at: new Date(Date.parse('2026-12-01T00:00:00Z') - index * 30 * 86_400_000).toISOString(),
    observed_until: index === 0 ? null : new Date(Date.parse('2026-12-01T00:00:00Z') - (index - 1) * 30 * 86_400_000).toISOString(),
    git_hash: index % 2 === 0 ? `abcdef${index}0123` : null,
  }));

  it('shows the installed build, its hash, and the release notes', () => {
    const summary = buildSoftwareSummary(health({ latest: { ota_current_version_git_hash: '9f8e7d6c5b' } }), NOW);
    render(<SoftwareCard summary={summary} releaseNotesUrl="https://example.com/notes" isLoading={false} />);
    const installed = screen.getByRole('region', { name: 'Installed software' });
    expect(within(installed).getByText('2026.10.2')).toBeInTheDocument();
    expect(within(installed).getByText('9f8e7d6')).toBeInTheDocument();
    expect(within(installed).getByText(/Seen since/)).toBeInTheDocument();
    expect(screen.getByText('Up to date')).toBeInTheDocument();
    expect(within(installed).getByRole('link', { name: 'Release notes' })).toHaveAttribute('href', 'https://example.com/notes');
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    // Nothing waiting: no update block; the badge already says Up to date.
    expect(screen.queryByTestId('software-update')).not.toBeInTheDocument();
  });

  it('says nothing about a successful last install', () => {
    const summary = buildSoftwareSummary(health({ latest: { ota_current_status: 'Install_Success' } }), NOW);
    render(<SoftwareCard summary={summary} releaseNotesUrl={null} isLoading={false} />);
    expect(screen.queryByText(/Last (install|update)/)).not.toBeInTheDocument();
  });

  it('puts the last install result in the installed block when nothing is waiting', () => {
    const summary = buildSoftwareSummary(health({ latest: { ota_current_status: 'install_failed' } }), NOW);
    render(<SoftwareCard summary={summary} releaseNotesUrl={null} isLoading={false} />);
    const installed = screen.getByRole('region', { name: 'Installed software' });
    expect(within(installed).getByText('Last update failed to install')).toHaveClass('text-status-danger');
    expect(screen.queryByTestId('software-update')).not.toBeInTheDocument();
  });

  it('shows an update in progress with its percent, intent, schedule, and blockers', () => {
    const summary = buildSoftwareSummary(
      health({
        latest: { ota_available_version: '2026.12.0', ota_install_duration_min: 25 },
        ota: ota({
          status: 'downloading',
          download_progress: 42,
          deployment_intent: 'security_update',
          install_time_of_day_min: 120,
          pending_reasons: ['not_parked'],
          available_version: '2026.12.0',
          available_git_hash: '0a1b2c3d4e',
        }),
      }),
      NOW,
    );
    render(<SoftwareCard summary={summary} releaseNotesUrl={null} isLoading={false} />);
    const update = screen.getByTestId('software-update');
    expect(within(update).getByText('2026.12.0')).toBeInTheDocument();
    expect(within(update).getByText('0a1b2c3')).toBeInTheDocument();
    expect(within(update).getByText('Security update')).toBeInTheDocument();
    expect(within(update).getByRole('progressbar', { name: 'Downloading' })).toHaveAttribute('aria-valuenow', '42');
    expect(within(update).getByText('42%')).toBeInTheDocument();
    // One compact line under the bar, not a grid of chips. A time of day
    // while downloading is not a schedule, so it is not shown.
    const details = within(update).getByTestId('software-details');
    expect(details).toHaveTextContent('Install takes about 25 min');
    expect(details).not.toHaveTextContent('Scheduled for');
    expect(within(update).getByText('Waiting for: park the vehicle')).toBeInTheDocument();
    expect(screen.getByText('Downloading 42%')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Release notes' })).not.toBeInTheDocument();
  });

  it('lists the history newest first with hashes and durations, collapsed after four builds', () => {
    const summary = buildSoftwareSummary(health({ history: longHistory }), NOW);
    render(<SoftwareCard summary={summary} releaseNotesUrl={null} isLoading={false} />);
    const history = screen.getByTestId('software-history');
    expect(within(history).getAllByTestId('software-history-entry')).toHaveLength(4);
    const first = within(history).getAllByTestId('software-history-entry')[0]!;
    expect(within(first).getByText('2026.12.0')).toBeInTheDocument();
    expect(within(first).getByText('abcdef0')).toBeInTheDocument();
    expect(within(first).getByText('now')).toBeInTheDocument();
    expect(within(first).getByText('· 2 weeks')).toBeInTheDocument();
    expect(within(history).getByText('7 builds')).toBeInTheDocument();

    const toggle = within(history).getByRole('button', { name: 'Show all 7 builds' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(within(history).getAllByTestId('software-history-entry')).toHaveLength(7);
    expect(within(history).getByRole('button', { name: 'Show fewer' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('says so when there is no history', () => {
    const summary = buildSoftwareSummary(health({ history: [] }), NOW);
    render(<SoftwareCard summary={summary} releaseNotesUrl={null} isLoading={false} />);
    expect(screen.getByText('No software version history yet.')).toBeInTheDocument();
  });
});
