use super::delta::*;
use chrono::{DateTime, Duration, Utc};

fn at(minutes: i64) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339("2026-12-14T07:00:00Z")
        .unwrap()
        .with_timezone(&Utc)
        + Duration::minutes(minutes)
}

fn reading(minutes: i64, total: f64, pack: Option<f64>, thermal: Option<f64>) -> BreakdownReading {
    BreakdownReading {
        source_at: at(minutes),
        total_kwh: total,
        pack_kwh: pack,
        thermal_kwh: thermal,
    }
}

#[test]
fn a_session_that_starts_the_plug_in_counts_from_zero() {
    // The issue's Dec 16 session: 9.0 delivered, 8.1 battery, 0.6 thermal.
    let readings = [
        reading(0, 0.1, Some(0.1), None),
        reading(45, 4.6, Some(4.1), Some(0.4)),
        reading(90, 9.0, Some(8.1), Some(0.6)),
    ];
    let energy = breakdown_increase(None, &readings, at(90)).unwrap();
    assert_eq!(energy.delivered_kwh, 9.0);
    assert_eq!(energy.into_battery_kwh, Some(8.1));
    assert_eq!(energy.into_thermal_kwh, Some(0.6));
    assert_eq!(energy.source, EnergySource::Parallax);
    assert_eq!(vehicle_kwh(9.0, Some(8.1), Some(0.6)), Some(0.3));
    assert_eq!(
        efficiency_pct(Some(9.0), Some(8.1)).map(|p| p.round()),
        Some(90.0)
    );
}

#[test]
fn a_top_up_counts_only_its_rise_over_the_plug_in_running_total() {
    // Prod, Nov 28: the vehicle sat plugged in near 100% and topped up; the
    // plug-in's running total was ~71.7 before this top-up.
    let baseline = reading(-300, 71.7, Some(68.9), None);
    let readings = [
        reading(0, 71.7, Some(68.9), None),
        reading(10, 72.3, Some(69.4), Some(0.1)),
    ];
    let energy = breakdown_increase(Some(baseline), &readings, at(10)).unwrap();
    assert_eq!(energy.delivered_kwh, 0.6);
    assert_eq!(energy.into_battery_kwh, Some(0.5));
    assert_eq!(energy.into_thermal_kwh, Some(0.1));
}

#[test]
fn consecutive_top_ups_add_up_to_the_plug_in_total() {
    let all = [
        reading(0, 0.1, Some(0.1), None),
        reading(100, 71.7, Some(68.9), None),
        reading(400, 72.3, Some(69.4), Some(0.1)),
        reading(800, 72.9, Some(69.9), Some(0.1)),
        reading(1200, 74.2, Some(71.1), Some(0.1)),
    ];
    let first = breakdown_increase(None, &all[..2], at(100)).unwrap();
    let mut sum = first.delivered_kwh;
    for i in 2..all.len() {
        sum += breakdown_increase(Some(all[i - 1]), &all[i..=i], all[i].source_at)
            .unwrap()
            .delivered_kwh;
    }
    assert!((sum - 74.2).abs() < 1e-9);
}

#[test]
fn a_drain_while_plugged_in_delivers_nothing() {
    let baseline = reading(-60, 74.2, Some(71.1), Some(0.1));
    let readings = [reading(0, 74.2, Some(71.1), Some(0.1))];
    let energy = breakdown_increase(Some(baseline), &readings, at(5)).unwrap();
    assert_eq!(energy.delivered_kwh, 0.0);
    assert_eq!(efficiency_pct(Some(0.0), energy.into_battery_kwh), None);
}

#[test]
fn a_new_plug_in_restarts_the_running_total() {
    // The last reading before the session belongs to an earlier plug-in.
    let baseline = reading(-2000, 74.0, Some(72.1), None);
    let readings = [
        reading(0, 0.2, Some(0.2), None),
        reading(60, 8.0, Some(7.7), None),
    ];
    let energy = breakdown_increase(Some(baseline), &readings, at(60)).unwrap();
    assert_eq!(energy.delivered_kwh, 8.0);
    assert_eq!(energy.into_battery_kwh, Some(7.7));
    assert_eq!(energy.into_thermal_kwh, Some(0.0));
    assert_eq!(vehicle_kwh(8.0, Some(7.7), Some(0.0)), Some(0.3));
}

#[test]
fn an_absent_thermal_share_with_a_battery_share_is_zero() {
    // Prod, Dec 14: total 74.0, battery 72.1, thermal never reported.
    let readings = [
        reading(0, 0.1, Some(0.1), None),
        reading(300, 74.0, Some(72.1), None),
    ];
    let energy = breakdown_increase(None, &readings, at(300)).unwrap();
    assert_eq!(energy.into_thermal_kwh, Some(0.0));
    assert_eq!(vehicle_kwh(74.0, Some(72.1), Some(0.0)), Some(1.9));
    let pct = efficiency_pct(Some(74.0), Some(72.1)).unwrap();
    assert!((pct - 97.43).abs() < 0.01);
}

#[test]
fn readings_without_a_battery_share_leave_it_unknown() {
    let readings = [reading(0, 0.1, None, None), reading(60, 24.9, None, None)];
    let energy = breakdown_increase(None, &readings, at(60)).unwrap();
    assert_eq!(energy.delivered_kwh, 24.9);
    assert_eq!(energy.into_battery_kwh, None);
    assert_eq!(energy.into_thermal_kwh, None);
    assert_eq!(efficiency_pct(Some(24.9), None), None);
    assert_eq!(vehicle_kwh(24.9, None, None), None);
}

#[test]
fn a_baseline_without_a_battery_share_in_the_same_plug_in_leaves_it_unknown() {
    let baseline = reading(-30, 10.0, None, None);
    let readings = [
        reading(0, 10.5, Some(9.5), None),
        reading(30, 12.0, Some(11.0), None),
    ];
    let energy = breakdown_increase(Some(baseline), &readings, at(30)).unwrap();
    assert_eq!(energy.delivered_kwh, 2.0);
    assert_eq!(energy.into_battery_kwh, None);
}

#[test]
fn readings_that_stop_early_are_not_used() {
    // Dev copy, Sep 19: readings stopped an hour in, at 7.9 kWh, while the
    // session ran three more hours.
    let readings = [reading(0, 0.1, None, None), reading(58, 7.9, None, None)];
    assert_eq!(breakdown_increase(None, &readings, at(252)), None);
    assert_eq!(breakdown_increase(None, &[], at(10)), None);
}

#[test]
fn rounding_noise_is_not_a_new_plug_in() {
    let baseline = reading(-5, 12.00, Some(11.0), None);
    let readings = [
        reading(0, 11.98, Some(11.0), None),
        reading(5, 13.0, Some(12.0), None),
    ];
    let energy = breakdown_increase(Some(baseline), &readings, at(5)).unwrap();
    assert!((energy.delivered_kwh - 1.02).abs() < 1e-9);
}

#[test]
fn a_vehicle_share_is_never_negative() {
    assert_eq!(vehicle_kwh(8.0, Some(8.02), Some(0.0)), Some(0.0));
    assert_eq!(vehicle_kwh(8.0, Some(8.5), Some(0.0)), None);
}

#[test]
fn a_rise_from_zero_must_be_believable_without_a_baseline() {
    // A tiny top-up must not take the plug-in's whole running total.
    assert!(!plausible_without_baseline(74.2, 73.6, Some(0.66)));
    assert!(plausible_without_baseline(5.0, 73.6, Some(0.66)));
    assert!(plausible_without_baseline(9.0, 0.1, Some(7.9)));
    assert!(plausible_without_baseline(9.0, 0.1, None));
    assert!(!plausible_without_baseline(74.2, 73.6, None));
}

#[test]
fn a_battery_share_above_delivered_has_no_efficiency() {
    assert_eq!(efficiency_pct(Some(8.0), Some(8.5)), None);
    assert_eq!(efficiency_pct(Some(8.0), Some(8.02)), Some(100.0));
}
