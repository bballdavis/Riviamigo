//! Position and speed readings keep their own timestamps in the persistence
//! gate (issue #158).
//!
//! A reading is new only if its own time is later than the newest valid one
//! already seen, and valid only if it is close to the wall clock. Arrival order
//! and the time of rows from other sources play no part, so a late Parallax fix
//! is kept, and a legacy full-state frame replaying a position or speed frozen
//! hours or months ago is dropped before it can be judged or written. A frame's
//! own `ts` is no guide: the parser sets it to the latest timestamp inside the
//! frame, so a replayed reading can never look old next to it.

use chrono::{DateTime, Duration, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use crate::models::telemetry::TelemetryEvent;

/// A reading is invalid when timestamped more than this before or after the
/// frame's arrival, the same bound `parallax.rs` puts on a fix time. Parallax
/// lags about ten seconds at most, a stalled worker loop does not age a queued
/// frame, and history import writes through its own path.
const WINDOW: Duration = Duration::minutes(10);
/// Debug logging of readings stripped for their age: once a minute at most.
const AGE_LOG_INTERVAL: Duration = Duration::minutes(1);
/// A new fix is stored only this long after the last stored fix, by fix time.
const MIN_FIX_GAP_MS: i64 = 5_000;
/// At or below this speed a vehicle counts as stopped.
const STOPPED_MPH: f64 = 2.0;
/// Distance from the last stored fix that earns a row: for a moving vehicle
/// without a speed reading, and for a stopped one (past garage multipath).
const MOVED_M: f64 = 25.0;
const STOPPED_MOVED_M: f64 = 100.0;

#[derive(Debug, Default)]
pub(super) struct GnssClock {
    /// The newest valid position and speed times seen, stored or not.
    newest_fix_at: Option<DateTime<Utc>>,
    newest_speed_at: Option<DateTime<Utc>>,
    /// The last position written to telemetry, with its fix time.
    stored: Option<(f64, f64, DateTime<Utc>)>,
    /// Whether that stored fix was moving, so the stop that follows is kept.
    moving_stored: bool,
    last_age_log: Option<DateTime<Utc>>,
}

type SeedRow = (
    Option<f64>,
    Option<f64>,
    Option<DateTime<Utc>>,
    Option<DateTime<Utc>>,
);

fn fix_time(event: &TelemetryEvent) -> DateTime<Utc> {
    event.location_ts.unwrap_or(event.ts)
}

impl GnssClock {
    /// Start from the vehicle's newest known position and speed, which latest
    /// status keeps by timestamp, so a restart does not forget what is stale.
    pub(super) async fn seeded(pool: &PgPool, vehicle_id: Uuid) -> Self {
        let row = sqlx::query_as::<_, SeedRow>(
            "SELECT latitude, longitude, location_ts, speed_mph_ts \
             FROM riviamigo.vehicle_latest_status WHERE vehicle_id = $1",
        )
        .bind(vehicle_id)
        .fetch_optional(pool)
        .await;
        match row {
            Ok(row) => row
                .map(|row| Self::from_row(row, Utc::now()))
                .unwrap_or_default(),
            Err(error) => {
                tracing::warn!(vehicle_id=%vehicle_id, error=%error, "gnss clock seed failed; starting empty");
                Self::default()
            }
        }
    }

    /// Times later than `now` plus the window are ignored.
    fn from_row((latitude, longitude, location_ts, speed_at): SeedRow, now: DateTime<Utc>) -> Self {
        let not_ahead = |at: &DateTime<Utc>| *at <= now + WINDOW;
        let fix_at = location_ts.filter(not_ahead);
        Self {
            newest_fix_at: fix_at,
            newest_speed_at: speed_at.filter(not_ahead),
            stored: latitude
                .zip(longitude)
                .zip(fix_at)
                .map(|((lat, lon), at)| (lat, lon, at)),
            ..Self::default()
        }
    }

    /// The event without any position or speed that is more than the window
    /// from `arrival`, the frame's arrival time, or not newer than the newest
    /// seen; the clocks advance for every reading kept, stored or not. The
    /// heading goes with a position that is dropped, or that is absent. Trip
    /// detection reads the original event.
    pub(super) fn sanitize(
        &mut self,
        event: &TelemetryEvent,
        arrival: DateTime<Utc>,
    ) -> TelemetryEvent {
        let mut row = event.clone();
        let in_window = |at: DateTime<Utc>| at >= arrival - WINDOW && at <= arrival + WINDOW;
        let mut outside_window = None;
        let fix_at = fix_time(event);
        let has_position = event.latitude.is_some() || event.longitude.is_some();
        if has_position && !in_window(fix_at) {
            outside_window = Some(fix_at);
        }
        if has_position && in_window(fix_at) && self.newest_fix_at.is_none_or(|seen| fix_at > seen)
        {
            self.newest_fix_at = Some(fix_at);
        } else {
            row.latitude = None;
            row.longitude = None;
            row.altitude_m = None;
            row.heading_deg = None;
            row.location_ts = None;
        }
        let speed_at = event.speed_mph_ts.unwrap_or(event.ts);
        if event.speed_mph.is_some() {
            if !in_window(speed_at) {
                outside_window = outside_window.or(Some(speed_at));
            }
            if in_window(speed_at) && self.newest_speed_at.is_none_or(|seen| speed_at > seen) {
                self.newest_speed_at = Some(speed_at);
            } else {
                row.speed_mph = None;
                row.speed_mph_ts = None;
            }
        }
        if let Some(at) = outside_window {
            if self
                .last_age_log
                .is_none_or(|last| arrival - last >= AGE_LOG_INTERVAL)
            {
                self.last_age_log = Some(arrival);
                tracing::debug!(
                    vehicle_id=%event.vehicle_id,
                    age_ms=(arrival - at).num_milliseconds(),
                    "gnss reading stripped for its age"
                );
            }
        }
        row
    }

    /// Whether a sanitized event's position, which is therefore new, earns a
    /// row: at least 5 s of fix time after the last stored fix, and moving, or
    /// stopped but well away (garage multipath stays under 100 m), or the first
    /// stop after a moving fix.
    pub(super) fn wants_row(&self, event: &TelemetryEvent) -> bool {
        let Some((lat, lon)) = event.latitude.zip(event.longitude) else {
            return false;
        };
        let Some((last_lat, last_lon, last_at)) = self.stored else {
            return true;
        };
        if (fix_time(event) - last_at).num_milliseconds() < MIN_FIX_GAP_MS {
            return false;
        }
        let moved_m = super::haversine_m(last_lat, last_lon, lat, lon);
        match event.speed_mph {
            Some(mph) if mph > STOPPED_MPH => true,
            // The first stop after a moving fix records where the vehicle parked.
            Some(_) => self.moving_stored || moved_m >= STOPPED_MOVED_M,
            None => moved_m >= MOVED_M,
        }
    }

    /// Record the position a stored row carried.
    pub(super) fn stored(&mut self, event: &TelemetryEvent) {
        if let Some((lat, lon)) = event.latitude.zip(event.longitude) {
            self.stored = Some((lat, lon, fix_time(event)));
            self.moving_stored = event.speed_mph.is_some_and(|mph| mph > STOPPED_MPH);
        }
    }
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;

    use super::super::{blank_event, PersistenceDecision, PowerState, TelemetryPersistenceGate};
    use super::*;

    const STALE_LAT: f64 = 12.3456;
    const STALE_LON: f64 = -65.4321;
    const STALE_HEADING: f64 = 181.58;
    const BASE_LAT: f64 = 30.0;
    const BASE_LON: f64 = -97.0;
    /// About one kilometre of latitude.
    const KM_LAT: f64 = 0.009;

    fn t0() -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 12, 14, 18, 0, 0).unwrap()
    }

    fn at_ms(ms: i64) -> DateTime<Utc> {
        t0() + Duration::milliseconds(ms)
    }

    fn event(vehicle_id: Uuid, ts: DateTime<Utc>, power: PowerState) -> TelemetryEvent {
        let mut event = blank_event(vehicle_id, ts);
        event.power_state = Some(power);
        event
    }

    /// A GNSS frame: envelope time `ts`, fix and speed time `fix_at`.
    fn fix_at(
        id: Uuid,
        ts: DateTime<Utc>,
        fix_at: DateTime<Utc>,
        lat: f64,
        speed: f64,
    ) -> TelemetryEvent {
        let mut event = event(id, ts, PowerState::Drive);
        event.latitude = Some(lat);
        event.longitude = Some(BASE_LON);
        event.location_ts = Some(fix_at);
        event.speed_mph = Some(speed);
        event.speed_mph_ts = Some(fix_at);
        event.heading_deg = Some(94.0);
        event
    }

    fn fix(id: Uuid, at: DateTime<Utc>, lat: f64, speed: f64) -> TelemetryEvent {
        fix_at(id, at, at, lat, speed)
    }

    /// The row the worker would write for `event` processed at `now`.
    fn step(
        gate: &mut TelemetryPersistenceGate,
        event: &TelemetryEvent,
        now: DateTime<Utc>,
    ) -> (PersistenceDecision, TelemetryEvent) {
        let row = gate.gnss.sanitize(event, now);
        (gate.decide(&row), row)
    }

    /// Whether `event` is stored when processed the moment it is dated.
    fn persists(gate: &mut TelemetryPersistenceGate, event: &TelemetryEvent) -> bool {
        step(gate, event, event.ts).0 == PersistenceDecision::Persist
    }

    fn gate() -> (Uuid, TelemetryPersistenceGate) {
        let id = Uuid::new_v4();
        (id, TelemetryPersistenceGate::new(id))
    }

    #[test]
    fn a_new_fix_is_stored_whatever_other_rows_were_stored_around_it() {
        let (id, mut gate) = gate();
        assert!(persists(&mut gate, &fix(id, t0(), BASE_LAT, 30.0)));
        // A legacy odometer row lands 100 ms before the next fix.
        let mut legacy = event(id, at_ms(59_900), PowerState::Drive);
        legacy.odometer_miles = Some(10.0);
        assert!(persists(&mut gate, &legacy));
        assert!(persists(
            &mut gate,
            &fix(id, at_ms(60_000), BASE_LAT + KM_LAT, 30.0)
        ));
    }

    #[test]
    fn a_late_fix_newer_than_the_seen_fix_is_kept() {
        let (id, mut gate) = gate();
        assert!(persists(&mut gate, &fix(id, t0(), BASE_LAT, 30.0)));
        // A legacy row dated after the next fix is stored first; the fix
        // itself arrives ten seconds late.
        let mut legacy = event(id, at_ms(68_000), PowerState::Drive);
        legacy.odometer_miles = Some(11.0);
        assert!(persists(&mut gate, &legacy));
        let late = fix(id, at_ms(60_000), BASE_LAT + KM_LAT, 30.0);
        assert_eq!(
            step(&mut gate, &late, at_ms(70_000)).0,
            PersistenceDecision::Persist
        );
    }

    #[test]
    fn an_older_or_repeated_fix_is_dropped() {
        let (id, mut gate) = gate();
        assert!(persists(&mut gate, &fix(id, at_ms(60_000), BASE_LAT, 30.0)));
        for ms in [30_000, 60_000] {
            let old = fix(id, at_ms(ms), BASE_LAT + KM_LAT, 55.0);
            let (decision, row) = step(&mut gate, &old, at_ms(61_000));
            assert_eq!((row.latitude, row.speed_mph), (None, None));
            assert_ne!(decision, PersistenceDecision::Persist);
        }
    }

    #[test]
    fn a_suppressed_fix_still_moves_the_seen_clock() {
        let (id, mut gate) = gate();
        assert!(persists(&mut gate, &fix(id, t0(), BASE_LAT, 0.0)));
        // Stopped, 10 m away: skipped, but seen.
        assert!(!persists(
            &mut gate,
            &fix(id, at_ms(60_000), BASE_LAT + 0.0001, 0.0)
        ));
        // A frame dated between the stored and the seen fix is not new.
        let between = fix(id, at_ms(30_000), BASE_LAT + KM_LAT, 30.0);
        assert_eq!(gate.gnss.sanitize(&between, at_ms(61_000)).latitude, None);
    }

    #[test]
    fn a_five_hz_feed_stores_one_row_per_five_seconds() {
        let (id, mut gate) = gate();
        let mut stored = Vec::new();
        for n in 0..=100 {
            let at = at_ms(n * 200);
            // About 13 m/s northwards at 30 mph.
            let frame = fix(id, at, BASE_LAT + 0.000024 * n as f64, 30.0);
            if persists(&mut gate, &frame) {
                stored.push(n * 200);
            }
        }
        assert_eq!(stored, vec![0, 5_000, 10_000, 15_000, 20_000]);
    }

    #[test]
    fn a_stopped_vehicle_needs_a_hundred_metres_and_a_moving_one_far_less() {
        let (id, mut gate) = gate();
        assert!(persists(&mut gate, &fix(id, t0(), BASE_LAT, 0.0)));
        // Garage multipath: 60 m while stopped is skipped, 150 m is stored.
        assert!(!persists(
            &mut gate,
            &fix(id, at_ms(60_000), BASE_LAT + 0.00054, 0.5)
        ));
        assert!(persists(
            &mut gate,
            &fix(id, at_ms(120_000), BASE_LAT + 0.00135, 2.0)
        ));
        // Moving above 2 mph earns a row at once; with no speed, 25 m does.
        assert!(persists(
            &mut gate,
            &fix(id, at_ms(180_000), BASE_LAT + 0.00135, 3.0)
        ));
        let mut no_speed = fix(id, at_ms(240_000), BASE_LAT + 0.00135 + 0.00027, 0.0);
        no_speed.speed_mph = None;
        no_speed.speed_mph_ts = None;
        assert!(persists(&mut gate, &no_speed));
    }

    #[test]
    fn the_first_stop_after_a_moving_fix_is_stored_even_when_close() {
        let (id, mut gate) = gate();
        let frame = |ms: i64, lat: f64, mph: f64| {
            let mut event = fix(id, at_ms(ms), lat, mph);
            event.power_state = Some(PowerState::Ready);
            event
        };
        assert!(persists(&mut gate, &frame(0, BASE_LAT, 30.0)));
        // Parked 10 m on, but under the 5 s minimum: skipped.
        assert!(!persists(&mut gate, &frame(4_000, BASE_LAT + 0.0001, 0.0)));
        // The first stop after the gap records where the vehicle parked.
        assert!(persists(&mut gate, &frame(6_000, BASE_LAT + 0.00012, 0.0)));
        // Further stopped fixes are multipath again.
        assert!(!persists(
            &mut gate,
            &frame(66_000, BASE_LAT + 0.00015, 0.0)
        ));
    }

    #[test]
    fn readings_stripped_for_their_age_are_measured_from_arrival_and_logged_rarely() {
        let (id, mut gate) = gate();
        // A queued fix is 30 minutes old on the wall clock but fresh at arrival.
        let queued = fix(id, at_ms(0), BASE_LAT, 30.0);
        assert_eq!(
            gate.gnss.sanitize(&queued, at_ms(5_000)).latitude,
            Some(BASE_LAT)
        );
        let old = fix(id, at_ms(0), STALE_LAT, 30.0);
        let mut old = old;
        old.location_ts = Some(t0() - Duration::hours(1));
        gate.gnss.sanitize(&old, at_ms(10_000));
        gate.gnss.sanitize(&old, at_ms(40_000));
        assert_eq!(gate.gnss.last_age_log, Some(at_ms(10_000)));
        gate.gnss.sanitize(&old, at_ms(80_000));
        assert_eq!(gate.gnss.last_age_log, Some(at_ms(80_000)));
    }

    #[test]
    fn the_activity_mode_does_not_decide_positions() {
        for power in [PowerState::Drive, PowerState::Ready, PowerState::Charging] {
            let (id, mut gate) = gate();
            let frame = |ms: i64, lat: f64| {
                let mut event = fix(id, at_ms(ms), lat, 0.0);
                event.power_state = Some(power.clone());
                event
            };
            assert!(persists(&mut gate, &frame(0, BASE_LAT)));
            assert!(!persists(&mut gate, &frame(60_000, BASE_LAT + 0.00054)));
            assert!(persists(&mut gate, &frame(120_000, BASE_LAT + 0.00135)));
        }
    }

    #[test]
    fn invalid_or_repeated_readings_are_dropped_with_the_bearing() {
        let (id, mut gate) = gate();
        assert!(persists(&mut gate, &fix(id, at_ms(60_000), BASE_LAT, 30.0)));

        let mut replay = event(id, at_ms(61_000), PowerState::Drive);
        replay.latitude = Some(STALE_LAT);
        replay.longitude = Some(STALE_LON);
        replay.altitude_m = Some(5.0);
        replay.location_ts = Some(at_ms(10_000));
        replay.speed_mph = Some(0.0);
        replay.speed_mph_ts = Some(at_ms(10_000));
        replay.heading_deg = Some(STALE_HEADING);
        replay.odometer_miles = Some(5.0);
        let row = gate.gnss.sanitize(&replay, at_ms(61_000));
        assert_eq!(
            (row.latitude, row.longitude, row.altitude_m, row.location_ts),
            (None, None, None, None)
        );
        assert_eq!((row.speed_mph, row.speed_mph_ts), (None, None));
        assert_eq!(row.odometer_miles, Some(5.0), "other fields are untouched");
        assert_eq!(replay.latitude, Some(STALE_LAT), "the original is intact");

        // A bearing alone has no position to ride with; with one, it stays.
        let mut bearing = event(id, at_ms(62_000), PowerState::Drive);
        bearing.heading_deg = Some(120.0);
        assert_eq!(
            gate.gnss.sanitize(&bearing, at_ms(62_000)).heading_deg,
            None
        );
        let kept = fix(id, at_ms(63_000), BASE_LAT + KM_LAT, 30.0);
        assert_eq!(
            gate.gnss.sanitize(&kept, at_ms(63_000)).heading_deg,
            Some(94.0)
        );
    }

    #[test]
    fn speed_and_position_are_judged_on_their_own_clocks() {
        let (id, mut gate) = gate();
        assert!(persists(&mut gate, &fix(id, at_ms(60_000), BASE_LAT, 30.0)));
        let mut mixed = event(id, at_ms(70_000), PowerState::Drive);
        mixed.latitude = Some(BASE_LAT + KM_LAT);
        mixed.longitude = Some(BASE_LON);
        mixed.location_ts = Some(at_ms(65_000));
        mixed.speed_mph = Some(0.0);
        mixed.speed_mph_ts = Some(at_ms(1_000));
        let row = gate.gnss.sanitize(&mixed, at_ms(70_000));
        assert_eq!(row.latitude, Some(BASE_LAT + KM_LAT));
        assert_eq!(row.speed_mph, None);
    }

    #[test]
    fn a_frozen_location_that_rolls_over_at_midnight_is_not_stored() {
        let (id, mut gate) = gate();
        let before = Utc.with_ymd_and_hms(2026, 12, 14, 23, 59, 50).unwrap();
        assert!(persists(&mut gate, &fix(id, before, BASE_LAT, 30.0)));
        // At 00:15 a legacy frame still reports 00:00:00, "later" than the
        // last stored fix but fifteen minutes old.
        let midnight = Utc.with_ymd_and_hms(2026, 12, 15, 0, 0, 0).unwrap();
        let now = Utc.with_ymd_and_hms(2026, 12, 15, 0, 15, 0).unwrap();
        let mut frozen = event(id, now, PowerState::Drive);
        frozen.latitude = Some(STALE_LAT);
        frozen.longitude = Some(STALE_LON);
        frozen.location_ts = Some(midnight);
        assert_eq!(gate.gnss.sanitize(&frozen, now).latitude, None);
    }

    #[test]
    fn a_future_dated_fix_is_dropped_and_does_not_block_later_fixes() {
        let (id, mut gate) = gate();
        // Legacy frames date themselves by their newest field: all in the future.
        let bad = fix(id, at_ms(11 * 60_000), BASE_LAT, 30.0);
        let row = gate.gnss.sanitize(&bad, t0());
        assert_eq!(
            (row.latitude, row.speed_mph, row.heading_deg),
            (None, None, None)
        );
        assert!(persists(&mut gate, &fix(id, at_ms(1_000), BASE_LAT, 30.0)));
        // Ten minutes ahead of arrival is the edge of valid.
        let edge = fix(id, at_ms(601_000), BASE_LAT + KM_LAT, 30.0);
        assert_eq!(
            gate.gnss.sanitize(&edge, at_ms(1_000)).latitude,
            Some(BASE_LAT + KM_LAT)
        );
    }

    #[test]
    fn a_failed_seed_still_rejects_a_replayed_old_full_frame() {
        let (id, mut gate) = gate();
        gate.gnss = GnssClock::default();
        let mut frozen = event(id, at_ms(600_000), PowerState::Drive);
        frozen.latitude = Some(STALE_LAT);
        frozen.longitude = Some(STALE_LON);
        frozen.location_ts = Some(t0() - Duration::hours(18));
        frozen.speed_mph = Some(0.0);
        frozen.speed_mph_ts = Some(t0() - Duration::days(100));
        frozen.heading_deg = Some(STALE_HEADING);
        let (_, row) = step(&mut gate, &frozen, at_ms(600_000));
        assert_eq!(
            (row.latitude, row.speed_mph, row.heading_deg),
            (None, None, None)
        );
    }

    #[test]
    fn a_restart_starts_from_the_newest_known_fix_and_speed() {
        let (id, mut gate) = gate();
        gate.gnss = GnssClock::from_row(
            (
                Some(BASE_LAT),
                Some(BASE_LON),
                Some(at_ms(60_000)),
                Some(at_ms(60_000)),
            ),
            at_ms(70_000),
        );
        // Not older than the window, yet not newer than the seeded fix.
        let mut replay = event(id, at_ms(80_000), PowerState::Drive);
        replay.latitude = Some(STALE_LAT);
        replay.longitude = Some(STALE_LON);
        replay.location_ts = Some(at_ms(50_000));
        replay.speed_mph = Some(0.0);
        replay.speed_mph_ts = Some(at_ms(50_000));
        let row = gate.gnss.sanitize(&replay, at_ms(80_000));
        assert_eq!((row.latitude, row.speed_mph), (None, None));
        // The seeded position is the last stored one: a stopped fix 10 m
        // away, long after, is skipped.
        let mut first = event(id, at_ms(100_000), PowerState::Drive);
        first.odometer_miles = Some(1.0);
        first.speed_mph = Some(0.0);
        first.speed_mph_ts = Some(at_ms(100_000));
        assert!(persists(&mut gate, &first));
        assert!(!persists(
            &mut gate,
            &fix(id, at_ms(120_000), BASE_LAT + 0.0001, 0.0)
        ));
    }

    #[test]
    fn a_seeded_time_ahead_of_now_is_ignored() {
        let now = at_ms(0);
        let ahead = now + Duration::minutes(11);
        let clock = GnssClock::from_row(
            (Some(BASE_LAT), Some(BASE_LON), Some(ahead), Some(ahead)),
            now,
        );
        assert!(clock.newest_fix_at.is_none() && clock.newest_speed_at.is_none());
        assert!(clock.stored.is_none());
        let edge = now + Duration::minutes(10);
        let kept =
            GnssClock::from_row((Some(BASE_LAT), Some(BASE_LON), Some(edge), Some(now)), now);
        assert!(kept.stored.is_some() && kept.newest_speed_at.is_some());
    }

    #[test]
    fn the_clocks_advance_even_when_the_gate_is_bypassed() {
        // RIVIAMIGO_SUPPRESS_DUPLICATE_TELEMETRY=false never calls decide().
        let (id, mut gate) = gate();
        let seen = fix(id, at_ms(60_000), BASE_LAT, 30.0);
        assert_eq!(
            gate.gnss.sanitize(&seen, at_ms(60_000)).latitude,
            Some(BASE_LAT)
        );
        let mut replay = fix(id, at_ms(61_000), STALE_LAT, 0.0);
        replay.location_ts = Some(at_ms(59_000));
        replay.speed_mph_ts = Some(at_ms(59_000));
        let row = gate.gnss.sanitize(&replay, at_ms(61_000));
        assert_eq!((row.latitude, row.speed_mph), (None, None));
    }

    /// Replays the timing of the issue #158 capture with synthetic data:
    /// legacy odometer rows every ~10 s while driving, a legacy full frame
    /// every ~3 minutes that replays a frozen position and speed, re-sent
    /// snapshots, and a Parallax fix each minute that arrives about 10 s late
    /// from minute 8. The vehicle is parked outside minutes 7 to 16.
    #[test]
    fn issue_158_capture_timing_stores_every_moving_fix_and_no_stale_reading() {
        let (id, mut gate) = gate();
        let minute_ms = 60_000_i64;
        let (drive_first, drive_last) = (7_i64, 16_i64);
        let moving = |minute: i64| (drive_first..=drive_last).contains(&minute);
        let power = |ms: i64| {
            if moving(ms / minute_ms) {
                PowerState::Drive
            } else {
                PowerState::Ready
            }
        };
        let lat_at = |minute: i64| {
            BASE_LAT
                + KM_LAT * (minute.clamp(drive_first - 1, drive_last) - (drive_first - 1)) as f64
        };
        let odometer_at = |ms: i64| {
            1_000.0
                + 0.0972
                    * (0..=ms / 10_000)
                        .filter(|tick| moving(tick * 10_000 / minute_ms))
                        .count() as f64
        };

        #[derive(Clone, Copy, PartialEq)]
        enum Kind {
            Fix(i64),
            Legacy,
            Snapshot,
        }
        let mut frames: Vec<(i64, Kind, TelemetryEvent)> = Vec::new();
        let mut expected_legacy_rows = 0;
        let (mut last_odometer, mut last_power) = (None, None);
        for tick in 0..(20 * minute_ms / 10_000) {
            let ms = tick * 10_000;
            let mut frame = event(id, at_ms(ms), power(ms));
            frame.odometer_miles = Some(odometer_at(ms));
            if tick == 0 {
                frame.battery_level = Some(80.0);
            }
            if tick == 0 || last_odometer != frame.odometer_miles || last_power != Some(power(ms)) {
                expected_legacy_rows += 1;
            }
            (last_odometer, last_power) = (frame.odometer_miles, Some(power(ms)));
            frames.push((ms, Kind::Legacy, frame));
        }
        for minute in (3..20).step_by(3) {
            let ms = minute * minute_ms + 39_000;
            let mut frame = event(id, at_ms(ms), power(ms));
            frame.latitude = Some(STALE_LAT);
            frame.longitude = Some(STALE_LON);
            frame.location_ts = Some(t0() - Duration::hours(18));
            frame.speed_mph = Some(0.0);
            frame.speed_mph_ts = Some(t0() - Duration::days(100));
            frame.heading_deg = Some(STALE_HEADING);
            frame.battery_level = Some(80.0);
            frame.odometer_miles = Some(odometer_at(ms));
            frames.push((ms, Kind::Legacy, frame));
        }
        for minute in [5_i64, 11] {
            // A re-sent snapshot dated by the vehicle's original, older time.
            let ms = minute * minute_ms + 20_000;
            let mut frame = event(id, at_ms(ms), power(ms));
            frame.latitude = Some(STALE_LAT);
            frame.longitude = Some(STALE_LON);
            frame.location_ts = Some(at_ms(1_000));
            frames.push((ms, Kind::Snapshot, frame));
        }
        for minute in 0..20_i64 {
            let fix_ms = minute * minute_ms + 14_900;
            let lag = if minute >= 8 { 10_000 } else { 200 };
            let speed = if moving(minute) { 35.0 } else { 0.0 };
            let mut frame = fix(id, at_ms(fix_ms), lat_at(minute), speed);
            frame.power_state = Some(power(fix_ms));
            frames.push((fix_ms + lag, Kind::Fix(minute), frame));
        }
        frames.sort_by_key(|(arrival, _, _)| *arrival);

        let (mut stored_fixes, mut stored_legacy) = (Vec::new(), 0);
        for (arrival, kind, frame) in &frames {
            if *kind == Kind::Snapshot {
                continue; // snapshots bypass the gate (`is_snapshot` in worker.rs)
            }
            let (decision, row) = step(&mut gate, frame, at_ms(*arrival));
            if decision != PersistenceDecision::Persist {
                continue;
            }
            assert_ne!(row.latitude, Some(STALE_LAT), "stale position written");
            assert_ne!(
                row.heading_deg,
                Some(STALE_HEADING),
                "stale bearing written"
            );
            assert!(
                row.location_ts.is_none_or(|at| at >= at_ms(0))
                    && row.speed_mph_ts.is_none_or(|at| at >= at_ms(0)),
                "stale reading written"
            );
            match kind {
                Kind::Fix(minute) => stored_fixes.push(*minute),
                _ => {
                    stored_legacy += 1;
                    assert_eq!((row.latitude, row.speed_mph), (None, None));
                }
            }
        }

        // The first fix, every moving one and the stop; later parked fixes are skipped.
        let mut expected_fixes = vec![0];
        expected_fixes.extend(drive_first..=drive_last);
        expected_fixes.push(drive_last + 1); // the stop
        assert_eq!(stored_fixes, expected_fixes);
        assert_eq!(
            stored_legacy, expected_legacy_rows,
            "legacy rows are the odometer and power changes and nothing more"
        );
    }
}
