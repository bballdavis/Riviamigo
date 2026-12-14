//! Plan and run history imports in the background: Home Assistant imports,
//! file imports and undo. The runners live in `home_assistant::import` and
//! `file_import`; their shared write path is in `writer`.

use std::future::Future;
use std::sync::{Arc, LazyLock};

use chrono::{DateTime, Duration, SecondsFormat, TimeZone, Utc};
use serde_json::{Map, Value};
use sqlx::PgPool;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use uuid::Uuid;

use super::heartbeat::spawn_heartbeat;
use super::home_assistant::discovery::{self, Discovery};
use super::home_assistant::HomeAssistant;
use super::rollups;
use super::rows::{minute_of, ImportMode, NativeSpan};
use super::store::{self, HistoryImport};
use crate::errors::AppError;

pub use super::file_import::{run_file, scan_file, FileImport, FileScan, FileSummary};
pub use super::home_assistant::import::{run_home_assistant, HomeAssistantPlan};

/// At most this many history imports and undos run at once on this server,
/// across all vehicles. Each one holds its slot from before its ledger row
/// is created (or claimed for undo) until its background task ends, so no
/// row is `running` or `undoing` without a job working on it and
/// heartbeating; a request that finds no free slot is refused.
pub const MAX_CONCURRENT_JOBS: usize = 2;

const BUSY_MESSAGE: &str = "Two history imports or undos are already running on this server. \
     Try again when one of them finishes.";

static JOB_SLOTS: LazyLock<Arc<Semaphore>> =
    LazyLock::new(|| Arc::new(Semaphore::new(MAX_CONCURRENT_JOBS)));

/// A reserved place for one import or undo. Dropping it frees the place,
/// also when the job fails or panics.
#[must_use = "the slot is freed as soon as it drops"]
pub struct JobSlot {
    _permit: OwnedSemaphorePermit,
}

fn reserve_from(slots: &Arc<Semaphore>) -> Result<JobSlot, AppError> {
    slots
        .clone()
        .try_acquire_owned()
        .map(|permit| JobSlot { _permit: permit })
        .map_err(|_| AppError::Conflict(BUSY_MESSAGE.into()))
}

/// Reserve a slot for an import or undo, or refuse when
/// [`MAX_CONCURRENT_JOBS`] already run. Reserve before creating or claiming
/// the ledger row.
pub fn reserve_slot() -> Result<JobSlot, AppError> {
    reserve_from(&JOB_SLOTS)
}

/// Run `job` in the background, holding `slot` until it ends.
pub fn spawn_with_slot<F>(slot: JobSlot, job: F)
where
    F: Future<Output = ()> + Send + 'static,
{
    tokio::spawn(async move {
        let _slot = slot;
        job.await;
    });
}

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

pub(crate) fn windows(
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

/// Refresh, in the background, the rollups of a vehicle's stopped imports
/// whose refresh never finished (see [`rollups::refresh_pending_rollups`]).
pub fn refresh_pending_in_background(pool: PgPool, vehicle_id: Uuid) {
    tokio::spawn(async move {
        match rollups::refresh_pending_rollups(&pool, vehicle_id).await {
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

/// Remove an import's rows in the background.
pub async fn run_undo(pool: PgPool, import: HistoryImport) {
    let _heartbeat = spawn_heartbeat(pool.clone(), import.id, "undoing");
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

    #[tokio::test]
    async fn job_slots_are_capped_and_freed_when_a_job_ends() {
        let slots = Arc::new(Semaphore::new(MAX_CONCURRENT_JOBS));
        let first = reserve_from(&slots).unwrap();
        let second = reserve_from(&slots).unwrap();
        let refused = reserve_from(&slots).err().unwrap();
        assert!(
            matches!(refused, AppError::Conflict(message) if message.contains("Two history imports"))
        );
        drop(first);
        let (done, finished) = tokio::sync::oneshot::channel();
        spawn_with_slot(reserve_from(&slots).unwrap(), async move {
            let _ = done.send(());
        });
        finished.await.unwrap();
        tokio::task::yield_now().await;
        // The finished job freed its slot; `second` still holds the other.
        let third = reserve_from(&slots).unwrap();
        assert!(reserve_from(&slots).is_err());
        drop((second, third));
    }

    #[test]
    fn server_faults_are_not_shown_to_people() {
        let message = failure_message(&AppError::Internal(anyhow::anyhow!("secret detail")));
        assert!(!message.contains("secret"));
        let message = failure_message(&AppError::Validation("token refused".into()));
        assert_eq!(message, "token refused");
    }
}
