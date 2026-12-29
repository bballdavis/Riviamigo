//! Parses Rivian GraphQL WebSocket subscription messages into TelemetryEvent.
//!
//! Rivian sends partial updates — only changed fields are present.
//! Every field is optional. This function must never panic on any input.

use crate::models::telemetry::{
    is_tire_pressure_no_reading_bar, TelemetryEvent, MAX_TIRE_PRESSURE_BAR, PSI_PER_BAR,
};
use chrono::{DateTime, Utc};
use serde_json::Value;
use std::collections::BTreeMap;
use uuid::Uuid;

#[derive(Debug, thiserror::Error)]
pub enum ParseError {
    #[error("Missing vehicleState in payload")]
    MissingVehicleState,
    #[error("Invalid JSON: {0}")]
    InvalidJson(#[from] serde_json::Error),
}

#[derive(Debug, Clone, PartialEq)]
pub struct ChargingSessionEvent {
    pub live_data: Option<ChargingSessionLiveData>,
    pub live_data_present: bool,
    /// True only when the subscription explicitly returns
    /// `chargingSession: null`. An object with all nullable leaves is an
    /// empty partial update and must not clear a still-fresh live snapshot.
    pub explicit_null: bool,
    pub chart_data: Vec<ChargingSessionChartPoint>,
    pub ts: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ChargingSessionLiveData {
    pub power_kw: Option<f64>,
    pub kilometers_charged_per_hour: Option<f64>,
    pub range_added_this_session: Option<f64>,
    pub total_charged_energy: Option<f64>,
    pub time_elapsed_seconds: Option<f64>,
    pub time_remaining_seconds: Option<f64>,
    pub price: Option<f64>,
    pub currency: Option<String>,
    pub is_free_session: Option<bool>,
    pub vehicle_charger_state: Option<String>,
    pub start_time: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ChargingSessionChartPoint {
    pub soc: Option<f64>,
    pub power_kw: Option<f64>,
    pub start_time: Option<DateTime<Utc>>,
    pub end_time: Option<DateTime<Utc>>,
    pub time_estimation_validity_status: Option<String>,
    pub vehicle_charger_state: Option<String>,
}

/// Parse a raw WebSocket message. Returns None for non-data messages.
/// Never panics — all field parsing is defensive.
pub fn parse_ws_message(raw: &str, vehicle_id: Uuid) -> Result<Option<TelemetryEvent>, ParseError> {
    let msg: Value = serde_json::from_str(raw)?;

    match msg.get("type").and_then(Value::as_str) {
        Some("next") => {}
        _ => {
            tracing::trace!(reason = "not_data_message", "websocket message ignored");
            return Ok(None);
        }
    }

    let state = msg
        .pointer("/payload/data/vehicleState")
        .ok_or(ParseError::MissingVehicleState)?;

    let ts = match extract_latest_timestamp(state) {
        Some(ts) => ts,
        None => {
            tracing::trace!(
                reason = "no_timestamp",
                "vehicle state frame timestamped at receipt"
            );
            Utc::now()
        }
    };
    trace_frame_shape(state);
    let is_online = state
        .pointer("/cloudConnection/isOnline")
        .and_then(Value::as_bool);

    Ok(Some(TelemetryEvent {
        vehicle_id,
        ts,

        latitude: extract_f64(state, "/gnssLocation/latitude"),
        longitude: extract_f64(state, "/gnssLocation/longitude"),
        altitude_m: extract_f64(state, "/gnssAltitude/value"),
        speed_mph: extract_f64(state, "/gnssSpeed/value").map(ms_to_mph),
        location_ts: extract_timestamp(state, "/gnssLocation/timeStamp"),
        speed_mph_ts: extract_timestamp(state, "/gnssSpeed/timeStamp"),

        battery_level: extract_f64(state, "/batteryLevel/value"),
        battery_capacity_wh: extract_f64(state, "/batteryCapacity/value").map(kwh_to_wh),
        distance_to_empty_mi: extract_f64(state, "/distanceToEmpty/value").map(km_to_miles),
        battery_limit: extract_f64(state, "/batteryLimit/value"),
        battery_level_ts: extract_timestamp(state, "/batteryLevel/timeStamp"),
        distance_to_empty_mi_ts: extract_timestamp(state, "/distanceToEmpty/timeStamp"),
        battery_limit_ts: extract_timestamp(state, "/batteryLimit/timeStamp"),

        power_state: parse_enum(state, "/powerState/value", "power_state"),
        charger_state: parse_enum(state, "/chargerState/value", "charger_state"),
        charger_status: extract_str(state, "/chargerStatus/value").map(String::from),
        time_to_end_of_charge_min: extract_i32(state, "/timeToEndOfCharge/value"),
        power_state_ts: extract_timestamp(state, "/powerState/timeStamp"),
        charger_state_ts: extract_timestamp(state, "/chargerState/timeStamp"),
        charger_status_ts: extract_timestamp(state, "/chargerStatus/timeStamp"),
        time_to_end_of_charge_min_ts: extract_timestamp(state, "/timeToEndOfCharge/timeStamp"),
        drive_mode: parse_enum(state, "/driveMode/value", "drive_mode"),
        // Percent limited: 0 is normal.
        accel_limited_cold: extract_f64(state, "/limitedAccelCold/value").map(|pct| pct > 0.0),
        accel_limited_cold_ts: extract_timestamp(state, "/limitedAccelCold/timeStamp"),
        regen_limited_cold: extract_f64(state, "/limitedRegenCold/value").map(|pct| pct > 0.0),
        regen_limited_cold_ts: extract_timestamp(state, "/limitedRegenCold/timeStamp"),
        gear_status: extract_str(state, "/gearStatus/value").map(String::from),
        gear_status_ts: extract_timestamp(state, "/gearStatus/timeStamp"),

        cabin_temp_c: extract_f64(state, "/cabinClimateInteriorTemperature/value"),
        driver_temp_c: extract_f64(state, "/cabinClimateDriverTemperature/value"),
        outside_temp_c: extract_f64(state, "/cabinClimateExteriorTemperature/value"),
        hvac_active: extract_bool(state, "/cabinClimateRunning/value"),

        power_kw: extract_f64(state, "/vehiclePowerOutput/value"),
        regen_power_kw: extract_f64(state, "/regenerativeBrakingPower/value"),

        heading_deg: extract_f64(state, "/gnssBearing/value")
            .or_else(|| extract_f64(state, "/gnssHeading/value")),

        odometer_miles: extract_f64(state, "/vehicleMileage/value").map(meters_to_miles),
        odometer_miles_ts: extract_timestamp(state, "/vehicleMileage/timeStamp"),

        tire_fl_psi: tire_pressure_psi(state, "/tirePressureFrontLeft/value"),
        tire_fr_psi: tire_pressure_psi(state, "/tirePressureFrontRight/value"),
        tire_rl_psi: tire_pressure_psi(state, "/tirePressureRearLeft/value"),
        tire_rr_psi: tire_pressure_psi(state, "/tirePressureRearRight/value"),
        tire_fl_status: extract_str(state, "/tirePressureStatusFrontLeft/value").map(String::from),
        tire_fr_status: extract_str(state, "/tirePressureStatusFrontRight/value").map(String::from),
        tire_rl_status: extract_str(state, "/tirePressureStatusRearLeft/value").map(String::from),
        tire_rr_status: extract_str(state, "/tirePressureStatusRearRight/value").map(String::from),
        tire_fl_valid: extract_bool_like(state, "/tirePressureStatusValidFrontLeft/value"),
        tire_fr_valid: extract_bool_like(state, "/tirePressureStatusValidFrontRight/value"),
        tire_rl_valid: extract_bool_like(state, "/tirePressureStatusValidRearLeft/value"),
        tire_rr_valid: extract_bool_like(state, "/tirePressureStatusValidRearRight/value"),

        door_front_left_locked: extract_locked(state, "/doorFrontLeftLocked/value"),
        door_front_right_locked: extract_locked(state, "/doorFrontRightLocked/value"),
        door_rear_left_locked: extract_locked(state, "/doorRearLeftLocked/value"),
        door_rear_right_locked: extract_locked(state, "/doorRearRightLocked/value"),
        door_front_left_closed: extract_closed(state, "/doorFrontLeftClosed/value"),
        door_front_right_closed: extract_closed(state, "/doorFrontRightClosed/value"),
        door_rear_left_closed: extract_closed(state, "/doorRearLeftClosed/value"),
        door_rear_right_closed: extract_closed(state, "/doorRearRightClosed/value"),
        closure_frunk_locked: extract_locked(state, "/closureFrunkLocked/value"),
        closure_frunk_closed: extract_closed(state, "/closureFrunkClosed/value"),
        closure_liftgate_locked: extract_locked(state, "/closureLiftgateLocked/value"),
        closure_liftgate_closed: extract_closed(state, "/closureLiftgateClosed/value"),
        closure_tailgate_locked: extract_locked(state, "/closureTailgateLocked/value"),
        closure_tailgate_closed: extract_closed(state, "/closureTailgateClosed/value"),

        // The git hashes have their own fields. Rivian sends a null for every
        // unchanged field, so a frame where only the hash changed (a re-shipped
        // build) carries no version, and the hash must not stand in for one.
        ota_current_version: extract_str(state, "/otaCurrentVersion/value").map(String::from),
        ota_available_version: extract_ota_available_version(state),
        ota_status: extract_str(state, "/otaStatus/value").map(String::from),
        ota_current_status: extract_str(state, "/otaCurrentStatus/value").map(String::from),
        ota_download_progress: extract_percent(state, "/otaDownloadProgress/value"),
        ota_install_progress: extract_percent(state, "/otaInstallProgress/value"),
        ota_install_ready: extract_text(state, "/otaInstallReady/value"),
        ota_install_duration_min: extract_whole_i64(state, "/otaInstallDuration/value")
            .and_then(|minutes| i32::try_from(minutes).ok())
            .filter(|minutes| *minutes >= 0),
        ota_install_type: extract_text(state, "/otaInstallType/value"),
        ota_install_time: extract_whole_i64(state, "/otaInstallTime/value"),
        ota_current_version_git_hash: extract_git_hash(state, "/otaCurrentVersionGitHash/value"),
        ota_available_version_git_hash: extract_git_hash(
            state,
            "/otaAvailableVersionGitHash/value",
        ),

        hv_thermal_event: extract_str(state, "/batteryHvThermalEvent/value").map(String::from),
        twelve_volt_health: extract_str(state, "/twelveVoltBatteryHealth/value").map(String::from),
        is_online,

        charge_port_open: extract_str(state, "/chargePortState/value")
            .map(|s| matches!(s.to_lowercase().as_str(), "open" | "ajar")),
        charger_derate_active: extract_bool(state, "/chargerDerateStatus/value").or_else(|| {
            extract_str(state, "/chargerDerateStatus/value")
                .map(|s| !matches!(s.to_lowercase().as_str(), "inactive" | "none" | "off"))
        }),
        cabin_precon_status: extract_str(state, "/cabinPreconditioningStatus/value")
            .map(String::from),
        cabin_precon_type: extract_str(state, "/cabinPreconditioningType/value").map(String::from),
        pet_mode_active: extract_str(state, "/petModeStatus/value")
            .map(|s| matches!(s.to_lowercase().as_str(), "on" | "active")),
        pet_mode_temp_ok: extract_str(state, "/petModeTemperatureStatus/value")
            .map(|s| matches!(s.to_lowercase().as_str(), "ok" | "safe")),
        defrost_active: extract_str(state, "/defrostDefogStatus/value")
            .map(|s| matches!(s.to_lowercase().as_str(), "on" | "active")),
        steering_wheel_heat: extract_level(state, "/steeringWheelHeat/value"),
        seat_fl_heat: extract_level(state, "/seatFrontLeftHeat/value"),
        seat_fr_heat: extract_level(state, "/seatFrontRightHeat/value"),
        seat_rl_heat: extract_level(state, "/seatRearLeftHeat/value"),
        seat_rr_heat: extract_level(state, "/seatRearRightHeat/value"),
        seat_fl_vent: extract_level(state, "/seatFrontLeftVent/value"),
        seat_fr_vent: extract_level(state, "/seatFrontRightVent/value"),
        tonneau_locked: extract_locked(state, "/closureTonneauLocked/value"),
        tonneau_closed: extract_closed(state, "/closureTonneauClosed/value"),
        side_bin_left_locked: extract_locked(state, "/closureSideBinLeftLocked/value"),
        side_bin_right_locked: extract_locked(state, "/closureSideBinRightLocked/value"),
        side_bin_left_closed: extract_closed(state, "/closureSideBinLeftClosed/value"),
        side_bin_right_closed: extract_closed(state, "/closureSideBinRightClosed/value"),
        window_fl_closed: extract_closed(state, "/windowFrontLeftClosed/value"),
        window_fr_closed: extract_closed(state, "/windowFrontRightClosed/value"),
        window_rl_closed: extract_closed(state, "/windowRearLeftClosed/value"),
        window_rr_closed: extract_closed(state, "/windowRearRightClosed/value"),
        // Not in the legacy vehicleState subscription; Parallax reports it.
        window_rear_closed: None,
        // Rivian reports lock state as a string ("locked"/"unlocked"), like
        // the door locks, so a strict boolean read never matched.
        gear_guard_locked: extract_locked(state, "/gearGuardLocked/value"),
        gear_guard_video_status: extract_str(state, "/gearGuardVideoStatus/value")
            .map(String::from),
        wiper_fluid_low: extract_str(state, "/wiperFluidState/value")
            .map(|s| matches!(s.to_lowercase().as_str(), "low" | "empty" | "critical")),
        brake_fluid_low: extract_low_warning(state, "/brakeFluidLow/value"),
        alarm_active: extract_str(state, "/alarmSoundStatus/value")
            .map(|s| matches!(s.to_lowercase().as_str(), "active" | "on" | "sounding")),
        service_mode: extract_str(state, "/serviceMode/value")
            .or_else(|| extract_str(state, "/vehicleInServiceMode/value"))
            .map(|s| matches!(s.to_lowercase().as_str(), "on" | "active" | "true")),
        closure_transitions: None,
        lock_times: extract_lock_times(state),
    }))
}

pub fn parse_charging_session_message(
    raw: &str,
) -> Result<Option<ChargingSessionEvent>, ParseError> {
    let msg: Value = serde_json::from_str(raw)?;
    if msg.get("type").and_then(Value::as_str) != Some("next") {
        tracing::trace!(reason = "not_data_message", "websocket message ignored");
        return Ok(None);
    }
    let Some(session) = msg.pointer("/payload/data/chargingSession") else {
        tracing::trace!(
            reason = "no_charging_session",
            "charging session message ignored"
        );
        return Ok(None);
    };
    if session.is_null() {
        return Ok(Some(ChargingSessionEvent {
            live_data: None,
            live_data_present: true,
            explicit_null: true,
            chart_data: Vec::new(),
            ts: Utc::now(),
        }));
    }
    let event = parse_charging_session_value(session);
    tracing::trace!(
        count = event.chart_data.len(),
        live_data_present = event.live_data_present,
        "charging session frame parsed"
    );
    Ok(Some(event))
}

/// `0.0.0` is Rivian's "no update available" sentinel.
fn extract_ota_available_version(state: &Value) -> Option<String> {
    extract_str(state, "/otaAvailableVersion/value")
        .filter(|value| value.trim() != "0.0.0")
        .map(str::to_string)
}

/// A non-empty, trimmed string.
fn extract_text(state: &Value, ptr: &str) -> Option<String> {
    extract_str(state, ptr)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

/// A git hash, lowercased so the same build always compares equal. Blank or
/// all-zero values mean "not reported".
fn extract_git_hash(state: &Value, ptr: &str) -> Option<String> {
    extract_text(state, ptr)
        .filter(|hash| hash.chars().any(|c| c != '0' && c != '.'))
        .map(|hash| hash.to_ascii_lowercase())
}

/// A 0-100 percentage. Anything outside that range is not a progress value.
fn extract_percent(state: &Value, ptr: &str) -> Option<i32> {
    extract_whole_i64(state, ptr)
        .filter(|value| (0..=100).contains(value))
        .and_then(|value| i32::try_from(value).ok())
}

/// An integer, also when sent as a whole-number float such as `42.0`.
fn extract_whole_i64(state: &Value, ptr: &str) -> Option<i64> {
    let value = state.pointer(ptr)?;
    value.as_i64().or_else(|| {
        value
            .as_f64()
            .filter(|n| n.is_finite() && n.fract() == 0.0 && n.abs() < 9.0e15)
            .map(|n| n as i64)
    })
}

pub fn parse_battery_cell_type(raw: &str) -> Result<Option<String>, ParseError> {
    let msg: Value = serde_json::from_str(raw)?;
    if msg.get("type").and_then(Value::as_str) != Some("next") {
        return Ok(None);
    }
    Ok(msg
        .pointer("/payload/data/vehicleState/batteryCellType/value")
        .and_then(value_as_string))
}

pub(crate) fn parse_charging_session_value(session: &Value) -> ChargingSessionEvent {
    let live_data_present = session.get("liveData").is_some();
    let live_data = session.get("liveData").and_then(|value| {
        if value.is_null() {
            None
        } else {
            Some(ChargingSessionLiveData {
                power_kw: value.get("powerKW").and_then(value_as_f64),
                kilometers_charged_per_hour: value
                    .get("kilometersChargedPerHour")
                    .and_then(value_as_f64),
                range_added_this_session: value.get("rangeAddedThisSession").and_then(value_as_f64),
                total_charged_energy: value.get("totalChargedEnergy").and_then(value_as_f64),
                time_elapsed_seconds: value.get("timeElapsed").and_then(value_as_f64),
                time_remaining_seconds: value.get("timeRemaining").and_then(value_as_f64),
                price: value.get("price").and_then(value_as_f64),
                currency: value.get("currency").and_then(value_as_string),
                is_free_session: value.get("isFreeSession").and_then(value_as_bool),
                vehicle_charger_state: value.get("vehicleChargerState").and_then(value_as_string),
                start_time: value.get("startTime").and_then(value_as_timestamp),
            })
        }
    });
    let chart_data: Vec<ChargingSessionChartPoint> = session
        .get("chartData")
        .and_then(Value::as_array)
        .map(|points| {
            points
                .iter()
                .map(|point| ChargingSessionChartPoint {
                    soc: point.get("soc").and_then(value_as_f64),
                    power_kw: point.get("powerKW").and_then(value_as_f64),
                    start_time: point.get("startTime").and_then(value_as_timestamp),
                    end_time: point.get("endTime").and_then(value_as_timestamp),
                    time_estimation_validity_status: point
                        .get("timeEstimationValidityStatus")
                        .and_then(value_as_string),
                    vehicle_charger_state: point
                        .get("vehicleChargerState")
                        .and_then(value_as_string),
                })
                .collect()
        })
        .unwrap_or_default();
    let ts = live_data
        .as_ref()
        .and_then(|live| live.start_time)
        .or_else(|| chart_data.first().and_then(|point| point.start_time))
        .unwrap_or_else(Utc::now);
    ChargingSessionEvent {
        live_data,
        live_data_present,
        explicit_null: false,
        chart_data,
        ts,
    }
}

fn extract_f64(v: &Value, ptr: &str) -> Option<f64> {
    v.pointer(ptr).and_then(value_as_f64)
}

fn extract_i32(v: &Value, ptr: &str) -> Option<i32> {
    v.pointer(ptr)?.as_i64().and_then(|n| i32::try_from(n).ok())
}

/// A seat or steering wheel heat or vent level. Rivian sends it as text,
/// "Off" or "Level_1" to "Level_3"; a plain number is taken as it is.
fn extract_level(v: &Value, ptr: &str) -> Option<i32> {
    match v.pointer(ptr)? {
        Value::String(value) => match value.to_ascii_lowercase().as_str() {
            "off" => Some(0),
            "level_1" => Some(1),
            "level_2" => Some(2),
            "level_3" => Some(3),
            _ => None,
        },
        _ => extract_i32(v, ptr),
    }
}

fn extract_bool(v: &Value, ptr: &str) -> Option<bool> {
    v.pointer(ptr)?.as_bool()
}

/// A warning flag that may arrive as a boolean or as a state string.
fn extract_low_warning(v: &Value, ptr: &str) -> Option<bool> {
    match v.pointer(ptr)? {
        Value::Bool(value) => Some(*value),
        Value::String(value) => match value.to_lowercase().as_str() {
            "true" | "low" | "empty" | "critical" | "warning" => Some(true),
            "false" | "ok" | "good" | "normal" | "full" => Some(false),
            _ => None,
        },
        _ => None,
    }
}

fn extract_bool_like(v: &Value, ptr: &str) -> Option<bool> {
    match v.pointer(ptr)? {
        Value::Bool(value) => Some(*value),
        Value::String(value) => match value.to_lowercase().as_str() {
            "true" | "valid" | "ok" | "yes" => Some(true),
            "false" | "invalid" | "bad" | "no" => Some(false),
            _ => None,
        },
        _ => None,
    }
}

fn extract_str<'a>(v: &'a Value, ptr: &str) -> Option<&'a str> {
    v.pointer(ptr)?.as_str()
}

/// A string-valued enum field. An unrecognised value is dropped as before;
/// the trace names the field, never the value.
fn parse_enum<T: std::str::FromStr>(v: &Value, ptr: &str, field: &'static str) -> Option<T> {
    let raw = extract_str(v, ptr)?;
    let parsed = raw.parse::<T>().ok();
    if parsed.is_none() {
        tracing::trace!(
            field,
            reason = "unrecognized_value",
            "vehicle state field rejected"
        );
    }
    parsed
}

/// Shape of one vehicle-state frame: how many fields it carries and their
/// names. Values are never traced, so coordinates stay out of the log.
fn trace_frame_shape(state: &Value) {
    if !tracing::enabled!(tracing::Level::TRACE) {
        return;
    }
    let names: Vec<&str> = state
        .as_object()
        .map(|fields| {
            fields
                .iter()
                .filter(|(_, value)| !value.is_null())
                .map(|(name, _)| name.as_str())
                .collect()
        })
        .unwrap_or_default();
    tracing::trace!(
        count = names.len(),
        fields = %names.join(","),
        "vehicle state frame parsed"
    );
}

fn value_as_f64(value: &Value) -> Option<f64> {
    scalar_value(value)
        .as_f64()
        .or_else(|| scalar_value(value).as_str()?.trim().parse::<f64>().ok())
}

fn value_as_bool(value: &Value) -> Option<bool> {
    scalar_value(value).as_bool().or_else(|| {
        match scalar_value(value).as_str()?.to_ascii_lowercase().as_str() {
            "true" => Some(true),
            "false" => Some(false),
            _ => None,
        }
    })
}

fn value_as_string(value: &Value) -> Option<String> {
    scalar_value(value).as_str().map(str::to_string)
}

fn value_as_timestamp(value: &Value) -> Option<DateTime<Utc>> {
    scalar_value(value)
        .as_str()
        .and_then(|raw| raw.parse::<DateTime<Utc>>().ok())
        .or_else(|| {
            value
                .get("updatedAt")
                .and_then(Value::as_str)
                .and_then(|raw| raw.parse::<DateTime<Utc>>().ok())
        })
}

/// Rivian's charging payload is documented with scalar fields, but some
/// deployments return the same fields in the vehicle-state `{ value, ... }`
/// envelope. Accept both shapes at this boundary.
fn scalar_value(value: &Value) -> &Value {
    value.get("value").unwrap_or(value)
}

fn extract_timestamp(v: &Value, ptr: &str) -> Option<DateTime<Utc>> {
    v.pointer(ptr)?.as_str()?.parse::<DateTime<Utc>>().ok()
}

/// Locks with their own timestamps. A frame's `ts` is the newest time of any
/// field in it, so it can be later than when a lock was reported.
fn extract_lock_times(state: &Value) -> Option<BTreeMap<&'static str, DateTime<Utc>>> {
    let times: BTreeMap<_, _> = [
        ("door_front_left_locked", "/doorFrontLeftLocked/timeStamp"),
        ("door_front_right_locked", "/doorFrontRightLocked/timeStamp"),
        ("door_rear_left_locked", "/doorRearLeftLocked/timeStamp"),
        ("door_rear_right_locked", "/doorRearRightLocked/timeStamp"),
        ("closure_frunk_locked", "/closureFrunkLocked/timeStamp"),
        (
            "closure_liftgate_locked",
            "/closureLiftgateLocked/timeStamp",
        ),
        (
            "closure_tailgate_locked",
            "/closureTailgateLocked/timeStamp",
        ),
        ("tonneau_locked", "/closureTonneauLocked/timeStamp"),
        (
            "side_bin_left_locked",
            "/closureSideBinLeftLocked/timeStamp",
        ),
        (
            "side_bin_right_locked",
            "/closureSideBinRightLocked/timeStamp",
        ),
    ]
    .into_iter()
    .filter_map(|(name, ptr)| Some((name, extract_timestamp(state, ptr)?)))
    .collect();
    (!times.is_empty()).then_some(times)
}

fn extract_locked(v: &Value, ptr: &str) -> Option<bool> {
    match v.pointer(ptr)? {
        Value::Bool(value) => Some(*value),
        Value::String(value) => match value.to_lowercase().as_str() {
            "locked" | "true" => Some(true),
            "unlocked" | "false" => Some(false),
            _ => None,
        },
        _ => None,
    }
}

fn extract_closed(v: &Value, ptr: &str) -> Option<bool> {
    match v.pointer(ptr)? {
        Value::Bool(value) => Some(*value),
        Value::String(value) => match value.to_lowercase().as_str() {
            "closed" | "true" => Some(true),
            "open" | "opened" | "false" => Some(false),
            _ => None,
        },
        _ => None,
    }
}

fn extract_latest_timestamp(state: &Value) -> Option<DateTime<Utc>> {
    let mut latest: Option<DateTime<Utc>> = None;
    collect_timestamps(state, &mut latest);
    latest
}

fn collect_timestamps(v: &Value, latest: &mut Option<DateTime<Utc>>) {
    match v {
        Value::Object(map) => {
            if let Some(Value::String(ts)) = map.get("timeStamp") {
                if let Ok(dt) = ts.parse::<DateTime<Utc>>() {
                    if latest.is_none_or(|l| dt > l) {
                        *latest = Some(dt);
                    }
                }
            }
            for val in map.values() {
                collect_timestamps(val, latest);
            }
        }
        Value::Array(arr) => {
            for val in arr {
                collect_timestamps(val, latest);
            }
        }
        _ => {}
    }
}

fn ms_to_mph(ms: f64) -> f64 {
    ms * 2.236_94
}

fn meters_to_miles(meters: f64) -> f64 {
    meters / 1609.344
}

fn km_to_miles(km: f64) -> f64 {
    km / 1.609_344
}

fn kwh_to_wh(kwh: f64) -> f64 {
    kwh * 1000.0
}

/// A tire pressure in psi. Rivian's "no reading" placeholder (see
/// [`crate::models::telemetry::TIRE_PRESSURE_NO_READING_BAR`]) and impossible
/// values are no reading: the field stays empty, so the sample stores none and
/// the last real reading stands.
fn tire_pressure_psi(state: &Value, ptr: &str) -> Option<f64> {
    let bar = extract_f64(state, ptr)?;
    let reason = if is_tire_pressure_no_reading_bar(bar) {
        "no_reading_placeholder"
    } else if !(0.0..=MAX_TIRE_PRESSURE_BAR).contains(&bar) {
        "implausible_tire_pressure"
    } else {
        return Some(bar * PSI_PER_BAR);
    };
    tracing::debug!(field = ptr, bar, reason, "tire pressure dropped");
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::telemetry::{DriveMode, PowerState};

    fn vid() -> Uuid {
        Uuid::new_v4()
    }

    #[test]
    fn connection_ack_returns_none() {
        let msg = r#"{"type":"connection_ack"}"#;
        assert!(parse_ws_message(msg, vid()).unwrap().is_none());
    }

    #[test]
    fn gear_guard_lock_and_brake_fluid_accept_string_states() {
        let parse = |gear: serde_json::Value, brake: serde_json::Value| {
            let msg = serde_json::json!({
                "type": "next",
                "payload": { "data": { "vehicleState": {
                    "gearGuardLocked": { "timeStamp": "2024-01-15T10:30:00Z", "value": gear },
                    "brakeFluidLow": { "timeStamp": "2024-01-15T10:30:00Z", "value": brake }
                }}}
            })
            .to_string();
            parse_ws_message(&msg, vid()).unwrap().unwrap()
        };
        let ev = parse("locked".into(), "LOW".into());
        assert_eq!(ev.gear_guard_locked, Some(true));
        assert_eq!(ev.brake_fluid_low, Some(true));
        let ev = parse("unlocked".into(), "GOOD".into());
        assert_eq!(ev.gear_guard_locked, Some(false));
        assert_eq!(ev.brake_fluid_low, Some(false));
        let ev = parse(true.into(), false.into());
        assert_eq!(ev.gear_guard_locked, Some(true));
        assert_eq!(ev.brake_fluid_low, Some(false));
    }

    #[test]
    fn parse_battery_level() {
        let msg = serde_json::json!({
            "type": "next",
            "payload": { "data": { "vehicleState": {
                "batteryLevel": { "timeStamp": "2024-01-15T10:30:00.000Z", "value": 82.5 },
                "powerState":   { "timeStamp": "2024-01-15T10:30:00.000Z", "value": "ready" }
            }}}
        })
        .to_string();
        let ev = parse_ws_message(&msg, vid()).unwrap().unwrap();
        assert_eq!(ev.battery_level, Some(82.5));
        assert_eq!(ev.power_state, Some(PowerState::Ready));
    }

    #[test]
    fn preserves_per_field_timestamps_for_freshness_tracking() {
        let msg = serde_json::json!({
            "type": "next",
            "payload": { "data": { "vehicleState": {
                "batteryLevel": { "timeStamp": "2024-01-15T10:25:00Z", "value": 82.5 },
                "distanceToEmpty": { "timeStamp": "2024-01-15T10:26:00Z", "value": 161.0 },
                "powerState": { "timeStamp": "2024-01-15T10:27:00Z", "value": "ready" },
                "chargerStatus": { "timeStamp": "2024-01-15T10:28:00Z", "value": "chrgr_sts_not_connected" },
                "timeToEndOfCharge": { "timeStamp": "2024-01-15T10:29:00Z", "value": 45 },
                "gnssLocation": { "timeStamp": "2024-01-15T10:30:00Z", "latitude": 30.1, "longitude": -97.7 },
                "gnssSpeed": { "timeStamp": "2024-01-15T10:31:00Z", "value": 0.0 },
                "vehicleMileage": { "timeStamp": "2024-01-15T10:32:00Z", "value": 16093.44 }
            }}}
        })
        .to_string();

        let ev = parse_ws_message(&msg, vid()).unwrap().unwrap();
        assert_eq!(
            ev.battery_level_ts.unwrap().to_rfc3339(),
            "2024-01-15T10:25:00+00:00"
        );
        assert_eq!(
            ev.distance_to_empty_mi_ts.unwrap().to_rfc3339(),
            "2024-01-15T10:26:00+00:00"
        );
        assert_eq!(
            ev.power_state_ts.unwrap().to_rfc3339(),
            "2024-01-15T10:27:00+00:00"
        );
        assert_eq!(
            ev.charger_status_ts.unwrap().to_rfc3339(),
            "2024-01-15T10:28:00+00:00"
        );
        assert_eq!(
            ev.time_to_end_of_charge_min_ts.unwrap().to_rfc3339(),
            "2024-01-15T10:29:00+00:00"
        );
        assert_eq!(
            ev.location_ts.unwrap().to_rfc3339(),
            "2024-01-15T10:30:00+00:00"
        );
        assert_eq!(
            ev.speed_mph_ts.unwrap().to_rfc3339(),
            "2024-01-15T10:31:00+00:00"
        );
        assert_eq!(
            ev.odometer_miles_ts.unwrap().to_rfc3339(),
            "2024-01-15T10:32:00+00:00"
        );
        assert_eq!(ev.ts.to_rfc3339(), "2024-01-15T10:32:00+00:00");
    }

    #[test]
    fn missing_vehicle_state_errors() {
        let msg = serde_json::json!({
            "type": "next",
            "payload": { "data": {} }
        })
        .to_string();
        assert!(matches!(
            parse_ws_message(&msg, vid()),
            Err(ParseError::MissingVehicleState)
        ));
    }

    #[test]
    fn partial_update_leaves_fields_none() {
        let msg = serde_json::json!({
            "type": "next",
            "payload": { "data": { "vehicleState": {
                "batteryLevel": { "timeStamp": "2024-01-15T10:30:00Z", "value": 75.0 }
            }}}
        })
        .to_string();
        let ev = parse_ws_message(&msg, vid()).unwrap().unwrap();
        assert_eq!(ev.battery_level, Some(75.0));
        assert!(ev.latitude.is_none());
        assert!(ev.power_state.is_none());
        assert!(ev.outside_temp_c.is_none());
        assert!(ev.power_kw.is_none());
    }

    /// Rivian sends 6.38 bar, marked valid, when a sensor has no reading.
    /// Dropping it leaves the stored pressure as it was.
    #[test]
    fn drops_the_tire_pressure_placeholder() {
        let msg = serde_json::json!({
            "type": "next",
            "payload": { "data": { "vehicleState": {
                "tirePressureFrontLeft": { "timeStamp": "2024-01-15T10:30:00Z", "value": 6.38 },
                "tirePressureFrontRight": { "timeStamp": "2024-01-15T10:30:00Z", "value": 6.38 },
                "tirePressureRearLeft": { "timeStamp": "2024-01-15T10:30:00Z", "value": 5.5 },
                "tirePressureRearRight": { "timeStamp": "2024-01-15T10:30:00Z", "value": 7.5 },
                "tirePressureStatusValidFrontLeft": { "timeStamp": "2024-01-15T10:30:00Z", "value": "valid" }
            }}}
        })
        .to_string();

        let ev = parse_ws_message(&msg, vid()).unwrap().unwrap();
        assert_eq!(ev.tire_fl_psi, None);
        assert_eq!(ev.tire_fr_psi, None);
        assert_eq!(ev.tire_rr_psi, None);
        assert_eq!(
            ev.tire_rl_psi.map(|v| (v * 10.0).round() / 10.0),
            Some(79.8)
        );
        assert_eq!(ev.tire_fl_valid, Some(true));
    }

    #[test]
    fn parses_extended_metrics_when_present() {
        let msg = serde_json::json!({
            "type": "next",
            "payload": { "data": { "vehicleState": {
                "cabinClimateExteriorTemperature": { "timeStamp": "2024-01-15T10:30:00Z", "value": 4.5 },
                "cabinClimateRunning": { "timeStamp": "2024-01-15T10:30:00Z", "value": true },
                "vehiclePowerOutput": { "timeStamp": "2024-01-15T10:30:00Z", "value": 22.1 },
                "regenerativeBrakingPower": { "timeStamp": "2024-01-15T10:30:00Z", "value": -8.4 },
                "gnssHeading": { "timeStamp": "2024-01-15T10:30:00Z", "value": 182.0 },
                "tirePressureFrontLeft": { "timeStamp": "2024-01-15T10:30:00Z", "value": 2.96 },
                "tirePressureFrontRight": { "timeStamp": "2024-01-15T10:30:00Z", "value": 2.95 },
                "tirePressureRearLeft": { "timeStamp": "2024-01-15T10:30:00Z", "value": 3.02 },
                "tirePressureRearRight": { "timeStamp": "2024-01-15T10:30:00Z", "value": 3.01 },
                "tirePressureStatusFrontLeft": { "timeStamp": "2024-01-15T10:30:00Z", "value": "OK" },
                "doorFrontLeftLocked": { "timeStamp": "2024-01-15T10:30:00Z", "value": "locked" },
                "doorFrontLeftClosed": { "timeStamp": "2024-01-15T10:30:00Z", "value": "closed" },
                "closureFrunkClosed": { "timeStamp": "2024-01-15T10:30:00Z", "value": "open" },
                "otaStatus": { "timeStamp": "2024-01-15T10:30:00Z", "value": "up_to_date" },
                "otaCurrentVersion": { "timeStamp": "2024-01-15T10:30:00Z", "value": "2024.11.02" }
            }}}
        }).to_string();

        let ev = parse_ws_message(&msg, vid()).unwrap().unwrap();
        assert_eq!(ev.outside_temp_c, Some(4.5));
        assert_eq!(ev.hvac_active, Some(true));
        assert_eq!(ev.power_kw, Some(22.1));
        assert_eq!(ev.regen_power_kw, Some(-8.4));
        assert_eq!(ev.heading_deg, Some(182.0));
        assert_eq!(
            ev.tire_fl_psi.map(|v| (v * 10.0).round() / 10.0),
            Some(42.9)
        );
        assert_eq!(
            ev.tire_fr_psi.map(|v| (v * 10.0).round() / 10.0),
            Some(42.8)
        );
        assert_eq!(
            ev.tire_rl_psi.map(|v| (v * 10.0).round() / 10.0),
            Some(43.8)
        );
        assert_eq!(
            ev.tire_rr_psi.map(|v| (v * 10.0).round() / 10.0),
            Some(43.7)
        );
        assert_eq!(ev.tire_fl_status.as_deref(), Some("OK"));
        assert_eq!(ev.door_front_left_locked, Some(true));
        assert_eq!(
            ev.lock_times.unwrap()["door_front_left_locked"].to_rfc3339(),
            "2024-01-15T10:30:00+00:00"
        );
        assert_eq!(ev.door_front_left_closed, Some(true));
        assert_eq!(ev.closure_frunk_closed, Some(false));
        assert_eq!(ev.ota_status.as_deref(), Some("up_to_date"));
        assert_eq!(ev.ota_current_version.as_deref(), Some("2024.11.02"));
    }

    #[test]
    fn parses_heat_and_vent_levels_sent_as_text_or_numbers() {
        let parse = |value: serde_json::Value| {
            let fields: serde_json::Map<_, _> = [
                "steeringWheelHeat",
                "seatFrontLeftHeat",
                "seatFrontRightHeat",
                "seatRearLeftHeat",
                "seatRearRightHeat",
                "seatFrontLeftVent",
                "seatFrontRightVent",
            ]
            .into_iter()
            .map(|field| (field.to_string(), serde_json::json!({ "value": value })))
            .collect();
            let msg = serde_json::json!({
                "type": "next",
                "payload": { "data": { "vehicleState": fields } }
            })
            .to_string();
            let ev = parse_ws_message(&msg, vid()).unwrap().unwrap();
            let levels = [
                ev.steering_wheel_heat,
                ev.seat_fl_heat,
                ev.seat_fr_heat,
                ev.seat_rl_heat,
                ev.seat_rr_heat,
                ev.seat_fl_vent,
                ev.seat_fr_vent,
            ];
            assert!(levels.iter().all(|level| *level == levels[0]), "{levels:?}");
            levels[0]
        };
        for (value, expected) in [
            (serde_json::json!("Off"), Some(0)),
            (serde_json::json!("OFF"), Some(0)),
            (serde_json::json!("Level_1"), Some(1)),
            (serde_json::json!("level_2"), Some(2)),
            (serde_json::json!("LEVEL_3"), Some(3)),
            (serde_json::json!(0), Some(0)),
            (serde_json::json!(2), Some(2)),
            (serde_json::json!("Level_4"), None),
            (serde_json::json!("unavailable"), None),
            (serde_json::json!(null), None),
        ] {
            assert_eq!(parse(value.clone()), expected, "{value}");
        }
    }

    #[test]
    fn parses_current_drive_mode_values() {
        let msg = serde_json::json!({
            "type": "next",
            "payload": { "data": { "vehicleState": {
                "driveMode": { "timeStamp": "2024-01-15T10:30:00Z", "value": "everyday" }
            }}}
        })
        .to_string();

        let ev = parse_ws_message(&msg, vid()).unwrap().unwrap();
        assert_eq!(ev.drive_mode, Some(DriveMode::AllPurpose));
    }

    #[test]
    fn parses_rivian_bearing_as_heading() {
        let msg = serde_json::json!({
            "type": "next",
            "payload": { "data": { "vehicleState": {
                "gnssBearing": { "timeStamp": "2024-01-15T10:30:00Z", "value": 91.0 }
            }}}
        })
        .to_string();

        let ev = parse_ws_message(&msg, vid()).unwrap().unwrap();
        assert_eq!(ev.heading_deg, Some(91.0));
    }

    #[test]
    fn parses_vehicle_mileage_as_miles() {
        let msg = serde_json::json!({
            "type": "next",
            "payload": { "data": { "vehicleState": {
                "vehicleMileage": { "timeStamp": "2024-01-15T10:30:00Z", "value": 16093.44 }
            }}}
        })
        .to_string();

        let ev = parse_ws_message(&msg, vid()).unwrap().unwrap();
        assert_eq!(ev.odometer_miles, Some(10.0));
    }

    #[test]
    fn parses_distance_to_empty_as_miles() {
        let msg = serde_json::json!({
            "type": "next",
            "payload": { "data": { "vehicleState": {
                "distanceToEmpty": { "timeStamp": "2024-01-15T10:30:00Z", "value": 16.09344 }
            }}}
        })
        .to_string();

        let ev = parse_ws_message(&msg, vid()).unwrap().unwrap();
        assert_eq!(ev.distance_to_empty_mi, Some(10.0));
    }

    #[test]
    fn parses_battery_capacity_as_wh() {
        let msg = serde_json::json!({
            "type": "next",
            "payload": { "data": { "vehicleState": {
                "batteryCapacity": { "timeStamp": "2024-01-15T10:30:00Z", "value": 111.2 }
            }}}
        })
        .to_string();

        let ev = parse_ws_message(&msg, vid()).unwrap().unwrap();
        assert_eq!(ev.battery_capacity_wh, Some(111_200.0));
    }

    #[test]
    fn garbage_json_errors() {
        assert!(parse_ws_message("not json at all", vid()).is_err());
    }

    #[test]
    fn empty_object_returns_none() {
        let msg = r#"{"type":"ping"}"#;
        assert!(parse_ws_message(msg, vid()).unwrap().is_none());
    }

    #[test]
    fn parses_charging_session_numbers_and_strings() {
        let msg = serde_json::json!({
        "type": "next",
        "payload": { "data": { "chargingSession": {
            "liveData": {
                "powerKW": "11.5",
                "kilometersChargedPerHour": 68.0,
                "rangeAddedThisSession": "42.25",
                "totalChargedEnergy": 7.5,
                "timeElapsed": "120",
                "timeRemaining": 360,
                "price": "1.25",
                "currency": "USD",
                "isFreeSession": "false",
                "vehicleChargerState": "Charging",
                "startTime": "2026-08-18T12:00:00Z"
            },
            "chartData": [{
                "soc": "55",
                "powerKW": 10,
                "startTime": "2026-08-18T12:00:00Z",
                "endTime": "2026-08-18T12:01:00Z",
                "timeEstimationValidityStatus": "VALID",
                "vehicleChargerState": "Charging"
            }]
        }}}})
        .to_string();
        let event = parse_charging_session_message(&msg).unwrap().unwrap();
        let live = event.live_data.unwrap();
        assert_eq!(live.power_kw, Some(11.5));
        assert_eq!(live.time_remaining_seconds, Some(360.0));
        assert_eq!(live.is_free_session, Some(false));
        assert_eq!(
            live.start_time.unwrap().to_rfc3339(),
            "2026-08-18T12:00:00+00:00"
        );
        assert_eq!(event.chart_data[0].soc, Some(55.0));
        assert_eq!(event.ts.to_rfc3339(), "2026-08-18T12:00:00+00:00");
    }

    #[test]
    fn parses_vehicle_state_envelopes_in_charging_session_values() {
        let msg = serde_json::json!({
        "type": "next",
        "payload": { "data": { "chargingSession": {
            "liveData": {
                "powerKW": { "value": 9.6, "updatedAt": "2026-08-18T12:00:00Z" },
                "totalChargedEnergy": { "value": "12.5" },
                "timeRemaining": { "value": 120 },
                "vehicleChargerState": { "value": "charging_active" },
                "startTime": { "value": "2026-08-18T11:00:00Z" }
            },
            "chartData": [{
                "soc": { "value": 66.0 },
                "powerKW": { "value": 9.5 },
                "startTime": { "value": "2026-08-18T11:59:00Z" }
            }]
        }}}})
        .to_string();
        let event = parse_charging_session_message(&msg).unwrap().unwrap();
        let live = event.live_data.unwrap();
        assert_eq!(live.power_kw, Some(9.6));
        assert_eq!(live.total_charged_energy, Some(12.5));
        assert_eq!(live.time_remaining_seconds, Some(120.0));
        assert_eq!(
            live.vehicle_charger_state.as_deref(),
            Some("charging_active")
        );
        assert_eq!(
            live.start_time.unwrap().to_rfc3339(),
            "2026-08-18T11:00:00+00:00"
        );
        assert_eq!(event.chart_data[0].soc, Some(66.0));
        assert_eq!(event.chart_data[0].power_kw, Some(9.5));
    }

    #[test]
    fn preserves_null_charging_session_and_no_active_object() {
        let null_msg = r#"{"type":"next","payload":{"data":{"chargingSession":null}}}"#;
        let null_event = parse_charging_session_message(null_msg).unwrap().unwrap();
        assert!(null_event.live_data.is_none());
        assert!(null_event.explicit_null);
        assert!(null_event.chart_data.is_empty());

        let empty_msg = r#"{"type":"next","payload":{"data":{"chargingSession":{"liveData":null,"chartData":[]}}}}"#;
        let event = parse_charging_session_message(empty_msg).unwrap().unwrap();
        assert!(event.live_data.is_none());
        assert!(event.live_data_present);
        assert!(!event.explicit_null);
        assert!(event.chart_data.is_empty());

        let chart_only =
            r#"{"type":"next","payload":{"data":{"chargingSession":{"chartData":[]}}}}"#;
        let event = parse_charging_session_message(chart_only).unwrap().unwrap();
        assert!(event.live_data.is_none());
        assert!(!event.live_data_present);
    }

    #[test]
    fn extracts_battery_cell_type_without_telemetry_field() {
        let msg = r#"{"type":"next","payload":{"data":{"vehicleState":{"batteryCellType":{"value":"4680"}}}}}"#;
        assert_eq!(
            parse_battery_cell_type(msg).unwrap().as_deref(),
            Some("4680")
        );
    }

    #[test]
    fn parses_ota_progress_and_git_hashes() {
        let msg = serde_json::json!({
            "type": "next",
            "payload": { "data": { "vehicleState": {
                "otaCurrentVersion": { "timeStamp": "2026-12-01T10:00:00Z", "value": "2026.36.1" },
                "otaAvailableVersion": { "timeStamp": "2026-12-01T10:00:00Z", "value": "2026.40.0" },
                "otaDownloadProgress": { "timeStamp": "2026-12-01T10:00:00Z", "value": 42 },
                "otaInstallProgress": { "timeStamp": "2026-12-01T10:00:00Z", "value": 0 },
                "otaInstallReady": { "timeStamp": "2026-12-01T10:00:00Z", "value": "ota_not_available" },
                "otaInstallDuration": { "timeStamp": "2026-12-01T10:00:00Z", "value": 50 },
                "otaInstallType": { "timeStamp": "2026-12-01T10:00:00Z", "value": "standard" },
                "otaInstallTime": { "timeStamp": "2026-12-01T10:00:00Z", "value": 1790977560 },
                "otaCurrentVersionGitHash": { "timeStamp": "2026-12-01T10:00:00Z", "value": "0A1B2C3D" },
                "otaAvailableVersionGitHash": { "timeStamp": "2026-12-01T10:00:00Z", "value": "9f8e7d6c" }
            }}}
        })
        .to_string();
        let event = parse_ws_message(&msg, vid()).unwrap().unwrap();
        assert_eq!(event.ota_current_version.as_deref(), Some("2026.36.1"));
        assert_eq!(event.ota_available_version.as_deref(), Some("2026.40.0"));
        assert_eq!(event.ota_download_progress, Some(42));
        assert_eq!(event.ota_install_progress, Some(0));
        assert_eq!(
            event.ota_install_ready.as_deref(),
            Some("ota_not_available")
        );
        assert_eq!(event.ota_install_duration_min, Some(50));
        assert_eq!(event.ota_install_type.as_deref(), Some("standard"));
        assert_eq!(event.ota_install_time, Some(1_790_977_560));
        assert_eq!(
            event.ota_current_version_git_hash.as_deref(),
            Some("0a1b2c3d")
        );
        assert_eq!(
            event.ota_available_version_git_hash.as_deref(),
            Some("9f8e7d6c")
        );
    }

    #[test]
    fn accepts_whole_number_floats_for_ota_integers() {
        let msg = serde_json::json!({
            "type": "next",
            "payload": { "data": { "vehicleState": {
                "otaDownloadProgress": { "value": 42.0 },
                "otaInstallProgress": { "value": 42.5 },
                "otaInstallDuration": { "value": 50.0 },
                "otaInstallTime": { "value": 1790977560.0 }
            }}}
        })
        .to_string();
        let event = parse_ws_message(&msg, vid()).unwrap().unwrap();
        assert_eq!(event.ota_download_progress, Some(42));
        assert_eq!(event.ota_install_progress, None);
        assert_eq!(event.ota_install_duration_min, Some(50));
        assert_eq!(event.ota_install_time, Some(1_790_977_560));
    }

    #[test]
    fn a_git_hash_alone_is_not_a_version() {
        // Rivian sends null for unchanged fields, so a re-shipped build can
        // arrive as a hash with no version beside it.
        let msg = serde_json::json!({
            "type": "next",
            "payload": { "data": { "vehicleState": {
                "otaCurrentVersion": null,
                "otaAvailableVersion": null,
                "otaCurrentVersionGitHash": { "value": "0a1b2c3d" },
                "otaAvailableVersionGitHash": { "value": "9f8e7d6c" }
            }}}
        })
        .to_string();
        let event = parse_ws_message(&msg, vid()).unwrap().unwrap();
        assert_eq!(event.ota_current_version, None);
        assert_eq!(event.ota_available_version, None);
        assert_eq!(
            event.ota_current_version_git_hash.as_deref(),
            Some("0a1b2c3d")
        );
        assert_eq!(
            event.ota_available_version_git_hash.as_deref(),
            Some("9f8e7d6c")
        );
    }

    #[test]
    fn drops_out_of_range_ota_progress_and_blank_hashes() {
        let msg = serde_json::json!({
            "type": "next",
            "payload": { "data": { "vehicleState": {
                "otaDownloadProgress": { "value": 101 },
                "otaInstallProgress": { "value": -1 },
                "otaInstallDuration": { "value": -5 },
                "otaInstallReady": { "value": "  " },
                "otaCurrentVersionGitHash": { "value": "" },
                "otaAvailableVersionGitHash": { "value": "0.0.0" }
            }}}
        })
        .to_string();
        let event = parse_ws_message(&msg, vid()).unwrap().unwrap();
        assert_eq!(event.ota_download_progress, None);
        assert_eq!(event.ota_install_progress, None);
        assert_eq!(event.ota_install_duration_min, None);
        assert_eq!(event.ota_install_ready, None);
        assert_eq!(event.ota_current_version_git_hash, None);
        assert_eq!(event.ota_available_version_git_hash, None);
    }

    #[test]
    fn normalizes_only_ota_zero_sentinel() {
        for (value, expected) in [("0.0.0", None), ("2026.08.1", Some("2026.08.1"))] {
            let msg = serde_json::json!({
                "type": "next",
                "payload": { "data": { "vehicleState": {
                    "otaAvailableVersion": { "value": value }
                }}}
            })
            .to_string();
            assert_eq!(
                parse_ws_message(&msg, vid())
                    .unwrap()
                    .unwrap()
                    .ota_available_version
                    .as_deref(),
                expected
            );
        }
    }
}
