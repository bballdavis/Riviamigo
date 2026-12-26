import type { VehicleStatus } from '@riviamigo/types';

/** Every `*_closed` reading, with the server's name for it in `open_closures`, in its order. */
const CLOSURES = [
  ['door_front_left_closed', 'Front left door'],
  ['door_front_right_closed', 'Front right door'],
  ['door_rear_left_closed', 'Rear left door'],
  ['door_rear_right_closed', 'Rear right door'],
  ['closure_frunk_closed', 'Frunk'],
  ['closure_liftgate_closed', 'Liftgate'],
  ['closure_tailgate_closed', 'Tailgate'],
  ['tonneau_closed', 'Tonneau'],
  ['side_bin_left_closed', 'Left side bin'],
  ['side_bin_right_closed', 'Right side bin'],
  ['window_fl_closed', 'Front left window'],
  ['window_fr_closed', 'Front right window'],
  ['window_rl_closed', 'Rear left window'],
  ['window_rr_closed', 'Rear right window'],
  ['window_rear_closed', 'Rear window'],
] as const;
type ClosureField = (typeof CLOSURES)[number][0];

/** When the live value of a closure was reported and when it reached this page. */
interface ClosureReading {
  /** Null when the report had no time, or an impossible one. */
  observedAt: number | null;
  receivedAt: number;
}
export type ClosureReadings = Partial<Record<ClosureField, ClosureReading>>;

/** A time this far ahead of our clock is wrong, and proves no order. */
const IMPLAUSIBLE_LEAD_MS = 5 * 60_000;

function plausible(at: number | null, now: number): number | null {
  return at !== null && at <= now + IMPLAUSIBLE_LEAD_MS ? at : null;
}

/**
 * Takes in a live frame. A closure reading older than the one already shown is
 * left out, and one dated the same that disagrees shows open. The times on both
 * sides come from the vehicle's reports, so the browser's clock doesn't matter.
 */
export function acceptClosures(
  previous: VehicleStatus | undefined,
  readings: ClosureReadings | undefined,
  frame: Partial<VehicleStatus>,
  frameTime: number | null,
): { values: Partial<VehicleStatus>; readings: ClosureReadings } {
  const receivedAt = Date.now();
  const observedAt = plausible(frameTime, receivedAt);
  const values: Partial<VehicleStatus> = {};
  const next: ClosureReadings = { ...readings };
  for (const [field] of CLOSURES) {
    const closed = frame[field];
    if (typeof closed !== 'boolean') continue;
    const shown = previous?.[field];
    const shownAt = readings?.[field]?.observedAt ?? null;
    if (typeof shown === 'boolean' && shownAt !== null && observedAt !== null) {
      if (observedAt < shownAt) {
        values[field] = shown;
        continue;
      }
      if (observedAt === shownAt) values[field] = shown && closed;
    }
    next[field] = { observedAt, receivedAt };
  }
  return { values, readings: next };
}

/**
 * Settles each closure on which the live and stored status differ.
 *
 * The live status keeps a closure's last report while the socket is down, and
 * any later frame then makes that whole status the newest, so a closure is
 * judged by its own report instead: the newer one wins. When the order is
 * unknown the closure is shown open, the safer mistake.
 */
export function settleClosures(
  merged: VehicleStatus,
  storedStatus: VehicleStatus,
  liveStatus: VehicleStatus,
  readings: ClosureReadings | undefined,
  storedUpdatedAt: number | null,
  storedRequestedAt: number,
): VehicleStatus {
  const settled = { ...merged, field_availability: { ...merged.field_availability } };
  let motion = settled.closure_motion;
  for (const [field] of CLOSURES) {
    const stored = storedStatus[field];
    const live = liveStatus[field];
    const reading = readings?.[field];
    const availability = storedStatus.field_availability?.[field];
    const seenAt = availability?.last_seen_at ? Date.parse(availability.last_seen_at) : NaN;
    const storedAt = Number.isNaN(seenAt) ? null : plausible(seenAt, storedRequestedAt);
    const liveAt = reading?.observedAt ?? null;
    // The stored history doesn't have this live report yet, so its time is behind.
    if (availability && typeof live === 'boolean' && liveAt !== null && (storedAt === null || liveAt > storedAt)) {
      const at = new Date(liveAt).toISOString();
      settled.field_availability[field] = { ever_seen: true, last_seen_at: at, latest_event_at: at, availability: 'current', reason_code: null };
    }
    if (typeof stored !== 'boolean' || typeof live !== 'boolean' || stored === live) continue;
    if (!reading || liveAt === null || storedAt === null) {
      settled[field] = false;
    } else if (stored) {
      settled[field] = storedAt > liveAt;
    } else {
      // The server can learn of an opening without giving it a time of its own.
      // If it was asked after the live report and had already handled something
      // newer, it knew that report and still says open.
      const knewLiveReport = storedRequestedAt >= reading.receivedAt && (storedUpdatedAt === null || storedUpdatedAt > liveAt);
      settled[field] = liveAt > storedAt && !knewLiveReport;
    }
    // A movement seen live ended before a newer stored report.
    if (motion?.[field] && storedAt !== null && liveAt !== null && storedAt > liveAt) {
      motion = { ...motion };
      delete motion[field];
      settled.closure_motion = motion;
    }
  }
  // Live frames don't carry the server's list, so it follows the readings.
  if (Array.isArray(settled.open_closures)) {
    settled.open_closures = CLOSURES.filter(([field]) => settled[field] === false).map(([, name]) => name);
  }
  return settled;
}
