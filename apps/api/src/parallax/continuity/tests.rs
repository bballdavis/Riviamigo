use chrono::Timelike;

use super::*;
use crate::parallax::touch_collector_heartbeat;
use crate::services::charge_energy::db_tests::{seed_vehicle, test_pool};
use crate::services::trip_drive_data::settle;

/// One vehicle, its collector, and a clock that starts six hours ago.
struct Feed {
    pool: PgPool,
    vehicle: Uuid,
    start: DateTime<Utc>,
    seen: CollectorMemory,
}

impl Feed {
    async fn new(pool: PgPool) -> Self {
        let vehicle = seed_vehicle(&pool).await;
        sqlx::query(
            "INSERT INTO riviamigo.parallax_collector_state (vehicle_id, status) VALUES ($1, 'connected')",
        )
        .bind(vehicle)
        .execute(&pool)
        .await
        .unwrap();
        Self {
            pool,
            vehicle,
            start: (Utc::now() - Duration::hours(6))
                .with_nanosecond(0)
                .unwrap(),
            seen: CollectorMemory::default(),
        }
    }

    fn at(&self, minute: i64) -> DateTime<Utc> {
        self.start + Duration::minutes(minute)
    }

    /// The vehicle reports something at `minute`.
    async fn reports(&mut self, minute: i64) {
        let at = self.at(minute);
        record_heard(&self.pool, self.vehicle, at, &mut self.seen).await;
        record_news(&self.pool, self.vehicle, at, at, &mut self.seen).await;
        record_vehicle_reported(&self.pool, self.vehicle, at, &mut self.seen).await;
    }

    /// The socket re-sends what it had, every minute, and nothing new.
    async fn only_repeats(&mut self, from: i64, to: i64) {
        for minute in from..=to {
            let at = self.at(minute);
            record_heard(&self.pool, self.vehicle, at, &mut self.seen).await;
        }
    }

    /// A frame arrives at `minute` that this run has not seen, dated `dated`.
    async fn unseen_snapshot(&mut self, minute: i64, dated: i64) {
        let (at, dated) = (self.at(minute), self.at(dated));
        record_heard(&self.pool, self.vehicle, at, &mut self.seen).await;
        record_news(&self.pool, self.vehicle, dated, at, &mut self.seen).await;
        record_vehicle_reported(&self.pool, self.vehicle, dated, &mut self.seen).await;
    }

    async fn trailer(&mut self, connected: bool, changed: i64) {
        let at = self.at(changed);
        self.seen
            .drive_data
            .store_trailer(&self.pool, self.vehicle, connected, at)
            .await
            .unwrap();
    }

    async fn heartbeat(&mut self, minute: i64) {
        let at = self.at(minute);
        let heard_at = self.seen.continuity.heard_at();
        touch_collector_heartbeat(&self.pool, self.vehicle, heard_at, &mut Default::default())
            .await
            .unwrap();
        settle_late_trips(&self.pool, self.vehicle, at, &mut self.seen).await;
    }

    async fn drives(&self, from: i64, to: i64) -> Uuid {
        let trip = sqlx::query_scalar(
            "INSERT INTO riviamigo.trips (vehicle_id, started_at, ended_at, duration_seconds)
             VALUES ($1, $2, $3, 1200) RETURNING id",
        )
        .bind(self.vehicle)
        .bind(self.at(from))
        .bind(self.at(to))
        .fetch_one(&self.pool)
        .await
        .unwrap();
        // The main feed sees the vehicle move whatever Parallax does.
        for minute in from..to {
            sqlx::query(
                "INSERT INTO timeseries.telemetry (vehicle_id, ts, speed_mph) VALUES ($1, $2, 40)",
            )
            .bind(self.vehicle)
            .bind(self.at(minute))
            .execute(&self.pool)
            .await
            .unwrap();
        }
        settle(&self.pool, trip).await.unwrap();
        trip
    }

    async fn towed(&self, trip: Uuid) -> Option<bool> {
        sqlx::query_scalar("SELECT trailer_connected FROM riviamigo.trips WHERE id = $1")
            .bind(trip)
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }

    async fn stored(&self) -> Vec<Option<String>> {
        sqlx::query_scalar(
            "SELECT value FROM timeseries.vehicle_drive_state_changes
             WHERE vehicle_id = $1 ORDER BY source_at",
        )
        .bind(self.vehicle)
        .fetch_all(&self.pool)
        .await
        .unwrap()
    }
}

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn a_state_unchanged_since_before_an_outage_held_all_through_it() {
    let (_database, pool) = test_pool("riviamigo_feed_gap_same_test").await;
    let mut feed = Feed::new(pool).await;
    feed.reports(0).await;
    feed.trailer(true, -30).await;
    feed.heartbeat(1).await;

    // Driven while the feed was down: nobody can tell yet.
    let trip = feed.drives(60, 80).await;
    assert_eq!(feed.towed(trip).await, None);

    // Back, but the trailer has not been heard of again.
    feed.reports(90).await;
    feed.heartbeat(90).await;
    assert_eq!(feed.towed(trip).await, None);

    feed.trailer(true, -30).await;
    feed.heartbeat(91).await;
    assert_eq!(feed.towed(trip).await, Some(true));
    assert_eq!(feed.stored().await, [Some("true".to_owned())]);
    feed.pool.close().await;
}

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn a_state_that_changed_during_an_outage_leaves_the_gap_unknown() {
    let (_database, pool) = test_pool("riviamigo_feed_gap_changed_test").await;
    let mut feed = Feed::new(pool).await;
    feed.reports(0).await;
    feed.trailer(false, -30).await;
    let trip = feed.drives(60, 80).await;

    // A trailer came and went meanwhile: off again, but only since minute 85.
    feed.reports(90).await;
    feed.trailer(false, 85).await;
    feed.heartbeat(90).await;
    assert_eq!(feed.towed(trip).await, None);
    for minute in [96, 106, 115] {
        feed.reports(minute).await;
    }
    let after = feed.drives(95, 115).await;
    assert_eq!(feed.towed(after).await, Some(false));

    // The same after a second outage, across a restart, however long it was.
    feed.heartbeat(116).await;
    let later = feed.drives(200, 220).await;
    feed.seen = CollectorMemory::default();
    feed.reports(300).await;
    feed.trailer(true, 290).await;
    feed.heartbeat(300).await;
    assert_eq!(feed.towed(trip).await, None);
    assert_eq!(feed.towed(after).await, Some(false));
    assert_eq!(feed.towed(later).await, None);
    feed.pool.close().await;
}

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn a_sleeping_vehicle_is_not_an_outage() {
    let (_database, pool) = test_pool("riviamigo_feed_asleep_test").await;
    let mut feed = Feed::new(pool).await;
    feed.reports(0).await;
    feed.trailer(true, -30).await;
    // The watchdog asks again every ten minutes and gets the same snapshot.
    for minute in (10..=180).step_by(10) {
        let at = feed.at(minute);
        record_heard(&feed.pool, feed.vehicle, at, &mut feed.seen).await;
    }
    feed.reports(185).await;
    let trip = feed.drives(186, 206).await;
    for minute in 186..=206 {
        feed.reports(minute).await;
    }
    feed.heartbeat(207).await;
    assert_eq!(feed.towed(trip).await, Some(true));
    assert_eq!(feed.stored().await, [Some("true".to_owned())]);
    feed.pool.close().await;
}

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn an_unchanged_state_gets_past_the_repeat_check_after_an_outage() {
    let (_database, pool) = test_pool("riviamigo_feed_repeat_test").await;
    let mut feed = Feed::new(pool).await;
    let changed = feed.at(-30);
    feed.reports(0).await;
    feed.seen
        .remember(drive_data::TRAILER_TOPIC, changed, b"same");
    feed.seen
        .remember("dynamics.vehicle.gear", changed, b"same");
    feed.reports(5).await;
    assert!(feed
        .seen
        .is_repeat(drive_data::TRAILER_TOPIC, changed, b"same"));
    feed.reports(60).await;
    assert!(!feed
        .seen
        .is_repeat(drive_data::TRAILER_TOPIC, changed, b"same"));
    assert!(feed
        .seen
        .is_repeat("dynamics.vehicle.gear", changed, b"same"));
    feed.pool.close().await;
}

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn a_live_feed_repeating_itself_counts_over_a_quiet_one() {
    let (_database, pool) = test_pool("riviamigo_feed_live_repeat_test").await;
    let vehicle = seed_vehicle(&pool).await;
    let at = |minute: i64| Utc::now() - Duration::hours(6) + Duration::minutes(minute);
    use crate::services::drive_state::{flag, Signal, Source, StateRecorder};
    let mut parallax = StateRecorder::new(Source::Parallax);
    let mut main_feed = StateRecorder::new(Source::VehicleState);
    let regen = Signal::RegenLimitedCold;
    let first = parallax.observe(&pool, vehicle, regen, flag(true), at(0));
    assert!(first.await.unwrap().is_some());
    let ended = main_feed.observe(&pool, vehicle, regen, flag(false), at(30));
    assert!(ended.await.unwrap().is_some());
    // Said again at once it adds nothing; hours later it is news.
    let at_once = main_feed.observe(&pool, vehicle, regen, flag(false), at(32));
    assert_eq!(at_once.await.unwrap(), None);
    let next_day = parallax.observe(&pool, vehicle, regen, flag(true), at(300));
    assert!(next_day.await.unwrap().is_some());
    pool.close().await;
}

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn a_drive_heard_only_as_repeats_is_an_outage() {
    let (_database, pool) = test_pool("riviamigo_feed_stale_test").await;
    let mut feed = Feed::new(pool).await;
    feed.reports(0).await;
    feed.trailer(false, -30).await;
    feed.only_repeats(1, 180).await;
    // A trailer was on for this drive, and off again at minute 175.
    let towing = feed.drives(60, 90).await;
    assert_eq!(feed.towed(towing).await, None);

    // The first thing told is the change itself, before anything live.
    feed.reports(180).await;
    feed.trailer(false, 175).await;
    feed.reports(181).await;
    feed.heartbeat(181).await;
    assert_eq!(feed.towed(towing).await, None);
    assert_eq!(
        feed.stored().await,
        [Some("false".to_owned()), None, Some("false".to_owned())]
    );
    feed.pool.close().await;
}

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn a_state_unchanged_through_a_drive_heard_only_as_repeats_is_restored() {
    let (_database, pool) = test_pool("riviamigo_feed_stale_same_test").await;
    let mut feed = Feed::new(pool).await;
    let changed = feed.at(-30);
    feed.reports(0).await;
    feed.trailer(true, -30).await;
    feed.seen
        .remember(drive_data::TRAILER_TOPIC, changed, b"same");
    feed.only_repeats(1, 119).await;
    let trip = feed.drives(60, 90).await;

    // Also across a restart, when only the database knows the last report.
    feed.heartbeat(119).await;
    feed.seen.continuity.news = None;
    feed.reports(120).await;
    feed.heartbeat(120).await;
    assert_eq!(feed.towed(trip).await, None);
    assert!(!feed
        .seen
        .is_repeat(drive_data::TRAILER_TOPIC, changed, b"same"));

    feed.trailer(true, -30).await;
    feed.heartbeat(121).await;
    assert_eq!(feed.towed(trip).await, Some(true));
    assert_eq!(feed.stored().await, [Some("true".to_owned())]);
    feed.pool.close().await;
}

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn an_outage_noticed_late_leaves_what_was_told_since() {
    let (_database, pool) = test_pool("riviamigo_feed_late_mark_test").await;
    let mut feed = Feed::new(pool).await;
    feed.reports(0).await;
    feed.trailer(true, -30).await;
    let trip = feed.drives(60, 90).await;
    // The new state was stored before the gap could be.
    feed.trailer(false, 115).await;
    let since = feed.at(0);
    feed.seen
        .drive_data
        .feed_was_down(&feed.pool, feed.vehicle, since)
        .await
        .unwrap();
    feed.reports(120).await;
    feed.heartbeat(120).await;
    assert_eq!(feed.towed(trip).await, None);
    assert_eq!(
        feed.stored().await,
        [Some("true".to_owned()), None, Some("false".to_owned())]
    );
    feed.pool.close().await;
}

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn a_restart_among_repeats_does_not_hide_the_missed_drive() {
    let (_database, pool) = test_pool("riviamigo_feed_stale_restart_test").await;
    let mut feed = Feed::new(pool).await;
    feed.reports(0).await;
    feed.trailer(false, -30).await;
    let towing = feed.drives(60, 90).await;
    feed.only_repeats(1, 119).await;
    feed.heartbeat(119).await;

    // Rivian still sends the old snapshots, and to a new run they look new.
    feed.seen = CollectorMemory::default();
    for dated in [-30, 0] {
        feed.unseen_snapshot(120, dated).await;
    }
    feed.trailer(false, -30).await;
    feed.only_repeats(121, 180).await;
    feed.unseen_snapshot(180, 175).await;
    feed.trailer(false, 175).await;
    feed.heartbeat(180).await;
    assert_eq!(feed.towed(towing).await, None);
    feed.pool.close().await;
}

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn a_vehicle_without_a_speed_still_shows_it_drove() {
    let (_database, pool) = test_pool("riviamigo_feed_no_speed_test").await;
    let feed = Feed::new(pool).await;
    let drove =
        |from: i64, to: i64| drove_between(&feed.pool, feed.vehicle, feed.at(from), feed.at(to));
    for (minute, miles) in [(10, 100.0), (20, 100.0), (30, 104.0)] {
        sqlx::query(
            "INSERT INTO timeseries.telemetry (vehicle_id, ts, odometer_miles) VALUES ($1, $2, $3)",
        )
        .bind(feed.vehicle)
        .bind(feed.at(minute))
        .bind(miles)
        .execute(&feed.pool)
        .await
        .unwrap();
    }
    assert!(!drove(5, 25).await.unwrap());
    assert!(drove(5, 40).await.unwrap());

    sqlx::query("INSERT INTO riviamigo.trips (vehicle_id, started_at, ended_at, duration_seconds) VALUES ($1, $2, $3, 600)")
        .bind(feed.vehicle)
        .bind(feed.at(50))
        .bind(feed.at(60))
        .execute(&feed.pool)
        .await
        .unwrap();
    assert!(drove(45, 70).await.unwrap());
    assert!(!drove(61, 90).await.unwrap());
    feed.pool.close().await;
}
