//! Efficiency by speed and by trip length, against the migrated schema:
//! band edges are inclusive at the bottom, efficiency is distance-weighted,
//! empty bands stay gaps, metric edges are applied in km and km/h, and the
//! date range and tag filter narrow the trips. Needs the local TimescaleDB.

mod support;

use chrono::{DateTime, Duration, Utc};
use riviamigo_api::routes::{
    efficiency::bands::{load_efficiency_bands, BandDimension, BandUnits, EfficiencyBand},
    trip_tag_filter::TripTagFilter,
};
use sqlx::{postgres::PgPoolOptions, PgPool};
use support::TestDatabase;
use uuid::Uuid;

async fn test_pool() -> (TestDatabase, PgPool) {
    let database = TestDatabase::create("riviamigo_efficiency_bands_test").await;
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

fn at(hours: i64) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339("2026-06-01T08:00:00Z")
        .unwrap()
        .with_timezone(&Utc)
        + Duration::hours(hours)
}

async fn insert_vehicle(pool: &PgPool) -> (Uuid, Uuid) {
    let user_id: Uuid =
        sqlx::query_scalar("INSERT INTO riviamigo.users (email) VALUES ($1) RETURNING id")
            .bind(format!("{}@example.test", Uuid::new_v4().simple()))
            .fetch_one(pool)
            .await
            .expect("insert user");
    let vehicle_id = sqlx::query_scalar(
        "INSERT INTO riviamigo.vehicles (user_id, rivian_vehicle_id, model, name, battery_capacity_wh)
         VALUES ($1, $2, 'R1T', 'Test truck', 135000)
         RETURNING id",
    )
    .bind(user_id)
    .bind(Uuid::new_v4().to_string())
    .fetch_one(pool)
    .await
    .expect("insert vehicle");
    (user_id, vehicle_id)
}

/// A trip `hours` after the base time, `miles` long, lasting `minutes`.
async fn insert_trip(
    pool: &PgPool,
    vehicle_id: Uuid,
    hours: i64,
    miles: f64,
    minutes: i32,
    efficiency: Option<f64>,
) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO riviamigo.trips
             (vehicle_id, started_at, ended_at, distance_miles, duration_seconds, efficiency_wh_per_mile)
         VALUES ($1, $2, $2 + make_interval(mins => $3), $4, $3 * 60, $5)
         RETURNING id",
    )
    .bind(vehicle_id)
    .bind(at(hours))
    .bind(minutes)
    .bind(miles)
    .bind(efficiency)
    .fetch_one(pool)
    .await
    .expect("insert trip")
}

async fn load(
    pool: &PgPool,
    vehicle_id: Uuid,
    filter: &TripTagFilter,
    dimension: BandDimension,
    units: BandUnits,
) -> Vec<EfficiencyBand> {
    load_efficiency_bands(pool, vehicle_id, at(-1), at(100), filter, dimension, units)
        .await
        .expect("load bands")
}

fn band(bands: &[EfficiencyBand], low: f64) -> &EfficiencyBand {
    bands
        .iter()
        .find(|band| band.band_low == low)
        .unwrap_or_else(|| panic!("band {low}"))
}

#[tokio::test]
async fn trips_land_in_speed_and_length_bands_with_distance_weighted_efficiency() {
    let (_database, pool) = test_pool().await;
    let (_user, vehicle_id) = insert_vehicle(&pool).await;
    let other = insert_vehicle(&pool).await.1;

    // 10 mi in 60 min = exactly 10 mph: the lower edge belongs to 10-20.
    insert_trip(&pool, vehicle_id, 0, 10.0, 60, Some(400.0)).await;
    // 30 mi in 120 min = 15 mph, also 10-20; weighted (10*400 + 30*300) / 40.
    insert_trip(&pool, vehicle_id, 1, 30.0, 120, Some(300.0)).await;
    // 0.5 mi in 6 min = 5 mph, a sub-mile hop.
    insert_trip(&pool, vehicle_id, 2, 0.5, 6, Some(600.0)).await;
    // 170 mi in 120 min = 85 mph, the open-ended top band.
    insert_trip(&pool, vehicle_id, 3, 170.0, 120, Some(350.0)).await;
    // No efficiency reading, outside the range, zero duration: all ignored.
    insert_trip(&pool, vehicle_id, 4, 20.0, 30, None).await;
    insert_trip(&pool, vehicle_id, 500, 20.0, 30, Some(999.0)).await;
    insert_trip(&pool, vehicle_id, 5, 2.0, 0, Some(999.0)).await;
    // Another vehicle's trip never leaks in.
    insert_trip(&pool, other, 0, 45.0, 60, Some(999.0)).await;

    let all = TripTagFilter::default();
    let speed = load(
        &pool,
        vehicle_id,
        &all,
        BandDimension::Speed,
        BandUnits::Imperial,
    )
    .await;
    assert_eq!(speed.len(), 9);
    assert!(speed.iter().all(|band| band.unit == "mph"));
    let slow = band(&speed, 0.0);
    assert_eq!(
        (slow.trip_count, slow.total_miles, slow.avg_efficiency_wh_mi),
        (1, 0.5, Some(600.0))
    );
    let city = band(&speed, 10.0);
    assert_eq!(city.band_high, Some(20.0));
    assert_eq!(city.trip_count, 2);
    assert_eq!(city.total_miles, 40.0);
    assert_eq!(city.avg_efficiency_wh_mi, Some(325.0));
    let fast = band(&speed, 80.0);
    assert_eq!((fast.band_high, fast.trip_count), (None, 1));
    // Empty bands are gaps, never zero efficiency.
    let empty = band(&speed, 40.0);
    assert_eq!(
        (
            empty.trip_count,
            empty.total_miles,
            empty.avg_efficiency_wh_mi
        ),
        (0, 0.0, None)
    );

    let length = load(
        &pool,
        vehicle_id,
        &all,
        BandDimension::TripLength,
        BandUnits::Imperial,
    )
    .await;
    assert_eq!(length.len(), 8);
    assert_eq!(band(&length, 0.0).trip_count, 1);
    // The zero-duration trip (2 mi) counts here: length needs no duration.
    assert_eq!(band(&length, 1.0).trip_count, 1);
    // 10 mi is the lower edge of 10-25.
    assert_eq!(band(&length, 10.0).trip_count, 1);
    assert_eq!(band(&length, 5.0).trip_count, 0);
    assert_eq!(band(&length, 25.0).total_miles, 30.0);
    assert_eq!(band(&length, 100.0).avg_efficiency_wh_mi, Some(350.0));
}

#[tokio::test]
async fn metric_bands_use_kilometre_edges_and_the_tag_filter_applies() {
    let (_database, pool) = test_pool().await;
    let (user_id, vehicle_id) = insert_vehicle(&pool).await;

    // Length: 1 mi = 1.6 km (0-2), 25 mi = 40.2 km (40-80), 60 mi = 96.6 km (80-160).
    // Speed: 10 mph = 16.1 km/h (15-30), 25 mph = 40.2 km/h (30-45), 60 mph = 96.6 km/h (90-105).
    let short = insert_trip(&pool, vehicle_id, 0, 1.0, 6, Some(500.0)).await;
    insert_trip(&pool, vehicle_id, 1, 25.0, 60, Some(320.0)).await;
    insert_trip(&pool, vehicle_id, 2, 60.0, 60, Some(360.0)).await;

    let all = TripTagFilter::default();
    let km = load(
        &pool,
        vehicle_id,
        &all,
        BandDimension::TripLength,
        BandUnits::Metric,
    )
    .await;
    assert!(km.iter().all(|band| band.unit == "km"));
    assert_eq!(band(&km, 0.0).trip_count, 1);
    assert_eq!(band(&km, 40.0).trip_count, 1);
    assert_eq!(band(&km, 80.0).trip_count, 1);
    // Distance stays in miles; the client converts it for display.
    assert_eq!(band(&km, 40.0).total_miles, 25.0);

    let kmh = load(
        &pool,
        vehicle_id,
        &all,
        BandDimension::Speed,
        BandUnits::Metric,
    )
    .await;
    assert!(kmh.iter().all(|band| band.unit == "km/h"));
    assert_eq!(band(&kmh, 0.0).trip_count, 0);
    assert_eq!(band(&kmh, 15.0).trip_count, 1);
    assert_eq!(band(&kmh, 30.0).trip_count, 1);
    assert_eq!(band(&kmh, 90.0).trip_count, 1);
    assert_eq!(band(&kmh, 120.0).band_high, None);

    let tag_id: Uuid = sqlx::query_scalar(
        "INSERT INTO riviamigo.trip_tags (vehicle_id, name, normalized_name, created_by)
         VALUES ($1, 'Errands', 'errands', $2) RETURNING id",
    )
    .bind(vehicle_id)
    .bind(user_id)
    .fetch_one(&pool)
    .await
    .expect("insert tag");
    sqlx::query(
        "INSERT INTO riviamigo.trip_tag_assignments (trip_id, tag_id, assigned_by) VALUES ($1, $2, $3)",
    )
    .bind(short)
    .bind(tag_id)
    .bind(user_id)
    .execute(&pool)
    .await
    .expect("tag trip");

    let tagged = TripTagFilter {
        tag_ids: Some(vec![tag_id]),
        ..TripTagFilter::default()
    };
    let filtered = load(
        &pool,
        vehicle_id,
        &tagged,
        BandDimension::TripLength,
        BandUnits::Imperial,
    )
    .await;
    assert_eq!(filtered.iter().map(|band| band.trip_count).sum::<i64>(), 1);
    assert_eq!(band(&filtered, 1.0).trip_count, 1);
}
