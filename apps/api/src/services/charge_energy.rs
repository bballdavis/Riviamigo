//! The energy Rivian reports for a charging session (issue #234).
//!
//! A session's delivered energy comes from, in order:
//!
//! 1. the Parallax breakdown, which also splits it into the battery and
//!    heating (thermal), when its readings cover the session to its end;
//! 2. the Rivian charging-history record's total, when that record covers
//!    this session alone (a record for one plug-in can span several top-ups);
//! 3. the live session's `totalChargedEnergy`, less what an earlier session
//!    of the same live Rivian session already counted.
//!
//! Settling a session stores the figures in `delivered_energy_kwh`,
//! `energy_into_battery_kwh`, `energy_into_thermal_kwh` and
//! `delivered_energy_source`, and sets `kwh_added` to the delivered figure.
//! Without a Rivian figure, `kwh_added` keeps the state-of-charge estimate
//! (`energy_added_wh`), and a stored Rivian figure is never cleared.

#[cfg(test)]
pub(crate) mod db_tests;
pub mod delta;
#[cfg(test)]
mod tests;

use anyhow::Result;
use chrono::{DateTime, Duration, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use delta::round_kwh;
pub use delta::{
    breakdown_increase, efficiency_pct, vehicle_kwh, BreakdownReading, EnergySource, SessionEnergy,
};

/// How far before a session the newest earlier reading is looked for. A
/// vehicle left plugged in can top up days apart within one Rivian session;
/// past this, the rise must pass [`delta::plausible_without_baseline`].
const BASELINE_LOOKBACK: Duration = Duration::days(30);
/// Readings stamped with no session count toward the session they follow for
/// this long after its end, until the next session starts. The last reading
/// can arrive after a session is trimmed to its last measured power.
const TRAILING_READINGS: Duration = Duration::minutes(15);
/// Readings stamped with this session are looked for this far outside it.
const STAMPED_READINGS_MARGIN: Duration = Duration::days(1);

#[derive(Debug, sqlx::FromRow)]
struct SessionRow {
    vehicle_id: Uuid,
    started_at: DateTime<Utc>,
    ended_at: Option<DateTime<Utc>>,
    rivian_session_id: Option<String>,
    history_total_kwh: Option<f64>,
    api_started_at: Option<DateTime<Utc>>,
    api_ended_at: Option<DateTime<Utc>>,
    live_total_charged_kwh: Option<f64>,
    live_session_started_at: Option<DateTime<Utc>>,
    delivered_energy_kwh: Option<f64>,
    energy_into_battery_kwh: Option<f64>,
    energy_into_thermal_kwh: Option<f64>,
    delivered_energy_source: Option<String>,
    estimate_kwh: Option<f64>,
}

#[derive(Debug, sqlx::FromRow)]
struct ReadingRow {
    source_at: DateTime<Utc>,
    total_kwh: f64,
    pack_kwh: Option<f64>,
    thermal_kwh: Option<f64>,
}

impl From<ReadingRow> for BreakdownReading {
    fn from(row: ReadingRow) -> Self {
        Self {
            source_at: row.source_at,
            total_kwh: row.total_kwh,
            pack_kwh: row.pack_kwh,
            thermal_kwh: row.thermal_kwh,
        }
    }
}

async fn load_session(pool: &PgPool, session_id: Uuid) -> Result<Option<SessionRow>> {
    Ok(sqlx::query_as::<_, SessionRow>(
        r#"SELECT vehicle_id, started_at, ended_at, rivian_session_id,
                  CASE WHEN jsonb_typeof(rivian_meta->'totalEnergyKwh') = 'number'
                       THEN (rivian_meta->>'totalEnergyKwh')::float8 END AS history_total_kwh,
                  api_started_at, api_ended_at, live_total_charged_kwh, live_session_started_at,
                  delivered_energy_kwh, energy_into_battery_kwh, energy_into_thermal_kwh,
                  delivered_energy_source, energy_added_wh / 1000.0 AS estimate_kwh
           FROM riviamigo.charge_sessions WHERE id = $1"#,
    )
    .bind(session_id)
    .fetch_optional(pool)
    .await?)
}

/// The Parallax breakdown's rise over the session.
async fn parallax_energy(
    pool: &PgPool,
    session_id: Uuid,
    session: &SessionRow,
    ended_at: DateTime<Utc>,
) -> Result<Option<SessionEnergy>> {
    let next_started_at: Option<DateTime<Utc>> = sqlx::query_scalar(
        r#"SELECT min(started_at) FROM riviamigo.charge_sessions
           WHERE vehicle_id = $1 AND id <> $2 AND started_at > $3"#,
    )
    .bind(session.vehicle_id)
    .bind(session_id)
    .bind(session.started_at)
    .fetch_one(pool)
    .await?;
    let trailing_until = next_started_at.map_or(ended_at + TRAILING_READINGS, |next| {
        next.min(ended_at + TRAILING_READINGS)
    });
    let readings: Vec<BreakdownReading> = sqlx::query_as::<_, ReadingRow>(
        r#"SELECT source_at, total_kwh, pack_kwh, thermal_kwh
           FROM timeseries.parallax_charge_breakdown_samples
           WHERE vehicle_id = $1
             AND total_kwh IS NOT NULL
             AND source_at BETWEEN $3 AND $4
             AND (charge_session_id = $2
                  OR (charge_session_id IS NULL AND source_at BETWEEN $5 AND $6))
           ORDER BY source_at, received_at"#,
    )
    .bind(session.vehicle_id)
    .bind(session_id)
    .bind(session.started_at - STAMPED_READINGS_MARGIN)
    .bind(ended_at + STAMPED_READINGS_MARGIN)
    .bind(session.started_at)
    .bind(trailing_until)
    .fetch_all(pool)
    .await?
    .into_iter()
    .map(Into::into)
    .collect();
    let Some(first) = readings.first() else {
        return Ok(None);
    };
    let baseline = sqlx::query_as::<_, ReadingRow>(
        r#"SELECT source_at, total_kwh, pack_kwh, thermal_kwh
           FROM timeseries.parallax_charge_breakdown_samples
           WHERE vehicle_id = $1
             AND total_kwh IS NOT NULL
             AND source_at < $3 AND source_at >= $4
             AND charge_session_id IS DISTINCT FROM $2
           ORDER BY source_at DESC, received_at DESC
           LIMIT 1"#,
    )
    .bind(session.vehicle_id)
    .bind(session_id)
    .bind(first.source_at)
    .bind(first.source_at - BASELINE_LOOKBACK)
    .fetch_optional(pool)
    .await?
    .map(Into::into);
    let first_total = first.total_kwh;
    let energy = breakdown_increase(baseline, &readings, ended_at);
    Ok(energy.filter(|energy| {
        baseline.is_some()
            || delta::plausible_without_baseline(
                energy.delivered_kwh,
                first_total,
                session.estimate_kwh,
            )
    }))
}

/// The charging-history total, when its record covers no other session.
async fn history_energy(
    pool: &PgPool,
    session_id: Uuid,
    session: &SessionRow,
    ended_at: DateTime<Utc>,
) -> Result<Option<SessionEnergy>> {
    let Some(total) = session
        .history_total_kwh
        .filter(|kwh| kwh.is_finite() && *kwh >= 0.0)
    else {
        return Ok(None);
    };
    if session.rivian_session_id.is_none() {
        return Ok(None);
    }
    let from = session.api_started_at.unwrap_or(session.started_at);
    let to = session.api_ended_at.unwrap_or(ended_at);
    let shared: bool = sqlx::query_scalar(
        r#"SELECT EXISTS (
               SELECT 1 FROM riviamigo.charge_sessions
               WHERE vehicle_id = $1 AND id <> $2
                 AND started_at < $4 AND COALESCE(ended_at, started_at) > $3)"#,
    )
    .bind(session.vehicle_id)
    .bind(session_id)
    .bind(from.min(session.started_at))
    .bind(to.max(ended_at))
    .fetch_one(pool)
    .await?;
    Ok((!shared).then(|| SessionEnergy {
        delivered_kwh: round_kwh(total),
        into_battery_kwh: None,
        into_thermal_kwh: None,
        source: EnergySource::RivianHistory,
        observed_at: session.api_ended_at,
    }))
}

/// The live total, less what an earlier session of the same live Rivian
/// session already counted.
async fn live_energy(
    pool: &PgPool,
    session_id: Uuid,
    session: &SessionRow,
) -> Result<Option<SessionEnergy>> {
    let Some(total) = session
        .live_total_charged_kwh
        .filter(|kwh| kwh.is_finite() && *kwh >= 0.0)
    else {
        return Ok(None);
    };
    let earlier: Option<f64> = match session.live_session_started_at {
        Some(live_started_at) => {
            sqlx::query_scalar(
                r#"SELECT live_total_charged_kwh FROM riviamigo.charge_sessions
                   WHERE vehicle_id = $1 AND id <> $2 AND started_at < $3
                     AND live_session_started_at = $4
                     AND live_total_charged_kwh IS NOT NULL
                   ORDER BY started_at DESC LIMIT 1"#,
            )
            .bind(session.vehicle_id)
            .bind(session_id)
            .bind(session.started_at)
            .bind(live_started_at)
            .fetch_optional(pool)
            .await?
        }
        None => None,
    };
    let delivered = match earlier {
        Some(earlier) if total + delta::RESET_EPSILON_KWH >= earlier => total - earlier,
        _ => total,
    };
    Ok(Some(SessionEnergy {
        delivered_kwh: round_kwh(delivered.max(0.0)),
        into_battery_kwh: None,
        into_thermal_kwh: None,
        source: EnergySource::RivianLive,
        observed_at: None,
    }))
}

/// Work out a session's Rivian-reported energy without storing it. An open
/// session is measured up to now.
pub async fn compute_session_energy(
    pool: &PgPool,
    session_id: Uuid,
) -> Result<Option<SessionEnergy>> {
    let Some(session) = load_session(pool, session_id).await? else {
        return Ok(None);
    };
    compute_for(pool, session_id, &session).await
}

async fn compute_for(
    pool: &PgPool,
    session_id: Uuid,
    session: &SessionRow,
) -> Result<Option<SessionEnergy>> {
    let ended_at = session.ended_at.unwrap_or_else(Utc::now);
    if let Some(energy) = parallax_energy(pool, session_id, session, ended_at).await? {
        return Ok(Some(energy));
    }
    if let Some(energy) = history_energy(pool, session_id, session, ended_at).await? {
        return Ok(Some(energy));
    }
    live_energy(pool, session_id, session).await
}

/// Store a finished session's Rivian-reported energy and make `kwh_added` the
/// delivered figure. Returns whether a stored figure changed, so the caller
/// can reprice the session. Open sessions are left alone.
pub async fn settle_session_energy(pool: &PgPool, session_id: Uuid) -> Result<bool> {
    let Some(session) = load_session(pool, session_id).await? else {
        return Ok(false);
    };
    if session.ended_at.is_none() {
        return Ok(false);
    }
    let energy = compute_for(pool, session_id, &session).await?;
    let changed = energy.is_some_and(|energy| {
        session.delivered_energy_kwh != Some(energy.delivered_kwh)
            || session.energy_into_battery_kwh != energy.into_battery_kwh
            || session.energy_into_thermal_kwh != energy.into_thermal_kwh
            || session.delivered_energy_source.as_deref() != Some(energy.source.as_str())
    });
    if changed {
        let energy = energy.expect("changed implies a figure");
        sqlx::query(
            r#"UPDATE riviamigo.charge_sessions
               SET delivered_energy_kwh = $2,
                   energy_into_battery_kwh = $3,
                   energy_into_thermal_kwh = $4,
                   delivered_energy_source = $5,
                   delivered_energy_observed_at = $6,
                   kwh_added = $2,
                   delivered_energy_settled_at = now()
               WHERE id = $1"#,
        )
        .bind(session_id)
        .bind(energy.delivered_kwh)
        .bind(energy.into_battery_kwh)
        .bind(energy.into_thermal_kwh)
        .bind(energy.source.as_str())
        .bind(energy.observed_at)
        .execute(pool)
        .await?;
    } else {
        // Without a figure the session is checked again until it is old
        // enough that no late reading or history record is still expected.
        sqlx::query(
            "UPDATE riviamigo.charge_sessions SET delivered_energy_settled_at = now()
             WHERE id = $1 AND ended_at < now() - interval '6 hours'",
        )
        .bind(session_id)
        .execute(pool)
        .await?;
    }
    Ok(changed)
}

/// Settle a session and reprice it when its figures changed. Failures are
/// logged; the session stays as it was.
pub async fn settle_and_reprice(pool: &PgPool, session_id: Uuid) {
    match settle_session_energy(pool, session_id).await {
        Ok(true) => {
            if let Err(error) = super::cost::recompute_charge_session_cost(pool, session_id).await {
                tracing::warn!(session_id = %session_id, error = %error, "charge session repricing after energy settle failed");
            }
        }
        Ok(false) => {}
        Err(error) => {
            tracing::warn!(session_id = %session_id, error = %error, "charge session energy settle failed");
        }
    }
}

/// Settle a session that a merge just rebuilt, and reprice it whether or not
/// its figure changed: the merge itself changed the energy it is priced on.
pub async fn resettle_after_merge(pool: &PgPool, session_id: Uuid) {
    if let Err(error) = settle_session_energy(pool, session_id).await {
        tracing::warn!(session_id = %session_id, error = %error, "charge session energy settle failed");
    }
    if let Err(error) = super::cost::recompute_charge_session_cost(pool, session_id).await {
        tracing::warn!(session_id = %session_id, error = %error, "charge session repricing after merge failed");
    }
    // The merge deleted sessions and moved this one's window, which can take
    // the next session off this plug-in.
    let next = async {
        let row = sqlx::query_as::<_, (Uuid, DateTime<Utc>)>(
            "SELECT vehicle_id, started_at FROM riviamigo.charge_sessions WHERE id = $1",
        )
        .bind(session_id)
        .fetch_optional(pool)
        .await?;
        match row {
            Some((vehicle_id, started_at)) => {
                super::cost::recompute_after_session_removed(pool, vehicle_id, started_at).await
            }
            None => Ok(()),
        }
    };
    if let Err(error) = next.await {
        tracing::warn!(session_id = %session_id, error = %error, "next charge session repricing after merge failed");
    }
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct SettleSummary {
    pub checked: usize,
    pub updated: usize,
    pub failed: usize,
}

/// Settle up to `limit` finished sessions not checked before, newest first,
/// repricing each one whose figures changed. Each session is checked once;
/// a session that fails stays unchecked and is retried next time.
pub async fn settle_unsettled_sessions(
    pool: &PgPool,
    vehicle_id: Option<Uuid>,
    limit: i64,
) -> Result<SettleSummary> {
    let ids = sqlx::query_scalar::<_, Uuid>(
        r#"SELECT id FROM riviamigo.charge_sessions
           WHERE ($1::uuid IS NULL OR vehicle_id = $1)
             AND ended_at IS NOT NULL
             AND delivered_energy_settled_at IS NULL
           ORDER BY started_at DESC
           LIMIT $2"#,
    )
    .bind(vehicle_id)
    .bind(limit)
    .fetch_all(pool)
    .await?;
    let mut summary = SettleSummary::default();
    for id in ids {
        summary.checked += 1;
        match settle_session_energy(pool, id).await {
            Ok(true) => {
                summary.updated += 1;
                if let Err(error) = super::cost::recompute_charge_session_cost(pool, id).await {
                    tracing::warn!(session_id = %id, error = %error, "charge session repricing after energy settle failed");
                }
            }
            Ok(false) => {}
            Err(error) => {
                summary.failed += 1;
                tracing::warn!(session_id = %id, error = %error, "charge session energy settle failed");
            }
        }
    }
    Ok(summary)
}
