//! A place's session fee is charged once per plug-in (issue #271): which
//! session carries it, how that changes as sessions change, and the one-time
//! recalculation an upgrade runs. Needs the local TimescaleDB.

mod support;

use chrono::{DateTime, Duration, Utc};
use riviamigo_api::db::migrations::run_current_migrations;
use riviamigo_api::services::cost::{
    fill_stored_session_fees, recompute_after_session_removed, recompute_charge_session_cost,
    recompute_charge_session_costs, recompute_charging_costs, reprice_session_fees_per_plug_in,
};
use serde_json::{json, Value};
use sqlx::{postgres::PgPoolOptions, PgPool};
use support::TestDatabase;
use uuid::Uuid;

const FEE: f64 = 0.99;
const NOT_CONNECTED: &str = "chrgr_sts_not_connected";
const CHARGING: &str = "chrgr_sts_connected_charging";
const NO_CHARGE: &str = "chrgr_sts_connected_no_chrg";

fn at(minutes: i64) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339("2026-12-01T08:00:00Z")
        .unwrap()
        .with_timezone(&Utc)
        + Duration::minutes(minutes)
}

struct Fixture {
    _database: TestDatabase,
    pool: PgPool,
    user_id: Uuid,
    vehicle_id: Uuid,
    place_id: Uuid,
    profile_id: Uuid,
}

impl Fixture {
    async fn new(billing_type: &str, rate: f64, tou_periods: Value) -> Self {
        let database = TestDatabase::create("riviamigo_test").await;
        let pool = PgPoolOptions::new()
            .max_connections(4)
            .connect(database.url())
            .await
            .expect("db connect");
        sqlx::migrate!("./migrations")
            .run(&pool)
            .await
            .expect("migrate schema");
        let user_id: Uuid = sqlx::query_scalar(
            "INSERT INTO riviamigo.users (email) VALUES ('fee@example.test') RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .expect("user");
        let vehicle_id: Uuid = sqlx::query_scalar(
            "INSERT INTO riviamigo.vehicles (user_id, rivian_vehicle_id, model, name, battery_capacity_wh)
             VALUES ($1, 'fee-truck', 'R1T', 'Truck', 100000) RETURNING id",
        )
        .bind(user_id)
        .fetch_one(&pool)
        .await
        .expect("vehicle");
        sqlx::query(
            "INSERT INTO riviamigo.vehicle_memberships (vehicle_id, user_id, role, is_default)
             VALUES ($1, $2, 'owner', TRUE)",
        )
        .bind(vehicle_id)
        .bind(user_id)
        .execute(&pool)
        .await
        .expect("membership");
        let profile_id: Uuid = sqlx::query_scalar(
            "INSERT INTO riviamigo.cost_profiles
                 (user_id, name, billing_type, rate, session_fee, timezone, tou_periods)
             VALUES ($1, 'Home', $2, $3, $4, 'UTC', $5) RETURNING id",
        )
        .bind(user_id)
        .bind(billing_type)
        .bind(rate)
        .bind(FEE)
        .bind(tou_periods)
        .fetch_one(&pool)
        .await
        .expect("profile");
        let place_id: Uuid = sqlx::query_scalar(
            "INSERT INTO riviamigo.geofences (user_id, name, latitude, longitude, radius_m, is_home, cost_profile_id)
             VALUES ($1, 'Home', 37.0, -122.0, 100, TRUE, $2) RETURNING id",
        )
        .bind(user_id)
        .bind(profile_id)
        .fetch_one(&pool)
        .await
        .expect("place");
        Self {
            _database: database,
            pool,
            user_id,
            vehicle_id,
            place_id,
            profile_id,
        }
    }

    async fn per_kwh() -> Self {
        Self::new("per_kwh", 0.1, json!([])).await
    }

    /// A finished session at the place, not priced yet.
    async fn session(&self, from: i64, to: i64, kwh: f64) -> Uuid {
        sqlx::query_scalar(
            "INSERT INTO riviamigo.charge_sessions
                 (vehicle_id, started_at, ended_at, source, kwh_added, energy_added_wh, geofence_id, is_home)
             VALUES ($1, $2, $3, 'telemetry', $4, $4 * 1000.0, $5, TRUE) RETURNING id",
        )
        .bind(self.vehicle_id)
        .bind(at(from))
        .bind(at(to))
        .bind(kwh)
        .bind(self.place_id)
        .fetch_one(&self.pool)
        .await
        .expect("session")
    }

    async fn status(&self, minute: i64, status: &str) {
        sqlx::query(
            "INSERT INTO timeseries.telemetry (vehicle_id, ts, charger_status) VALUES ($1, $2, $3)",
        )
        .bind(self.vehicle_id)
        .bind(at(minute))
        .bind(status)
        .execute(&self.pool)
        .await
        .expect("status");
    }

    /// A session with the statuses the vehicle reports around it.
    async fn charge(&self, from: i64, to: i64, kwh: f64) -> Uuid {
        self.status(from, CHARGING).await;
        self.status(to, NO_CHARGE).await;
        self.session(from, to, kwh).await
    }

    async fn running_total(&self, minute: i64, total_kwh: f64) {
        sqlx::query(
            "INSERT INTO timeseries.parallax_charge_breakdown_samples
                 (vehicle_id, source_at, received_at, payload_hash, total_kwh)
             VALUES ($1, $2, $2, $3, $4)",
        )
        .bind(self.vehicle_id)
        .bind(at(minute))
        .bind(Uuid::new_v4().as_bytes().to_vec())
        .bind(total_kwh)
        .execute(&self.pool)
        .await
        .expect("running total");
    }

    async fn price(&self, sessions: &[Uuid]) {
        for id in sessions {
            recompute_charge_session_cost(&self.pool, *id)
                .await
                .expect("price")
                .expect("session exists");
        }
    }

    async fn cost(&self, id: Uuid) -> Option<f64> {
        sqlx::query_scalar("SELECT cost_usd FROM riviamigo.charge_sessions WHERE id = $1")
            .bind(id)
            .fetch_one(&self.pool)
            .await
            .expect("cost")
    }

    /// Asserts both the session's cost and its owner's copy of it.
    async fn assert_costs(&self, expected: &[(Uuid, f64)]) {
        for (index, (id, expected)) in expected.iter().enumerate() {
            let cost = self.cost(*id).await.expect("priced");
            assert!(
                (cost - expected).abs() < 1e-6,
                "session {index}: {cost} != {expected}"
            );
            let copy: Option<f64> = sqlx::query_scalar(
                "SELECT cost_usd FROM riviamigo.charge_session_user_annotations
                 WHERE charge_session_id = $1 AND user_id = $2",
            )
            .bind(id)
            .bind(self.user_id)
            .fetch_one(&self.pool)
            .await
            .expect("annotation");
            assert_eq!(copy, Some(cost), "session {index}: owner's copy");
        }
    }

    async fn execute(&self, sql: &'static str, id: Uuid) {
        sqlx::query(sql)
            .bind(id)
            .execute(&self.pool)
            .await
            .expect(sql);
    }
}

#[tokio::test]
async fn a_plug_in_with_top_ups_gets_one_fee_and_a_new_plug_in_gets_its_own() {
    let f = Fixture::per_kwh().await;
    f.status(-5, NOT_CONNECTED).await;
    let first = f.charge(0, 100, 40.0).await;
    let top_up_1 = f.charge(600, 610, 1.0).await;
    let top_up_2 = f.charge(1200, 1210, 2.0).await;
    f.status(1300, NOT_CONNECTED).await;
    let next_plug_in = f.charge(1500, 1600, 10.0).await;
    let expected = [
        (first, 4.0 + FEE),
        (top_up_1, 0.1),
        (top_up_2, 0.2),
        (next_plug_in, 1.0 + FEE),
    ];

    f.price(&[first, top_up_1, top_up_2, next_plug_in]).await;
    f.assert_costs(&expected).await;
    // In any order, and again.
    f.price(&[next_plug_in, top_up_2, top_up_1, first]).await;
    f.assert_costs(&expected).await;
    let summary = recompute_charging_costs(&f.pool, Some(f.vehicle_id))
        .await
        .expect("recompute all");
    assert_eq!((summary.processed, summary.changed), (4, 0));
    // Top-ups stay sessions of their own.
    let sessions: i64 = sqlx::query_scalar("SELECT count(*) FROM riviamigo.charge_sessions")
        .fetch_one(&f.pool)
        .await
        .unwrap();
    assert_eq!(sessions, 4);
}

#[tokio::test]
async fn time_of_use_top_ups_pay_for_energy_only() {
    let f = Fixture::new(
        "tou",
        0.0,
        json!([
            { "label": "Day", "start_minute": 0, "end_minute": 720, "rate": 0.1 },
            { "label": "Night", "start_minute": 720, "end_minute": 1440, "rate": 0.3 }
        ]),
    )
    .await;
    // 08:00 to 09:00 at 0.10, then 13:00 to 13:10 at 0.30.
    let first = f.charge(0, 60, 10.0).await;
    let top_up = f.charge(300, 310, 1.0).await;
    // Unplugged, then 15:00 with per-minute readings (which take the other
    // time-of-use path) totalling 2 kWh, and a top-up priced the same way.
    f.status(350, NOT_CONNECTED).await;
    let measured = f.charge(420, 430, 2.0).await;
    let measured_top_up = f.charge(480, 490, 1.0).await;
    for (session, minute, kwh) in [(measured, 425, 2.0), (measured_top_up, 485, 1.0)] {
        sqlx::query(
            "INSERT INTO riviamigo.rivian_charge_curve_points
                 (vehicle_id, charge_session_id, ts, power_kw)
             VALUES ($1, $2, $3, $4)",
        )
        .bind(f.vehicle_id)
        .bind(session)
        .bind(at(minute))
        .bind(kwh * 60.0)
        .execute(&f.pool)
        .await
        .expect("curve point");
    }
    f.price(&[first, top_up, measured, measured_top_up]).await;
    f.assert_costs(&[
        (first, 1.0 + FEE),
        (top_up, 0.3),
        (measured, 0.6 + FEE),
        (measured_top_up, 0.3),
    ])
    .await;
}

#[tokio::test]
async fn a_session_without_energy_does_not_use_up_the_fee() {
    let f = Fixture::per_kwh().await;
    let empty = f.charge(0, 5, 0.0).await;
    let first = f.charge(60, 100, 10.0).await;
    let top_up = f.charge(600, 610, 1.0).await;
    f.price(&[empty, first, top_up]).await;
    assert_eq!(f.cost(empty).await, None);
    f.assert_costs(&[(first, 1.0 + FEE), (top_up, 0.1)]).await;

    // Its energy arrives late: the fee moves to it.
    f.execute(
        "UPDATE riviamigo.charge_sessions SET delivered_energy_kwh = 0.5 WHERE id = $1",
        empty,
    )
    .await;
    f.price(&[empty]).await;
    f.assert_costs(&[(empty, 0.05 + FEE), (first, 1.0), (top_up, 0.1)])
        .await;
}

#[tokio::test]
async fn a_live_session_without_energy_leaves_the_plug_in_alone() {
    let f = Fixture::per_kwh().await;
    let first = f.charge(0, 100, 10.0).await;
    f.price(&[first]).await;
    f.status(600, CHARGING).await;
    let live: Uuid = sqlx::query_scalar(
        "INSERT INTO riviamigo.charge_sessions (vehicle_id, started_at, source, geofence_id)
         VALUES ($1, $2, 'telemetry', $3) RETURNING id",
    )
    .bind(f.vehicle_id)
    .bind(at(600))
    .bind(f.place_id)
    .fetch_one(&f.pool)
    .await
    .unwrap();
    // Repricing the first session must not price, or pin a profile to, a
    // session that has not been priced yet.
    f.price(&[first]).await;
    let pinned: (Option<Uuid>, Option<String>) = sqlx::query_as(
        "SELECT cost_profile_id, cost_method FROM riviamigo.charge_sessions WHERE id = $1",
    )
    .bind(live)
    .fetch_one(&f.pool)
    .await
    .unwrap();
    assert_eq!(pinned, (None, None));

    f.price(&[live]).await;
    assert_eq!(f.cost(live).await, None);
    f.execute(
        "UPDATE riviamigo.charge_sessions
         SET ended_at = started_at + interval '10 minutes', kwh_added = 2 WHERE id = $1",
        live,
    )
    .await;
    f.price(&[live]).await;
    f.assert_costs(&[(first, 1.0 + FEE), (live, 0.2)]).await;
}

#[tokio::test]
async fn sessions_priced_another_way_neither_change_nor_use_up_the_fee() {
    let f = Fixture::per_kwh().await;
    let manual = f.charge(0, 100, 10.0).await;
    let free = f.charge(200, 210, 1.0).await;
    let network = f.charge(300, 310, 1.0).await;
    let first = f.charge(400, 410, 1.0).await;
    let top_up = f.charge(500, 510, 2.0).await;
    f.execute(
        "UPDATE riviamigo.charge_sessions
         SET cost_override_mode = 'manual', cost_override_usd = 7.5 WHERE id = $1",
        manual,
    )
    .await;
    f.execute(
        "UPDATE riviamigo.charge_sessions SET cost_override_mode = 'free' WHERE id = $1",
        free,
    )
    .await;
    f.execute(
        "UPDATE riviamigo.charge_sessions
         SET is_home = FALSE, is_rivian_network = TRUE, rivian_paid_total = 3.25 WHERE id = $1",
        network,
    )
    .await;
    f.price(&[top_up, first, network, free, manual]).await;
    f.assert_costs(&[
        (manual, 7.5),
        (free, 0.0),
        (network, 3.25),
        (first, 0.1 + FEE),
        (top_up, 0.2),
    ])
    .await;

    // Restoring the automatic cost of the first session moves the fee back.
    f.execute(
        "UPDATE riviamigo.charge_sessions
         SET cost_override_mode = 'automatic', cost_override_usd = NULL WHERE id = $1",
        manual,
    )
    .await;
    f.price(&[manual]).await;
    f.assert_costs(&[
        (manual, 1.0 + FEE),
        (free, 0.0),
        (network, 3.25),
        (first, 0.1),
        (top_up, 0.2),
    ])
    .await;
}

#[tokio::test]
async fn the_fee_moves_on_when_its_session_is_overridden_or_deleted() {
    let f = Fixture::per_kwh().await;
    let first = f.charge(0, 100, 10.0).await;
    let second = f.charge(200, 210, 1.0).await;
    let third = f.charge(300, 310, 2.0).await;
    f.price(&[first, second, third]).await;
    f.assert_costs(&[(first, 1.0 + FEE), (second, 0.1), (third, 0.2)])
        .await;

    f.execute(
        "UPDATE riviamigo.charge_sessions SET cost_override_mode = 'free' WHERE id = $1",
        first,
    )
    .await;
    f.price(&[first]).await;
    f.assert_costs(&[(first, 0.0), (second, 0.1 + FEE), (third, 0.2)])
        .await;

    f.execute(
        "DELETE FROM riviamigo.charge_sessions WHERE id = $1",
        second,
    )
    .await;
    recompute_after_session_removed(&f.pool, f.vehicle_id, at(200))
        .await
        .expect("reprice after removal");
    f.assert_costs(&[(first, 0.0), (third, 0.2 + FEE)]).await;
}

#[tokio::test]
async fn the_running_total_decides_when_the_unplug_was_missed() {
    let f = Fixture::per_kwh().await;
    // The collector was down between these: only the total tells.
    let first = f.session(0, 100, 40.0).await;
    f.running_total(1, 0.1).await;
    f.running_total(100, 40.0).await;
    let top_up = f.session(600, 610, 1.0).await;
    f.running_total(601, 40.1).await;
    f.running_total(610, 41.0).await;
    // The status after the top-up never showed the unplug, but the total
    // started over.
    f.status(611, NO_CHARGE).await;
    let next_plug_in = f.session(1200, 1300, 20.0).await;
    f.running_total(1201, 0.2).await;
    f.running_total(1300, 20.0).await;
    f.price(&[first, top_up, next_plug_in]).await;
    f.assert_costs(&[(first, 4.0 + FEE), (top_up, 0.1), (next_plug_in, 2.0 + FEE)])
        .await;
}

#[tokio::test]
async fn without_evidence_each_session_keeps_its_fee_and_driving_is_an_unplug() {
    let f = Fixture::per_kwh().await;
    let first = f.session(0, 100, 10.0).await;
    let second = f.session(600, 610, 1.0).await;
    // Connected after the second session, then seen driving.
    f.status(611, NO_CHARGE).await;
    sqlx::query(
        "INSERT INTO timeseries.telemetry (vehicle_id, ts, gear_status) VALUES ($1, $2, 'drive')",
    )
    .bind(f.vehicle_id)
    .bind(at(700))
    .execute(&f.pool)
    .await
    .unwrap();
    let third = f.session(1200, 1300, 2.0).await;
    f.price(&[first, second, third]).await;
    f.assert_costs(&[(first, 1.0 + FEE), (second, 0.1 + FEE), (third, 0.2 + FEE)])
        .await;
}

#[tokio::test]
async fn an_unplug_before_the_recorded_end_still_counts() {
    let f = Fixture::per_kwh().await;
    f.status(-1, NOT_CONNECTED).await;
    f.status(0, CHARGING).await;
    f.status(90, NOT_CONNECTED).await;
    // The charging-history record ends later than the cable came out.
    let first = f.session(0, 100, 10.0).await;
    f.status(150, NO_CHARGE).await;
    let second = f.charge(200, 210, 1.0).await;
    f.price(&[first, second]).await;
    f.assert_costs(&[(first, 1.0 + FEE), (second, 0.1 + FEE)])
        .await;
}

#[tokio::test]
async fn an_upgrade_reprices_past_automatic_costs_once() {
    let f = Fixture::per_kwh().await;
    let first = f.charge(0, 100, 10.0).await;
    let top_up = f.charge(200, 210, 1.0).await;
    let manual = f.charge(300, 310, 1.0).await;
    let free = f.charge(400, 410, 1.0).await;
    // As the last release left them: the fee on each, and nothing marked.
    sqlx::query(
        "UPDATE riviamigo.charge_sessions
         SET cost_profile_id = $1, cost_method = 'profile',
             cost_usd = kwh_added * 0.1 + $2, session_fee_per_plug_in_at = NULL",
    )
    .bind(f.profile_id)
    .bind(FEE)
    .execute(&f.pool)
    .await
    .unwrap();
    f.execute(
        "UPDATE riviamigo.charge_sessions
         SET cost_override_mode = 'manual', cost_override_usd = 7.5, cost_usd = 7.5,
             cost_method = 'user_manual', cost_profile_id = NULL WHERE id = $1",
        manual,
    )
    .await;
    f.execute(
        "UPDATE riviamigo.charge_sessions
         SET cost_override_mode = 'free', cost_usd = 0,
             cost_method = 'user_free', cost_profile_id = NULL WHERE id = $1",
        free,
    )
    .await;

    let changed = reprice_session_fees_per_plug_in(&f.pool, f.vehicle_id)
        .await
        .expect("upgrade repricing");
    assert_eq!(changed, 1);
    f.assert_costs(&[(first, 1.0 + FEE), (top_up, 0.1)]).await;
    assert_eq!(f.cost(manual).await, Some(7.5));
    assert_eq!(f.cost(free).await, Some(0.0));

    // Once: a cost changed since is not touched again, and a session recorded
    // since is born marked.
    f.execute(
        "UPDATE riviamigo.charge_sessions SET cost_usd = 5 WHERE id = $1",
        top_up,
    )
    .await;
    let later = f.charge(500, 510, 1.0).await;
    f.price(&[later]).await;
    f.execute(
        "UPDATE riviamigo.charge_sessions SET cost_usd = 6 WHERE id = $1",
        top_up,
    )
    .await;
    assert_eq!(
        reprice_session_fees_per_plug_in(&f.pool, f.vehicle_id)
            .await
            .unwrap(),
        0
    );
    assert_eq!(f.cost(top_up).await, Some(6.0));
}

/// Every session of a plug-in repriced at once, on a pool smaller than the
/// number of callers: no deadlock, and exactly one fee.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_repricing_leaves_one_fee() {
    let f = Fixture::per_kwh().await;
    let mut sessions = Vec::new();
    for index in 0..6 {
        sessions.push(f.charge(index * 100, index * 100 + 10, 1.0).await);
    }
    for _ in 0..3 {
        let mut tasks = tokio::task::JoinSet::new();
        for id in sessions.iter().rev().copied() {
            let pool = f.pool.clone();
            tasks.spawn(async move { recompute_charge_session_cost(&pool, id).await });
        }
        while let Some(result) = tasks.join_next().await {
            result.expect("task").expect("reprice");
        }
    }
    let mut expected: Vec<_> = sessions.iter().map(|id| (*id, 0.1)).collect();
    expected[0].1 += FEE;
    f.assert_costs(&expected).await;
    recompute_charge_session_costs(&f.pool, &sessions)
        .await
        .expect("bulk");
    f.assert_costs(&expected).await;
}

/// The fee recorded inside each session's cost. Whatever it is, the cost still
/// holds it, so the energy part is never negative.
async fn stored_fee(f: &Fixture, id: Uuid) -> Option<f64> {
    let (cost, fee): (Option<f64>, Option<f64>) = sqlx::query_as(
        "SELECT cost_usd, session_fee_usd FROM riviamigo.charge_sessions WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&f.pool)
    .await
    .expect("stored fee");
    if let Some(fee) = fee {
        assert!(cost.expect("a fee is part of a cost") + 1e-9 >= fee);
    }
    fee
}

#[tokio::test]
async fn the_fee_inside_each_cost_is_recorded() {
    let f = Fixture::per_kwh().await;
    let first = f.charge(0, 100, 10.0).await;
    let top_up = f.charge(200, 210, 1.0).await;
    let manual = f.charge(300, 310, 1.0).await;
    let free = f.charge(400, 410, 1.0).await;
    let network = f.charge(500, 510, 1.0).await;
    let empty = f.charge(600, 605, 0.0).await;
    for (sql, id) in [
        ("UPDATE riviamigo.charge_sessions SET cost_override_mode = 'manual', cost_override_usd = 7.5 WHERE id = $1", manual),
        ("UPDATE riviamigo.charge_sessions SET cost_override_mode = 'free' WHERE id = $1", free),
        ("UPDATE riviamigo.charge_sessions SET is_home = FALSE, is_rivian_network = TRUE, rivian_paid_total = 3.25 WHERE id = $1", network),
    ] {
        f.execute(sql, id).await;
    }
    f.price(&[first, top_up, manual, free, network, empty])
        .await;
    assert_eq!(stored_fee(&f, first).await, Some(FEE));
    assert_eq!(stored_fee(&f, top_up).await, Some(0.0));
    for other in [manual, free, network, empty] {
        assert_eq!(stored_fee(&f, other).await, None);
    }

    // A cost entered by hand has no breakdown, and the fee moves on.
    f.execute(
        "UPDATE riviamigo.charge_sessions
         SET cost_override_mode = 'manual', cost_override_usd = 1.99 WHERE id = $1",
        first,
    )
    .await;
    f.price(&[first]).await;
    assert_eq!(stored_fee(&f, first).await, None);
    assert_eq!(stored_fee(&f, top_up).await, Some(FEE));

    // Restoring the automatic cost brings it back.
    f.execute(
        "UPDATE riviamigo.charge_sessions
         SET cost_override_mode = 'automatic', cost_override_usd = NULL WHERE id = $1",
        first,
    )
    .await;
    f.price(&[first]).await;
    assert_eq!(stored_fee(&f, first).await, Some(FEE));
    assert_eq!(stored_fee(&f, top_up).await, Some(0.0));

    // A rate for free charging ignores its fee.
    f.execute(
        "UPDATE riviamigo.cost_profiles SET billing_type = 'free' WHERE id = $1",
        f.profile_id,
    )
    .await;
    f.price(&[first]).await;
    f.assert_costs(&[(first, 0.0), (top_up, 0.0)]).await;
    assert_eq!(stored_fee(&f, first).await, Some(0.0));
}

/// Every stored cost column, to compare before and after byte for byte.
async fn stored_costs(pool: &PgPool) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT concat_ws('|', cs.id, encode(float8send(cs.cost_usd), 'hex'), cs.cost_method,
                          cs.cost_profile_id, encode(float8send(copy.cost_usd), 'hex'))
         FROM riviamigo.charge_sessions cs
         LEFT JOIN riviamigo.charge_session_user_annotations copy ON copy.charge_session_id = cs.id
         ORDER BY cs.started_at",
    )
    .fetch_all(pool)
    .await
    .expect("stored costs")
}

#[tokio::test]
async fn an_upgrade_from_schema_0059_finds_past_fees_and_changes_no_cost() {
    // Per-minute readings price one session of each kind the exact way.
    let f = Fixture::new(
        "tou",
        0.0,
        json!([
            { "label": "Day", "start_minute": 0, "end_minute": 720, "rate": 0.1 },
            { "label": "Night", "start_minute": 720, "end_minute": 1440, "rate": 0.3 }
        ]),
    )
    .await;
    let first = f.charge(0, 60, 10.0).await;
    let top_up = f.charge(300, 310, 1.0).await;
    f.status(350, NOT_CONNECTED).await;
    let measured = f.charge(420, 430, 2.0).await;
    sqlx::query(
        "INSERT INTO riviamigo.rivian_charge_curve_points
             (vehicle_id, charge_session_id, ts, power_kw)
         SELECT $1, $2, $3 + make_interval(mins => n), 7.0 + n FROM generate_series(0, 9) n",
    )
    .bind(f.vehicle_id)
    .bind(measured)
    .bind(at(420))
    .execute(&f.pool)
    .await
    .expect("curve points");
    f.status(500, NOT_CONNECTED).await;
    let manual = f.charge(600, 610, 1.0).await;
    f.status(650, NOT_CONNECTED).await;
    let network = f.charge(700, 710, 1.0).await;
    f.status(750, NOT_CONNECTED).await;
    let old_rate = f.charge(800, 810, 1.0).await;
    f.execute(
        "UPDATE riviamigo.charge_sessions
         SET cost_override_mode = 'manual', cost_override_usd = 7.5 WHERE id = $1",
        manual,
    )
    .await;
    f.execute(
        "UPDATE riviamigo.charge_sessions
         SET is_home = FALSE, is_rivian_network = TRUE, rivian_paid_total = 3.25 WHERE id = $1",
        network,
    )
    .await;
    f.price(&[first, top_up, measured, manual, network, old_rate])
        .await;
    // A cost the current rate does not explain.
    f.execute(
        "UPDATE riviamigo.charge_sessions SET cost_usd = 4.44 WHERE id = $1",
        old_rate,
    )
    .await;

    // Back to the released schema, with its costs in place.
    sqlx::raw_sql(
        "ALTER TABLE riviamigo.charge_sessions DROP COLUMN session_fee_usd;
         ALTER TABLE riviamigo.user_preferences DROP COLUMN trips_view, DROP COLUMN overview_vehicle_style,
             DROP COLUMN chart_picks;
         ALTER TABLE riviamigo.charge_sessions
             DROP COLUMN parallax_pack_energy_kwh, DROP COLUMN parallax_pack_energy_observed_at;
         ALTER TABLE riviamigo.charge_sessions
             RENAME COLUMN parallax_pack_capacity_kwh TO parallax_pack_energy_kwh;
         ALTER TABLE riviamigo.charge_sessions
             RENAME COLUMN parallax_pack_capacity_observed_at TO parallax_pack_energy_observed_at;
         ALTER TABLE riviamigo.trips
             DROP COLUMN pack_temp_avg_c, DROP COLUMN pack_temp_min_c, DROP COLUMN pack_temp_max_c,
             DROP COLUMN accel_limited_cold_seconds, DROP COLUMN regen_limited_cold_seconds,
             DROP COLUMN power_limited_cold_seconds, DROP COLUMN trailer_connected,
             DROP COLUMN trailer_source, DROP COLUMN driver_id, DROP COLUMN driver_source,
             DROP COLUMN plan_at, DROP COLUMN plan_start_soc, DROP COLUMN plan_arrival_soc,
             DROP COLUMN plan_energy_kwh, DROP COLUMN plan_distance_mi, DROP COLUMN plan_driven_mi,
             DROP COLUMN plan_used_kwh;
         ALTER TABLE riviamigo.parallax_collector_state DROP COLUMN last_heard_at;
         DROP TABLE riviamigo.vehicle_drivers, timeseries.parallax_battery_samples,
             timeseries.vehicle_drive_state_changes, timeseries.parallax_trip_plan_samples;
         DELETE FROM public._sqlx_migrations WHERE version > 59;",
    )
    .execute(&f.pool)
    .await
    .expect("schema 0059");
    let before = stored_costs(&f.pool).await;
    assert_eq!(before.len(), 6);

    run_current_migrations(&f.pool).await.expect("upgrade");
    assert_eq!(stored_costs(&f.pool).await, before);
    assert_eq!(stored_fee(&f, first).await, None);

    // The worker's startup steps, in order.
    assert_eq!(
        reprice_session_fees_per_plug_in(&f.pool, f.vehicle_id)
            .await
            .unwrap(),
        0
    );
    assert_eq!(
        fill_stored_session_fees(&f.pool, f.vehicle_id)
            .await
            .unwrap(),
        3
    );
    assert_eq!(stored_costs(&f.pool).await, before);
    assert_eq!(stored_fee(&f, first).await, Some(FEE));
    assert_eq!(stored_fee(&f, top_up).await, Some(0.0));
    assert_eq!(stored_fee(&f, measured).await, Some(FEE));
    for unknown in [manual, network, old_rate] {
        assert_eq!(stored_fee(&f, unknown).await, None);
    }

    // A second start finds nothing more to do.
    assert_eq!(
        fill_stored_session_fees(&f.pool, f.vehicle_id)
            .await
            .unwrap(),
        0
    );
    assert_eq!(stored_costs(&f.pool).await, before);
}

/// A database that has only ever been migrated through 0059, with costs
/// written as release 2026.12.10 stored them.
#[tokio::test]
async fn migration_0061_applies_on_top_of_0059_with_existing_sessions() {
    let database = TestDatabase::create("riviamigo_test").await;
    let pool = PgPoolOptions::new()
        .max_connections(2)
        .connect(database.url())
        .await
        .expect("db connect");
    let mut released = sqlx::migrate!("./migrations");
    released.migrations = released
        .migrations
        .iter()
        .filter(|migration| migration.version <= 59)
        .cloned()
        .collect();
    released.run(&pool).await.expect("schema 0059");
    sqlx::raw_sql(
        "INSERT INTO riviamigo.users (id, email)
           VALUES ('00000000-0000-0000-0000-000000000001', 'old@example.test');
         INSERT INTO riviamigo.user_preferences (user_id, overview_view)
           VALUES ('00000000-0000-0000-0000-000000000001', 'map');
         INSERT INTO riviamigo.vehicles (id, user_id, rivian_vehicle_id, model, name)
           VALUES ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000001', 'old', 'R1T', 'Old');
         INSERT INTO riviamigo.vehicle_memberships (vehicle_id, user_id, role, is_default)
           VALUES ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000001', 'owner', TRUE);
         INSERT INTO riviamigo.cost_profiles (id, user_id, name, billing_type, rate, session_fee)
           VALUES ('00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000001', 'Home', 'per_kwh', 0.3605, 0.99);
         INSERT INTO riviamigo.charge_sessions
           (vehicle_id, started_at, ended_at, source, kwh_added, cost_usd, cost_method, cost_profile_id)
         VALUES
           ('00000000-0000-0000-0000-000000000002', '2026-12-01T00:00Z', '2026-12-01T03:00Z', 'telemetry', 22.8,
            22.8::float8 * 0.3605 + 0.99, 'profile', '00000000-0000-0000-0000-000000000003'),
           ('00000000-0000-0000-0000-000000000002', '2026-12-02T00:00Z', '2026-12-02T01:00Z', 'telemetry', 2.8,
            2.8::float8 * 0.3605, 'profile', '00000000-0000-0000-0000-000000000003'),
           ('00000000-0000-0000-0000-000000000002', '2026-12-03T00:00Z', '2026-12-03T01:00Z', 'telemetry', 5, 2.5, 'profile',
            '00000000-0000-0000-0000-000000000003'),
           ('00000000-0000-0000-0000-000000000002', '2026-12-04T00:00Z', '2026-12-04T01:00Z', 'telemetry', 5, NULL, NULL, NULL);",
    )
    .execute(&pool)
    .await
    .expect("existing sessions");
    let before = stored_costs(&pool).await;

    run_current_migrations(&pool).await.expect("upgrade");
    let vehicle_id = Uuid::from_u128(2);
    fill_stored_session_fees(&pool, vehicle_id)
        .await
        .expect("fill");
    assert_eq!(stored_costs(&pool).await, before);
    let fees: Vec<Option<f64>> = sqlx::query_scalar(
        "SELECT session_fee_usd FROM riviamigo.charge_sessions ORDER BY started_at",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(fees, [Some(0.99), Some(0.0), None, None]);

    // Migrations 0063 and 0064: preferences saved before them start on the trip
    // map and the corner chips.
    let views: (String, String, String) = sqlx::query_as(
        "SELECT overview_view, trips_view, overview_vehicle_style FROM riviamigo.user_preferences",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        views,
        ("map".to_string(), "map".to_string(), "chips".to_string())
    );
}
