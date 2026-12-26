//! Who drives a vehicle, and a user's corrections to what a trip recorded
//! about its driver and trailer.

use axum::{
    extract::{Path, State},
    routing::{get, patch},
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;
use uuid::Uuid;

use crate::{
    db::vehicles::{require_vehicle_manager_access, require_vehicle_read_access},
    errors::AppError,
    middleware::auth::{AppState, AuthUser},
    services::trip_drive_data,
};

const MAX_NAME_CHARS: usize = 64;

/// What to call the driver in the joined row `d`: the user's name for them,
/// or a number that stays the same as others are added.
const DRIVER_LABEL_SQL: &str = "COALESCE(d.name, 'Driver ' || (
     SELECT count(*) FROM riviamigo.vehicle_drivers earlier
     WHERE earlier.vehicle_id = d.vehicle_id
       AND (earlier.created_at, earlier.id) <= (d.created_at, d.id)))";

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/vehicles/{vehicle_id}/drivers", get(list_drivers))
        .route(
            "/vehicles/{vehicle_id}/drivers/{driver_id}",
            patch(rename_driver),
        )
        .route(
            "/vehicles/{vehicle_id}/trips/{trip_id}/drive-data",
            patch(correct_trip),
        )
}

/// The drive data fields of a trip, as every trip response carries them.
#[derive(Debug, Serialize, sqlx::FromRow)]
pub(super) struct TripDriveData {
    pack_temp_avg_c: Option<f64>,
    pack_temp_min_c: Option<f64>,
    pack_temp_max_c: Option<f64>,
    /// Seconds each limit was on; null when the vehicle never reported it.
    accel_limited_cold_seconds: Option<i32>,
    regen_limited_cold_seconds: Option<i32>,
    power_limited_cold_seconds: Option<i32>,
    trailer_connected: Option<bool>,
    trailer_source: Option<String>,
    driver_id: Option<Uuid>,
    driver_name: Option<String>,
    driver_source: Option<String>,
    /// The navigation plan beside what was driven; null without one.
    plan: Option<serde_json::Value>,
}

impl TripDriveData {
    /// Who drove is for the people who can open the vehicle. An API key may sit
    /// in another system, so it gets no driver, as it gets no driver list.
    pub(super) fn redact_for(&mut self, auth: &AuthUser) {
        if auth.api_access_level.is_some() {
            self.driver_id = None;
            self.driver_name = None;
            self.driver_source = None;
        }
    }
}

/// The columns of [`TripDriveData`] for the trip `t` and its driver `d`.
pub(super) fn trip_drive_columns() -> String {
    format!(
        "t.pack_temp_avg_c, t.pack_temp_min_c, t.pack_temp_max_c,
         t.accel_limited_cold_seconds, t.regen_limited_cold_seconds, t.power_limited_cold_seconds,
         t.trailer_connected, t.trailer_source, t.driver_id, t.driver_source,
         CASE WHEN d.id IS NOT NULL THEN {DRIVER_LABEL_SQL} END AS driver_name,
         CASE WHEN t.plan_at IS NOT NULL THEN jsonb_build_object(
             'planned_at', t.plan_at, 'start_soc', t.plan_start_soc, 'arrival_soc', t.plan_arrival_soc,
             'energy_kwh', t.plan_energy_kwh, 'distance_mi', t.plan_distance_mi,
             'driven_mi', t.plan_driven_mi, 'used_kwh', t.plan_used_kwh,
             -- Null when either distance is unknown: that is not a missed stop.
             'reached', abs(t.plan_driven_mi - t.plan_distance_mi)
                        <= greatest(1.0, t.plan_distance_mi * 0.05)) END AS plan"
    )
}

pub(super) const TRIP_DRIVER_JOIN: &str =
    "LEFT JOIN riviamigo.vehicle_drivers d ON d.id = t.driver_id";

#[derive(Debug, Serialize, sqlx::FromRow)]
struct Driver {
    id: Uuid,
    /// The name the user gave them; null until they do.
    name: Option<String>,
    label: String,
    last_seen_at: DateTime<Utc>,
    trip_count: i64,
}

#[derive(Debug, Deserialize)]
struct RenameDriver {
    /// Empty or null goes back to the numbered name.
    name: Option<String>,
}

#[derive(Debug, Deserialize)]
struct TripCorrection {
    /// `vehicle` for what the vehicle reported, `none`, or a driver's id.
    driver: Option<String>,
    trailer: Option<TrailerCorrection>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
enum TrailerCorrection {
    Vehicle,
    Yes,
    No,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DriverCorrection {
    Vehicle,
    Nobody,
    Driver(Uuid),
}

impl DriverCorrection {
    fn parse(value: &str) -> Result<Self, AppError> {
        match value {
            "vehicle" => Ok(Self::Vehicle),
            "none" => Ok(Self::Nobody),
            id => Uuid::parse_str(id).map(Self::Driver).map_err(|_| {
                AppError::Validation("driver must be vehicle, none, or a driver id".into())
            }),
        }
    }
}

fn normalize_name(raw: Option<&str>) -> Result<Option<String>, AppError> {
    let name = raw
        .unwrap_or_default()
        .nfc()
        .filter(|character| !character.is_control() || character.is_whitespace())
        .collect::<String>();
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.chars().count() > MAX_NAME_CHARS {
        return Err(AppError::Validation(format!(
            "driver name must be at most {MAX_NAME_CHARS} characters"
        )));
    }
    Ok((!name.is_empty()).then_some(name))
}

async fn load_drivers(
    pool: &sqlx::PgPool,
    vehicle_id: Uuid,
    driver_id: Option<Uuid>,
) -> Result<Vec<Driver>, sqlx::Error> {
    let sql = format!(
        "SELECT d.id, d.name, {DRIVER_LABEL_SQL} AS label, d.last_seen_at,
                (SELECT count(*) FROM riviamigo.trips t WHERE t.driver_id = d.id) AS trip_count
         FROM riviamigo.vehicle_drivers d
         WHERE d.vehicle_id = $1 AND ($2::uuid IS NULL OR d.id = $2)
         ORDER BY d.created_at, d.id"
    );
    sqlx::query_as::<_, Driver>(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(vehicle_id)
        .bind(driver_id)
        .fetch_all(pool)
        .await
}

async fn list_drivers(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(vehicle_id): Path<Uuid>,
) -> Result<Json<Vec<Driver>>, AppError> {
    require_vehicle_read_access(&state.pool, &auth, vehicle_id).await?;
    Ok(Json(load_drivers(&state.pool, vehicle_id, None).await?))
}

async fn rename_driver(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((vehicle_id, driver_id)): Path<(Uuid, Uuid)>,
    Json(body): Json<RenameDriver>,
) -> Result<Json<Driver>, AppError> {
    require_vehicle_manager_access(&state.pool, &auth, vehicle_id).await?;
    let name = normalize_name(body.name.as_deref())?;
    sqlx::query("UPDATE riviamigo.vehicle_drivers SET name = $3 WHERE id = $1 AND vehicle_id = $2")
        .bind(driver_id)
        .bind(vehicle_id)
        .bind(name)
        .execute(&state.pool)
        .await?;
    let driver = load_drivers(&state.pool, vehicle_id, Some(driver_id))
        .await?
        .pop()
        .ok_or(AppError::NotFound)?;
    tracing::debug!(user_id = %auth.user_id, vehicle_id = %vehicle_id, driver_id = %driver_id, "driver renamed");
    Ok(Json(driver))
}

async fn correct_trip(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((vehicle_id, trip_id)): Path<(Uuid, Uuid)>,
    Json(body): Json<TripCorrection>,
) -> Result<Json<serde_json::Value>, AppError> {
    require_vehicle_manager_access(&state.pool, &auth, vehicle_id).await?;
    let driver = body
        .driver
        .as_deref()
        .map(DriverCorrection::parse)
        .transpose()?;
    if driver.is_none() && body.trailer.is_none() {
        return Err(AppError::Validation("driver or trailer is required".into()));
    }
    if let Some(DriverCorrection::Driver(id)) = driver {
        if load_drivers(&state.pool, vehicle_id, Some(id))
            .await?
            .is_empty()
        {
            return Err(AppError::Validation(
                "driver must belong to the selected vehicle".into(),
            ));
        }
    }
    let driver_id = match driver {
        Some(DriverCorrection::Driver(id)) => Some(id),
        _ => None,
    };
    let manual_driver = driver.map(|driver| driver != DriverCorrection::Vehicle);
    let manual_trailer = body
        .trailer
        .map(|trailer| trailer != TrailerCorrection::Vehicle);
    let updated = sqlx::query(
        "UPDATE riviamigo.trips SET
             driver_id = CASE WHEN $3::boolean IS NULL THEN driver_id ELSE $4 END,
             driver_source = CASE WHEN $3 IS NULL THEN driver_source WHEN $3 THEN 'manual' END,
             trailer_connected = CASE WHEN $5::boolean IS NULL THEN trailer_connected
                                      WHEN $5 THEN $6 END,
             trailer_source = CASE WHEN $5 IS NULL THEN trailer_source WHEN $5 THEN 'manual' END
         WHERE id = $1 AND vehicle_id = $2",
    )
    .bind(trip_id)
    .bind(vehicle_id)
    .bind(manual_driver)
    .bind(driver_id)
    .bind(manual_trailer)
    .bind(body.trailer == Some(TrailerCorrection::Yes))
    .execute(&state.pool)
    .await?;
    if updated.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    if manual_driver == Some(false) || manual_trailer == Some(false) {
        // Back to what the vehicle said, read again from its own reports.
        trip_drive_data::settle(&state.pool, trip_id).await?;
    }
    tracing::debug!(user_id = %auth.user_id, vehicle_id = %vehicle_id, trip_id = %trip_id, "trip drive data corrected");
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_driver_correction_is_the_vehicles_nobody_or_an_id() {
        let id = Uuid::new_v4();
        assert_eq!(
            DriverCorrection::parse("vehicle").unwrap(),
            DriverCorrection::Vehicle
        );
        assert_eq!(
            DriverCorrection::parse("none").unwrap(),
            DriverCorrection::Nobody
        );
        assert_eq!(
            DriverCorrection::parse(&id.to_string()).unwrap(),
            DriverCorrection::Driver(id)
        );
        assert!(DriverCorrection::parse("someone").is_err());
    }

    #[test]
    fn a_driver_name_is_tidied_and_an_empty_one_clears_it() {
        assert_eq!(
            normalize_name(Some("  Sam   Lee ")).unwrap().as_deref(),
            Some("Sam Lee")
        );
        assert_eq!(normalize_name(Some("  ")).unwrap(), None);
        assert_eq!(normalize_name(None).unwrap(), None);
        assert!(normalize_name(Some(&"x".repeat(65))).is_err());
    }
}
