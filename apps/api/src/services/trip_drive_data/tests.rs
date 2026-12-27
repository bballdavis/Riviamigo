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
    assert_eq!(plan_of(&plans, at(0)), Some(plans[1].clone()));
    // Navigation ended before leaving; a new one was set on the way.
    let plans = [
        plan(-10, true, 21.0),
        plan(-5, false, 0.0),
        plan(15, true, 9.0),
        plan(20, true, 5.0),
    ];
    assert_eq!(plan_of(&plans, at(0)), Some(plans[2].clone()));
    assert_eq!(plan_of(&plans[..2], at(0)), None);
}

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
