import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { VehicleHealth } from '@riviamigo/types';
import { InfoCard } from '@riviamigo/ui/primitives';
import { HealthInfoCard, type HealthInfo } from '../features/health/HealthInfoCard';
import { acquisitionInfo, getFreshness, lastEventInfo, wifiSignalInfo } from '../features/health/healthConnection';

type Extended = VehicleHealth['extended_telemetry'];
const NOW = Date.now();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

function text(info: Omit<HealthInfo, 'title'>) {
  const { container, unmount } = render(<HealthInfoCard info={{ ...info, title: 'Title' }} />);
  const result = container.textContent ?? '';
  unmount();
  return result;
}

const wifi = (rssi: number | null, over: Partial<NonNullable<Extended['network']>> = {}) => text(wifiSignalInfo({
  source_at: ago(5), wifi_connected: true, wifi_rssi_dbm: rssi, wifi_link_speed_mbps: 100, wifi_frequency_mhz: 5200,
  wifi_channel_width_mhz: 80, cellular_access_technology: null, cellular_signal_dbm: null, ...over,
}, NOW));

describe('Wi-Fi signal', () => {
  it.each([
    [-55, 'Strong', 'large software downloads included', true],
    [-56, 'Good', 'downloads should run without trouble', true],
    [-67, 'Good', 'downloads should run without trouble', true],
    [-68, 'Fair', 'may be slow', false],
    [-75, 'Fair', 'may be slow', false],
    [-76, 'Weak', 'stall, or fail', false],
  ])('says what %i dBm means in practice', (rssi, label, meaning, healthy) => {
    const says = wifi(rssi);
    expect(says).toContain(`Title${rssi} dBm${label}`);
    expect(says).toContain(meaning);
    expect(says.includes('Nothing to do')).toBe(healthy);
    expect(says.includes('park closer to the router')).toBe(!healthy);
  });

  it('does not call an old, missing, or disconnected signal fine', () => {
    expect(wifi(-50, { source_at: ago(3 * 24 * 60) })).not.toContain('Nothing to do');
    expect(wifi(null)).toContain('no Wi-Fi signal reading');
    expect(wifi(-50, { wifi_connected: false })).toContain('The vehicle is not connected to Wi-Fi.');
    expect(text(wifiSignalInfo(null, NOW))).toContain("hasn't sent a network report yet");
  });
});

describe('Last vehicle event', () => {
  it.each([
    [14.9, 'Live', true], [15.1, 'Recent', true], [119, 'Recent', true], [121, 'Stale', false], [24 * 60 - 1, 'Stale', false], [24 * 60 + 1, 'Old', false],
  ])('%d minutes ago is %s', (minutes, label, healthy) => {
    const at = ago(minutes);
    const freshness = getFreshness(at, NOW);
    expect(freshness.label).toBe(label);
    const says = text(lastEventInfo(freshness, at, null));
    expect(says).toContain('a changed reading, or a check-in with nothing new');
    expect(says).toContain('Liveunder 15 minutes agoRecent15 minutes to 2 hoursStale2 to 24 hoursOld24 hours or more');
    expect(says.includes('Nothing to do')).toBe(healthy);
  });

  it('makes no claim before an event or the page has loaded', () => {
    expect(text(lastEventInfo(getFreshness(null), null, null))).not.toContain('Nothing to do');
    expect(text(lastEventInfo(getFreshness(ago(1)), ago(1), 'Still loading.'))).not.toContain('Nothing to do');
  });
});

describe('Acquisition', () => {
  const parallax = {
    status: 'connected', last_frame_at: ago(1), last_meaningful_frame_at: ago(1), last_vehicle_reported_at: ago(1),
    reconnect_count: 2, resubscribe_count: 1, decode_error_count: 0, empty_frame_count: 4, ambiguity_count: 0, last_error: null,
  };
  const extended = (status: string, over: Partial<typeof parallax> = {}) => ({
    collector: { status, running: true, connected_at: null, last_event_at: null, last_error: status === 'connected' ? null : 'socket closed', updated_at: ago(0) },
    parallax: { ...parallax, ...over },
  }) as unknown as Extended;

  it('answers first and keeps the diagnostics last', () => {
    const says = text(acquisitionInfo(extended('connected'), null));
    expect(says.indexOf('Connected. Riviamigo is listening')).toBeLessThan(says.indexOf('Nothing to do.'));
    expect(says.indexOf('Nothing to do.')).toBeLessThan(says.indexOf('2 reconnects'));
  });

  it.each(['starting', 'reconnecting', 'stale', 'disconnected', 'disabled', 'duplicate_owner', 'error', 'something_new'])('never says "Nothing to do" while %s', (status) => {
    expect(text(acquisitionInfo(extended(status), null))).not.toContain('Nothing to do');
  });

  it('nor before any data came through, or while loading', () => {
    expect(text(acquisitionInfo(extended('connected', { last_meaningful_frame_at: null as never }), null))).toContain('no data has come through yet');
    expect(text(acquisitionInfo(extended('connected', { last_meaningful_frame_at: null as never }), null))).not.toContain('Nothing to do');
    expect(text(acquisitionInfo(undefined, 'Still loading.'))).not.toContain('Nothing to do');
  });
});

it('InfoCard shows a value and a state together', () => {
  render(<InfoCard info={{ title: 'Wi-Fi signal', value: '-56 dBm', state: { label: 'Good', variant: 'success' } }} />);
  expect(screen.getByTestId('info-card-value')).toHaveTextContent('-56 dBm');
  expect(screen.getByText('Good')).toBeInTheDocument();
});
