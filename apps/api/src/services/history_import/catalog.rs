//! The metrics an import may write, shared by the file format, the Home
//! Assistant mapping and the Settings page.
//!
//! A metric id is always the `timeseries.telemetry` column it writes, so the
//! insert can be built from the catalog alone and never from caller input.

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MetricKind {
    Number,
    Text,
    Boolean,
}

/// How a raw value is turned into the column's canonical form.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Conversion {
    /// Passed through unchanged (percent, minutes, degrees).
    None,
    Distance,
    Altitude,
    Pressure,
    Temperature,
    Energy,
    Speed,
    PowerState,
    ChargerState,
    DriveMode,
    TireStatus,
    /// Free text kept as given (trimmed).
    Text,
    /// A boolean where Home Assistant's `on` means `true`.
    Bool,
    /// A boolean where Home Assistant's `on` means `false` (a door binary
    /// sensor is `on` when open, so `door_*_closed` is its negation).
    BoolInverted,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct MetricGroup {
    pub id: &'static str,
    pub label: &'static str,
    pub description: &'static str,
    pub default_selected: bool,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct MetricDef {
    pub id: &'static str,
    pub label: &'static str,
    pub group: &'static str,
    pub kind: MetricKind,
    /// Canonical unit of the column, `None` for text and booleans.
    pub unit: Option<&'static str>,
    #[serde(skip)]
    pub conversion: Conversion,
    /// Home Assistant Rivian integration entity keys (`unique_id` is
    /// `<vin>-<key>`) that feed this metric, in order of preference.
    pub home_assistant_keys: &'static [&'static str],
    /// Long-term statistics exist for this metric's sensor.
    #[serde(skip)]
    pub statistics: Option<StatisticKind>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StatisticKind {
    /// `state_class: measurement`; the hourly `mean` is used.
    Mean,
    /// `state_class: total_increasing`; Home Assistant compiles only `state`
    /// and `sum` for these, and the hourly `state` (the reading at the end of
    /// the hour) is used.
    State,
}

impl MetricDef {
    pub fn accepted_units(&self) -> &'static [&'static str] {
        match self.conversion {
            Conversion::Distance => &["mi", "km", "m", "ft"],
            Conversion::Altitude => &["m", "ft", "km", "mi"],
            Conversion::Pressure => &["psi", "bar", "kPa", "hPa", "Pa"],
            Conversion::Temperature => &["°C", "°F", "K", "C", "F"],
            Conversion::Energy => &["Wh", "kWh"],
            Conversion::Speed => &["mph", "km/h", "m/s", "kn"],
            Conversion::None => match self.unit {
                Some("%") => &["%"],
                Some("min") => &["min"],
                Some("°") => &["°"],
                Some("deg") => &["deg"],
                _ => &[],
            },
            _ => &[],
        }
    }

    /// The unit Home Assistant is asked to convert statistics into.
    pub fn home_assistant_statistics_unit(&self) -> Option<&'static str> {
        match self.conversion {
            // One request takes one unit for every distance, altitude included.
            Conversion::Distance | Conversion::Altitude => Some("mi"),
            Conversion::Pressure => Some("psi"),
            Conversion::Temperature => Some("°C"),
            Conversion::Energy => Some("Wh"),
            Conversion::Speed => Some("mph"),
            _ => None,
        }
    }
}

pub const GROUPS: &[MetricGroup] = &[
    MetricGroup {
        id: "battery",
        label: "Battery and range",
        description:
            "State of charge, charge limit, capacity, range and time left to the charge limit.",
        default_selected: true,
    },
    MetricGroup {
        id: "odometer",
        label: "Odometer",
        description: "Odometer readings, which also fill the daily distance trend.",
        default_selected: true,
    },
    MetricGroup {
        id: "tires",
        label: "Tires",
        description: "Tire pressures and tire pressure status.",
        default_selected: true,
    },
    MetricGroup {
        id: "climate",
        label: "Climate",
        description:
            "Cabin and set temperature, defrost and pet mode, plus outside temperature from a file.",
        default_selected: true,
    },
    MetricGroup {
        id: "state",
        label: "Vehicle state",
        description: "Power state, charger state, drive mode, gear, 12V battery and charge port.",
        default_selected: false,
    },
    MetricGroup {
        id: "closures",
        label: "Doors, closures and locks",
        description: "Open and locked states of doors, windows and closures.",
        default_selected: false,
    },
    MetricGroup {
        id: "location",
        label: "Location and motion",
        description: "GPS position, altitude, heading and speed. Off by default for privacy.",
        default_selected: false,
    },
];

const fn number(
    id: &'static str,
    label: &'static str,
    group: &'static str,
    unit: &'static str,
    conversion: Conversion,
    keys: &'static [&'static str],
    statistics: Option<StatisticKind>,
) -> MetricDef {
    MetricDef {
        id,
        label,
        group,
        kind: MetricKind::Number,
        unit: Some(unit),
        conversion,
        home_assistant_keys: keys,
        statistics,
    }
}

const fn text(
    id: &'static str,
    label: &'static str,
    group: &'static str,
    conversion: Conversion,
    keys: &'static [&'static str],
) -> MetricDef {
    MetricDef {
        id,
        label,
        group,
        kind: MetricKind::Text,
        unit: None,
        conversion,
        home_assistant_keys: keys,
        statistics: None,
    }
}

const fn boolean(
    id: &'static str,
    label: &'static str,
    group: &'static str,
    conversion: Conversion,
    keys: &'static [&'static str],
) -> MetricDef {
    MetricDef {
        id,
        label,
        group,
        kind: MetricKind::Boolean,
        unit: None,
        conversion,
        home_assistant_keys: keys,
        statistics: None,
    }
}

use Conversion as C;
use StatisticKind::{Mean, State};

#[rustfmt::skip]
pub const METRICS: &[MetricDef] = &[
    // Battery and range
    number("battery_level", "Battery level", "battery", "%", C::None, &["battery_level"], Some(Mean)),
    number("battery_limit", "Charge limit", "battery", "%", C::None, &["battery_limit"], None),
    number("battery_capacity_wh", "Battery capacity", "battery", "Wh", C::Energy, &["battery_capacity"], Some(Mean)),
    number("distance_to_empty_mi", "Estimated range", "battery", "mi", C::Distance, &["distance_to_empty"], Some(Mean)),
    number("time_to_end_of_charge_min", "Time to end of charge", "battery", "min", C::None, &["time_to_end_of_charge"], None),
    // Odometer
    number("odometer_miles", "Odometer", "odometer", "mi", C::Distance, &["vehicle_mileage"], Some(State)),
    // Tires
    number("tire_fl_psi", "Front left tire pressure", "tires", "psi", C::Pressure, &["tire_pressure_front_left"], Some(Mean)),
    number("tire_fr_psi", "Front right tire pressure", "tires", "psi", C::Pressure, &["tire_pressure_front_right"], Some(Mean)),
    number("tire_rl_psi", "Rear left tire pressure", "tires", "psi", C::Pressure, &["tire_pressure_rear_left"], Some(Mean)),
    number("tire_rr_psi", "Rear right tire pressure", "tires", "psi", C::Pressure, &["tire_pressure_rear_right"], Some(Mean)),
    text("tire_fl_status", "Front left tire status", "tires", C::TireStatus, &["tire_pressure_status_front_left"]),
    text("tire_fr_status", "Front right tire status", "tires", C::TireStatus, &["tire_pressure_status_front_right"]),
    text("tire_rl_status", "Rear left tire status", "tires", C::TireStatus, &["tire_pressure_status_rear_left"]),
    text("tire_rr_status", "Rear right tire status", "tires", C::TireStatus, &["tire_pressure_status_rear_right"]),
    boolean("tire_fl_valid", "Front left tire reading valid", "tires", C::BoolInverted, &["tire_pressure_status_valid_front_left"]),
    boolean("tire_fr_valid", "Front right tire reading valid", "tires", C::BoolInverted, &["tire_pressure_status_valid_front_right"]),
    boolean("tire_rl_valid", "Rear left tire reading valid", "tires", C::BoolInverted, &["tire_pressure_status_valid_rear_left"]),
    boolean("tire_rr_valid", "Rear right tire reading valid", "tires", C::BoolInverted, &["tire_pressure_status_valid_rear_right"]),
    // Climate
    number("cabin_temp_c", "Cabin temperature", "climate", "°C", C::Temperature, &["cabin_temperature"], Some(Mean)),
    number("driver_temp_c", "Climate set temperature", "climate", "°C", C::Temperature, &["driver_temperature"], None),
    // No Home Assistant key: the Rivian integration's only outside temperature
    // sensor is a weather lookup (Open-Meteo at the vehicle's rough location),
    // not a vehicle reading, so it never enters vehicle telemetry. Files can
    // still carry `outside_temp_c`.
    number("outside_temp_c", "Outside temperature", "climate", "°C", C::Temperature, &[], None),
    boolean("defrost_active", "Defrost", "climate", C::Bool, &["defrost_defog_status"]),
    boolean("pet_mode_active", "Pet mode", "climate", C::Bool, &["pet_mode_status"]),
    // Vehicle state
    text("power_state", "Power state", "state", C::PowerState, &["power_state"]),
    text("charger_state", "Charger state", "state", C::ChargerState, &["charger_state"]),
    text("drive_mode", "Drive mode", "state", C::DriveMode, &["drive_mode"]),
    text("gear_status", "Gear", "state", C::Text, &["gear_status"]),
    text("twelve_volt_health", "12V battery health", "state", C::Text, &["twelve_volt_battery_health"]),
    boolean("charge_port_open", "Charge port open", "state", C::Bool, &["charge_port"]),
    boolean("alarm_active", "Alarm sounding", "state", C::Bool, &["alarm_sound_status"]),
    // Doors, closures and locks
    boolean("door_front_left_closed", "Front left door closed", "closures", C::BoolInverted, &["door_front_left_closed"]),
    boolean("door_front_right_closed", "Front right door closed", "closures", C::BoolInverted, &["door_front_right_closed"]),
    boolean("door_rear_left_closed", "Rear left door closed", "closures", C::BoolInverted, &["door_rear_left_closed"]),
    boolean("door_rear_right_closed", "Rear right door closed", "closures", C::BoolInverted, &["door_rear_right_closed"]),
    boolean("door_front_left_locked", "Front left door locked", "closures", C::BoolInverted, &["door_front_left_locked"]),
    boolean("door_front_right_locked", "Front right door locked", "closures", C::BoolInverted, &["door_front_right_locked"]),
    boolean("door_rear_left_locked", "Rear left door locked", "closures", C::BoolInverted, &["door_rear_left_locked"]),
    boolean("door_rear_right_locked", "Rear right door locked", "closures", C::BoolInverted, &["door_rear_right_locked"]),
    boolean("window_fl_closed", "Front left window closed", "closures", C::BoolInverted, &["window_front_left_closed"]),
    boolean("window_fr_closed", "Front right window closed", "closures", C::BoolInverted, &["window_front_right_closed"]),
    boolean("window_rl_closed", "Rear left window closed", "closures", C::BoolInverted, &["window_rear_left_closed"]),
    boolean("window_rr_closed", "Rear right window closed", "closures", C::BoolInverted, &["window_rear_right_closed"]),
    boolean("closure_frunk_closed", "Frunk closed", "closures", C::BoolInverted, &["closure_frunk_closed"]),
    boolean("closure_frunk_locked", "Frunk locked", "closures", C::BoolInverted, &["closure_frunk_locked"]),
    boolean("closure_liftgate_closed", "Liftgate closed", "closures", C::BoolInverted, &["closure_liftgate_closed"]),
    boolean("closure_liftgate_locked", "Liftgate locked", "closures", C::BoolInverted, &["closure_liftgate_locked"]),
    boolean("closure_tailgate_closed", "Tailgate closed", "closures", C::BoolInverted, &["closure_tailgate_closed"]),
    boolean("closure_tailgate_locked", "Tailgate locked", "closures", C::BoolInverted, &["closure_tailgate_locked"]),
    boolean("tonneau_closed", "Tonneau closed", "closures", C::BoolInverted, &["closure_tonneau_closed"]),
    boolean("tonneau_locked", "Tonneau locked", "closures", C::BoolInverted, &["closure_tonneau_locked"]),
    boolean("side_bin_left_closed", "Left gear tunnel closed", "closures", C::BoolInverted, &["closure_side_bin_left_closed"]),
    boolean("side_bin_left_locked", "Left gear tunnel locked", "closures", C::BoolInverted, &["closure_side_bin_left_locked"]),
    boolean("side_bin_right_closed", "Right gear tunnel closed", "closures", C::BoolInverted, &["closure_side_bin_right_closed"]),
    boolean("side_bin_right_locked", "Right gear tunnel locked", "closures", C::BoolInverted, &["closure_side_bin_right_locked"]),
    boolean("gear_guard_locked", "Gear Guard cable locked", "closures", C::BoolInverted, &["gear_guard_locked"]),
    // Location and motion. Latitude and longitude come from the location
    // tracker's attributes rather than a sensor key.
    number("latitude", "Latitude", "location", "°", C::None, &[], None),
    number("longitude", "Longitude", "location", "°", C::None, &[], None),
    number("altitude_m", "Altitude", "location", "m", C::Altitude, &["altitude"], Some(Mean)),
    number("heading_deg", "Heading", "location", "°", C::None, &["bearing"], None),
    number("speed_mph", "Speed", "location", "mph", C::Speed, &["speed"], Some(Mean)),
];

/// The location tracker entity key; it feeds `latitude` and `longitude`.
pub const HOME_ASSISTANT_LOCATION_KEY: &str = "location";

pub fn metric(id: &str) -> Option<&'static MetricDef> {
    METRICS.iter().find(|metric| metric.id == id)
}

pub fn metric_for_home_assistant_key(key: &str) -> Option<&'static MetricDef> {
    METRICS
        .iter()
        .find(|metric| metric.home_assistant_keys.contains(&key))
}

pub fn default_metric_ids() -> Vec<&'static str> {
    METRICS
        .iter()
        .filter(|metric| {
            GROUPS
                .iter()
                .any(|group| group.id == metric.group && group.default_selected)
        })
        .map(|metric| metric.id)
        .collect()
}

#[derive(Debug, Serialize)]
pub struct CatalogMetric {
    #[serde(flatten)]
    pub def: MetricDef,
    pub accepted_units: &'static [&'static str],
}

#[derive(Debug, Serialize)]
pub struct Catalog {
    pub format: &'static str,
    pub groups: &'static [MetricGroup],
    pub metrics: Vec<CatalogMetric>,
}

pub const FILE_FORMAT: &str = "riviamigo.history.v1";

pub fn catalog() -> Catalog {
    Catalog {
        format: FILE_FORMAT,
        groups: GROUPS,
        metrics: METRICS
            .iter()
            .map(|def| CatalogMetric {
                def: *def,
                accepted_units: def.accepted_units(),
            })
            .collect(),
    }
}

/// Validate caller-selected metric ids, keeping catalog order and dropping
/// duplicates. An empty selection means the default groups.
pub fn resolve_selection(ids: &[String]) -> Result<Vec<&'static MetricDef>, String> {
    if ids.is_empty() {
        return Ok(default_metric_ids()
            .into_iter()
            .filter_map(metric)
            .collect());
    }
    for id in ids {
        if metric(id).is_none() {
            return Err(format!("unknown metric `{id}`"));
        }
    }
    Ok(METRICS
        .iter()
        .filter(|def| ids.iter().any(|id| id == def.id))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn metric_ids_and_keys_are_unique() {
        let mut ids = HashSet::new();
        let mut keys = HashSet::new();
        for metric in METRICS {
            assert!(ids.insert(metric.id), "duplicate metric {}", metric.id);
            for key in metric.home_assistant_keys {
                assert!(keys.insert(*key), "duplicate key {key}");
            }
            assert!(
                GROUPS.iter().any(|group| group.id == metric.group),
                "{} has an unknown group",
                metric.id
            );
        }
    }

    #[test]
    fn every_metric_is_a_telemetry_column() {
        let schema = include_str!("../../../migrations/0001_initial_schema.sql");
        let start = schema
            .find("CREATE TABLE timeseries.telemetry (")
            .expect("telemetry table");
        let table = &schema[start..start + schema[start..].find(");").unwrap()];
        for metric in METRICS {
            assert!(
                table.contains(&format!("    {} ", metric.id)),
                "{} is not a telemetry column",
                metric.id
            );
        }
    }

    #[test]
    fn the_weather_outside_temperature_is_not_imported_from_home_assistant() {
        assert!(metric_for_home_assistant_key("outside_temperature").is_none());
        assert!(metric("outside_temp_c").is_some());
    }

    #[test]
    fn location_and_closures_are_opt_in() {
        let defaults = default_metric_ids();
        assert!(defaults.contains(&"battery_level"));
        assert!(defaults.contains(&"odometer_miles"));
        assert!(!defaults.contains(&"latitude"));
        assert!(!defaults.contains(&"door_front_left_locked"));
        assert!(!defaults.contains(&"power_state"));
    }

    #[test]
    fn selection_rejects_unknown_ids_and_keeps_catalog_order() {
        assert!(resolve_selection(&["nope".into()]).is_err());
        let picked = resolve_selection(&["odometer_miles".into(), "battery_level".into()]).unwrap();
        let ids: Vec<_> = picked.iter().map(|metric| metric.id).collect();
        assert_eq!(ids, ["battery_level", "odometer_miles"]);
    }
}
