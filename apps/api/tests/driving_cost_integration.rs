//! The parts behind the Cost per Mile card and chart, against the migrated
//! schema: which trips and charges count, on which local day, and which price
//! applies when the range has none. Needs the local TimescaleDB.

mod support;

use chrono::{DateTime, Duration, Utc};
use riviamigo_api::routes::{
    trip_tag_filter::TripTagFilter,
    trips::cost::{load_driving_cost, DrivingCost},
};
use sqlx::{postgres::PgPoolOptions, PgPool};
use support::TestDatabase;
use uuid::Uuid;

struct Fixture {
    _database: TestDatabase,
    pool: PgPool,
    user_id: Uuid,
    vehicle_id: Uuid,
}

fn at(hours: i64) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339("2026-06-01T00:00:00Z")
        .unwrap()
        .with_timezone(&Utc)
        + Duration::hours(hours)
}

fn close(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() < 1e-9,
        "{actual} is not {expected}"
    );
}

impl Fixture {
    async fn new() -> Self {
        let database = TestDatabase::create("riviamigo_driving_cost_test").await;
        let pool = PgPoolOptions::new()
            .max_connections(2)
            .connect(database.url())
            .await
            .expect("db connect");
        sqlx::migrate!("./migrations")
            .run(&pool)
            .await
            .expect("migrate schema");
        let user_id: Uuid =
            sqlx::query_scalar("INSERT INTO riviamigo.users (email) VALUES ($1) RETURNING id")
                .bind(format!("{}@example.test", Uuid::new_v4().simple()))
                .fetch_one(&pool)
                .await
                .unwrap();
        let vehicle_id = vehicle(&pool, user_id).await;
        Self {
            _database: database,
            pool,
            user_id,
            vehicle_id,
        }
    }

    async fn load(&self, from: i64, to: i64) -> DrivingCost {
        self.load_tagged(from, to, &TripTagFilter::default()).await
    }

    async fn load_tagged(&self, from: i64, to: i64, tags: &TripTagFilter) -> DrivingCost {
        load_driving_cost(&self.pool, self.vehicle_id, at(from), at(to), tags)
            .await
            .unwrap()
    }

    async fn trip(&self, hours: i64, miles: f64, wh_per_mile: Option<f64>) -> Uuid {
        trip(&self.pool, self.vehicle_id, hours, miles, wh_per_mile).await
    }

    async fn charge(&self, hours: i64, kwh: Option<f64>, cost: Option<f64>) {
        charge(&self.pool, self.vehicle_id, hours, kwh, cost).await;
    }

    async fn level(&self, minutes: i64, soc: f64) {
        sqlx::query(
            "INSERT INTO timeseries.telemetry (vehicle_id, ts, battery_level, battery_capacity_wh)
             VALUES ($1, $2, $3, 100000)",
        )
        .bind(self.vehicle_id)
        .bind(at(0) + Duration::minutes(minutes))
        .bind(soc)
        .execute(&self.pool)
        .await
        .unwrap();
    }
}

async fn vehicle(pool: &PgPool, user_id: Uuid) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO riviamigo.vehicles (user_id, rivian_vehicle_id, model, name, battery_capacity_wh)
         VALUES ($1, $2, 'R1T', 'Test truck', 100000) RETURNING id",
    )
    .bind(user_id)
    .bind(Uuid::new_v4().to_string())
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn trip(
    pool: &PgPool,
    vehicle_id: Uuid,
    hours: i64,
    miles: f64,
    wh_per_mile: Option<f64>,
) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO riviamigo.trips
             (vehicle_id, started_at, ended_at, distance_miles, duration_seconds, efficiency_wh_per_mile)
         VALUES ($1, $2, $2 + interval '30 minutes', $3, 1800, $4) RETURNING id",
    )
    .bind(vehicle_id)
    .bind(at(hours))
    .bind(miles)
    .bind(wh_per_mile)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn charge(pool: &PgPool, vehicle_id: Uuid, hours: i64, kwh: Option<f64>, cost: Option<f64>) {
    sqlx::query(
        "INSERT INTO riviamigo.charge_sessions
             (vehicle_id, started_at, ended_at, kwh_added, energy_added_wh, cost_usd)
         VALUES ($1, $2, $2 + interval '1 hour', $3, 99000, $4)",
    )
    .bind(vehicle_id)
    .bind(at(hours))
    .bind(kwh)
    .bind(cost)
    .execute(pool)
    .await
    .unwrap();
}

#[tokio::test]
async fn a_vehicle_with_no_history_has_no_days_and_no_price() {
    let f = Fixture::new().await;
    assert_eq!(
        f.load(0, 100).await,
        DrivingCost {
            days: vec![],
            earlier_price_per_kwh: None,
            parked_included: true
        }
    );
}

#[tokio::test]
async fn only_usable_trips_and_priced_charges_count_on_their_local_day() {
    let f = Fixture::new().await;
    sqlx::query(
        "INSERT INTO riviamigo.system_config (key, value) VALUES ('app_timezone', 'America/Los_Angeles')
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    )
    .execute(&f.pool)
    .await
    .unwrap();
    let other = vehicle(&f.pool, f.user_id).await;
    trip(&f.pool, other, 20, 500.0, Some(500.0)).await;
    charge(&f.pool, other, 20, Some(10.0), Some(99.0)).await;

    // 02:00 UTC on June 2 is still June 1 in Los Angeles.
    f.trip(20, 10.0, Some(400.0)).await;
    let towing = f.trip(26, 20.0, Some(800.0)).await;
    sqlx::query("UPDATE riviamigo.trips SET trailer_connected = TRUE WHERE id = $1")
        .bind(towing)
        .execute(&f.pool)
        .await
        .unwrap();
    f.trip(27, 7.0, None).await;
    // The first price is of a charge that began before the range.
    f.charge(-50, Some(10.0), Some(5.0)).await;
    f.charge(-20, Some(10.0), Some(3.0)).await;
    f.charge(-10, Some(10.0), None).await;
    f.charge(18, Some(40.0), Some(8.0)).await;
    f.charge(22, Some(10.0), Some(0.0)).await;
    f.charge(23, Some(500.0), None).await;
    // A cost with no energy sets no price, as in the Charging Cost chart.
    f.charge(60, Some(0.0), Some(4.0)).await;

    let cost = f.load(0, 100).await;
    assert_eq!(cost.earlier_price_per_kwh, Some(0.3));
    assert_eq!(cost.days.len(), 2);
    let day = &cost.days[0];
    assert_eq!(day.day_local, "2026-06-01");
    assert_eq!(day.day_start.to_rfc3339(), "2026-06-01T00:00:00+00:00");
    assert_eq!(day.distance_miles, 30.0);
    close(day.drive_energy_kwh, 4.0 + 16.0);
    assert_eq!((day.priced_cost_usd, day.priced_energy_kwh), (8.0, 50.0));
    assert_eq!(day.last_price_per_kwh, Some(0.0), "the free session");
    let later = &cost.days[1];
    assert_eq!(
        (later.priced_cost_usd, later.last_price_per_kwh),
        (4.0, None)
    );
}

#[tokio::test]
async fn parked_energy_is_the_phantom_drain_and_goes_with_a_tag_filter() {
    let f = Fixture::new().await;
    let tagged = f.trip(1, 10.0, Some(400.0)).await;
    f.trip(12, 5.0, Some(400.0)).await;
    // Parked from 01:30 to 12:00, down from 80% to 77% of 100 kWh.
    for (minutes, soc) in [(90, 80.0), (240, 79.0), (420, 78.0), (720, 77.0)] {
        f.level(minutes, soc).await;
    }

    let cost = f.load(0, 24).await;
    assert_eq!(cost.days.len(), 1);
    close(cost.days[0].parked_energy_kwh, 3.0);
    assert_eq!(cost.days[0].distance_miles, 15.0);

    let tag_id: Uuid = sqlx::query_scalar(
        "INSERT INTO riviamigo.trip_tags (vehicle_id, name, normalized_name, created_by) VALUES ($1, 'Commute', 'commute', $2) RETURNING id",
    )
    .bind(f.vehicle_id)
    .bind(f.user_id)
    .fetch_one(&f.pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO riviamigo.trip_tag_assignments (trip_id, tag_id, assigned_by) VALUES ($1, $2, $3)")
        .bind(tagged)
        .bind(tag_id)
        .bind(f.user_id)
        .execute(&f.pool)
        .await
        .unwrap();
    let tags = TripTagFilter {
        tag_ids: Some(vec![tag_id]),
        ..Default::default()
    };
    let cost = f.load_tagged(0, 24, &tags).await;
    assert!(!cost.parked_included);
    assert_eq!(cost.days[0].parked_energy_kwh, 0.0);
    assert_eq!(cost.days[0].distance_miles, 10.0);
}
