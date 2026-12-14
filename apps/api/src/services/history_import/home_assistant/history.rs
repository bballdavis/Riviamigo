//! Turn Home Assistant recorder history and long-term statistics into
//! normalized samples.

use std::collections::HashMap;

use chrono::{DateTime, Duration, TimeZone, Utc};
use serde::{Deserialize, Deserializer};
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

/// A time in a history answer, RFC 3339 text or epoch seconds. Anything else
/// reads as missing and the state is rejected.
fn history_time<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<DateTime<Utc>>, D::Error> {
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(parse_time(value.as_ref()))
}

/// One state in an `/api/history/period` answer. Typed rather than kept as
/// JSON so a large answer stays small in memory. With `minimal_response`, only
/// an entity's first state carries `entity_id` and `attributes`.
#[derive(Debug, Default, Deserialize)]
pub struct HistoryState {
    #[serde(default)]
    pub entity_id: Option<String>,
    /// Absent or not text (never the case for Home Assistant) is rejected.
    #[serde(default, deserialize_with = "state_text")]
    pub state: Option<String>,
    #[serde(default, deserialize_with = "history_time")]
    pub last_changed: Option<DateTime<Utc>>,
    #[serde(default, deserialize_with = "history_time")]
    pub last_updated: Option<DateTime<Utc>>,
    #[serde(default)]
    pub attributes: Option<Map<String, Value>>,
}

fn state_text<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<String>, D::Error> {
    Ok(match Option::<Value>::deserialize(deserializer)? {
        Some(Value::String(text)) => Some(text),
        _ => None,
    })
}

impl HistoryState {
    /// The `unit_of_measurement` attribute, when this state carries it.
    pub fn unit(&self) -> Option<&str> {
        self.attributes
            .as_ref()?
            .get("unit_of_measurement")?
            .as_str()
            .map(str::trim)
            .filter(|unit| !unit.is_empty())
    }
}

/// The unit an entity's raw history was recorded in across one history
/// window.
///
/// Home Assistant records each state in the unit the entity showed at the
/// time, but `minimal_response` drops the attributes of every state except an
/// entity's first, so the unit of a middle state is not in the answer. The job
/// reads the unit at the start and end of each window; when they differ it
/// narrows down when the change happened (see `job::unit_change`), and states
/// recorded in between, which could be in either unit, are rejected.
#[derive(Debug, Clone, PartialEq)]
pub enum WindowUnit {
    /// The same unit across the window (or the entity's current unit when the
    /// answer did not say).
    Fixed(Option<String>),
    /// `from` at or before `last_before`, `to` at or after `first_after`.
    Changed {
        from: String,
        last_before: DateTime<Utc>,
        to: String,
        first_after: DateTime<Utc>,
    },
}

impl WindowUnit {
    /// The unit of a state recorded at `ts`, or `Err` when it cannot be known.
    fn at(&self, ts: DateTime<Utc>) -> Result<Option<&str>, ()> {
        match self {
            Self::Fixed(unit) => Ok(unit.as_deref()),
            Self::Changed {
                from,
                last_before,
                to,
                first_after,
            } => {
                if ts <= *last_before {
                    Ok(Some(from))
                } else if ts >= *first_after {
                    Ok(Some(to))
                } else {
                    Err(())
                }
            }
        }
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

/// The entity a history list belongs to: with `minimal_response` only the
/// first state names it.
pub fn list_entity(list: &[HistoryState]) -> Option<&str> {
    list.first()?.entity_id.as_deref()
}

/// Parse `/api/history/period` output. Each inner list belongs to one entity.
/// Sensors are timed by `last_changed`; the location tracker by
/// `last_updated`, because a moving vehicle keeps its `home` or `not_home`
/// state while its coordinates change. `units` gives each sensor's unit across
/// the window; an entity missing from it uses its first state's unit, then
/// its current unit.
pub fn parse_history(
    lists: &[Vec<HistoryState>],
    entities: &[&DiscoveredEntity],
    selected: &[&'static MetricDef],
    units: &HashMap<String, WindowUnit>,
) -> Parsed {
    let targets = targets(entities, selected);
    let mut parsed = Parsed::default();
    for list in lists {
        let Some(entity_id) = list_entity(list) else {
            continue;
        };
        let Some(target) = targets.get(entity_id) else {
            continue;
        };
        let tracker = entity_id.starts_with("device_tracker.");
        let fallback = WindowUnit::Fixed(
            list.first()
                .and_then(HistoryState::unit)
                .or(target.entity.unit.as_deref())
                .map(str::to_string),
        );
        let unit = units.get(entity_id).unwrap_or(&fallback);
        for state in list {
            let time = if tracker {
                state.last_updated.or(state.last_changed)
            } else {
                state.last_changed.or(state.last_updated)
            };
            let Some(ts) = time else {
                parsed.rejected += 1;
                continue;
            };
            if tracker {
                push_location(&mut parsed, ts, state, &target.metrics);
                continue;
            }
            let Some(raw) = state.state.as_deref() else {
                parsed.rejected += 1;
                continue;
            };
            let Ok(unit) = unit.at(ts) else {
                parsed.rejected += target.metrics.len() as u64;
                continue;
            };
            for metric in &target.metrics {
                match normalize_home_assistant(metric, raw, unit) {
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
    state: &HistoryState,
    metrics: &[&'static MetricDef],
) {
    let attributes = state.attributes.as_ref();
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

/// Parse a `recorder/statistics_during_period` result. Each row covers one
/// hour from `start` (epoch milliseconds). Measurement sensors carry `mean`,
/// placed mid-hour. `total_increasing` sensors (the odometer) carry no mean,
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

/// The `types` argument of `recorder/statistics_during_period`: `mean` for
/// measurement sensors and `state` for `total_increasing` ones. Home Assistant
/// only compiles `mean`, `min` and `max` for measurements and `state` and
/// `sum` for totals, so asking a total for `max` returns nulls.
pub fn statistics_types() -> Vec<Value> {
    vec![Value::from("mean"), Value::from("state")]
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

    fn lists(value: Value) -> Vec<Vec<HistoryState>> {
        serde_json::from_value(value).unwrap()
    }

    fn no_units() -> HashMap<String, WindowUnit> {
        HashMap::new()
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
        let lists = lists(json!([
            [
                {"entity_id": "sensor.tire", "state": "2.9", "last_changed": "2024-03-01T10:00:00+00:00"},
                {"state": "unavailable", "last_changed": "2024-03-01T11:00:00+00:00"},
                {"state": "abc", "last_changed": "2024-03-01T12:00:00+00:00"}
            ],
            [
                {"entity_id": "binary_sensor.door", "state": "on", "last_changed": 1709290800.0}
            ],
            [
                {"entity_id": "sensor.unrelated", "state": "1", "last_changed": "2024-03-01T10:00:00+00:00"}
            ]
        ]));
        let parsed = parse_history(&lists, &[&tire, &door], &all_metrics(), &no_units());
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
    fn the_first_states_unit_wins_over_the_current_unit() {
        // Home Assistant now shows miles, but this window was recorded in km;
        // minimal_response keeps the attributes of the first state only.
        let odometer = entity("sensor.odo", vec!["odometer_miles"], Some("mi"), false);
        let lists = lists(json!([[
            {"entity_id": "sensor.odo", "state": "16093.44",
             "attributes": {"unit_of_measurement": "km", "friendly_name": "R1T Odometer"},
             "last_changed": "2024-03-01T10:00:00+00:00", "last_updated": "2024-03-01T10:00:00+00:00"},
            {"state": "16100.0", "last_changed": "2024-03-01T11:00:00+00:00"}
        ]]));
        let parsed = parse_history(&lists, &[&odometer], &all_metrics(), &no_units());
        assert_eq!(parsed.samples.len(), 2);
        assert_eq!(parsed.samples[0].value, V::Number(10_000.0));
    }

    #[test]
    fn states_inside_an_unresolved_unit_change_are_rejected() {
        let odometer = entity("sensor.odo", vec!["odometer_miles"], Some("mi"), false);
        let lists = lists(json!([[
            {"entity_id": "sensor.odo", "state": "16093.44", "last_changed": "2024-03-01T10:00:00Z"},
            {"state": "16095", "last_changed": "2024-03-01T10:30:00Z"},
            {"state": "10001", "last_changed": "2024-03-01T11:00:00Z"}
        ]]));
        let mut units = HashMap::new();
        units.insert(
            "sensor.odo".to_string(),
            WindowUnit::Changed {
                from: "km".into(),
                last_before: "2024-03-01T10:15:00Z".parse().unwrap(),
                to: "mi".into(),
                first_after: "2024-03-01T10:45:00Z".parse().unwrap(),
            },
        );
        let parsed = parse_history(&lists, &[&odometer], &all_metrics(), &units);
        assert_eq!(parsed.rejected, 1);
        let values: Vec<_> = parsed.samples.iter().map(|s| s.value.clone()).collect();
        assert_eq!(values, vec![V::Number(10_000.0), V::Number(10_001.0)]);
    }

    #[test]
    fn unselected_metrics_are_ignored() {
        let tire = entity("sensor.tire", vec!["tire_fl_psi"], Some("psi"), false);
        let lists = lists(json!([[
            {"entity_id": "sensor.tire", "state": "42", "last_changed": "2024-03-01T10:00:00Z"}
        ]]));
        let selected = resolve_selection(&["battery_level".into()]).unwrap();
        assert!(parse_history(&lists, &[&tire], &selected, &no_units())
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
        let lists = lists(json!([[
            {"entity_id": "device_tracker.r1t", "state": "home", "attributes": {"latitude": 37.1, "longitude": -122.2},
             "last_changed": "2024-03-01T09:00:00Z", "last_updated": "2024-03-01T10:00:00Z"},
            {"entity_id": "device_tracker.r1t", "state": "home", "attributes": {"latitude": 37.2},
             "last_changed": "2024-03-01T09:00:00Z", "last_updated": "2024-03-01T10:05:00Z"}
        ]]));
        let parsed = parse_history(&lists, &[&tracker], &all_metrics(), &no_units());
        assert_eq!(parsed.samples.len(), 3);
        assert_eq!(
            parsed.samples[2].ts.to_rfc3339(),
            "2024-03-01T10:05:00+00:00"
        );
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
        assert_eq!(statistics_types(), vec![json!("mean"), json!("state")]);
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
}
