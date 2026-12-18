//! Health's software readings: the newest Parallax OTA sample and the
//! software version history.

use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

use crate::errors::AppError;

/// The newest Parallax `ota.deployment.state` frame.
#[derive(Serialize, sqlx::FromRow)]
pub(super) struct OtaHealth {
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

pub(super) async fn fetch_latest_ota(
    pool: &sqlx::PgPool,
    vid: Uuid,
) -> Result<Option<OtaHealth>, sqlx::Error> {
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
    .fetch_optional(pool)
    .await
}

#[derive(Serialize, sqlx::FromRow)]
pub(super) struct SoftwareEntry {
    pub(super) version: Option<String>,
    /// The build's git hash, when Rivian reported it. The same version can be
    /// shipped again as a different build.
    pub(super) git_hash: Option<String>,
    pub(super) installed_at: DateTime<Utc>,
    pub(super) observed_until: Option<DateTime<Utc>>,
}

pub(super) async fn fetch_sw_history(
    pool: &sqlx::PgPool,
    vid: Uuid,
) -> Result<Vec<SoftwareEntry>, AppError> {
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
