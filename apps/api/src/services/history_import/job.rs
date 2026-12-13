//! Plan and run history imports in the background: Home Assistant imports,
//! file imports and undo.

use std::collections::HashMap;

use chrono::{DateTime, Duration, SecondsFormat, TimeZone, Utc};
use serde::Serialize;
use serde_json::{json, Map, Value};
use sqlx::PgPool;
use uuid::Uuid;

use super::catalog::MetricDef;
use super::home_assistant::discovery::{self, DiscoveredEntity, DiscoveredVehicle, Discovery};
use super::home_assistant::history::{
    parse_history, parse_statistics, statistic_targets, statistics_types, statistics_units,
};
use super::home_assistant::HomeAssistant;
use super::rows::{drop_repeats, eligible, minute_of, ImportMode, RowBuilder, Sample};
use super::store::{self, HistoryImport, Progress};
use crate::errors::AppError;

/// Raw history is read a week at a time.
const HISTORY_CHUNK_DAYS: i64 = 7;
/// Hourly statistics are read a month at a time.
const STATISTICS_CHUNK_DAYS: i64 = 30;

/// The earliest default start: before the first Rivian deliveries.
pub fn default_start() -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2021, 9, 1, 0, 0, 0).unwrap()
}

/// The Riviamigo vehicle's VIN, to preselect the matching Home Assistant
/// device.
pub async fn vehicle_vin(pool: &PgPool, vehicle_id: Uuid) -> Result<Option<String>, AppError> {
    Ok(
        sqlx::query_scalar::<_, Option<String>>("SELECT vin FROM riviamigo.vehicles WHERE id = $1")
            .bind(vehicle_id)
            .fetch_optional(pool)
            .await?
            .flatten(),
    )
}

/// Connect to Home Assistant and list its Rivian vehicles and mapped entities.
pub async fn discover(
    home_assistant: &HomeAssistant,
    vehicle_vin: Option<&str>,
) -> Result<Discovery, AppError> {
    let config = home_assistant.config().await?;
    let version = config
        .get("version")
        .and_then(Value::as_str)
        .map(str::to_string);
    let mut session = home_assistant.websocket().await?;
    let devices = session
        .call("config/device_registry/list", Map::new())
        .await?;
    let entities = session
        .call("config/entity_registry/list", Map::new())
        .await?;
    let states = session.call("get_states", Map::new()).await?;
    // Statistics are optional; an old or restricted recorder only loses them.
    let statistic_ids = session
        .call("recorder/list_statistic_ids", Map::new())
        .await
        .unwrap_or(Value::Array(Vec::new()));
    session.close().await;
    Ok(discovery::discover(
        version,
        vehicle_vin,
        &devices,
        &entities,
        &states,
        &statistic_ids,
    ))
}

/// The time range an import covers, decided from the request and the
/// vehicle's earliest collected telemetry.
pub fn plan_range(
    mode: ImportMode,
    start: Option<DateTime<Utc>>,
    end: Option<DateTime<Utc>>,
    native_first: Option<DateTime<Utc>>,
    now: DateTime<Utc>,
) -> Result<(DateTime<Utc>, DateTime<Utc>), AppError> {
    let start = start.unwrap_or_else(default_start).max(default_start());
    let mut end = end.unwrap_or(now).min(now);
    if mode == ImportMode::BeforeNative {
        if let Some(native_first) = native_first {
            end = end.min(native_first);
        }
    }
    if start >= end {
        let message = match (mode, native_first) {
            (ImportMode::BeforeNative, Some(native_first)) if native_first <= start => format!(
                "Riviamigo's own history already starts at {}. Choose an earlier start, or use \"fill gaps\" mode.",
                native_first.to_rfc3339_opts(SecondsFormat::Secs, true)
            ),
            _ => "The start must be before the end".into(),
        };
        return Err(AppError::Validation(message));
    }
    Ok((start, end))
}

fn windows(
    start: DateTime<Utc>,
    end: DateTime<Utc>,
    days: i64,
) -> Vec<(DateTime<Utc>, DateTime<Utc>)> {
    let mut found = Vec::new();
    let mut cursor = start;
    while cursor < end {
        let next = (cursor + Duration::days(days)).min(end);
        found.push((cursor, next));
        cursor = next;
    }
    found
}

/// A user-facing reason for a failed import. Server faults stay generic.
pub fn failure_message(error: &AppError) -> String {
    match error {
        AppError::Validation(message)
        | AppError::DependencyUnavailable(message)
        | AppError::Conflict(message) => message.clone(),
        _ => "The import stopped because of a server error. Run it again; rows already written are kept.".into(),
    }
}

/// Everything a Home Assistant import needs after the request is checked.
pub struct HomeAssistantPlan {
    pub home_assistant: HomeAssistant,
    pub vehicle: DiscoveredVehicle,
    pub metrics: Vec<&'static MetricDef>,
    pub mode: ImportMode,
    pub start: DateTime<Utc>,
    pub end: DateTime<Utc>,
    pub native_first: Option<DateTime<Utc>>,
    pub use_statistics: bool,
}

/// Normalize, filter and write one batch of samples.
struct Writer<'a> {
    pool: &'a PgPool,
    vehicle_id: Uuid,
    import_id: Uuid,
    mode: ImportMode,
    native_first: Option<DateTime<Utc>>,
    progress: Progress,
}

impl Writer<'_> {
    async fn write(&mut self, samples: Vec<Sample>) -> Result<(), AppError> {
        let mut builder = RowBuilder::default();
        for sample in samples {
            if !eligible(self.mode, minute_of(sample.ts), self.native_first) {
                self.progress.samples_skipped += 1;
                continue;
            }
            *self
                .progress
                .metric_counts
                .entry(sample.metric.to_string())
                .or_default() += 1;
            builder.push(sample);
        }
        let rows = builder.into_rows();
        let (Some(first), Some(last)) =
            (rows.first().map(|row| row.0), rows.last().map(|row| row.0))
        else {
            return Ok(());
        };
        let outcome =
            store::write_rows(self.pool, self.vehicle_id, self.import_id, self.mode, &rows).await?;
        self.progress.rows_written += outcome.written as i64;
        if outcome.written > 0 {
            self.progress.note_range(first, last);
        }
        Ok(())
    }

    /// Save progress; `true` when the caller asked to cancel.
    async fn report(&self) -> Result<bool, AppError> {
        store::report(self.pool, self.import_id, &self.progress).await
    }

    /// Refresh rollups for what was written and close the import.
    async fn close(self, outcome: Result<bool, AppError>) {
        let refresh = match (self.progress.range_start, self.progress.range_end) {
            (Some(start), Some(end)) => store::refresh_rollups(self.pool, start, end).await,
            _ => Ok(()),
        };
        let result = match (outcome, refresh) {
            (Ok(true), _) => store::finish(self.pool, self.import_id, "cancelled", None).await,
            (Ok(false), Ok(())) => {
                store::finish(self.pool, self.import_id, "completed", None).await
            }
            (Err(error), _) | (Ok(false), Err(error)) => {
                tracing::warn!(import_id = %self.import_id, error = %error, "history import failed");
                store::finish(
                    self.pool,
                    self.import_id,
                    "failed",
                    Some(&failure_message(&error)),
                )
                .await
            }
        };
        if let Err(error) = result {
            tracing::error!(import_id = %self.import_id, error = %error, "history import status could not be saved");
        }
    }
}

/// Run a Home Assistant import to the end.
pub async fn run_home_assistant(pool: PgPool, import: HistoryImport, plan: HomeAssistantPlan) {
    let mut writer = Writer {
        pool: &pool,
        vehicle_id: import.vehicle_id,
        import_id: import.id,
        mode: plan.mode,
        native_first: plan.native_first,
        progress: Progress::default(),
    };
    let outcome = import_home_assistant(&mut writer, &plan).await;
    writer.close(outcome).await;
    tracing::info!(import_id = %import.id, vehicle_id = %import.vehicle_id, "history import finished");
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
    for (start, end) in &history_windows {
        let mut lists = plan
            .home_assistant
            .history(&sensor_ids, *start, *end, false)
            .await?;
        lists.extend(
            plan.home_assistant
                .history(&tracker_ids, *start, *end, true)
                .await?,
        );
        let parsed = parse_history(&lists, &entities, &plan.metrics);
        writer.progress.samples_read += (parsed.samples.len() as u64 + parsed.rejected) as i64;
        writer.progress.samples_skipped += parsed.rejected as i64;
        for sample in &parsed.samples {
            first_raw.entry(sample.metric).or_insert(sample.ts);
        }
        writer.write(drop_repeats(parsed.samples)).await?;
        writer.progress.done += 1;
        if writer.report().await? {
            return Ok(true);
        }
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
        writer.progress.samples_read += (parsed.samples.len() as u64 + parsed.rejected) as i64;
        writer.progress.samples_skipped += parsed.rejected as i64;
        writer.write(parsed.samples).await?;
        writer.progress.done += 1;
        if writer.report().await? {
            session.close().await;
            return Ok(true);
        }
    }
    session.close().await;
    Ok(false)
}

/// A file import's parse summary, returned with the preview and the start.
#[derive(Debug, Serialize)]
pub struct FileSummary {
    pub read: usize,
    pub accepted: usize,
    pub rejected: usize,
    pub ignored: usize,
    pub errors: Vec<super::file_format::LineError>,
    pub first_ts: Option<DateTime<Utc>>,
    pub last_ts: Option<DateTime<Utc>>,
    /// Accepted samples that `mode` would skip because collected telemetry
    /// already covers their time.
    pub outside_mode: usize,
    pub metric_counts: std::collections::BTreeMap<&'static str, usize>,
}

pub fn summarize(
    parsed: &super::file_format::ParsedFile,
    mode: ImportMode,
    native_first: Option<DateTime<Utc>>,
) -> FileSummary {
    let mut metric_counts = std::collections::BTreeMap::new();
    let mut outside_mode = 0;
    for sample in &parsed.samples {
        *metric_counts.entry(sample.metric).or_default() += 1;
        if !eligible(mode, minute_of(sample.ts), native_first) {
            outside_mode += 1;
        }
    }
    FileSummary {
        read: parsed.read,
        accepted: parsed.samples.len(),
        rejected: parsed.rejected,
        ignored: parsed.ignored,
        errors: parsed.errors.clone(),
        first_ts: parsed.samples.iter().map(|sample| sample.ts).min(),
        last_ts: parsed.samples.iter().map(|sample| sample.ts).max(),
        outside_mode,
        metric_counts,
    }
}

/// Write a parsed file in batches, reporting progress between them.
pub async fn run_file(
    pool: PgPool,
    import: HistoryImport,
    mode: ImportMode,
    native_first: Option<DateTime<Utc>>,
    mut samples: Vec<Sample>,
    rejected: usize,
) {
    const SAMPLES_PER_BATCH: usize = 50_000;
    samples.sort_by_key(|sample| sample.ts);
    let mut writer = Writer {
        pool: &pool,
        vehicle_id: import.vehicle_id,
        import_id: import.id,
        mode,
        native_first,
        progress: Progress {
            phase: "Writing file history".into(),
            samples_read: (samples.len() + rejected) as i64,
            samples_skipped: rejected as i64,
            total: samples.len().div_ceil(SAMPLES_PER_BATCH) as i32,
            ..Progress::default()
        },
    };
    let mut outcome = Ok(false);
    let mut batches = Vec::new();
    while !samples.is_empty() {
        let rest = samples.split_off(samples.len().min(SAMPLES_PER_BATCH));
        batches.push(std::mem::replace(&mut samples, rest));
    }
    for batch in batches {
        if let Err(error) = writer.write(batch).await {
            outcome = Err(error);
            break;
        }
        writer.progress.done += 1;
        match writer.report().await {
            Ok(true) => {
                outcome = Ok(true);
                break;
            }
            Ok(false) => {}
            Err(error) => {
                outcome = Err(error);
                break;
            }
        }
    }
    writer.close(outcome).await;
    tracing::info!(import_id = %import.id, vehicle_id = %import.vehicle_id, "history file import finished");
}

/// Remove an import's rows in the background.
pub async fn run_undo(pool: PgPool, import: HistoryImport) {
    match store::run_undo(&pool, &import).await {
        Ok(removed) => {
            tracing::info!(import_id = %import.id, rows_removed = removed, "history import undone")
        }
        Err(error) => {
            tracing::warn!(import_id = %import.id, error = %error, "history import undo failed");
            if let Err(error) = store::fail_undo(&pool, import.id, &failure_message(&error)).await {
                tracing::error!(import_id = %import.id, error = %error, "history undo status could not be saved");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(text: &str) -> DateTime<Utc> {
        text.parse().unwrap()
    }

    #[test]
    fn before_native_ends_where_collection_starts() {
        let now = at("2026-12-13T00:00:00Z");
        let native = at("2025-06-01T00:00:00Z");
        let (start, end) =
            plan_range(ImportMode::BeforeNative, None, None, Some(native), now).unwrap();
        assert_eq!(start, default_start());
        assert_eq!(end, native);
        let (_, end) = plan_range(ImportMode::FillGaps, None, None, Some(native), now).unwrap();
        assert_eq!(end, now);
    }

    #[test]
    fn an_empty_range_explains_itself() {
        let now = at("2026-12-13T00:00:00Z");
        let native = at("2021-01-01T00:00:00Z");
        let error =
            plan_range(ImportMode::BeforeNative, None, None, Some(native), now).unwrap_err();
        assert!(matches!(error, AppError::Validation(message) if message.contains("fill gaps")));
        assert!(plan_range(ImportMode::FillGaps, Some(now), Some(now), None, now).is_err());
    }

    #[test]
    fn windows_cover_the_range_without_gaps() {
        let found = windows(at("2024-01-01T00:00:00Z"), at("2024-01-20T00:00:00Z"), 7);
        assert_eq!(found.len(), 3);
        assert_eq!(found[0].1, found[1].0);
        assert_eq!(found[2].1, at("2024-01-20T00:00:00Z"));
    }

    #[test]
    fn server_faults_are_not_shown_to_people() {
        let message = failure_message(&AppError::Internal(anyhow::anyhow!("secret detail")));
        assert!(!message.contains("secret"));
        let message = failure_message(&AppError::Validation("token refused".into()));
        assert_eq!(message, "token refused");
    }
}
