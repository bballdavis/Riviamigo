//! What driving cost, per local day, for the Energy Cost per Mile card and chart.
//!
//! The figures are the parts a price is worked out from, not the price itself:
//! a week's average price is not the average of its days', so the app adds the
//! days up first. The same rows feed the card and the chart.

use axum::{
    extract::{Query, State},
    Json,
};
use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::PgPool;
use uuid::Uuid;

use super::{parse_tag_filter, resolve_time_bounds, TripListParams};
use crate::{
    db::vehicles::require_vehicle_read_access,
    errors::AppError,
    middleware::auth::{require_vehicle_access, AppState, AuthUser},
    routes::charging::day_start_from_label,
    routes::idle_drain::fetch_all_validated_idle_drain_periods,
    routes::trip_tag_filter::{require_known_vehicle_tags, sql_predicate, TripTagFilter},
};

/// One local day with driving, parked use, or charging. Other days are not returned.
#[derive(Debug, Clone, PartialEq, Serialize, sqlx::FromRow)]
pub struct DrivingCostDay {
    /// `YYYY-MM-DD` in the app timezone.
    pub day_local: String,
    #[sqlx(default)]
    pub day_start: DateTime<Utc>,
    /// Distance of the trips with an energy reading, and the energy they used.
    pub distance_miles: f64,
    pub drive_energy_kwh: f64,
    /// Battery energy lost in the parked periods that started this day.
    pub parked_energy_kwh: f64,
    /// Cost and energy of the charge sessions whose cost is known.
    pub priced_cost_usd: f64,
    pub priced_energy_kwh: f64,
    /// The price of the day's last charge with a cost, for later days without one.
    pub last_price_per_kwh: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DrivingCost {
    pub days: Vec<DrivingCostDay>,
    /// The price of the most recent charge with a cost before the range.
    pub earlier_price_per_kwh: Option<f64>,
    /// False with a tag filter on: parked energy belongs to no trip.
    pub parked_included: bool,
}

/// A session's energy as the Charging Cost chart counts it.
const SESSION_KWH: &str = "COALESCE(cs.kwh_added, cs.energy_added_wh / 1000.0)";

pub async fn load_driving_cost(
    pool: &PgPool,
    vehicle_id: Uuid,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
    tag_filter: &TripTagFilter,
) -> Result<DrivingCost, AppError> {
    let parked_included = !tag_filter.is_active();
    let (parked_at, parked_kwh): (Vec<_>, Vec<_>) = if parked_included {
        fetch_all_validated_idle_drain_periods(pool, vehicle_id, from, to)
            .await?
            .into_iter()
            .filter_map(|period| Some((period.period_start?, period.energy_drained_kwh?)))
            .unzip()
    } else {
        Default::default()
    };

    let sql = format!(
        "WITH parts AS (
             SELECT t.started_at AS at, t.distance_miles::float8 AS miles,
                    (t.distance_miles * t.efficiency_wh_per_mile / 1000.0)::float8 AS drive_kwh,
                    NULL::float8 AS parked_kwh, NULL::float8 AS cost, NULL::float8 AS priced_kwh
             FROM riviamigo.trips t
             WHERE t.vehicle_id=$1 AND t.started_at>=$2 AND t.started_at<=$3
               AND t.efficiency_wh_per_mile IS NOT NULL AND t.distance_miles > 0
             {tags}
             UNION ALL
             SELECT parked.at, NULL, NULL, parked.kwh, NULL, NULL
             FROM UNNEST($7::timestamptz[], $8::float8[]) AS parked(at, kwh)
             UNION ALL
             SELECT cs.started_at, NULL, NULL, NULL, cs.cost_usd::float8, ({SESSION_KWH})::float8
             FROM riviamigo.charge_sessions cs
             WHERE cs.vehicle_id=$1 AND cs.started_at>=$2 AND cs.started_at<=$3
               AND cs.cost_usd IS NOT NULL AND {SESSION_KWH} > 0
         )
         SELECT TO_CHAR((at AT TIME ZONE COALESCE(
                    (SELECT value FROM riviamigo.system_config WHERE key = 'app_timezone'), 'UTC'
                ))::date, 'YYYY-MM-DD') AS day_local,
                COALESCE(sum(miles), 0)::float8 AS distance_miles,
                COALESCE(sum(drive_kwh), 0)::float8 AS drive_energy_kwh,
                COALESCE(sum(parked_kwh), 0)::float8 AS parked_energy_kwh,
                COALESCE(sum(cost), 0)::float8 AS priced_cost_usd,
                COALESCE(sum(priced_kwh), 0)::float8 AS priced_energy_kwh,
                (array_agg(cost / NULLIF(priced_kwh, 0) ORDER BY at DESC)
                    FILTER (WHERE cost IS NOT NULL AND priced_kwh > 0))[1]::float8 AS last_price_per_kwh
         FROM parts GROUP BY 1 ORDER BY 1",
        tags = sql_predicate("t", 4, 5, 6),
    );
    let mut days = sqlx::query_as::<_, DrivingCostDay>(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(vehicle_id)
        .bind(from)
        .bind(to)
        .bind(tag_filter.tag_ids.clone())
        .bind(tag_filter.match_all)
        .bind(tag_filter.untagged)
        .bind(parked_at)
        .bind(parked_kwh)
        .fetch_all(pool)
        .await?;
    for day in &mut days {
        day.day_start = day_start_from_label(&day.day_local);
    }

    let earlier_price_per_kwh = sqlx::query_scalar::<_, f64>(sqlx::AssertSqlSafe(format!(
        "SELECT (cs.cost_usd / {SESSION_KWH})::float8
         FROM riviamigo.charge_sessions cs
         WHERE cs.vehicle_id=$1 AND cs.started_at<$2
           AND cs.cost_usd IS NOT NULL AND {SESSION_KWH} > 0
         ORDER BY cs.started_at DESC LIMIT 1"
    )))
    .bind(vehicle_id)
    .bind(from)
    .fetch_optional(pool)
    .await?;

    Ok(DrivingCost {
        days,
        earlier_price_per_kwh,
        parked_included,
    })
}

pub(super) async fn get_driving_cost(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(p): Query<TripListParams>,
) -> Result<Json<DrivingCost>, AppError> {
    let vehicle_id = p
        .vehicle_id
        .ok_or(AppError::Validation("vehicle_id required".into()))?;
    require_vehicle_access(&auth, vehicle_id)?;
    require_vehicle_read_access(&state.pool, &auth, vehicle_id).await?;
    let tag_filter = parse_tag_filter(&p)?;
    require_known_vehicle_tags(&state.pool, vehicle_id, &tag_filter).await?;
    let (from, to) = resolve_time_bounds(p.from, p.to, p.lifetime.unwrap_or(false), 90);
    Ok(Json(
        load_driving_cost(&state.pool, vehicle_id, from, to, &tag_filter).await?,
    ))
}
