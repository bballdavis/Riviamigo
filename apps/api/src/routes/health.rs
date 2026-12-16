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

#[derive(Serialize)]
struct ExtendedTelemetry {
    collector: Option<CollectorHealth>,
    parallax: Option<ParallaxHealth>,
    legacy_charging_session: LegacyChargingHealth,
    session_repair: Option<RepairHealth>,
    network: Option<NetworkHealth>,
    efficiency: Option<EfficiencyHealth>,
    mass: Option<MassHealth>,
    cold_weather: Option<ColdWeatherHealth>,
    ota: Option<OtaHealth>,
}

#[derive(Serialize, sqlx::FromRow)]
struct ParallaxHealth {
    status: String,
    last_frame_at: Option<DateTime<Utc>>,
    last_meaningful_frame_at: Option<DateTime<Utc>>,
    /// Newest timestamp the vehicle itself reported. Re-sent snapshots keep
    /// `last_frame_at` moving without advancing this.
    last_vehicle_reported_at: Option<DateTime<Utc>>,
    reconnect_count: i64,
    resubscribe_count: i64,
    decode_error_count: i64,
    empty_frame_count: i64,
    ambiguity_count: i64,
    last_error: Option<String>,
}

#[derive(Serialize, sqlx::FromRow)]
struct LegacyChargingHealth {
    classification: String,
    last_frame_at: Option<DateTime<Utc>>,
    last_meaningful_frame_at: Option<DateTime<Utc>>,
    null_count: i64,
    missing_count: i64,
    malformed_count: i64,
    all_null_count: i64,
    meaningful_count: i64,
}

#[derive(Serialize, sqlx::FromRow)]
struct RepairHealth {
    repair_key: String,
    reason: String,
    created_at: DateTime<Utc>,
}

#[derive(Serialize, sqlx::FromRow)]
struct CollectorHealth {
    status: String,
    running: bool,
    connected_at: Option<DateTime<Utc>>,
    last_event_at: Option<DateTime<Utc>>,
    last_error: Option<String>,
    updated_at: DateTime<Utc>,
}

#[derive(Serialize, sqlx::FromRow)]
struct NetworkHealth {
    source_at: DateTime<Utc>,
    wifi_connected: Option<bool>,
    wifi_rssi_dbm: Option<i32>,
    wifi_link_speed_mbps: Option<i32>,
    wifi_frequency_mhz: Option<i32>,
    wifi_channel_width_mhz: Option<i32>,
    cellular_access_technology: Option<String>,
    cellular_signal_dbm: Option<i32>,
}

#[derive(Serialize, sqlx::FromRow)]
struct EfficiencyHealth {
    source_at: DateTime<Utc>,
    reference_wh_per_km: Option<i32>,
    /// The newest learned efficiency the vehicle has sent, which can be older
    /// than `source_at`: some frames carry only the reference value.
    learned_wh_per_km: Option<i32>,
    learned_source_at: Option<DateTime<Utc>>,
    mode_ranges_km: serde_json::Value,
}

#[derive(Serialize, sqlx::FromRow)]
struct MassHealth {
    source_at: DateTime<Utc>,
    estimated_mass_kg: i32,
}

#[derive(Serialize, sqlx::FromRow)]
struct ColdWeatherHealth {
    source_at: DateTime<Utc>,
    available_soc_pct: Option<i32>,
    cold_limited_soc_pct: Option<i32>,
    cold_range_impact_km: Option<f64>,
}

/// The newest Parallax `ota.deployment.state` frame.
#[derive(Serialize, sqlx::FromRow)]
struct OtaHealth {
    source_at: DateTime<Utc>,
    status: Option<String>,
    update_in_progress: bool,
    download_progress: Option<i32>,
    install_progress: Option<i32>,
    /// Counts down during `install_countdown`.
    time_remaining_s: Option<i32>,
    install_duration_min: Option<i32>,
    /// Minutes after the vehicle's local midnight.
    install_time_of_day_min: Option<i32>,
    install_ready: Option<bool>,
    last_install_result: Option<String>,
    deployment_intent: Option<String>,
    pending_reasons: Vec<String>,
    current_version: Option<String>,
    current_git_hash: Option<String>,
    available_version: Option<String>,
    available_git_hash: Option<String>,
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

#[derive(Serialize, sqlx::FromRow)]
struct SoftwareEntry {
    version: Option<String>,
    /// The build's git hash, when Rivian reported it. The same version can be
    /// shipped again as a different build.
    git_hash: Option<String>,
    installed_at: DateTime<Utc>,
    observed_until: Option<DateTime<Utc>>,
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

async fn fetch_extended_telemetry(
    pool: &sqlx::PgPool,
    vid: Uuid,
) -> Result<ExtendedTelemetry, AppError> {
    let (collector, parallax, legacy, repair, network, efficiency, mass, cold_weather, ota) = tokio::try_join!(
        sqlx::query_as::<_, CollectorHealth>(
            // updated_at is the collector heartbeat; two minutes allows for
            // transient scheduling delays while making stale connected rows false.
            r#"SELECT CASE
                        WHEN owner_kind IS NULL AND updated_at >= now()-interval '2 minutes' THEN 'duplicate_owner'
                        WHEN status='connected' AND updated_at < now()-interval '2 minutes' THEN 'stale'
                        ELSE status END AS status,
                      status = 'connected' AND owner_kind='in_process' AND updated_at >= now() - interval '2 minutes' AS running,
                      connected_at, last_event_at, last_error, updated_at
               FROM riviamigo.parallax_collector_state WHERE vehicle_id = $1"#,
        )
        .bind(vid)
        .fetch_optional(pool),
        sqlx::query_as::<_, ParallaxHealth>(r#"SELECT CASE WHEN status='connected' AND updated_at < now()-interval '2 minutes' THEN 'stale' ELSE status END AS status,last_frame_at,last_meaningful_frame_at,last_vehicle_reported_at,reconnect_count,resubscribe_count,decode_error_count,empty_frame_count,ambiguity_count,last_error FROM riviamigo.parallax_collector_state WHERE vehicle_id=$1"#)
            .bind(vid).fetch_optional(pool),
        sqlx::query_as::<_, LegacyChargingHealth>(r#"SELECT
            COALESCE(legacy_last_classification,'not_observed') AS classification,
            legacy_last_frame_at AS last_frame_at,
            legacy_last_meaningful_frame_at AS last_meaningful_frame_at,
            legacy_null_count AS null_count,legacy_missing_count AS missing_count,
            legacy_malformed_count AS malformed_count,legacy_all_null_count AS all_null_count,
            legacy_meaningful_count AS meaningful_count
            FROM riviamigo.parallax_collector_state WHERE vehicle_id=$1"#)
            .bind(vid).fetch_optional(pool),
        sqlx::query_as::<_, RepairHealth>(r#"SELECT repair_key,reason,created_at FROM riviamigo.charge_session_repair_journal WHERE vehicle_id=$1 ORDER BY created_at DESC LIMIT 1"#)
            .bind(vid).fetch_optional(pool),
        sqlx::query_as::<_, NetworkHealth>(
            r#"SELECT source_at, wifi_connected, wifi_rssi_dbm, wifi_link_speed_mbps,
                      wifi_frequency_mhz, wifi_channel_width_mhz,
                      cellular_access_technology, cellular_signal_dbm
               FROM timeseries.parallax_network_samples
               WHERE vehicle_id = $1 ORDER BY source_at DESC LIMIT 1"#,
        )
        .bind(vid)
        .fetch_optional(pool),
        sqlx::query_as::<_, EfficiencyHealth>(
            r#"SELECT latest.source_at, latest.reference_wh_per_km, latest.mode_ranges_km,
                      learned.learned_wh_per_km, learned.source_at AS learned_source_at
               FROM (SELECT source_at, reference_wh_per_km, mode_ranges_km
                     FROM timeseries.parallax_efficiency_samples
                     WHERE vehicle_id = $1 ORDER BY source_at DESC LIMIT 1) latest
               LEFT JOIN LATERAL (
                     SELECT learned_wh_per_km, source_at
                     FROM timeseries.parallax_efficiency_samples
                     WHERE vehicle_id = $1 AND learned_wh_per_km IS NOT NULL
                     ORDER BY source_at DESC LIMIT 1) learned ON true"#,
        )
        .bind(vid)
        .fetch_optional(pool),
        sqlx::query_as::<_, MassHealth>(
            r#"SELECT source_at, estimated_mass_kg
               FROM timeseries.parallax_mass_samples
               WHERE vehicle_id = $1 ORDER BY source_at DESC LIMIT 1"#,
        )
        .bind(vid)
        .fetch_optional(pool),
        sqlx::query_as::<_, ColdWeatherHealth>(
            r#"SELECT source_at, available_soc_pct, cold_limited_soc_pct, cold_range_impact_km
               FROM timeseries.parallax_cold_weather_samples
               WHERE vehicle_id = $1
                 AND (cold_limited_soc_pct IS NOT NULL OR cold_range_impact_km IS NOT NULL)
               ORDER BY source_at DESC LIMIT 1"#,
        )
        .bind(vid)
        .fetch_optional(pool),
        sqlx::query_as::<_, OtaHealth>(
            r#"SELECT source_at, status, update_in_progress, download_progress,
                      install_progress, time_remaining_s, install_duration_min,
                      install_time_of_day_min, install_ready, last_install_result,
                      deployment_intent, pending_reasons, current_version, current_git_hash,
                      available_version, available_git_hash
               FROM timeseries.parallax_ota_samples
               WHERE vehicle_id = $1 ORDER BY source_at DESC, received_at DESC LIMIT 1"#,
        )
        .bind(vid)
        .fetch_optional(pool),
    )?;
    Ok(ExtendedTelemetry {
        collector,
        parallax,
        legacy_charging_session: legacy.unwrap_or(LegacyChargingHealth {
            classification: "not_observed".into(),
            last_frame_at: None,
            last_meaningful_frame_at: None,
            null_count: 0,
            missing_count: 0,
            malformed_count: 0,
            all_null_count: 0,
            meaningful_count: 0,
        }),
        session_repair: repair,
        network,
        efficiency,
        mass,
        cold_weather,
        ota,
    })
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
                  ls.ota_download_progress, ls.ota_install_progress, ls.ota_install_ready,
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

async fn fetch_sw_history(pool: &sqlx::PgPool, vid: Uuid) -> Result<Vec<SoftwareEntry>, AppError> {
    let rows = sqlx::query_as::<_, SoftwareEntry>(
        r#"SELECT version, git_hash, installed_at, observed_until
           FROM riviamigo.software_versions
           WHERE vehicle_id = $1
           ORDER BY installed_at DESC
           LIMIT 20"#,
    )
    .bind(vid)
    .fetch_all(pool)
    .await
    .map_err(AppError::from)?;
    Ok(rows)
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

#[cfg(test)]
mod tests;
