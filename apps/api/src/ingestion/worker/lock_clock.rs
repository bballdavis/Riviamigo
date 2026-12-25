//! Lock readings keep their own source timestamps (issue #288).
//!
//! `vehicle_latest_status` and the live stream hold the last lock value they
//! are given, so a delayed older "locked" used to replace a newer "unlocked".
//! Each lock is judged only against its own previous reading: a gear, power or
//! door report says nothing about a lock, and never makes one stale.

use chrono::{DateTime, Duration, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use crate::models::telemetry::TelemetryEvent;

/// Vehicle clocks may run slightly ahead of ours, the same allowance
/// `parallax.rs` makes. A time further ahead is wrong.
const FUTURE_TOLERANCE: Duration = Duration::seconds(30);
/// How far back in history a restarted worker looks for the last unlock.
const SEED_WINDOW: Duration = Duration::days(7);
const LOCK_COUNT: usize = 10;

/// For each lock whose stored status is unlocked, the time of the first
/// unlocked row after its last locked one. Later repeats are passed over: a
/// legacy row is dated by the newest field in its frame, not by the lock.
const SEED_SQL: &str = r#"
WITH reading AS (
    SELECT t.ts, l.name, l.locked
    FROM timeseries.telemetry t
    JOIN riviamigo.vehicle_latest_status s ON s.vehicle_id = t.vehicle_id
    CROSS JOIN LATERAL (VALUES
        ('door_front_left_locked', t.door_front_left_locked, s.door_front_left_locked),
        ('door_front_right_locked', t.door_front_right_locked, s.door_front_right_locked),
        ('door_rear_left_locked', t.door_rear_left_locked, s.door_rear_left_locked),
        ('door_rear_right_locked', t.door_rear_right_locked, s.door_rear_right_locked),
        ('closure_frunk_locked', t.closure_frunk_locked, s.closure_frunk_locked),
        ('closure_liftgate_locked', t.closure_liftgate_locked, s.closure_liftgate_locked),
        ('closure_tailgate_locked', t.closure_tailgate_locked, s.closure_tailgate_locked),
        ('tonneau_locked', t.tonneau_locked, s.tonneau_locked),
        ('side_bin_left_locked', t.side_bin_left_locked, s.side_bin_left_locked),
        ('side_bin_right_locked', t.side_bin_right_locked, s.side_bin_right_locked)
    ) AS l (name, locked, stored)
    WHERE t.vehicle_id = $1 AND t.import_id IS NULL AND t.ts > $2 AND t.ts <= $3
      AND l.locked IS NOT NULL AND l.stored IS FALSE
), last_locked AS (
    SELECT name, max(ts) FILTER (WHERE locked) AS ts FROM reading GROUP BY name
)
SELECT r.name, min(r.ts)
FROM reading r JOIN last_locked USING (name)
WHERE NOT r.locked AND (last_locked.ts IS NULL OR r.ts > last_locked.ts)
GROUP BY r.name"#;

/// The two times of an accepted reading. A lock must be no older by its source
/// time, which keeps the order of readings that are all ahead of a slow server
/// clock. For an unlock it is enough to be no older once both are capped at
/// their arrival, so a lock dated ahead cannot hold it off.
#[derive(Clone, Copy, Debug)]
struct Seen {
    source: DateTime<Utc>,
    arrival_capped: DateTime<Utc>,
}

/// The last reading accepted for each lock.
#[derive(Debug, Default)]
pub(super) struct LockClock {
    newest: [Option<Seen>; LOCK_COUNT],
}

fn locks(event: &mut TelemetryEvent) -> [(&'static str, &mut Option<bool>); LOCK_COUNT] {
    [
        ("door_front_left_locked", &mut event.door_front_left_locked),
        (
            "door_front_right_locked",
            &mut event.door_front_right_locked,
        ),
        ("door_rear_left_locked", &mut event.door_rear_left_locked),
        ("door_rear_right_locked", &mut event.door_rear_right_locked),
        ("closure_frunk_locked", &mut event.closure_frunk_locked),
        (
            "closure_liftgate_locked",
            &mut event.closure_liftgate_locked,
        ),
        (
            "closure_tailgate_locked",
            &mut event.closure_tailgate_locked,
        ),
        ("tonneau_locked", &mut event.tonneau_locked),
        ("side_bin_left_locked", &mut event.side_bin_left_locked),
        ("side_bin_right_locked", &mut event.side_bin_right_locked),
    ]
}

impl LockClock {
    /// Start from the unlocks in stored history, so the first frames after a
    /// restart cannot replace one with an older lock. Only an unlock is
    /// remembered: history dates a lock too loosely to hold an unlock off.
    pub(super) async fn seeded(pool: &PgPool, vehicle_id: Uuid, now: DateTime<Utc>) -> Self {
        let mut clock = Self::default();
        let unlocks = sqlx::query_as::<_, (String, DateTime<Utc>)>(SEED_SQL)
            .bind(vehicle_id)
            .bind(now - SEED_WINDOW)
            .bind(now + FUTURE_TOLERANCE)
            .fetch_all(pool)
            .await;
        match unlocks {
            Ok(unlocks) => {
                let mut blank = super::blank_event(vehicle_id, now);
                for ((name, _), newest) in locks(&mut blank).iter().zip(clock.newest.iter_mut()) {
                    *newest = unlocks
                        .iter()
                        .find(|(lock, _)| lock == name)
                        .map(|(_, at)| Seen {
                            source: *at,
                            arrival_capped: (*at).min(now),
                        });
                }
            }
            Err(error) => {
                tracing::warn!(vehicle_id=%vehicle_id, error=%error, "lock clock seed failed; starting empty");
            }
        }
        clock
    }

    /// Removes every lock reading older than one already seen for that lock.
    ///
    /// A reading is dated by its own timestamp in `event.lock_times` (legacy
    /// frames, whose `ts` is the newest time of any field in the frame), else
    /// by `snapshot_source_at` (a re-sent Parallax snapshot, whose `ts` is when
    /// it was learned), else by the frame's `ts`.
    pub(super) fn observe(
        &mut self,
        event: &mut TelemetryEvent,
        snapshot_source_at: Option<DateTime<Utc>>,
        received_at: DateTime<Utc>,
    ) {
        let own_times = event.lock_times.take().unwrap_or_default();
        let frame_at = snapshot_source_at.unwrap_or(event.ts);
        let mut dropped = 0_usize;
        for ((name, locked), newest) in locks(event).into_iter().zip(self.newest.iter_mut()) {
            if locked.is_none() {
                continue;
            }
            let dated_at = own_times.get(name).copied().unwrap_or(frame_at);
            let wrong_time = dated_at > received_at + FUTURE_TOLERANCE;
            let reading = Seen {
                source: if wrong_time { received_at } else { dated_at },
                arrival_capped: dated_at.min(received_at),
            };
            let newer = newest.is_none_or(|seen| {
                reading.source >= seen.source
                    || (*locked == Some(false) && reading.arrival_capped >= seen.arrival_capped)
            });
            if !newer {
                *locked = None;
                dropped += 1;
            } else if !(wrong_time && *locked == Some(true)) {
                // A lock with a wrong time is shown but proves no order, so an
                // unlock that arrives after it is always believed.
                *newest = Some(reading);
            }
        }
        if dropped > 0 {
            tracing::trace!(
                vehicle_id = %event.vehicle_id,
                count = dropped,
                reason = "older_than_newest",
                "lock readings dropped"
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::{
        blank_event, build_snapshot, upsert_latest_status, write_telemetry, PersistenceDecision,
        TelemetryPersistenceGate,
    };
    use super::*;
    use crate::services::charge_energy::db_tests::{seed_vehicle, test_pool};

    type Doors = [Option<bool>; 4];

    /// Offsets inside one clock second, as in the issue.
    fn at_ms(ms: i64) -> DateTime<Utc> {
        DateTime::<Utc>::from_timestamp(1_800_000_000, 0).unwrap() + Duration::milliseconds(ms)
    }

    fn lock_frame(vehicle: Uuid, ms: i64, doors: Doors) -> TelemetryEvent {
        let mut event = blank_event(vehicle, at_ms(ms));
        set_doors(&mut event, doors);
        event
    }

    fn set_doors(event: &mut TelemetryEvent, doors: Doors) {
        [
            event.door_front_left_locked,
            event.door_front_right_locked,
            event.door_rear_left_locked,
            event.door_rear_right_locked,
        ] = doors;
    }

    fn doors(event: &TelemetryEvent) -> Doors {
        [
            event.door_front_left_locked,
            event.door_front_right_locked,
            event.door_rear_left_locked,
            event.door_rear_right_locked,
        ]
    }

    fn front_left(vehicle: Uuid, ms: i64, locked: bool) -> TelemetryEvent {
        lock_frame(vehicle, ms, [Some(locked), None, None, None])
    }

    fn park(vehicle: Uuid, ms: i64) -> TelemetryEvent {
        let mut event = blank_event(vehicle, at_ms(ms));
        event.gear_status = Some("park".into());
        event.gear_status_ts = Some(at_ms(ms));
        event
    }

    /// One worker's lock clock and history gate in front of the database.
    struct Pipeline {
        pool: PgPool,
        vehicle: Uuid,
        clock: LockClock,
        gate: TelemetryPersistenceGate,
    }

    impl Pipeline {
        async fn new(pool: &PgPool) -> Self {
            let vehicle = seed_vehicle(pool).await;
            Self {
                pool: pool.clone(),
                vehicle,
                clock: LockClock::default(),
                gate: TelemetryPersistenceGate::new(vehicle),
            }
        }

        async fn restart(&mut self) {
            self.clock = LockClock::seeded(&self.pool, self.vehicle, at_ms(5_000)).await;
            self.gate = TelemetryPersistenceGate::new(self.vehicle);
        }

        /// Handles a live frame in the worker's order; returns the live message.
        async fn deliver(&mut self, mut event: TelemetryEvent) -> serde_json::Value {
            self.clock.observe(&mut event, None, at_ms(5_000));
            let live = serde_json::from_str(&build_snapshot(&event, None)).unwrap();
            upsert_latest_status(&self.pool, &event).await.unwrap();
            if self.gate.decide(&event) == PersistenceDecision::Persist {
                write_telemetry(&self.pool, &event, None, None)
                    .await
                    .unwrap();
            }
            live
        }

        async fn status(&self) -> Doors {
            let row: (Option<bool>, Option<bool>, Option<bool>, Option<bool>) = sqlx::query_as(
                "SELECT door_front_left_locked, door_front_right_locked,
                        door_rear_left_locked, door_rear_right_locked
                 FROM riviamigo.vehicle_latest_status WHERE vehicle_id = $1",
            )
            .bind(self.vehicle)
            .fetch_one(&self.pool)
            .await
            .unwrap();
            [row.0, row.1, row.2, row.3]
        }

        async fn front_left_history(&self) -> Vec<(DateTime<Utc>, bool)> {
            sqlx::query_as(
                "SELECT ts, door_front_left_locked FROM timeseries.telemetry
                 WHERE vehicle_id = $1 AND door_front_left_locked IS NOT NULL ORDER BY ts",
            )
            .bind(self.vehicle)
            .fetch_all(&self.pool)
            .await
            .unwrap()
        }
    }

    #[tokio::test]
    #[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
    async fn an_unlock_just_before_park_survives_in_either_order() {
        let (_database, pool) = test_pool("riviamigo_lock_order_test").await;
        for park_first in [false, true] {
            let mut worker = Pipeline::new(&pool).await;
            let vehicle = worker.vehicle;
            worker
                .deliver(lock_frame(vehicle, -60_000, [Some(true); 4]))
                .await;

            let mut frames = [front_left(vehicle, 200, false), park(vehicle, 250)];
            if park_first {
                frames.reverse();
            }
            for frame in frames {
                worker.deliver(frame).await;
            }
            let unlocked = [Some(false), Some(true), Some(true), Some(true)];
            assert_eq!(worker.status().await, unlocked, "park_first={park_first}");

            // A delayed locked report from before the unlock changes nothing,
            // in the stored status, the live stream or history.
            let live = worker.deliver(front_left(vehicle, 100, true)).await;
            assert!(live["data"].get("door_front_left_locked").is_none());
            assert_eq!(worker.status().await, unlocked);
            assert_eq!(
                worker.front_left_history().await,
                vec![(at_ms(-60_000), true), (at_ms(200), false)],
                "the unlock keeps its own time"
            );

            // The other three doors alone do not confirm the front left one.
            worker
                .deliver(lock_frame(
                    vehicle,
                    1_000,
                    [None, Some(true), Some(true), Some(true)],
                ))
                .await;
            assert_eq!(worker.status().await, unlocked);

            // Four fresh reports do.
            worker
                .deliver(lock_frame(vehicle, 2_000, [Some(true); 4]))
                .await;
            assert_eq!(worker.status().await, [Some(true); 4]);
            assert_eq!(
                worker.front_left_history().await.last(),
                Some(&(at_ms(2_000), true))
            );
        }
    }

    #[tokio::test]
    #[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
    async fn park_alone_never_changes_a_lock() {
        let (_database, pool) = test_pool("riviamigo_lock_order_test").await;
        for park_first in [false, true] {
            let mut worker = Pipeline::new(&pool).await;
            let vehicle = worker.vehicle;
            let mut frames = [
                lock_frame(vehicle, 200, [Some(true); 4]),
                park(vehicle, 250),
            ];
            if park_first {
                frames.reverse();
            }
            for frame in frames {
                let parked = frame.gear_status.is_some();
                let live = worker.deliver(frame).await;
                assert_eq!(
                    live["data"].get("door_front_left_locked").is_none(),
                    parked,
                    "a gear frame carries no lock"
                );
            }
            assert_eq!(worker.status().await, [Some(true); 4]);
            assert_eq!(
                worker.front_left_history().await,
                vec![(at_ms(200), true)],
                "no unlock is made up"
            );
        }
    }

    #[test]
    fn a_legacy_frame_is_judged_by_each_locks_own_time() {
        let mut clock = LockClock::default();
        let vehicle = Uuid::nil();
        clock.observe(&mut front_left(vehicle, 200, false), None, at_ms(5_000));

        // The frame's newest field is later than the unlock, its lock is not.
        let mut legacy = lock_frame(vehicle, 900, [Some(true), Some(true), None, None]);
        legacy.lock_times = Some(
            [
                ("door_front_left_locked", at_ms(-60_000)),
                ("door_front_right_locked", at_ms(300)),
            ]
            .into(),
        );
        clock.observe(&mut legacy, None, at_ms(5_000));
        assert_eq!(doors(&legacy), [None, Some(true), None, None]);
    }

    #[test]
    fn a_resent_snapshot_is_dated_by_its_source() {
        let mut clock = LockClock::default();
        let vehicle = Uuid::nil();
        clock.observe(&mut front_left(vehicle, 200, false), None, at_ms(5_000));

        // Re-learned now, but the vehicle said it before the unlock.
        let mut stale = front_left(vehicle, 5_000, true);
        clock.observe(&mut stale, Some(at_ms(-60_000)), at_ms(5_000));
        assert_eq!(doors(&stale), [None; 4]);

        // The same reading again, at the same source time, still stands.
        let mut same = front_left(vehicle, 5_000, false);
        clock.observe(&mut same, Some(at_ms(200)), at_ms(5_000));
        assert_eq!(doors(&same)[0], Some(false));
    }

    #[test]
    fn a_time_ahead_of_ours_does_not_hold_off_a_genuine_unlock() {
        let vehicle = Uuid::nil();
        // Within the tolerance, and far beyond it.
        for ahead_ms in [20_000, 86_400_000] {
            let mut clock = LockClock::default();
            clock.observe(&mut front_left(vehicle, ahead_ms, true), None, at_ms(0));
            let mut unlock = front_left(vehicle, 5_000, false);
            clock.observe(&mut unlock, None, at_ms(5_100));
            assert_eq!(doors(&unlock)[0], Some(false), "{ahead_ms}");
            let mut again = front_left(vehicle, 40_000, false);
            clock.observe(&mut again, Some(at_ms(5_000)), at_ms(40_000));
            assert_eq!(doors(&again)[0], Some(false), "{ahead_ms}");
        }

        // An impossible time says nothing about order, so even an unlock from
        // before that report arrived is believed.
        let mut clock = LockClock::default();
        clock.observe(&mut front_left(vehicle, 86_400_000, true), None, at_ms(0));
        let mut unlock = front_left(vehicle, -1_000, false);
        clock.observe(&mut unlock, None, at_ms(500));
        assert_eq!(doors(&unlock)[0], Some(false));

        // An unlock with an impossible time still outranks an older lock.
        let mut clock = LockClock::default();
        clock.observe(&mut front_left(vehicle, 86_400_000, false), None, at_ms(0));
        let mut stale = front_left(vehicle, -1_000, true);
        clock.observe(&mut stale, None, at_ms(500));
        assert_eq!(doors(&stale)[0], None);
    }

    #[test]
    fn readings_ahead_of_a_slow_server_clock_keep_their_order() {
        // The server is three seconds slow, so both are dated after arrival.
        let mut clock = LockClock::default();
        let vehicle = Uuid::nil();
        clock.observe(&mut front_left(vehicle, 200, false), None, at_ms(-2_700));
        let mut stale = front_left(vehicle, 100, true);
        clock.observe(&mut stale, None, at_ms(-2_600));
        assert_eq!(doors(&stale)[0], None);

        // A lock made after the unlock is still taken.
        let mut fresh = front_left(vehicle, 300, true);
        clock.observe(&mut fresh, None, at_ms(-2_500));
        assert_eq!(doors(&fresh)[0], Some(true));
    }

    #[test]
    fn an_unlock_counts_as_newer_by_source_whatever_its_arrival() {
        // Parallax arrival is taken off the queue, legacy arrival at the
        // socket, so the later unlock can carry the earlier arrival.
        let mut clock = LockClock::default();
        let vehicle = Uuid::nil();
        clock.observe(&mut front_left(vehicle, 1_000, true), None, at_ms(900));
        let mut unlock = front_left(vehicle, 1_100, false);
        clock.observe(&mut unlock, None, at_ms(800));
        assert_eq!(doors(&unlock)[0], Some(false));
        // The lock it replaced does not come back.
        let mut stale = front_left(vehicle, 1_000, true);
        clock.observe(&mut stale, None, at_ms(1_200));
        assert_eq!(doors(&stale)[0], None);
    }

    #[tokio::test]
    #[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
    async fn a_restart_remembers_a_stored_unlock_but_never_blocks_one() {
        let (_database, pool) = test_pool("riviamigo_lock_order_test").await;
        let mut worker = Pipeline::new(&pool).await;
        let vehicle = worker.vehicle;
        worker
            .deliver(lock_frame(vehicle, -60_000, [Some(true); 4]))
            .await;
        worker.deliver(front_left(vehicle, 200, false)).await;
        let unlocked = [Some(false), Some(true), Some(true), Some(true)];

        worker.restart().await;
        // The first full frame still carries the lock from before the unlock.
        let mut legacy = lock_frame(vehicle, 4_000, [Some(true); 4]);
        legacy.lock_times = Some([("door_front_left_locked", at_ms(-60_000))].into());
        worker.deliver(legacy).await;
        assert_eq!(worker.status().await, unlocked);
        assert_eq!(
            worker.front_left_history().await,
            vec![(at_ms(-60_000), true), (at_ms(200), false)]
        );

        // Repeats of the unlock do not push the remembered time later, so a
        // lock made between them is taken.
        let mut repeat = lock_frame(vehicle, 4_500, unlocked);
        repeat.lock_times = Some([("door_front_left_locked", at_ms(200))].into());
        worker.deliver(repeat).await;
        worker.restart().await;
        worker.deliver(front_left(vehicle, 4_200, true)).await;
        assert_eq!(worker.status().await[0], Some(true));

        // A stored lock is not remembered: an unlock is never held off.
        worker.restart().await;
        worker.deliver(front_left(vehicle, 4_100, false)).await;
        assert_eq!(worker.status().await[0], Some(false));
    }
}
