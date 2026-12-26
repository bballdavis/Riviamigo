use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub const PSI_PER_BAR: f64 = 14.503_773_8;

/// Rivian's tire pressure "no reading" value: 6.38 bar (638 kPa, 92.534 psi),
/// the 0xFF placeholder in 2.5 kPa steps. Rivian sends it, marked valid, when
/// a sensor has not reported: every tire jumps to it at once and it stays until
/// the next real reading. It is stored as no reading, never as a pressure.
pub const TIRE_PRESSURE_NO_READING_BAR: f64 = 6.38;

/// How far a value may sit from [`TIRE_PRESSURE_NO_READING_BAR`] and still be
/// the placeholder: about 91.8 to 93.3 psi. Imported history may carry it
/// converted to psi and rounded, to 92.5 or even 93; no real tire is near it.
const TIRE_PRESSURE_NO_READING_TOLERANCE_BAR: f64 = 0.05;

/// A backstop for any other impossible value: 80 psi (5.5 bar). Rivian's
/// placard asks for 48 psi cold and the factory tires are rated to about
/// 50 psi; the highest rating on a tire that fits, an aftermarket load range E
/// light-truck tire, is 80 psi. Such a tire can run in the 60s cold and read
/// about 10% higher hot, so nothing real reaches 80.
pub const MAX_TIRE_PRESSURE_PSI: f64 = 80.0;
pub const MAX_TIRE_PRESSURE_BAR: f64 = MAX_TIRE_PRESSURE_PSI / PSI_PER_BAR;

/// Whether a pressure in bar is Rivian's "no reading" placeholder.
pub fn is_tire_pressure_no_reading_bar(bar: f64) -> bool {
    (bar - TIRE_PRESSURE_NO_READING_BAR).abs() <= TIRE_PRESSURE_NO_READING_TOLERANCE_BAR
}

/// Whether a pressure in psi is Rivian's "no reading" placeholder.
pub fn is_tire_pressure_no_reading_psi(psi: f64) -> bool {
    is_tire_pressure_no_reading_bar(psi / PSI_PER_BAR)
}

/// Raw telemetry event as received from the Rivian WebSocket.
/// All fields are Option because Rivian sends partial updates.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TelemetryEvent {
    pub vehicle_id: Uuid,
    pub ts: DateTime<Utc>,

    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    pub altitude_m: Option<f64>,
    pub speed_mph: Option<f64>,
    pub location_ts: Option<DateTime<Utc>>,
    pub speed_mph_ts: Option<DateTime<Utc>>,

    pub battery_level: Option<f64>,
    pub battery_capacity_wh: Option<f64>,
    pub distance_to_empty_mi: Option<f64>,
    pub battery_limit: Option<f64>,
    pub battery_level_ts: Option<DateTime<Utc>>,
    pub distance_to_empty_mi_ts: Option<DateTime<Utc>>,
    pub battery_limit_ts: Option<DateTime<Utc>>,

    pub power_state: Option<PowerState>,
    pub charger_state: Option<ChargerState>,
    pub charger_status: Option<String>,
    pub time_to_end_of_charge_min: Option<i32>,
    pub power_state_ts: Option<DateTime<Utc>>,
    pub charger_state_ts: Option<DateTime<Utc>>,
    pub charger_status_ts: Option<DateTime<Utc>>,
    pub time_to_end_of_charge_min_ts: Option<DateTime<Utc>>,
    pub drive_mode: Option<DriveMode>,
    /// Whether the cold limits acceleration or regenerative braking. Kept as
    /// a change log (`services::drive_state`), not in telemetry history.
    pub accel_limited_cold: Option<bool>,
    pub accel_limited_cold_ts: Option<DateTime<Utc>>,
    pub regen_limited_cold: Option<bool>,
    pub regen_limited_cold_ts: Option<DateTime<Utc>>,
    pub gear_status: Option<String>,
    /// When the vehicle reported `gear_status`. Kept in memory for trip
    /// fusion ordering; not stored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gear_status_ts: Option<DateTime<Utc>>,

    pub cabin_temp_c: Option<f64>,
    pub driver_temp_c: Option<f64>,
    pub outside_temp_c: Option<f64>,
    pub hvac_active: Option<bool>,

    pub power_kw: Option<f64>,
    pub regen_power_kw: Option<f64>,

    pub heading_deg: Option<f64>,
    pub odometer_miles: Option<f64>,
    pub odometer_miles_ts: Option<DateTime<Utc>>,

    pub tire_fl_psi: Option<f64>,
    pub tire_fr_psi: Option<f64>,
    pub tire_rl_psi: Option<f64>,
    pub tire_rr_psi: Option<f64>,
    pub tire_fl_status: Option<String>,
    pub tire_fr_status: Option<String>,
    pub tire_rl_status: Option<String>,
    pub tire_rr_status: Option<String>,
    pub tire_fl_valid: Option<bool>,
    pub tire_fr_valid: Option<bool>,
    pub tire_rl_valid: Option<bool>,
    pub tire_rr_valid: Option<bool>,

    pub door_front_left_locked: Option<bool>,
    pub door_front_right_locked: Option<bool>,
    pub door_rear_left_locked: Option<bool>,
    pub door_rear_right_locked: Option<bool>,
    pub door_front_left_closed: Option<bool>,
    pub door_front_right_closed: Option<bool>,
    pub door_rear_left_closed: Option<bool>,
    pub door_rear_right_closed: Option<bool>,
    pub closure_frunk_locked: Option<bool>,
    pub closure_frunk_closed: Option<bool>,
    pub closure_liftgate_locked: Option<bool>,
    pub closure_liftgate_closed: Option<bool>,
    pub closure_tailgate_locked: Option<bool>,
    pub closure_tailgate_closed: Option<bool>,

    pub ota_current_version: Option<String>,
    pub ota_available_version: Option<String>,
    pub ota_status: Option<String>,
    pub ota_current_status: Option<String>,
    /// OTA download and install progress, 0-100.
    pub ota_download_progress: Option<i32>,
    pub ota_install_progress: Option<i32>,
    /// Rivian's install readiness, such as `ota_available`.
    pub ota_install_ready: Option<String>,
    pub ota_install_duration_min: Option<i32>,
    pub ota_install_type: Option<String>,
    /// Raw `otaInstallTime`; its meaning is not established.
    pub ota_install_time: Option<i64>,
    pub ota_current_version_git_hash: Option<String>,
    pub ota_available_version_git_hash: Option<String>,

    pub hv_thermal_event: Option<String>,
    pub twelve_volt_health: Option<String>,
    pub is_online: Option<bool>,

    // Extended vehicle state fields (added to WS subscription)
    pub charge_port_open: Option<bool>,
    pub charger_derate_active: Option<bool>,
    pub cabin_precon_status: Option<String>,
    pub cabin_precon_type: Option<String>,
    pub pet_mode_active: Option<bool>,
    pub pet_mode_temp_ok: Option<bool>,
    pub defrost_active: Option<bool>,
    pub steering_wheel_heat: Option<i32>,
    pub seat_fl_heat: Option<i32>,
    pub seat_fr_heat: Option<i32>,
    pub seat_rl_heat: Option<i32>,
    pub seat_rr_heat: Option<i32>,
    pub seat_fl_vent: Option<i32>,
    pub seat_fr_vent: Option<i32>,
    pub tonneau_locked: Option<bool>,
    pub tonneau_closed: Option<bool>,
    pub side_bin_left_locked: Option<bool>,
    pub side_bin_right_locked: Option<bool>,
    pub side_bin_left_closed: Option<bool>,
    pub side_bin_right_closed: Option<bool>,
    pub window_fl_closed: Option<bool>,
    pub window_fr_closed: Option<bool>,
    pub window_rl_closed: Option<bool>,
    pub window_rr_closed: Option<bool>,
    /// The R2 liftgate's drop glass (Parallax closure position 16).
    pub window_rear_closed: Option<bool>,
    pub gear_guard_locked: Option<bool>,
    pub gear_guard_video_status: Option<String>,
    pub wiper_fluid_low: Option<bool>,
    pub brake_fluid_low: Option<bool>,
    pub alarm_active: Option<bool>,
    pub service_mode: Option<bool>,
    /// Closures caught mid-movement in this sample, keyed by their
    /// `*_closed` field. Live-only: the worker turns these into an
    /// opening/closing state for the status stream; they are never stored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub closure_transitions: Option<BTreeMap<String, ClosureTransition>>,
    /// When the vehicle reported each lock, keyed by its `*_locked` field, for
    /// sources that date fields one by one. Only for ordering in the worker;
    /// never stored, published or captured.
    #[serde(skip)]
    pub lock_times: Option<BTreeMap<&'static str, DateTime<Utc>>>,
}

impl TelemetryEvent {
    /// Returns true when any charging telemetry signal identifies an active
    /// session. Rivian can report charger status before power_state changes.
    pub fn is_actively_charging(&self) -> bool {
        matches!(self.power_state, Some(PowerState::Charging))
            || matches!(self.charger_state, Some(ChargerState::Charging))
            || self.charger_status.as_deref() == Some("chrgr_sts_connected_charging")
    }

    pub fn empty(vehicle_id: Uuid, ts: DateTime<Utc>) -> Self {
        Self {
            vehicle_id,
            ts,
            latitude: None,
            longitude: None,
            altitude_m: None,
            speed_mph: None,
            location_ts: None,
            speed_mph_ts: None,
            battery_level: None,
            battery_capacity_wh: None,
            distance_to_empty_mi: None,
            battery_limit: None,
            battery_level_ts: None,
            distance_to_empty_mi_ts: None,
            battery_limit_ts: None,
            power_state: None,
            charger_state: None,
            charger_status: None,
            time_to_end_of_charge_min: None,
            power_state_ts: None,
            charger_state_ts: None,
            charger_status_ts: None,
            time_to_end_of_charge_min_ts: None,
            drive_mode: None,
            accel_limited_cold: None,
            accel_limited_cold_ts: None,
            regen_limited_cold: None,
            regen_limited_cold_ts: None,
            gear_status: None,
            gear_status_ts: None,
            cabin_temp_c: None,
            driver_temp_c: None,
            outside_temp_c: None,
            hvac_active: None,
            power_kw: None,
            regen_power_kw: None,
            heading_deg: None,
            odometer_miles: None,
            odometer_miles_ts: None,
            tire_fl_psi: None,
            tire_fr_psi: None,
            tire_rl_psi: None,
            tire_rr_psi: None,
            tire_fl_status: None,
            tire_fr_status: None,
            tire_rl_status: None,
            tire_rr_status: None,
            tire_fl_valid: None,
            tire_fr_valid: None,
            tire_rl_valid: None,
            tire_rr_valid: None,
            door_front_left_locked: None,
            door_front_right_locked: None,
            door_rear_left_locked: None,
            door_rear_right_locked: None,
            door_front_left_closed: None,
            door_front_right_closed: None,
            door_rear_left_closed: None,
            door_rear_right_closed: None,
            closure_frunk_locked: None,
            closure_frunk_closed: None,
            closure_liftgate_locked: None,
            closure_liftgate_closed: None,
            closure_tailgate_locked: None,
            closure_tailgate_closed: None,
            ota_current_version: None,
            ota_available_version: None,
            ota_status: None,
            ota_current_status: None,
            ota_download_progress: None,
            ota_install_progress: None,
            ota_install_ready: None,
            ota_install_duration_min: None,
            ota_install_type: None,
            ota_install_time: None,
            ota_current_version_git_hash: None,
            ota_available_version_git_hash: None,
            hv_thermal_event: None,
            twelve_volt_health: None,
            is_online: None,
            charge_port_open: None,
            charger_derate_active: None,
            cabin_precon_status: None,
            cabin_precon_type: None,
            pet_mode_active: None,
            pet_mode_temp_ok: None,
            defrost_active: None,
            steering_wheel_heat: None,
            seat_fl_heat: None,
            seat_fr_heat: None,
            seat_rl_heat: None,
            seat_rr_heat: None,
            seat_fl_vent: None,
            seat_fr_vent: None,
            tonneau_locked: None,
            tonneau_closed: None,
            side_bin_left_locked: None,
            side_bin_right_locked: None,
            side_bin_left_closed: None,
            side_bin_right_closed: None,
            window_fl_closed: None,
            window_fr_closed: None,
            window_rl_closed: None,
            window_rr_closed: None,
            window_rear_closed: None,
            gear_guard_locked: None,
            gear_guard_video_status: None,
            wiper_fluid_low: None,
            brake_fluid_low: None,
            alarm_active: None,
            service_mode: None,
            closure_transitions: None,
            lock_times: None,
        }
    }
}

/// Rivian's transitional closure statuses (app enum 3, 4 and 5).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ClosureTransition {
    /// Neither latched nor at rest; the direction comes from the last
    /// settled state.
    Ajar,
    Opening,
    Closing,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, sqlx::Type)]
#[sqlx(type_name = "text")]
#[serde(rename_all = "lowercase")]
pub enum PowerState {
    Sleep,
    /// Reported by the vehicle; never inferred from silence.
    Standby,
    Ready,
    Go,
    Drive,
    Charging,
    Unknown,
}

impl std::str::FromStr for PowerState {
    type Err = ();
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Ok(match s.to_lowercase().as_str() {
            "sleep" => PowerState::Sleep,
            "standby" => PowerState::Standby,
            "ready" => PowerState::Ready,
            "go" => PowerState::Go,
            "drive" => PowerState::Drive,
            "charging" => PowerState::Charging,
            _ => PowerState::Unknown,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, sqlx::Type)]
#[sqlx(type_name = "text")]
#[serde(rename_all = "lowercase")]
pub enum ChargerState {
    Disconnected,
    Connected,
    Charging,
    Done,
    Unknown,
}

impl std::str::FromStr for ChargerState {
    type Err = ();
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Ok(match s.to_lowercase().as_str() {
            "disconnected" => ChargerState::Disconnected,
            "connected" => ChargerState::Connected,
            "charging_active" | "charging" => ChargerState::Charging,
            "charging_done" | "done" => ChargerState::Done,
            _ => ChargerState::Unknown,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::{
        is_tire_pressure_no_reading_bar, is_tire_pressure_no_reading_psi, ChargerState, PowerState,
        TelemetryEvent,
    };
    use chrono::Utc;
    use uuid::Uuid;

    #[test]
    fn only_the_placeholder_is_no_reading() {
        for psi in [92.534, 92.5, 92.0, 93.0] {
            assert!(is_tire_pressure_no_reading_psi(psi), "{psi} psi");
        }
        assert!(is_tire_pressure_no_reading_bar(6.38));
        for psi in [0.0, 35.0, 44.0, 50.8, 80.0, 90.0, 95.0] {
            assert!(!is_tire_pressure_no_reading_psi(psi), "{psi} psi");
        }
    }

    #[test]
    fn charging_predicate_accepts_each_live_signal() {
        let vehicle_id = Uuid::new_v4();
        let ts = Utc::now();

        let mut event = TelemetryEvent::empty(vehicle_id, ts);
        event.power_state = Some(PowerState::Charging);
        assert!(event.is_actively_charging());

        let mut event = TelemetryEvent::empty(vehicle_id, ts);
        event.charger_state = Some(ChargerState::Charging);
        assert!(event.is_actively_charging());

        let mut event = TelemetryEvent::empty(vehicle_id, ts);
        event.charger_status = Some("chrgr_sts_connected_charging".to_string());
        assert!(event.is_actively_charging());
    }

    #[test]
    fn charging_predicate_rejects_disconnected_status() {
        let mut event = TelemetryEvent::empty(Uuid::new_v4(), Utc::now());
        event.charger_status = Some("chrgr_sts_not_connected".to_string());
        event.charger_state = Some(ChargerState::Disconnected);
        assert!(!event.is_actively_charging());
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, sqlx::Type)]
#[sqlx(type_name = "text")]
#[serde(rename_all = "snake_case")]
pub enum DriveMode {
    Sport,
    AllPurpose,
    Conserve,
    Snow,
    AllTerrain,
    SoftSand,
    RockCrawl,
    Rally,
    Drift,
    Towing,
    Unknown,
}

impl DriveMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            DriveMode::Sport => "sport",
            DriveMode::AllPurpose => "all_purpose",
            DriveMode::Conserve => "conserve",
            DriveMode::Snow => "snow",
            DriveMode::AllTerrain => "all_terrain",
            DriveMode::SoftSand => "soft_sand",
            DriveMode::RockCrawl => "rock_crawl",
            DriveMode::Rally => "rally",
            DriveMode::Drift => "drift",
            DriveMode::Towing => "towing",
            DriveMode::Unknown => "unknown",
        }
    }
}

impl std::str::FromStr for DriveMode {
    type Err = ();
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Ok(match s.to_lowercase().as_str() {
            "sport" | "sport_launch" => DriveMode::Sport,
            "all_purpose" | "everyday" | "normal" => DriveMode::AllPurpose,
            "conserve" | "distance" => DriveMode::Conserve,
            "snow" | "winter" | "off_road_snow_ice" => DriveMode::Snow,
            "all_terrain" | "off_road" | "off_road_auto" => DriveMode::AllTerrain,
            "soft_sand" | "off_road_sand" => DriveMode::SoftSand,
            "rock_crawl" | "off_road_rocks" => DriveMode::RockCrawl,
            "rally" | "off_road_sport_auto" => DriveMode::Rally,
            "drift" | "off_road_sport_drift" => DriveMode::Drift,
            "tow" | "towing" => DriveMode::Towing,
            _ => DriveMode::Unknown,
        })
    }
}
