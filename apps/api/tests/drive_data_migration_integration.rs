//! Migration 0065 puts parked climate and vehicle systems the right way
//! round and keeps the stored pack capacity under its own name. Needs the
//! local TimescaleDB.

mod support;

use riviamigo_api::db::migrations::MIGRATOR;
use sqlx::{
    postgres::{PgConnectOptions, PgPoolOptions},
    PgPool,
};
use support::TestDatabase;
use uuid::Uuid;

async fn connect(database: &TestDatabase) -> PgPool {
    PgPoolOptions::new()
        .max_connections(2)
        .connect(database.url())
        .await
        .expect("db connect")
}

/// Runs with `search_path` on `public`, where the migration ledger is.
async fn migrate_to(database: &TestDatabase, version: i64) {
    let options: PgConnectOptions = database.url().parse().expect("database url");
    let pool = PgPoolOptions::new()
        .max_connections(1)
        .connect_with(options.options([("search_path", "public")]))
        .await
        .expect("db connect");
    MIGRATOR
        .run_to(version, &pool)
        .await
        .unwrap_or_else(|error| panic!("migrate to {version}: {error}"));
    pool.close().await;
}

#[tokio::test]
async fn stored_history_moves_to_the_right_names() {
    let database = TestDatabase::create("riviamigo_drive_data_migration_test").await;
    migrate_to(&database, 64).await;
    let pool = connect(&database).await;
    let user_id: Uuid =
        sqlx::query_scalar("INSERT INTO riviamigo.users (email) VALUES ($1) RETURNING id")
            .bind(format!("{}@example.test", Uuid::new_v4().simple()))
            .fetch_one(&pool)
            .await
            .unwrap();
    let vehicle_id: Uuid = sqlx::query_scalar(
        "INSERT INTO riviamigo.vehicles (user_id, rivian_vehicle_id, model, name)
         VALUES ($1, 'v', 'R1S', 'Test vehicle') RETURNING id",
    )
    .bind(user_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    // As the old decoder stored it: 0.9 kWh of climate filed as vehicle systems.
    sqlx::query(
        "INSERT INTO timeseries.parallax_parked_energy_samples
             (vehicle_id, source_at, received_at, payload_hash, period_window,
              vehicle_systems_kwh, climate_kwh, vehicle_systems_range_impact_km, climate_range_impact_km)
         VALUES ($1, now(), now(), 'x', '8h', 0.9, 1.8, 3, 6)",
    )
    .bind(vehicle_id)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO riviamigo.charge_sessions
             (vehicle_id, started_at, source, parallax_pack_energy_kwh, parallax_pack_energy_observed_at)
         VALUES ($1, now(), 'telemetry', 108.5, now())",
    )
    .bind(vehicle_id)
    .execute(&pool)
    .await
    .unwrap();
    pool.close().await;

    migrate_to(&database, 65).await;
    let pool = connect(&database).await;
    let parked: (f64, f64, f64, f64) = sqlx::query_as(
        "SELECT climate_kwh::float8, vehicle_systems_kwh::float8,
                climate_range_impact_km::float8, vehicle_systems_range_impact_km::float8
         FROM timeseries.parallax_parked_energy_samples",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!((parked.0 - 0.9).abs() < 1e-6 && (parked.1 - 1.8).abs() < 1e-6);
    assert_eq!((parked.2, parked.3), (3.0, 6.0));
    let charge: (Option<f64>, bool, Option<f64>) = sqlx::query_as(
        "SELECT parallax_pack_capacity_kwh, parallax_pack_capacity_observed_at IS NOT NULL,
                parallax_pack_energy_kwh FROM riviamigo.charge_sessions",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(charge, (Some(108.5), true, None));
    pool.close().await;
}
