//! Vehicle health endpoint — returns tire pressures, software version history,
//! closure states, and thermal event counts.

use axum::{
    extract::{Path, State},
    routing::{get, post},
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

use crate::{
    db::{users::require_admin_or_super_user, vehicles::require_vehicle_read_access},
    errors::AppError,
    middleware::auth::{require_vehicle_access, AppState, AuthUser},
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/vehicles/{vehicle_id}/health", get(health))
        .route(
            "/admin/charge-session-repairs/{journal_id}/rollback",
            post(rollback_repair),
        )
}

async fn rollback_repair(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(journal_id): Path<i64>,
) -> Result<Json<serde_json::Value>, AppError> {
    require_admin_or_super_user(&state.pool, auth.user_id).await?;
    crate::services::charge_session_repair::rollback_repair(&state.pool, journal_id)
        .await
        .map_err(|error| AppError::Conflict(error.to_string()))?;
    tracing::info!(user_id = %auth.user_id, journal_id, "charge session repair rolled back");
    Ok(Json(
        serde_json::json!({ "journal_id": journal_id, "status": "reverted" }),
    ))
}

#[derive(Serialize)]
struct HealthResponse {
    vehicle_id: Uuid,
    vehicle: HealthVehicle,
    generated_at: DateTime<Utc>,
    runtime: Option<RuntimeHealth>,
    latest: Option<LatestHealthTelemetry>,
    tires: Option<TirePressures>,
    closures: Option<Closures>,
    current_software_version: Option<String>,
    ota_release_notes_url: Option<String>,
    software_history: Vec<SoftwareEntry>,
    thermal_events_30d: i64,
    extended_telemetry: ExtendedTelemetry,
}

#[derive(Serialize, sqlx::FromRow)]
struct HealthVehicle {
    name: Option<String>,
    model: String,
    trim: Option<String>,
    vin: Option<String>,
    ota_release_notes_url: Option<String>,
}

#[derive(Serialize, sqlx::FromRow)]
struct RuntimeHealth {
    is_online: Option<bool>,
    last_event_at: Option<DateTime<Utc>>,
    worker_health: Option<String>,
    worker_health_msg: Option<String>,
    auth_state: Option<String>,
    auth_reason_code: Option<String>,
    updated_at: DateTime<Utc>,
}

#[derive(Serialize, sqlx::FromRow)]
struct LatestHealthTelemetry {
    ts: DateTime<Utc>,
    twelve_volt_health: Option<String>,
    hv_thermal_event: Option<String>,
    ota_current_version: Option<String>,
    ota_available_version: Option<String>,
    ota_status: Option<String>,
    ota_current_status: Option<String>,
    /// When a frame last carried any OTA value.
    ota_ts: Option<DateTime<Utc>>,
    ota_download_progress: Option<i32>,
    ota_install_progress: Option<i32>,
    ota_install_ready: Option<String>,
    ota_install_duration_min: Option<i32>,
    ota_install_type: Option<String>,
    /// Raw `otaInstallTime`; its meaning is not established.
    ota_install_time: Option<i64>,
    ota_current_version_git_hash: Option<String>,
    ota_available_version_git_hash: Option<String>,
    is_online: Option<bool>,
}

#[derive(Serialize, sqlx::FromRow)]
struct TirePressures {
    ts: DateTime<Utc>,
    tire_fl_psi: Option<f64>,
    tire_fr_psi: Option<f64>,
    tire_rl_psi: Option<f64>,
    tire_rr_psi: Option<f64>,
    tire_fl_status: Option<String>,
    tire_fr_status: Option<String>,
    tire_rl_status: Option<String>,
    tire_rr_status: Option<String>,
}

#[derive(Serialize, sqlx::FromRow)]
struct Closures {
    ts: DateTime<Utc>,
    closure_frunk_closed: Option<bool>,
    closure_liftgate_closed: Option<bool>,
    closure_tailgate_closed: Option<bool>,
    door_front_left_closed: Option<bool>,
    door_front_right_closed: Option<bool>,
    door_rear_left_closed: Option<bool>,
    door_rear_right_closed: Option<bool>,
}

async fn health(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(vehicle_id): Path<Uuid>,
) -> Result<Json<HealthResponse>, AppError> {
    require_vehicle_access(&auth, vehicle_id)?;
    require_vehicle_read_access(&state.pool, &auth, vehicle_id).await?;

    let (vehicle, runtime, latest, tires, closures, sw_history, thermal_count, extended) = tokio::try_join!(
        fetch_vehicle(&state.pool, vehicle_id),
        fetch_runtime(&state.pool, vehicle_id),
        fetch_latest(&state.pool, vehicle_id),
        fetch_tires(&state.pool, vehicle_id),
        fetch_closures(&state.pool, vehicle_id),
        fetch_sw_history(&state.pool, vehicle_id),
        fetch_thermal_count(&state.pool, vehicle_id),
        fetch_extended_telemetry(&state.pool, vehicle_id),
    )?;

    let ota_release_notes_url = vehicle.ota_release_notes_url.clone();

    let current_version = sw_history
        .iter()
        .find(|e| e.observed_until.is_none() && e.version.is_some())
        .and_then(|e| e.version.clone())
        .or_else(|| latest.as_ref().and_then(|e| e.ota_current_version.clone()));

    Ok(Json(HealthResponse {
        vehicle_id,
        vehicle,
        generated_at: Utc::now(),
        runtime,
        latest,
        tires,
        closures,
        current_software_version: current_version,
        ota_release_notes_url,
        software_history: sw_history,
        thermal_events_30d: thermal_count,
        extended_telemetry: extended,
    }))
}

async fn fetch_vehicle(pool: &sqlx::PgPool, vid: Uuid) -> Result<HealthVehicle, AppError> {
    let row = sqlx::query_as::<_, HealthVehicle>(
        r#"SELECT name, model, trim, vin
                  , ota_release_notes_url
           FROM riviamigo.vehicles
           WHERE id = $1"#,
    )
    .bind(vid)
    .fetch_one(pool)
    .await
    .map_err(AppError::from)?;
    Ok(row)
}

async fn fetch_runtime(pool: &sqlx::PgPool, vid: Uuid) -> Result<Option<RuntimeHealth>, AppError> {
    let row = sqlx::query_as::<_, RuntimeHealth>(
        r#"SELECT is_online, last_event_at, worker_health, worker_health_msg, auth_state, auth_reason_code, updated_at
           FROM riviamigo.vehicle_runtime_state
           WHERE vehicle_id = $1"#,
    )
    .bind(vid)
    .fetch_optional(pool)
    .await
    .map_err(AppError::from)?;
    Ok(row)
}

/// Each health value's own last known value. Rivian sends only the fields that
/// changed, so a single newest telemetry row with any of them often lacks the
/// rest: the 12V health can arrive seconds before a row holding only the HV
/// thermal or OTA state. `vehicle_latest_status` keeps every field's last
/// collected value (imports never write it), so it is read instead.
async fn fetch_latest(
    pool: &sqlx::PgPool,
    vid: Uuid,
) -> Result<Option<LatestHealthTelemetry>, AppError> {
    let row = sqlx::query_as::<_, LatestHealthTelemetry>(
        r#"SELECT COALESCE(ls.ts, ls.updated_at) AS ts, ls.twelve_volt_health, ls.hv_thermal_event, ls.ota_current_version,
                  ls.ota_available_version, ls.ota_status, ls.ota_current_status,
                  ls.ota_ts, ls.ota_download_progress, ls.ota_install_progress, ls.ota_install_ready,
                  ls.ota_install_duration_min, ls.ota_install_type, ls.ota_install_time,
                  ls.ota_current_version_git_hash, ls.ota_available_version_git_hash,
                  rs.is_online
           FROM riviamigo.vehicle_latest_status ls
           LEFT JOIN riviamigo.vehicle_runtime_state rs ON rs.vehicle_id = ls.vehicle_id
           WHERE ls.vehicle_id = $1"#,
    )
    .bind(vid)
    .fetch_optional(pool)
    .await
    .map_err(AppError::from)?;
    Ok(row)
}

async fn fetch_tires(pool: &sqlx::PgPool, vid: Uuid) -> Result<Option<TirePressures>, AppError> {
    let row = sqlx::query_as::<_, TirePressures>(
        r#"SELECT ts,
                  tire_fl_psi, tire_fr_psi, tire_rl_psi, tire_rr_psi,
                  tire_fl_status, tire_fr_status, tire_rl_status, tire_rr_status
           FROM timeseries.telemetry
           WHERE vehicle_id = $1 AND import_id IS NULL
             -- Collected rows are never below a before_native import, so
             -- imported history is not walked.
             AND ts >= COALESCE((SELECT max(LEAST(h.range_end, h.created_at))
                                 FROM riviamigo.history_imports h
                                 WHERE h.vehicle_id = $1 AND h.mode = 'before_native' AND h.range_end IS NOT NULL),
                                '-infinity')
             AND (tire_fl_psi IS NOT NULL
                  OR tire_fr_psi IS NOT NULL
                  OR tire_rl_psi IS NOT NULL
                  OR tire_rr_psi IS NOT NULL)
           ORDER BY ts DESC LIMIT 1"#,
    )
    .bind(vid)
    .fetch_optional(pool)
    .await
    .map_err(AppError::from)?;
    Ok(row)
}

async fn fetch_closures(pool: &sqlx::PgPool, vid: Uuid) -> Result<Option<Closures>, AppError> {
    let row = sqlx::query_as::<_, Closures>(
        r#"SELECT ts,
                  closure_frunk_closed, closure_liftgate_closed, closure_tailgate_closed,
                  door_front_left_closed, door_front_right_closed,
                  door_rear_left_closed, door_rear_right_closed
           FROM timeseries.telemetry
           WHERE vehicle_id = $1 AND import_id IS NULL
             -- Collected rows are never below a before_native import, so
             -- imported history is not walked.
             AND ts >= COALESCE((SELECT max(LEAST(h.range_end, h.created_at))
                                 FROM riviamigo.history_imports h
                                 WHERE h.vehicle_id = $1 AND h.mode = 'before_native' AND h.range_end IS NOT NULL),
                                '-infinity')
             AND (closure_frunk_closed IS NOT NULL
                  OR closure_liftgate_closed IS NOT NULL
                  OR closure_tailgate_closed IS NOT NULL
                  OR door_front_left_closed IS NOT NULL
                  OR door_front_right_closed IS NOT NULL
                  OR door_rear_left_closed IS NOT NULL
                  OR door_rear_right_closed IS NOT NULL)
           ORDER BY ts DESC LIMIT 1"#,
    )
    .bind(vid)
    .fetch_optional(pool)
    .await
    .map_err(AppError::from)?;
    Ok(row)
}

/// Readings that report an actual high-voltage thermal event. Rivian sends
/// `off`, `none`, or `undefined` while nothing is happening; those are not events.
async fn fetch_thermal_count(pool: &sqlx::PgPool, vid: Uuid) -> Result<i64, AppError> {
    let count: i64 = sqlx::query_scalar(
        r#"SELECT COUNT(*)
           FROM timeseries.telemetry
           WHERE vehicle_id = $1
             AND hv_thermal_event IS NOT NULL
             AND lower(btrim(hv_thermal_event)) NOT IN ('', 'none', 'off', 'undefined', 'inactive', 'normal', 'ok')
             AND ts >= now() - interval '30 days'"#,
    )
    .bind(vid)
    .fetch_one(pool)
    .await
    .map_err(AppError::from)?;
    Ok(count)
}

mod extended;
mod ota;

use extended::{fetch_extended_telemetry, ExtendedTelemetry};
use ota::{fetch_sw_history, SoftwareEntry};

#[cfg(test)]
mod tests;
