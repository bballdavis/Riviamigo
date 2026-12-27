//! The drive data messages and what each one says.
//!
//! Proto3 leaves zero, false and unspecified values off the wire. Each
//! decoder here says what a missing value means, and an enum value it does
//! not know is noted and skipped rather than failing the frame.

use anyhow::Result;
use prost::Message as ProstMessage;
use serde::Serialize;

use crate::models::telemetry::DriveMode;
use crate::services::trip_drive_data::MIN_PLAN_ENERGY_KWH;

const TEMPERATURE_RANGE_C: std::ops::RangeInclusive<f64> = -40.0..=100.0;
/// The three readings are rounded apart, so the average may just miss its bounds.
const ROUNDING_C: f64 = 0.5;

#[derive(Clone, PartialEq, ProstMessage)]
pub(in crate::parallax) struct HvBatteryState {
    #[prost(message, optional, tag = "1")]
    pub(in crate::parallax) charge_state: Option<HvChargeState>,
    #[prost(message, optional, tag = "2")]
    pub(super) temperatures: Option<CellTemperatures>,
    /// 1 nominal, 2 limited by the cold.
    #[prost(int32, optional, tag = "4")]
    pub(super) power_output: Option<i32>,
}

#[derive(Clone, PartialEq, ProstMessage)]
pub(in crate::parallax) struct HvChargeState {
    #[prost(double, optional, tag = "1")]
    pub(super) soc: Option<f64>,
    /// What the full pack holds now. Rivian's own name for it is "pack
    /// energy", but it reads the same whatever the state of charge.
    #[prost(double, optional, tag = "2")]
    pub(in crate::parallax) capacity_kwh: Option<f64>,
}

#[derive(Clone, PartialEq, ProstMessage)]
pub(super) struct CellTemperatures {
    #[prost(float, tag = "1")]
    pub(super) average_c: f32,
    #[prost(float, tag = "2")]
    pub(super) hottest_c: f32,
    #[prost(float, tag = "3")]
    pub(super) coldest_c: f32,
}

#[derive(Clone, PartialEq, ProstMessage)]
pub(super) struct DriveModeState {
    #[prost(int32, optional, tag = "1")]
    pub(super) mode: Option<i32>,
    #[prost(bool, tag = "8")]
    pub(super) limited_accel_cold: bool,
    #[prost(bool, tag = "9")]
    pub(super) limited_regen_cold: bool,
}

#[derive(Clone, PartialEq, ProstMessage)]
pub(super) struct TrailerState {
    #[prost(int32, optional, tag = "1")]
    pub(super) presence: Option<i32>,
}

#[derive(Clone, PartialEq, ProstMessage)]
pub(super) struct ActiveUserProfile {
    #[prost(string, optional, tag = "1")]
    pub(super) profile_id: Option<String>,
}

// The navigation plan's numbers only. The messages also carry stop names,
// addresses, coordinates and route lines; leaving them out of these types
// means this path never even reads them.
#[derive(Clone, PartialEq, ProstMessage)]
pub(super) struct PlanInfo {
    #[prost(message, optional, tag = "3")]
    pub(super) trip: Option<PlanTrip>,
    #[prost(double, optional, tag = "5")]
    pub(super) origin_soc: Option<f64>,
}

#[derive(Clone, PartialEq, ProstMessage)]
pub(super) struct PlanTrip {
    #[prost(message, repeated, tag = "3")]
    pub(super) stops: Vec<PlanStop>,
    /// `legs[i]` leads to `stops[i]`.
    #[prost(message, repeated, tag = "4")]
    pub(super) legs: Vec<PlanLeg>,
    #[prost(double, optional, tag = "6")]
    pub(super) final_soc: Option<f64>,
}

#[derive(Clone, PartialEq, ProstMessage)]
pub(super) struct PlanStop {
    #[prost(message, optional, tag = "1")]
    pub(super) place: Option<PlanPlace>,
    #[prost(message, optional, tag = "2")]
    pub(super) charger: Option<PlanCharger>,
}

#[derive(Clone, PartialEq, ProstMessage)]
pub(super) struct PlanPlace {
    #[prost(double, optional, tag = "7")]
    pub(super) arrival_soc: Option<f64>,
}

#[derive(Clone, PartialEq, ProstMessage)]
pub(super) struct PlanCharger {
    #[prost(double, optional, tag = "6")]
    pub(super) arrival_soc: Option<f64>,
}

#[derive(Clone, PartialEq, ProstMessage)]
pub(super) struct PlanLeg {
    #[prost(double, optional, tag = "1")]
    pub(super) distance_m: Option<f64>,
    #[prost(double, optional, tag = "2")]
    pub(super) duration_s: Option<f64>,
    #[prost(message, optional, tag = "8")]
    pub(super) energy: Option<PlanEnergy>,
}

#[derive(Clone, PartialEq, ProstMessage)]
pub(super) struct PlanEnergy {
    #[prost(double, optional, tag = "1")]
    pub(super) total_kwh: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub(in crate::parallax) struct PackTemperature {
    pub(super) average_c: f64,
    pub(super) coldest_c: f64,
    pub(super) hottest_c: f64,
}

/// Why a battery frame gave no temperature.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) enum NoTemperature {
    Missing,
    AllZero,
    /// Average, hottest and coldest as sent.
    Implausible([f64; 3]),
}

/// None when the frame has a temperature, or is not one.
pub(super) fn temperature_gap(payload: &[u8]) -> Option<NoTemperature> {
    let state = HvBatteryState::decode(payload).ok()?;
    match state.temperatures {
        None => Some(NoTemperature::Missing),
        Some(cells) => pack_temperature(&cells).err(),
    }
}

/// The parts of a battery frame that are stored.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
pub(in crate::parallax) struct BatteryReading {
    pub(in crate::parallax) capacity_kwh: Option<f64>,
    pub(super) temperature: Option<PackTemperature>,
    pub(super) power_limited_cold: Option<bool>,
}

impl BatteryReading {
    pub(in crate::parallax) fn is_empty(&self) -> bool {
        *self == Self::default()
    }
}

/// The plan to the next stop, which is where a Riviamigo trip ends.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
pub(in crate::parallax) struct Plan {
    /// False once navigation has ended.
    pub(super) active: bool,
    pub(super) start_soc: Option<f64>,
    pub(super) arrival_soc: Option<f64>,
    pub(super) energy_kwh: Option<f64>,
    pub(super) distance_m: Option<f64>,
    pub(super) duration_s: Option<f64>,
}

pub(in crate::parallax) fn decode_battery(
    payload: &[u8],
    notes: &mut Vec<String>,
) -> Result<BatteryReading> {
    let state = HvBatteryState::decode(payload)?;
    Ok(BatteryReading {
        capacity_kwh: state
            .charge_state
            .and_then(|charge| charge.capacity_kwh)
            .filter(|kwh| kwh.is_finite() && *kwh > 0.0 && *kwh <= 500.0),
        temperature: state
            .temperatures
            .and_then(|cells| match pack_temperature(&cells) {
                Ok(temperature) => Some(temperature),
                Err(NoTemperature::Implausible(_)) => {
                    notes.push("skipped implausible pack temperatures".into());
                    None
                }
                Err(_) => None,
            }),
        power_limited_cold: match state.power_output {
            None | Some(0) => None,
            Some(1) => Some(false),
            Some(2) => Some(true),
            Some(other) => {
                notes.push(format!("skipped unknown power output status {other}"));
                None
            }
        },
    })
}

/// Temperatures come only while the vehicle is awake; otherwise all three
/// read zero, which is not a temperature.
fn pack_temperature(cells: &CellTemperatures) -> Result<PackTemperature, NoTemperature> {
    let average_c = f64::from(cells.average_c);
    let hottest_c = f64::from(cells.hottest_c);
    let coldest_c = f64::from(cells.coldest_c);
    let readings = [average_c, hottest_c, coldest_c];
    if readings.iter().all(|reading| reading.abs() < 0.01) {
        return Err(NoTemperature::AllZero);
    }
    let plausible = readings
        .iter()
        .all(|reading| TEMPERATURE_RANGE_C.contains(reading))
        && coldest_c - ROUNDING_C <= average_c
        && average_c <= hottest_c + ROUNDING_C;
    if !plausible {
        return Err(NoTemperature::Implausible(readings));
    }
    Ok(PackTemperature {
        average_c,
        coldest_c,
        hottest_c,
    })
}

/// The driving mode, spelled as the main feed spells it so both read the
/// same. None while the vehicle has not settled on one.
pub(in crate::parallax) fn decode_drive_mode(
    payload: &[u8],
    notes: &mut Vec<String>,
) -> Result<Option<DriveMode>> {
    let label = match DriveModeState::decode(payload)?.mode {
        Some(2) => "everyday",
        Some(3) => "off_road_snow_ice",
        Some(4) => "off_road_sport_auto",
        Some(5) => "off_road_sport_drift",
        Some(6) => "sport_launch",
        Some(8) => "sport",
        Some(9) => "distance",
        Some(10) => "towing",
        // Mud has no mode of its own here; it is an all-terrain setting.
        Some(11 | 14) => "off_road_auto",
        Some(12) => "off_road_sand",
        Some(13) => "off_road_rocks",
        Some(15) => "winter",
        // Starting up, and a fault: neither is a mode to record.
        None | Some(0 | 1 | 7) => {
            notes.push("skipped undefined drive mode".into());
            return Ok(None);
        }
        Some(other) => {
            notes.push(format!("skipped unknown drive mode {other}"));
            return Ok(None);
        }
    };
    Ok(label.parse().ok())
}

pub(in crate::parallax) fn decode_trailer(
    payload: &[u8],
    notes: &mut Vec<String>,
) -> Result<Option<bool>> {
    Ok(match TrailerState::decode(payload)?.presence {
        Some(1) => Some(false),
        // With or without trailer brakes.
        Some(2 | 3) => Some(true),
        None | Some(0 | 4) => None,
        Some(other) => {
            notes.push(format!("skipped unknown trailer state {other}"));
            None
        }
    })
}

pub(in crate::parallax) fn decode_plan(payload: &[u8]) -> Result<Plan> {
    let info = PlanInfo::decode(payload)?;
    let Some(trip) = info.trip.filter(|trip| !trip.stops.is_empty()) else {
        return Ok(Plan::default());
    };
    let percent = |value: Option<f64>| value.filter(|soc| (0.0..=100.0).contains(soc));
    let positive = |value: Option<f64>, most: f64| value.filter(|v| *v > 0.0 && *v <= most);
    let next = &trip.stops[0];
    let arrival = next
        .place
        .as_ref()
        .and_then(|place| place.arrival_soc)
        .or_else(|| next.charger.as_ref().and_then(|stop| stop.arrival_soc))
        .or_else(|| (trip.stops.len() == 1).then_some(trip.final_soc).flatten());
    let leg = trip.legs.first();
    Ok(Plan {
        active: true,
        start_soc: percent(info.origin_soc),
        arrival_soc: percent(arrival),
        // What is left on the leg; a leftover from the last one is no figure.
        energy_kwh: positive(
            leg.and_then(|leg| leg.energy.as_ref())
                .and_then(|energy| energy.total_kwh),
            500.0,
        )
        .filter(|kwh| *kwh >= MIN_PLAN_ENERGY_KWH),
        distance_m: positive(leg.and_then(|leg| leg.distance_m), 5_000_000.0),
        duration_s: positive(leg.and_then(|leg| leg.duration_s), 604_800.0),
    })
}
