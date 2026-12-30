//! What is behind the charging summary's cards (issue #285): the session a
//! highest value came from, the energy totals behind Charge Efficiency, and
//! the smallest and largest session. Reads the same rows as
//! `/charging/summary` (`charging_sql::SUMMARY_SESSIONS`), so each value
//! equals its card for the same range.

use axum::{
    extract::{Query, State},
    Json,
};
use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::PgPool;
use uuid::Uuid;

use super::{c, resolve_time_bounds, SessionListParams};
use crate::{
    db::vehicles::require_vehicle_read_access,
    errors::AppError,
    middleware::auth::{require_vehicle_access, AppState, AuthUser},
    services::charge_energy::efficiency_pct,
};

/// The session a value came from.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SummarySession {
    pub session_id: Uuid,
    pub started_at: DateTime<Utc>,
    /// Null while the session is still charging.
    pub ended_at: Option<DateTime<Utc>>,
    pub location_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MaxChargeLimit {
    pub limit_pct: f64,
    /// The newest session that used this limit.
    pub session: SummarySession,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CurrentChargeLimit {
    pub limit_pct: f64,
    /// When the vehicle last reported it.
    pub reported_at: Option<DateTime<Utc>>,
}

/// Totals over the sessions where Rivian reported both figures, which are the
/// only ones Charge Efficiency counts.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ChargeEfficiency {
    pub efficiency_pct: f64,
    pub delivered_kwh: f64,
    pub into_battery_kwh: f64,
    /// Delivered energy that did not reach the battery.
    pub difference_kwh: f64,
    pub session_count: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MaxChargeRate {
    pub rate_kw: f64,
    /// `ac` or `dc`; null when the session's charger type is unknown.
    pub current_type: Option<&'static str>,
    pub session: SummarySession,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SessionEnergy {
    pub energy_kwh: f64,
    pub session: SummarySession,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SessionSizes {
    /// Sessions that count as a charge; see `charging_sql::COUNTS_AS_CHARGE`.
    pub session_count: i64,
    /// The counted sessions with a known energy, which is all of them.
    pub energy_session_count: i64,
    /// Sessions left out of the count and the average.
    pub empty_session_count: i64,
    /// Every session's energy.
    pub total_energy_kwh: f64,
    /// Total energy over `session_count`; null without any.
    pub average_kwh: Option<f64>,
    pub smallest: Option<SessionEnergy>,
    pub largest: Option<SessionEnergy>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ChargingSummaryDetails {
    pub max_charge_limit: Option<MaxChargeLimit>,
    /// The vehicle's limit now, whatever the range.
    pub current_charge_limit: Option<CurrentChargeLimit>,
    pub charge_efficiency: Option<ChargeEfficiency>,
    pub max_charge_rate: Option<MaxChargeRate>,
    pub sessions: SessionSizes,
}

#[derive(sqlx::FromRow)]
struct TotalsRow {
    session_count: i64,
    energy_session_count: i64,
    empty_session_count: i64,
    total_kwh: f64,
    efficiency_session_count: i64,
    efficiency_delivered_kwh: Option<f64>,
    efficiency_into_battery_kwh: Option<f64>,
}

#[derive(sqlx::FromRow)]
struct PickRow {
    pick: String,
    value: f64,
    derived_type: Option<String>,
    session_id: Uuid,
    started_at: DateTime<Utc>,
    ended_at: Option<DateTime<Utc>>,
    location_name: Option<String>,
}

/// `ac` for `ac` and `ac_l2`, `dc` for `dc` and `dcfc`.
fn current_type(charger_type: Option<&str>) -> Option<&'static str> {
    match charger_type?.trim().to_ascii_lowercase().as_str() {
        "ac" | "ac_l2" => Some("ac"),
        "dc" | "dcfc" => Some("dc"),
        _ => None,
    }
}

pub async fn load_summary_details(
    pool: &PgPool,
    vehicle_id: Uuid,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
) -> Result<ChargingSummaryDetails, sqlx::Error> {
    // One snapshot, so the totals and the picked sessions describe the same rows.
    let mut tx = pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;

    let totals_sql = format!(
        "{}
        SELECT COUNT(*) FILTER (WHERE counts) AS session_count,
            COUNT(energy_kwh) FILTER (WHERE counts) AS energy_session_count,
            COUNT(*) FILTER (WHERE NOT counts) AS empty_session_count,
            COALESCE(SUM(energy_kwh), 0)::float8 AS total_kwh,
            COUNT(*) FILTER (WHERE counts AND energy_into_battery_kwh IS NOT NULL AND delivered_energy_kwh > 0) AS efficiency_session_count,
            SUM(delivered_energy_kwh) FILTER (WHERE energy_into_battery_kwh IS NOT NULL AND delivered_energy_kwh > 0) AS efficiency_delivered_kwh,
            SUM(energy_into_battery_kwh) FILTER (WHERE energy_into_battery_kwh IS NOT NULL AND delivered_energy_kwh > 0) AS efficiency_into_battery_kwh
        FROM typed",
        c::SUMMARY_SESSIONS
    );
    let totals = sqlx::query_as::<_, TotalsRow>(sqlx::AssertSqlSafe(totals_sql.as_str()))
        .bind(vehicle_id)
        .bind(from)
        .bind(to)
        .fetch_one(&mut *tx)
        .await?;

    // Ties go to the newest session.
    let picks_sql = format!(
        "{sessions},
        picks AS (
            (SELECT 'limit' AS pick, charge_limit AS value, derived_type, id FROM typed
             WHERE charge_limit IS NOT NULL ORDER BY charge_limit DESC, started_at DESC, id LIMIT 1)
            UNION ALL
            (SELECT 'rate', rate_kw, derived_type, id FROM typed
             WHERE rate_kw IS NOT NULL ORDER BY rate_kw DESC, started_at DESC, id LIMIT 1)
            UNION ALL
            (SELECT 'smallest', energy_kwh, derived_type, id FROM typed
             WHERE counts ORDER BY energy_kwh, started_at DESC, id LIMIT 1)
            UNION ALL
            (SELECT 'largest', energy_kwh, derived_type, id FROM typed
             WHERE counts ORDER BY energy_kwh DESC, started_at DESC, id LIMIT 1)
        )
        SELECT picks.pick, picks.value, picks.derived_type,
            cs.id AS session_id, cs.started_at, cs.ended_at, {location} AS location_name
        FROM picks
        JOIN riviamigo.charge_sessions cs ON cs.id = picks.id
        LEFT JOIN riviamigo.geofences g ON g.id = cs.geofence_id
        LEFT JOIN riviamigo.addresses a ON a.id = cs.address_id",
        sessions = c::SUMMARY_SESSIONS,
        location = c::LOCATION_NAME,
    );
    let picks = sqlx::query_as::<_, PickRow>(sqlx::AssertSqlSafe(picks_sql.as_str()))
        .bind(vehicle_id)
        .bind(from)
        .bind(to)
        .fetch_all(&mut *tx)
        .await?;

    let current = sqlx::query_as::<_, (Option<f64>, Option<DateTime<Utc>>)>(
        "SELECT battery_limit, battery_limit_ts FROM riviamigo.vehicle_latest_status
         WHERE vehicle_id = $1",
    )
    .bind(vehicle_id)
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;

    let pick = |name: &str| {
        picks.iter().find(|row| row.pick == name).map(|row| {
            let session = SummarySession {
                session_id: row.session_id,
                started_at: row.started_at,
                ended_at: row.ended_at,
                location_name: row.location_name.clone(),
            };
            (
                row.value,
                current_type(row.derived_type.as_deref()),
                session,
            )
        })
    };
    let energy = |name: &str| {
        pick(name).map(|(energy_kwh, _, session)| SessionEnergy {
            energy_kwh,
            session,
        })
    };

    // Null whenever the card is: no such session, or more energy in the
    // battery than was delivered.
    let charge_efficiency = efficiency_pct(
        totals.efficiency_delivered_kwh,
        totals.efficiency_into_battery_kwh,
    )
    .zip(totals.efficiency_delivered_kwh)
    .zip(totals.efficiency_into_battery_kwh)
    .map(
        |((efficiency_pct, delivered_kwh), into_battery_kwh)| ChargeEfficiency {
            efficiency_pct,
            delivered_kwh,
            into_battery_kwh,
            // The battery share may exceed the total by rounding.
            difference_kwh: (delivered_kwh - into_battery_kwh).max(0.0),
            session_count: totals.efficiency_session_count,
        },
    );

    Ok(ChargingSummaryDetails {
        max_charge_limit: pick("limit")
            .map(|(limit_pct, _, session)| MaxChargeLimit { limit_pct, session }),
        current_charge_limit: current.and_then(|(limit, reported_at)| {
            limit.map(|limit_pct| CurrentChargeLimit {
                limit_pct,
                reported_at,
            })
        }),
        charge_efficiency,
        max_charge_rate: pick("rate").map(|(rate_kw, current_type, session)| MaxChargeRate {
            rate_kw,
            current_type,
            session,
        }),
        sessions: SessionSizes {
            session_count: totals.session_count,
            energy_session_count: totals.energy_session_count,
            empty_session_count: totals.empty_session_count,
            total_energy_kwh: totals.total_kwh,
            average_kwh: (totals.session_count > 0)
                .then(|| totals.total_kwh / totals.session_count as f64),
            smallest: energy("smallest"),
            largest: energy("largest"),
        },
    })
}

pub(super) async fn get_summary_details(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(p): Query<SessionListParams>,
) -> Result<Json<ChargingSummaryDetails>, AppError> {
    let vehicle_id = p
        .vehicle_id
        .ok_or(AppError::Validation("vehicle_id required".into()))?;
    require_vehicle_access(&auth, vehicle_id)?;
    require_vehicle_read_access(&state.pool, &auth, vehicle_id).await?;
    // The same defaults as the summary.
    let (from, to) = resolve_time_bounds(p.from, p.to, p.lifetime.unwrap_or(false), 365);
    Ok(Json(
        load_summary_details(&state.pool, vehicle_id, from, to).await?,
    ))
}

#[cfg(test)]
mod tests {
    use super::current_type;

    #[test]
    fn charger_types_reduce_to_ac_or_dc() {
        assert_eq!(current_type(Some("ac_l2")), Some("ac"));
        assert_eq!(current_type(Some("AC")), Some("ac"));
        assert_eq!(current_type(Some("dcfc")), Some("dc"));
        assert_eq!(current_type(Some("wireless")), None);
        assert_eq!(current_type(None), None);
    }
}
