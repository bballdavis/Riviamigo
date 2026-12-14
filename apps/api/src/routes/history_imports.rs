//! History import routes: bring in history from the Home Assistant Rivian
//! integration or from a `riviamigo.history.v1` file, and undo it.
//!
//! See `docs/architecture/history-import.md`.

use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    db::vehicles::require_vehicle_manager_access,
    errors::AppError,
    middleware::auth::{AppState, AuthUser},
    services::history_import::{
        catalog::{self, Catalog},
        file_format::{FileFormat, MAX_FILE_BYTES},
        home_assistant::{self, discovery::Discovery, AccessToken, HomeAssistant},
        job::{self, FileImport, FileSummary, HomeAssistantPlan},
        rows::{ImportMode, NativeSpan},
        store::{self, HistoryImport, NewImport},
    },
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/history-imports/catalog", get(get_catalog))
        .route("/vehicles/{id}/history-imports", get(list_imports))
        .route(
            "/vehicles/{id}/history-imports/home-assistant/discover",
            post(discover_home_assistant),
        )
        .route(
            "/vehicles/{id}/history-imports/home-assistant",
            post(start_home_assistant),
        )
        .route(
            "/vehicles/{id}/history-imports/{import_id}/cancel",
            post(cancel_import),
        )
        .route(
            "/vehicles/{id}/history-imports/{import_id}",
            axum::routing::delete(undo_import),
        )
}

/// File uploads are larger than the common 64 KB body limit.
pub fn upload_router() -> Router<AppState> {
    Router::new().route(
        "/vehicles/{id}/history-imports/file",
        post(import_file).layer(DefaultBodyLimit::max(MAX_FILE_BYTES)),
    )
}

async fn get_catalog(_auth: AuthUser) -> Json<Catalog> {
    Json(catalog::catalog())
}

#[derive(Serialize)]
struct ImportList {
    imports: Vec<HistoryImport>,
    /// Earliest telemetry Riviamigo collected itself.
    native_first_ts: Option<DateTime<Utc>>,
}

async fn list_imports(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(vehicle_id): Path<Uuid>,
) -> Result<Json<ImportList>, AppError> {
    require_vehicle_manager_access(&state.pool, &auth, vehicle_id).await?;
    let imports = store::list(&state.pool, vehicle_id).await?;
    // Finish the rollup refresh of any import that was interrupted.
    job::refresh_pending_in_background(state.pool.clone(), vehicle_id);
    Ok(Json(ImportList {
        imports,
        native_first_ts: store::native_first_ts_cached(&state.pool, vehicle_id).await?,
    }))
}

/// The vehicle's collected telemetry span, read exactly where an import is
/// planned.
async fn native_span(state: &AppState, vehicle_id: Uuid) -> Result<NativeSpan, AppError> {
    Ok(NativeSpan {
        first: store::native_first_ts(&state.pool, vehicle_id).await?,
        last: store::native_last_ts(&state.pool, vehicle_id).await?,
    })
}

#[derive(Deserialize)]
struct Connection {
    base_url: String,
    access_token: String,
}

async fn connect(connection: &Connection) -> Result<HomeAssistant, AppError> {
    let token = AccessToken::new(&connection.access_token)?;
    HomeAssistant::connect(&connection.base_url, token).await
}

async fn discover_home_assistant(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(vehicle_id): Path<Uuid>,
    Json(connection): Json<Connection>,
) -> Result<Json<Discovery>, AppError> {
    require_vehicle_manager_access(&state.pool, &auth, vehicle_id).await?;
    let home_assistant = connect(&connection).await?;
    let vin = job::vehicle_vin(&state.pool, vehicle_id).await?;
    let discovery = job::discover(&home_assistant, vin.as_deref()).await?;
    tracing::info!(
        vehicle_id = %vehicle_id,
        user_id = %auth.user_id,
        vehicles = discovery.vehicles.len(),
        "home assistant history discovery"
    );
    Ok(Json(discovery))
}

#[derive(Deserialize)]
struct HomeAssistantImport {
    #[serde(flatten)]
    connection: Connection,
    /// The Home Assistant device; defaults to the one with this vehicle's VIN.
    device_id: Option<String>,
    #[serde(default)]
    metrics: Vec<String>,
    mode: Option<ImportMode>,
    start: Option<DateTime<Utc>>,
    end: Option<DateTime<Utc>>,
    use_statistics: Option<bool>,
}

async fn start_home_assistant(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(vehicle_id): Path<Uuid>,
    Json(request): Json<HomeAssistantImport>,
) -> Result<(StatusCode, Json<HistoryImport>), AppError> {
    require_vehicle_manager_access(&state.pool, &auth, vehicle_id).await?;
    let metrics = catalog::resolve_selection(&request.metrics).map_err(AppError::Validation)?;
    let mode = request.mode.unwrap_or(ImportMode::BeforeNative);
    let use_statistics = request.use_statistics.unwrap_or(true);
    let native = native_span(&state, vehicle_id).await?;
    let (start, end) = job::plan_range(mode, request.start, request.end, native, Utc::now())?;

    let home_assistant = connect(&request.connection).await?;
    let vin = job::vehicle_vin(&state.pool, vehicle_id).await?;
    let discovery = job::discover(&home_assistant, vin.as_deref()).await?;
    let vehicle = match &request.device_id {
        Some(device_id) => discovery
            .vehicles
            .into_iter()
            .find(|vehicle| &vehicle.device_id == device_id),
        None => discovery
            .vehicles
            .into_iter()
            .find(|vehicle| vehicle.matches_vehicle),
    }
    .ok_or_else(|| {
        AppError::Validation("Pick which Rivian vehicle in Home Assistant to import from".into())
    })?;
    if home_assistant::discovery::selected_entities(&vehicle, &metrics).is_empty() {
        return Err(AppError::Validation(
            "That vehicle has no Home Assistant entities for the metrics you picked".into(),
        ));
    }

    let label = home_assistant::source_label(home_assistant.base());
    let slot = job::reserve_slot()?;
    let import = store::create(
        &state.pool,
        NewImport {
            vehicle_id,
            created_by: auth.user_id,
            source: "home_assistant",
            source_label: &label,
            mode,
            metrics: metrics.iter().map(|metric| metric.id.to_string()).collect(),
            options: serde_json::json!({
                "device_id": vehicle.device_id,
                "device_name": vehicle.name,
                "start": start,
                "end": end,
                "use_statistics": use_statistics,
            }),
        },
    )
    .await?;
    tracing::info!(
        vehicle_id = %vehicle_id,
        user_id = %auth.user_id,
        import_id = %import.id,
        "home assistant history import started"
    );
    let plan = HomeAssistantPlan {
        home_assistant,
        vehicle,
        metrics,
        mode,
        start,
        end,
        native,
        use_statistics,
    };
    job::spawn_with_slot(
        slot,
        job::run_home_assistant(state.pool.clone(), import.clone(), plan),
    );
    Ok((StatusCode::ACCEPTED, Json(import)))
}

#[derive(Deserialize)]
struct FileImportQuery {
    format: Option<FileFormat>,
    mode: Option<ImportMode>,
    #[serde(default)]
    dry_run: bool,
    file_name: Option<String>,
    /// Comma-separated metric ids; empty means the default groups.
    metrics: Option<String>,
}

#[derive(Serialize)]
struct FileImportResponse {
    summary: FileSummary,
    import: Option<HistoryImport>,
}

fn file_label(name: Option<&str>) -> String {
    let name = name
        .map(|name| name.rsplit(['/', '\\']).next().unwrap_or(name))
        .map(|name| {
            name.chars()
                .filter(|c| !c.is_control())
                .take(120)
                .collect::<String>()
        })
        .filter(|name| !name.trim().is_empty());
    name.unwrap_or_else(|| "Uploaded file".into())
}

/// Refuse to start a file import that would write nothing: no sample was
/// accepted, or every accepted sample falls where `mode` keeps collected
/// history. The preview (`dry_run`) still returns these counts.
fn check_importable(summary: &FileSummary, mode: ImportMode) -> Result<(), AppError> {
    if summary.accepted == 0 {
        return Err(AppError::Validation(
            "The file has no samples that can be imported".into(),
        ));
    }
    if summary.outside_mode >= summary.accepted {
        return Err(AppError::Validation(match mode {
            ImportMode::BeforeNative => "Every sample in the file is from after Riviamigo's own history starts, so nothing would be imported. Use \"fill gaps\" mode to import into gaps in collected history.".into(),
            ImportMode::FillGaps => "Every sample in the file is newer than the latest history Riviamigo collected, so nothing would be imported.".into(),
        }));
    }
    Ok(())
}

async fn import_file(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(vehicle_id): Path<Uuid>,
    Query(query): Query<FileImportQuery>,
    body: Bytes,
) -> Result<(StatusCode, Json<FileImportResponse>), AppError> {
    require_vehicle_manager_access(&state.pool, &auth, vehicle_id).await?;
    let ids: Vec<String> = query
        .metrics
        .as_deref()
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
        .collect();
    let metrics = catalog::resolve_selection(&ids).map_err(AppError::Validation)?;
    let mode = query.mode.unwrap_or(ImportMode::BeforeNative);
    let format = query.format.unwrap_or_else(|| {
        let looks_json = body.iter().find(|byte| !byte.is_ascii_whitespace()) == Some(&b'{');
        if looks_json {
            FileFormat::Json
        } else {
            FileFormat::Csv
        }
    });
    let native = native_span(&state, vehicle_id).await?;
    // Read the file once without keeping its samples; the job reads it again
    // slice by slice, so memory holds the file and one slice.
    let scan = {
        let body = body.clone();
        let selected = metrics.clone();
        tokio::task::spawn_blocking(move || job::scan_file(format, &body, &selected, mode, native))
            .await
            .map_err(|error| AppError::Internal(error.into()))?
            .map_err(AppError::Validation)?
    };
    if query.dry_run {
        return Ok((
            StatusCode::OK,
            Json(FileImportResponse {
                summary: scan.summary,
                import: None,
            }),
        ));
    }
    check_importable(&scan.summary, mode)?;
    let label = file_label(query.file_name.as_deref());
    let slot = job::reserve_slot()?;
    let import = store::create(
        &state.pool,
        NewImport {
            vehicle_id,
            created_by: auth.user_id,
            source: "file",
            source_label: &label,
            mode,
            metrics: metrics.iter().map(|metric| metric.id.to_string()).collect(),
            options: serde_json::json!({
                "format": format,
                "first_ts": scan.summary.first_ts,
                "last_ts": scan.summary.last_ts,
            }),
        },
    )
    .await?;
    tracing::info!(
        vehicle_id = %vehicle_id,
        user_id = %auth.user_id,
        import_id = %import.id,
        samples = scan.summary.accepted,
        "history file import started"
    );
    let summary = scan.summary.clone();
    job::spawn_with_slot(
        slot,
        job::run_file(
            state.pool.clone(),
            import.clone(),
            mode,
            native,
            FileImport {
                format,
                body,
                selected: metrics,
                scan,
            },
        ),
    );
    Ok((
        StatusCode::ACCEPTED,
        Json(FileImportResponse {
            summary,
            import: Some(import),
        }),
    ))
}

async fn cancel_import(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((vehicle_id, import_id)): Path<(Uuid, Uuid)>,
) -> Result<Json<HistoryImport>, AppError> {
    require_vehicle_manager_access(&state.pool, &auth, vehicle_id).await?;
    Ok(Json(
        store::request_cancel(&state.pool, vehicle_id, import_id).await?,
    ))
}

async fn undo_import(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((vehicle_id, import_id)): Path<(Uuid, Uuid)>,
) -> Result<(StatusCode, Json<HistoryImport>), AppError> {
    require_vehicle_manager_access(&state.pool, &auth, vehicle_id).await?;
    let slot = job::reserve_slot()?;
    let import = store::claim_undo(&state.pool, vehicle_id, import_id).await?;
    tracing::info!(
        vehicle_id = %vehicle_id,
        user_id = %auth.user_id,
        import_id = %import_id,
        "history import undo started"
    );
    job::spawn_with_slot(slot, job::run_undo(state.pool.clone(), import.clone()));
    Ok((StatusCode::ACCEPTED, Json(import)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_labels_keep_only_the_name() {
        assert_eq!(
            file_label(Some("C:\\Users\\me\\ha-export.csv")),
            "ha-export.csv"
        );
        assert_eq!(file_label(Some("/tmp/x/history.json")), "history.json");
        assert_eq!(file_label(Some("  ")), "Uploaded file");
        assert_eq!(file_label(None), "Uploaded file");
    }

    fn summary(accepted: usize, outside_mode: usize) -> FileSummary {
        FileSummary {
            read: accepted,
            accepted,
            rejected: 0,
            ignored: 0,
            errors: Vec::new(),
            first_ts: None,
            last_ts: None,
            outside_mode,
            metric_counts: Default::default(),
        }
    }

    #[test]
    fn a_file_that_would_write_nothing_does_not_start() {
        let mode = ImportMode::BeforeNative;
        assert!(check_importable(&summary(0, 0), mode).is_err());
        let error = check_importable(&summary(5, 5), mode).unwrap_err();
        assert!(matches!(error, AppError::Validation(message) if message.contains("fill gaps")));
        assert!(check_importable(&summary(5, 5), ImportMode::FillGaps).is_err());
        assert!(check_importable(&summary(5, 4), mode).is_ok());
    }
}
