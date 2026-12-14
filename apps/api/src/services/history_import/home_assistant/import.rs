//! Run a Home Assistant import: read raw history window by window (splitting
//! windows that are too large and finding unit changes), then long-term
//! statistics, and write them through the shared writer.

use std::collections::HashMap;

use chrono::{DateTime, Duration, DurationRound, SecondsFormat, Utc};
use serde_json::{json, Map, Value};
use sqlx::PgPool;

use super::discovery::{self, DiscoveredEntity, DiscoveredVehicle};
use super::history::{list_entity, parse_history, HistoryState, WindowUnit};
use super::statistics::{parse_statistics, statistic_targets, statistics_types, statistics_units};
use super::HomeAssistant;
use crate::errors::AppError;
use crate::services::history_import::catalog::MetricDef;
use crate::services::history_import::heartbeat::spawn_heartbeat;
use crate::services::history_import::job::windows;
use crate::services::history_import::rows::{
    drop_repeats, ImportMode, NativeSpan, OdometerGuard, Sample,
};
use crate::services::history_import::store::{HistoryImport, Progress};
use crate::services::history_import::writer::Writer;
use crate::services::outbound;

/// Raw history is read a week at a time.
const HISTORY_CHUNK_DAYS: i64 = 7;
/// A history window whose answer is too large is split in half until it is
/// this short; then the import fails.
const MIN_HISTORY_WINDOW: Duration = Duration::days(1);
/// Hourly statistics are read a month at a time.
const STATISTICS_CHUNK_DAYS: i64 = 30;
/// Most Home Assistant requests made to find when an entity's unit changed
/// inside one history window (enough to narrow a week to a second).
const UNIT_PROBES: usize = 24;

/// Everything a Home Assistant import needs after the request is checked.
pub struct HomeAssistantPlan {
    pub home_assistant: HomeAssistant,
    pub vehicle: DiscoveredVehicle,
    pub metrics: Vec<&'static MetricDef>,
    pub mode: ImportMode,
    pub start: DateTime<Utc>,
    pub end: DateTime<Utc>,
    pub native: NativeSpan,
    pub use_statistics: bool,
}

/// Run a Home Assistant import to the end.
pub async fn run_home_assistant(pool: PgPool, import: HistoryImport, plan: HomeAssistantPlan) {
    let _heartbeat = spawn_heartbeat(pool.clone(), import.id, "running");
    let mut writer = Writer {
        pool: &pool,
        vehicle_id: import.vehicle_id,
        import_id: import.id,
        mode: plan.mode,
        native: plan.native,
        progress: Progress::default(),
    };
    let outcome = import_home_assistant(&mut writer, &plan).await;
    writer.close(outcome).await;
    tracing::info!(import_id = %import.id, vehicle_id = %import.vehicle_id, "history import finished");
}

/// Raw history for one window: sensors with `minimal_response`, the location
/// tracker with every state's attributes.
async fn fetch_history(
    home_assistant: &HomeAssistant,
    sensor_ids: &[String],
    tracker_ids: &[String],
    start: DateTime<Utc>,
    end: DateTime<Utc>,
) -> Result<Vec<Vec<HistoryState>>, AppError> {
    let mut lists = home_assistant
        .history(sensor_ids, start, end, false)
        .await?;
    lists.extend(
        home_assistant
            .history(tracker_ids, start, end, true)
            .await?,
    );
    Ok(lists)
}

/// Each sensor's unit across `start..end`: the unit of its first state there
/// (which Home Assistant includes even with `minimal_response`) and the unit
/// in effect at `end`. When they differ, find when it changed.
async fn window_units(
    home_assistant: &HomeAssistant,
    sensors: &[&DiscoveredEntity],
    lists: &[Vec<HistoryState>],
    start: DateTime<Utc>,
    end: DateTime<Utc>,
) -> Result<HashMap<String, WindowUnit>, AppError> {
    let mut units = HashMap::new();
    let with_units: Vec<&DiscoveredEntity> = sensors
        .iter()
        .copied()
        .filter(|entity| entity.unit.is_some())
        .collect();
    if with_units.is_empty() {
        return Ok(units);
    }
    let ids: Vec<String> = with_units
        .iter()
        .map(|entity| entity.entity_id.clone())
        .collect();
    let at_end = home_assistant.units_at(&ids, end).await?;
    for entity in with_units {
        let first = lists
            .iter()
            .find(|list| list_entity(list) == Some(entity.entity_id.as_str()))
            .and_then(|list| list.first())
            .and_then(HistoryState::unit)
            .map(str::to_string);
        let last = at_end.get(&entity.entity_id).cloned().flatten();
        let unit = match (first, last) {
            (Some(from), Some(to)) if from != to => {
                unit_change(home_assistant, &entity.entity_id, start, from, end, to).await?
            }
            (Some(unit), _) | (None, Some(unit)) => WindowUnit::Fixed(Some(unit)),
            (None, None) => WindowUnit::Fixed(entity.unit.clone()),
        };
        units.insert(entity.entity_id.clone(), unit);
    }
    Ok(units)
}

/// Narrow down when an entity's unit changed from `from` (at `start`) to `to`
/// (at `end`), by asking Home Assistant for the unit in effect at midpoints.
/// States between the last `from` and first `to` probe are rejected; a third
/// unit, or a missing one, stops the search with a wider rejected span.
fn whole_second(at: DateTime<Utc>) -> DateTime<Utc> {
    at.duration_trunc(Duration::seconds(1)).unwrap_or(at)
}

async fn unit_change(
    home_assistant: &HomeAssistant,
    entity_id: &str,
    start: DateTime<Utc>,
    from: String,
    end: DateTime<Utc>,
    to: String,
) -> Result<WindowUnit, AppError> {
    let ids = [entity_id.to_string()];
    // Home Assistant is asked to the whole second, so the bounds are the
    // whole seconds that were actually probed.
    let (mut low, mut high) = (whole_second(start), whole_second(end));
    for _ in 0..UNIT_PROBES {
        if high - low <= Duration::seconds(1) {
            break;
        }
        let middle = whole_second(low + (high - low) / 2);
        let unit = home_assistant
            .units_at(&ids, middle)
            .await?
            .remove(entity_id)
            .flatten();
        match unit {
            Some(unit) if unit == from => low = middle,
            Some(unit) if unit == to => high = middle,
            _ => break,
        }
    }
    tracing::info!(
        entity_id,
        from = %from,
        to = %to,
        changed_after = %low,
        changed_by = %high,
        "home assistant unit changed inside a history window"
    );
    Ok(WindowUnit::Changed {
        from,
        last_before: low,
        to,
        first_after: high,
    })
}

async fn import_home_assistant(
    writer: &mut Writer<'_>,
    plan: &HomeAssistantPlan,
) -> Result<bool, AppError> {
    let entities = discovery::selected_entities(&plan.vehicle, &plan.metrics);
    let (trackers, sensors): (Vec<&DiscoveredEntity>, Vec<&DiscoveredEntity>) = entities
        .iter()
        .copied()
        .partition(|entity| entity.entity_id.starts_with("device_tracker."));
    let sensor_ids: Vec<String> = sensors
        .iter()
        .map(|entity| entity.entity_id.clone())
        .collect();
    let tracker_ids: Vec<String> = trackers
        .iter()
        .map(|entity| entity.entity_id.clone())
        .collect();
    let history_windows = windows(plan.start, plan.end, HISTORY_CHUNK_DAYS);
    let stat_targets = if plan.use_statistics {
        statistic_targets(&entities, &plan.metrics)
    } else {
        Vec::new()
    };
    let statistics_windows = if stat_targets.is_empty() {
        Vec::new()
    } else {
        windows(plan.start, plan.end, STATISTICS_CHUNK_DAYS)
    };
    writer.progress.total = (history_windows.len() + statistics_windows.len()) as i32;
    writer.progress.phase = "Reading Home Assistant history".into();
    if writer.report().await? {
        return Ok(true);
    }

    // Raw recorder history first: it is the most detailed. Remember where
    // each metric's raw history begins, so statistics only fill in before it.
    let mut first_raw: HashMap<&'static str, DateTime<Utc>> = HashMap::new();
    let mut odometer = OdometerGuard::default();
    for (window_start, window_end) in &history_windows {
        // Pieces still to read, newest last; a piece whose answer is too large
        // is replaced by its two halves.
        let mut pieces = vec![(*window_start, *window_end)];
        while let Some((start, end)) = pieces.pop() {
            let lists =
                match fetch_history(&plan.home_assistant, &sensor_ids, &tracker_ids, start, end)
                    .await
                {
                    Ok(lists) => lists,
                    Err(error)
                        if outbound::is_response_too_large(&error)
                            && end - start > MIN_HISTORY_WINDOW =>
                    {
                        let middle = start + (end - start) / 2;
                        tracing::info!(import_id = %writer.import_id, %start, %end, "home assistant history window too large; splitting");
                        pieces.push((middle, end));
                        pieces.push((start, middle));
                        continue;
                    }
                    Err(error) if outbound::is_response_too_large(&error) => {
                        return Err(AppError::Validation(
                            "One day of Home Assistant history is larger than 64 MiB. Import fewer metric groups at a time."
                                .into(),
                        ))
                    }
                    Err(error) => return Err(error),
                };
            let units = window_units(&plan.home_assistant, &sensors, &lists, start, end).await?;
            let parsed = parse_history(&lists, &entities, &plan.metrics, &units);
            drop(lists);
            writer.progress.samples_read += (parsed.samples.len() as u64 + parsed.rejected) as i64;
            writer.progress.samples_skipped += parsed.rejected as i64;
            let (samples, refused) = odometer.filter(parsed.samples);
            writer.refuse(refused);
            note_first(&mut first_raw, &samples);
            writer.write(drop_repeats(samples)).await?;
            if writer.report().await? {
                return Ok(true);
            }
        }
        writer.progress.done += 1;
        if writer.report().await? {
            return Ok(true);
        }
    }
    // Odometer readings still held for confirmation.
    let (samples, refused) = odometer.finish();
    writer.refuse(refused);
    note_first(&mut first_raw, &samples);
    writer.write(samples).await?;
    if writer.report().await? {
        return Ok(true);
    }

    if statistics_windows.is_empty() {
        return Ok(false);
    }
    writer.progress.phase = "Reading Home Assistant long-term statistics".into();
    let statistic_ids: Vec<Value> = stat_targets
        .iter()
        .map(|(id, _)| Value::String(id.clone()))
        .collect();
    let units = statistics_units(&stat_targets);
    let mut odometer = OdometerGuard::default();
    let mut session = plan.home_assistant.websocket().await?;
    for (start, end) in &statistics_windows {
        let mut fields = Map::new();
        fields.insert(
            "start_time".into(),
            json!(start.to_rfc3339_opts(SecondsFormat::Secs, true)),
        );
        fields.insert(
            "end_time".into(),
            json!(end.to_rfc3339_opts(SecondsFormat::Secs, true)),
        );
        fields.insert("statistic_ids".into(), Value::Array(statistic_ids.clone()));
        fields.insert("period".into(), json!("hour"));
        fields.insert("types".into(), Value::Array(statistics_types()));
        fields.insert("units".into(), Value::Object(units.clone()));
        let result = session
            .call("recorder/statistics_during_period", fields)
            .await?;
        let parsed = parse_statistics(&result, &stat_targets, &first_raw);
        drop(result);
        writer.progress.samples_read += (parsed.samples.len() as u64 + parsed.rejected) as i64;
        writer.progress.samples_skipped += parsed.rejected as i64;
        let (samples, refused) = odometer.filter(parsed.samples);
        writer.refuse(refused);
        writer.write(samples).await?;
        writer.progress.done += 1;
        if writer.report().await? {
            session.close().await;
            return Ok(true);
        }
    }
    session.close().await;
    let (samples, refused) = odometer.finish();
    writer.refuse(refused);
    writer.write(samples).await?;
    writer.report().await
}

/// Remember where each metric's raw history begins.
fn note_first(first_raw: &mut HashMap<&'static str, DateTime<Utc>>, samples: &[Sample]) {
    for sample in samples {
        first_raw
            .entry(sample.metric)
            .and_modify(|first| *first = (*first).min(sample.ts))
            .or_insert(sample.ts);
    }
}
