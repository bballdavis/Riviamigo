//! Retry the rollup refresh of imports and undos that stopped before theirs
//! finished: they were interrupted, or the refresh failed.
//!
//! A retry claims an import through a lease in the database, so only one
//! process refreshes it at a time, and clears the pending mark only if the
//! import's `rollups_generation` is unchanged. Every write and every undo
//! bumps the generation, so a refresh that raced with an undo (or with an
//! undo that failed after deleting rows) leaves the mark for the next retry
//! instead of hiding stale rollups. A refresh that fails keeps its lease as
//! a growing backoff (see [`settle`]).

use chrono::{DateTime, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use super::heartbeat::{keep_alive, HEARTBEAT};
use super::store::{refresh_rollups, STALE_AFTER_MINUTES};
use crate::errors::AppError;

/// An import this process claimed for a rollup refresh.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct PendingRefresh {
    pub id: Uuid,
    pub range_start: Option<DateTime<Utc>>,
    pub range_end: Option<DateTime<Utc>>,
    /// The generation the refresh covers.
    pub rollups_generation: i64,
}

/// Claim a vehicle's stopped imports whose refresh is pending and not held by
/// another process. Active imports and undos refresh when they close.
pub async fn claim_pending(
    pool: &PgPool,
    vehicle_id: Uuid,
) -> Result<Vec<PendingRefresh>, AppError> {
    Ok(sqlx::query_as(
        "UPDATE riviamigo.history_imports
         SET rollups_claimed_until = now() + ($2::int * interval '1 minute')
         WHERE vehicle_id = $1 AND rollups_pending
           AND status NOT IN ('running', 'undoing')
           AND (rollups_claimed_until IS NULL OR rollups_claimed_until < now())
         RETURNING id, range_start, range_end, rollups_generation",
    )
    .bind(vehicle_id)
    .bind(STALE_AFTER_MINUTES)
    .fetch_all(pool)
    .await?)
}

/// Extend a claim while its refresh runs. `false` once the claim is gone.
async fn renew(pool: &PgPool, import_id: Uuid) -> Result<bool, AppError> {
    let updated = sqlx::query(
        "UPDATE riviamigo.history_imports
         SET rollups_claimed_until = now() + ($2::int * interval '1 minute')
         WHERE id = $1 AND rollups_claimed_until IS NOT NULL",
    )
    .bind(import_id)
    .bind(STALE_AFTER_MINUTES)
    .execute(pool)
    .await?;
    Ok(updated.rows_affected() > 0)
}

/// A failed refresh is not retried for at least this long.
pub const RETRY_BACKOFF_MINUTES: i32 = 15;
/// The longest wait between retries of a refresh that keeps failing.
pub const MAX_RETRY_BACKOFF_MINUTES: i32 = 240;

/// Release a claim after its refresh. With `refreshed`, the pending mark is
/// cleared unless a write or undo bumped the generation (or started) since
/// the claim, and the claim is dropped so a raced refresh is retried at once.
/// Returns whether the mark was cleared.
///
/// A failed refresh keeps its claim as a backoff, so the polling import list
/// and every restart do not retry a refresh over years back to back. The
/// wait is a quarter of the time since the import stopped (its last status
/// change), between [`RETRY_BACKOFF_MINUTES`] and
/// [`MAX_RETRY_BACKOFF_MINUTES`]: each retry that fails again waits longer.
pub async fn settle(
    pool: &PgPool,
    claim: &PendingRefresh,
    refreshed: bool,
) -> Result<bool, AppError> {
    let cleared: Option<bool> = sqlx::query_scalar(
        "UPDATE riviamigo.history_imports
         SET rollups_claimed_until = CASE WHEN $3 THEN NULL ELSE now() + LEAST(
                 $5::int * interval '1 minute',
                 GREATEST($4::int * interval '1 minute', (now() - updated_at) / 4)
             ) END,
             rollups_pending = rollups_pending
                 AND NOT ($3 AND rollups_generation = $2
                          AND status NOT IN ('running', 'undoing'))
         WHERE id = $1
         RETURNING NOT rollups_pending",
    )
    .bind(claim.id)
    .bind(claim.rollups_generation)
    .bind(refreshed)
    .bind(RETRY_BACKOFF_MINUTES)
    .bind(MAX_RETRY_BACKOFF_MINUTES)
    .fetch_optional(pool)
    .await?;
    Ok(cleared.unwrap_or(false))
}

/// Refresh one claimed import's rollups and settle the claim.
pub async fn refresh_claimed(pool: &PgPool, claim: &PendingRefresh) -> Result<bool, AppError> {
    let renewing = {
        let pool = pool.clone();
        let import_id = claim.id;
        keep_alive(import_id, HEARTBEAT, move || {
            let pool = pool.clone();
            async move { renew(&pool, import_id).await }
        })
    };
    let result = match (claim.range_start, claim.range_end) {
        (Some(start), Some(end)) => refresh_rollups(pool, start, end).await,
        _ => Ok(()),
    };
    drop(renewing);
    let cleared = settle(pool, claim, result.is_ok()).await?;
    result.map(|()| cleared)
}

/// Refresh the rollups of a vehicle's stopped imports and undos that never
/// finished their refresh, and clear the mark. Returns how many were cleared.
pub async fn refresh_pending_rollups(pool: &PgPool, vehicle_id: Uuid) -> Result<usize, AppError> {
    let mut cleared = 0;
    let mut first_error = None;
    for claim in claim_pending(pool, vehicle_id).await? {
        match refresh_claimed(pool, &claim).await {
            Ok(true) => cleared += 1,
            Ok(false) => {}
            Err(error) => {
                first_error.get_or_insert(error);
            }
        }
    }
    match first_error {
        Some(error) => Err(error),
        None => Ok(cleared),
    }
}

/// Vehicles with an import whose rollup refresh is still pending.
pub async fn vehicles_with_pending(pool: &PgPool) -> Result<Vec<Uuid>, AppError> {
    Ok(sqlx::query_scalar(
        "SELECT DISTINCT vehicle_id FROM riviamigo.history_imports
         WHERE rollups_pending AND status NOT IN ('running', 'undoing')",
    )
    .fetch_all(pool)
    .await?)
}

/// At startup, retry every pending refresh in the background, so rollups an
/// import or undo left stale before a restart do not wait for someone to open
/// the import list.
pub fn start_startup_sweep(pool: PgPool) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let vehicles = match vehicles_with_pending(&pool).await {
            Ok(vehicles) => vehicles,
            Err(error) => {
                tracing::warn!(error = %error, "history import rollup sweep could not start");
                return;
            }
        };
        for vehicle_id in vehicles {
            match refresh_pending_rollups(&pool, vehicle_id).await {
                Ok(refreshed) => {
                    tracing::info!(vehicle_id = %vehicle_id, imports = refreshed, "history import rollups refreshed at startup")
                }
                Err(error) => {
                    tracing::warn!(vehicle_id = %vehicle_id, error = %error, "history import rollup refresh failed")
                }
            }
        }
    })
}
