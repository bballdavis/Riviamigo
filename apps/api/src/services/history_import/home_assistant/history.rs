//! Turn Home Assistant recorder history and long-term statistics into
//! normalized samples.

use std::collections::HashMap;

use chrono::{DateTime, Duration, TimeZone, Utc};
use serde_json::{Map, Value};

use super::discovery::DiscoveredEntity;
use crate::services::history_import::catalog::{MetricDef, StatisticKind};
use crate::services::history_import::normalize::{normalize, normalize_home_assistant, Raw};
use crate::services::history_import::rows::Sample;

/// Samples read from one response, with the count of states that could not be
/// used.
#[derive(Debug, Default)]
pub struct Parsed {
    pub samples: Vec<Sample>,
    pub rejected: u64,
}

fn parse_time(value: Option<&Value>) -> Option<DateTime<Utc>> {
    match value? {
        Value::String(text) => DateTime::parse_from_rfc3339(text)
            .ok()
            .map(|ts| ts.with_timezone(&Utc)),
        // Newer recorder answers use epoch seconds (history) or milliseconds
        // (statistics).
        Value::Number(number) => {
            let raw = number.as_f64()?;
            let millis = if raw >= 1e11 { raw } else { raw * 1000.0 };
            Utc.timestamp_millis_opt(millis as i64).single()
        }
        _ => None,
    }
}

struct Target<'a> {
    entity: &'a DiscoveredEntity,
    metrics: Vec<&'static MetricDef>,
}

fn targets<'a>(
    entities: &[&'a DiscoveredEntity],
    selected: &[&'static MetricDef],
) -> HashMap<&'a str, Target<'a>> {
    entities
        .iter()
        .filter_map(|entity| {
            let metrics: Vec<_> = entity
                .metrics
                .iter()
                .filter_map(|id| selected.iter().copied().find(|metric| metric.id == *id))
                .collect();
            (!metrics.is_empty()).then_some((entity.entity_id.as_str(), Target { entity, metrics }))
        })
        .collect()
}

/// Parse `/api/history/period` output. Each inner list belongs to one entity;
/// with `minimal_response` only the first state names it, so the name is
/// carried down the list. Sensors are timed by `last_changed`; the location
/// tracker by `last_updated`, because a moving vehicle keeps its `home` or
/// `not_home` state while its coordinates change.
pub fn parse_history(
    lists: &[Vec<Value>],
    entities: &[&DiscoveredEntity],
    selected: &[&'static MetricDef],
) -> Parsed {
    let targets = targets(entities, selected);
    let mut parsed = Parsed::default();
    for list in lists {
        let Some(entity_id) = list
            .first()
            .and_then(|first| first.get("entity_id"))
            .and_then(Value::as_str)
        else {
            continue;
        };
        let Some(target) = targets.get(entity_id) else {
            continue;
        };
        let tracker = entity_id.starts_with("device_tracker.");
        for state in list {
            let time_key = if tracker {
                "last_updated"
            } else {
                "last_changed"
            };
            let Some(ts) = parse_time(state.get(time_key).or_else(|| state.get("last_changed")))
            else {
                parsed.rejected += 1;
                continue;
            };
            if tracker {
                push_location(&mut parsed, ts, state, &target.metrics);
                continue;
            }
            let Some(raw) = state.get("state").and_then(Value::as_str) else {
                parsed.rejected += 1;
                continue;
            };
            for metric in &target.metrics {
                match normalize_home_assistant(metric, raw, target.entity.unit.as_deref()) {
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
    }
    parsed.samples.sort_by_key(|sample| sample.ts);
    parsed
}

fn push_location(
    parsed: &mut Parsed,
    ts: DateTime<Utc>,
    state: &Value,
    metrics: &[&'static MetricDef],
) {
    let attributes = state.get("attributes");
    for metric in metrics {
        let Some(number) = attributes
            .and_then(|attributes| attributes.get(metric.id))
            .and_then(Value::as_f64)
        else {
            continue;
        };
        match normalize(metric, Raw::Number(number), None) {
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

/// Parse a `recorder/statistics_during_period` result. Hourly means are
/// placed mid-hour and hourly maxima at the end of the hour, and nothing at
/// or after `cutoff[metric]` (where raw history takes over) is kept.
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
            Some(StatisticKind::Max) => ("max", Duration::minutes(59)),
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

/// The `types` argument of `recorder/statistics_during_period`.
pub fn statistics_types() -> Vec<Value> {
    vec![Value::from("mean"), Value::from("max")]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::history_import::catalog::resolve_selection;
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

    #[test]
    fn parses_minimal_history_and_converts_units() {
        let tire = entity("sensor.tire", vec!["tire_fl_psi"], Some("bar"), false);
        let door = entity(
            "binary_sensor.door",
            vec!["door_front_left_closed"],
            None,
            false,
        );
        let lists = vec![
            vec![
                json!({"entity_id": "sensor.tire", "state": "2.9", "last_changed": "2024-03-01T10:00:00+00:00"}),
                json!({"state": "unavailable", "last_changed": "2024-03-01T11:00:00+00:00"}),
                json!({"state": "abc", "last_changed": "2024-03-01T12:00:00+00:00"}),
            ],
            vec![
                json!({"entity_id": "binary_sensor.door", "state": "on", "last_changed": 1709290800.0}),
            ],
            vec![
                json!({"entity_id": "sensor.unrelated", "state": "1", "last_changed": "2024-03-01T10:00:00+00:00"}),
            ],
        ];
        let parsed = parse_history(&lists, &[&tire, &door], &all_metrics());
        assert_eq!(parsed.rejected, 1);
        assert_eq!(parsed.samples.len(), 2);
        let tire_sample = parsed
            .samples
            .iter()
            .find(|s| s.metric == "tire_fl_psi")
            .unwrap();
        match tire_sample.value {
            V::Number(psi) => assert!((psi - 42.06).abs() < 0.05, "{psi}"),
            _ => panic!(),
        }
        let door_sample = parsed
            .samples
            .iter()
            .find(|s| s.metric == "door_front_left_closed")
            .unwrap();
        assert_eq!(door_sample.value, V::Bool(false));
    }

    #[test]
    fn unselected_metrics_are_ignored() {
        let tire = entity("sensor.tire", vec!["tire_fl_psi"], Some("psi"), false);
        let lists = vec![vec![
            json!({"entity_id": "sensor.tire", "state": "42", "last_changed": "2024-03-01T10:00:00Z"}),
        ]];
        let selected = resolve_selection(&["battery_level".into()]).unwrap();
        assert!(parse_history(&lists, &[&tire], &selected)
            .samples
            .is_empty());
    }

    #[test]
    fn location_comes_from_tracker_attributes() {
        let tracker = entity(
            "device_tracker.r1t",
            vec!["latitude", "longitude"],
            None,
            false,
        );
        let lists = vec![vec![
            json!({"entity_id": "device_tracker.r1t", "state": "home", "attributes": {"latitude": 37.1, "longitude": -122.2},
                   "last_changed": "2024-03-01T09:00:00Z", "last_updated": "2024-03-01T10:00:00Z"}),
            json!({"entity_id": "device_tracker.r1t", "state": "home", "attributes": {"latitude": 37.2},
                   "last_changed": "2024-03-01T09:00:00Z", "last_updated": "2024-03-01T10:05:00Z"}),
        ]];
        let parsed = parse_history(&lists, &[&tracker], &all_metrics());
        assert_eq!(parsed.samples.len(), 3);
        assert_eq!(
            parsed.samples[2].ts.to_rfc3339(),
            "2024-03-01T10:05:00+00:00"
        );
    }

    #[test]
    fn statistics_respect_cutoffs_and_kinds() {
        let odo = entity("sensor.odo", vec!["odometer_miles"], Some("mi"), true);
        let battery = entity("sensor.battery", vec!["battery_level"], Some("%"), true);
        let limit = entity("sensor.limit", vec!["battery_limit"], Some("%"), true);
        let selected = all_metrics();
        let targets = statistic_targets(&[&odo, &battery, &limit], &selected);
        // The charge limit has no statistics kind and is not asked for.
        assert_eq!(targets.len(), 2);
        let units = statistics_units(&targets);
        assert_eq!(units.get("distance"), Some(&json!("mi")));
        let hour = 1_709_280_000_000_i64; // 2024-03-01T08:00:00Z
        let result = json!({
            "sensor.odo": [{"start": hour, "max": 12000.4, "mean": null}],
            "sensor.battery": [
                {"start": hour, "mean": 80.0},
                {"start": "2024-03-01T09:00:00+00:00", "mean": 79.0}
            ]
        });
        let mut cutoff = HashMap::new();
        cutoff.insert("battery_level", "2024-03-01T09:00:00Z".parse().unwrap());
        let parsed = parse_statistics(&result, &targets, &cutoff);
        assert_eq!(parsed.samples.len(), 2);
        let odo_sample = parsed
            .samples
            .iter()
            .find(|s| s.metric == "odometer_miles")
            .unwrap();
        assert_eq!(odo_sample.ts.to_rfc3339(), "2024-03-01T08:59:00+00:00");
        let battery_sample = parsed
            .samples
            .iter()
            .find(|s| s.metric == "battery_level")
            .unwrap();
        assert_eq!(battery_sample.ts.to_rfc3339(), "2024-03-01T08:30:00+00:00");
    }
}
