//! Closing a session keeps a Rivian figure over the state-of-charge estimate
//! (issue #234). Run with `cargo test -- --ignored` and a disposable
//! TimescaleDB `DATABASE_URL`.

use super::persist_charge_session;
use crate::ingestion::charge_detector::CompletedChargeSession;
use crate::services::charge_energy::db_tests::{at, energy, seed_reading, seed_vehicle, test_pool};
use sqlx::PgPool;
use uuid::Uuid;

fn completed(vehicle_id: Uuid, session_id: Uuid, estimate_wh: f64) -> CompletedChargeSession {
    CompletedChargeSession {
        session_id,
        vehicle_id,
        started_at: at(0),
        ended_at: at(90),
        location_lat: None,
        location_lng: None,
        soc_start: Some(69.0),
        soc_end: Some(75.0),
        charge_limit: Some(80.0),
        battery_capacity_wh: Some(131_000.0),
        energy_used_wh: None,
        energy_added_wh: Some(estimate_wh),
        peak_charge_kw: Some(7.0),
        avg_charge_rate_kw: Some(6.0),
        charger_type: Some("ac_l2".into()),
    }
}

/// The open session as the detector and the live stream leave it.
async fn open_session(pool: &PgPool, vehicle_id: Uuid, live_total_kwh: Option<f64>) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO riviamigo.charge_sessions
             (vehicle_id, started_at, source, live_total_charged_kwh, kwh_added)
         VALUES ($1, $2, 'telemetry', $3, $3) RETURNING id",
    )
    .bind(vehicle_id)
    .bind(at(0))
    .bind(live_total_kwh)
    .fetch_one(pool)
    .await
    .expect("open session")
}

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn closing_keeps_the_live_total_over_the_estimate() {
    let (_database, pool) = test_pool("riviamigo_charge_close_test").await;
    let vehicle = seed_vehicle(&pool).await;
    let session = open_session(&pool, vehicle, Some(9.0)).await;
    persist_charge_session(&pool, &completed(vehicle, session, 7_900.0))
        .await
        .expect("close");
    let stored = energy(&pool, session).await;
    assert_eq!(stored.kwh_added, Some(9.0));
    assert_eq!(stored.energy_added_wh, Some(7_900.0));
    assert_eq!(stored.delivered_energy_kwh, Some(9.0));
    assert_eq!(
        stored.delivered_energy_source.as_deref(),
        Some("rivian_live")
    );
}

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn closing_takes_the_parallax_breakdown_and_falls_back_to_the_estimate() {
    let (_database, pool) = test_pool("riviamigo_charge_close_test").await;
    let vehicle = seed_vehicle(&pool).await;

    // The issue's Dec 16 session: 9.0 delivered, 8.1 battery, 0.6 thermal.
    let with_breakdown = open_session(&pool, vehicle, None).await;
    seed_reading(
        &pool,
        vehicle,
        Some(with_breakdown),
        1,
        0.1,
        Some(0.1),
        None,
    )
    .await;
    seed_reading(
        &pool,
        vehicle,
        Some(with_breakdown),
        45,
        4.6,
        Some(4.1),
        Some(0.4),
    )
    .await;
    seed_reading(
        &pool,
        vehicle,
        Some(with_breakdown),
        89,
        9.0,
        Some(8.1),
        Some(0.6),
    )
    .await;
    persist_charge_session(&pool, &completed(vehicle, with_breakdown, 7_900.0))
        .await
        .expect("close");
    let stored = energy(&pool, with_breakdown).await;
    assert_eq!(stored.kwh_added, Some(9.0));
    assert_eq!(stored.delivered_energy_kwh, Some(9.0));
    assert_eq!(stored.energy_into_battery_kwh, Some(8.1));
    assert_eq!(stored.energy_into_thermal_kwh, Some(0.6));
    assert_eq!(stored.energy_added_wh, Some(7_900.0));

    // Nothing from Rivian: the estimate is all there is.
    sqlx::query("DELETE FROM riviamigo.charge_sessions WHERE id = $1")
        .bind(with_breakdown)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("DELETE FROM timeseries.parallax_charge_breakdown_samples WHERE vehicle_id = $1")
        .bind(vehicle)
        .execute(&pool)
        .await
        .unwrap();
    let estimate_only = open_session(&pool, vehicle, None).await;
    persist_charge_session(&pool, &completed(vehicle, estimate_only, 7_900.0))
        .await
        .expect("close");
    let stored = energy(&pool, estimate_only).await;
    assert_eq!(stored.kwh_added, Some(7.9));
    assert_eq!(stored.delivered_energy_kwh, None);
}
