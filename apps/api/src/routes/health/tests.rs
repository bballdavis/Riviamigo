use super::fetch_latest;
use sqlx::{postgres::PgPoolOptions, PgPool};
use uuid::Uuid;

async fn seed_vehicle(pool: &PgPool) -> Uuid {
    let user_id: Uuid = sqlx::query_scalar(
        "INSERT INTO riviamigo.users (email, password_hash) VALUES ($1, 'test-only') RETURNING id",
    )
    .bind(format!("health-test-{}@example.test", Uuid::new_v4()))
    .fetch_one(pool)
    .await
    .expect("seed user");
    sqlx::query_scalar(
        "INSERT INTO riviamigo.vehicles (user_id, rivian_vehicle_id, model, name)
         VALUES ($1, $2, 'R1T', 'Test truck') RETURNING id",
    )
    .bind(user_id)
    .bind(Uuid::new_v4().to_string())
    .fetch_one(pool)
    .await
    .expect("seed vehicle")
}

/// Rivian sends only changed fields: the 12V health arrives on one row
/// and a later row holds only the HV thermal and OTA state. Each value on
/// the Health page is still its own last known one.
#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn each_health_value_is_its_own_last_known_value() {
    let database = crate::db::test_database::TestDatabase::create("riviamigo_health_test").await;
    let pool = PgPoolOptions::new()
        .max_connections(2)
        .connect(database.url())
        .await
        .expect("connect");
    crate::db::migrations::run_current_migrations(&pool)
        .await
        .expect("migrate");
    let vehicle_id = seed_vehicle(&pool).await;

    assert!(fetch_latest(&pool, vehicle_id).await.unwrap().is_none());

    // The worker keeps each field's last value in vehicle_latest_status.
    for (twelve_volt, thermal, ota) in [
        (Some("NORMAL_OPERATION"), None, None),
        (None, Some("off"), Some("Idle")),
    ] {
        sqlx::query(
            "INSERT INTO riviamigo.vehicle_latest_status
                 (vehicle_id, ts, twelve_volt_health, hv_thermal_event, ota_status)
             VALUES ($1, now(), $2, $3, $4)
             ON CONFLICT (vehicle_id) DO UPDATE SET
                 ts = EXCLUDED.ts,
                 twelve_volt_health = COALESCE(EXCLUDED.twelve_volt_health, riviamigo.vehicle_latest_status.twelve_volt_health),
                 hv_thermal_event = COALESCE(EXCLUDED.hv_thermal_event, riviamigo.vehicle_latest_status.hv_thermal_event),
                 ota_status = COALESCE(EXCLUDED.ota_status, riviamigo.vehicle_latest_status.ota_status)",
        )
        .bind(vehicle_id)
        .bind(twelve_volt)
        .bind(thermal)
        .bind(ota)
        .execute(&pool)
        .await
        .expect("upsert latest status");
    }

    let latest = fetch_latest(&pool, vehicle_id).await.unwrap().unwrap();
    assert_eq!(
        latest.twelve_volt_health.as_deref(),
        Some("NORMAL_OPERATION")
    );
    assert_eq!(latest.hv_thermal_event.as_deref(), Some("off"));
    assert_eq!(latest.ota_status.as_deref(), Some("Idle"));
    pool.close().await;
}
