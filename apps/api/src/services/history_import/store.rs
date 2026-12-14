//! The `history_imports` ledger: create, progress, cancel, finish and undo.
//! Telemetry writes are in `telemetry_write`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{LazyLock, Mutex};
use std::time::Instant;

use chrono::{DateTime, Duration, Utc};
use serde::Serialize;
use sqlx::PgPool;
use uuid::Uuid;

use crate::errors::AppError;

use super::rows::ImportMode;
pub use super::telemetry_write::{refresh_rollups, write_rows, WriteOutcome};

/// An active import that has not reported progress for this long was
/// interrupted (for example by a restart) and no longer blocks a new one.
pub const STALE_AFTER_MINUTES: i32 = 15;
const INTERRUPTED_MESSAGE: &str =
    "Interrupted before finishing. Run it again; rows already written are kept and not duplicated.";
const MAX_ERROR_CHARS: usize = 500;

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct HistoryImport {
    pub id: Uuid,
    pub vehicle_id: Uuid,
    pub source: String,
    pub source_label: String,
    pub mode: String,
    pub metrics: Vec<String>,
    pub status: String,
    pub phase: Option<String>,
    pub progress_done: i32,
    pub progress_total: i32,
    pub samples_read: i64,
    pub rows_written: i64,
    pub samples_skipped: i64,
    pub metric_counts: serde_json::Value,
    pub range_start: Option<DateTime<Utc>>,
    pub range_end: Option<DateTime<Utc>>,
    pub error: Option<String>,
    pub cancel_requested: bool,
    pub created_at: DateTime<Utc>,
    pub started_at: DateTime<Utc>,
    pub finished_at: Option<DateTime<Utc>>,
    pub undone_at: Option<DateTime<Utc>>,
}

const COLUMNS: &str = "id, vehicle_id, source, source_label, mode, metrics, status, phase, \
    progress_done, progress_total, samples_read, rows_written, samples_skipped, metric_counts, \
    range_start, range_end, error, cancel_requested, created_at, started_at, finished_at, undone_at";

pub struct NewImport<'a> {
    pub vehicle_id: Uuid,
    pub created_by: Uuid,
    pub source: &'a str,
    pub source_label: &'a str,
    pub mode: ImportMode,
    pub metrics: Vec<String>,
    pub options: serde_json::Value,
}

/// Mark imports and undos that stopped reporting as interrupted. A running
/// job heartbeats while it works, so only one whose process died gets here.
/// Its rollup refresh stays pending (every write marks it) and is done by
/// [`refresh_pending_rollups`].
async fn expire_stale(pool: &PgPool, vehicle_id: Uuid) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE riviamigo.history_imports
         SET status = 'failed', phase = NULL,
             error = $2, finished_at = COALESCE(finished_at, now()), updated_at = now()
         WHERE vehicle_id = $1
           AND status IN ('running', 'undoing')
           AND updated_at < now() - ($3::int * interval '1 minute')",
    )
    .bind(vehicle_id)
    .bind(INTERRUPTED_MESSAGE)
    .bind(STALE_AFTER_MINUTES)
    .execute(pool)
    .await?;
    Ok(())
}

/// Record a new running import, refusing while another import or undo is
/// active for the vehicle.
pub async fn create(pool: &PgPool, new: NewImport<'_>) -> Result<HistoryImport, AppError> {
    expire_stale(pool, new.vehicle_id).await?;
    let sql = format!(
        "INSERT INTO riviamigo.history_imports
             (vehicle_id, created_by, source, source_label, mode, metrics, options, phase)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'Starting')
         RETURNING {COLUMNS}"
    );
    let result = sqlx::query_as::<_, HistoryImport>(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(new.vehicle_id)
        .bind(new.created_by)
        .bind(new.source)
        .bind(new.source_label)
        .bind(new.mode.as_str())
        .bind(&new.metrics)
        .bind(&new.options)
        .fetch_one(pool)
        .await;
    match result {
        Ok(import) => Ok(import),
        Err(sqlx::Error::Database(error)) if error.is_unique_violation() => {
            Err(AppError::Conflict(
                "another history import or undo is already running for this vehicle".into(),
            ))
        }
        Err(error) => Err(error.into()),
    }
}

pub async fn list(pool: &PgPool, vehicle_id: Uuid) -> Result<Vec<HistoryImport>, AppError> {
    expire_stale(pool, vehicle_id).await?;
    let sql = format!(
        "SELECT {COLUMNS} FROM riviamigo.history_imports
         WHERE vehicle_id = $1 ORDER BY created_at DESC LIMIT 50"
    );
    Ok(
        sqlx::query_as::<_, HistoryImport>(sqlx::AssertSqlSafe(sql.as_str()))
            .bind(vehicle_id)
            .fetch_all(pool)
            .await?,
    )
}

pub async fn get(
    pool: &PgPool,
    vehicle_id: Uuid,
    import_id: Uuid,
) -> Result<HistoryImport, AppError> {
    let sql = format!(
        "SELECT {COLUMNS} FROM riviamigo.history_imports WHERE vehicle_id = $1 AND id = $2"
    );
    sqlx::query_as::<_, HistoryImport>(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(vehicle_id)
        .bind(import_id)
        .fetch_optional(pool)
        .await?
        .ok_or(AppError::NotFound)
}

/// The vehicle's earliest collected (not imported) telemetry time.
///
/// Exact, but it walks every imported row older than the first collected one
/// (the unique `(vehicle_id, ts)` index does not carry `import_id`), so it is
/// used where an import is planned. The import list polls
/// [`native_first_ts_cached`] instead.
pub async fn native_first_ts(
    pool: &PgPool,
    vehicle_id: Uuid,
) -> Result<Option<DateTime<Utc>>, AppError> {
    let first: Option<DateTime<Utc>> = sqlx::query_scalar(
        "SELECT ts FROM timeseries.telemetry
         WHERE vehicle_id = $1 AND import_id IS NULL
         ORDER BY ts ASC LIMIT 1",
    )
    .bind(vehicle_id)
    .fetch_optional(pool)
    .await?;
    NATIVE_FIRST
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .insert(vehicle_id, (Instant::now(), first));
    Ok(first)
}

/// A time that may be unknown, such as one end of an import's range.
type MaybeTime = Option<DateTime<Utc>>;

/// How long the import list may show a remembered earliest collected time.
const NATIVE_FIRST_TTL: std::time::Duration = std::time::Duration::from_secs(10 * 60);

/// The earliest collected telemetry time per vehicle, as last computed.
/// Collection only ever adds later rows, so the value changes when a vehicle
/// collects its first row, or when an import or undo finishes (which forgets
/// it); the time limit covers the first case.
static NATIVE_FIRST: LazyLock<Mutex<HashMap<Uuid, (Instant, MaybeTime)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// [`native_first_ts`], remembered for a few minutes so a polling import list
/// does not walk the imported rows on every request.
pub async fn native_first_ts_cached(
    pool: &PgPool,
    vehicle_id: Uuid,
) -> Result<Option<DateTime<Utc>>, AppError> {
    let remembered = NATIVE_FIRST
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .get(&vehicle_id)
        .filter(|(at, _)| at.elapsed() < NATIVE_FIRST_TTL)
        .map(|(_, first)| *first);
    match remembered {
        Some(first) => Ok(first),
        None => native_first_ts(pool, vehicle_id).await,
    }
}

/// Forget the remembered earliest collected time after imported rows change.
pub fn forget_native_first(vehicle_id: Uuid) {
    NATIVE_FIRST
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .remove(&vehicle_id);
}

/// The vehicle's latest collected (not imported) telemetry time. Imported rows
/// are never later than it, so this reads only the newest index entries.
pub async fn native_last_ts(
    pool: &PgPool,
    vehicle_id: Uuid,
) -> Result<Option<DateTime<Utc>>, AppError> {
    Ok(sqlx::query_scalar(
        "SELECT ts FROM timeseries.telemetry
         WHERE vehicle_id = $1 AND import_id IS NULL
         ORDER BY ts DESC LIMIT 1",
    )
    .bind(vehicle_id)
    .fetch_optional(pool)
    .await?)
}

/// Progress counters reported while an import runs. The written time range
/// is not here: [`write_rows`] records it with every batch.
#[derive(Debug, Default, Clone)]
pub struct Progress {
    pub phase: String,
    pub done: i32,
    pub total: i32,
    pub samples_read: i64,
    pub rows_written: i64,
    pub samples_skipped: i64,
    pub metric_counts: BTreeMap<String, i64>,
}

/// Save progress and report whether the caller asked to cancel. An import
/// that is no longer `running` (it was marked interrupted) is told to stop.
pub async fn report(pool: &PgPool, import_id: Uuid, progress: &Progress) -> Result<bool, AppError> {
    let counts = serde_json::to_value(&progress.metric_counts).unwrap_or_default();
    let cancel: Option<bool> = sqlx::query_scalar(
        "UPDATE riviamigo.history_imports
         SET phase = $2, progress_done = $3, progress_total = $4, samples_read = $5,
             rows_written = $6, samples_skipped = $7, metric_counts = $8, updated_at = now()
         WHERE id = $1 AND status = 'running'
         RETURNING cancel_requested",
    )
    .bind(import_id)
    .bind(&progress.phase)
    .bind(progress.done.max(0))
    .bind(progress.total.max(0))
    .bind(progress.samples_read)
    .bind(progress.rows_written)
    .bind(progress.samples_skipped)
    .bind(counts)
    .fetch_optional(pool)
    .await?;
    Ok(cancel.unwrap_or(true))
}

/// Keep an active import or undo from looking interrupted while one long step
/// (a large rollup refresh, a slow Home Assistant answer) runs. Only touches
/// the row while it is still in `status`.
pub async fn heartbeat(pool: &PgPool, import_id: Uuid, status: &str) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE riviamigo.history_imports SET updated_at = now()
         WHERE id = $1 AND status = $2",
    )
    .bind(import_id)
    .bind(status)
    .execute(pool)
    .await?;
    Ok(())
}

/// The time range an import recorded, as saved by its writes.
pub async fn recorded_range(
    pool: &PgPool,
    import_id: Uuid,
) -> Result<(Option<DateTime<Utc>>, Option<DateTime<Utc>>), AppError> {
    Ok(
        sqlx::query_as(
            "SELECT range_start, range_end FROM riviamigo.history_imports WHERE id = $1",
        )
        .bind(import_id)
        .fetch_optional(pool)
        .await?
        .unwrap_or((None, None)),
    )
}

/// Close a running import with its final status. `rollups_refreshed` clears
/// the pending rollup refresh. Does nothing when the import is no longer
/// `running`: it was marked interrupted, and whatever runs now owns the row.
pub async fn finish(
    pool: &PgPool,
    import_id: Uuid,
    status: &str,
    error: Option<&str>,
    rollups_refreshed: bool,
) -> Result<bool, AppError> {
    let error = error.map(|error| error.chars().take(MAX_ERROR_CHARS).collect::<String>());
    let updated = sqlx::query(
        "UPDATE riviamigo.history_imports
         SET status = $2, error = $3, phase = NULL, finished_at = now(), updated_at = now(),
             rollups_pending = rollups_pending AND NOT $4
         WHERE id = $1 AND status = 'running'",
    )
    .bind(import_id)
    .bind(status)
    .bind(error)
    .bind(rollups_refreshed)
    .execute(pool)
    .await?;
    Ok(updated.rows_affected() > 0)
}

pub async fn request_cancel(
    pool: &PgPool,
    vehicle_id: Uuid,
    import_id: Uuid,
) -> Result<HistoryImport, AppError> {
    let updated = sqlx::query(
        "UPDATE riviamigo.history_imports SET cancel_requested = TRUE, updated_at = now()
         WHERE vehicle_id = $1 AND id = $2 AND status = 'running'",
    )
    .bind(vehicle_id)
    .bind(import_id)
    .execute(pool)
    .await?;
    let import = get(pool, vehicle_id, import_id).await?;
    if updated.rows_affected() == 0 {
        return Err(AppError::Conflict(
            "only a running import can be cancelled".into(),
        ));
    }
    Ok(import)
}

/// Claim an import for undo. Refused while it, or another import, runs.
pub async fn claim_undo(
    pool: &PgPool,
    vehicle_id: Uuid,
    import_id: Uuid,
) -> Result<HistoryImport, AppError> {
    expire_stale(pool, vehicle_id).await?;
    let current = get(pool, vehicle_id, import_id).await?;
    match current.status.as_str() {
        "running" => {
            return Err(AppError::Conflict(
                "cancel the import before undoing it".into(),
            ))
        }
        "undoing" | "undone" => {
            return Err(AppError::Conflict("this import is already undone".into()))
        }
        _ => {}
    }
    let sql = format!(
        "UPDATE riviamigo.history_imports
         SET status = 'undoing', phase = 'Removing imported rows', error = NULL,
             cancel_requested = FALSE, updated_at = now(),
             rollups_pending = rollups_pending OR range_start IS NOT NULL
         WHERE vehicle_id = $1 AND id = $2 AND status IN ('completed', 'failed', 'cancelled')
         RETURNING {COLUMNS}"
    );
    let result = sqlx::query_as::<_, HistoryImport>(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(vehicle_id)
        .bind(import_id)
        .fetch_optional(pool)
        .await;
    match result {
        Ok(Some(import)) => Ok(import),
        Ok(None) => Err(AppError::Conflict(
            "this import cannot be undone right now".into(),
        )),
        Err(sqlx::Error::Database(error)) if error.is_unique_violation() => {
            Err(AppError::Conflict(
                "another history import or undo is already running for this vehicle".into(),
            ))
        }
        Err(error) => Err(error.into()),
    }
}

/// Delete an import's rows in monthly slices, refresh the rollups and close
/// the undo. Collected rows are never matched because their `import_id` is
/// NULL. An import that recorded no range wrote nothing and is closed at once.
pub async fn run_undo(pool: &PgPool, import: &HistoryImport) -> Result<u64, AppError> {
    let (start, end) = recorded_range(pool, import.id).await?;
    let mut removed = 0;
    if let (Some(start), Some(end)) = (start, end) {
        let mut slice_start = start;
        while slice_start <= end {
            let slice_end = (slice_start + Duration::days(31)).min(end + Duration::seconds(1));
            removed += sqlx::query(
                "DELETE FROM timeseries.telemetry
                 WHERE vehicle_id = $1 AND import_id = $2 AND ts >= $3 AND ts < $4",
            )
            .bind(import.vehicle_id)
            .bind(import.id)
            .bind(slice_start)
            .bind(slice_end)
            .execute(pool)
            .await?
            .rows_affected();
            heartbeat(pool, import.id, "undoing").await?;
            slice_start = slice_end;
        }
        refresh_rollups(pool, start, end).await?;
    }
    let closed = sqlx::query(
        "UPDATE riviamigo.history_imports
         SET status = 'undone', phase = NULL, undone_at = now(), updated_at = now(),
             rollups_pending = FALSE
         WHERE id = $1 AND status = 'undoing'",
    )
    .bind(import.id)
    .execute(pool)
    .await?;
    forget_native_first(import.vehicle_id);
    if closed.rows_affected() == 0 {
        return Err(AppError::Conflict(
            "The undo was interrupted. Undo the import again.".into(),
        ));
    }
    Ok(removed)
}

/// Return an undo that failed to the state it can be retried from. The rollup
/// refresh stays pending.
pub async fn fail_undo(pool: &PgPool, import_id: Uuid, error: &str) -> Result<(), AppError> {
    let error: String = error.chars().take(MAX_ERROR_CHARS).collect();
    sqlx::query(
        "UPDATE riviamigo.history_imports
         SET status = 'failed', phase = NULL, error = $2, updated_at = now()
         WHERE id = $1 AND status = 'undoing'",
    )
    .bind(import_id)
    .bind(format!("Undo did not finish: {error}"))
    .execute(pool)
    .await?;
    Ok(())
}

/// Imports whose pending rollup refresh is being done by this process.
static REFRESHING: LazyLock<Mutex<HashSet<Uuid>>> = LazyLock::new(|| Mutex::new(HashSet::new()));

/// Refresh the rollups of a vehicle's stopped imports and undos that never
/// finished their refresh (they were interrupted, or the refresh failed), and
/// clear the mark. Active ones refresh when they close. Returns how many were
/// refreshed.
pub async fn refresh_pending_rollups(pool: &PgPool, vehicle_id: Uuid) -> Result<usize, AppError> {
    let pending: Vec<(Uuid, MaybeTime, MaybeTime)> = sqlx::query_as(
        "SELECT id, range_start, range_end FROM riviamigo.history_imports
         WHERE vehicle_id = $1 AND rollups_pending
           AND status NOT IN ('running', 'undoing')",
    )
    .bind(vehicle_id)
    .fetch_all(pool)
    .await?;
    let mut refreshed = 0;
    for (import_id, start, end) in pending {
        if !REFRESHING
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(import_id)
        {
            continue;
        }
        let result = async {
            if let (Some(start), Some(end)) = (start, end) {
                refresh_rollups(pool, start, end).await?;
            }
            sqlx::query(
                "UPDATE riviamigo.history_imports SET rollups_pending = FALSE
                 WHERE id = $1 AND status NOT IN ('running', 'undoing')",
            )
            .bind(import_id)
            .execute(pool)
            .await?;
            Ok::<_, AppError>(())
        }
        .await;
        REFRESHING
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&import_id);
        result?;
        refreshed += 1;
    }
    Ok(refreshed)
}
