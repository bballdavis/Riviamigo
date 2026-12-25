import type { VehicleHealth } from '@riviamigo/types';
import { formatAppDateTime } from '@riviamigo/ui/lib/dateTime';
import type { HealthInfo } from './HealthInfoCard';
import { formatAge, formatUpdated } from './healthTileReasons';
import type { HealthFact, HealthTileState } from './healthTypes';

/**
 * The Health page's right-hand panel in plain words: how strong the Wi-Fi is,
 * how fresh the vehicle's data is, and whether the extra data feed is up. Each
 * says first whether anything needs doing.
 */

type ExtendedTelemetry = VehicleHealth['extended_telemetry'];
type LineInfo = Omit<HealthInfo, 'title' | 'icon'>;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

// --- Wi-Fi signal ------------------------------------------------------------

interface WifiStrength extends HealthTileState {
  /** The weakest signal, in dBm, that still counts. */
  from: number;
  level: 1 | 2 | 3 | 4;
  range: string;
  meaning: string;
}

const WIFI_STRENGTHS: WifiStrength[] = [
  { label: 'Strong', variant: 'success', from: -55, level: 4, range: '-55 dBm or better', meaning: 'Strong enough for anything the vehicle does over Wi-Fi, large software downloads included.' },
  { label: 'Good', variant: 'success', from: -67, level: 3, range: '-67 to -56 dBm', meaning: 'Software downloads should run without trouble.' },
  { label: 'Fair', variant: 'info', from: -75, level: 2, range: '-75 to -68 dBm', meaning: 'It works, but a software download may be slow.' },
  { label: 'Weak', variant: 'warning', from: -Infinity, level: 1, range: 'below -75 dBm', meaning: 'A software download may be very slow, stall, or fail.' },
];

export function readWifiStrength(connected: boolean | null | undefined, rssi: number | null | undefined): WifiStrength | null {
  if (connected !== true || rssi == null) return null;
  return WIFI_STRENGTHS.find((strength) => rssi >= strength.from) ?? null;
}

export function wifiSignalInfo(network: ExtendedTelemetry['network'] | undefined, now = Date.now()): LineInfo {
  const strength = readWifiStrength(network?.wifi_connected, network?.wifi_rssi_dbm);
  if (!network || !strength) {
    return {
      state: { label: 'Unavailable', variant: 'default' },
      meaning: 'How well the vehicle hears the Wi-Fi network it is on.',
      reasons: [
        network?.wifi_connected === false
          ? 'The vehicle is not connected to Wi-Fi.'
          : !network ? "Rivian hasn't sent a network report yet." : "Rivian's latest network report has no Wi-Fi signal reading.",
      ],
      updated: formatUpdated(network?.source_at, now),
    };
  }
  const healthy = strength.level >= 3;
  // The vehicle may have moved since an old report.
  const old = !(now - Date.parse(network.source_at) < DAY_OLD);
  return {
    value: `${network.wifi_rssi_dbm} dBm`,
    state: { label: strength.label, variant: strength.variant },
    meaning: strength.meaning,
    facts: WIFI_STRENGTHS.map((entry): HealthFact => ({
      label: entry.label,
      value: entry.range,
      tone: entry === strength ? (entry.variant === 'info' ? 'info' : entry.variant) : 'default',
    })),
    actions: healthy ? [] : ['If an update is slow or fails, park closer to the router or bring the Wi-Fi closer.'],
    notes: old ? ['This report is more than a day old. The vehicle may be somewhere else by now.'] : [],
    allGood: healthy && !old ? 'Nothing to do.' : null,
    updated: formatUpdated(network.source_at, now),
  };
}

// --- Last vehicle event ------------------------------------------------------

const DAY_OLD = 24 * HOUR;

const FRESHNESS = [
  { label: 'Live', variant: 'success', under: 15 * MINUTE, range: 'under 15 minutes ago' },
  { label: 'Recent', variant: 'info', under: 2 * HOUR, range: '15 minutes to 2 hours' },
  { label: 'Stale', variant: 'warning', under: DAY_OLD, range: '2 to 24 hours' },
  { label: 'Old', variant: 'danger', under: Infinity, range: '24 hours or more' },
] as const;

export function getFreshness(ts: string | null, now = Date.now()): HealthTileState {
  if (!ts) return { label: 'No events', variant: 'default' };
  const ageMs = now - Date.parse(ts);
  if (!Number.isFinite(ageMs)) return { label: 'Unknown', variant: 'default' };
  const { label, variant } = FRESHNESS.find((entry) => ageMs < entry.under)!;
  return { label, variant };
}

/** Why the last vehicle event is missing or old; empty while events are arriving. */
export function explainFreshness(freshness: HealthTileState, at: string | null, loadProblem: string | null): string[] {
  if (loadProblem) return [loadProblem];
  if (!at) return ['No vehicle event has been stored yet.'];
  if (freshness.variant !== 'warning' && freshness.variant !== 'danger') return [];
  return [`The last vehicle event was ${formatAge(at) ?? 'some time ago'}.`];
}

export function lastEventInfo(freshness: HealthTileState, at: string | null, loadProblem: string | null): LineInfo {
  const known = !loadProblem && FRESHNESS.some((entry) => entry.label === freshness.label);
  const quiet = freshness.label === 'Stale' || freshness.label === 'Old';
  return {
    ...(known ? { state: freshness } : {}),
    meaning: 'When the vehicle last sent anything: a changed reading, or a check-in with nothing new. Opening this page does not count.',
    facts: FRESHNESS.map((entry): HealthFact => ({
      label: entry.label,
      value: entry.range,
      tone: known && entry.label === freshness.label ? entry.variant : 'default',
    })),
    reasons: explainFreshness(freshness, at, loadProblem),
    actions: known && quiet
      ? ['If it is parked, wait: a sleeping vehicle sends little, and data resumes when it wakes.', 'If it has been driven or charged since, check Acquisition below and the Collector tile.']
      : [],
    allGood: known && !quiet ? 'Nothing to do.' : null,
  };
}

// --- Acquisition -------------------------------------------------------------

const ACQUISITION: Record<string, HealthTileState & { meaning: string; actions?: string[] }> = {
  connected: { label: 'Connected', variant: 'success', meaning: 'Connected. Riviamigo is listening for the extra data Rivian streams, such as Wi-Fi, efficiency, and update details.' },
  starting: { label: 'Starting', variant: 'info', meaning: 'Riviamigo is connecting to the extra data Rivian streams. This usually takes a moment.' },
  reconnecting: { label: 'Reconnecting', variant: 'warning', meaning: 'The connection dropped, and Riviamigo is connecting again by itself.', actions: ['Give it a few minutes. If it stays this way, check the Collector tile.'] },
  stale: { label: 'Stale', variant: 'warning', meaning: 'The connection has not checked in for more than two minutes, so new data may not be arriving.', actions: ['If it stays this way, restart Riviamigo.'] },
  disconnected: { label: 'Disconnected', variant: 'warning', meaning: 'Not connected, so extra data such as Wi-Fi and efficiency is not updating.', actions: ['If it stays this way, check the Collector tile, which shows whether Rivian needs you to sign in again.'] },
  error: { label: 'Error', variant: 'danger', meaning: 'The last attempt to connect failed. Riviamigo tries again by itself. This is not a fault in the vehicle.', actions: ['If it stays this way, check the Collector tile, which shows whether Rivian needs you to sign in again.'] },
  disabled: { label: 'Disabled', variant: 'default', meaning: 'This connection is turned off, so extra data such as Wi-Fi and efficiency is not updating.' },
  duplicate_owner: { label: 'Duplicate owner', variant: 'warning', meaning: 'Another Riviamigo collector seems to hold the connection for this vehicle, so this one is standing by.', actions: ['If Riviamigo just started, give it a few minutes.', 'If you run Riviamigo in more than one place, keep only one collecting for this vehicle.'] },
};
const NEVER_OBSERVED = { label: 'Never observed', variant: 'default' as const, meaning: 'Riviamigo has not connected to the extra data Rivian streams for this vehicle yet.' };

export function readAcquisition(extended: ExtendedTelemetry | undefined) {
  // The collector state is the authoritative connection state. Parallax is a
  // compatibility fallback for older API responses, not a second status.
  return ACQUISITION[extended?.collector?.status ?? extended?.parallax?.status ?? ''] ?? NEVER_OBSERVED;
}

export function acquisitionInfo(
  extended: ExtendedTelemetry | undefined,
  loadProblem: string | null,
): LineInfo & { diagnostics: string[] } {
  if (loadProblem) {
    return { value: null, meaning: 'The connection that brings extra data from Rivian, such as Wi-Fi, efficiency, and update details.', reasons: [loadProblem], diagnostics: [] };
  }
  const { label, variant, meaning, actions } = readAcquisition(extended) as typeof NEVER_OBSERVED & { actions?: string[] };
  const parallax = extended?.parallax;
  const connected = label === 'Connected';
  const lastError = connected ? null : extended?.collector?.last_error ?? parallax?.last_error;
  const waiting = connected && Boolean(parallax) && !parallax?.last_meaningful_frame_at;
  return {
    value: null,
    state: { label, variant },
    meaning: waiting ? 'Connected, but no data has come through yet. It arrives when the vehicle is awake.' : meaning,
    actions: actions ?? [],
    allGood: connected && !waiting ? 'Nothing to do.' : null,
    diagnostics: [
      ...(lastError ? [`Last error: ${lastError}`] : []),
      `Last data: ${parallax?.last_meaningful_frame_at ? formatAppDateTime(parallax.last_meaningful_frame_at) : 'none yet'}. Vehicle last reported: ${parallax?.last_vehicle_reported_at ? formatAppDateTime(parallax.last_vehicle_reported_at) : 'not yet'}.`,
      `${parallax?.reconnect_count ?? 0} reconnects · ${parallax?.resubscribe_count ?? 0} resubscribes · ${parallax?.decode_error_count ?? 0} decode · ${parallax?.empty_frame_count ?? 0} empty · ${parallax?.ambiguity_count ?? 0} ambiguous`,
    ],
  };
}
