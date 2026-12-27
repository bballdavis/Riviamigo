//! Turn a raw value and its unit into the canonical value of a telemetry
//! column, the same way native ingestion stores it.

use crate::models::telemetry::{
    is_tire_pressure_no_reading_psi, ChargerState, DriveMode, PowerState, MAX_TIRE_PRESSURE_PSI,
};

use super::catalog::{Conversion, MetricDef, MetricKind};

/// A canonical column value.
#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Number(f64),
    Text(String),
    Bool(bool),
}

/// A raw input value, before conversion.
#[derive(Debug, Clone, PartialEq)]
pub enum Raw<'a> {
    Number(f64),
    Text(&'a str),
    Bool(bool),
}

/// States Home Assistant records when a sensor has no value. They are skipped,
/// not rejected.
pub fn is_missing_state(value: &str) -> bool {
    matches!(
        value.trim().to_ascii_lowercase().as_str(),
        "" | "unknown" | "unavailable" | "none" | "null" | "nan"
    )
}

/// Normalize one value. `Ok(None)` means the value is a known "no reading"
/// marker and should be skipped silently; `Err` explains a rejected value.
pub fn normalize(
    metric: &MetricDef,
    raw: Raw<'_>,
    unit: Option<&str>,
) -> Result<Option<Value>, String> {
    if let Raw::Text(text) = raw {
        if is_missing_state(text) {
            return Ok(None);
        }
    }
    match metric.kind {
        MetricKind::Number => {
            normalize_number(metric, raw, unit).map(|value| value.map(Value::Number))
        }
        MetricKind::Boolean => normalize_bool(metric, raw).map(|value| Some(Value::Bool(value))),
        MetricKind::Text => normalize_text(metric, raw).map(|value| Some(Value::Text(value))),
    }
}

fn normalize_number(
    metric: &MetricDef,
    raw: Raw<'_>,
    unit: Option<&str>,
) -> Result<Option<f64>, String> {
    let number = match raw {
        Raw::Number(number) => number,
        Raw::Text(text) => text
            .trim()
            .parse::<f64>()
            .map_err(|_| format!("`{}` needs a number", metric.id))?,
        Raw::Bool(_) => return Err(format!("`{}` needs a number", metric.id)),
    };
    if !number.is_finite() {
        return Err(format!("`{}` needs a finite number", metric.id));
    }
    let converted = convert_unit(metric, number, unit)?;
    if is_tire_pressure(metric.id) && is_tire_pressure_no_reading_psi(converted) {
        // Rivian's "no reading" placeholder, kept as no reading like an
        // `unavailable` state rather than refused as a bad value.
        return Ok(None);
    }
    if !plausible(metric.id, converted) {
        return Err(format!("`{}` value {converted} is out of range", metric.id));
    }
    Ok(Some(converted))
}

fn unit_key(unit: &str) -> String {
    unit.trim().replace('º', "°").to_ascii_lowercase()
}

/// Convert `value` given in `unit` to the metric's canonical unit. A missing
/// unit means the value is already canonical.
pub fn convert_unit(metric: &MetricDef, value: f64, unit: Option<&str>) -> Result<f64, String> {
    let Some(unit) = unit.filter(|unit| !unit.trim().is_empty()) else {
        return Ok(value);
    };
    let key = unit_key(unit);
    let unsupported = || format!("unit `{unit}` is not supported for `{}`", metric.id);
    let converted = match metric.conversion {
        Conversion::Distance => match key.as_str() {
            "mi" => value,
            "km" => value / 1.609_344,
            "m" => value / 1_609.344,
            "ft" => value / 5_280.0,
            _ => return Err(unsupported()),
        },
        Conversion::Altitude => match key.as_str() {
            "m" => value,
            "ft" => value * 0.304_8,
            "km" => value * 1_000.0,
            "mi" => value * 1_609.344,
            _ => return Err(unsupported()),
        },
        Conversion::Pressure => match key.as_str() {
            "psi" => value,
            "bar" => value * 14.503_773_773_020_923,
            "kpa" => value * 0.145_037_737_730_209_23,
            "hpa" => value * 0.014_503_773_773_020_923,
            "pa" => value * 0.000_145_037_737_730_209_23,
            _ => return Err(unsupported()),
        },
        Conversion::Temperature => match key.as_str() {
            "°c" | "c" | "celsius" => value,
            "°f" | "f" | "fahrenheit" => (value - 32.0) * 5.0 / 9.0,
            "k" | "kelvin" => value - 273.15,
            _ => return Err(unsupported()),
        },
        Conversion::Energy => match key.as_str() {
            "wh" => value,
            "kwh" => value * 1_000.0,
            _ => return Err(unsupported()),
        },
        Conversion::Speed => match key.as_str() {
            "mph" | "mi/h" => value,
            "km/h" | "kph" => value / 1.609_344,
            "m/s" => value * 2.236_936_292_054_402,
            "kn" | "kt" => value * 1.150_779_448_023_543,
            _ => return Err(unsupported()),
        },
        _ => {
            let accepted = metric.accepted_units();
            if accepted.is_empty() || accepted.iter().any(|a| unit_key(a) == key) {
                value
            } else {
                return Err(unsupported());
            }
        }
    };
    Ok(converted)
}

fn is_tire_pressure(metric: &str) -> bool {
    matches!(
        metric,
        "tire_fl_psi" | "tire_fr_psi" | "tire_rl_psi" | "tire_rr_psi"
    )
}

/// Reject values no Rivian can report, so a wrong unit or a broken export does
/// not draw a spike across every chart.
fn plausible(metric: &str, value: f64) -> bool {
    match metric {
        "battery_level" | "battery_limit" => (0.0..=100.0).contains(&value),
        "battery_capacity_wh" => (1_000.0..=250_000.0).contains(&value),
        "distance_to_empty_mi" => (0.0..=1_000.0).contains(&value),
        "time_to_end_of_charge_min" => (0.0..=10_000.0).contains(&value),
        "odometer_miles" => (0.0..=2_000_000.0).contains(&value),
        metric if is_tire_pressure(metric) => (0.0..=MAX_TIRE_PRESSURE_PSI).contains(&value),
        "cabin_temp_c" | "driver_temp_c" | "outside_temp_c" => (-80.0..=100.0).contains(&value),
        "latitude" => (-90.0..=90.0).contains(&value),
        "longitude" => (-180.0..=180.0).contains(&value),
        "heading_deg" => (0.0..=360.0).contains(&value),
        "altitude_m" => (-1_000.0..=10_000.0).contains(&value),
        "speed_mph" => (0.0..=200.0).contains(&value),
        _ => true,
    }
}

fn normalize_bool(metric: &MetricDef, raw: Raw<'_>) -> Result<bool, String> {
    // In a file, a boolean is the column's own meaning. From Home Assistant it
    // is the binary sensor's state, which `normalize_home_assistant` inverts
    // where needed before calling here.
    let value = match raw {
        Raw::Bool(value) => value,
        Raw::Number(0.0) => false,
        Raw::Number(1.0) => true,
        Raw::Text(text) => match text.trim().to_ascii_lowercase().as_str() {
            "true" | "1" | "yes" => true,
            "false" | "0" | "no" => false,
            _ => return Err(format!("`{}` needs true or false", metric.id)),
        },
        Raw::Number(_) => return Err(format!("`{}` needs true or false", metric.id)),
    };
    Ok(value)
}

fn normalize_text(metric: &MetricDef, raw: Raw<'_>) -> Result<String, String> {
    let text = match raw {
        Raw::Text(text) => text.trim(),
        _ => return Err(format!("`{}` needs text", metric.id)),
    };
    if text.len() > 64 {
        return Err(format!("`{}` text is too long", metric.id));
    }
    let lowered = text.to_ascii_lowercase();
    Ok(match metric.conversion {
        Conversion::PowerState => {
            let state: PowerState = lowered.parse().map_err(|_| unknown(metric))?;
            format!("{state:?}").to_lowercase()
        }
        Conversion::ChargerState => {
            let state: ChargerState = lowered.parse().map_err(|_| unknown(metric))?;
            format!("{state:?}").to_lowercase()
        }
        Conversion::DriveMode => {
            let mode: DriveMode = lowered.parse().map_err(|_| unknown(metric))?;
            mode.as_str().to_string()
        }
        Conversion::TireStatus => {
            if lowered == "ok" {
                "OK".to_string()
            } else {
                lowered
            }
        }
        _ => text.to_string(),
    })
}

fn unknown(metric: &MetricDef) -> String {
    format!("`{}` has an unrecognized value", metric.id)
}

/// Normalize a Home Assistant state. Binary sensors report `on`/`off`, and for
/// inverted metrics `on` means the column is `false`.
pub fn normalize_home_assistant(
    metric: &MetricDef,
    state: &str,
    unit: Option<&str>,
) -> Result<Option<Value>, String> {
    if is_missing_state(state) {
        return Ok(None);
    }
    if metric.kind == MetricKind::Boolean {
        let on = match state.trim().to_ascii_lowercase().as_str() {
            "on" | "true" => true,
            "off" | "false" => false,
            _ => return Err(format!("`{}` has an unrecognized state", metric.id)),
        };
        let value = if metric.conversion == Conversion::BoolInverted {
            !on
        } else {
            on
        };
        return Ok(Some(Value::Bool(value)));
    }
    normalize(metric, Raw::Text(state), unit)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::history_import::catalog::metric;

    fn m(id: &str) -> &'static MetricDef {
        metric(id).unwrap()
    }

    fn num(value: Result<Option<Value>, String>) -> f64 {
        match value.unwrap().unwrap() {
            Value::Number(number) => number,
            other => panic!("not a number: {other:?}"),
        }
    }

    #[test]
    fn converts_home_assistant_units_to_canonical_columns() {
        let odo = num(normalize(
            m("odometer_miles"),
            Raw::Text("16093.44"),
            Some("km"),
        ));
        assert!((odo - 10_000.0).abs() < 1e-6);
        let tire = num(normalize(m("tire_fl_psi"), Raw::Number(2.9), Some("bar")));
        assert!((tire - 42.06).abs() < 0.01);
        let temp = num(normalize(m("cabin_temp_c"), Raw::Text("68"), Some("°F")));
        assert!((temp - 20.0).abs() < 1e-9);
        let cap = num(normalize(
            m("battery_capacity_wh"),
            Raw::Number(135.0),
            Some("kWh"),
        ));
        assert_eq!(cap, 135_000.0);
        let speed = num(normalize(m("speed_mph"), Raw::Number(10.0), Some("m/s")));
        assert!((speed - 22.369).abs() < 0.001);
        assert_eq!(
            num(normalize(m("battery_level"), Raw::Text("80"), Some("%"))),
            80.0
        );
        assert_eq!(
            num(normalize(m("battery_level"), Raw::Text("80"), None)),
            80.0
        );
    }

    #[test]
    fn rejects_wrong_units_and_implausible_values() {
        assert!(normalize(m("tire_fl_psi"), Raw::Number(40.0), Some("km")).is_err());
        assert!(normalize(m("battery_level"), Raw::Number(180.0), None).is_err());
        assert!(normalize(m("battery_level"), Raw::Text("abc"), None).is_err());
        assert!(normalize(m("battery_level"), Raw::Number(f64::NAN), None).is_err());
    }

    /// Rivian's "no reading" placeholder, 638 kPa, arrives as 92.534 psi or
    /// rounded. It is no reading, not a refused value.
    #[test]
    fn the_tire_pressure_placeholder_is_no_reading() {
        for (value, unit) in [
            (92.534, "psi"),
            (92.5, "psi"),
            (93.0, "psi"),
            (638.0, "kPa"),
            (6.38, "bar"),
        ] {
            assert_eq!(
                normalize(m("tire_fl_psi"), Raw::Number(value), Some(unit)),
                Ok(None),
                "{value} {unit}"
            );
        }
        let high = num(normalize(m("tire_rl_psi"), Raw::Number(80.0), Some("psi")));
        assert_eq!(high, 80.0);
        // Anything else no tire can hold is still refused.
        assert!(normalize(m("tire_fr_psi"), Raw::Number(85.0), Some("psi")).is_err());
        assert!(normalize(m("tire_fr_psi"), Raw::Number(120.0), Some("psi")).is_err());
    }

    #[test]
    fn skips_missing_states() {
        assert_eq!(
            normalize(m("battery_level"), Raw::Text("unavailable"), None),
            Ok(None)
        );
        assert_eq!(
            normalize_home_assistant(m("door_front_left_closed"), "unknown", None),
            Ok(None)
        );
    }

    #[test]
    fn normalizes_text_like_native_ingestion() {
        let text =
            |id: &str, raw: &str| match normalize(m(id), Raw::Text(raw), None).unwrap().unwrap() {
                Value::Text(text) => text,
                other => panic!("{other:?}"),
            };
        assert_eq!(text("power_state", "Go"), "go");
        assert_eq!(text("charger_state", "charging_active"), "charging");
        assert_eq!(
            text("drive_mode", "everyday"),
            DriveMode::AllPurpose.as_str()
        );
        assert_eq!(text("tire_fl_status", "ok"), "OK");
        assert_eq!(text("tire_fl_status", "warning_soft"), "warning_soft");
    }

    #[test]
    fn inverts_home_assistant_binary_sensors_where_needed() {
        let closed = normalize_home_assistant(m("door_front_left_closed"), "on", None).unwrap();
        assert_eq!(closed, Some(Value::Bool(false)));
        let locked = normalize_home_assistant(m("door_front_left_locked"), "off", None).unwrap();
        assert_eq!(locked, Some(Value::Bool(true)));
        let valid = normalize_home_assistant(m("tire_fl_valid"), "on", None).unwrap();
        assert_eq!(valid, Some(Value::Bool(false)));
        let port = normalize_home_assistant(m("charge_port_open"), "on", None).unwrap();
        assert_eq!(port, Some(Value::Bool(true)));
    }

    #[test]
    fn file_booleans_use_the_column_meaning() {
        let closed = normalize(m("door_front_left_closed"), Raw::Text("true"), None).unwrap();
        assert_eq!(closed, Some(Value::Bool(true)));
        assert!(normalize(m("door_front_left_closed"), Raw::Text("maybe"), None).is_err());
    }

    #[test]
    fn altitude_is_converted_to_meters() {
        for (value, unit) in [
            (1280.0, "m"),
            (4_199.475, "ft"),
            (1.28, "km"),
            (0.795_355, "mi"),
        ] {
            let meters = convert_unit(m("altitude_m"), value, Some(unit)).unwrap();
            assert!((meters - 1280.0).abs() < 0.01, "{unit}: {meters}");
        }
        assert!(convert_unit(m("altitude_m"), 1.0, Some("psi")).is_err());
    }
}
