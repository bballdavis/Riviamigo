//! Settling Rivian-reported energy against the migrated schema. Run with
//! `cargo test -- --ignored` and a disposable TimescaleDB `DATABASE_URL`.

use super::{settle_session_energy, settle_unsettled_sessions};
use chrono::{DateTime, Duration, Utc};
use sqlx::{postgres::PgPoolOptions, PgPool};
use uuid::Uuid;

pub(crate) async fn test_pool(prefix: &str) -> (crate::db::test_database::TestDatabase, PgPool) {
    let database = crate::db::test_database::TestDatabase::create(prefix).await;
    let pool = PgPoolOptions::new()
        .max_connections(2)
        .connect(database.url())
        .await
        .expect("connect");
    crate::db::migrations::run_current_migrations(&pool)
        .await
        .expect("migrate");
    (database, pool)
}

pub(crate) fn at(minutes: i64) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339("2026-11-28T08:00:00Z")
        .unwrap()
        .with_timezone(&Utc)
        + Duration::minutes(minutes)
}

pub(crate) async fn seed_vehicle(pool: &PgPool) -> Uuid {
    let user_id: Uuid = sqlx::query_scalar(
        "INSERT INTO riviamigo.users (email, password_hash) VALUES ($1, 'test-only') RETURNING id",
    )
    .bind(format!("energy-test-{}@example.test", Uuid::new_v4()))
    .fetch_one(pool)
    .await
    .expect("seed user");
    sqlx::query_scalar(
        "INSERT INTO riviamigo.vehicles (user_id, rivian_vehicle_id, model, name, battery_capacity_wh)
         VALUES ($1, $2, 'R1T', 'Test truck', 131000) RETURNING id",
    )
    .bind(user_id)
    .bind(Uuid::new_v4().to_string())
    .fetch_one(pool)
    .await
    .expect("seed vehicle")
}

/// A finished telemetry session whose `kwh_added` is the state-of-charge
/// estimate, as the detector records it.
pub(crate) async fn seed_session(
    pool: &PgPool,
    vehicle_id: Uuid,
    from: i64,
    to: i64,
    estimate_kwh: f64,
) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO riviamigo.charge_sessions
             (vehicle_id, started_at, ended_at, source, kwh_added, energy_added_wh, charger_type)
         VALUES ($1, $2, $3, 'telemetry', $4, $4 * 1000.0, 'ac') RETURNING id",
    )
    .bind(vehicle_id)
    .bind(at(from))
    .bind(at(to))
    .bind(estimate_kwh)
    .fetch_one(pool)
    .await
    .expect("seed session")
}

/// A Parallax breakdown reading, optionally stamped with a session.
pub(crate) async fn seed_reading(
    pool: &PgPool,
    vehicle_id: Uuid,
    session_id: Option<Uuid>,
    minute: i64,
    total: f64,
    pack: Option<f64>,
    thermal: Option<f64>,
) {
    sqlx::query(
        "INSERT INTO timeseries.parallax_charge_breakdown_samples
             (vehicle_id, source_at, received_at, payload_hash, charge_session_id,
              total_kwh, pack_kwh, thermal_kwh)
         VALUES ($1, $2, $2, $3, $4, $5, $6, $7)",
    )
    .bind(vehicle_id)
    .bind(at(minute))
    .bind(Uuid::new_v4().as_bytes().to_vec())
    .bind(session_id)
    .bind(total)
    .bind(pack)
    .bind(thermal)
    .execute(pool)
    .await
    .expect("seed reading");
}

#[derive(Debug, sqlx::FromRow, PartialEq)]
pub(crate) struct Energy {
    pub kwh_added: Option<f64>,
    pub energy_added_wh: Option<f64>,
    pub delivered_energy_kwh: Option<f64>,
    pub energy_into_battery_kwh: Option<f64>,
    pub energy_into_thermal_kwh: Option<f64>,
    pub delivered_energy_source: Option<String>,
}

pub(crate) async fn energy(pool: &PgPool, id: Uuid) -> Energy {
    sqlx::query_as(
        "SELECT kwh_added, energy_added_wh, delivered_energy_kwh, energy_into_battery_kwh,
                energy_into_thermal_kwh, delivered_energy_source
         FROM riviamigo.charge_sessions WHERE id = $1",
    )
    .bind(id)
    .fetch_one(pool)
    .await
    .expect("read energy")
}

/// Prod, Nov 28: one plug-in, a long charge and then top-ups near 100%, each
/// recorded as its own session and each stamped with the plug-in's running
/// total. Each session gets only its own rise; a drain while plugged in gets
/// nothing; the backfill is idempotent.
#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn top_ups_on_one_plug_in_get_their_own_rise_and_the_backfill_is_idempotent() {
    let (_database, pool) = test_pool("riviamigo_charge_energy_test").await;
    let vehicle = seed_vehicle(&pool).await;
    let long = seed_session(&pool, vehicle, 0, 300, 70.82).await;
    let top_up_1 = seed_session(&pool, vehicle, 600, 610, 0.66).await;
    let top_up_2 = seed_session(&pool, vehicle, 900, 910, 0.66).await;
    let drain = seed_session(&pool, vehicle, 1200, 1205, 0.0).await;
    seed_reading(&pool, vehicle, Some(long), 1, 0.1, Some(0.1), None).await;
    seed_reading(&pool, vehicle, Some(long), 150, 40.0, Some(38.5), Some(0.1)).await;
    seed_reading(&pool, vehicle, Some(long), 300, 71.7, Some(68.9), Some(0.1)).await;
    seed_reading(
        &pool,
        vehicle,
        Some(top_up_1),
        601,
        71.7,
        Some(68.9),
        Some(0.1),
    )
    .await;
    seed_reading(
        &pool,
        vehicle,
        Some(top_up_1),
        610,
        72.3,
        Some(69.4),
        Some(0.1),
    )
    .await;
    seed_reading(
        &pool,
        vehicle,
        Some(top_up_2),
        901,
        72.3,
        Some(69.4),
        Some(0.1),
    )
    .await;
    seed_reading(
        &pool,
        vehicle,
        Some(top_up_2),
        910,
        72.9,
        Some(69.9),
        Some(0.1),
    )
    .await;
    seed_reading(
        &pool,
        vehicle,
        Some(drain),
        1203,
        72.9,
        Some(69.9),
        Some(0.1),
    )
    .await;

    let first = settle_unsettled_sessions(&pool, Some(vehicle), 50)
        .await
        .unwrap();
    assert_eq!((first.checked, first.updated, first.failed), (4, 4, 0));

    let long_energy = energy(&pool, long).await;
    assert_eq!(long_energy.delivered_energy_kwh, Some(71.7));
    assert_eq!(long_energy.energy_into_battery_kwh, Some(68.9));
    assert_eq!(long_energy.energy_into_thermal_kwh, Some(0.1));
    assert_eq!(
        long_energy.kwh_added,
        Some(71.7),
        "the Rivian figure replaces the estimate"
    );
    assert_eq!(
        long_energy.energy_added_wh,
        Some(70_820.0),
        "the estimate is kept"
    );
    assert_eq!(
        long_energy.delivered_energy_source.as_deref(),
        Some("parallax")
    );

    let one = energy(&pool, top_up_1).await;
    assert_eq!(one.delivered_energy_kwh, Some(0.6));
    assert_eq!(one.energy_into_battery_kwh, Some(0.5));
    assert_eq!(one.energy_into_thermal_kwh, Some(0.0));
    assert_eq!(
        energy(&pool, top_up_2).await.delivered_energy_kwh,
        Some(0.6)
    );
    assert_eq!(energy(&pool, drain).await.delivered_energy_kwh, Some(0.0));

    // Run again: nothing is unsettled, and settling again changes nothing.
    let again = settle_unsettled_sessions(&pool, Some(vehicle), 50)
        .await
        .unwrap();
    assert_eq!(again.checked, 0);
    for id in [long, top_up_1, top_up_2, drain] {
        let before = energy(&pool, id).await;
        assert!(!settle_session_energy(&pool, id).await.unwrap());
        assert_eq!(energy(&pool, id).await, before);
    }
}

/// Without any Rivian figure the state-of-charge estimate stays; a history
/// record covering only this session supplies the delivered energy, but not
/// when its plug-in also covers another session.
#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn history_totals_count_only_for_a_record_covering_one_session() {
    let (_database, pool) = test_pool("riviamigo_charge_energy_test").await;
    let vehicle = seed_vehicle(&pool).await;
    let estimate_only = seed_session(&pool, vehicle, 0, 60, 7.9).await;
    let alone = seed_session(&pool, vehicle, 2000, 2300, 54.75).await;
    let shared = seed_session(&pool, vehicle, 4000, 4100, 10.0).await;
    let _neighbour = seed_session(&pool, vehicle, 4200, 4210, 0.7).await;
    for (id, total, from, to) in [(alone, 52.9, 1900, 2500), (shared, 12.0, 3900, 4300)] {
        sqlx::query(
            "UPDATE riviamigo.charge_sessions
             SET rivian_session_id = $2, source = 'telemetry+rivian_api',
                 rivian_meta = jsonb_build_object('totalEnergyKwh', $3::float8),
                 api_started_at = $4, api_ended_at = $5
             WHERE id = $1",
        )
        .bind(id)
        .bind(Uuid::new_v4().to_string())
        .bind(total)
        .bind(at(from))
        .bind(at(to))
        .execute(&pool)
        .await
        .unwrap();
    }
    settle_unsettled_sessions(&pool, Some(vehicle), 50)
        .await
        .unwrap();

    let estimate = energy(&pool, estimate_only).await;
    assert_eq!(estimate.kwh_added, Some(7.9));
    assert_eq!(estimate.delivered_energy_kwh, None);
    assert_eq!(estimate.delivered_energy_source, None);

    let alone = energy(&pool, alone).await;
    assert_eq!(alone.delivered_energy_kwh, Some(52.9));
    assert_eq!(alone.kwh_added, Some(52.9));
    assert_eq!(alone.energy_into_battery_kwh, None);
    assert_eq!(
        alone.delivered_energy_source.as_deref(),
        Some("rivian_history")
    );

    let shared = energy(&pool, shared).await;
    assert_eq!(shared.delivered_energy_kwh, None);
    assert_eq!(shared.kwh_added, Some(10.0));
}

/// Readings that stop an hour into a four-hour session do not stand for it.
#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn readings_that_stop_early_leave_the_session_unsettled() {
    let (_database, pool) = test_pool("riviamigo_charge_energy_test").await;
    let vehicle = seed_vehicle(&pool).await;
    let session = seed_session(&pool, vehicle, 0, 252, 31.86).await;
    seed_reading(&pool, vehicle, Some(session), 1, 0.1, None, None).await;
    seed_reading(&pool, vehicle, Some(session), 58, 7.9, None, None).await;
    assert!(!settle_session_energy(&pool, session).await.unwrap());
    let stored = energy(&pool, session).await;
    assert_eq!(stored.kwh_added, Some(31.86));
    assert_eq!(stored.delivered_energy_kwh, None);
}

/// A top-up whose readings start mid plug-in, with no earlier reading
/// stored (a plug-in longer than the lookback, or a collector outage): its
/// first reading already carries the plug-in's running total. The rise from
/// zero is not believable next to the battery-level estimate, so the session
/// keeps the estimate instead of taking ~74 kWh.
#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn without_a_baseline_a_high_first_reading_is_rejected() {
    let (_database, pool) = test_pool("riviamigo_charge_energy_test").await;
    let vehicle = seed_vehicle(&pool).await;
    let top_up = seed_session(&pool, vehicle, 0, 10, 0.66).await;
    seed_reading(&pool, vehicle, Some(top_up), 1, 73.6, Some(70.5), Some(0.1)).await;
    seed_reading(
        &pool,
        vehicle,
        Some(top_up),
        10,
        74.2,
        Some(71.1),
        Some(0.1),
    )
    .await;
    assert!(!settle_session_energy(&pool, top_up).await.unwrap());
    let stored = energy(&pool, top_up).await;
    assert_eq!(stored.delivered_energy_kwh, None);
    assert_eq!(stored.kwh_added, Some(0.66));

    // Without an estimate either, a first reading this high is rejected too;
    // a fresh plug-in (first reading near zero) is accepted.
    let no_estimate: Uuid = sqlx::query_scalar(
        "INSERT INTO riviamigo.charge_sessions (vehicle_id, started_at, ended_at, source)
         VALUES ($1, $2, $3, 'telemetry') RETURNING id",
    )
    .bind(vehicle)
    .bind(at(100))
    .bind(at(110))
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query("DELETE FROM timeseries.parallax_charge_breakdown_samples WHERE vehicle_id = $1")
        .bind(vehicle)
        .execute(&pool)
        .await
        .unwrap();
    seed_reading(&pool, vehicle, Some(no_estimate), 101, 73.6, None, None).await;
    seed_reading(&pool, vehicle, Some(no_estimate), 110, 74.2, None, None).await;
    assert!(!settle_session_energy(&pool, no_estimate).await.unwrap());
    let fresh = seed_session(&pool, vehicle, 200, 260, 8.0).await;
    seed_reading(&pool, vehicle, Some(fresh), 201, 0.1, Some(0.1), None).await;
    seed_reading(&pool, vehicle, Some(fresh), 260, 9.0, Some(8.1), Some(0.6)).await;
    assert!(settle_session_energy(&pool, fresh).await.unwrap());
    assert_eq!(energy(&pool, fresh).await.delivered_energy_kwh, Some(9.0));
}

/// A session split by a restart is merged back: the duplicate's breakdown
/// readings move to the survivor, which is settled over the whole window
/// rather than keeping either half's figure, and the repair still rolls back.
#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn a_split_session_merged_back_is_settled_over_its_whole_window() {
    use crate::services::charge_session_repair::{heal_active_tail, rollback_repair};
    let (_database, pool) = test_pool("riviamigo_charge_energy_test").await;
    let vehicle = seed_vehicle(&pool).await;
    let survivor: Uuid = sqlx::query_scalar(
        "INSERT INTO riviamigo.charge_sessions (vehicle_id, started_at, source, soc_start)
         VALUES ($1, $2, 'telemetry', 20) RETURNING id",
    )
    .bind(vehicle)
    .bind(at(0))
    .fetch_one(&pool)
    .await
    .unwrap();
    let duplicate = seed_session(&pool, vehicle, 10, 60, 6.5).await;
    sqlx::query(
        "INSERT INTO timeseries.telemetry (ts, vehicle_id, charger_state, charger_status, power_kw, charge_session_id)
         VALUES ($1, $3, 'charging', 'chrgr_sts_connected_charging', 11, $4),
                ($2, $3, 'charging', 'chrgr_sts_connected_charging', 11, $5)",
    )
    .bind(at(9))
    .bind(at(10))
    .bind(vehicle)
    .bind(survivor)
    .bind(duplicate)
    .execute(&pool)
    .await
    .unwrap();
    seed_reading(&pool, vehicle, Some(survivor), 1, 0.1, Some(0.1), None).await;
    seed_reading(&pool, vehicle, Some(survivor), 9, 1.5, Some(1.4), None).await;
    seed_reading(&pool, vehicle, Some(duplicate), 11, 1.6, Some(1.5), None).await;
    seed_reading(
        &pool,
        vehicle,
        Some(duplicate),
        59,
        9.0,
        Some(8.1),
        Some(0.6),
    )
    .await;

    // Before the merge the duplicate half holds only its own rise.
    settle_session_energy(&pool, duplicate).await.unwrap();
    assert_eq!(
        energy(&pool, duplicate).await.delivered_energy_kwh,
        Some(7.5)
    );

    assert_eq!(heal_active_tail(&pool, vehicle).await.unwrap().merged, 1);
    let merged = energy(&pool, survivor).await;
    assert_eq!(merged.delivered_energy_kwh, Some(9.0));
    assert_eq!(merged.energy_into_battery_kwh, Some(8.1));
    assert_eq!(merged.kwh_added, Some(9.0));
    let stamped: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM timeseries.parallax_charge_breakdown_samples WHERE charge_session_id = $1",
    )
    .bind(survivor)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(stamped, 4);

    let journal_id: i64 = sqlx::query_scalar(
        "SELECT id FROM riviamigo.charge_session_repair_journal WHERE vehicle_id = $1",
    )
    .bind(vehicle)
    .fetch_one(&pool)
    .await
    .unwrap();
    rollback_repair(&pool, journal_id)
        .await
        .expect("rollback after settle");
    let restored: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM timeseries.parallax_charge_breakdown_samples WHERE charge_session_id = $1",
    )
    .bind(duplicate)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(restored, 2);
}

/// When the merged session has no Rivian figure to find, it does not keep one
/// half's delivered figure: it carries the estimate and is repriced.
#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn a_merged_session_without_a_rivian_figure_carries_the_estimate() {
    use crate::services::charge_session_repair::heal_active_tail;
    let (_database, pool) = test_pool("riviamigo_charge_energy_test").await;
    let vehicle = seed_vehicle(&pool).await;
    let survivor: Uuid = sqlx::query_scalar(
        "INSERT INTO riviamigo.charge_sessions (vehicle_id, started_at, source, soc_start, energy_added_wh)
         VALUES ($1, $2, 'telemetry', 20, 1200.0) RETURNING id",
    )
    .bind(vehicle)
    .bind(at(0))
    .fetch_one(&pool)
    .await
    .unwrap();
    let duplicate = seed_session(&pool, vehicle, 10, 60, 6.5).await;
    sqlx::query(
        "INSERT INTO timeseries.telemetry (ts, vehicle_id, charger_state, charger_status, power_kw, charge_session_id)
         VALUES ($1, $3, 'charging', 'chrgr_sts_connected_charging', 11, $4),
                ($2, $3, 'charging', 'chrgr_sts_connected_charging', 11, $5)",
    )
    .bind(at(9))
    .bind(at(10))
    .bind(vehicle)
    .bind(survivor)
    .bind(duplicate)
    .execute(&pool)
    .await
    .unwrap();
    seed_reading(&pool, vehicle, Some(duplicate), 11, 0.1, Some(0.1), None).await;
    seed_reading(&pool, vehicle, Some(duplicate), 59, 7.6, Some(7.0), None).await;
    settle_session_energy(&pool, duplicate).await.unwrap();
    assert_eq!(energy(&pool, duplicate).await.kwh_added, Some(7.6));
    // The readings are gone (retention), so the merged window finds no figure.
    sqlx::query("DELETE FROM timeseries.parallax_charge_breakdown_samples WHERE vehicle_id = $1")
        .bind(vehicle)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE riviamigo.charge_sessions SET cost_method = 'stale' WHERE vehicle_id = $1")
        .bind(vehicle)
        .execute(&pool)
        .await
        .unwrap();

    assert_eq!(heal_active_tail(&pool, vehicle).await.unwrap().merged, 1);
    let merged = energy(&pool, survivor).await;
    assert_eq!(merged.delivered_energy_kwh, None);
    assert_eq!(merged.kwh_added, Some(6.5));
    let cost_method: Option<String> =
        sqlx::query_scalar("SELECT cost_method FROM riviamigo.charge_sessions WHERE id = $1")
            .bind(survivor)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_ne!(cost_method.as_deref(), Some("stale"));
}
