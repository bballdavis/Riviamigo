use super::{fetch_extended_telemetry, fetch_latest, fetch_sw_history};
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

/// The newest Parallax OTA frame is served under `extended_telemetry.ota`,
/// the vehicleState OTA fields under `latest`, and each software history
/// entry carries its git hash.
#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn ota_progress_and_git_hashes_are_served() {
    let database =
        crate::db::test_database::TestDatabase::create("riviamigo_health_ota_test").await;
    let pool = PgPoolOptions::new()
        .max_connections(2)
        .connect(database.url())
        .await
        .expect("connect");
    crate::db::migrations::run_current_migrations(&pool)
        .await
        .expect("migrate");
    let vehicle_id = seed_vehicle(&pool).await;

    let extended = fetch_extended_telemetry(&pool, vehicle_id).await.unwrap();
    assert!(extended.ota.is_none());

    for (minutes, hash, status, progress) in [
        (10, b"older".as_slice(), "downloading", 40),
        (20, b"newer".as_slice(), "downloading", 42),
    ] {
        sqlx::query(
            "INSERT INTO timeseries.parallax_ota_samples
                 (vehicle_id, source_at, received_at, payload_hash, status, update_in_progress,
                  download_progress, install_ready, pending_reasons, current_version,
                  current_git_hash, available_version, available_git_hash)
             VALUES ($1, now() - make_interval(mins => 30 - $2), now(), $3, $4, true, $5,
                     false, ARRAY['not_parked','unplugged'], '2026.36.1', '0a1b2c3d',
                     '2026.40.0', '9f8e7d6c')",
        )
        .bind(vehicle_id)
        .bind(minutes)
        .bind(hash)
        .bind(status)
        .bind(progress)
        .execute(&pool)
        .await
        .expect("insert OTA sample");
    }
    let ota = fetch_extended_telemetry(&pool, vehicle_id)
        .await
        .unwrap()
        .ota
        .expect("OTA sample");
    let json = serde_json::to_value(&ota).unwrap();
    assert_eq!(json["status"], "downloading");
    assert_eq!(json["download_progress"], 42);
    assert_eq!(json["update_in_progress"], true);
    assert_eq!(json["install_progress"], serde_json::Value::Null);
    assert_eq!(
        json["pending_reasons"],
        serde_json::json!(["not_parked", "unplugged"])
    );
    assert_eq!(json["available_git_hash"], "9f8e7d6c");
    assert!(json["source_at"].is_string());

    sqlx::query(
        "INSERT INTO riviamigo.vehicle_latest_status
             (vehicle_id, ts, ota_ts, ota_download_progress, ota_install_ready,
              ota_current_version_git_hash, ota_install_time)
         VALUES ($1, now(), now() - interval '1 hour', 42, 'ota_not_available', '0a1b2c3d', 1790977560)",
    )
    .bind(vehicle_id)
    .execute(&pool)
    .await
    .expect("latest status");
    let latest =
        serde_json::to_value(fetch_latest(&pool, vehicle_id).await.unwrap().unwrap()).unwrap();
    assert_eq!(latest["ota_download_progress"], 42);
    assert!(latest["ota_ts"].is_string());
    assert_eq!(latest["ota_install_ready"], "ota_not_available");
    assert_eq!(latest["ota_current_version_git_hash"], "0a1b2c3d");
    assert_eq!(latest["ota_install_time"], 1_790_977_560_i64);
    assert_eq!(latest["ota_install_progress"], serde_json::Value::Null);

    sqlx::query(
        "INSERT INTO riviamigo.software_versions (vehicle_id, version, git_hash, installed_at, observed_until)
         VALUES ($1, '2026.36.1', '0a1b2c3d', now() - interval '2 days', now() - interval '1 day'),
                ($1, '2026.36.1', NULL, now() - interval '1 day', NULL)",
    )
    .bind(vehicle_id)
    .execute(&pool)
    .await
    .expect("software history");
    let history = serde_json::to_value(fetch_sw_history(&pool, vehicle_id).await.unwrap()).unwrap();
    assert_eq!(history[0]["git_hash"], serde_json::Value::Null);
    assert_eq!(history[1]["git_hash"], "0a1b2c3d");
    pool.close().await;
}

/// The newest pack temperature and what each drive state last was. A state
/// the vehicle never reported stays null, not false.
#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn pack_temperature_and_drive_states_are_served() {
    let database =
        crate::db::test_database::TestDatabase::create("riviamigo_health_drive_test").await;
    let pool = PgPoolOptions::new()
        .max_connections(2)
        .connect(database.url())
        .await
        .expect("connect");
    crate::db::migrations::run_current_migrations(&pool)
        .await
        .expect("migrate");
    let vehicle_id = seed_vehicle(&pool).await;

    let empty = fetch_extended_telemetry(&pool, vehicle_id).await.unwrap();
    assert!(empty.pack_temperature.is_none());
    assert_eq!(empty.drive_state.source_at, None);
    assert_eq!(empty.drive_state.trailer_connected, None);

    for (minutes, average) in [(20, 4.0), (10, 6.0)] {
        sqlx::query(
            "INSERT INTO timeseries.parallax_battery_samples
                 (vehicle_id, source_at, received_at, cell_temp_avg_c, cell_temp_min_c, cell_temp_max_c)
             VALUES ($1, now() - make_interval(mins => $2), now(), $3, $3 - 1, $3 + 1)",
        )
        .bind(vehicle_id)
        .bind(minutes)
        .bind(average)
        .execute(&pool)
        .await
        .unwrap();
    }
    for (signal, source, minutes, value) in [
        ("regen_limited_cold", "parallax", 30, "true"),
        ("regen_limited_cold", "parallax", 5, "false"),
        ("accel_limited_cold", "parallax", 30, "false"),
        ("accel_limited_cold", "vehicle_state", 20, "true"),
        // A feed that went quiet does not hold a limit the other saw end.
        ("power_limited_cold", "parallax", 90, "true"),
        ("power_limited_cold", "vehicle_state", 15, "false"),
        ("driver", "parallax", 1, "someone"),
    ] {
        sqlx::query(
            "INSERT INTO timeseries.vehicle_drive_state_changes
                 (vehicle_id, signal, source, source_at, received_at, value)
             VALUES ($1, $2, $3, now() - make_interval(mins => $4), now(), $5)",
        )
        .bind(vehicle_id)
        .bind(signal)
        .bind(source)
        .bind(minutes)
        .bind(value)
        .execute(&pool)
        .await
        .unwrap();
    }
    let extended = fetch_extended_telemetry(&pool, vehicle_id).await.unwrap();
    let pack = extended.pack_temperature.unwrap();
    assert_eq!(
        (pack.coldest_c, pack.average_c, pack.hottest_c),
        (5.0, 6.0, 7.0)
    );
    let state = extended.drive_state;
    assert_eq!(state.regen_limited_cold, Some(false));
    assert_eq!(state.accel_limited_cold, Some(true));
    assert_eq!(state.power_limited_cold, Some(false));
    assert_eq!(state.trailer_connected, None);
    pool.close().await;
}
