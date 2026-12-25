//! Dashboard overview endpoint — a single aggregated tile payload for the
//! main dashboard screen.

use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use chrono::{DateTime, NaiveDate, Utc};
use serde::Serialize;
use uuid::Uuid;

use crate::{
    db::vehicles::require_vehicle_read_access,
    errors::AppError,
    middleware::auth::{require_vehicle_access, AppState, AuthUser},
};

pub mod range_summary;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/dashboard/overview/{vehicle_id}", get(overview))
        .route(
            "/dashboard/overview/{vehicle_id}/range-summary",
            get(range_summary::get_range_summary),
        )
}

#[derive(Serialize)]
struct OverviewResponse {
    vehicle_id: Uuid,
    generated_at: DateTime<Utc>,
    live: Option<LiveTile>,
    last_trip: Option<TripTile>,
    last_charge: Option<ChargeTile>,
    today: TodayTile,
}

#[derive(Serialize, sqlx::FromRow)]
struct LiveTile {
    battery_level: Option<f64>,
    distance_to_empty_mi: Option<f64>,
    power_state: Option<String>,
    odometer_miles: Option<f64>,
    outside_temp_c: Option<f64>,
    ts: Option<DateTime<Utc>>,
}

#[derive(Serialize, sqlx::FromRow)]
struct TripTile {
    id: Uuid,
    started_at: DateTime<Utc>,
    ended_at: DateTime<Utc>,
    distance_miles: Option<f64>,
    efficiency_wh_per_mile: Option<f64>,
    soc_start: Option<f64>,
    soc_end: Option<f64>,
}

#[derive(Serialize, sqlx::FromRow)]
struct ChargeTile {
    id: Uuid,
    started_at: DateTime<Utc>,
    ended_at: Option<DateTime<Utc>>,
    soc_start: Option<f64>,
    soc_end: Option<f64>,
    energy_added_wh: Option<f64>,
    charger_type: Option<String>,
}

#[derive(Serialize)]
struct TodayTile {
    date: NaiveDate,
    miles_driven: Option<f64>,
}

async fn overview(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(vehicle_id): Path<Uuid>,
) -> Result<Json<OverviewResponse>, AppError> {
    require_vehicle_access(&auth, vehicle_id)?;
    require_vehicle_read_access(&state.pool, &auth, vehicle_id).await?;

    let (live, last_trip, last_charge, today_miles) = tokio::try_join!(
        fetch_live(&state.pool, vehicle_id),
        fetch_last_trip(&state.pool, vehicle_id),
        fetch_last_charge(&state.pool, vehicle_id),
        fetch_today_miles(&state.pool, vehicle_id),
    )?;

    Ok(Json(OverviewResponse {
        vehicle_id,
        generated_at: Utc::now(),
        live,
        last_trip,
        last_charge,
        today: TodayTile {
            date: Utc::now().date_naive(),
            miles_driven: today_miles,
        },
    }))
}

async fn fetch_live(pool: &sqlx::PgPool, vid: Uuid) -> Result<Option<LiveTile>, AppError> {
    let row = sqlx::query_as!(
        LiveTile,
        // Each field's last value: a telemetry row can hold a single reading.
        r#"SELECT battery_level, distance_to_empty_mi, power_state, odometer_miles,
                  outside_temp_c, ts
           FROM riviamigo.vehicle_latest_status
           WHERE vehicle_id = $1"#,
        vid
    )
    .fetch_optional(pool)
    .await
    .map_err(AppError::from)?;
    Ok(row)
}

async fn fetch_last_trip(pool: &sqlx::PgPool, vid: Uuid) -> Result<Option<TripTile>, AppError> {
    let row = sqlx::query_as!(
        TripTile,
        r#"SELECT id, started_at, ended_at, distance_miles,
                  efficiency_wh_per_mile, soc_start, soc_end
           FROM riviamigo.trips
           WHERE vehicle_id = $1
           ORDER BY ended_at DESC LIMIT 1"#,
        vid
    )
    .fetch_optional(pool)
    .await
    .map_err(AppError::from)?;
    Ok(row)
}

async fn fetch_last_charge(pool: &sqlx::PgPool, vid: Uuid) -> Result<Option<ChargeTile>, AppError> {
    let row = sqlx::query_as!(
        ChargeTile,
        r#"SELECT id, started_at, ended_at, soc_start, soc_end,
                  energy_added_wh, charger_type
           FROM riviamigo.charge_sessions
           WHERE vehicle_id = $1
           ORDER BY started_at DESC LIMIT 1"#,
        vid
    )
    .fetch_optional(pool)
    .await
    .map_err(AppError::from)?;
    Ok(row)
}

async fn fetch_today_miles(pool: &sqlx::PgPool, vid: Uuid) -> Result<Option<f64>, AppError> {
    // odometer_daily CAGG stores max odometer per day; diff today's max from yesterday's max
    let miles: Option<f64> = sqlx::query_scalar!(
        r#"SELECT miles_driven
           FROM timeseries.odometer_daily
           WHERE vehicle_id = $1
                         AND day = date_trunc('day', now())::timestamptz
           LIMIT 1"#,
        vid
    )
    .fetch_optional(pool)
    .await
    .map_err(AppError::from)?
    .flatten();
    Ok(miles)
}

#[cfg(test)]
mod tests {
    use super::fetch_live;
    use crate::services::charge_energy::db_tests::{seed_vehicle, test_pool};

    #[tokio::test]
    #[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
    async fn a_newer_partial_row_does_not_blank_the_live_tile() {
        let (_database, pool) = test_pool("riviamigo_overview_test").await;
        let vehicle = seed_vehicle(&pool).await;
        for statement in [
            "INSERT INTO timeseries.telemetry (vehicle_id, ts, battery_level, distance_to_empty_mi, power_state)
             VALUES ($1, now() - interval '1 minute', 61, 180, 'ready')",
            "INSERT INTO timeseries.telemetry (vehicle_id, ts, cabin_temp_c) VALUES ($1, now(), 21)",
            "INSERT INTO riviamigo.vehicle_latest_status
                 (vehicle_id, ts, battery_level, distance_to_empty_mi, power_state, cabin_temp_c)
             VALUES ($1, now(), 61, 180, 'ready', 21)",
        ] {
            sqlx::query(statement)
                .bind(vehicle)
                .execute(&pool)
                .await
                .unwrap();
        }
        let live = fetch_live(&pool, vehicle).await.unwrap().unwrap();
        assert_eq!(live.battery_level, Some(61.0));
        assert_eq!(live.distance_to_empty_mi, Some(180.0));
        assert_eq!(live.power_state.as_deref(), Some("ready"));
    }
}
