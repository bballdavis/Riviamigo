//! Trims a completed charging session to when power was actually flowing.
//!
//! The detector opens a session on a charging status and closes it on a later
//! status or a timeout, so its window can run long past the moment the battery
//! stopped filling (issue #137). Measured power and battery-level rises show
//! when charging really happened. This module moves a session's start to its
//! first measured power and its end to its last power reading or battery rise,
//! and only ever shrinks the window. The window the detector recorded is kept
//! in `detected_started_at` / `detected_ended_at`.

use anyhow::Result;
use chrono::{DateTime, Duration, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use super::cost::recompute_charge_session_cost;

/// Power at or above this counts as charging. Level 1 charging is ~1.4 kW, so
/// this is well below any real charge and above idle draw reported as power.
pub const CHARGING_POWER_KW: f64 = 0.5;
/// A window edge moves only when evidence is at least this far inside it, so
/// sampling jitter does not rewrite sessions.
pub const MIN_TRIM_SECONDS: i64 = 120;
/// A battery rise smaller than this, back to a level already reached, is
/// sensor jitter rather than charging.
const SOC_JITTER_PCT: f64 = 0.5;
/// Used to turn a battery rise into implied power when the pack size is
/// unknown; a smaller pack understates the power, which keeps the test strict.
const FALLBACK_CAPACITY_KWH: f64 = 100.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PowerReading {
    pub ts: DateTime<Utc>,
    pub kw: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SocReading {
    pub ts: DateTime<Utc>,
    pub soc: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChargingWindow {
    pub started_at: DateTime<Utc>,
    pub ended_at: DateTime<Utc>,
}

/// The session window trimmed to charging evidence, or `None` when the
/// evidence does not move either edge. Readings may be in any order.
pub fn active_charging_window(
    started_at: DateTime<Utc>,
    ended_at: DateTime<Utc>,
    power: &[PowerReading],
    soc: &[SocReading],
    capacity_kwh: Option<f64>,
) -> Option<ChargingWindow> {
    let window = ChargingWindow {
        started_at,
        ended_at,
    };
    trimmed_window(window, window, power, soc, capacity_kwh)
}

/// Trims `current` using the evidence inside `detected`, the window the
/// detector first recorded. Reading evidence across the detected window keeps
/// a second check from losing a battery rise the first trim cut off; the
/// result never extends past `current`.
fn trimmed_window(
    detected: ChargingWindow,
    current: ChargingWindow,
    power: &[PowerReading],
    soc: &[SocReading],
    capacity_kwh: Option<f64>,
) -> Option<ChargingWindow> {
    let ChargingWindow {
        started_at,
        ended_at,
    } = current;
    if ended_at <= started_at {
        return None;
    }
    let from = detected.started_at.min(started_at);
    let to = detected.ended_at.max(ended_at);
    let inside = |ts: DateTime<Utc>| ts >= from && ts <= to;

    let mut power: Vec<PowerReading> = power
        .iter()
        .copied()
        .filter(|reading| inside(reading.ts) && reading.kw.is_finite())
        .collect();
    power.sort_by_key(|reading| reading.ts);
    let mut soc: Vec<SocReading> = soc
        .iter()
        .copied()
        .filter(|reading| inside(reading.ts) && reading.soc.is_finite())
        .collect();
    soc.sort_by_key(|reading| reading.ts);

    let last_power = power
        .iter()
        .rev()
        .find(|reading| reading.kw.abs() >= CHARGING_POWER_KW)
        .map(|reading| reading.ts);
    let rises = charging_rises(&soc, capacity_kwh.unwrap_or(FALLBACK_CAPACITY_KWH));
    let evidence_end = last_power.max(rises.map(|(_, last)| last))?;

    // Power readings show when charging began only if the stream was already
    // reporting no power before it; otherwise it may simply have started late.
    // A battery rise before that power means charging had already begun, so
    // the start never moves past it.
    let first_power = power
        .iter()
        .position(|reading| reading.kw.abs() >= CHARGING_POWER_KW);
    let evidence_start = match first_power {
        Some(index) if index > 0 => {
            let power_start = power[index].ts;
            Some(match rises {
                Some((first_rise, _)) => power_start.min(first_rise),
                None => power_start,
            })
        }
        _ => None,
    };

    let min_trim = Duration::seconds(MIN_TRIM_SECONDS);
    let next_end = if ended_at - evidence_end >= min_trim {
        evidence_end
    } else {
        ended_at
    };
    let next_start = match evidence_start {
        Some(start) if start - started_at >= min_trim && start < next_end => start,
        _ => started_at,
    };
    if next_end - next_start < Duration::minutes(1) {
        return None;
    }
    if next_start == started_at && next_end == ended_at {
        return None;
    }
    Some(ChargingWindow {
        started_at: next_start,
        ended_at: next_end,
    })
}

/// When the battery level first and last rose because of charging: a rise
/// fast enough to imply charging power that reaches a new high, or that is
/// too large to be sensor jitter. A slow creep of one step over hours, or a
/// step back to a level already reached, is not charging.
fn charging_rises(
    readings: &[SocReading],
    capacity_kwh: f64,
) -> Option<(DateTime<Utc>, DateTime<Utc>)> {
    let mut running_max = readings.first()?.soc;
    let mut rises: Option<(DateTime<Utc>, DateTime<Utc>)> = None;
    for pair in readings.windows(2) {
        let (previous, current) = (pair[0], pair[1]);
        let delta = current.soc - previous.soc;
        let hours = (current.ts - previous.ts).num_milliseconds() as f64 / 3_600_000.0;
        if delta > 0.0 && hours > 0.0 {
            let implied_kw = delta / 100.0 * capacity_kwh / hours;
            let new_high = current.soc > running_max + 0.05;
            if implied_kw >= CHARGING_POWER_KW && (new_high || delta >= SOC_JITTER_PCT) {
                rises = Some((rises.map_or(current.ts, |(first, _)| first), current.ts));
            }
        }
        running_max = running_max.max(current.soc);
    }
    rises
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct TrimSummary {
    pub checked: usize,
    pub trimmed: usize,
}

#[derive(Debug, sqlx::FromRow)]
struct SessionWindowRow {
    vehicle_id: Uuid,
    started_at: DateTime<Utc>,
    ended_at: Option<DateTime<Utc>>,
    detected_started_at: Option<DateTime<Utc>>,
    detected_ended_at: Option<DateTime<Utc>>,
}

/// Trim one completed session to its charging evidence, reprice it if the
/// window moved, and mark it checked. Returns whether the window moved.
pub async fn trim_session_to_charging_window(pool: &PgPool, session_id: Uuid) -> Result<bool> {
    let Some(row) = sqlx::query_as::<_, SessionWindowRow>(
        r#"SELECT vehicle_id, started_at, ended_at, detected_started_at, detected_ended_at
           FROM riviamigo.charge_sessions WHERE id = $1"#,
    )
    .bind(session_id)
    .fetch_optional(pool)
    .await?
    else {
        return Ok(false);
    };
    let Some(ended_at) = row.ended_at else {
        return Ok(false);
    };

    let current = ChargingWindow {
        started_at: row.started_at,
        ended_at,
    };
    let detected = ChargingWindow {
        started_at: row.detected_started_at.unwrap_or(row.started_at),
        ended_at: row.detected_ended_at.unwrap_or(ended_at),
    };
    let (power, soc, capacity_kwh) = load_evidence(
        pool,
        row.vehicle_id,
        session_id,
        detected.started_at.min(current.started_at),
        detected.ended_at.max(current.ended_at),
    )
    .await?;
    let Some(window) = trimmed_window(detected, current, &power, &soc, capacity_kwh) else {
        sqlx::query(
            "UPDATE riviamigo.charge_sessions SET charging_window_checked_at = now() WHERE id = $1",
        )
        .bind(session_id)
        .execute(pool)
        .await?;
        return Ok(false);
    };

    // The guard on the old window keeps a concurrent close or merge from being
    // overwritten; that writer's own trim checks the session again.
    let updated = sqlx::query(
        r#"UPDATE riviamigo.charge_sessions
           SET detected_started_at = COALESCE(detected_started_at, started_at),
               detected_ended_at = COALESCE(detected_ended_at, ended_at),
               started_at = $2,
               ended_at = $3,
               duration_minutes = EXTRACT(EPOCH FROM ($3::timestamptz - $2::timestamptz))::int / 60,
               avg_charge_rate_kw = CASE
                   WHEN COALESCE(energy_used_wh, energy_added_wh) IS NOT NULL
                   THEN COALESCE(energy_used_wh, energy_added_wh) / 1000.0
                        / (EXTRACT(EPOCH FROM ($3::timestamptz - $2::timestamptz)) / 3600.0)
                   ELSE avg_charge_rate_kw
               END,
               charging_window_checked_at = now()
           WHERE id = $1 AND started_at = $4 AND ended_at = $5"#,
    )
    .bind(session_id)
    .bind(window.started_at)
    .bind(window.ended_at)
    .bind(row.started_at)
    .bind(ended_at)
    .execute(pool)
    .await?
    .rows_affected()
        > 0;
    if !updated {
        return Ok(false);
    }

    tracing::info!(
        session_id = %session_id,
        vehicle_id = %row.vehicle_id,
        trimmed_start_seconds = (window.started_at - row.started_at).num_seconds(),
        trimmed_end_seconds = (ended_at - window.ended_at).num_seconds(),
        "charge session trimmed to active charging"
    );
    recompute_charge_session_cost(pool, session_id).await?;
    Ok(true)
}

/// Trim a finished session and make sure it is priced. A failed trim is
/// logged rather than returned, so the session is still priced on its
/// detected window; it stays unchecked, and the next startup check retries it.
pub async fn trim_and_price_session(pool: &PgPool, session_id: Uuid) -> Result<()> {
    let trimmed = match trim_session_to_charging_window(pool, session_id).await {
        Ok(trimmed) => trimmed,
        Err(error) => {
            tracing::warn!(session_id = %session_id, error = %error, "charge session trim failed");
            false
        }
    };
    if !trimmed {
        let _ = recompute_charge_session_cost(pool, session_id).await?;
    }
    Ok(())
}

/// Check a vehicle's completed sessions. With `only_unchecked`, sessions
/// checked before are skipped and at most `limit` are checked.
pub async fn trim_vehicle_sessions(
    pool: &PgPool,
    vehicle_id: Option<Uuid>,
    only_unchecked: bool,
    limit: Option<i64>,
) -> Result<TrimSummary> {
    let ids = sqlx::query_scalar::<_, Uuid>(
        r#"SELECT id FROM riviamigo.charge_sessions
           WHERE ($1::uuid IS NULL OR vehicle_id = $1)
             AND ended_at IS NOT NULL
             AND (NOT $2 OR charging_window_checked_at IS NULL)
           ORDER BY started_at DESC
           LIMIT $3"#,
    )
    .bind(vehicle_id)
    .bind(only_unchecked)
    .bind(limit.unwrap_or(i64::MAX))
    .fetch_all(pool)
    .await?;

    let mut summary = TrimSummary::default();
    for id in ids {
        summary.checked += 1;
        if trim_session_to_charging_window(pool, id).await? {
            summary.trimmed += 1;
        }
    }
    Ok(summary)
}

type Evidence = (Vec<PowerReading>, Vec<SocReading>, Option<f64>);

async fn load_evidence(
    pool: &PgPool,
    vehicle_id: Uuid,
    session_id: Uuid,
    started_at: DateTime<Utc>,
    ended_at: DateTime<Utc>,
) -> Result<Evidence> {
    // Power the vehicle measured: the Parallax power series, the breakdown's
    // power, and legacy telemetry power. Read by window, as the curve does.
    let power = sqlx::query_as::<_, (DateTime<Utc>, f64)>(
        r#"SELECT source_at, power_kw FROM timeseries.parallax_charge_power_samples
           WHERE vehicle_id = $1 AND source_at BETWEEN $2 AND $3
           UNION ALL
           SELECT source_at, power_kw FROM timeseries.parallax_charge_breakdown_samples
           WHERE vehicle_id = $1 AND source_at BETWEEN $2 AND $3 AND power_kw IS NOT NULL
           UNION ALL
           SELECT ts, abs(power_kw) FROM timeseries.telemetry
           WHERE vehicle_id = $1 AND ts BETWEEN $2 AND $3 AND power_kw IS NOT NULL
             AND lower(coalesce(gear_status, '')) NOT IN ('drive', 'reverse')"#,
    )
    .bind(vehicle_id)
    .bind(started_at)
    .bind(ended_at)
    .fetch_all(pool)
    .await?
    .into_iter()
    .map(|(ts, kw)| PowerReading { ts, kw })
    .collect();

    // Battery level from telemetry. Parallax curve points round battery level
    // to whole percent and can run ahead of telemetry, so mixing them in makes
    // a false high; they are used only when telemetry has no battery level.
    let mut soc = load_soc(
        pool,
        r#"SELECT ts, battery_level FROM timeseries.telemetry
           WHERE vehicle_id = $1 AND ts BETWEEN $2 AND $3 AND battery_level IS NOT NULL"#,
        vehicle_id,
        started_at,
        ended_at,
        None,
    )
    .await?;
    if soc.len() < 2 {
        soc = load_soc(
            pool,
            r#"SELECT source_at, soc FROM timeseries.parallax_charge_curve_points
               WHERE vehicle_id = $1 AND source_at BETWEEN $2 AND $3
                 AND charge_session_id = $4 AND soc IS NOT NULL"#,
            vehicle_id,
            started_at,
            ended_at,
            Some(session_id),
        )
        .await?;
    }

    let capacity_wh = sqlx::query_scalar::<_, Option<f64>>(
        r#"SELECT COALESCE(
               (SELECT battery_capacity_wh FROM riviamigo.vehicles
                WHERE id = $1 AND battery_capacity_wh IS NOT NULL LIMIT 1),
               (SELECT max(battery_capacity_wh) FROM timeseries.telemetry
                WHERE vehicle_id = $1 AND ts BETWEEN $2 AND $3
                  AND battery_capacity_wh IS NOT NULL))"#,
    )
    .bind(vehicle_id)
    .bind(started_at)
    .bind(ended_at)
    .fetch_one(pool)
    .await?;

    Ok((power, soc, capacity_wh.map(|wh| wh / 1000.0)))
}

async fn load_soc(
    pool: &PgPool,
    sql: &'static str,
    vehicle_id: Uuid,
    started_at: DateTime<Utc>,
    ended_at: DateTime<Utc>,
    session_id: Option<Uuid>,
) -> Result<Vec<SocReading>> {
    let mut query = sqlx::query_as::<_, (DateTime<Utc>, f64)>(sql)
        .bind(vehicle_id)
        .bind(started_at)
        .bind(ended_at);
    if let Some(session_id) = session_id {
        query = query.bind(session_id);
    }
    Ok(query
        .fetch_all(pool)
        .await?
        .into_iter()
        .map(|(ts, soc)| SocReading { ts, soc })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(minutes: i64) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339("2026-11-20T08:00:00Z")
            .unwrap()
            .with_timezone(&Utc)
            + Duration::minutes(minutes)
    }

    fn soc(minutes: i64, soc: f64) -> SocReading {
        SocReading {
            ts: at(minutes),
            soc,
        }
    }

    fn power(minutes: i64, kw: f64) -> PowerReading {
        PowerReading {
            ts: at(minutes),
            kw,
        }
    }

    #[test]
    fn ends_at_the_last_measured_power() {
        // A DC session that stopped at minute 29 but closed on a timeout.
        let readings = [
            power(0, 0.0),
            power(1, 140.0),
            power(29, 40.0),
            power(30, 0.0),
        ];
        let window = active_charging_window(at(0), at(60), &readings, &[], Some(135.0)).unwrap();
        assert_eq!(window.ended_at, at(29));
        assert_eq!(
            window.started_at,
            at(0),
            "one minute of handshake is not trimmed"
        );
    }

    #[test]
    fn moves_the_start_to_first_power_only_after_observed_idle() {
        let readings = [
            power(0, 0.0),
            power(4, 0.1),
            power(6, 60.0),
            power(40, 20.0),
        ];
        let window = active_charging_window(at(0), at(40), &readings, &[], Some(135.0)).unwrap();
        assert_eq!(window.started_at, at(6));

        // A stream that starts mid-charge says nothing about the start.
        let late = [power(6, 60.0), power(40, 20.0)];
        assert_eq!(
            active_charging_window(at(0), at(40), &late, &[], Some(135.0)),
            None
        );
    }

    #[test]
    fn ends_at_the_last_battery_rise_without_power() {
        // Reaches the 75% limit at minute 90, then a stale remaining-time
        // reading holds the session open for two more hours.
        let readings = [
            soc(0, 40.0),
            soc(30, 52.0),
            soc(60, 64.0),
            soc(90, 75.0),
            soc(92, 74.9),
            soc(210, 75.0),
        ];
        let window = active_charging_window(at(0), at(210), &[], &readings, Some(135.0)).unwrap();
        assert_eq!(window.ended_at, at(90));
        assert_eq!(
            window.started_at,
            at(0),
            "battery level never moves the start"
        );
    }

    #[test]
    fn keeps_a_real_top_up_at_the_end() {
        // Reaches 100%, drifts down, and is topped up again before unplugging.
        let readings = [
            soc(0, 95.0),
            soc(40, 100.0),
            soc(100, 99.4),
            soc(111, 100.0),
        ];
        assert_eq!(
            active_charging_window(at(0), at(112), &[], &readings, Some(135.0)),
            None
        );
    }

    #[test]
    fn ignores_slow_creep_and_jitter() {
        let readings = [
            soc(0, 60.0),
            soc(20, 70.0),
            soc(22, 69.9),
            soc(24, 70.0),
            soc(200, 70.1),
        ];
        let window = active_charging_window(at(0), at(200), &[], &readings, Some(135.0)).unwrap();
        assert_eq!(window.ended_at, at(20));
    }

    #[test]
    fn leaves_sessions_without_evidence_or_with_a_tight_window() {
        assert_eq!(active_charging_window(at(0), at(60), &[], &[], None), None);
        let readings = [power(0, 0.0), power(1, 11.0), power(59, 11.0)];
        assert_eq!(
            active_charging_window(at(0), at(60), &readings, &[], None),
            None
        );
    }

    #[test]
    fn a_second_check_keeps_a_rise_the_first_trim_cut_off() {
        // Power stops at 30 minutes; the battery keeps rising until 60.
        let readings = [power(0, 0.0), power(5, 50.0), power(30, 50.0)];
        let battery = [soc(0, 40.0), soc(60, 75.0), soc(120, 75.0)];
        let first = active_charging_window(at(0), at(120), &readings, &battery, None).unwrap();
        assert_eq!((first.started_at, first.ended_at), (at(5), at(60)));
        let detected = ChargingWindow {
            started_at: at(0),
            ended_at: at(120),
        };
        assert_eq!(
            trimmed_window(detected, first, &readings, &battery, None),
            None
        );
    }

    #[test]
    fn the_start_never_moves_past_a_battery_rise() {
        // The power stream idles until 30 minutes, but the battery already
        // rose by 10.
        let readings = [power(0, 0.0), power(30, 7.0), power(90, 7.0)];
        let battery = [soc(0, 40.0), soc(10, 42.0), soc(90, 60.0)];
        let window = active_charging_window(at(0), at(120), &readings, &battery, None).unwrap();
        assert_eq!(window.started_at, at(10));
    }

    #[test]
    fn ignores_evidence_outside_the_window() {
        let readings = [power(-5, 50.0), power(10, 50.0), power(90, 50.0)];
        let window = active_charging_window(at(0), at(60), &readings, &[], None).unwrap();
        assert_eq!(window.ended_at, at(10));
    }
}
