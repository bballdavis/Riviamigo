use std::{
    net::SocketAddr,
    path::{Path, PathBuf},
    time::Duration,
};

use anyhow::Context;
use axum::{
    extract::{Path as AxumPath, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use chrono::Utc;
use serde_json::json;
use tokio::{fs, net::TcpListener, process::Command, time::sleep};
use uuid::Uuid;

use riviamigo_api::{
    config::Config,
    db::timescale::{self as timescale_extension, ExtensionUpdate},
    services::{
        backups, restore_compatibility, restore_history,
        restore_jobs::{self, RestorePhase},
        restore_policy,
    },
};

const MAX_AUTH_HEADER_BYTES: usize = 512;

#[derive(Clone)]
struct AgentState {
    config: Config,
    agent_key: String,
}

/// Reports a best-effort cleanup step that failed after the restore outcome was
/// decided. The restore keeps its result; the leftover may need an operator.
fn report_cleanup_failure(step: &'static str, error: &dyn std::fmt::Display) {
    tracing::warn!(step, error = %error, "restore cleanup step failed");
}

/// Reports a best-effort removal. A path that is already gone is not a failure.
fn report_removal(step: &'static str, result: std::io::Result<()>) {
    if let Err(error) = result {
        if error.kind() != std::io::ErrorKind::NotFound {
            report_cleanup_failure(step, &error);
        }
    }
}

/// Existence check for a restore path. An I/O error is reported and treated as
/// absent, which is how the callers have always handled it.
async fn path_exists(step: &'static str, path: &Path) -> bool {
    match fs::try_exists(path).await {
        Ok(exists) => exists,
        Err(error) => {
            tracing::warn!(step, error = %error, "restore path check failed");
            false
        }
    }
}

/// Database presence check with the same reporting as `path_exists`.
async fn database_present(config: &Config, database: &str) -> bool {
    match database_exists(config, database).await {
        Ok(present) => present,
        Err(error) => {
            tracing::warn!(error = ?error, "restore database presence check failed");
            false
        }
    }
}

/// Drops a candidate database on a failure path. The failure is reported,
/// because the caller is already returning the restore error.
async fn drop_candidate(config: &Config, database: &str) {
    if let Err(error) = drop_database(config, database).await {
        report_cleanup_failure("drop candidate database", &error);
    }
}

#[tokio::main]
async fn main() -> std::process::ExitCode {
    riviamigo_api::logging::run(Box::pin(run())).await
}

async fn run() -> anyhow::Result<()> {
    tracing::info!(
        version = env!("CARGO_PKG_VERSION"),
        "restore agent starting"
    );
    let config = Config::from_env().context("loading configuration from the environment")?;
    cleanup_restore_roles(&config)
        .await
        .context("cleaning up expired restore roles")?;
    let arguments = std::env::args().skip(1).collect::<Vec<_>>();
    if let Some(command) = arguments.first().map(String::as_str) {
        match command {
            "host-restore" => {
                let package = arguments
                    .get(1)
                    .ok_or_else(|| anyhow::anyhow!("host-restore requires a package path"))?;
                host_restore(
                    &config,
                    Path::new(package),
                    arguments.iter().any(|arg| arg == "--force"),
                )
                .await?;
                return Ok(());
            }
            "host-finalize" => {
                finalize_host_restore(&config).await?;
                return Ok(());
            }
            "host-activate" => {
                activate_host_restore(&config).await?;
                return Ok(());
            }
            "host-rollback" => {
                rollback_host_restore(&config).await?;
                return Ok(());
            }
            _ => {}
        }
    }
    let agent_key = fs::read_to_string(restore_jobs::agent_key_path(&config))
        .await
        .context("reading the restore agent key")?;
    let state = AgentState {
        config,
        agent_key: agent_key.trim().into(),
    };
    let recovery_state = state.clone();
    let app = Router::new()
        .route("/health", get(|| async { StatusCode::OK }))
        .route("/v1/restore-runtime/jobs/{job_id}", get(get_job))
        .route("/internal/jobs/{job_id}/execute", post(execute_job))
        .with_state(state);
    let port = std::env::var("RESTORE_AGENT_PORT").unwrap_or_else(|_| "3002".into());
    let address: SocketAddr = format!("127.0.0.1:{port}")
        .parse()
        .context("parsing the restore agent listen address")?;
    let listener = TcpListener::bind(address)
        .await
        .with_context(|| format!("binding {address}"))?;
    tracing::info!(listen_addr = %address, "restore agent listening");
    tokio::spawn(async move {
        if let Err(error) = retry_interrupted_restore(&recovery_state).await {
            tracing::error!(error = ?error, "interrupted restore retry failed");
        }
    });
    tokio::select! {
        result = axum::serve(listener, app) => result.context("serving restore agent HTTP")?,
        signal = riviamigo_api::logging::shutdown_signal() => {
            tracing::info!(signal, "shutdown signal received; stopping");
        }
    }
    Ok(())
}

#[derive(serde::Serialize, serde::Deserialize)]
struct HostRestoreState {
    job_id: Uuid,
    artifact_id: Uuid,
    request_id: Uuid,
    candidate_database: String,
    previous_database: String,
    #[serde(default)]
    artwork_destination: Option<PathBuf>,
    #[serde(default)]
    artwork_previous: Option<PathBuf>,
    #[serde(default)]
    activated: bool,
    #[serde(default)]
    activation_started: bool,
    staging: PathBuf,
    plan: restore_compatibility::RestorePlan,
    validation_report: restore_compatibility::CandidatePreparationReport,
}

fn host_restore_state_path(config: &Config) -> PathBuf {
    Path::new(&config.backup_artifact_dir).join(".host-restore-state.json")
}

async fn host_restore(config: &Config, package: &Path, force: bool) -> anyhow::Result<()> {
    let lock_pool = riviamigo_api::db::pool::create_pool(&config.database_url).await?;
    let lock = backups::acquire_recovery_mutation_lock(&lock_pool).await?;
    let job_id = Uuid::new_v4();
    let result = with_restore_deadline(
        config,
        job_id,
        host_restore_inner(config, package, force, job_id),
    )
    .await;
    lock.release().await;
    lock_pool.close().await;
    result
}

async fn host_restore_inner(
    config: &Config,
    package: &Path,
    force: bool,
    job_id: Uuid,
) -> anyhow::Result<()> {
    let state_path = host_restore_state_path(config);
    if path_exists("host restore state check", &state_path).await {
        anyhow::bail!("a host restore is already awaiting finalize or rollback");
    }
    let validated =
        backups::validate_recovery_package_with_limits(package, &config.recovery).await?;
    let dump_inspection = restore_compatibility::inspect_recovery_dump(
        package,
        Path::new(&config.backup_artifact_dir),
        &config.recovery,
    )
    .await?;
    let current_pool = riviamigo_api::db::pool::create_pool(&config.database_url).await?;
    let mut users_table: bool =
        sqlx::query_scalar("SELECT to_regclass('riviamigo.users') IS NOT NULL")
            .fetch_one(&current_pool)
            .await?;
    if !users_table {
        let mut migration_connection = current_pool.acquire().await?;
        sqlx::query("SET search_path = public")
            .execute(&mut *migration_connection)
            .await?;
        riviamigo_api::db::migrations::MIGRATOR
            .run_direct(None, &mut *migration_connection, false)
            .await?;
        drop(migration_connection);
        users_table = true;
    }
    if users_table {
        let has_users: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM riviamigo.users)")
            .fetch_one(&current_pool)
            .await?;
        if has_users && !force {
            anyhow::bail!(
                "target database contains users; pass --force to replace this installation"
            );
        }
    }
    // The standalone path may have just initialized a fresh database above;
    // resolve persisted keys only after system_config is guaranteed to exist.
    let config = config_with_active_keys(config, &current_pool).await?;
    backups::reconcile_local_catalog(&current_pool, &config).await?;
    let plan = restore_compatibility::plan_restore(
        &validated.manifest,
        &validated.checksum_sha256,
        &current_pool,
        Some(&dump_inspection),
    )
    .await?;
    if !plan.compatible {
        anyhow::bail!(
            "host restore compatibility preflight failed: {}",
            plan.blocking_errors
                .iter()
                .map(|error| error.message.as_str())
                .collect::<Vec<_>>()
                .join(" ")
        );
    }
    let target_history = match restore_jobs::snapshot_catalog(&current_pool).await {
        Ok(snapshot) => Some(snapshot),
        Err(error) => {
            tracing::warn!(error = %error, "target catalog snapshot unavailable; restore history will not include it");
            None
        }
    };

    let staging = Path::new(&config.backup_artifact_dir)
        .join(".restore-staging")
        .join(format!("host-{job_id}"));
    fs::create_dir_all(&staging).await?;
    ensure_recovery_free_space(&staging, config.recovery.min_free_bytes)?;
    let staged_package = stage_recovery_package(&config, job_id, true, package).await?;
    ensure_recovery_free_space(&staging, config.recovery.min_free_bytes)?;
    let staged_validation =
        backups::validate_recovery_package_with_limits(&staged_package, &config.recovery).await?;
    if staged_validation.checksum_sha256 != validated.checksum_sha256 {
        report_removal("host staging", fs::remove_dir_all(&staging).await);
        anyhow::bail!("recovery package changed while it was being staged");
    }
    extract_package(&config, &staged_package, &staging).await?;
    ensure_recovery_free_space(&staging, config.recovery.min_free_bytes)?;
    let prepared = prepare_restore_database(
        &config,
        job_id,
        &staging.join("database.dump"),
        &validated.manifest,
        &staging.join("backup-settings.json"),
        Some(&staging.join("operational-history.json")),
        target_history.as_ref(),
    )
    .await?;
    let planned_transforms = plan
        .transforms
        .iter()
        .map(|transform| transform.id.as_str())
        .collect::<Vec<_>>();
    let applied_transforms = prepared
        .validation_report
        .applied_transforms
        .iter()
        .map(|transform| transform.id.as_str())
        .collect::<Vec<_>>();
    if planned_transforms != applied_transforms {
        drop_candidate(&config, &prepared.candidate_database).await;
        current_pool.close().await;
        anyhow::bail!(
            "candidate compatibility transforms changed after preflight: planned={planned_transforms:?}, actual={applied_transforms:?}"
        );
    }
    if prepared.validation_report.target_schema.schema_fingerprint
        != plan.target.schema_fingerprint.clone().unwrap_or_default()
    {
        drop_candidate(&config, &prepared.candidate_database).await;
        current_pool.close().await;
        anyhow::bail!("candidate final schema contract differs from the preflight target contract");
    }
    let safety_and_merge = async {
        backups::run_backup_now(
            &current_pool,
            &config,
            None,
            backups::BackupRunTrigger::PreRestore,
        )
        .await?;
        backups::reconcile_local_catalog(&current_pool, &config).await?;
        let final_target_history = restore_jobs::snapshot_catalog(&current_pool).await?;
        let candidate_config = config_with_database(&config, &prepared.candidate_database)?;
        let candidate_pool =
            riviamigo_api::db::pool::create_pool(&candidate_config.database_url).await?;
        restore_jobs::merge_catalog_snapshot(&candidate_pool, &final_target_history).await?;
        candidate_pool.close().await;
        Ok::<(), anyhow::Error>(())
    }
    .await;
    if let Err(error) = safety_and_merge {
        drop_candidate(&config, &prepared.candidate_database).await;
        current_pool.close().await;
        return Err(error);
    }
    current_pool.close().await;
    let state = HostRestoreState {
        job_id,
        artifact_id: Uuid::new_v4(),
        request_id: Uuid::new_v4(),
        candidate_database: prepared.candidate_database,
        previous_database: prepared.previous_database,
        artwork_destination: None,
        artwork_previous: None,
        activated: false,
        activation_started: false,
        staging,
        plan,
        validation_report: prepared.validation_report,
    };
    if let Err(error) = async {
        fs::write(&state_path, serde_json::to_vec_pretty(&state)?).await?;
        Ok::<(), anyhow::Error>(())
    }
    .await
    {
        drop_candidate(&config, &state.candidate_database).await;
        report_removal("host staging", fs::remove_dir_all(&state.staging).await);
        return Err(error);
    }
    tracing::info!(state_path = %state_path.display(), "host restore candidate prepared and validated");
    Ok(())
}

async fn read_host_restore_state(config: &Config) -> anyhow::Result<HostRestoreState> {
    Ok(serde_json::from_slice(
        &fs::read(host_restore_state_path(config)).await?,
    )?)
}

async fn activate_host_restore(config: &Config) -> anyhow::Result<()> {
    let mut state = read_host_restore_state(config).await?;
    if state.activated {
        return Ok(());
    }
    if state.activation_started {
        anyhow::bail!("host restore activation was interrupted; run host-rollback before retrying");
    }
    state.activation_started = true;
    fs::write(
        host_restore_state_path(config),
        serde_json::to_vec_pretty(&state)?,
    )
    .await?;
    terminate_database_sessions(config).await?;
    swap_databases(config, &state.candidate_database, &state.previous_database).await?;
    let artwork = match activate_artwork(
        config,
        &state.staging.join("vehicle-image-cache"),
        state.job_id,
    )
    .await
    {
        Ok(artwork) => artwork,
        Err(error) => {
            rollback_databases(config, &state.previous_database, &state.candidate_database).await?;
            return Err(error);
        }
    };
    state.artwork_destination = Some(artwork.destination);
    state.artwork_previous = Some(artwork.previous);
    state.activated = true;
    if let Err(error) = fs::write(
        host_restore_state_path(config),
        serde_json::to_vec_pretty(&state)?,
    )
    .await
    {
        rollback_databases(config, &state.previous_database, &state.candidate_database).await?;
        rollback_artwork(&artwork_activation_from_state(&state)?).await?;
        return Err(error.into());
    }
    tracing::info!("host restore candidate activated");
    Ok(())
}

fn artwork_activation_from_state(state: &HostRestoreState) -> anyhow::Result<ArtworkActivation> {
    Ok(ArtworkActivation {
        destination: state
            .artwork_destination
            .clone()
            .ok_or_else(|| anyhow::anyhow!("host restore artwork destination is unavailable"))?,
        previous: state
            .artwork_previous
            .clone()
            .ok_or_else(|| anyhow::anyhow!("host restore previous artwork path is unavailable"))?,
    })
}

async fn finalize_host_restore(config: &Config) -> anyhow::Result<()> {
    let state = read_host_restore_state(config).await?;
    if !state.activated {
        anyhow::bail!("host restore candidate has not been activated");
    }
    record_host_restore_history(config, &state, "completed", None).await?;
    drop_database(config, &state.previous_database).await?;
    finalize_artwork(&artwork_activation_from_state(&state)?).await;
    report_removal("host staging", fs::remove_dir_all(&state.staging).await);
    write_host_restore_report(config, &state, "completed", None).await?;
    fs::remove_file(host_restore_state_path(config)).await?;
    Ok(())
}

async fn rollback_host_restore(config: &Config) -> anyhow::Result<()> {
    let state = read_host_restore_state(config).await?;
    if state.activated
        || (state.activation_started && database_present(config, &state.previous_database).await)
    {
        rollback_databases(config, &state.previous_database, &state.candidate_database).await?;
        if state.artwork_destination.is_some() && state.artwork_previous.is_some() {
            rollback_artwork(&artwork_activation_from_state(&state)?).await?;
        }
    } else {
        drop_database(config, &state.candidate_database).await?;
    }
    record_host_restore_history(
        config,
        &state,
        "failed",
        Some("Application verification failed after candidate activation; rollback succeeded"),
    )
    .await?;
    report_removal("host staging", fs::remove_dir_all(&state.staging).await);
    write_host_restore_report(
        config,
        &state,
        "rolled_back",
        Some("Application verification failed after candidate activation"),
    )
    .await?;
    fs::remove_file(host_restore_state_path(config)).await?;
    Ok(())
}

async fn record_host_restore_history(
    config: &Config,
    state: &HostRestoreState,
    status: &str,
    error: Option<&str>,
) -> anyhow::Result<()> {
    let pool = riviamigo_api::db::pool::create_pool(&config.database_url).await?;
    sqlx::query(
        r#"
        INSERT INTO riviamigo.backup_runs
          (id, trigger, status, phase, progress_percent, requested_by, artifact_key, started_at, completed_at, error_message, created_at, updated_at)
        VALUES ($1, 'restore', $2, $5, $6, NULL, $3, now(), now(), $4, now(), now())
        ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status,
          phase = EXCLUDED.phase, progress_percent = EXCLUDED.progress_percent,
          completed_at = EXCLUDED.completed_at, error_message = EXCLUDED.error_message, updated_at = now()
        "#,
    )
    .bind(state.job_id)
    .bind(if status == "completed" { "succeeded" } else { "failed" })
    .bind(format!("restore:{}", state.plan.package_checksum_sha256))
    .bind(error)
    .bind(if status == "completed" { "completed" } else { "failed" })
    .bind(if status == "completed" { 100_i16 } else { 0_i16 })
    .execute(&pool)
    .await?;
    sqlx::query(
        r#"
        INSERT INTO riviamigo.backup_artifacts
          (id, run_id, storage_type, file_name, storage_path, size_bytes, checksum_sha256, manifest, created_at)
        VALUES ($1, $2, 'uploaded', 'host-restore-package.rma.tar.gz', $3, 0, $4, $5, now())
        ON CONFLICT (id) DO NOTHING
        "#,
    )
    .bind(state.artifact_id)
    .bind(state.job_id)
    .bind(format!("host-restore:{}", state.plan.package_checksum_sha256))
    .bind(&state.plan.package_checksum_sha256)
    .bind(json!({
        "artifact_kind": "recovery_package",
        "format": state.plan.package_format,
        "restore_availability": "unavailable",
        "plan_id": state.plan.plan_id,
    }))
    .execute(&pool)
    .await?;
    sqlx::query(
        r#"
        INSERT INTO riviamigo.backup_restore_requests
          (id, artifact_id, requested_by, status, confirmation_phrase, notes, error_message, requested_at, updated_at)
        VALUES ($1, $2, NULL, $3, 'RESTORE', 'Host restore command', $4, now(), now())
        ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status,
          error_message = EXCLUDED.error_message, updated_at = now()
        "#,
    )
    .bind(state.request_id)
    .bind(state.artifact_id)
    .bind(status)
    .bind(error)
    .execute(&pool)
    .await?;
    pool.close().await;
    Ok(())
}

async fn write_host_restore_report(
    config: &Config,
    state: &HostRestoreState,
    status: &str,
    error: Option<&str>,
) -> anyhow::Result<()> {
    let directory = Path::new(&config.backup_artifact_dir).join(".restore-reports");
    fs::create_dir_all(&directory).await?;
    fs::write(
        directory.join(format!("{}.json", state.job_id)),
        serde_json::to_vec_pretty(&json!({
            "job_id": state.job_id,
            "status": status,
            "completed_at": Utc::now(),
            "plan": state.plan,
            "validation_report": state.validation_report,
            "error": error,
        }))?,
    )
    .await?;
    Ok(())
}

async fn retry_interrupted_restore(state: &AgentState) -> anyhow::Result<()> {
    let directory = restore_jobs::jobs_dir(&state.config);
    if !path_exists("jobs directory check", &directory).await {
        return Ok(());
    }
    let mut entries = fs::read_dir(directory).await?;
    while let Some(entry) = entries.next_entry().await? {
        if entry.path().extension().and_then(|value| value.to_str()) != Some("json") {
            continue;
        }
        let id = match entry
            .path()
            .file_stem()
            .and_then(|value| value.to_str())
            .and_then(|value| value.parse().ok())
        {
            Some(id) => id,
            None => continue,
        };
        let job = match restore_jobs::read(&state.config, id).await {
            Ok(job) => job,
            Err(error) => {
                tracing::warn!(job_id = %id, error = %error, "restore job skipped: unreadable");
                continue;
            }
        };
        if matches!(job.phase, RestorePhase::Completed | RestorePhase::Queued)
            || !job.retryable
            || job.automatic_retry_count >= 2
        {
            continue;
        }
        let staging = Path::new(&state.config.backup_artifact_dir)
            .join(".restore-staging")
            .join(job.id.to_string());
        if !path_exists(
            "interrupted restore manifest check",
            &staging.join("manifest.json"),
        )
        .await
            || !path_exists(
                "interrupted restore dump check",
                &staging.join("database.dump"),
            )
            .await
        {
            tracing::debug!(job_id = %job.id, reason = "staging_incomplete", "interrupted restore skipped");
            continue;
        }

        if let Some(previous) = job.previous_database.as_deref() {
            if database_present(&state.config, previous).await {
                let candidate = job
                    .candidate_database
                    .clone()
                    .unwrap_or_else(|| format!("riviamigo_restore_{}", job.id.simple()));
                if let Err(error) = fs::write(restore_marker_path(), job.id.to_string()).await {
                    tracing::warn!(job_id = %job.id, error = %error, "restore marker write failed");
                }
                if let Err(error) = stop_api_process().await {
                    tracing::warn!(job_id = %job.id, error = ?error, "could not stop API before interrupted restore rollback");
                }
                rollback_databases(&state.config, previous, &candidate).await?;
                drop_candidate(&state.config, &candidate).await;
                report_removal(
                    "restore marker",
                    fs::remove_file(restore_marker_path()).await,
                );
                tracing::warn!(job_id = %job.id, "interrupted restore rolled back");
            }
        }

        let next_retry_count = job.automatic_retry_count.saturating_add(1);
        let mut retry = job;
        retry.phase = RestorePhase::PreparingCandidate;
        retry.progress_percent = 25;
        retry.message = "Retrying interrupted restore with an isolated database".into();
        retry.error_message = None;
        retry.automatic_retry_count = next_retry_count;
        retry.updated_at = Utc::now();
        restore_jobs::write(&state.config, &retry).await?;
        tracing::info!(job_id = %retry.id, attempt = next_retry_count, "retrying interrupted restore");
        if let Err(error) = perform_restore(&state.config, retry.id).await {
            tracing::error!(job_id = %retry.id, error = ?error, "interrupted restore retry failed");
            report_removal(
                "restore marker",
                fs::remove_file(restore_marker_path()).await,
            );
            if let Err(fail_error) = restore_jobs::fail(&state.config, retry.id, &error).await {
                tracing::error!(job_id = %retry.id, error = %fail_error, "restore failure could not be recorded");
            }
        }
        return Ok(());
    }
    Ok(())
}

async fn get_job(
    State(state): State<AgentState>,
    AxumPath(job_id): AxumPath<Uuid>,
    headers: HeaderMap,
) -> Result<Json<restore_jobs::RestoreJobPublic>, StatusCode> {
    let token = headers
        .get("x-riviamigo-restore-token")
        .and_then(|value| value.to_str().ok())
        .ok_or(StatusCode::UNAUTHORIZED)?;
    if token.is_empty() || token.len() > MAX_AUTH_HEADER_BYTES {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let job = restore_jobs::read(&state.config, job_id)
        .await
        .map_err(|_| StatusCode::NOT_FOUND)?;
    if !restore_jobs::token_matches(&job, token) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(Json(job.public()))
}

async fn execute_job(
    State(state): State<AgentState>,
    AxumPath(job_id): AxumPath<Uuid>,
    headers: HeaderMap,
) -> Result<(StatusCode, Json<serde_json::Value>), StatusCode> {
    let supplied = headers
        .get("x-riviamigo-agent-key")
        .and_then(|value| value.to_str().ok())
        .ok_or(StatusCode::UNAUTHORIZED)?;
    if supplied.is_empty()
        || supplied.len() > MAX_AUTH_HEADER_BYTES
        || !restore_jobs::constant_time_equal(supplied.as_bytes(), state.agent_key.as_bytes())
    {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let job = restore_jobs::read(&state.config, job_id)
        .await
        .map_err(|_| StatusCode::NOT_FOUND)?;
    if !matches!(job.phase, RestorePhase::PreparingCandidate) {
        return Err(StatusCode::CONFLICT);
    }
    tokio::spawn(async move {
        if let Err(error) = perform_restore(&state.config, job_id).await {
            tracing::error!(
                job_id = %job_id,
                error = ?error,
                "restore agent job failed"
            );
            if let Err(fail_error) = restore_jobs::fail(&state.config, job_id, &error).await {
                tracing::error!(job_id = %job_id, error = %fail_error, "restore failure could not be recorded");
            }
            report_removal(
                "restore marker",
                fs::remove_file(restore_marker_path()).await,
            );
            match restore_jobs::read(&state.config, job_id).await {
                Ok(job) => cleanup_remote_staging(&job.artifact_path).await,
                Err(error) => report_cleanup_failure("read job for staging cleanup", &error),
            }
        }
    });
    Ok((StatusCode::ACCEPTED, Json(json!({ "accepted": true }))))
}

async fn perform_restore(config: &Config, job_id: Uuid) -> anyhow::Result<()> {
    let lock_pool = riviamigo_api::db::pool::create_pool(&config.database_url).await?;
    let config = config_with_active_keys(config, &lock_pool).await?;
    let lock = backups::acquire_recovery_mutation_lock(&lock_pool).await?;
    tracing::info!(job_id = %job_id, "restore started");
    let started = std::time::Instant::now();
    let result =
        with_restore_deadline(&config, job_id, perform_restore_inner(&config, job_id)).await;
    lock.release().await;
    lock_pool.close().await;
    if result.is_ok() {
        tracing::info!(job_id = %job_id, duration_ms = started.elapsed().as_millis() as u64, "restore completed");
    }
    result
}

async fn with_restore_deadline<T>(
    config: &Config,
    job_id: Uuid,
    restore: impl std::future::Future<Output = anyhow::Result<T>>,
) -> anyhow::Result<T> {
    match tokio::time::timeout(
        Duration::from_secs(config.recovery.restore_deadline_seconds),
        restore,
    )
    .await
    {
        Ok(result) => result,
        Err(_) => {
            tracing::warn!(
                job_id = %job_id,
                deadline_seconds = config.recovery.restore_deadline_seconds,
                "restore deadline exceeded; cleaning up candidate"
            );
            // Dropping the inner future skips its ordinary Err cleanup. This
            // cleanup runs while the outer recovery lock remains held.
            cleanup_failed_candidate(config, job_id)
                .await
                .context("restore deadline exceeded; candidate cleanup failed")?;
            anyhow::bail!(
                "restore exceeded the configured deadline; candidate and credentials cleaned up"
            )
        }
    }
}

async fn cleanup_failed_candidate(config: &Config, job_id: Uuid) -> anyhow::Result<()> {
    let maintenance = config_with_database(config, "postgres")?;
    let role = format!("riviamigo_restore_owner_{}", job_id.simple());
    let pool = riviamigo_api::db::pool::create_pool(&maintenance.database_url).await?;
    let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=$1)")
        .bind(&role)
        .fetch_one(&pool)
        .await?;
    if exists {
        // Stop the role's transaction first: it may hold the catalog lock
        // needed by ALTER ROLE (including through an archive-defined function).
        sqlx::query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename=$1 AND pid <> pg_backend_pid()")
            .bind(&role).execute(&pool).await?;
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "ALTER ROLE {} NOLOGIN PASSWORD NULL",
            quote_identifier(&role)
        )))
        .execute(&pool)
        .await?;
        sqlx::query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename=$1 AND pid <> pg_backend_pid()")
            .bind(&role).execute(&pool).await?;
    }
    pool.close().await;
    let dropped = drop_database(
        &maintenance,
        &format!("riviamigo_restore_{}", job_id.simple()),
    )
    .await;
    // Also covers role creation which was still in flight when timeout fired:
    // DROP DATABASE FORCE first terminates every candidate backend.
    let roles = cleanup_restore_roles(&maintenance).await;
    dropped?;
    roles
}

async fn config_with_active_keys(config: &Config, pool: &sqlx::PgPool) -> anyhow::Result<Config> {
    let active_keys = riviamigo_api::keys::bootstrap_keys(
        pool,
        config.jwt_secret.clone(),
        config.jwt_public_key.clone(),
        config.age_encryption_key.clone(),
    )
    .await
    .context("bootstrap restore cryptographic keys")?;
    let mut config = config.clone();
    config.age_encryption_key = Some(active_keys.age_key);
    Ok(config)
}

async fn perform_restore_inner(config: &Config, job_id: Uuid) -> anyhow::Result<()> {
    let job = restore_jobs::read(config, job_id).await?;
    let staging = Path::new(&config.backup_artifact_dir)
        .join(".restore-staging")
        .join(job_id.to_string());
    if path_exists("restore staging check", &staging).await {
        fs::remove_dir_all(&staging).await?;
    }
    fs::create_dir_all(&staging).await?;
    ensure_recovery_free_space(&staging, config.recovery.min_free_bytes)?;
    let staged_package =
        stage_recovery_package(config, job_id, false, Path::new(&job.artifact_path)).await?;
    ensure_recovery_free_space(&staging, config.recovery.min_free_bytes)?;
    let validated =
        backups::validate_recovery_package_with_limits(&staged_package, &config.recovery).await?;
    if job
        .plan
        .as_ref()
        .map(|plan| plan.package_checksum_sha256.as_str())
        != Some(validated.checksum_sha256.as_str())
    {
        let mut terminal = job;
        terminal.retryable = false;
        terminal.updated_at = Utc::now();
        restore_jobs::write(config, &terminal).await?;
        anyhow::bail!("recovery package checksum changed after restore preflight");
    }
    inject_restore_fault("package_validated")?;
    extract_package(config, &staged_package, &staging).await?;
    ensure_recovery_free_space(&staging, config.recovery.min_free_bytes)?;

    restore_jobs::update(
        config,
        job_id,
        RestorePhase::PreparingCandidate,
        32,
        "Restoring and validating an isolated database candidate",
    )
    .await?;
    let prepared = match prepare_restore_database(
        config,
        job_id,
        &staging.join("database.dump"),
        &validated.manifest,
        &staging.join("backup-settings.json"),
        Some(&staging.join("operational-history.json")),
        job.catalog_snapshot.as_ref(),
    )
    .await
    {
        Ok(prepared) => prepared,
        Err(error) => {
            let mut terminal = restore_jobs::read(config, job_id).await?;
            terminal.retryable = false;
            terminal.updated_at = Utc::now();
            restore_jobs::write(config, &terminal).await?;
            return Err(error);
        }
    };
    let planned_transforms = job
        .plan
        .as_ref()
        .map(|plan| {
            plan.transforms
                .iter()
                .map(|transform| transform.id.as_str())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let applied_transforms = prepared
        .validation_report
        .applied_transforms
        .iter()
        .map(|transform| transform.id.as_str())
        .collect::<Vec<_>>();
    if planned_transforms != applied_transforms {
        drop_candidate(config, &prepared.candidate_database).await;
        let mut terminal = restore_jobs::read(config, job_id).await?;
        terminal.retryable = false;
        terminal.updated_at = Utc::now();
        restore_jobs::write(config, &terminal).await?;
        anyhow::bail!(
            "candidate compatibility transforms changed after preflight: planned={planned_transforms:?}, actual={applied_transforms:?}"
        );
    }
    let expected_target_contract = job
        .plan
        .as_ref()
        .and_then(|plan| plan.target.schema_fingerprint.as_deref())
        .unwrap_or_default();
    if prepared.validation_report.target_schema.schema_fingerprint != expected_target_contract {
        drop_candidate(config, &prepared.candidate_database).await;
        let mut terminal = restore_jobs::read(config, job_id).await?;
        terminal.retryable = false;
        terminal.updated_at = Utc::now();
        restore_jobs::write(config, &terminal).await?;
        anyhow::bail!("candidate final schema contract differs from the preflight target contract");
    }
    inject_restore_fault("candidate_validated")?;

    restore_jobs::update(
        config,
        job_id,
        RestorePhase::SafetyBackup,
        58,
        "Candidate validated; creating the required safety package",
    )
    .await?;
    let live_pool = riviamigo_api::db::pool::create_pool(&config.database_url).await?;
    let safety = backups::run_backup_now(
        &live_pool,
        config,
        None,
        backups::BackupRunTrigger::PreRestore,
    )
    .await?;
    inject_restore_fault("safety_backup")?;
    backups::reconcile_local_catalog(&live_pool, config).await?;
    let (safety_artifact_id, safety_path): (Uuid, String) = sqlx::query_as(
        "SELECT id, storage_path FROM riviamigo.backup_artifacts WHERE run_id = $1 AND storage_type = 'safety' ORDER BY created_at DESC LIMIT 1",
    )
    .bind(safety.run_id)
    .fetch_one(&live_pool)
    .await?;
    let final_target_history = restore_jobs::snapshot_catalog(&live_pool).await?;
    live_pool.close().await;
    let candidate_config = config_with_database(config, &prepared.candidate_database)?;
    let candidate_pool =
        riviamigo_api::db::pool::create_pool(&candidate_config.database_url).await?;
    restore_jobs::merge_catalog_snapshot(&candidate_pool, &final_target_history).await?;
    candidate_pool.close().await;
    inject_restore_fault("history_merged")?;

    let mut checkpoint = restore_jobs::read(config, job_id).await?;
    checkpoint.safety_artifact_path = Some(safety_path);
    checkpoint.safety_run_id = Some(safety.run_id);
    checkpoint.safety_artifact_id = Some(safety_artifact_id);
    checkpoint.catalog_snapshot = Some(final_target_history);
    checkpoint.validation_report = Some(prepared.validation_report.clone());
    checkpoint.candidate_database = Some(prepared.candidate_database.clone());
    checkpoint.previous_database = Some(prepared.previous_database.clone());
    checkpoint.rollback_state = restore_jobs::RollbackState::Available;
    checkpoint.updated_at = Utc::now();
    restore_jobs::write(config, &checkpoint).await?;

    restore_jobs::update(
        config,
        job_id,
        RestorePhase::StoppingApplication,
        68,
        "Candidate is ready; stopping Riviamigo API and ingestion workers",
    )
    .await?;
    fs::write(restore_marker_path(), job_id.to_string()).await?;
    stop_api_process().await?;
    terminate_database_sessions(config).await?;

    restore_jobs::update(
        config,
        job_id,
        RestorePhase::SwappingDatabase,
        74,
        "Atomically activating the validated database candidate",
    )
    .await?;
    swap_databases(
        config,
        &prepared.candidate_database,
        &prepared.previous_database,
    )
    .await?;
    if let Err(error) = inject_restore_fault("database_swapped") {
        return Err(rollback_activated_candidate(config, job_id, &prepared, None, error).await);
    }

    if let Err(error) = restore_jobs::update(
        config,
        job_id,
        RestorePhase::RestoringSettings,
        70,
        "Restoring sanitized backup settings",
    )
    .await
    {
        return Err(
            rollback_activated_candidate(config, job_id, &prepared, None, error.into()).await,
        );
    }

    if let Err(error) = restore_jobs::update(
        config,
        job_id,
        RestorePhase::RestoringArtwork,
        78,
        "Restoring vehicle artwork",
    )
    .await
    {
        return Err(
            rollback_activated_candidate(config, job_id, &prepared, None, error.into()).await,
        );
    }
    let artwork = match activate_artwork(config, &staging.join("vehicle-image-cache"), job_id).await
    {
        Ok(artwork) => artwork,
        Err(error) => {
            return Err(rollback_activated_candidate(config, job_id, &prepared, None, error).await);
        }
    };

    if let Err(error) = restore_jobs::update(
        config,
        job_id,
        RestorePhase::StartingApplication,
        86,
        "Starting Riviamigo with restored data",
    )
    .await
    {
        return Err(rollback_activated_candidate(
            config,
            job_id,
            &prepared,
            Some(&artwork),
            error.into(),
        )
        .await);
    }
    if let Err(error) = fs::remove_file(restore_marker_path()).await {
        return Err(rollback_activated_candidate(
            config,
            job_id,
            &prepared,
            Some(&artwork),
            error.into(),
        )
        .await);
    }

    if let Err(error) = restore_jobs::update(
        config,
        job_id,
        RestorePhase::VerifyingHealth,
        92,
        "Waiting for migrations and application health",
    )
    .await
    {
        return Err(rollback_activated_candidate(
            config,
            job_id,
            &prepared,
            Some(&artwork),
            error.into(),
        )
        .await);
    }
    let verification = inject_restore_fault("artwork_activated")
        .and_then(|_| inject_restore_fault("health_verification"));
    let verification = match verification {
        Ok(()) => verify_api_state(config).await,
        Err(error) => Err(error),
    };
    if let Err(error) = verification {
        return Err(
            rollback_activated_candidate(config, job_id, &prepared, Some(&artwork), error).await,
        );
    }
    finalize_artwork(&artwork).await;
    report_removal("restore staging", fs::remove_dir_all(&staging).await);
    if let Err(error) = drop_database(config, &prepared.previous_database).await {
        tracing::warn!(database = %prepared.previous_database, error = ?error, "could not remove the previous database after a successful restore");
    }
    restore_jobs::update(
        config,
        job_id,
        RestorePhase::Completed,
        100,
        "Restore completed successfully",
    )
    .await?;
    cleanup_remote_staging(&job.artifact_path).await;
    Ok(())
}

async fn rollback_activated_candidate(
    config: &Config,
    job_id: Uuid,
    prepared: &PreparedDatabase,
    artwork: Option<&ArtworkActivation>,
    cause: anyhow::Error,
) -> anyhow::Error {
    let rollback_result = async {
        match restore_jobs::read(config, job_id).await {
            Ok(mut rollback_job) => {
                rollback_job.phase = RestorePhase::RollingBack;
                rollback_job.message =
                    "Activation failed; restoring the previous database and artwork".into();
                rollback_job.rollback_state = restore_jobs::RollbackState::InProgress;
                rollback_job.updated_at = Utc::now();
                restore_jobs::write(config, &rollback_job).await?;
            }
            Err(error) => {
                tracing::warn!(job_id = %job_id, error = %error, "rollback phase not recorded; job unreadable");
            }
        }
        fs::write(restore_marker_path(), job_id.to_string()).await?;
        if let Err(error) = stop_api_process().await {
            tracing::warn!(job_id = %job_id, error = ?error, "could not stop API before rollback");
        }
        rollback_databases(
            config,
            &prepared.previous_database,
            &prepared.candidate_database,
        )
        .await?;
        if let Some(artwork) = artwork {
            rollback_artwork(artwork).await?;
        }
        report_removal("restore marker", fs::remove_file(restore_marker_path()).await);
        wait_for_api_health(config).await?;
        match restore_jobs::read(config, job_id).await {
            Ok(mut rollback_job) => {
                rollback_job.rollback_state = restore_jobs::RollbackState::Succeeded;
                rollback_job.retryable = true;
                rollback_job.updated_at = Utc::now();
                restore_jobs::write(config, &rollback_job).await?;
            }
            Err(error) => {
                tracing::warn!(job_id = %job_id, error = %error, "rollback result not recorded; job unreadable");
            }
        }
        Ok::<(), anyhow::Error>(())
    }
    .await;
    match rollback_result {
        Ok(()) => anyhow::anyhow!(
            "restored candidate activation failed and was rolled back: {cause}"
        ),
        Err(rollback_error) => anyhow::anyhow!(
            "restored candidate activation failed ({cause}); automatic rollback also failed: {rollback_error}"
        ),
    }
}

fn inject_restore_fault(phase: &str) -> anyhow::Result<()> {
    if std::env::var("RIVIAMIGO_RESTORE_FAULT_PHASE").as_deref() == Ok(phase) {
        anyhow::bail!("restore fault injection triggered at {phase}");
    }
    Ok(())
}

async fn cleanup_remote_staging(path: &str) {
    let path = Path::new(path);
    if path
        .parent()
        .and_then(Path::file_name)
        .and_then(|name| name.to_str())
        == Some(".remote-staging")
    {
        report_removal("remote staging", fs::remove_file(path).await);
    }
}

fn api_pid_path() -> PathBuf {
    std::env::var("RIVIAMIGO_API_PID_FILE")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("/tmp/riviamigo-api.pid"))
}

fn restore_marker_path() -> PathBuf {
    std::env::var("RIVIAMIGO_RESTORE_MARKER_FILE")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("/tmp/riviamigo-restore-in-progress"))
}

#[cfg(not(windows))]
async fn stop_api_process() -> anyhow::Result<()> {
    let pid = match fs::read_to_string(api_pid_path()).await {
        Ok(pid) => pid,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
    };
    let pid = pid
        .trim()
        .parse::<u32>()
        .context("Riviamigo API pid file is invalid")?;
    if !Path::new(&format!("/proc/{pid}")).exists() {
        return Ok(());
    }
    // The production image guarantees /bin/sh through its process supervisor,
    // but intentionally does not install procps' external `kill` executable.
    let status = Command::new("/bin/sh")
        .args(["-c", "kill -TERM \"$1\"", "riviamigo-restore-agent"])
        .arg(pid.to_string())
        .status()
        .await?;
    if !status.success() {
        anyhow::bail!("could not stop the Riviamigo API process");
    }
    for _ in 0..300 {
        if !Path::new(&format!("/proc/{pid}")).exists() {
            return Ok(());
        }
        sleep(Duration::from_millis(100)).await;
    }
    anyhow::bail!("Riviamigo API did not stop before restore")
}

#[cfg(windows)]
async fn stop_api_process() -> anyhow::Result<()> {
    let pid = fs::read_to_string(api_pid_path()).await?;
    let status = Command::new("taskkill")
        .args(["/PID", pid.trim(), "/T", "/F"])
        .status()
        .await?;
    if !status.success() {
        anyhow::bail!("could not stop the Riviamigo API process");
    }
    for _ in 0..300 {
        let still_running = Command::new("tasklist")
            .args(["/FI", &format!("PID eq {}", pid.trim()), "/NH"])
            .output()
            .await
            .map(|output| String::from_utf8_lossy(&output.stdout).contains(pid.trim()))
            .unwrap_or(false);
        if !still_running {
            return Ok(());
        }
        sleep(Duration::from_millis(100)).await;
    }
    anyhow::bail!("Riviamigo API did not stop before restore")
}

async fn extract_package(config: &Config, package: &Path, staging: &Path) -> anyhow::Result<()> {
    backups::extract_recovery_package_with_limits(package, staging, &config.recovery).await?;
    Ok(())
}

async fn stage_recovery_package(
    config: &Config,
    job_id: Uuid,
    host: bool,
    package: &Path,
) -> anyhow::Result<PathBuf> {
    let mut source = fs::File::open(package).await?;
    Ok(
        riviamigo_api::services::artifact_files::stage_restore_reader(
            Path::new(&config.backup_artifact_dir),
            job_id,
            host,
            &mut source,
            &config.recovery,
        )
        .await?,
    )
}

fn ensure_recovery_free_space(path: &Path, minimum: u64) -> anyhow::Result<()> {
    let available = fs2::available_space(path)?;
    if available < minimum {
        anyhow::bail!(
            "recovery storage needs at least {} GiB free before continuing",
            minimum / 1024 / 1024 / 1024
        );
    }
    Ok(())
}

async fn terminate_database_sessions(config: &Config) -> anyhow::Result<()> {
    run_psql(
        config,
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid();",
    )
    .await
}

async fn build_restore_toc(dump: &Path, toc_path: &Path) -> anyhow::Result<()> {
    let output = Command::new("pg_restore")
        .arg("--list")
        .arg(dump)
        .output()
        .await?;
    if !output.status.success() {
        anyhow::bail!(
            "pg_restore could not inspect the recovery dump: {}",
            stderr_text(&output)
        );
    }
    let list = String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter(|line| !restore_policy::skip_toc_entry(line))
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(toc_path, format!("{list}\n")).await?;
    Ok(())
}

async fn run_pg_restore(config: &Config, dump: &Path, toc_path: &Path) -> anyhow::Result<()> {
    let mut command = postgres_command("pg_restore", config)?;
    let output = command
        .arg("--no-owner")
        .arg("--no-privileges")
        .arg("--exit-on-error")
        .arg("--single-transaction")
        .arg(format!("--use-list={}", toc_path.display()))
        .arg(dump)
        .output()
        .await?;
    if output.status.success() {
        return Ok(());
    }
    anyhow::bail!("pg_restore failed: {}", stderr_text(&output))
}

/// Creates the unprivileged candidate role. The statement carries the role's
/// password as a literal, so it runs on a connection with statement logging
/// off; otherwise `sqlx=debug` would write the password to the log. Failures
/// are reported without the statement text.
async fn create_restore_role(
    config: &Config,
    role: &str,
    password: &str,
    valid_until: chrono::DateTime<chrono::Utc>,
) -> anyhow::Result<()> {
    use sqlx::{postgres::PgConnectOptions, ConnectOptions, Connection};
    let options = config
        .database_url
        .parse::<PgConnectOptions>()
        .context("parsing the database URL")?
        .disable_statement_logging();
    let mut connection = options
        .connect()
        .await
        .context("connecting to create the restore role")?;
    let statement = format!(
        "CREATE ROLE {} LOGIN PASSWORD {} VALID UNTIL {} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 4",
        quote_identifier(role),
        quote_literal(password),
        quote_literal(&valid_until.to_rfc3339())
    );
    let result = sqlx::query(sqlx::AssertSqlSafe(statement))
        .execute(&mut connection)
        .await;
    if let Err(error) = connection.close().await {
        tracing::debug!(error = %error, "restore role connection close failed");
    }
    result.map(|_| ()).context("creating the restore role")
}

/// A child process's stderr, trimmed and with credentials masked. It becomes
/// part of an error that is logged and recorded on the restore job.
fn stderr_text(output: &std::process::Output) -> String {
    riviamigo_api::logging::redact(String::from_utf8_lossy(&output.stderr).trim()).into_owned()
}

struct PreparedDatabase {
    candidate_database: String,
    previous_database: String,
    validation_report: restore_compatibility::CandidatePreparationReport,
}

async fn prepare_restore_database(
    config: &Config,
    job_id: Uuid,
    dump: &Path,
    manifest: &serde_json::Value,
    settings: &Path,
    history: Option<&Path>,
    target_history: Option<&restore_jobs::BackupCatalogSnapshot>,
) -> anyhow::Result<PreparedDatabase> {
    let restore_database = format!("riviamigo_restore_{}", job_id.simple());
    let previous_database = format!("riviamigo_previous_{}", job_id.simple());
    let restore_config = config_with_database(config, &restore_database)?;
    let toc_path = dump.with_extension("restore-toc");
    // A dump restores only into the TimescaleDB version that wrote it. An
    // older package starts on its own version and is updated after
    // timescaledb_post_restore(), as TimescaleDB documents. Checked before
    // anything is created, so a package this image cannot restore leaves
    // nothing behind.
    let candidate_timescale = candidate_timescale_version(config, manifest).await?;

    if database_exists(config, &restore_database).await? {
        drop_database(config, &restore_database).await?;
    }
    create_database(config, &restore_database).await?;
    tracing::debug!(job_id = %job_id, "candidate database created");
    let restore_role = format!("riviamigo_restore_owner_{}", job_id.simple());
    let mut role_password_bytes = [0_u8; 32];
    rand::RngCore::fill_bytes(&mut rand::thread_rng(), &mut role_password_bytes);
    let role_password = hex::encode(role_password_bytes);
    let mut archive_config = restore_config.clone();
    let mut archive_url = url::Url::parse(&archive_config.database_url)?;
    archive_url
        .set_username(&restore_role)
        .map_err(|_| anyhow::anyhow!("invalid restore role"))?;
    archive_url
        .set_password(Some(&role_password))
        .map_err(|_| anyhow::anyhow!("invalid restore password"))?;
    archive_config.database_url = archive_url.to_string();
    let restore_result = async {
        let timescale_version_clause = candidate_timescale
            .as_deref()
            .map(|version| format!(" VERSION {}", quote_literal(version)))
            .unwrap_or_default();
        inject_restore_fault("timescale_pre_restore")?;
        run_psql_with_retry(
            &restore_config,
            &format!("CREATE SCHEMA IF NOT EXISTS riviamigo; CREATE EXTENSION IF NOT EXISTS timescaledb WITH SCHEMA public{timescale_version_clause}; CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public; CREATE EXTENSION IF NOT EXISTS cube WITH SCHEMA riviamigo; CREATE EXTENSION IF NOT EXISTS earthdistance WITH SCHEMA riviamigo; SELECT timescaledb_pre_restore();"),
            30,
        )
        .await?;
        let pool = riviamigo_api::db::pool::create_pool(&restore_config.database_url).await?;
        let valid_until = chrono::Utc::now() + chrono::Duration::seconds(config.recovery.restore_deadline_seconds as i64);
        // No memberships, superuser privileges, cluster administration or file/
        // program roles. Only this fresh candidate receives object privileges.
        create_restore_role(&restore_config, &restore_role, &role_password, valid_until).await?;
        tracing::debug!(job_id = %job_id, "candidate owner role created");
        sqlx::raw_sql(sqlx::AssertSqlSafe(format!("REVOKE CONNECT ON DATABASE {} FROM PUBLIC; GRANT CONNECT, CREATE, TEMPORARY ON DATABASE {} TO {}; GRANT USAGE, CREATE ON SCHEMA public, riviamigo TO {}; ALTER SCHEMA riviamigo OWNER TO {};", quote_identifier(&restore_database), quote_identifier(&restore_database), quote_identifier(&restore_role), quote_identifier(&restore_role), quote_identifier(&restore_role))))
            .execute(&pool).await?;
        // Timescale's installed extension owns its catalog tables. COPY needs
        // data privileges, never extension ownership or a superuser fallback.
        for schema in ["_timescaledb_catalog", "_timescaledb_config", "_timescaledb_internal"] {
            if schema == "_timescaledb_internal" {
                sqlx::raw_sql(sqlx::AssertSqlSafe(format!("GRANT CREATE ON SCHEMA _timescaledb_internal TO {};", quote_identifier(&restore_role)))).execute(&pool).await?;
            }
            sqlx::raw_sql(sqlx::AssertSqlSafe(format!("GRANT USAGE ON SCHEMA {} TO {}; GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA {} TO {}; GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA {} TO {};", quote_identifier(schema), quote_identifier(&restore_role), quote_identifier(schema), quote_identifier(&restore_role), quote_identifier(schema), quote_identifier(&restore_role)))).execute(&pool).await?;
        }
        pool.close().await;
        build_restore_toc(dump, &toc_path).await?;
        let dump_started = std::time::Instant::now();
        run_pg_restore(&archive_config, dump, &toc_path).await?;
        tracing::debug!(job_id = %job_id, duration_ms = dump_started.elapsed().as_millis() as u64, "database dump restored into candidate");
        inject_restore_fault("dump_restored")?;
        let pool = riviamigo_api::db::pool::create_pool(&archive_config.database_url).await?;
        let validation_report = restore_compatibility::prepare_candidate_schema(
            &pool,
            &config.database_url,
            manifest,
        )
        .await?;
        tracing::debug!(job_id = %job_id, "candidate schema prepared and validated");
        if let Some(history) = history {
            if path_exists("operational history check", history).await {
                restore_history::merge(&pool, history, config.recovery.max_history_bytes).await?;
            }
        }
        if let Some(target_history) = target_history {
            restore_jobs::merge_catalog_snapshot(&pool, target_history).await?;
        }
        pool.close().await;
        run_psql(&restore_config, "SELECT timescaledb_post_restore();").await?;
        if candidate_timescale.is_some() {
            match timescale_extension::update_timescaledb_extension(&restore_config.database_url).await? {
                ExtensionUpdate::Updated { from, to } => tracing::info!(
                    job_id = %job_id,
                    from = %from,
                    to = %to,
                    "candidate timescaledb extension updated"
                ),
                outcome => anyhow::bail!("candidate timescaledb extension was not updated: {outcome:?}"),
            }
        }
        restore_backup_settings(&archive_config, settings).await?;
        // Keep object ownership on this unprivileged role. Promoting archive
        // functions to the bootstrap owner would undo the execution boundary.
        run_psql(config, &format!("ALTER ROLE {} NOLOGIN PASSWORD NULL;", quote_identifier(&restore_role))).await?;
        tracing::debug!(job_id = %job_id, "candidate owner role locked");
        Ok::<_, anyhow::Error>(validation_report)
    }
    .await;
    let validation_report = match restore_result {
        Ok(report) => report,
        Err(error) => {
            if let Err(cleanup) = cleanup_failed_candidate(config, job_id).await {
                tracing::error!(job_id = %job_id, error = ?cleanup, "candidate cleanup failed; database and credentials may remain");
            }
            report_removal("restore toc", fs::remove_file(&toc_path).await);
            return Err(error);
        }
    };
    report_removal("restore toc", fs::remove_file(&toc_path).await);
    Ok(PreparedDatabase {
        candidate_database: restore_database,
        previous_database,
        validation_report,
    })
}

/// The TimescaleDB version a candidate must start on, or `None` for the
/// server's default. Packages newer than the server are rejected by preflight.
async fn candidate_timescale_version(
    config: &Config,
    manifest: &serde_json::Value,
) -> anyhow::Result<Option<String>> {
    let Some(source) = manifest
        .pointer("/source/timescale_version")
        .and_then(serde_json::Value::as_str)
    else {
        return Ok(None);
    };
    use sqlx::Connection;
    let maintenance = config_with_database(config, "postgres")?;
    let mut connection = sqlx::PgConnection::connect(&maintenance.database_url).await?;
    let (default_version, offered): (String, bool) = sqlx::query_as(
        "SELECT default_version, EXISTS (SELECT 1 FROM pg_available_extension_versions \
                WHERE name = 'timescaledb' AND version = $1) \
         FROM pg_available_extensions WHERE name = 'timescaledb'",
    )
    .bind(source)
    .fetch_one(&mut connection)
    .await?;
    connection.close().await?;
    choose_candidate_timescale_version(source, &default_version, offered)
}

fn choose_candidate_timescale_version(
    source: &str,
    default_version: &str,
    offered: bool,
) -> anyhow::Result<Option<String>> {
    let is_version = !source.is_empty()
        && source
            .split('.')
            .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()));
    if !is_version {
        anyhow::bail!("the package records an invalid TimescaleDB version");
    }
    match timescale_extension::compare_versions(source, default_version) {
        Some(std::cmp::Ordering::Less) if offered => Ok(Some(source.to_string())),
        Some(std::cmp::Ordering::Less) => anyhow::bail!(
            "the package was written by TimescaleDB {source}, which this database image no longer ships; restore it with an image that does, then upgrade"
        ),
        _ => Ok(None),
    }
}

fn config_with_database(config: &Config, database: &str) -> anyhow::Result<Config> {
    let mut cloned = config.clone();
    let mut url = url::Url::parse(&config.database_url)?;
    url.set_path(&format!("/{database}"));
    cloned.database_url = url.to_string();
    Ok(cloned)
}

/// Make interrupted credentials unusable at startup. Roles with live object
/// dependencies remain NOLOGIN owners; orphan roles are removed after DB cleanup.
async fn cleanup_restore_roles(config: &Config) -> anyhow::Result<()> {
    // Application database names may be temporarily absent during a swap.
    let maintenance = config_with_database(config, "postgres")?;
    let pool = riviamigo_api::db::pool::create_pool(&maintenance.database_url).await?;
    let roles: Vec<String> = sqlx::query_scalar(
        "SELECT rolname FROM pg_roles WHERE rolname ~ '^riviamigo_restore_owner_[0-9a-f]{32}$'",
    )
    .fetch_all(&pool)
    .await?;
    for role in roles {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "ALTER ROLE {} NOLOGIN PASSWORD NULL",
            quote_identifier(&role)
        )))
        .execute(&pool)
        .await?;
        let dependent: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM pg_shdepend WHERE refclassid = 'pg_authid'::regclass AND refobjid = (SELECT oid FROM pg_roles WHERE rolname = $1))").bind(&role).fetch_one(&pool).await?;
        if !dependent {
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "DROP ROLE {}",
                quote_identifier(&role)
            )))
            .execute(&pool)
            .await?;
        }
    }
    pool.close().await;
    Ok(())
}

async fn create_database(config: &Config, database: &str) -> anyhow::Result<()> {
    let sql = format!(
        "CREATE DATABASE {database} TEMPLATE template0;",
        database = quote_identifier(database)
    );
    run_psql_on_database(config, "postgres", &sql).await
}

async fn swap_databases(
    config: &Config,
    restore_database: &str,
    previous_database: &str,
) -> anyhow::Result<()> {
    let sql = format!(
        r#"
        SELECT pg_terminate_backend(pid)
        FROM pg_stat_activity
        WHERE datname IN ('riviamigo', {restore_database_literal})
          AND pid <> pg_backend_pid();
        ALTER DATABASE riviamigo RENAME TO {previous_database};
        ALTER DATABASE {restore_database} RENAME TO riviamigo;
        "#,
        restore_database_literal = quote_literal(restore_database),
        previous_database = quote_identifier(previous_database),
        restore_database = quote_identifier(restore_database),
    );
    run_psql_on_database(config, "postgres", &sql).await
}

async fn rollback_databases(
    config: &Config,
    previous_database: &str,
    failed_database: &str,
) -> anyhow::Result<()> {
    let sql = format!(
        r#"
        SELECT pg_terminate_backend(pid)
        FROM pg_stat_activity
        WHERE datname IN ('riviamigo', {previous_literal})
          AND pid <> pg_backend_pid();
        ALTER DATABASE riviamigo RENAME TO {failed};
        ALTER DATABASE {previous} RENAME TO riviamigo;
        "#,
        previous_literal = quote_literal(previous_database),
        failed = quote_identifier(failed_database),
        previous = quote_identifier(previous_database),
    );
    run_psql_on_database(config, "postgres", &sql).await
}

async fn drop_database(config: &Config, database: &str) -> anyhow::Result<()> {
    let sql = format!(
        "DROP DATABASE IF EXISTS {database} WITH (FORCE);",
        database = quote_identifier(database)
    );
    run_psql_on_database(config, "postgres", &sql).await?;
    cleanup_restore_roles(config).await
}

async fn database_exists(config: &Config, database: &str) -> anyhow::Result<bool> {
    let mut command = postgres_command_for_database("psql", config, "postgres")?;
    let output = command
        .arg("-At")
        .arg("-v")
        .arg("ON_ERROR_STOP=1")
        .arg("-c")
        .arg(format!(
            "SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = {});",
            quote_literal(database)
        ))
        .output()
        .await?;
    if !output.status.success() {
        anyhow::bail!("could not inspect database state: {}", stderr_text(&output));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim() == "t")
}

async fn run_psql_on_database(config: &Config, database: &str, sql: &str) -> anyhow::Result<()> {
    let mut command = postgres_command_for_database("psql", config, database)?;
    let output = command
        .arg("-v")
        .arg("ON_ERROR_STOP=1")
        .arg("-c")
        .arg(sql)
        .output()
        .await?;
    if output.status.success() {
        return Ok(());
    }
    anyhow::bail!("psql failed: {}", stderr_text(&output))
}

async fn run_psql(config: &Config, sql: &str) -> anyhow::Result<()> {
    let database = url::Url::parse(&config.database_url)?
        .path()
        .trim_start_matches('/')
        .to_string();
    run_psql_on_database(config, &database, sql).await
}

async fn run_psql_with_retry(config: &Config, sql: &str, attempts: u32) -> anyhow::Result<()> {
    let mut last_error = None;
    for attempt in 1..=attempts.max(1) {
        match run_psql(config, sql).await {
            Ok(()) => return Ok(()),
            Err(error) => {
                tracing::debug!(attempt, error = %error, "postgres not ready; retrying");
                last_error = Some(error);
            }
        }
        sleep(Duration::from_secs(1)).await;
    }
    Err(last_error.unwrap_or_else(|| anyhow::anyhow!("PostgreSQL readiness retry failed")))
}

fn postgres_command(program: &str, config: &Config) -> anyhow::Result<Command> {
    let database = url::Url::parse(&config.database_url)?
        .path()
        .trim_start_matches('/')
        .to_string();
    postgres_command_for_database(program, config, &database)
}

fn postgres_command_for_database(
    program: &str,
    config: &Config,
    database: &str,
) -> anyhow::Result<Command> {
    let url = url::Url::parse(&config.database_url)?;
    let mut command = Command::new(program);
    command.kill_on_drop(true);
    if let Some(host) = url.host_str() {
        command.arg(format!("--host={host}"));
    }
    if let Some(port) = url.port() {
        command.arg(format!("--port={port}"));
    }
    if !url.username().is_empty() {
        command.arg(format!("--username={}", url.username()));
    }
    if !database.is_empty() {
        command.arg(format!("--dbname={database}"));
    }
    if let Some(password) = url.password() {
        command.env("PGPASSWORD", password);
    }
    Ok(command)
}

fn quote_identifier(value: &str) -> String {
    format!("\"{}\"", value.replace('"', "\"\""))
}

fn quote_literal(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

async fn restore_backup_settings(config: &Config, path: &Path) -> anyhow::Result<()> {
    let value: serde_json::Value =
        restore_history::read_bounded_json(path, config.recovery.max_settings_bytes)?;
    if value.get("present").and_then(|value| value.as_bool()) != Some(true) {
        return Ok(());
    }
    riviamigo_api::services::artifact_files::validate_prefix(
        value
            .get("prefix")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default(),
    )?;
    let json_literal = serde_json::to_string(&value)?.replace('\'', "''");
    let sql = format!(
        r#"
        ALTER TABLE riviamigo.backup_settings
          ADD COLUMN IF NOT EXISTS local_enabled boolean NOT NULL DEFAULT true,
          ADD COLUMN IF NOT EXISTS s3_enabled boolean NOT NULL DEFAULT false;
        INSERT INTO riviamigo.backup_settings (
          id, enabled, frequency, run_at, timezone, day_of_week, day_of_month,
          retention_count, local_enabled, s3_enabled, target_type, endpoint, region, bucket, prefix, access_key,
          secret_key_encrypted, updated_at, updated_by
        )
        SELECT TRUE, enabled, frequency, run_at::time, timezone, day_of_week, day_of_month,
          retention_count, COALESCE(local_enabled, TRUE), COALESCE(s3_enabled, FALSE), target_type, endpoint, region, bucket, prefix, access_key,
          NULL, now(), NULL
        FROM jsonb_to_record('{json_literal}'::jsonb) AS settings(
          present boolean, enabled boolean, frequency text, run_at text, timezone text,
          day_of_week smallint, day_of_month smallint, retention_count integer, local_enabled boolean, s3_enabled boolean,
          target_type text, endpoint text, region text, bucket text, prefix text, access_key text
        )
        ON CONFLICT (id) DO UPDATE SET
          enabled = EXCLUDED.enabled, frequency = EXCLUDED.frequency, run_at = EXCLUDED.run_at,
          timezone = EXCLUDED.timezone, day_of_week = EXCLUDED.day_of_week,
          day_of_month = EXCLUDED.day_of_month, retention_count = EXCLUDED.retention_count,
          local_enabled = EXCLUDED.local_enabled, s3_enabled = EXCLUDED.s3_enabled,
          target_type = EXCLUDED.target_type, endpoint = EXCLUDED.endpoint,
          region = EXCLUDED.region, bucket = EXCLUDED.bucket, prefix = EXCLUDED.prefix,
          access_key = EXCLUDED.access_key, secret_key_encrypted = NULL,
          updated_at = now(), updated_by = NULL;
        INSERT INTO riviamigo.system_config (key, value)
        SELECT 'app_timezone', timezone
        FROM jsonb_to_record('{json_literal}'::jsonb) AS settings(timezone text)
        WHERE timezone IS NOT NULL AND btrim(timezone) <> ''
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
    "#
    );
    run_psql(config, &sql).await
}

struct ArtworkActivation {
    destination: PathBuf,
    previous: PathBuf,
}

async fn activate_artwork(
    config: &Config,
    source: &Path,
    job_id: Uuid,
) -> anyhow::Result<ArtworkActivation> {
    let destination = PathBuf::from(&config.vehicle_image_cache_dir);
    let parent = destination
        .parent()
        .ok_or_else(|| anyhow::anyhow!("invalid artwork path"))?;
    fs::create_dir_all(parent).await?;
    let incoming = parent.join(format!(".vehicle-images-restore-{job_id}"));
    if path_exists("artwork staging check", &incoming).await {
        fs::remove_dir_all(&incoming).await?;
    }
    copy_directory(source, &incoming).await?;
    let previous = parent.join(format!(".vehicle-images-before-{job_id}"));
    if path_exists("artwork destination check", &destination).await {
        fs::rename(&destination, &previous).await?;
    }
    fs::rename(&incoming, &destination).await?;
    Ok(ArtworkActivation {
        destination,
        previous,
    })
}

async fn rollback_artwork(activation: &ArtworkActivation) -> anyhow::Result<()> {
    if path_exists(
        "artwork rollback destination check",
        &activation.destination,
    )
    .await
    {
        fs::remove_dir_all(&activation.destination).await?;
    }
    if path_exists("artwork rollback previous check", &activation.previous).await {
        fs::rename(&activation.previous, &activation.destination).await?;
    }
    Ok(())
}

async fn finalize_artwork(activation: &ArtworkActivation) {
    if path_exists("previous artwork check", &activation.previous).await {
        report_removal(
            "previous artwork",
            fs::remove_dir_all(&activation.previous).await,
        );
    }
}

async fn copy_directory(source: &Path, destination: &Path) -> anyhow::Result<()> {
    let source = source.to_path_buf();
    let destination = destination.to_path_buf();
    tokio::task::spawn_blocking(move || {
        std::fs::create_dir_all(&destination)?;
        for entry in walkdir::WalkDir::new(&source) {
            let entry = entry?;
            let relative = entry.path().strip_prefix(&source)?;
            let target = destination.join(relative);
            if entry.file_type().is_dir() {
                std::fs::create_dir_all(target)?;
            } else if entry.file_type().is_file() {
                std::fs::copy(entry.path(), target)?;
            }
        }
        Ok::<(), anyhow::Error>(())
    })
    .await??;
    Ok(())
}

async fn wait_for_api_health(config: &Config) -> anyhow::Result<()> {
    let client = reqwest::Client::new();
    let health_url = format!("http://127.0.0.1:{}/health", config.port);
    for _ in 0..180 {
        if client
            .get(&health_url)
            .send()
            .await
            .is_ok_and(|response| response.status().is_success())
        {
            return Ok(());
        }
        sleep(Duration::from_secs(1)).await;
    }
    anyhow::bail!("restored application did not become healthy within 180 seconds")
}

async fn verify_api_state(config: &Config) -> anyhow::Result<()> {
    wait_for_api_health(config).await?;
    let setup_url = format!("http://127.0.0.1:{}/v1/auth/setup", config.port);
    let response = reqwest::Client::new().get(setup_url).send().await?;
    if !response.status().is_success() {
        anyhow::bail!(
            "restored application setup-state check failed with {}",
            response.status()
        );
    }
    let payload: serde_json::Value = response.json().await?;
    if payload
        .get("setup_required")
        .and_then(serde_json::Value::as_bool)
        != Some(false)
    {
        anyhow::bail!("restored application unexpectedly requires owner setup");
    }
    Ok(())
}

#[cfg(test)]
mod security_tests {
    use super::*;

    #[tokio::test]
    #[ignore = "requires a disposable Timescale server and PostgreSQL client tools"]
    async fn restore_deadline_cleans_a_role_and_candidate_while_pg_restore_is_executing() {
        let mut config = Config::from_env().expect("isolated fixture configuration");
        config.recovery.restore_deadline_seconds = 10;
        let files = tempfile::tempdir().unwrap();
        let id = Uuid::new_v4();
        let source = format!("riviamigo_timeout_source_{}", id.simple());
        create_database(&config, &source).await.unwrap();
        let source_config = config_with_database(&config, &source).unwrap();
        // pg_dump records the slow replacement function and index definition;
        // pg_restore must execute the index expression against the copied row.
        run_psql(&source_config, "CREATE SCHEMA riviamigo; CREATE FUNCTION public.slow_restore_index(integer) RETURNS integer LANGUAGE SQL IMMUTABLE AS 'SELECT $1'; CREATE TABLE riviamigo.timeout_probe(id integer); INSERT INTO riviamigo.timeout_probe VALUES (1); CREATE INDEX timeout_probe_idx ON riviamigo.timeout_probe(public.slow_restore_index(id)); CREATE OR REPLACE FUNCTION public.slow_restore_index(integer) RETURNS integer LANGUAGE SQL IMMUTABLE AS 'SELECT $1 FROM pg_sleep(30)';").await.unwrap();
        let dump = files.path().join("database.dump");
        let dumped = postgres_command("pg_dump", &source_config)
            .unwrap()
            .arg("--format=custom")
            .arg(format!("--file={}", dump.display()))
            .output()
            .await
            .unwrap();
        assert!(dumped.status.success(), "fixture dump failed");
        let job_config = config.clone();
        let settings = files.path().join("backup-settings.json");
        fs::write(&settings, b"{}").await.unwrap();
        let worker = tokio::spawn(async move {
            let manifest = json!({});
            with_restore_deadline(
                &job_config,
                id,
                prepare_restore_database(&job_config, id, &dump, &manifest, &settings, None, None),
            )
            .await
        });
        let admin = riviamigo_api::db::pool::create_pool(&config.database_url)
            .await
            .unwrap();
        let role = format!("riviamigo_restore_owner_{}", id.simple());
        tokio::time::timeout(Duration::from_secs(9), async {
            loop {
                let executing: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE usename=$1 AND state='active' AND wait_event='PgSleep' AND query LIKE '%CREATE INDEX%')")
                    .bind(&role).fetch_one(&admin).await.unwrap();
                if executing { break; }
                sleep(Duration::from_millis(20)).await;
            }
        }).await.expect("actual pg_restore reached its sleeping archive-defined index");
        let login: bool = sqlx::query_scalar("SELECT rolcanlogin FROM pg_roles WHERE rolname=$1")
            .bind(&role)
            .fetch_one(&admin)
            .await
            .unwrap();
        assert!(login, "the temporary LOGIN exists before timeout");
        let error = worker
            .await
            .unwrap()
            .err()
            .expect("restore deadline must expire");
        assert!(error.to_string().contains("deadline"), "{error}");
        assert!(
            !database_exists(&config, &format!("riviamigo_restore_{}", id.simple()))
                .await
                .unwrap()
        );
        let remaining: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=$1)")
                .bind(&role)
                .fetch_one(&admin)
                .await
                .unwrap();
        assert!(!remaining, "timed-out candidate owner and password removed");
        let sessions: i64 =
            sqlx::query_scalar("SELECT count(*) FROM pg_stat_activity WHERE usename=$1")
                .bind(&role)
                .fetch_one(&admin)
                .await
                .unwrap();
        assert_eq!(sessions, 0, "archive execution backend terminated");
        admin.close().await;
        drop_database(&config, &source).await.unwrap();
    }

    #[tokio::test]
    #[ignore = "requires a disposable Timescale server and RIVIAMIGO_TEST_RESTORE_PACKAGE"]
    async fn historical_restore_uses_an_unprivileged_nonlogin_object_owner() {
        let package = PathBuf::from(
            std::env::var("RIVIAMIGO_TEST_RESTORE_PACKAGE").expect("fixture package"),
        );
        let mut config = Config::from_env().expect("isolated fixture configuration");
        let temp = tempfile::tempdir().unwrap();
        config.backup_artifact_dir = temp.path().to_string_lossy().into_owned();
        let staging = temp.path().join("extracted");
        let package = backups::validate_recovery_package_with_limits(&package, &config.recovery)
            .await
            .unwrap();
        let path = PathBuf::from(std::env::var("RIVIAMIGO_TEST_RESTORE_PACKAGE").unwrap());
        extract_package(&config, &path, &staging).await.unwrap();
        let id = Uuid::new_v4();
        let prepared = prepare_restore_database(
            &config,
            id,
            &staging.join("database.dump"),
            &package.manifest,
            &staging.join("backup-settings.json"),
            Some(&staging.join("operational-history.json")),
            None,
        )
        .await
        .expect("historical candidate restore");
        let admin = riviamigo_api::db::pool::create_pool(&config.database_url)
            .await
            .unwrap();
        let role = format!("riviamigo_restore_owner_{}", id.simple());
        let attributes: (bool, bool, bool, bool, bool, Option<String>) = sqlx::query_as("SELECT rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolcanlogin, rolpassword FROM pg_authid WHERE rolname=$1").bind(&role).fetch_one(&admin).await.unwrap();
        assert_eq!(attributes, (false, false, false, false, false, None));
        let candidate = config_with_database(&config, &prepared.candidate_database).unwrap();
        let pool = riviamigo_api::db::pool::create_pool(&candidate.database_url)
            .await
            .unwrap();
        for table in restore_policy::PROTECTED_TABLES {
            if *table == "authentication_settings"
                || *table == "backup_settings"
                || *table == "backup_runs"
                || *table == "backup_artifacts"
                || *table == "backup_restore_requests"
                || *table == "system_config"
            {
                continue;
            }
            let count: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
                "SELECT count(*) FROM riviamigo.\"{table}\""
            )))
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(count, 0, "protected table {table}");
        }
        let auth: (bool, bool, Option<Vec<u8>>) = sqlx::query_as("SELECT oidc_enabled, password_login_enabled, client_secret_encrypted FROM riviamigo.authentication_settings").fetch_one(&pool).await.unwrap();
        assert_eq!(auth, (false, true, None));
        pool.close().await;
        // Re-enable only this fixture's owner to test actual server permission
        // denial, then remove the disposable candidate and role.
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "ALTER ROLE {} LOGIN PASSWORD 'isolated-role-denial-fixture'",
            quote_identifier(&role)
        )))
        .execute(&admin)
        .await
        .unwrap();
        let mut restricted_url = url::Url::parse(&candidate.database_url).unwrap();
        restricted_url.set_username(&role).unwrap();
        restricted_url
            .set_password(Some("isolated-role-denial-fixture"))
            .unwrap();
        let restricted = sqlx::postgres::PgPoolOptions::new()
            .max_connections(1)
            .connect(restricted_url.as_str())
            .await
            .unwrap();
        for sql in [
            "SELECT pg_read_file('/etc/passwd')",
            "COPY (SELECT 1) TO PROGRAM 'echo fixture'",
            "CREATE DATABASE riviamigo_security_denial_probe",
        ] {
            let error = sqlx::query(sql)
                .execute(&restricted)
                .await
                .expect_err("privileged operation must be denied");
            assert_eq!(
                error.as_database_error().unwrap().code().as_deref(),
                Some("42501")
            );
        }
        restricted.close().await;
        admin.close().await;
        drop_database(&config, &prepared.candidate_database)
            .await
            .unwrap();
        let admin = riviamigo_api::db::pool::create_pool(&config.database_url)
            .await
            .unwrap();
        let exists: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=$1)")
                .bind(&role)
                .fetch_one(&admin)
                .await
                .unwrap();
        assert!(!exists, "orphan restore role removed");
        admin.close().await;
        let failed_id = Uuid::new_v4();
        std::env::set_var("RIVIAMIGO_RESTORE_FAULT_PHASE", "dump_restored");
        let failed = prepare_restore_database(
            &config,
            failed_id,
            &staging.join("database.dump"),
            &package.manifest,
            &staging.join("backup-settings.json"),
            Some(&staging.join("operational-history.json")),
            None,
        )
        .await;
        std::env::remove_var("RIVIAMIGO_RESTORE_FAULT_PHASE");
        assert!(failed.is_err(), "injected candidate failure");
        assert!(!database_exists(
            &config,
            &format!("riviamigo_restore_{}", failed_id.simple())
        )
        .await
        .unwrap());
        let admin = riviamigo_api::db::pool::create_pool(&config.database_url)
            .await
            .unwrap();
        let orphan: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=$1)")
                .bind(format!("riviamigo_restore_owner_{}", failed_id.simple()))
                .fetch_one(&admin)
                .await
                .unwrap();
        assert!(
            !orphan,
            "failed preparation removes candidate and credentials"
        );
        admin.close().await;
    }
}

#[cfg(test)]
mod timescale_version_tests {
    use super::*;

    #[test]
    fn older_packages_start_the_candidate_on_their_own_timescale_version() {
        assert_eq!(
            choose_candidate_timescale_version("2.28.3", "2.32.2", true).unwrap(),
            Some("2.28.3".to_string())
        );
        assert_eq!(
            choose_candidate_timescale_version("2.32.2", "2.32.2", true).unwrap(),
            None
        );
        assert!(choose_candidate_timescale_version("2.22.0", "2.32.2", false).is_err());
        assert!(choose_candidate_timescale_version("2.28.3'; DROP", "2.32.2", true).is_err());
        assert!(choose_candidate_timescale_version("", "2.32.2", true).is_err());
    }
}
