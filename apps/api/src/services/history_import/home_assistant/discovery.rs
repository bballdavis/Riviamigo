//! Map the Rivian integration's devices and entities, as Home Assistant's
//! registries report them, to Riviamigo metrics. Pure functions over JSON so
//! they can be tested without a Home Assistant.

use std::collections::{BTreeMap, HashSet};

use serde::Serialize;
use serde_json::Value;

use crate::services::history_import::catalog::{
    metric_for_home_assistant_key, MetricDef, MetricKind, HOME_ASSISTANT_LOCATION_KEY,
};

/// The integration's domain, used as `platform` in the entity registry and
/// as the first part of device identifiers.
pub const RIVIAN_PLATFORM: &str = "rivian";

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DiscoveredEntity {
    pub entity_id: String,
    /// The integration's entity key (`unique_id` is `<vin>-<key>`).
    pub key: String,
    /// Riviamigo metric ids this entity feeds.
    pub metrics: Vec<&'static str>,
    pub name: Option<String>,
    /// The entity's current unit in Home Assistant.
    pub unit: Option<String>,
    pub has_statistics: bool,
    pub disabled: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DiscoveredVehicle {
    pub device_id: String,
    pub name: String,
    pub model: Option<String>,
    pub vin: Option<String>,
    /// The VIN matches the Riviamigo vehicle being imported into.
    pub matches_vehicle: bool,
    pub entities: Vec<DiscoveredEntity>,
    /// Integration entities with no Riviamigo metric (for example images and
    /// buttons). Reported so the count is not a surprise.
    pub unmapped_entities: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Discovery {
    pub home_assistant_version: Option<String>,
    pub vehicles: Vec<DiscoveredVehicle>,
    pub warnings: Vec<String>,
}

fn text(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

fn looks_like_vin(value: &str) -> bool {
    value.len() == 17 && value.chars().all(|c| c.is_ascii_alphanumeric())
}

/// The VIN among a device's `("rivian", …)` identifiers.
pub fn device_vin(device: &Value) -> Option<String> {
    device
        .get("identifiers")?
        .as_array()?
        .iter()
        .filter_map(Value::as_array)
        .filter(|pair| pair.first().and_then(Value::as_str) == Some(RIVIAN_PLATFORM))
        .filter_map(|pair| pair.get(1).and_then(Value::as_str))
        .find(|value| looks_like_vin(value))
        .map(str::to_ascii_uppercase)
}

fn is_rivian_device(device: &Value) -> bool {
    device
        .get("identifiers")
        .and_then(Value::as_array)
        .is_some_and(|identifiers| {
            identifiers.iter().any(|pair| {
                pair.as_array()
                    .and_then(|pair| pair.first())
                    .and_then(Value::as_str)
                    == Some(RIVIAN_PLATFORM)
            })
        })
}

/// The entity key: `unique_id` without its `<vin>-` prefix.
pub fn entity_key(unique_id: &str) -> Option<&str> {
    let (prefix, key) = unique_id.split_once('-')?;
    (looks_like_vin(prefix) && !key.is_empty()).then_some(key)
}

/// The metrics an entity feeds. The domain decides between the integration's
/// sensor and binary sensor of the same key.
pub fn metrics_for(entity_id: &str, key: &str) -> Vec<&'static str> {
    let domain = entity_id.split('.').next().unwrap_or_default();
    if domain == "device_tracker" && key == HOME_ASSISTANT_LOCATION_KEY {
        return vec!["latitude", "longitude"];
    }
    let Some(metric) = metric_for_home_assistant_key(key) else {
        return Vec::new();
    };
    let fits = match domain {
        "sensor" => metric.kind != MetricKind::Boolean,
        "binary_sensor" => metric.kind == MetricKind::Boolean,
        _ => false,
    };
    if fits {
        vec![metric.id]
    } else {
        Vec::new()
    }
}

/// Build the discovery answer.
///
/// * `devices`: `config/device_registry/list`
/// * `entities`: `config/entity_registry/list`
/// * `states`: `get_states`
/// * `statistic_ids`: `recorder/list_statistic_ids`
pub fn discover(
    version: Option<String>,
    vehicle_vin: Option<&str>,
    devices: &Value,
    entities: &Value,
    states: &Value,
    statistic_ids: &Value,
) -> Discovery {
    let vehicle_vin = vehicle_vin.map(|vin| vin.trim().to_ascii_uppercase());
    let units: BTreeMap<&str, (Option<String>, Option<String>)> = states
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|state| {
            let entity_id = state.get("entity_id")?.as_str()?;
            let attributes = state.get("attributes").cloned().unwrap_or(Value::Null);
            Some((
                entity_id,
                (
                    text(&attributes, "unit_of_measurement"),
                    text(&attributes, "friendly_name"),
                ),
            ))
        })
        .collect();
    let statistics: HashSet<&str> = statistic_ids
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|row| row.get("statistic_id")?.as_str())
        .collect();

    let mut vehicles = Vec::new();
    for device in devices.as_array().into_iter().flatten() {
        if !is_rivian_device(device) {
            continue;
        }
        let Some(device_id) = text(device, "id") else {
            continue;
        };
        let vin = device_vin(device);
        let mut mapped = Vec::new();
        let mut unmapped = 0;
        for entity in entities.as_array().into_iter().flatten() {
            if entity.get("device_id").and_then(Value::as_str) != Some(device_id.as_str())
                || entity.get("platform").and_then(Value::as_str) != Some(RIVIAN_PLATFORM)
            {
                continue;
            }
            let (Some(entity_id), Some(unique_id)) =
                (text(entity, "entity_id"), text(entity, "unique_id"))
            else {
                continue;
            };
            let key = entity_key(&unique_id).unwrap_or_default().to_string();
            let metrics = metrics_for(&entity_id, &key);
            if metrics.is_empty() {
                unmapped += 1;
                continue;
            }
            let (unit, friendly) = units.get(entity_id.as_str()).cloned().unwrap_or_default();
            mapped.push(DiscoveredEntity {
                has_statistics: statistics.contains(entity_id.as_str()),
                disabled: !entity.get("disabled_by").unwrap_or(&Value::Null).is_null(),
                name: text(entity, "name")
                    .or(friendly)
                    .or_else(|| text(entity, "original_name")),
                entity_id,
                key,
                metrics,
                unit,
            });
        }
        mapped.sort_by(|a, b| a.entity_id.cmp(&b.entity_id));
        let matches_vehicle = matches!((&vin, &vehicle_vin), (Some(a), Some(b)) if a == b);
        vehicles.push(DiscoveredVehicle {
            name: text(device, "name_by_user")
                .or_else(|| text(device, "name"))
                .unwrap_or_else(|| "Rivian".into()),
            model: text(device, "model"),
            device_id,
            vin,
            matches_vehicle,
            entities: mapped,
            unmapped_entities: unmapped,
        });
    }
    vehicles.sort_by_key(|vehicle| (!vehicle.matches_vehicle, vehicle.name.clone()));

    let mut warnings = Vec::new();
    if vehicles.is_empty() {
        warnings.push(
            "No Rivian vehicles were found. Install the Rivian integration in Home Assistant, \
             or export its history to a file and import that instead."
                .into(),
        );
    } else if vehicle_vin.is_some() && !vehicles.iter().any(|vehicle| vehicle.matches_vehicle) {
        warnings.push(
            "None of the Rivian vehicles in Home Assistant has this vehicle's VIN. \
             Check that you picked the right vehicle before importing."
                .into(),
        );
    }
    if vehicles
        .iter()
        .any(|vehicle| !vehicle.entities.is_empty() && vehicle.entities.iter().all(|e| e.disabled))
    {
        warnings.push(
            "Some vehicles have every mapped entity disabled, so they have little or no history."
                .into(),
        );
    }
    Discovery {
        home_assistant_version: version,
        vehicles,
        warnings,
    }
}

/// The entities of one discovered vehicle that feed the selected metrics.
pub fn selected_entities<'a>(
    vehicle: &'a DiscoveredVehicle,
    metrics: &[&'static MetricDef],
) -> Vec<&'a DiscoveredEntity> {
    vehicle
        .entities
        .iter()
        .filter(|entity| {
            entity
                .metrics
                .iter()
                .any(|id| metrics.iter().any(|metric| metric.id == *id))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const VIN: &str = "7FCTGAAA1NN000001";

    fn fixture() -> (Value, Value, Value, Value) {
        let devices = json!([
            {"id": "dev1", "name": "R1T", "model": "R1T", "identifiers": [["rivian", VIN], ["rivian", "01-123"]]},
            {"id": "other", "name": "Thermostat", "identifiers": [["ecobee", "x"]]}
        ]);
        let entities = json!([
            {"entity_id": "sensor.r1t_battery_level", "unique_id": format!("{VIN}-battery_level"), "platform": "rivian", "device_id": "dev1", "disabled_by": null},
            {"entity_id": "sensor.r1t_charger_state", "unique_id": format!("{VIN}-charger_state"), "platform": "rivian", "device_id": "dev1", "disabled_by": null},
            {"entity_id": "binary_sensor.r1t_charging", "unique_id": format!("{VIN}-charger_state"), "platform": "rivian", "device_id": "dev1", "disabled_by": null},
            {"entity_id": "binary_sensor.r1t_front_left_door", "unique_id": format!("{VIN}-door_front_left_closed"), "platform": "rivian", "device_id": "dev1", "disabled_by": "user"},
            {"entity_id": "device_tracker.r1t_location", "unique_id": format!("{VIN}-location"), "platform": "rivian", "device_id": "dev1", "disabled_by": null},
            {"entity_id": "image.r1t", "unique_id": format!("{VIN}-image"), "platform": "rivian", "device_id": "dev1", "disabled_by": null},
            {"entity_id": "sensor.thermostat", "unique_id": "x", "platform": "ecobee", "device_id": "other"}
        ]);
        let states = json!([
            {"entity_id": "sensor.r1t_battery_level", "state": "80", "attributes": {"unit_of_measurement": "%", "friendly_name": "R1T Battery level"}}
        ]);
        let statistic_ids = json!([{"statistic_id": "sensor.r1t_battery_level"}]);
        (devices, entities, states, statistic_ids)
    }

    #[test]
    fn finds_the_vehicle_and_maps_entities_by_key_and_domain() {
        let (devices, entities, states, stats) = fixture();
        let found = discover(
            Some("2026.12.0".into()),
            Some(VIN),
            &devices,
            &entities,
            &states,
            &stats,
        );
        assert!(found.warnings.is_empty(), "{:?}", found.warnings);
        assert_eq!(found.vehicles.len(), 1);
        let vehicle = &found.vehicles[0];
        assert_eq!(vehicle.vin.as_deref(), Some(VIN));
        assert!(vehicle.matches_vehicle);
        // The charging binary sensor and the image have no metric.
        assert_eq!(vehicle.unmapped_entities, 2);
        let by_id: BTreeMap<_, _> = vehicle
            .entities
            .iter()
            .map(|e| (e.entity_id.as_str(), e))
            .collect();
        let battery = by_id["sensor.r1t_battery_level"];
        assert_eq!(battery.metrics, vec!["battery_level"]);
        assert_eq!(battery.unit.as_deref(), Some("%"));
        assert!(battery.has_statistics);
        assert_eq!(
            by_id["sensor.r1t_charger_state"].metrics,
            vec!["charger_state"]
        );
        assert_eq!(
            by_id["device_tracker.r1t_location"].metrics,
            vec!["latitude", "longitude"]
        );
        assert!(by_id["binary_sensor.r1t_front_left_door"].disabled);
    }

    #[test]
    fn warns_when_no_vehicle_matches_or_none_exist() {
        let (devices, entities, states, stats) = fixture();
        let found = discover(
            None,
            Some("7FCTGAAA1NN999999"),
            &devices,
            &entities,
            &states,
            &stats,
        );
        assert!(!found.vehicles[0].matches_vehicle);
        assert_eq!(found.warnings.len(), 1);
        let found = discover(None, None, &json!([]), &json!([]), &json!([]), &json!([]));
        assert!(found.vehicles.is_empty());
        assert_eq!(found.warnings.len(), 1);
    }

    #[test]
    fn entity_keys_need_a_vin_prefix() {
        assert_eq!(
            entity_key(&format!("{VIN}-tire_pressure_front_left")),
            Some("tire_pressure_front_left")
        );
        assert_eq!(entity_key("not-a-vin"), None);
        assert_eq!(
            metrics_for("sensor.x", "door_front_left_closed"),
            Vec::<&str>::new()
        );
        assert_eq!(
            metrics_for("binary_sensor.x", "door_front_left_closed"),
            vec!["door_front_left_closed"]
        );
    }
}
