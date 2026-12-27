use super::*;
use crate::services::charge_energy::db_tests::{at, seed_vehicle, test_pool};

fn change(signal: Signal, minute: i64, value: &str) -> StateChange {
    StateChange {
        signal: signal.as_str().into(),
        source_at: at(minute),
        value: Some(value.into()),
    }
}

fn sample(minute: i64, average_c: f64, min: f64, max: f64) -> TemperatureSample {
    TemperatureSample {
        source_at: at(minute),
        cell_temp_avg_c: average_c,
        cell_temp_min_c: min,
        cell_temp_max_c: max,
    }
}

fn plan(minute: i64, active: bool, energy_kwh: f64) -> PlanSample {
    PlanSample {
        source_at: at(minute),
        active,
        start_soc: Some(80.0),
        arrival_soc: Some(60.0),
        energy_kwh: active.then_some(energy_kwh),
        distance_m: Some(50_000.0),
    }
}

#[test]
fn pack_temperature_weighs_each_reading_by_how_long_it_held() {
    // 10 °C for the first 30 of 40 minutes, then 20 °C.
    let samples = [
        sample(-20, 5.0, -10.0, 90.0),
        sample(-5, 10.0, 8.0, 12.0),
        sample(30, 20.0, 18.0, 22.0),
    ];
    let temperature = pack_temperature(&samples, at(0), at(40)).unwrap();
    assert!((temperature.average_c - 12.5).abs() < 1e-9);
    // The reading replaced before the trip began is no part of it.
    assert_eq!((temperature.min_c, temperature.max_c), (8.0, 22.0));
    assert_eq!(pack_temperature(&[], at(0), at(40)), None);
}

#[test]
fn a_limit_lasts_until_it_is_lifted() {
    let changes = [
        change(Signal::RegenLimitedCold, -60, "true"),
        change(Signal::RegenLimitedCold, 10, "false"),
        change(Signal::RegenLimitedCold, 25, "true"),
    ];
    let seconds = |signal| flag_seconds(&changes, signal, at(0), at(30));
    assert_eq!(seconds(Signal::RegenLimitedCold), Some((900.0, 1_800.0)));
    // Never reported is not the same as never limited.
    assert_eq!(seconds(Signal::AccelLimitedCold), None);
}

#[test]
fn the_driver_is_whoever_was_signed_in_once_under_way() {
    let (first, second) = (Uuid::new_v4(), Uuid::new_v4());
    let changes = [
        change(Signal::Driver, -5, &first.to_string()),
        change(Signal::Driver, 1, &second.to_string()),
        change(Signal::Driver, 20, &first.to_string()),
    ];
    assert_eq!(driver_of(&changes, at(0), at(30)), Some(second));
    assert_eq!(driver_of(&changes[..1], at(0), at(30)), Some(first));
    let nobody = [change(Signal::Driver, -5, "")];
    assert_eq!(driver_of(&nobody, at(0), at(30)), None);
}

#[test]
fn the_plan_is_the_one_the_trip_set_out_with() {
    let plans = [
        plan(-10, true, 21.0),
        plan(1, true, 20.0),
        plan(15, true, 9.0),
    ];
    // Updated a minute after leaving, but made before: it counts from there.
    assert_eq!(
        plan_of(&plans, at(0)),
        Some((made(&plans[1], at(-10)), Some(plans[1].clone())))
    );
    // To another stop, it is a new plan.
    let elsewhere = [
        PlanSample {
            distance_m: Some(9_000.0),
            ..plans[0].clone()
        },
        plans[1].clone(),
    ];
    assert_eq!(plan_of(&elsewhere, at(0)), own(&plans[1]));
    // Navigation ended before leaving; a new one was set on the way.
    let plans = [
        plan(-10, true, 21.0),
        plan(-5, false, 0.0),
        plan(15, true, 9.0),
        plan(20, true, 5.0),
    ];
    assert_eq!(plan_of(&plans, at(0)), own(&plans[2]));
    assert_eq!(plan_of(&plans[..2], at(0)), None);
}

fn made(plan: &PlanSample, source_at: DateTime<Utc>) -> PlanSample {
    PlanSample {
        source_at,
        ..plan.clone()
    }
}

/// A plan with an energy figure of its own.
fn own(plan: &PlanSample) -> Option<(PlanSample, Option<PlanSample>)> {
    Some((plan.clone(), Some(plan.clone())))
}

fn sampled(second: i64, soc: f64, energy_kwh: f64, distance_m: f64) -> PlanSample {
    PlanSample {
        source_at: at(0) + Duration::seconds(second),
        active: true,
        start_soc: Some(soc),
        arrival_soc: Some(11.0),
        energy_kwh: Some(energy_kwh),
        distance_m: Some(distance_m),
    }
}

#[test]
fn a_leftover_gives_way_to_the_energy_worked_out_after_leaving() {
    // Seconds from a departure at 16:41:11.9.
    let plans = [
        sampled(-72, 81.0, 0.00527, 253_883.0),
        sampled(19, 81.0, 0.00527, 253_883.0),
        sampled(80, 81.0, 0.00527, 253_883.0),
        sampled(141, 81.0, 74.147, 253_883.0),
        sampled(202, 80.0, 74.147, 253_883.0),
    ];
    assert_eq!(
        plan_of(&plans, at(0)),
        Some((made(&plans[2], plans[0].source_at), Some(plans[3].clone())))
    );

    // None to come: the plan stands, without an energy.
    let unknown = Some((plans[2].clone(), None));
    assert_eq!(
        plan_of(&plans[..3], at(0)),
        Some((made(&plans[2], plans[0].source_at), None))
    );

    // Too long after, or past another destination or the end of navigation,
    // it is not this leg's.
    let late = [plans[2].clone(), sampled(601, 70.0, 60.0, 253_883.0)];
    assert_eq!(plan_of(&late, at(0)), unknown);
    let ended = PlanSample {
        active: false,
        ..sampled(130, 81.0, 0.0, 253_883.0)
    };
    for between in [sampled(130, 81.0, 0.00527, 12_000.0), ended] {
        let plans = [plans[2].clone(), between, plans[3].clone()];
        assert_eq!(plan_of(&plans, at(0)), unknown);
    }

    // A plan first made on the way reads the same.
    let along = [
        sampled(200, 80.0, 0.00527, 253_883.0),
        sampled(260, 80.0, 73.0, 253_883.0),
    ];
    assert_eq!(
        plan_of(&along, at(0)),
        Some((along[0].clone(), Some(along[1].clone())))
    );
}

type Repaired = (
    Option<f64>,
    Option<DateTime<Utc>>,
    Option<bool>,
    Option<String>,
    Option<String>,
);

type Settled = (
    Option<f64>,
    Option<i32>,
    Option<i32>,
    Option<bool>,
    Option<String>,
    Option<Uuid>,
    Option<String>,
);

async fn settled(pool: &PgPool, trip: Uuid) -> Settled {
    settle(pool, trip).await.unwrap();
    sqlx::query_as(
        "SELECT pack_temp_avg_c, regen_limited_cold_seconds, accel_limited_cold_seconds,
                trailer_connected, trailer_source, driver_id, driver_source
         FROM riviamigo.trips WHERE id = $1",
    )
    .bind(trip)
    .fetch_one(pool)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn a_trip_is_settled_from_what_was_stored_and_keeps_corrections() {
    let (_database, pool) = test_pool("riviamigo_trip_drive_data_test").await;
    let vehicle = seed_vehicle(&pool).await;
    let trip: Uuid = sqlx::query_scalar(
        "INSERT INTO riviamigo.trips
             (vehicle_id, started_at, ended_at, duration_seconds, distance_miles, soc_start, soc_end,
              start_odometer_mi, end_odometer_mi)
         VALUES ($1, $2, $3, 2400, 31.0, 80, 60, 1000, 1031) RETURNING id",
    )
    .bind(vehicle)
    .bind(at(0))
    .bind(at(40))
    .fetch_one(&pool)
    .await
    .unwrap();

    // Nothing stored: everything stays unknown rather than "no".
    assert_eq!(
        settled(&pool, trip).await,
        (None, None, None, None, None, None, None)
    );

    let driver: Uuid = sqlx::query_scalar(
        "INSERT INTO riviamigo.vehicle_drivers (vehicle_id, profile_hash) VALUES ($1, 'x') RETURNING id",
    )
    .bind(vehicle)
    .fetch_one(&pool)
    .await
    .unwrap();
    for (signal, minute, value) in [
        (Signal::RegenLimitedCold, -30, "true".to_owned()),
        (Signal::RegenLimitedCold, 10, "false".into()),
        (Signal::Trailer, -600, "true".into()),
        (Signal::Driver, -1, driver.to_string()),
    ] {
        sqlx::query(
            "INSERT INTO timeseries.vehicle_drive_state_changes
                 (vehicle_id, signal, source, source_at, received_at, value)
             VALUES ($1, $2, 'parallax', $3, $3, $4)",
        )
        .bind(vehicle)
        .bind(signal.as_str())
        .bind(at(minute))
        .bind(value)
        .execute(&pool)
        .await
        .unwrap();
    }
    sqlx::query(
        "INSERT INTO timeseries.parallax_battery_samples
             (vehicle_id, source_at, received_at, cell_temp_avg_c, cell_temp_min_c, cell_temp_max_c)
         VALUES ($1, $2, $2, 3, 1, 5)",
    )
    .bind(vehicle)
    .bind(at(2))
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO timeseries.parallax_trip_plan_samples
             (vehicle_id, source_at, received_at, active, start_soc, arrival_soc, energy_kwh, distance_m)
         VALUES ($1, $2, $2, true, 80, 64, 21, 49889.664)",
    )
    .bind(vehicle)
    .bind(at(-1))
    .execute(&pool)
    .await
    .unwrap();
    let vehicle_said = |source: Option<&str>| source.map(str::to_owned);
    assert_eq!(
        settled(&pool, trip).await,
        (
            Some(3.0),
            Some(600),
            None,
            Some(true),
            vehicle_said(Some("vehicle")),
            Some(driver),
            vehicle_said(Some("vehicle")),
        )
    );
    let (planned_mi, driven_mi, used_kwh): (f64, f64, f64) = sqlx::query_as(
        "SELECT plan_distance_mi, plan_driven_mi, plan_used_kwh FROM riviamigo.trips WHERE id = $1",
    )
    .bind(trip)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!((planned_mi - 31.0).abs() < 1e-6);
    assert_eq!(driven_mi, 31.0);
    // 20 % of the 131 kWh pack.
    assert!((used_kwh - 26.2).abs() < 1e-6);

    // The user's own answer outlives another settling.
    sqlx::query(
        "UPDATE riviamigo.trips SET trailer_connected = false, trailer_source = 'manual',
                driver_id = NULL, driver_source = 'manual' WHERE id = $1",
    )
    .bind(trip)
    .execute(&pool)
    .await
    .unwrap();
    let kept = settled(&pool, trip).await;
    assert_eq!(kept.3, Some(false));
    assert_eq!(kept.5, None);
    assert_eq!(kept.6.as_deref(), Some("manual"));
    pool.close().await;
}

#[test]
fn a_feed_that_went_down_leaves_it_to_the_other() {
    let row = |source: &str, minute: i64, value: Option<&str>| StateRow {
        signal: "regen_limited_cold".into(),
        source: source.into(),
        source_at: at(minute),
        value: value.map(Into::into),
    };
    let values = |rows: Vec<StateRow>| -> Vec<Option<String>> {
        one_timeline(rows)
            .into_iter()
            .map(|row| row.value)
            .collect()
    };
    assert_eq!(
        values(vec![
            row("vehicle_state", 0, Some("false")),
            row("parallax", 5, Some("true")),
            row("parallax", 10, None),
            row("parallax", 15, Some("true")),
            row("vehicle_state", 20, Some("false")),
        ]),
        ["false", "true", "false", "true", "false"].map(|value| Some(value.to_owned()))
    );
    assert_eq!(values(vec![row("parallax", 0, None)]), vec![None]);
}

#[test]
fn time_nobody_could_tell_is_not_time_off() {
    let mut changes = vec![
        change(Signal::Trailer, 0, "true"),
        change(Signal::Trailer, 10, "gap"),
        change(Signal::Trailer, 30, "true"),
    ];
    changes[1].value = None;
    assert_eq!(
        flag_seconds(&changes, Signal::Trailer, at(0), at(40)),
        Some((1_200.0, 1_200.0))
    );
    assert_eq!(
        flag_seconds(&changes[1..2], Signal::Trailer, at(0), at(40)),
        None
    );
}

async fn insert_trip(pool: &PgPool, vehicle: Uuid, from: i64, to: i64) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO riviamigo.trips
             (vehicle_id, started_at, ended_at, duration_seconds, distance_miles, soc_start, soc_end,
              start_odometer_mi, end_odometer_mi)
         VALUES ($1, $2, $3, 2400, 31.0, 80, 60, 1000, 1031) RETURNING id",
    )
    .bind(vehicle)
    .bind(at(from))
    .bind(at(to))
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn insert_state(
    pool: &PgPool,
    vehicle: Uuid,
    signal: Signal,
    source: &str,
    minute: i64,
    on: &str,
) {
    sqlx::query(
        "INSERT INTO timeseries.vehicle_drive_state_changes
             (vehicle_id, signal, source, source_at, received_at, value)
         VALUES ($1, $2, $3, $4, $4, $5)",
    )
    .bind(vehicle)
    .bind(signal.as_str())
    .bind(source)
    .bind(at(minute))
    .bind(on)
    .execute(pool)
    .await
    .unwrap();
}

async fn vehicle_heard(pool: &PgPool, vehicle: Uuid, minute: i64) {
    sqlx::query(
        "INSERT INTO riviamigo.parallax_collector_state (vehicle_id, status, last_vehicle_reported_at)
         VALUES ($1, 'connected', $2)
         ON CONFLICT (vehicle_id) DO UPDATE SET last_vehicle_reported_at = $2",
    )
    .bind(vehicle)
    .bind(at(minute))
    .execute(pool)
    .await
    .unwrap();
}

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn a_silent_feed_vouches_for_nothing_until_it_is_back() {
    let (_database, pool) = test_pool("riviamigo_trip_silent_feed_test").await;
    let vehicle = seed_vehicle(&pool).await;
    insert_state(&pool, vehicle, Signal::Trailer, "parallax", -600, "true").await;
    insert_state(
        &pool,
        vehicle,
        Signal::AccelLimitedCold,
        "parallax",
        -600,
        "true",
    )
    .await;
    vehicle_heard(&pool, vehicle, -120).await;
    let trip = insert_trip(&pool, vehicle, 0, 40).await;
    let earlier = insert_trip(&pool, vehicle, -500, -460).await;

    // The feed was down for the drive: a trailer it saw hours before may be gone.
    let unknown = settled(&pool, trip).await;
    assert_eq!((unknown.2, unknown.3, unknown.4), (None, None, None));

    // The main feed's newer word beats the silent feed's old one.
    insert_state(
        &pool,
        vehicle,
        Signal::AccelLimitedCold,
        "vehicle_state",
        10,
        "false",
    )
    .await;
    assert_eq!(settled(&pool, trip).await.2, Some(0));

    // Back again, it says the trailer came off before the drive.
    insert_state(&pool, vehicle, Signal::Trailer, "parallax", -30, "false").await;
    vehicle_heard(&pool, vehicle, 60).await;
    let plenty = std::time::Duration::from_secs(60);
    let rest = settle_ended_since(&pool, vehicle, at(-30), plenty).await;
    assert_eq!(rest.unwrap(), None);
    let trailer_of = |id: Uuid| {
        sqlx::query_scalar::<_, Option<bool>>(
            "SELECT trailer_connected FROM riviamigo.trips WHERE id = $1",
        )
        .bind(id)
        .fetch_one(&pool)
    };
    assert_eq!(trailer_of(trip).await.unwrap(), Some(false));
    // The trip before it was not touched; settled now, it was towing.
    assert_eq!(trailer_of(earlier).await.unwrap(), None);
    // Out of time after one trip, it says where to go on from.
    let rest = settle_ended_since(&pool, vehicle, at(-480), std::time::Duration::ZERO).await;
    assert_eq!(rest.unwrap(), Some(at(40)));
    assert_eq!(trailer_of(earlier).await.unwrap(), Some(true));
    pool.close().await;
}

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn a_plan_made_on_the_way_is_compared_from_there() {
    let (_database, pool) = test_pool("riviamigo_trip_late_plan_test").await;
    let vehicle = seed_vehicle(&pool).await;
    let planned = |minute: i64| {
        sqlx::query(
            "INSERT INTO timeseries.parallax_trip_plan_samples
                 (vehicle_id, source_at, received_at, active, arrival_soc, energy_kwh, distance_m)
             VALUES ($1, $2, $2, true, 64, 21, 49889.664)",
        )
        .bind(vehicle)
        .bind(at(minute))
        .execute(&pool)
    };
    let compared = |trip: Uuid| {
        sqlx::query_as::<_, (Option<f64>, Option<f64>)>(
            "SELECT plan_driven_mi, plan_used_kwh FROM riviamigo.trips WHERE id = $1",
        )
        .bind(trip)
        .fetch_one(&pool)
    };

    // A minute in, before any reading: still the whole trip.
    let trip = insert_trip(&pool, vehicle, 0, 40).await;
    planned(1).await.unwrap();
    settle(&pool, trip).await.unwrap();
    let (driven, used) = compared(trip).await.unwrap();
    assert_eq!(driven, Some(31.0));
    assert!((used.unwrap() - 26.2).abs() < 1e-6);

    // Well into a drive with no odometer reading, the distance since the plan
    // is unknown, and not zero or the whole trip.
    let later = insert_trip(&pool, vehicle, 200, 240).await;
    planned(215).await.unwrap();
    settle(&pool, later).await.unwrap();
    assert_eq!(compared(later).await.unwrap().0, None);

    sqlx::query(
        "INSERT INTO timeseries.telemetry (vehicle_id, ts, odometer_miles, battery_level)
         VALUES ($1, $2, 1010, 70)",
    )
    .bind(vehicle)
    .bind(at(210))
    .execute(&pool)
    .await
    .unwrap();
    settle(&pool, later).await.unwrap();
    let (driven, used) = compared(later).await.unwrap();
    assert_eq!(driven, Some(21.0));
    assert!((used.unwrap() - 13.1).abs() < 1e-6);
    pool.close().await;
}

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn a_saved_leftover_is_repaired_once_and_corrections_are_kept() {
    let (_database, pool) = test_pool("riviamigo_trip_leftover_repair_test").await;
    let vehicle = seed_vehicle(&pool).await;
    let trip = insert_trip(&pool, vehicle, 0, 40).await;
    for (minute, energy_kwh) in [(-1, 0.00527), (3, 74.147)] {
        sqlx::query(
            "INSERT INTO timeseries.parallax_trip_plan_samples
                 (vehicle_id, source_at, received_at, active, arrival_soc, energy_kwh, distance_m)
             VALUES ($1, $2, $2, true, 11, $3, 253883)",
        )
        .bind(vehicle)
        .bind(at(minute))
        .bind(energy_kwh)
        .execute(&pool)
        .await
        .unwrap();
    }
    // 2 % had gone by the time the figure came.
    insert_reading(&pool, vehicle, at(2), 1002.0, 78.0).await;
    sqlx::query(
        "UPDATE riviamigo.trips SET plan_at = $2, plan_energy_kwh = 0.00527, plan_used_kwh = 72.4,
                trailer_connected = true, trailer_source = 'manual', driver_source = 'manual'
         WHERE id = $1",
    )
    .bind(trip)
    .bind(at(-1))
    .execute(&pool)
    .await
    .unwrap();

    assert_eq!(repair_leftover_plans(&pool).await.unwrap(), 1);
    let (energy, plan_at, trailer, trailer_source, driver_source): Repaired = sqlx::query_as(
        "SELECT plan_energy_kwh, plan_at, trailer_connected, trailer_source, driver_source
         FROM riviamigo.trips WHERE id = $1",
    )
    .bind(trip)
    .fetch_one(&pool)
    .await
    .unwrap();
    // 74.147 left, and 2 % of the 131 kWh pack used before that.
    assert!((energy.unwrap() - 76.767).abs() < 1e-6);
    assert_eq!(plan_at, Some(at(-1)));
    let (driven, used): (f64, f64) =
        sqlx::query_as("SELECT plan_driven_mi, plan_used_kwh FROM riviamigo.trips WHERE id = $1")
            .bind(trip)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(driven, 31.0);
    assert!((used - 26.2).abs() < 1e-6);
    assert_eq!(trailer, Some(true));
    assert_eq!(trailer_source.as_deref(), Some("manual"));
    assert_eq!(driver_source.as_deref(), Some("manual"));

    assert_eq!(repair_leftover_plans(&pool).await.unwrap(), 0);
    pool.close().await;
}

async fn insert_reading(
    pool: &PgPool,
    vehicle: Uuid,
    ts: DateTime<Utc>,
    odometer_mi: f64,
    battery_level: f64,
) {
    sqlx::query(
        "INSERT INTO timeseries.telemetry (vehicle_id, ts, odometer_miles, battery_level)
         VALUES ($1, $2, $3, $4)",
    )
    .bind(vehicle)
    .bind(ts)
    .bind(odometer_mi)
    .bind(battery_level)
    .execute(pool)
    .await
    .unwrap();
}

async fn insert_plan(
    pool: &PgPool,
    vehicle: Uuid,
    ts: DateTime<Utc>,
    energy_kwh: f64,
    meters: f64,
) {
    sqlx::query(
        "INSERT INTO timeseries.parallax_trip_plan_samples
             (vehicle_id, source_at, received_at, active, arrival_soc, energy_kwh, distance_m)
         VALUES ($1, $2, $2, true, 11, $3, $4)",
    )
    .bind(vehicle)
    .bind(ts)
    .bind(energy_kwh)
    .bind(meters)
    .execute(pool)
    .await
    .unwrap();
}

#[derive(sqlx::FromRow)]
struct Compared {
    plan_at: DateTime<Utc>,
    plan_distance_mi: f64,
    plan_driven_mi: f64,
    plan_used_kwh: f64,
    plan_energy_kwh: Option<f64>,
    reached: bool,
}

async fn compare(pool: &PgPool, trip: Uuid) -> Compared {
    settle(pool, trip).await.unwrap();
    // `reached` as the trip API works it out.
    sqlx::query_as(
        "SELECT plan_at, plan_distance_mi, plan_driven_mi, plan_used_kwh, plan_energy_kwh,
                abs(plan_driven_mi - plan_distance_mi)
                    <= greatest(1.0, plan_distance_mi * 0.05) AS reached
         FROM riviamigo.trips WHERE id = $1",
    )
    .bind(trip)
    .fetch_one(pool)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn a_leftover_plan_stays_the_basis_and_gets_the_whole_legs_energy() {
    let (_database, pool) = test_pool("riviamigo_trip_leftover_basis_test").await;
    let vehicle = seed_vehicle(&pool).await;
    let second = |minute: i64, second: i64| at(minute) + Duration::seconds(second);
    let ten_miles = 16_093.44;

    // A short leg planned while parked; the figure comes 1.5 miles in.
    let short = insert_trip(&pool, vehicle, 0, 40).await;
    sqlx::query(
        "UPDATE riviamigo.trips SET distance_miles = 10, end_odometer_mi = 1010, soc_end = 76
         WHERE id = $1",
    )
    .bind(short)
    .execute(&pool)
    .await
    .unwrap();
    insert_reading(&pool, vehicle, at(0), 1000.0, 80.0).await;
    insert_reading(&pool, vehicle, at(3), 1001.5, 79.0).await;
    insert_reading(&pool, vehicle, second(1, 15), 1001.3, 80.0).await;
    insert_plan(&pool, vehicle, at(-1), 0.00527, ten_miles).await;
    // Updated on the way: still the plan it left with, first miles included.
    insert_plan(&pool, vehicle, second(1, 20), 0.00527, ten_miles).await;
    insert_plan(&pool, vehicle, at(3), 5.0, ten_miles).await;
    let compared = compare(&pool, short).await;
    assert_eq!(compared.plan_at, at(-1));
    assert_eq!(compared.plan_driven_mi, 10.0);
    assert!((compared.plan_distance_mi - 10.0).abs() < 1e-6);
    // 4 % of the 131 kWh pack; 1 % of it before the figure came.
    assert!((compared.plan_used_kwh - 5.24).abs() < 1e-6);
    assert!((compared.plan_energy_kwh.unwrap() - 6.31).abs() < 1e-6);
    assert!(compared.reached);

    // A long leg, seconds from a departure at 16:41:11.9: the plan was
    // made while parked, and its figure comes at 16:43:33.
    let long = insert_trip(&pool, vehicle, 200, 400).await;
    for (seconds, energy_kwh) in [(-72, 0.00527), (80, 0.00527), (141, 74.147)] {
        insert_plan(&pool, vehicle, second(200, seconds), energy_kwh, 253_883.0).await;
    }
    insert_reading(&pool, vehicle, second(200, 30), 1000.2, 80.0).await;
    insert_reading(&pool, vehicle, second(200, 120), 1001.0, 79.0).await;
    let compared = compare(&pool, long).await;
    assert_eq!(compared.plan_at, second(200, -72));
    assert!((compared.plan_energy_kwh.unwrap() - 75.457).abs() < 1e-6);

    // No figure to come, or one only for another stop: the rest is kept.
    for (minute, later) in [
        (500, vec![]),
        (600, vec![(3, 0.00527, 500_000.0), (4, 5.0, ten_miles)]),
    ] {
        let trip = insert_trip(&pool, vehicle, minute, minute + 40).await;
        insert_plan(&pool, vehicle, at(minute - 1), 0.00527, ten_miles).await;
        for (after, energy_kwh, meters) in later {
            insert_plan(&pool, vehicle, at(minute + after), energy_kwh, meters).await;
        }
        let compared = compare(&pool, trip).await;
        assert_eq!(compared.plan_energy_kwh, None);
        assert_eq!(compared.plan_at, at(minute - 1));
        assert_eq!(compared.plan_driven_mi, 31.0);
        assert!((compared.plan_used_kwh - 26.2).abs() < 1e-6);
    }
    pool.close().await;
}
