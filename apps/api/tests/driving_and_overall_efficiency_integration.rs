//! Daily driving totals and overall efficiency, against the migrated schema:
//! trips land on their local day in the app timezone, tags narrow them, and
//! the energy balance counts charging that crosses the edge of the range only
//! for the part inside it. Needs the local TimescaleDB.

mod support;

use chrono::{DateTime, Duration, Utc};
use riviamigo_api::routes::{
    efficiency::overall::load_overall_efficiency,
    trip_tag_filter::TripTagFilter,
    trips::daily::{load_driving_days, DrivingDay},
};
use sqlx::{postgres::PgPoolOptions, PgPool};
use support::TestDatabase;
use uuid::Uuid;

async fn test_pool() -> (TestDatabase, PgPool) {
    let database = TestDatabase::create("riviamigo_driving_days_test").await;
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
    DateTime::parse_from_rfc3339("2026-06-01T00:00:00Z")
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
         VALUES ($1, $2, 'R1T', 'Test truck', 100000)
         RETURNING id",
    )
    .bind(user_id)
    .bind(Uuid::new_v4().to_string())
    .fetch_one(pool)
    .await
    .expect("insert vehicle");
    (user_id, vehicle_id)
}

async fn insert_trip(
    pool: &PgPool,
    vehicle_id: Uuid,
    hours: i64,
    miles: f64,
    max_mph: f64,
) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO riviamigo.trips
             (vehicle_id, started_at, ended_at, distance_miles, duration_seconds, max_speed_mph)
         VALUES ($1, $2, $2 + interval '30 minutes', $3, 1800, $4) RETURNING id",
    )
    .bind(vehicle_id)
    .bind(at(hours))
    .bind(miles)
    .bind(max_mph)
    .fetch_one(pool)
    .await
    .expect("insert trip")
}

async fn insert_level(pool: &PgPool, vehicle_id: Uuid, hours: i64, soc: f64) {
    sqlx::query(
        "INSERT INTO timeseries.telemetry (vehicle_id, ts, battery_level) VALUES ($1, $2, $3)",
    )
    .bind(vehicle_id)
    .bind(at(hours))
    .bind(soc)
    .execute(pool)
    .await
    .expect("insert telemetry");
}

async fn insert_charge(pool: &PgPool, vehicle_id: Uuid, hours: (i64, i64), soc: (f64, f64)) {
    sqlx::query(
        "INSERT INTO riviamigo.charge_sessions
             (vehicle_id, started_at, ended_at, soc_start, soc_end, energy_into_battery_kwh)
         VALUES ($1, $2, $3, $4, $5, $5 - $4)",
    )
    .bind(vehicle_id)
    .bind(at(hours.0))
    .bind(at(hours.1))
    .bind(soc.0)
    .bind(soc.1)
    .execute(pool)
    .await
    .expect("insert charge");
}

#[tokio::test]
async fn trips_add_up_on_the_local_day_they_started() {
    let (_database, pool) = test_pool().await;
    let (user_id, vehicle_id) = insert_vehicle(&pool).await;
    let other = insert_vehicle(&pool).await.1;
    sqlx::query(
        "INSERT INTO riviamigo.system_config (key, value) VALUES ('app_timezone', 'America/Los_Angeles')
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    )
    .execute(&pool)
    .await
    .unwrap();

    // 02:00 UTC on June 2 is still June 1 in Los Angeles.
    let tagged = insert_trip(&pool, vehicle_id, 20, 10.0, 65.0).await;
    insert_trip(&pool, vehicle_id, 26, 5.0, 72.0).await;
    // June 3, recorded without speed readings.
    insert_trip(&pool, vehicle_id, 60, 2.5, 0.0).await;
    insert_trip(&pool, other, 20, 99.0, 99.0).await;

    let all = TripTagFilter::default();
    let days = load_driving_days(&pool, vehicle_id, at(0), at(100), &all)
        .await
        .unwrap();
    assert_eq!(days.len(), 2, "days without trips are left out");
    assert_eq!(days[0].day_local, "2026-06-01");
    assert_eq!(days[0].day_start.to_rfc3339(), "2026-06-01T00:00:00+00:00");
    assert_eq!((days[0].trip_count, days[0].duration_seconds), (2, 3600));
    assert_eq!(days[0].distance_miles, 15.0);
    assert_eq!(days[0].max_speed_mph, Some(72.0));
    let trips = |day: usize, days: &[DrivingDay]| {
        days[day]
            .trips
            .iter()
            .map(|trip| (trip.started_at, trip.distance_miles))
            .collect::<Vec<_>>()
    };
    assert_eq!(trips(0, &days), [(at(20), 10.0), (at(26), 5.0)]);
    assert_eq!(days[1].day_local, "2026-06-03");
    assert_eq!(days[1].max_speed_mph, None);
    assert_eq!(trips(1, &days), [(at(60), 2.5)]);

    // Saved without a distance, and started before the day's other trips.
    sqlx::query("INSERT INTO riviamigo.trips (vehicle_id, started_at, ended_at) VALUES ($1, $2, $2 + interval '5 minutes')")
        .bind(vehicle_id)
        .bind(at(58))
        .execute(&pool)
        .await
        .unwrap();
    let days = load_driving_days(&pool, vehicle_id, at(0), at(100), &all)
        .await
        .unwrap();
    assert_eq!((days[1].trip_count, days[1].distance_miles), (2, 2.5));
    assert_eq!(trips(1, &days), [(at(58), 0.0), (at(60), 2.5)]);

    let tag_id: Uuid = sqlx::query_scalar(
        "INSERT INTO riviamigo.trip_tags (vehicle_id, name, normalized_name, created_by) VALUES ($1, 'Commute', 'commute', $2) RETURNING id",
    )
    .bind(vehicle_id)
    .bind(user_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO riviamigo.trip_tag_assignments (trip_id, tag_id, assigned_by) VALUES ($1, $2, $3)")
        .bind(tagged)
        .bind(tag_id)
        .bind(user_id)
        .execute(&pool)
        .await
        .unwrap();
    let commute = TripTagFilter {
        tag_ids: Some(vec![tag_id]),
        ..Default::default()
    };
    let days = load_driving_days(&pool, vehicle_id, at(0), at(100), &commute)
        .await
        .unwrap();
    assert_eq!((days.len(), days[0].distance_miles), (1, 10.0));
    assert_eq!(
        days[0].trips.len(),
        1,
        "the trips are narrowed like the totals"
    );
}

#[tokio::test]
async fn overall_efficiency_balances_the_battery_against_charging() {
    let (_database, pool) = test_pool().await;
    let vehicle_id = insert_vehicle(&pool).await.1;
    let load = |from, to| load_overall_efficiency(&pool, vehicle_id, at(from), at(to));

    assert_eq!(load(0, 168).await.unwrap(), None, "no readings at all");

    // Asleep since the day before; a charge from 60 to 90 ran while the range
    // opened at 80, so only the last 10 points of it happened inside.
    insert_charge(&pool, vehicle_id, (-3, 2), (60.0, 90.0)).await;
    insert_level(&pool, vehicle_id, -1, 80.0).await;
    insert_level(&pool, vehicle_id, 2, 90.0).await;
    // Driven and parked down to 30, charged by 40, and 50 at the end.
    insert_charge(&pool, vehicle_id, (100, 104), (30.0, 70.0)).await;
    insert_level(&pool, vehicle_id, 160, 50.0).await;
    insert_trip(&pool, vehicle_id, 20, 100.0, 60.0).await;
    insert_trip(&pool, vehicle_id, 120, 60.0, 60.0).await;
    // Outside the range.
    insert_trip(&pool, vehicle_id, 300, 500.0, 60.0).await;

    let result = load(0, 168).await.unwrap().expect("overall efficiency");
    // (80 - 50) + 10 + 40 = 80 kWh of a 100 kWh battery over 160 miles.
    assert!((result.energy_used_kwh - 80.0).abs() < 1e-6, "{result:?}");
    assert_eq!(result.miles, 160.0);
    assert!((result.wh_per_mi - 500.0).abs() < 1e-6);

    assert_eq!(load(0, 24).await.unwrap(), None, "one day is too short");
}

#[tokio::test]
async fn a_charge_after_the_last_reading_makes_it_stale() {
    let (_database, pool) = test_pool().await;
    let vehicle_id = insert_vehicle(&pool).await.1;
    // Collection stopped at 30%; a charge to 80% before the range was imported
    // later, and readings resumed at 78%.
    insert_level(&pool, vehicle_id, -72, 30.0).await;
    insert_charge(&pool, vehicle_id, (-24, -20), (30.0, 80.0)).await;
    insert_level(&pool, vehicle_id, 1, 78.0).await;
    insert_level(&pool, vehicle_id, 160, 28.0).await;
    insert_trip(&pool, vehicle_id, 20, 100.0, 60.0).await;

    let result = load_overall_efficiency(&pool, vehicle_id, at(0), at(168))
        .await
        .unwrap()
        .expect("overall efficiency");
    assert!((result.energy_used_kwh - 50.0).abs() < 1e-6, "{result:?}");
}

#[tokio::test]
async fn driving_nobody_recorded_is_left_out_with_its_energy() {
    let (_database, pool) = test_pool().await;
    let vehicle_id = insert_vehicle(&pool).await.1;
    insert_level(&pool, vehicle_id, 0, 80.0).await;
    insert_trip(&pool, vehicle_id, 20, 100.0, 60.0).await;
    insert_level(&pool, vehicle_id, 60, 40.0).await;
    // Collection is down for a road trip; only Rivian's charge history remains.
    sqlx::query(
        "INSERT INTO riviamigo.charge_sessions (vehicle_id, started_at, ended_at, kwh_added)
         VALUES ($1, $2, $3, 600)",
    )
    .bind(vehicle_id)
    .bind(at(90))
    .bind(at(100))
    .execute(&pool)
    .await
    .unwrap();
    insert_level(&pool, vehicle_id, 200, 70.0).await;
    insert_level(&pool, vehicle_id, 260, 60.0).await;

    let load = || load_overall_efficiency(&pool, vehicle_id, at(0), at(300));
    let expect_recorded_only = |result: Option<_>, why: &str| {
        let result: riviamigo_api::routes::efficiency::overall::OverallEfficiency =
            result.expect(why);
        // 40 + 10 kWh over the 100 recorded miles.
        assert!(
            (result.energy_used_kwh - 50.0).abs() < 1e-4,
            "{why}: {result:?}"
        );
        assert_eq!(result.miles, 100.0, "{why}");
    };
    expect_recorded_only(load().await.unwrap(), "no odometer, an unseen charge");

    let odometer = |hours: i64, miles: f64| {
        sqlx::query(
            "UPDATE timeseries.telemetry SET odometer_miles=$3 WHERE vehicle_id=$1 AND ts=$2",
        )
        .bind(vehicle_id)
        .bind(at(hours))
        .bind(miles)
        .execute(&pool)
    };
    for (hours, miles) in [(0, 1000.0), (60, 1100.0), (200, 3100.0), (260, 3100.0)] {
        odometer(hours, miles).await.unwrap();
    }
    expect_recorded_only(load().await.unwrap(), "the odometer moved");

    // Parked throughout, the charge is real and so is everything it covered.
    for (hours, miles) in [(200, 1100.0), (260, 1100.0)] {
        odometer(hours, miles).await.unwrap();
    }
    let parked = load().await.unwrap().expect("overall efficiency");
    assert!((parked.energy_used_kwh - 620.0).abs() < 1e-4, "{parked:?}");
}
