use chrono::{Duration, Utc};
use uuid::Uuid;

use super::{record_cold_limits, TelemetryEvent};
use crate::services::charge_energy::db_tests::{seed_vehicle, test_pool};
use crate::services::drive_state::{Source, StateRecorder};
use crate::services::trip_drive_data::settle;

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn a_limit_told_late_corrects_the_trips_since() {
    let (_database, pool) = test_pool("riviamigo_late_cold_limit_test").await;
    let vehicle = seed_vehicle(&pool).await;
    let start = Utc::now() - Duration::hours(12);
    let mut states = StateRecorder::new(Source::VehicleState);
    let regen = |limited, hour_tenths: i64| TelemetryEvent {
        regen_limited_cold: Some(limited),
        ..TelemetryEvent::empty(vehicle, start + Duration::minutes(6 * hour_tenths))
    };
    record_cold_limits(&pool, vehicle, &regen(true, 0), &mut states).await;

    // Driven two hours in, while this feed was away.
    let trip: Uuid = sqlx::query_scalar(
        "INSERT INTO riviamigo.trips (vehicle_id, started_at, ended_at, duration_seconds)
         VALUES ($1, $2, $3, 3600) RETURNING id",
    )
    .bind(vehicle)
    .bind(start + Duration::hours(2))
    .bind(start + Duration::hours(3))
    .fetch_one(&pool)
    .await
    .unwrap();
    settle(&pool, trip).await.unwrap();
    let limited = || async {
        sqlx::query_scalar::<_, Option<i32>>(
            "SELECT regen_limited_cold_seconds FROM riviamigo.trips WHERE id = $1",
        )
        .bind(trip)
        .fetch_one(&pool)
        .await
        .unwrap()
    };
    assert_eq!(limited().await, Some(3_600));

    // It is back, and the limit had ended after half an hour.
    record_cold_limits(&pool, vehicle, &regen(false, 5), &mut states).await;
    for _ in 0..100 {
        if limited().await == Some(0) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert_eq!(limited().await, Some(0));
    pool.close().await;
}
