//! Turn Home Assistant long-term statistics into normalized samples.

use std::collections::HashMap;

use chrono::{DateTime, Duration, Utc};
use serde_json::{Map, Value};

use super::discovery::DiscoveredEntity;
use super::history::{parse_time, Parsed};
use crate::services::history_import::catalog::{MetricDef, StatisticKind};
use crate::services::history_import::normalize::{normalize, Raw};
use crate::services::history_import::rows::Sample;

/// Statistic ids worth asking for: selected numeric metrics with long-term
/// statistics, by entity, with the metric they feed.
pub fn statistic_targets(
    entities: &[&DiscoveredEntity],
    selected: &[&'static MetricDef],
) -> Vec<(String, &'static MetricDef)> {
    let mut found = Vec::new();
    for entity in entities.iter().filter(|entity| entity.has_statistics) {
        for id in &entity.metrics {
            if let Some(metric) = selected.iter().copied().find(|metric| metric.id == *id) {
                if metric.statistics.is_some() {
                    found.push((entity.entity_id.clone(), metric));
                }
            }
        }
    }
    found
}

/// The `units` argument of `recorder/statistics_during_period`, so Home
/// Assistant converts statistics into the column's unit.
pub fn statistics_units(targets: &[(String, &'static MetricDef)]) -> Map<String, Value> {
    let mut units = Map::new();
    for (_, metric) in targets {
        let class = match metric.home_assistant_statistics_unit() {
            Some("mi") => "distance",
            Some("psi") => "pressure",
            Some("°C") => "temperature",
            Some("Wh") => "energy",
            Some("mph") => "speed",
            _ => continue,
        };
        if let Some(unit) = metric.home_assistant_statistics_unit() {
            units.insert(class.into(), Value::String(unit.into()));
        }
    }
    units
}

/// Parse a `recorder/statistics_during_period` result. Each row covers one
/// hour from `start` (epoch milliseconds). Measurement sensors carry `mean`,
/// placed mid-hour. An hour whose `min` or `max` is a "no reading"
/// placeholder, such as Rivian's 92.5 psi tire value, has no reading: the
/// placeholder skews the mean even when it lasted only part of the hour. An
/// hour whose `min` or `max` no Rivian can report is refused. `total_increasing` sensors (the odometer) carry no mean,
/// min or max, only `state` and `sum`; `state` is the reading at the end of the
/// hour and is placed there. Nothing at or after `cutoff[metric]` (where raw
/// history takes over) is kept.
pub fn parse_statistics(
    result: &Value,
    targets: &[(String, &'static MetricDef)],
    cutoff: &HashMap<&'static str, DateTime<Utc>>,
) -> Parsed {
    let mut parsed = Parsed::default();
    let Some(by_id) = result.as_object() else {
        return parsed;
    };
    for (statistic_id, metric) in targets {
        let Some(rows) = by_id.get(statistic_id).and_then(Value::as_array) else {
            continue;
        };
        let (field, offset) = match metric.statistics {
            Some(StatisticKind::Mean) => ("mean", Duration::minutes(30)),
            Some(StatisticKind::State) => ("state", Duration::minutes(59)),
            None => continue,
        };
        let unit = metric.home_assistant_statistics_unit().or(metric.unit);
        for row in rows {
            let Some(start) = parse_time(row.get("start")) else {
                parsed.rejected += 1;
                continue;
            };
            let ts = start + offset;
            if cutoff.get(metric.id).is_some_and(|cutoff| ts >= *cutoff) {
                continue;
            }
            let Some(number) = row.get(field).and_then(Value::as_f64) else {
                continue;
            };
            if field == "mean" {
                match extremes(metric, row, unit) {
                    Extremes::Readings => {}
                    // The hour's mean averages the placeholder in, so the
                    // hour has no reading.
                    Extremes::NoReading => continue,
                    Extremes::Impossible => {
                        parsed.rejected += 1;
                        continue;
                    }
                }
            }
            match normalize(metric, Raw::Number(number), unit) {
                Ok(Some(value)) => parsed.samples.push(Sample {
                    ts,
                    metric: metric.id,
                    value,
                }),
                Ok(None) => {}
                Err(_) => parsed.rejected += 1,
            }
        }
    }
    parsed.samples.sort_by_key(|sample| sample.ts);
    parsed
}

/// What an hour's `min` and `max`, where Home Assistant compiled them, say
/// about its mean.
enum Extremes {
    /// Both are readings the metric can take, so the mean is one too.
    Readings,
    /// One is a "no reading" placeholder, such as Rivian's 92.5 psi tire
    /// value, that the mean averaged in.
    NoReading,
    /// One is a value no Rivian can report.
    Impossible,
}

fn extremes(metric: &MetricDef, row: &Value, unit: Option<&str>) -> Extremes {
    let mut found = Extremes::Readings;
    for field in ["min", "max"] {
        let Some(number) = row.get(field).and_then(Value::as_f64) else {
            continue;
        };
        match normalize(metric, Raw::Number(number), unit) {
            Ok(Some(_)) => {}
            Ok(None) => found = Extremes::NoReading,
            Err(_) => return Extremes::Impossible,
        }
    }
    found
}

/// The `types` argument of `recorder/statistics_during_period`: `mean` for
/// measurement sensors, with `min` and `max` to check it, and `state` for
/// `total_increasing` ones. Home Assistant only compiles `mean`, `min` and
/// `max` for measurements and `state` and `sum` for totals, so asking a total
/// for `max` returns nulls.
pub fn statistics_types() -> Vec<Value> {
    vec![
        Value::from("mean"),
        Value::from("min"),
        Value::from("max"),
        Value::from("state"),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::history_import::normalize::Value as V;
    use serde_json::json;

    fn entity(
        entity_id: &str,
        metrics: Vec<&'static str>,
        unit: Option<&str>,
        stats: bool,
    ) -> DiscoveredEntity {
        DiscoveredEntity {
            entity_id: entity_id.into(),
            key: String::new(),
            metrics,
            name: None,
            unit: unit.map(str::to_string),
            has_statistics: stats,
            disabled: false,
        }
    }

    fn all_metrics() -> Vec<&'static MetricDef> {
        crate::services::history_import::catalog::METRICS
            .iter()
            .collect()
    }

    /// The shape `recorder/statistics_during_period` answers with for
    /// `types: ["mean", "state"]` and `period: "hour"` (Home Assistant
    /// `recorder/statistics.py`, `_sorted_statistics_to_dict`): epoch
    /// millisecond `start` and `end`, every requested column present, null
    /// where the statistic does not compile it. The odometer is
    /// `total_increasing`, so it has `state` and no `mean`; the battery is a
    /// measurement, so it has `mean` and no `state`.
    #[test]
    fn statistics_use_mean_for_measurements_and_state_for_totals() {
        let odo = entity("sensor.odo", vec!["odometer_miles"], Some("mi"), true);
        let battery = entity("sensor.battery", vec!["battery_level"], Some("%"), true);
        let limit = entity("sensor.limit", vec!["battery_limit"], Some("%"), true);
        let selected = all_metrics();
        let targets = statistic_targets(&[&odo, &battery, &limit], &selected);
        // The charge limit has no statistics kind and is not asked for.
        assert_eq!(targets.len(), 2);
        let units = statistics_units(&targets);
        assert_eq!(units.get("distance"), Some(&json!("mi")));
        assert_eq!(
            statistics_types(),
            vec![json!("mean"), json!("min"), json!("max"), json!("state")]
        );
        let hour = 1_709_280_000_000_i64; // 2024-03-01T08:00:00Z
        let result = json!({
            "sensor.odo": [
                {"start": hour, "end": hour + 3_600_000, "mean": null, "mean_weight": null, "state": 12000.4},
                {"start": hour + 3_600_000, "end": hour + 7_200_000, "mean": null, "mean_weight": null, "state": 12003.1}
            ],
            "sensor.battery": [
                {"start": hour, "end": hour + 3_600_000, "mean": 80.0, "mean_weight": null, "state": null},
                {"start": hour + 3_600_000, "end": hour + 7_200_000, "mean": 79.0, "mean_weight": null, "state": null}
            ]
        });
        let mut cutoff = HashMap::new();
        cutoff.insert("battery_level", "2024-03-01T09:00:00Z".parse().unwrap());
        let parsed = parse_statistics(&result, &targets, &cutoff);
        assert_eq!(parsed.rejected, 0);
        let odometer: Vec<_> = parsed
            .samples
            .iter()
            .filter(|s| s.metric == "odometer_miles")
            .map(|s| (s.ts.to_rfc3339(), s.value.clone()))
            .collect();
        assert_eq!(
            odometer,
            vec![
                ("2024-03-01T08:59:00+00:00".into(), V::Number(12000.4)),
                ("2024-03-01T09:59:00+00:00".into(), V::Number(12003.1)),
            ]
        );
        let battery: Vec<_> = parsed
            .samples
            .iter()
            .filter(|s| s.metric == "battery_level")
            .collect();
        assert_eq!(battery.len(), 1);
        assert_eq!(battery[0].ts.to_rfc3339(), "2024-03-01T08:30:00+00:00");
    }

    /// Home Assistant converts every distance in one request to one unit, so
    /// altitude comes back in miles whether or not the odometer is asked for.
    #[test]
    fn altitude_statistics_are_asked_for_in_miles_and_stored_in_meters() {
        let altitude = entity("sensor.altitude", vec!["altitude_m"], Some("ft"), true);
        let odo = entity("sensor.odo", vec!["odometer_miles"], Some("mi"), true);
        let selected = all_metrics();
        let hour = 1_709_280_000_000_i64;
        let result = json!({
            "sensor.altitude": [{"start": hour, "mean": 0.8, "min": 0.79, "max": 0.81}]
        });
        for entities in [vec![&altitude], vec![&altitude, &odo]] {
            let targets = statistic_targets(&entities, &selected);
            assert_eq!(
                statistics_units(&targets).get("distance"),
                Some(&json!("mi"))
            );
            let parsed = parse_statistics(&result, &targets, &HashMap::new());
            let [sample] = parsed.samples.as_slice() else {
                panic!("one altitude expected");
            };
            let V::Number(meters) = sample.value else {
                panic!("a number expected");
            };
            assert!((meters - 1_287.475).abs() < 0.01, "{meters}");
        }
    }

    /// Rivian's 638 kPa "no reading" placeholder arrives as 92.534 psi. An
    /// hour where it lasted the whole hour is caught by its mean; one where it
    /// lasted part of the hour by its `max`, though the mean looks real. Both
    /// have no reading; only an impossible value counts as refused.
    #[test]
    fn hours_holding_the_tire_placeholder_have_no_reading() {
        let tire = entity("sensor.tire_fl", vec!["tire_fl_psi"], Some("psi"), true);
        let selected = all_metrics();
        let targets = statistic_targets(&[&tire], &selected);
        let hour = 1_709_280_000_000_i64; // 2024-03-01T08:00:00Z
        let step = 3_600_000_i64;
        let result = json!({
            "sensor.tire_fl": [
                {"start": hour, "mean": 43.1, "min": 42.9, "max": 43.4, "state": null},
                {"start": hour + step, "mean": 61.0, "min": 43.0, "max": 92.534, "state": null},
                {"start": hour + 2 * step, "mean": 92.534, "min": 92.534, "max": 92.534, "state": null},
                {"start": hour + 3 * step, "mean": 43.0, "min": null, "max": null, "state": null},
                {"start": hour + 4 * step, "mean": 50.0, "min": 43.0, "max": 150.0, "state": null}
            ]
        });
        let parsed = parse_statistics(&result, &targets, &HashMap::new());
        assert_eq!(parsed.rejected, 1);
        let kept: Vec<_> = parsed
            .samples
            .iter()
            .map(|s| (s.ts.to_rfc3339(), s.value.clone()))
            .collect();
        assert_eq!(
            kept,
            vec![
                ("2024-03-01T08:30:00+00:00".into(), V::Number(43.1)),
                ("2024-03-01T11:30:00+00:00".into(), V::Number(43.0)),
            ]
        );
    }
}
