//! Driving totals per local day, for the Daily Driving chart.
//!
//! Every trip in Trip History counts toward the day it started on, in the
//! app timezone, so a day's distance matches the trips listed for it. The
//! chart adds days up into weeks and months; the figures here are the parts
//! that can be added (or, for top speed, maxed) without losing anything.

use axum::{
    extract::{Query, State},
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use uuid::Uuid;

use super::{parse_tag_filter, resolve_time_bounds, TripListParams};
use crate::{
    db::vehicles::require_vehicle_read_access,
    errors::AppError,
    middleware::auth::{require_vehicle_access, AppState, AuthUser},
    routes::charging::day_start_from_label,
    routes::trip_tag_filter::{require_known_vehicle_tags, sql_predicate, TripTagFilter},
};

/// One trip inside a day's totals.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DrivingTrip {
    pub started_at: DateTime<Utc>,
    /// Zero where the trip has no recorded distance.
    pub distance_miles: f64,
}

/// One local day with at least one trip. Days without trips are not returned.
#[derive(Debug, Clone, PartialEq, Serialize, sqlx::FromRow)]
pub struct DrivingDay {
    /// `YYYY-MM-DD` in the app timezone.
    pub day_local: String,
    /// The same time-axis value the charging chart series uses for a day.
    #[sqlx(default)]
    pub day_start: DateTime<Utc>,
    pub trip_count: i64,
    pub distance_miles: f64,
    /// Time from start to end of each trip, stops included.
    pub duration_seconds: i64,
    /// The highest top speed of the day's trips; null without speed readings.
    pub max_speed_mph: Option<f64>,
    /// The day's trips in start order, from the same rows as the totals.
    #[sqlx(json)]
    pub trips: Vec<DrivingTrip>,
}

pub async fn load_driving_days(
    pool: &PgPool,
    vehicle_id: Uuid,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
    tag_filter: &TripTagFilter,
) -> Result<Vec<DrivingDay>, sqlx::Error> {
    // A trip saved without speed readings stores a top speed of 0.
    let sql = format!(
        "SELECT TO_CHAR((t.started_at AT TIME ZONE COALESCE(
                    (SELECT value FROM riviamigo.system_config WHERE key = 'app_timezone'), 'UTC'
                ))::date, 'YYYY-MM-DD') AS day_local,
                count(*)::bigint AS trip_count,
                COALESCE(sum(t.distance_miles), 0)::float8 AS distance_miles,
                COALESCE(sum(COALESCE(t.duration_seconds::float8,
                    EXTRACT(EPOCH FROM (t.ended_at - t.started_at)))), 0)::bigint AS duration_seconds,
                max(NULLIF(t.max_speed_mph, 0))::float8 AS max_speed_mph,
                json_agg(json_build_object(
                    'started_at', t.started_at,
                    'distance_miles', COALESCE(t.distance_miles, 0)
                ) ORDER BY t.started_at, t.id) AS trips
         FROM riviamigo.trips t
         WHERE t.vehicle_id=$1 AND t.started_at>=$2 AND t.started_at<=$3
         {tags} GROUP BY 1 ORDER BY 1",
        tags = sql_predicate("t", 4, 5, 6),
    );
    let mut days = sqlx::query_as::<_, DrivingDay>(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(vehicle_id)
        .bind(from)
        .bind(to)
        .bind(tag_filter.tag_ids.clone())
        .bind(tag_filter.match_all)
        .bind(tag_filter.untagged)
        .fetch_all(pool)
        .await?;
    for day in &mut days {
        day.day_start = day_start_from_label(&day.day_local);
    }
    Ok(days)
}

pub(super) async fn get_driving_days(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(p): Query<TripListParams>,
) -> Result<Json<Vec<DrivingDay>>, AppError> {
    let vehicle_id = p
        .vehicle_id
        .ok_or(AppError::Validation("vehicle_id required".into()))?;
    require_vehicle_access(&auth, vehicle_id)?;
    require_vehicle_read_access(&state.pool, &auth, vehicle_id).await?;
    let tag_filter = parse_tag_filter(&p)?;
    require_known_vehicle_tags(&state.pool, vehicle_id, &tag_filter).await?;
    let (from, to) = resolve_time_bounds(p.from, p.to, p.lifetime.unwrap_or(false), 90);
    Ok(Json(
        load_driving_days(&state.pool, vehicle_id, from, to, &tag_filter).await?,
    ))
}
