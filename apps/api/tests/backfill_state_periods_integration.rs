//! Telemetry rows without a power reading must not split the state timeline
//! that `backfill_state_periods` writes. Needs the local TimescaleDB.

mod support;

use riviamigo_api::db::migrations::run_current_migrations;
use sqlx::postgres::PgPoolOptions;
use support::TestDatabase;
use uuid::Uuid;

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn rows_without_power_do_not_split_periods() {
    let database = TestDatabase::create("riviamigo_backfill_test").await;
    let pool = PgPoolOptions::new()
        .max_connections(2)
        .connect(database.url())
        .await
        .expect("db connect");
    run_current_migrations(&pool).await.expect("migrate");
    let user: Uuid = sqlx::query_scalar(
        "INSERT INTO riviamigo.users (email) VALUES ('backfill@example.test') RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .expect("user");
    let vehicle: Uuid = sqlx::query_scalar(
        "INSERT INTO riviamigo.vehicles (user_id, rivian_vehicle_id, model, name)
         VALUES ($1, 'backfill', 'R2', 'Test vehicle') RETURNING id",
    )
    .bind(user)
    .fetch_one(&pool)
    .await
    .expect("vehicle");
    sqlx::query(
        "INSERT INTO timeseries.telemetry (vehicle_id, ts, power_state, cabin_temp_c)
         SELECT $1, '2026-01-01T00:00:00Z'::timestamptz + make_interval(mins => m), power, cabin
         FROM (VALUES (0, NULL, 20.0), (1, 'drive', NULL), (2, NULL, 20.5), (3, 'drive', NULL),
                      (4, NULL, 21.0), (5, 'ready', NULL)) AS sample (m, power, cabin)",
    )
    .bind(vehicle)
    .execute(&pool)
    .await
    .expect("telemetry");

    let status = std::process::Command::new(env!("CARGO_BIN_EXE_backfill_state_periods"))
        .env("DATABASE_URL", database.url())
        .status()
        .expect("run backfill_state_periods");
    assert!(status.success());

    let states: Vec<String> = sqlx::query_scalar(
        "SELECT state FROM riviamigo.vehicle_state_periods WHERE vehicle_id = $1 ORDER BY started_at",
    )
    .bind(vehicle)
    .fetch_all(&pool)
    .await
    .expect("periods");
    assert_eq!(states, ["drive", "ready"]);
}
