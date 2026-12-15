//! The battery mileage query behind the mileage-based charts, against the
//! migrated schema. Imported Home Assistant statistics store each hour's
//! odometer on one row and its means on another, so the query has to carry the
//! odometer forward onto the capacity rows. Needs the local TimescaleDB.

mod support;

use chrono::{DateTime, Duration, Utc};
use riviamigo_api::routes::battery::load_mileage_samples;
use sqlx::{postgres::PgPoolOptions, PgPool};
use support::TestDatabase;
use uuid::Uuid;

async fn test_pool() -> (TestDatabase, PgPool) {
    let database = TestDatabase::create("riviamigo_mileage_test").await;
    let pool = PgPoolOptions::new()
        .max_connections(2)
        .connect(database.url())
        .await
        .expect("db connect");
    sqlx::migrate!("./migrations")
        .run(&pool)
        .await
        .expect("migrate schema");
    (database, pool)
}

fn at(minutes: i64) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339("2025-02-24T08:00:00Z")
        .unwrap()
        .with_timezone(&Utc)
        + Duration::minutes(minutes)
}

async fn insert_vehicle(pool: &PgPool) -> Uuid {
    let user_id: Uuid =
        sqlx::query_scalar("INSERT INTO riviamigo.users (email) VALUES ($1) RETURNING id")
            .bind(format!("{}@example.test", Uuid::new_v4().simple()))
            .fetch_one(pool)
            .await
            .expect("insert user");
    sqlx::query_scalar(
        "INSERT INTO riviamigo.vehicles (user_id, rivian_vehicle_id, model, name, battery_capacity_wh)
         VALUES ($1, $2, 'R1T', 'Test truck', 135000)
         RETURNING id",
    )
    .bind(user_id)
    .bind(Uuid::new_v4().to_string())
    .fetch_one(pool)
    .await
    .expect("insert vehicle")
}

async fn insert_odometer(pool: &PgPool, vehicle_id: Uuid, minutes: i64, miles: f64) {
    sqlx::query(
        "INSERT INTO timeseries.telemetry (ts, vehicle_id, odometer_miles) VALUES ($1, $2, $3)",
    )
    .bind(at(minutes))
    .bind(vehicle_id)
    .bind(miles)
    .execute(pool)
    .await
    .expect("insert odometer");
}

async fn insert_capacity(pool: &PgPool, vehicle_id: Uuid, minutes: i64, odometer: Option<f64>) {
    sqlx::query(
        "INSERT INTO timeseries.telemetry
             (ts, vehicle_id, battery_capacity_wh, battery_level, distance_to_empty_mi, odometer_miles)
         VALUES ($1, $2, 128000, 80, 250, $3)",
    )
    .bind(at(minutes))
    .bind(vehicle_id)
    .bind(odometer)
    .execute(pool)
    .await
    .expect("insert capacity");
}

#[tokio::test]
async fn capacity_rows_take_the_last_odometer_reading() {
    let (_database, pool) = test_pool().await;
    let vehicle_id = insert_vehicle(&pool).await;

    // Statistics layout: the hour's means at :30, its odometer at :59.
    insert_odometer(&pool, vehicle_id, -1, 12_000.0).await;
    insert_capacity(&pool, vehicle_id, 30, None).await;
    insert_odometer(&pool, vehicle_id, 59, 12_003.0).await;
    insert_capacity(&pool, vehicle_id, 90, None).await;
    // A row with its own odometer keeps it.
    insert_capacity(&pool, vehicle_id, 100, Some(12_004.5)).await;
    // More than two hours after the last reading: no odometer is guessed.
    insert_capacity(&pool, vehicle_id, 240, None).await;

    let samples = load_mileage_samples(&pool, vehicle_id, at(0), at(300))
        .await
        .expect("load samples");
    let got: Vec<_> = samples
        .iter()
        .map(|sample| (sample.bucket, sample.odometer_miles))
        .collect();
    assert_eq!(
        got,
        vec![
            (at(30), Some(12_000.0)),
            (at(90), Some(12_003.0)),
            (at(100), Some(12_004.5)),
            (at(240), None),
        ]
    );
    assert!(samples
        .iter()
        .all(|sample| sample.battery_capacity_wh == Some(128_000.0)));
}

#[tokio::test]
async fn another_vehicles_odometer_is_not_borrowed() {
    let (_database, pool) = test_pool().await;
    let vehicle_id = insert_vehicle(&pool).await;
    let other = insert_vehicle(&pool).await;

    insert_odometer(&pool, other, 10, 50_000.0).await;
    insert_capacity(&pool, vehicle_id, 30, None).await;

    let samples = load_mileage_samples(&pool, vehicle_id, at(0), at(60))
        .await
        .expect("load samples");
    assert_eq!(samples.len(), 1);
    assert_eq!(samples[0].odometer_miles, None);
}
