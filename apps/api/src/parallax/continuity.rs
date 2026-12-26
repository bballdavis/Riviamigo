//! Whether the feed has been listening all along, and what that means for the
//! trips already saved.
//!
//! Some states are sent only when they change, so a value holds for as long
//! as the feed would have told of the next one. While it was down it could
//! not. Rivian re-sends every state when the feed is back, each with the time
//! it last changed, and that settles what held through the gap.

use chrono::{DateTime, Duration, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use super::{drive_data, CollectorMemory};
use crate::services::trip_drive_data;

/// The socket carries something at least every ten minutes, even from a
/// sleeping vehicle; the watchdog asks again when it does not.
const FEED_GAP: Duration = Duration::minutes(15);
/// How far back the first report after a start looks for trips to settle
/// again, in case the last run stopped between saving one and settling it.
const RESTART_LOOKBACK: Duration = Duration::days(1);
/// A state first reported now can be months old; trips older than this keep
/// what they have.
const LATE_TRIP_MAX_AGE: Duration = Duration::days(30);
/// Live frames wait while trips are settled again, so a long list is spread
/// over several heartbeats.
const LATE_TRIP_BUDGET: std::time::Duration = std::time::Duration::from_secs(2);
/// How often, and how far back, trips are settled again without a reason.
const SWEEP_EVERY: Duration = Duration::hours(1);
const SWEEP_BACK: Duration = Duration::hours(3);

#[derive(Debug, Default)]
pub(super) struct Continuity {
    heard_at: Option<DateTime<Utc>>,
    swept_at: Option<DateTime<Utc>>,
}

impl Continuity {
    pub(super) fn heard_at(&self) -> Option<DateTime<Utc>> {
        self.heard_at
    }
}

/// Note that the socket carried something. After a gap, every state held from
/// before it is marked uncertain, and its next report is let through even if
/// it only repeats the last one.
pub(super) async fn record_heard(
    pool: &PgPool,
    vehicle_id: Uuid,
    now: DateTime<Utc>,
    seen: &mut CollectorMemory,
) {
    let previous = match seen.continuity.heard_at {
        Some(at) => Ok(Some(at)),
        // The first frame since a start: the last run left its own time.
        None => sqlx::query_scalar::<_, Option<DateTime<Utc>>>(
            "SELECT last_heard_at FROM riviamigo.parallax_collector_state WHERE vehicle_id = $1",
        )
        .bind(vehicle_id)
        .fetch_optional(pool)
        .await
        .map(Option::flatten),
    };
    let marked = match previous {
        Ok(Some(previous)) if now - previous >= FEED_GAP => {
            for topic in drive_data::HELD_STATE_TOPICS {
                seen.last.remove(topic);
            }
            seen.drive_data
                .feed_was_down(pool, vehicle_id, previous)
                .await
        }
        Ok(_) => Ok(()),
        Err(error) => Err(error),
    };
    match marked {
        Ok(()) => seen.continuity.heard_at = Some(now),
        // Tried again with the next frame.
        Err(error) => {
            tracing::debug!(vehicle_id = %vehicle_id, error = %error, "parallax feed gap could not be recorded");
        }
    }
}

/// Record the newest time the vehicle itself reported, separate from when the
/// socket last received anything: a re-sent snapshot keeps the socket busy
/// without the vehicle reporting at all.
pub(super) async fn record_vehicle_reported(
    pool: &PgPool,
    vehicle_id: Uuid,
    source_at: DateTime<Utc>,
    seen: &mut CollectorMemory,
) {
    let first = seen.vehicle_reported_written.is_none();
    if !seen.vehicle_reported_advanced(source_at) {
        return;
    }
    let previous = sqlx::query_scalar::<_, Option<DateTime<Utc>>>(
        r#"UPDATE riviamigo.parallax_collector_state state
           SET last_vehicle_reported_at = GREATEST(COALESCE(state.last_vehicle_reported_at, $2), $2)
           FROM (SELECT last_vehicle_reported_at FROM riviamigo.parallax_collector_state
                 WHERE vehicle_id = $1) before
           WHERE state.vehicle_id = $1
           RETURNING before.last_vehicle_reported_at"#,
    )
    .bind(vehicle_id)
    .bind(source_at)
    .fetch_optional(pool)
    .await;
    match previous {
        // States held since the previous report are confirmed only now, so a
        // trip driven in between is settled again.
        Ok(previous) => {
            if let Some(previous) = previous.flatten() {
                seen.drive_data.learned(if first {
                    previous - RESTART_LOOKBACK
                } else {
                    previous
                });
            }
        }
        Err(error) => {
            tracing::debug!(vehicle_id = %vehicle_id, error = %error, "parallax vehicle-reported time update failed");
        }
    }
}

/// Settle again the trips that ended before something about them was known.
/// Usually there are none: reports arrive during a drive, before it is saved.
/// Runs on the heartbeat, so the burst of states after a subscribe is settled
/// once, with all of it in.
pub(super) async fn settle_late_trips(
    pool: &PgPool,
    vehicle_id: Uuid,
    now: DateTime<Utc>,
    seen: &mut CollectorMemory,
) {
    // Now and then the last few hours too, for a trip that was saved but
    // could not be settled.
    if (seen.continuity.swept_at).is_none_or(|at| now - at >= SWEEP_EVERY) {
        seen.drive_data.learned(now - SWEEP_BACK);
        seen.continuity.swept_at = Some(now);
    }
    let Some(since) = seen.drive_data.take_unsettled() else {
        return;
    };
    let since = since.max(now - LATE_TRIP_MAX_AGE);
    match trip_drive_data::settle_ended_since(pool, vehicle_id, since, LATE_TRIP_BUDGET).await {
        Ok(None) => {}
        Ok(Some(rest)) => seen.drive_data.learned(rest),
        Err(error) => {
            // Kept for the next heartbeat.
            seen.drive_data.learned(since);
            tracing::debug!(vehicle_id = %vehicle_id, error = %error, "trips could not be settled again");
        }
    }
}

#[cfg(test)]
mod tests;
