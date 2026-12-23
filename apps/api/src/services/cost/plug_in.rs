//! Which charging sessions belong to one physical plug-in (issue #271).
//!
//! A vehicle left plugged in tops itself up, and each top-up is its own
//! session. Two sessions in a row share a plug-in only when something shows
//! the cable stayed in and nothing shows it came out:
//!
//! 1. Telemetry between them. `chrgr_sts_not_connected`, or the vehicle
//!    driving, means it was unplugged; a connected status means it was not.
//! 2. Rivian's running energy total, for an unplug the telemetry missed (the
//!    collector was down). A drop is a new plug-in; carrying on from where the
//!    last session left it is the same one.
//!
//! When neither can tell, the sessions count as separate plug-ins.

use anyhow::Result;
use chrono::{DateTime, Utc};
use sqlx::PgConnection;
use uuid::Uuid;

use super::ChargeSessionCostRow;
use crate::services::charge_energy::delta::{COVERAGE_GAP, FRESH_PLUG_IN_KWH, RESET_EPSILON_KWH};

#[derive(Debug, Clone, Copy, PartialEq, sqlx::FromRow)]
struct RunningTotal {
    at: DateTime<Utc>,
    total_kwh: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EnergyEvidence {
    /// The total dropped after the earlier session: a new plug-in.
    Dropped,
    /// The later session carried on from the earlier one's total.
    CarriedOn,
    Unknown,
}

/// Read the running total from the earlier session's start to the later one's
/// end, in source order.
///
/// A drop inside the earlier session is its own plug-in starting (a stale
/// first reading), so only drops after it ended count. Carrying on needs a
/// total too large to be a fresh plug-in's and a reading near the later
/// session's start, before a new plug-in could have climbed past it.
fn energy_evidence(
    readings: &[RunningTotal],
    earlier_ended_at: DateTime<Utc>,
    later_started_at: DateTime<Utc>,
) -> EnergyEvidence {
    let dropped = readings.windows(2).any(|pair| {
        pair[1].at > earlier_ended_at && pair[1].total_kwh + RESET_EPSILON_KWH < pair[0].total_kwh
    });
    if dropped {
        return EnergyEvidence::Dropped;
    }
    let split = readings.partition_point(|reading| reading.at < later_started_at);
    let (before, during) = readings.split_at(split);
    match (before.last(), during.first()) {
        (Some(before), Some(first))
            if before.total_kwh > FRESH_PLUG_IN_KWH
                && first.at <= later_started_at + COVERAGE_GAP =>
        {
            EnergyEvidence::CarriedOn
        }
        _ => EnergyEvidence::Unknown,
    }
}

/// Whether `later`, the next session after `earlier`, is a top-up on the same
/// plug-in.
pub(super) async fn same_plug_in(
    conn: &mut PgConnection,
    earlier: &ChargeSessionCostRow,
    later: &ChargeSessionCostRow,
) -> Result<bool> {
    let earlier_started_at = earlier
        .detected_started_at
        .map_or(earlier.started_at, |at| at.min(earlier.started_at));
    let earlier_ended_at = earlier.ended_at.unwrap_or(earlier.started_at);

    // A session's end can be recorded after the cable came out, so an unplug
    // is looked for from the earlier session's first connected status on.
    let (unplugged, stayed_connected): (bool, bool) = sqlx::query_as(
        r#"WITH plugged AS (
               SELECT COALESCE(
                   (SELECT ts FROM timeseries.telemetry
                    WHERE vehicle_id = $1 AND ts BETWEEN $2 AND $3
                      AND starts_with(charger_status, 'chrgr_sts_connected')
                    ORDER BY ts LIMIT 1), $3) AS since
           ),
           unplug AS MATERIALIZED (
               SELECT EXISTS (
                   SELECT 1 FROM (
                       SELECT ts FROM timeseries.telemetry
                       WHERE vehicle_id = $1 AND ts BETWEEN $2 AND $4
                         AND ts >= (SELECT since FROM plugged)
                         AND (charger_status = 'chrgr_sts_not_connected'
                              OR lower(gear_status) IN ('drive', 'reverse'))
                       ORDER BY ts LIMIT 1) found) AS seen
           )
           -- Between two plug-ins the second search would read every row, so
           -- it only runs when there was no unplug.
           SELECT seen,
                  CASE WHEN seen THEN FALSE ELSE EXISTS (
                      SELECT 1 FROM (
                          SELECT ts FROM timeseries.telemetry
                          WHERE vehicle_id = $1 AND ts >= $3 AND ts < $4
                            AND starts_with(charger_status, 'chrgr_sts_connected')
                          ORDER BY ts LIMIT 1) connected) END
           FROM unplug"#,
    )
    .bind(earlier.vehicle_id)
    .bind(earlier_started_at)
    .bind(earlier_ended_at)
    .bind(later.started_at)
    .fetch_one(&mut *conn)
    .await?;
    if unplugged {
        return Ok(false);
    }

    let readings = sqlx::query_as::<_, RunningTotal>(
        r#"SELECT source_at AS at, total_kwh
           FROM timeseries.parallax_charge_breakdown_samples
           WHERE vehicle_id = $1 AND total_kwh IS NOT NULL
             AND source_at BETWEEN $2 AND $3
           ORDER BY source_at, received_at"#,
    )
    .bind(earlier.vehicle_id)
    .bind(earlier_started_at)
    .bind(later.ended_at.unwrap_or_else(Utc::now))
    .fetch_all(conn)
    .await?;
    Ok(
        match energy_evidence(&readings, earlier_ended_at, later.started_at) {
            EnergyEvidence::Dropped => false,
            EnergyEvidence::CarriedOn => true,
            EnergyEvidence::Unknown => stayed_connected,
        },
    )
}

/// Every session on `session`'s plug-in, oldest first, `session` included.
pub(super) async fn sessions_on_plug_in(
    conn: &mut PgConnection,
    session: ChargeSessionCostRow,
) -> Result<Vec<ChargeSessionCostRow>> {
    let mut sessions = std::collections::VecDeque::from([session]);
    while let Some(earlier) = adjacent_session(conn, &sessions[0], false).await? {
        if !same_plug_in(conn, &earlier, &sessions[0]).await? {
            break;
        }
        sessions.push_front(earlier);
    }
    while let Some(later) = adjacent_session(conn, &sessions[sessions.len() - 1], true).await? {
        if !same_plug_in(conn, &sessions[sessions.len() - 1], &later).await? {
            break;
        }
        sessions.push_back(later);
    }
    Ok(sessions.into())
}

/// The vehicle's next session after `session`, or the one before it.
async fn adjacent_session(
    conn: &mut PgConnection,
    session: &ChargeSessionCostRow,
    after: bool,
) -> Result<Option<ChargeSessionCostRow>> {
    let sql = if after {
        concat!(
            super::charge_session_cost_select!(),
            " WHERE cs.vehicle_id = $1 AND (cs.started_at, cs.id) > ($2, $3)
              ORDER BY cs.started_at, cs.id LIMIT 1"
        )
    } else {
        concat!(
            super::charge_session_cost_select!(),
            " WHERE cs.vehicle_id = $1 AND (cs.started_at, cs.id) < ($2, $3)
              ORDER BY cs.started_at DESC, cs.id DESC LIMIT 1"
        )
    };
    Ok(sqlx::query_as::<_, ChargeSessionCostRow>(sql)
        .bind(session.vehicle_id)
        .bind(session.started_at)
        .bind::<Uuid>(session.id)
        .fetch_optional(conn)
        .await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Duration;

    fn at(minute: i64) -> DateTime<Utc> {
        DateTime::from_timestamp(1_790_000_000, 0).unwrap() + Duration::minutes(minute)
    }

    /// Evidence for a session ending at minute 100 and one starting at 200.
    fn evidence(readings: &[(i64, f64)]) -> EnergyEvidence {
        let readings: Vec<_> = readings
            .iter()
            .map(|&(minute, total_kwh)| RunningTotal {
                at: at(minute),
                total_kwh,
            })
            .collect();
        energy_evidence(&readings, at(100), at(200))
    }

    #[test]
    fn a_total_that_carries_on_is_the_same_plug_in() {
        assert_eq!(
            evidence(&[(1, 0.1), (100, 40.0), (201, 40.02), (210, 41.0)]),
            EnergyEvidence::CarriedOn
        );
        // Rounding is not a drop.
        assert_eq!(
            evidence(&[(100, 40.0), (201, 39.97)]),
            EnergyEvidence::CarriedOn
        );
    }

    #[test]
    fn a_drop_after_the_earlier_session_is_a_new_plug_in() {
        assert_eq!(
            evidence(&[(100, 40.0), (201, 0.1), (210, 1.2)]),
            EnergyEvidence::Dropped
        );
        // The later session opens on a stale reading of the old total.
        assert_eq!(
            evidence(&[(100, 40.0), (200, 40.0), (202, 0.1)]),
            EnergyEvidence::Dropped
        );
        // The earlier session opened on one: that drop is its own start.
        assert_eq!(
            evidence(&[(1, 70.0), (3, 0.1), (100, 40.0), (201, 40.1)]),
            EnergyEvidence::CarriedOn
        );
    }

    #[test]
    fn a_total_that_proves_nothing_is_unknown() {
        assert_eq!(evidence(&[]), EnergyEvidence::Unknown);
        assert_eq!(evidence(&[(100, 40.0)]), EnergyEvidence::Unknown);
        assert_eq!(evidence(&[(201, 40.0)]), EnergyEvidence::Unknown);
        // Small enough for a fresh plug-in to have passed already.
        assert_eq!(evidence(&[(100, 0.4), (201, 0.6)]), EnergyEvidence::Unknown);
        // First read long after the later session started.
        assert_eq!(
            evidence(&[(100, 5.0), (260, 30.0)]),
            EnergyEvidence::Unknown
        );
    }
}
