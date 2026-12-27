use super::decode::*;
use super::*;
use crate::models::telemetry::DriveMode;
use crate::services::charge_energy::db_tests::{seed_vehicle, test_pool};

fn at(seconds: i64) -> DateTime<Utc> {
    DateTime::from_timestamp(1_780_000_000 + seconds, 0).unwrap()
}

fn battery(temperatures: Option<CellTemperatures>, power_output: Option<i32>) -> Vec<u8> {
    HvBatteryState {
        charge_state: None,
        temperatures,
        power_output,
    }
    .encode_to_vec()
}

fn cells(average_c: f32, hottest_c: f32, coldest_c: f32) -> Option<CellTemperatures> {
    Some(CellTemperatures {
        average_c,
        hottest_c,
        coldest_c,
    })
}

#[test]
fn a_battery_frame_reads_capacity_temperature_and_the_power_limit() {
    // Field by field, so a renumbered struct cannot pass: 1 {2: 108.5},
    // 2 {1: 4.5, 2: 6.0, 3: 3.0}, 4: 2.
    let mut wire = vec![0x0a, 9, 0x11];
    wire.extend(108.5_f64.to_le_bytes());
    wire.extend([0x12, 15, 0x0d]);
    wire.extend(4.5_f32.to_le_bytes());
    wire.push(0x15);
    wire.extend(6.0_f32.to_le_bytes());
    wire.push(0x1d);
    wire.extend(3.0_f32.to_le_bytes());
    wire.extend([0x20, 2]);

    let reading = decode_battery(&wire, &mut Vec::new()).unwrap();
    assert_eq!(
        reading,
        BatteryReading {
            capacity_kwh: Some(108.5),
            temperature: Some(PackTemperature {
                average_c: 4.5,
                coldest_c: 3.0,
                hottest_c: 6.0,
            }),
            power_limited_cold: Some(true),
        }
    );
}

#[test]
fn a_sleeping_pack_has_no_temperature_but_a_freezing_one_does() {
    let read = |cells| decode_battery(&battery(cells, None), &mut Vec::new()).unwrap();
    assert!(read(cells(0.0, 0.0, 0.0)).is_empty());
    assert!(read(None).is_empty());
    // The coldest cell sits at exactly zero, which the wire leaves out.
    let reading = read(cells(1.0, 2.0, 0.0)).temperature.unwrap();
    assert_eq!((reading.coldest_c, reading.hottest_c), (0.0, 2.0));
}

#[test]
fn implausible_temperatures_are_noted_and_skipped() {
    for bad in [
        cells(20.0, 200.0, 19.0),
        cells(f32::NAN, 21.0, 19.0),
        // An average outside its own extremes is a misread layout.
        cells(30.0, 21.0, 19.0),
    ] {
        let mut notes = Vec::new();
        let reading = decode_battery(&battery(bad, Some(1)), &mut notes).unwrap();
        assert_eq!(reading.temperature, None);
        assert_eq!(reading.power_limited_cold, Some(false));
        assert_eq!(notes, vec!["skipped implausible pack temperatures"]);
    }
}

#[test]
fn drive_modes_read_as_the_main_feed_spells_them() {
    let read = |mode| {
        let payload = DriveModeState {
            mode: Some(mode),
            ..Default::default()
        }
        .encode_to_vec();
        let mut notes = Vec::new();
        (decode_drive_mode(&payload, &mut notes).unwrap(), notes)
    };
    for (wire, mode) in [
        (2, DriveMode::AllPurpose),
        (3, DriveMode::Snow),
        (4, DriveMode::Rally),
        (5, DriveMode::Drift),
        (6, DriveMode::Sport),
        (8, DriveMode::Sport),
        (9, DriveMode::Conserve),
        (10, DriveMode::Towing),
        (11, DriveMode::AllTerrain),
        (12, DriveMode::SoftSand),
        (13, DriveMode::RockCrawl),
        (14, DriveMode::AllTerrain),
        (15, DriveMode::Snow),
    ] {
        assert_eq!(read(wire), (Some(mode), vec![]), "mode {wire}");
    }
    // Starting up, faulted and unheard-of modes are skipped, not recorded.
    for wire in [0, 1, 7, 99] {
        let (mode, notes) = read(wire);
        assert_eq!(mode, None, "mode {wire}");
        assert_eq!(notes.len(), 1);
    }
}

#[test]
fn a_trailer_counts_with_or_without_brakes() {
    let read = |presence| {
        let payload = TrailerState {
            presence: Some(presence),
        }
        .encode_to_vec();
        decode_trailer(&payload, &mut Vec::new()).unwrap()
    };
    assert_eq!(read(1), Some(false));
    assert_eq!(read(2), Some(true));
    assert_eq!(read(3), Some(true));
    assert_eq!(read(0), None);
    assert_eq!(read(4), None);
    assert_eq!(read(9), None);
}

fn place(arrival_soc: Option<f64>) -> PlanStop {
    PlanStop {
        place: Some(PlanPlace { arrival_soc }),
        charger: None,
    }
}

fn leg(distance_m: f64, total_kwh: f64) -> PlanLeg {
    PlanLeg {
        distance_m: Some(distance_m),
        duration_s: Some(1_800.0),
        energy: Some(PlanEnergy {
            total_kwh: Some(total_kwh),
        }),
    }
}

fn plan(stops: Vec<PlanStop>, legs: Vec<PlanLeg>, final_soc: Option<f64>) -> Plan {
    decode_plan(
        &PlanInfo {
            trip: Some(PlanTrip {
                stops,
                legs,
                final_soc,
            }),
            origin_soc: Some(80.0),
        }
        .encode_to_vec(),
    )
    .unwrap()
}

#[test]
fn a_plan_is_read_to_the_next_stop() {
    // A charging stop, then the destination: the trip ends at the charger.
    let charger = PlanStop {
        place: None,
        charger: Some(PlanCharger {
            arrival_soc: Some(22.0),
        }),
    };
    let first = plan(
        vec![charger, place(Some(40.0))],
        vec![leg(150_000.0, 60.0), leg(90_000.0, 35.0)],
        Some(40.0),
    );
    assert_eq!(first.start_soc, Some(80.0));
    assert_eq!(first.arrival_soc, Some(22.0));
    assert_eq!(first.energy_kwh, Some(60.0));
    assert_eq!(first.distance_m, Some(150_000.0));

    // The trip's final charge stands in only when the next stop is the last.
    assert_eq!(
        plan(vec![place(None)], vec![leg(9.0, 1.0)], Some(61.0)).arrival_soc,
        Some(61.0)
    );
    assert_eq!(
        plan(vec![place(None), place(None)], vec![], Some(61.0)).arrival_soc,
        None
    );
}

#[test]
fn energy_left_over_from_the_last_leg_is_not_a_figure() {
    let read = |kwh| plan(vec![place(None)], vec![leg(253_883.0, kwh)], None).energy_kwh;
    assert_eq!(read(0.00527), None);
    assert_eq!(read(0.049), None);
    assert_eq!(read(0.298), Some(0.298));
    assert_eq!(read(74.147), Some(74.147));
}

#[test]
fn a_frame_says_why_it_has_no_temperature() {
    let gap = |cells| temperature_gap(&battery(cells, None));
    assert_eq!(gap(None), Some(NoTemperature::Missing));
    assert_eq!(gap(cells(0.0, 0.0, 0.0)), Some(NoTemperature::AllZero));
    assert_eq!(
        gap(cells(20.0, 200.0, 19.0)),
        Some(NoTemperature::Implausible([20.0, 200.0, 19.0]))
    );
    assert_eq!(gap(cells(20.0, 21.0, 19.0)), None);
}

#[test]
fn navigation_ending_is_an_inactive_plan() {
    assert_eq!(decode_plan(&[]).unwrap(), Plan::default());
    assert!(!plan(vec![], vec![], None).active);
}

#[test]
fn a_plan_never_carries_a_place() {
    // A stop named at tag 1 of its place, as the vehicle sends it.
    let mut place = vec![0x0a, 4];
    place.extend(b"Home");
    place.push(0x39);
    place.extend(55.0_f64.to_le_bytes());
    let wrap = |tag: u8, inner: &[u8]| {
        let mut message = vec![tag, u8::try_from(inner.len()).unwrap()];
        message.extend(inner);
        message
    };
    let payload = wrap(0x1a, &wrap(0x1a, &wrap(0x0a, &place)));
    let plan = decode_plan(&payload).unwrap();
    assert_eq!(plan.arrival_soc, Some(55.0));
    assert!(!format!("{plan:?}").contains("Home"));
}

#[test]
fn a_temperature_is_stored_when_it_moves_or_five_minutes_pass() {
    let reading = |average_c: f64| PackTemperature {
        average_c,
        coldest_c: 10.0,
        hottest_c: 20.0,
    };
    let mut memory = DriveDataMemory::default();
    assert!(memory.wants_temperature(at(0), &reading(15.0)));
    memory.temperature = Some((at(0), reading(15.0)));
    assert!(!memory.wants_temperature(at(10), &reading(15.4)));
    assert!(memory.wants_temperature(at(10), &reading(15.5)));
    assert!(memory.wants_temperature(at(300), &reading(15.0)));
    assert!(!memory.wants_temperature(at(-10), &reading(40.0)));
}

#[test]
fn a_plan_is_stored_at_most_every_minute_unless_navigation_starts_or_ends() {
    let active = |energy_kwh: f64| Plan {
        active: true,
        energy_kwh: Some(energy_kwh),
        ..Default::default()
    };
    let mut memory = DriveDataMemory::default();
    assert!(memory.wants_plan(at(0), &active(20.0)));
    memory.plan = Some((at(0), active(20.0)));
    assert!(!memory.wants_plan(at(30), &active(19.0)));
    assert!(memory.wants_plan(at(60), &active(19.0)));
    assert!(!memory.wants_plan(at(60), &active(20.0)));
    assert!(memory.wants_plan(at(5), &Plan::default()));

    // Another destination does not wait, or the trip would be compared with
    // the one it was not driving to.
    let to = |distance_m: f64| Plan {
        distance_m: Some(distance_m),
        ..active(20.0)
    };
    // Nor does the energy the last stored plan was still waiting for.
    let waiting = Plan {
        energy_kwh: None,
        ..active(0.0)
    };
    memory.plan = Some((at(0), waiting));
    assert!(memory.wants_plan(at(30), &active(74.0)));
    memory.plan = Some((at(0), to(50_000.0)));
    assert!(!memory.wants_plan(at(30), &to(49_000.0)));
    assert!(memory.wants_plan(at(30), &to(12_000.0)));
}

#[test]
fn a_profile_is_kept_only_as_a_hash_tied_to_the_vehicle() {
    let vehicle = Uuid::new_v4();
    let hash = profile_hash(vehicle, "profile-1");
    assert_eq!(hash, profile_hash(vehicle, "profile-1"));
    assert_ne!(hash, profile_hash(vehicle, "profile-2"));
    assert_ne!(hash, profile_hash(Uuid::new_v4(), "profile-1"));
    assert!(!super::super::capture_payload_allowed(ACTIVE_USER_TOPIC));
    assert!(!super::super::capture_payload_allowed(TRAILER_TOPIC));
}

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn frames_become_rows_only_when_something_changed() {
    let (_database, pool) = test_pool("riviamigo_drive_data_test").await;
    let vehicle = seed_vehicle(&pool).await;
    let mut memory = DriveDataMemory::default();
    let profile = |id: &str| {
        ActiveUserProfile {
            profile_id: Some(id.into()),
        }
        .encode_to_vec()
    };
    for (seconds, payload) in [
        (0, profile("profile-a")),
        (10, profile("profile-a")),
        (20, profile("profile-b")),
        (30, Vec::new()),
        (40, profile("profile-a")),
    ] {
        memory
            .store_driver(&pool, vehicle, &payload, at(seconds))
            .await
            .unwrap();
    }
    let drivers: Vec<(Uuid, DateTime<Utc>)> = sqlx::query_as(
        "SELECT id, last_seen_at FROM riviamigo.vehicle_drivers WHERE vehicle_id = $1 ORDER BY last_seen_at DESC",
    )
    .bind(vehicle)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(drivers.len(), 2);
    assert_eq!(drivers[0].1, at(40));
    let (a, b) = (drivers[0].0.to_string(), drivers[1].0.to_string());
    assert_eq!(
        changes(&pool, vehicle, "driver").await,
        vec![a.clone(), b, String::new(), a]
    );

    // An omitted cold limit means nothing until the vehicle has sent one.
    let limits = |accel: bool| {
        DriveModeState {
            mode: Some(2),
            limited_accel_cold: accel,
            limited_regen_cold: false,
        }
        .encode_to_vec()
    };
    for (seconds, accel) in [(0, false), (10, true), (20, true), (30, false)] {
        memory
            .store_cold_limits(&pool, vehicle, &limits(accel), at(seconds))
            .await
            .unwrap();
    }
    assert_eq!(
        changes(&pool, vehicle, "accel_limited_cold").await,
        ["true", "false"]
    );
    assert!(changes(&pool, vehicle, "regen_limited_cold")
        .await
        .is_empty());

    // A restarted collector picks up where the last one stopped.
    let mut restarted = DriveDataMemory::default();
    restarted
        .store_trailer(&pool, vehicle, true, at(0))
        .await
        .unwrap();
    let mut restarted = DriveDataMemory::default();
    restarted
        .store_trailer(&pool, vehicle, true, at(50))
        .await
        .unwrap();
    assert_eq!(changes(&pool, vehicle, "trailer").await, ["true"]);

    let reading = decode_battery(&battery(cells(4.0, 5.0, 3.0), Some(2)), &mut Vec::new()).unwrap();
    for seconds in [0, 5, 10, 400] {
        memory
            .store_battery(&pool, vehicle, &reading, at(seconds))
            .await
            .unwrap();
    }
    let samples: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM timeseries.parallax_battery_samples WHERE vehicle_id = $1",
    )
    .bind(vehicle)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(samples, 2);
    assert_eq!(
        changes(&pool, vehicle, "power_limited_cold").await,
        ["true"]
    );
    pool.close().await;
}

async fn changes(pool: &PgPool, vehicle: Uuid, signal: &str) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT value FROM timeseries.vehicle_drive_state_changes
         WHERE vehicle_id = $1 AND signal = $2 AND source = 'parallax' ORDER BY source_at",
    )
    .bind(vehicle)
    .bind(signal)
    .fetch_all(pool)
    .await
    .unwrap()
}
