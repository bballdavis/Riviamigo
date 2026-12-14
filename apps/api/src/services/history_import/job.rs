//! Plan and run history imports in the background: Home Assistant imports,
//! file imports and undo.

use std::collections::{BTreeMap, HashMap};

use chrono::{DateTime, Duration, NaiveDate, SecondsFormat, TimeZone, Utc};
use serde::Serialize;
use serde_json::{json, Map, Value};
use sqlx::PgPool;
use uuid::Uuid;

use super::catalog::MetricDef;
use super::file_format::{self, FileFormat, LineError};
use super::home_assistant::discovery::{self, DiscoveredEntity, DiscoveredVehicle, Discovery};
use super::home_assistant::history::{
    list_entity, parse_history, parse_statistics, statistic_targets, statistics_types,
    statistics_units, HistoryState, WindowUnit,
};
use super::home_assistant::HomeAssistant;
use super::rows::{
    drop_repeats, eligible, minute_of, ImportMode, NativeSpan, OdometerGuard, RowBuilder, Sample,
};
use super::store::{self, HistoryImport, Progress};
use crate::errors::AppError;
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
/// How often a running job marks itself alive, well inside
/// [`store::STALE_AFTER_MINUTES`].
const HEARTBEAT: std::time::Duration = std::time::Duration::from_secs(60);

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
///
/// `before_native` ends at the first collected row. `fill_gaps` ends at the
/// latest collected row, so imported history never reads as the newest
/// telemetry.
pub fn plan_range(
    mode: ImportMode,
    start: Option<DateTime<Utc>>,
    end: Option<DateTime<Utc>>,
    native: NativeSpan,
    now: DateTime<Utc>,
) -> Result<(DateTime<Utc>, DateTime<Utc>), AppError> {
    let start = start.unwrap_or_else(default_start).max(default_start());
    let mut end = end.unwrap_or(now).min(now);
    let bound = match mode {
        ImportMode::BeforeNative => native.first,
        // The last collected minute itself is still eligible.
        ImportMode::FillGaps => native
            .last
            .map(|last| minute_of(last) + Duration::minutes(1)),
    };
    if let Some(bound) = bound {
        end = end.min(bound);
    }
    let native_first = native.first;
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
    pub native: NativeSpan,
    pub use_statistics: bool,
}

/// Keep `import_id` from looking interrupted while the job runs: long steps
/// such as a rollup refresh over years of history report nothing for many
/// minutes. Stops by itself once the row leaves `status`; abort it when the job
/// ends.
fn spawn_heartbeat(
    pool: PgPool,
    import_id: Uuid,
    status: &'static str,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(HEARTBEAT);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        interval.tick().await;
        loop {
            interval.tick().await;
            if let Err(error) = store::heartbeat(&pool, import_id, status).await {
                tracing::warn!(import_id = %import_id, error = %error, "history import heartbeat failed");
            }
        }
    })
}

/// Refresh, in the background, the rollups of a vehicle's stopped imports
/// whose refresh never finished (see [`store::refresh_pending_rollups`]).
pub fn refresh_pending_in_background(pool: PgPool, vehicle_id: Uuid) {
    tokio::spawn(async move {
        match store::refresh_pending_rollups(&pool, vehicle_id).await {
            Ok(0) => {}
            Ok(refreshed) => {
                tracing::info!(vehicle_id = %vehicle_id, imports = refreshed, "history import rollups refreshed")
            }
            Err(error) => {
                tracing::warn!(vehicle_id = %vehicle_id, error = %error, "history import rollup refresh failed")
            }
        }
    });
}

/// Normalize, filter and write one batch of samples.
struct Writer<'a> {
    pool: &'a PgPool,
    vehicle_id: Uuid,
    import_id: Uuid,
    mode: ImportMode,
    native: NativeSpan,
    progress: Progress,
}

impl Writer<'_> {
    async fn write(&mut self, samples: Vec<Sample>) -> Result<(), AppError> {
        let mut builder = RowBuilder::default();
        for sample in samples {
            if !eligible(self.mode, minute_of(sample.ts), self.native) {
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
        if rows.is_empty() {
            return Ok(());
        }
        let outcome =
            store::write_rows(self.pool, self.vehicle_id, self.import_id, self.mode, &rows).await?;
        self.progress.rows_written += outcome.written as i64;
        Ok(())
    }

    /// Count samples the odometer guard refused.
    fn refuse(&mut self, refused: u64) {
        self.progress.samples_skipped += refused as i64;
    }

    /// Save progress; `true` when the caller asked to cancel, or the import was
    /// marked interrupted and must stop.
    async fn report(&self) -> Result<bool, AppError> {
        store::report(self.pool, self.import_id, &self.progress).await
    }

    /// Refresh the rollups over everything this import recorded, whatever the
    /// outcome (a re-run that wrote nothing new still refreshes what an
    /// interrupted run left), and close the import.
    async fn close(self, outcome: Result<bool, AppError>) {
        let refresh = match store::recorded_range(self.pool, self.import_id).await {
            Ok((Some(start), Some(end))) => store::refresh_rollups(self.pool, start, end).await,
            Ok(_) => Ok(()),
            Err(error) => Err(error),
        };
        if let Err(error) = &refresh {
            tracing::warn!(import_id = %self.import_id, error = %error, "history import rollup refresh failed; it stays pending");
        }
        let refreshed = refresh.is_ok();
        let result = match (outcome, refresh) {
            (Ok(true), _) => {
                store::finish(self.pool, self.import_id, "cancelled", None, refreshed).await
            }
            (Ok(false), Ok(())) => {
                store::finish(self.pool, self.import_id, "completed", None, refreshed).await
            }
            (Err(error), _) | (Ok(false), Err(error)) => {
                tracing::warn!(import_id = %self.import_id, error = %error, "history import failed");
                store::finish(
                    self.pool,
                    self.import_id,
                    "failed",
                    Some(&failure_message(&error)),
                    refreshed,
                )
                .await
            }
        };
        store::forget_native_first(self.vehicle_id);
        match result {
            Ok(true) => {}
            Ok(false) => {
                tracing::warn!(import_id = %self.import_id, "history import was marked interrupted before it finished")
            }
            Err(error) => {
                tracing::error!(import_id = %self.import_id, error = %error, "history import status could not be saved")
            }
        }
    }
}

/// Run a Home Assistant import to the end.
pub async fn run_home_assistant(pool: PgPool, import: HistoryImport, plan: HomeAssistantPlan) {
    let heartbeat = spawn_heartbeat(pool.clone(), import.id, "running");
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
    heartbeat.abort();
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
async fn unit_change(
    home_assistant: &HomeAssistant,
    entity_id: &str,
    start: DateTime<Utc>,
    from: String,
    end: DateTime<Utc>,
    to: String,
) -> Result<WindowUnit, AppError> {
    let ids = [entity_id.to_string()];
    let (mut low, mut high) = (start, end);
    for _ in 0..UNIT_PROBES {
        if high - low <= Duration::seconds(1) {
            break;
        }
        let middle = low + (high - low) / 2;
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
            for sample in &samples {
                first_raw.entry(sample.metric).or_insert(sample.ts);
            }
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
    Ok(false)
}

/// A file import's parse summary, returned with the preview and the start.
#[derive(Debug, Clone, Serialize)]
pub struct FileSummary {
    pub read: usize,
    pub accepted: usize,
    pub rejected: usize,
    pub ignored: usize,
    pub errors: Vec<LineError>,
    pub first_ts: Option<DateTime<Utc>>,
    pub last_ts: Option<DateTime<Utc>>,
    /// Accepted samples that `mode` would skip because collected telemetry
    /// already covers their time.
    pub outside_mode: usize,
    pub metric_counts: BTreeMap<&'static str, usize>,
}

/// Samples per insert batch of a file import.
const FILE_SAMPLES_PER_BATCH: usize = 50_000;
/// About this many samples are held in memory at once while a file imports.
const FILE_SAMPLES_PER_PASS: usize = 500_000;

/// A checked import file: its summary, and the time slices it is written in.
/// The samples themselves are not kept; each slice is read from the file
/// again when it is written, so memory holds the file plus one slice.
#[derive(Debug)]
pub struct FileScan {
    pub summary: FileSummary,
    /// `[start, end)` slices of whole UTC days, oldest first, each with about
    /// [`FILE_SAMPLES_PER_PASS`] samples (one day can hold more).
    passes: Vec<(DateTime<Utc>, DateTime<Utc>, usize)>,
}

/// Read a file once without keeping its samples: count what it holds and plan
/// the slices it is written in.
pub fn scan_file(
    format: FileFormat,
    body: &[u8],
    selected: &[&'static MetricDef],
    mode: ImportMode,
    native: NativeSpan,
) -> Result<FileScan, String> {
    let mut metric_counts: BTreeMap<&'static str, usize> = BTreeMap::new();
    let mut outside_mode = 0;
    let mut accepted = 0;
    let mut first_ts: Option<DateTime<Utc>> = None;
    let mut last_ts: Option<DateTime<Utc>> = None;
    let mut days: BTreeMap<NaiveDate, usize> = BTreeMap::new();
    let stats = file_format::parse_each(format, body, selected, &mut |sample| {
        accepted += 1;
        *metric_counts.entry(sample.metric).or_default() += 1;
        if !eligible(mode, minute_of(sample.ts), native) {
            outside_mode += 1;
        }
        first_ts = Some(first_ts.map_or(sample.ts, |first| first.min(sample.ts)));
        last_ts = Some(last_ts.map_or(sample.ts, |last| last.max(sample.ts)));
        *days.entry(sample.ts.date_naive()).or_default() += 1;
    })?;
    let mut passes = Vec::new();
    let mut current: Option<(NaiveDate, usize)> = None;
    let day_start = |day: NaiveDate| day.and_hms_opt(0, 0, 0).unwrap().and_utc();
    let last_day = days.keys().next_back().copied();
    for (day, count) in days {
        let (start, held) = current.get_or_insert((day, 0));
        *held += count;
        if *held >= FILE_SAMPLES_PER_PASS {
            passes.push((day_start(*start), day_start(day) + Duration::days(1), *held));
            current = None;
        }
    }
    if let (Some((start, held)), Some(last_day)) = (current, last_day) {
        passes.push((
            day_start(start),
            day_start(last_day) + Duration::days(1),
            held,
        ));
    }
    Ok(FileScan {
        summary: FileSummary {
            read: stats.read,
            accepted,
            rejected: stats.rejected,
            ignored: stats.ignored,
            errors: stats.errors,
            first_ts,
            last_ts,
            outside_mode,
            metric_counts,
        },
        passes,
    })
}

/// A file import ready to run: the raw file, kept until the job ends.
pub struct FileImport<B> {
    pub format: FileFormat,
    pub body: B,
    pub selected: Vec<&'static MetricDef>,
    pub scan: FileScan,
}

/// Write a scanned file slice by slice, in time order, reporting progress
/// between insert batches.
pub async fn run_file<B>(
    pool: PgPool,
    import: HistoryImport,
    mode: ImportMode,
    native: NativeSpan,
    file: FileImport<B>,
) where
    B: AsRef<[u8]> + Clone + Send + Sync + 'static,
{
    let heartbeat = spawn_heartbeat(pool.clone(), import.id, "running");
    let summary = &file.scan.summary;
    let mut writer = Writer {
        pool: &pool,
        vehicle_id: import.vehicle_id,
        import_id: import.id,
        mode,
        native,
        progress: Progress {
            phase: "Writing file history".into(),
            samples_read: (summary.accepted + summary.rejected) as i64,
            samples_skipped: summary.rejected as i64,
            total: file
                .scan
                .passes
                .iter()
                .map(|(_, _, count)| count.div_ceil(FILE_SAMPLES_PER_BATCH).max(1))
                .sum::<usize>() as i32,
            ..Progress::default()
        },
    };
    let outcome = write_file(&mut writer, &file).await;
    writer.close(outcome).await;
    heartbeat.abort();
    tracing::info!(import_id = %import.id, vehicle_id = %import.vehicle_id, "history file import finished");
}

async fn write_file<B>(writer: &mut Writer<'_>, file: &FileImport<B>) -> Result<bool, AppError>
where
    B: AsRef<[u8]> + Clone + Send + Sync + 'static,
{
    let mut odometer = OdometerGuard::default();
    for &(start, end, _) in &file.scan.passes {
        let body = file.body.clone();
        let selected = file.selected.clone();
        let format = file.format;
        let mut samples = tokio::task::spawn_blocking(move || {
            let mut samples = Vec::new();
            file_format::parse_each(format, body.as_ref(), &selected, &mut |sample| {
                if sample.ts >= start && sample.ts < end {
                    samples.push(sample);
                }
            })
            .map(|_| samples)
        })
        .await
        .map_err(|error| AppError::Internal(error.into()))?
        .map_err(AppError::Validation)?;
        samples.sort_by_key(|sample| sample.ts);
        let (samples, refused) = odometer.filter(samples);
        writer.refuse(refused);
        let mut samples = samples.into_iter().peekable();
        while samples.peek().is_some() {
            let batch: Vec<Sample> = samples.by_ref().take(FILE_SAMPLES_PER_BATCH).collect();
            writer.write(batch).await?;
            writer.progress.done += 1;
            if writer.report().await? {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// Remove an import's rows in the background.
pub async fn run_undo(pool: PgPool, import: HistoryImport) {
    let heartbeat = spawn_heartbeat(pool.clone(), import.id, "undoing");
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
    heartbeat.abort();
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
        let span = NativeSpan {
            first: Some(native),
            last: Some(at("2026-12-01T10:15:30Z")),
        };
        let (start, end) = plan_range(ImportMode::BeforeNative, None, None, span, now).unwrap();
        assert_eq!(start, default_start());
        assert_eq!(end, native);
        // Fill gaps stops after the latest collected minute, not at now.
        let (_, end) = plan_range(ImportMode::FillGaps, None, None, span, now).unwrap();
        assert_eq!(end, at("2026-12-01T10:16:00Z"));
        let (_, end) =
            plan_range(ImportMode::FillGaps, None, None, NativeSpan::default(), now).unwrap();
        assert_eq!(end, now);
    }

    #[test]
    fn a_file_is_written_in_day_aligned_passes() {
        let all: Vec<_> = crate::services::history_import::catalog::METRICS
            .iter()
            .collect();
        let csv = "timestamp,metric,value\n\
                   2024-01-01T10:00:00Z,battery_level,80\n\
                   2024-01-03T10:00:00Z,battery_level,79\n\
                   2024-01-03T23:59:00Z,battery_level,78\n\
                   2024-01-02T10:00:00Z,battery_level,81\n";
        let native = NativeSpan {
            first: Some(at("2024-01-03T00:00:00Z")),
            last: None,
        };
        let scan = scan_file(
            FileFormat::Csv,
            csv.as_bytes(),
            &all,
            ImportMode::BeforeNative,
            native,
        )
        .unwrap();
        assert_eq!(scan.summary.accepted, 4);
        assert_eq!(scan.summary.outside_mode, 2);
        assert_eq!(scan.summary.first_ts, Some(at("2024-01-01T10:00:00Z")));
        assert_eq!(
            scan.passes,
            vec![(at("2024-01-01T00:00:00Z"), at("2024-01-04T00:00:00Z"), 4)]
        );
    }

    #[test]
    fn an_empty_range_explains_itself() {
        let now = at("2026-12-13T00:00:00Z");
        let native = at("2021-01-01T00:00:00Z");
        let span = NativeSpan {
            first: Some(native),
            last: Some(native),
        };
        let error = plan_range(ImportMode::BeforeNative, None, None, span, now).unwrap_err();
        assert!(matches!(error, AppError::Validation(message) if message.contains("fill gaps")));
        assert!(plan_range(
            ImportMode::FillGaps,
            Some(now),
            Some(now),
            NativeSpan::default(),
            now
        )
        .is_err());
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
