import type { VehicleHealthLatest, VehicleHealthOtaState } from '@riviamigo/types';

/**
 * Over-the-air update state in plain words, shared by the Health page's
 * Software panel and card and the OTA status and progress sensors.
 *
 * Rivian reports the same OTA facts through two channels: the GraphQL
 * vehicle state (`latest` / the status endpoint) and the Parallax
 * `ota.deployment.state` topic. {@link resolveOtaState} merges them fact by
 * fact. Everything here is pure; nothing reads the clock except where a
 * caller passes `now`.
 */

export type OtaTone = 'default' | 'info' | 'success' | 'warning' | 'danger';

export type OtaStage = {
  /** Plain words for the stage, such as "Downloading". */
  label: string;
  tone: OtaTone;
  /** What the owner can do about it, when there is something to do. */
  action?: string;
};

export const normalizeOtaValue = (value: string | null | undefined) =>
  value?.trim().toLowerCase().replace(/[\s-]+/g, '_') ?? '';

const sentenceCase = (value: string) => {
  const words = value.replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : '';
};

const titleCase = (value: string) =>
  value.replace(/[_-]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());

const OTA_STAGES: Record<string, OtaStage> = {
  idle: { label: 'No update in progress', tone: 'default' },
  ready_to_download: {
    label: 'Ready to download',
    tone: 'info',
    action: 'Start the download from the Software screen in the vehicle or in the Rivian app. Wi-Fi makes it faster.',
  },
  downloading: { label: 'Downloading', tone: 'info' },
  connection_lost: {
    label: 'Download paused, no connection',
    tone: 'warning',
    action: 'Park where the vehicle has Wi-Fi or a good cell signal. The download picks up where it stopped.',
  },
  download_failed: {
    label: 'Download failed',
    tone: 'danger',
    action: 'Start the download again from the Software screen in the vehicle. If it fails again, contact Rivian Service.',
  },
  preparing: { label: 'Preparing to install', tone: 'info' },
  ready_to_install: {
    label: 'Downloaded, ready to install',
    tone: 'info',
    action: "Install it from the vehicle or the Rivian app. You can't drive while it installs, so pick a time you won't need the vehicle.",
  },
  awaiting_install: {
    label: 'Downloaded, ready to install',
    tone: 'info',
    action: "Install it from the vehicle or the Rivian app. You can't drive while it installs, so pick a time you won't need the vehicle.",
  },
  scheduled_to_install: {
    label: 'Scheduled to install',
    tone: 'info',
    action: "The vehicle installs it at the scheduled time. It can't be driven while it installs.",
  },
  install_countdown: { label: 'Install starting', tone: 'info' },
  installing: { label: 'Installing', tone: 'info', action: "The vehicle can't be driven until the install finishes." },
  install_success: { label: 'Installed', tone: 'success' },
  up_to_date: { label: 'Up to date', tone: 'success' },
  install_failed: {
    label: 'Install failed',
    tone: 'danger',
    action: 'Try again from the Software screen in the vehicle. If it fails again, contact Rivian Service.',
  },
  install_unable_to_start: {
    label: "Install couldn't start",
    tone: 'warning',
    action: 'Check what the vehicle is waiting for on its Software screen, then try again.',
  },
  fault: {
    label: 'Update fault',
    tone: 'danger',
    action: 'Check the Software screen in the vehicle. If the fault stays, contact Rivian Service.',
  },
};

/** The stage in plain words. An unknown value is shown as Rivian sent it, title-cased. */
export function readOtaStage(raw: string | null | undefined): OtaStage | null {
  const value = normalizeOtaValue(raw);
  if (!value) return null;
  return OTA_STAGES[value] ?? { label: titleCase(value), tone: /fail|error|fault/.test(value) ? 'danger' : 'default' };
}

/** Stages in which nothing is pending: no update, or the last one finished. */
const SETTLED_STAGES = new Set(['idle', 'up_to_date', 'install_success']);

export function isOtaStageSettled(raw: string | null | undefined) {
  const value = normalizeOtaValue(raw);
  return !value || SETTLED_STAGES.has(value);
}

const clampPercent = (value: number | null | undefined) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value))) : null;

/**
 * The progress worth showing for a stage: the download percent while
 * downloading, the install percent while installing, otherwise none.
 */
export function otaStageProgress(
  status: string | null | undefined,
  downloadProgress: number | null | undefined,
  installProgress: number | null | undefined,
): { kind: 'download' | 'install'; percent: number } | null {
  const value = normalizeOtaValue(status);
  if (value === 'downloading') {
    const percent = clampPercent(downloadProgress);
    return percent === null ? null : { kind: 'download', percent };
  }
  if (value === 'installing') {
    const percent = clampPercent(installProgress);
    return percent === null ? null : { kind: 'install', percent };
  }
  return null;
}

/** "Downloading · 42%" while a percent is known, else the stage's own words. */
export function formatOtaStageWithProgress(
  status: string | null | undefined,
  downloadProgress: number | null | undefined,
  installProgress: number | null | undefined,
): string | null {
  const stage = readOtaStage(status);
  if (!stage) return null;
  const progress = otaStageProgress(status, downloadProgress, installProgress);
  return progress ? `${stage.label} · ${progress.percent}%` : stage.label;
}

// --- Versions and build hashes ------------------------------------------------

/** The first seven characters of a git hash, or null when there is none. */
export function shortGitHash(hash: string | null | undefined): string | null {
  const value = hash?.trim();
  return value ? value.slice(0, 7) : null;
}

/** "2026.12.0 (0a1b2c3)" when the hash is known, else the version alone. */
export function formatVersionWithHash(version: string, hash: string | null | undefined) {
  const short = shortGitHash(hash);
  return short ? `${version} (${short})` : version;
}

/**
 * Same build. Parallax sends 8-character hashes; GraphQL may send another
 * length, so compare on the shorter one's length.
 */
const sameHash = (a: string, b: string) => {
  const [x, y] = [a.trim().toLowerCase(), b.trim().toLowerCase()];
  const length = Math.min(x.length, y.length);
  return length > 0 && x.slice(0, length) === y.slice(0, length);
};

/** A version Rivian sent, or null for an empty value or the `0.0.0` no-update sentinel. */
export function cleanOtaVersion(version: string | null | undefined): string | null {
  const value = version?.trim();
  if (!value) return null;
  if (/^0+(\.0+)*$/.test(value)) return null;
  return value;
}

export type AvailableUpdate = {
  version: string;
  gitHash: string | null;
  /** True when the version matches the installed one and only the build differs. */
  sameVersionRebuild: boolean;
  /** The version, with the short hash for a same-version rebuild. */
  label: string;
};

/**
 * An update is available when its version differs from the installed one,
 * or when the versions match but both build hashes are known and differ (a
 * re-shipped build). A same-version rebuild is labelled with its short hash.
 */
export function resolveAvailableUpdate(input: {
  currentVersion: string | null | undefined;
  currentGitHash?: string | null | undefined;
  availableVersion: string | null | undefined;
  availableGitHash?: string | null | undefined;
}): AvailableUpdate | null {
  const available = cleanOtaVersion(input.availableVersion);
  if (!available) return null;
  const current = input.currentVersion?.trim() || null;
  const availableHash = input.availableGitHash?.trim() || null;
  if (available !== current) {
    return { version: available, gitHash: availableHash, sameVersionRebuild: false, label: available };
  }
  const currentHash = input.currentGitHash?.trim() || null;
  if (currentHash && availableHash && !sameHash(currentHash, availableHash)) {
    return {
      version: available,
      gitHash: availableHash,
      sameVersionRebuild: true,
      label: formatVersionWithHash(available, availableHash),
    };
  }
  return null;
}

// --- Plain words for the details ---------------------------------------------

const INTENTS: Record<string, string> = {
  performance_upgrade: 'Performance upgrade',
  bug_fix: 'Bug fix',
  security_update: 'Security update',
  feature_addition: 'New features',
};

export function formatOtaIntent(raw: string | null | undefined): string | null {
  const value = normalizeOtaValue(raw);
  if (!value) return null;
  return INTENTS[value] ?? sentenceCase(value);
}

/** Phrases that read after "Waiting for:". */
const PENDING_REASONS: Record<string, string> = {
  not_parked: 'park the vehicle',
  unplugged: 'plug in',
  fast_charging: 'fast charging to finish',
  hv_batt_low: 'more battery charge',
  lv_batt: 'the 12V battery to charge',
  lv_temp_low: 'the 12V battery to warm up',
  active_mode: 'the vehicle to be idle',
  transport: 'transport mode to end',
  camp_mode: 'camp mode to end',
  other: 'another vehicle condition',
};

export function formatOtaPendingReason(raw: string): string {
  const value = normalizeOtaValue(raw);
  return PENDING_REASONS[value] ?? value.replace(/_/g, ' ');
}

/** "Waiting for: park the vehicle, plug in", or null when nothing blocks the install. */
export function formatOtaPendingReasons(reasons: readonly string[] | null | undefined): string | null {
  const phrases = Array.from(
    new Set((reasons ?? []).filter((reason) => normalizeOtaValue(reason)).map(formatOtaPendingReason)),
  );
  return phrases.length > 0 ? `Waiting for: ${phrases.join(', ')}` : null;
}

/** The result of the last install, or null when it says nothing (idle, or not reported). */
/**
 * The last install's result, only when it went wrong. Rivian reports
 * "Install_Success" after every good install; the installed version already
 * says that, so a success is not shown.
 */
const LAST_INSTALL_PROBLEMS: Record<string, OtaStage> = {
  install_failed: {
    label: 'Last update failed to install',
    tone: 'danger',
    action: 'Try again from the Software screen in the vehicle. If it fails again, contact Rivian Service.',
  },
  install_unable_to_start: {
    label: "Last update couldn't start installing",
    tone: 'warning',
    action: 'Check what the vehicle is waiting for on its Software screen, then try again.',
  },
};

export function readOtaLastInstall(raw: string | null | undefined): OtaStage | null {
  return LAST_INSTALL_PROBLEMS[normalizeOtaValue(raw)] ?? null;
}

/**
 * A wall-clock time from minutes after the vehicle's local midnight, such as
 * "2:00 AM". Formatted without any time-zone shift: it is the vehicle's own
 * clock time.
 */
export function formatOtaTimeOfDay(minutes: number | null | undefined, locale?: string): string | null {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 0) return null;
  const total = Math.round(minutes) % (24 * 60);
  const at = Date.UTC(2000, 0, 1, Math.floor(total / 60), total % 60);
  return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(at);
}

/** "25 min", "1 h 10 min". */
export function formatOtaMinutes(minutes: number | null | undefined): string | null {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) return null;
  const rounded = Math.round(minutes);
  if (rounded < 60) return `${rounded} min`;
  const hours = Math.floor(rounded / 60);
  const rest = rounded % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/** "45 s", "4 min 30 s", "1 h 5 min". */
export function formatOtaSeconds(seconds: number | null | undefined): string | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return null;
  const total = Math.round(seconds);
  if (total < 60) return `${total} s`;
  if (total < 3600) {
    const rest = total % 60;
    return rest === 0 ? `${Math.floor(total / 60)} min` : `${Math.floor(total / 60)} min ${rest} s`;
  }
  return formatOtaMinutes(total / 60);
}

// --- Merging the two sources ---------------------------------------------------

export type ResolvedOtaState = {
  /** Raw stage as Rivian sent it, or null. */
  status: string | null;
  downloadProgress: number | null;
  installProgress: number | null;
  installDurationMin: number | null;
  installReady: boolean | null;
  installType: string | null;
  /** Parallax only: minutes after the vehicle's local midnight. */
  installTimeOfDayMin: number | null;
  /** Parallax only: seconds left in the install countdown. */
  timeRemainingS: number | null;
  /** Parallax only. */
  updateInProgress: boolean | null;
  /** Parallax `last_install_result`, or GraphQL `ota_current_status`. */
  lastInstallResult: string | null;
  /** Parallax only. */
  deploymentIntent: string | null;
  /** Parallax only. */
  pendingReasons: string[];
  currentVersion: string | null;
  currentGitHash: string | null;
  availableVersion: string | null;
  availableGitHash: string | null;
};

type LatestOtaFields = Pick<
  VehicleHealthLatest,
  'ts' | 'ota_current_version' | 'ota_available_version' | 'ota_status' | 'ota_current_status'
> &
  Partial<
    Pick<
      VehicleHealthLatest,
      | 'ota_download_progress'
      | 'ota_install_progress'
      | 'ota_install_ready'
      | 'ota_install_duration_min'
      | 'ota_install_type'
      | 'ota_current_version_git_hash'
      | 'ota_available_version_git_hash'
      | 'ota_ts'
    >
  >;

const time = (value: string | null | undefined) => {
  const ms = value ? new Date(value).getTime() : Number.NaN;
  return Number.isFinite(ms) ? ms : null;
};

const present = <T>(value: T | null | undefined): value is T =>
  value !== null && value !== undefined && !(typeof value === 'string' && value.trim() === '');

/** GraphQL sends install readiness as a string ("ota_available"); Parallax as a boolean. */
function readInstallReady(value: string | boolean | null | undefined): boolean | null {
  if (typeof value === 'boolean') return value;
  const normalized = normalizeOtaValue(value);
  if (!normalized) return null;
  if (/not|unavailable|false|^no$/.test(normalized)) return false;
  if (/available|ready|true|^yes$/.test(normalized)) return true;
  return null;
}

/**
 * Merge the GraphQL and Parallax OTA readings. For each fact, the value from
 * the newer source wins (`latest.ts` against `ota.source_at`); a fact the
 * newer source left out is unknown there, so the older source's value stands.
 * Facts only one source carries come from that source.
 */
/** How much older than GraphQL an in-flight Parallax reading may be and still lead. */
const PARALLAX_IN_FLIGHT_GRACE_MS = 10 * 60 * 1000;

export function resolveOtaState(
  latest: LatestOtaFields | null | undefined,
  parallax: VehicleHealthOtaState | null | undefined,
): ResolvedOtaState {
  // `ota_ts` is when the vehicle last sent an OTA field; `ts` moves with every
  // frame (battery, speed), so it only stands in when `ota_ts` is missing.
  const latestAt = time(latest?.ota_ts ?? latest?.ts);
  const parallaxAt = time(parallax?.source_at);
  // While Parallax says an update is in flight, its live phase and progress
  // win, unless its frame is stale (the collector stopped mid-update).
  const parallaxLive =
    parallax?.update_in_progress === true &&
    parallaxAt !== null &&
    (latestAt === null || latestAt - parallaxAt <= PARALLAX_IN_FLIGHT_GRACE_MS);
  const parallaxNewer =
    parallax != null && (parallaxLive || latestAt === null || (parallaxAt !== null && parallaxAt > latestAt));

  const pick = <T>(fromLatest: T | null | undefined, fromParallax: T | null | undefined): T | null => {
    const [first, second] = parallaxNewer ? [fromParallax, fromLatest] : [fromLatest, fromParallax];
    if (present(first)) return first;
    if (present(second)) return second;
    return null;
  };

  return {
    status: pick(latest?.ota_status, parallax?.status),
    downloadProgress: pick(latest?.ota_download_progress, parallax?.download_progress),
    installProgress: pick(latest?.ota_install_progress, parallax?.install_progress),
    installDurationMin: pick(latest?.ota_install_duration_min, parallax?.install_duration_min),
    installReady: pick(readInstallReady(latest?.ota_install_ready), readInstallReady(parallax?.install_ready)),
    installType: present(latest?.ota_install_type) ? latest!.ota_install_type! : null,
    installTimeOfDayMin: parallax?.install_time_of_day_min ?? null,
    timeRemainingS: parallax?.time_remaining_s ?? null,
    updateInProgress: parallax ? parallax.update_in_progress : null,
    lastInstallResult: pick(latest?.ota_current_status, parallax?.last_install_result),
    deploymentIntent: parallax?.deployment_intent ?? null,
    pendingReasons: parallax?.pending_reasons ?? [],
    currentVersion: pick(latest?.ota_current_version, parallax?.current_version),
    currentGitHash: pick(latest?.ota_current_version_git_hash, parallax?.current_git_hash),
    availableVersion: pick(latest?.ota_available_version, parallax?.available_version),
    availableGitHash: pick(latest?.ota_available_version_git_hash, parallax?.available_git_hash),
  };
}
