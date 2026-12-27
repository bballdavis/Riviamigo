//! Whether the feed has been listening all along, and what that means for the
//! trips already saved.
//!
//! Some states are sent only when they change, so a value holds for as long
//! as the feed would have told of the next one. While it was down it could
//! not. Rivian re-sends every state when the feed is back, each with the time
//! it last changed, and that settles what held through the gap.
//!
//! A busy socket is not proof of listening: it can go on re-sending what it
//! had while the vehicle drives on. So the feed also counts as down for as
//! long as the vehicle was driving and nothing new came.

use chrono::{DateTime, Duration, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use super::{drive_data, CollectorMemory};
use crate::services::trip_drive_data;

/// The socket carries something at least every ten minutes, even from a
/// sleeping vehicle; the watchdog asks again when it does not.
const FEED_GAP: Duration = Duration::minutes(15);
/// Driving is taken as missed only this far from the last news and from the
/// next, since the main feed can be a little ahead or behind.
const MISSED_DRIVE_MARGIN: Duration = Duration::minutes(2);
/// The stored vehicle time can lag the newest report by this much, so after a
/// start a snapshot must beat it by as much to be new.
const NEWS_STEP: Duration = Duration::seconds(5);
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
    news: Option<News>,
    swept_at: Option<DateTime<Utc>>,
}

/// The last time the vehicle told something new, rather than Rivian sending
/// an old snapshot again.
#[derive(Debug, Clone, Copy)]
struct News {
    /// When it came. After a start, the vehicle's own time stands in for it.
    came_at: DateTime<Utc>,
    /// The newest time the vehicle has put on a report.
    reported_at: DateTime<Utc>,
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
            // A run that stopped before its first heartbeat left no time.
            "SELECT COALESCE(last_heard_at, last_vehicle_reported_at)
             FROM riviamigo.parallax_collector_state WHERE vehicle_id = $1",
        )
        .bind(vehicle_id)
        .fetch_optional(pool)
        .await
        .map(Option::flatten),
    };
    let marked = match previous {
        Ok(Some(previous)) if now - previous >= FEED_GAP => {
            mark_down(pool, vehicle_id, previous, seen).await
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

async fn mark_down(
    pool: &PgPool,
    vehicle_id: Uuid,
    since: DateTime<Utc>,
    seen: &mut CollectorMemory,
) -> Result<(), sqlx::Error> {
    for topic in drive_data::HELD_STATE_TOPICS {
        seen.last.remove(topic);
    }
    seen.drive_data.feed_was_down(pool, vehicle_id, since).await
}

/// Note a report that is not an exact repeat. Only one dated later than any
/// before it is news: after a start every old snapshot looks unseen. If the
/// vehicle was driving since the last
/// time, the feed missed that drive, whatever the socket carried meanwhile.
/// Call it before [`record_vehicle_reported`], which moves the time a fresh
/// start goes by.
pub(super) async fn record_news(
    pool: &PgPool,
    vehicle_id: Uuid,
    reported_at: DateTime<Utc>,
    now: DateTime<Utc>,
    seen: &mut CollectorMemory,
) {
    let previous = match seen.continuity.news {
        Some(news) => Ok(Some(news)),
        None => sqlx::query_scalar::<_, Option<DateTime<Utc>>>(
            "SELECT last_vehicle_reported_at FROM riviamigo.parallax_collector_state
             WHERE vehicle_id = $1",
        )
        .bind(vehicle_id)
        .fetch_optional(pool)
        .await
        .map(|stored| {
            stored.flatten().map(|at| News {
                came_at: at,
                reported_at: at,
            })
        }),
    };
    let marked = match previous {
        Ok(Some(previous)) => {
            // Until this succeeds it is the time to go back to.
            seen.continuity.news = Some(previous);
            if reported_at < previous.reported_at + NEWS_STEP {
                return;
            }
            match drove_between(pool, vehicle_id, previous.came_at, now).await {
                Ok(true) => mark_down(pool, vehicle_id, previous.came_at, seen).await,
                Ok(false) => Ok(()),
                Err(error) => Err(error),
            }
        }
        Ok(None) => Ok(()),
        Err(error) => Err(error),
    };
    match marked {
        Ok(()) => {
            seen.continuity.news = Some(News {
                came_at: now,
                reported_at,
            });
        }
        // Tried again with the next report.
        Err(error) => {
            tracing::debug!(vehicle_id = %vehicle_id, error = %error, "missed parallax drive could not be checked");
        }
    }
}

/// Whether the main feed saw the vehicle move well inside a span in which
/// Parallax told nothing new. Not every vehicle sends a speed, so a saved trip
/// or a higher odometer will do.
async fn drove_between(
    pool: &PgPool,
    vehicle_id: Uuid,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
) -> Result<bool, sqlx::Error> {
    let (from, to) = (from + MISSED_DRIVE_MARGIN, to - MISSED_DRIVE_MARGIN);
    if from >= to {
        return Ok(false);
    }
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM riviamigo.trips
                        WHERE vehicle_id = $1 AND started_at < $3 AND ended_at > $2)
             OR EXISTS (SELECT 1 FROM timeseries.telemetry
                        WHERE vehicle_id = $1 AND ts > $2 AND ts < $3 AND speed_mph > 0)
             OR COALESCE(
                 (SELECT odometer_miles FROM timeseries.telemetry
                  WHERE vehicle_id = $1 AND ts > $2 AND ts < $3 AND odometer_miles IS NOT NULL
                  ORDER BY ts DESC LIMIT 1)
                 > (SELECT odometer_miles FROM timeseries.telemetry
                    WHERE vehicle_id = $1 AND ts > $2 AND ts < $3 AND odometer_miles IS NOT NULL
                    ORDER BY ts LIMIT 1), false)",
    )
    .bind(vehicle_id)
    .bind(from)
    .bind(to)
    .fetch_one(pool)
    .await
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
