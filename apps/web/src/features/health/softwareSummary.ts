import type { VehicleHealth, VehicleHealthSoftwareEntry } from '@riviamigo/types';
import {
  formatOtaIntent,
  formatOtaMinutes,
  formatOtaPendingReasons,
  formatOtaSeconds,
  formatOtaStageWithProgress,
  formatOtaTimeOfDay,
  formatVersionWithHash,
  isOtaStageSettled,
  normalizeOtaValue,
  otaStageProgress,
  readOtaLastInstall,
  readOtaStage,
  resolveAvailableUpdate,
  resolveOtaState,
  shortGitHash,
  type AvailableUpdate,
} from '@riviamigo/ui/lib/ota';
import type { HealthFact, HealthTileState } from './healthTypes';

/**
 * One view of the vehicle's software, shared by the Software status panel's
 * popup and the Software card at the bottom of the Health page, so both say
 * the same thing in the same words. Pure: pass `now` for durations.
 */
export type SoftwareStage = HealthTileState & {
  /** Raw stage, normalized (`downloading`). */
  key: string;
  /** "Downloading · 42%" while a percent is known, else the label. */
  text: string;
  action?: string;
};

export type SoftwareHistoryItem = VehicleHealthSoftwareEntry & {
  current: boolean;
  shortHash: string | null;
  /** "36 days", or null when the dates are unusable. */
  duration: string | null;
};

export type SoftwareSummary = {
  currentVersion: string;
  currentShortHash: string | null;
  /** "2026.10.2 (0a1b2c3)" when the hash is known. */
  currentLabel: string;
  /** When Riviamigo first saw the installed version. */
  currentSince: string | null;
  update: AvailableUpdate | null;
  /** Null when Rivian reports no stage. */
  stage: SoftwareStage | null;
  progress: { kind: 'download' | 'install'; percent: number } | null;
  /** An update is available or one is under way, so its details are worth showing. */
  pending: boolean;
  /** "2:00 AM": the vehicle's scheduled install time of day. */
  scheduledAt: string | null;
  /** "25 min": how long Rivian expects the install to take. */
  installDuration: string | null;
  /** "4 min 30 s": time left before the install starts (install countdown only). */
  countdown: string | null;
  /** "Bug fix", "Security update". */
  intent: string | null;
  /** "Waiting for: park the vehicle, plug in". */
  blockers: string | null;
  lastInstall: (HealthTileState & { action?: string }) | null;
  /** The overall state: the stage while one is under way, else available or up to date. */
  state: HealthTileState;
  history: SoftwareHistoryItem[];
};

const toneToVariant = (tone: string): HealthTileState['variant'] =>
  tone === 'info' || tone === 'success' || tone === 'warning' || tone === 'danger' ? tone : 'default';

/** Stages worth putting in the headline in place of "Update available". */
const HEADLINE_STAGES = new Set([
  'downloading',
  'preparing',
  'installing',
  'install_countdown',
  'scheduled_to_install',
  'connection_lost',
  'download_failed',
  'install_failed',
  'fault',
]);

const HEADLINE_LABELS: Record<string, string> = {
  downloading: 'Downloading',
  preparing: 'Preparing',
  installing: 'Installing',
  install_countdown: 'Install starting',
  scheduled_to_install: 'Scheduled',
  connection_lost: 'Paused',
  download_failed: 'Download failed',
  install_failed: 'Install failed',
  fault: 'Update fault',
};

export function buildSoftwareSummary(health: VehicleHealth | null | undefined, now: number = Date.now()): SoftwareSummary {
  const ota = resolveOtaState(health?.latest ?? null, health?.extended_telemetry?.ota ?? null);
  const history = mergeSoftwareHistory(health?.software_history ?? []);
  const currentEntry = history.find((entry) => !entry.observed_until) ?? history[0];
  const currentVersion = health?.current_software_version ?? currentEntry?.version ?? ota.currentVersion ?? 'Unknown';
  // A hash belongs to the version it came with: use the live one only for the version shown.
  const currentGitHash =
    (ota.currentGitHash && (!ota.currentVersion || ota.currentVersion === currentVersion) ? ota.currentGitHash : null) ??
    (currentEntry && currentEntry.version === currentVersion ? currentEntry.git_hash ?? null : null);

  const update = resolveAvailableUpdate({
    currentVersion,
    currentGitHash,
    availableVersion: ota.availableVersion,
    availableGitHash: ota.availableGitHash,
  });

  const rawStage = readOtaStage(ota.status);
  const stageKey = normalizeOtaValue(ota.status);
  const stage: SoftwareStage | null = rawStage
    ? {
        key: stageKey,
        label: rawStage.label,
        variant: toneToVariant(rawStage.tone),
        text: formatOtaStageWithProgress(ota.status, ota.downloadProgress, ota.installProgress) ?? rawStage.label,
        ...(rawStage.action ? { action: rawStage.action } : {}),
      }
    : null;
  const progress = otaStageProgress(ota.status, ota.downloadProgress, ota.installProgress);
  const pending = update !== null || !isOtaStageSettled(ota.status);
  const last = readOtaLastInstall(ota.lastInstallResult);

  const state: HealthTileState =
    stage && HEADLINE_STAGES.has(stageKey)
      ? {
          label: progress ? `${HEADLINE_LABELS[stageKey]} ${progress.percent}%` : HEADLINE_LABELS[stageKey] ?? stage.label,
          variant: stage.variant === 'default' ? 'info' : stage.variant,
        }
      : update
        ? { label: 'Update available', variant: 'info' }
        : { label: 'Up to date', variant: 'success' };

  return {
    currentVersion,
    currentShortHash: shortGitHash(currentGitHash),
    currentLabel: currentVersion === 'Unknown' ? currentVersion : formatVersionWithHash(currentVersion, currentGitHash),
    currentSince: currentEntry && currentEntry.version === currentVersion ? currentEntry.installed_at : null,
    update,
    stage,
    progress,
    pending,
    // Only a scheduled install has a start time; Rivian may also send a
    // default install time of day when nothing is scheduled.
    scheduledAt: SCHEDULED_STAGES.has(stageKey) ? formatOtaTimeOfDay(ota.installTimeOfDayMin) : null,
    installDuration: pending ? formatOtaMinutes(ota.installDurationMin) : null,
    countdown: stageKey === 'install_countdown' ? formatOtaSeconds(ota.timeRemainingS) : null,
    intent: pending ? formatOtaIntent(ota.deploymentIntent) : null,
    blockers: pending ? formatOtaPendingReasons(ota.pendingReasons) : null,
    lastInstall: last
      ? { label: last.label, variant: toneToVariant(last.tone), ...(last.action ? { action: last.action } : {}) }
      : null,
    state,
    history: history.map((entry) => ({
      ...entry,
      current: entry === currentEntry,
      shortHash: shortGitHash(entry.git_hash),
      duration: formatSpan(entry.installed_at, entry.observed_until ?? null, now),
    })),
  };
}

const SCHEDULED_STAGES = new Set(['scheduled_to_install', 'install_countdown']);

const tone = (variant: HealthTileState['variant']) => (variant === 'default' ? undefined : variant);

/** The readings behind the Software panel's state. Rows Rivian has not reported are left out. */
export function softwareFacts(summary: SoftwareSummary): HealthFact[] {
  const facts: HealthFact[] = [{ label: 'Installed', value: summary.currentLabel }];
  facts.push({
    label: 'Available',
    value: summary.update?.label ?? 'Up to date',
    tone: summary.update ? 'info' : 'success',
  });
  if (summary.stage) facts.push({ label: 'Update', value: summary.stage.text, tone: tone(summary.stage.variant) });
  if (summary.intent) facts.push({ label: 'Update type', value: summary.intent });
  if (summary.countdown) facts.push({ label: 'Starts in', value: summary.countdown, tone: 'info' });
  if (summary.scheduledAt) facts.push({ label: 'Scheduled for', value: summary.scheduledAt });
  if (summary.installDuration) facts.push({ label: 'Install takes', value: `About ${summary.installDuration}` });
  if (summary.lastInstall) {
    facts.push({ label: 'Last update', value: summary.lastInstall.label, tone: tone(summary.lastInstall.variant) });
  }
  return facts;
}

/** What to do next: the stage's step, and a failed last install's step when it differs. */
export function softwareActions(summary: SoftwareSummary): string[] {
  const actions: string[] = [];
  if (summary.stage?.action) actions.push(summary.stage.action);
  const last = summary.lastInstall;
  if (last?.action && (last.variant === 'danger' || last.variant === 'warning') && last.action !== summary.stage?.action) {
    actions.push(last.action);
  }
  return actions;
}

/**
 * Newest first, with adjacent periods of the same build merged. Two periods of
 * the same version stay apart when both hashes are known and differ: that is
 * a re-shipped build. A known hash fills in a merged period's missing one.
 */
export function mergeSoftwareHistory(entries: VehicleHealthSoftwareEntry[]): VehicleHealthSoftwareEntry[] {
  const sorted = entries
    .slice()
    .sort((a, b) => new Date(b.installed_at).getTime() - new Date(a.installed_at).getTime());
  const merged: VehicleHealthSoftwareEntry[] = [];
  for (const entry of sorted) {
    const last = merged[merged.length - 1];
    const lastHash = last?.git_hash?.trim().toLowerCase() || null;
    const hash = entry.git_hash?.trim().toLowerCase() || null;
    if (!last || last.version !== entry.version || (lastHash && hash && lastHash !== hash)) {
      merged.push(entry);
      continue;
    }
    merged[merged.length - 1] = {
      ...last,
      git_hash: last.git_hash ?? entry.git_hash ?? null,
      installed_at:
        new Date(entry.installed_at).getTime() < new Date(last.installed_at).getTime()
          ? entry.installed_at
          : last.installed_at,
      observed_until:
        last.observed_until === null || entry.observed_until === null
          ? null
          : new Date(last.observed_until).getTime() > new Date(entry.observed_until).getTime()
            ? last.observed_until
            : entry.observed_until,
    };
  }
  return merged;
}

/** "5 h", "3 days", "6 weeks", "4 months": how long a build was observed. */
export function formatSpan(from: string, to: string | null, now: number = Date.now()): string | null {
  const start = new Date(from).getTime();
  const end = to ? new Date(to).getTime() : now;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  const hours = (end - start) / 3_600_000;
  if (hours < 1) return 'under an hour';
  if (hours < 24) return `${Math.round(hours)} h`;
  const days = Math.round(hours / 24);
  if (days < 14) return `${days} ${days === 1 ? 'day' : 'days'}`;
  if (days < 90) return `${Math.round(days / 7)} weeks`;
  const months = Math.round(days / 30.44);
  if (months < 24) return `${months} months`;
  const years = Math.round((days / 365.25) * 10) / 10;
  return `${years} years`;
}
