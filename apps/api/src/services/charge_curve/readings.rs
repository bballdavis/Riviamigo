//! The individual readings behind a session's curve, for plotting as points.
//!
//! The curve itself is one value a minute, chosen and smoothed from several
//! sources. The session chart also shows the readings it was built from, so a
//! reader can tell a measured shape from an interpolated one (issue #137).

use anyhow::Result;
use chrono::{DateTime, Duration, Utc};
use serde::Serialize;
use sqlx::PgPool;
use uuid::Uuid;

/// Readings returned per series at most; longer series are thinned evenly.
pub const MAX_READINGS: usize = 5_000;
/// Readings this far outside the window are included, so the chart shows
/// power rising at the start and falling to zero at the end.
const EDGE_SECONDS: i64 = 60;
/// A source needs this many readings to be the session's power series.
const MIN_SOURCE_READINGS: usize = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PowerReadingSource {
    /// `charging.session.power` from Parallax: at least every 15 seconds,
    /// plus each change of 0.5 kW or more, so DC charging is near one a second.
    ParallaxPower,
    /// The power in Parallax's charge breakdown, about every 30 seconds.
    ParallaxBreakdown,
    /// Power reported in vehicle telemetry.
    Telemetry,
    /// Points from the charge graph Parallax or Rivian reports.
    ChargeGraph,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct PowerReadingPoint {
    pub ts: DateTime<Utc>,
    pub kw: f64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct BatteryReadingPoint {
    pub ts: DateTime<Utc>,
    pub soc: f64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ChargeReadings {
    pub started_at: DateTime<Utc>,
    pub ended_at: Option<DateTime<Utc>>,
    /// Which source the power readings came from; `None` when the session has
    /// no power readings and its curve is estimated from battery level.
    pub power_source: Option<PowerReadingSource>,
    pub power: Vec<PowerReadingPoint>,
    pub battery: Vec<BatteryReadingPoint>,
    /// Whether either series was thinned to [`MAX_READINGS`].
    pub thinned: bool,
}

/// Load the readings for one session. Power comes from the most detailed
/// source that has readings, so sources with different timing are not mixed.
pub async fn load_charge_readings(
    pool: &PgPool,
    vehicle_id: Uuid,
    session_id: Uuid,
    started_at: DateTime<Utc>,
    ended_at: Option<DateTime<Utc>>,
) -> Result<ChargeReadings> {
    let window_end = ended_at.unwrap_or_else(Utc::now);
    let from = started_at - Duration::seconds(EDGE_SECONDS);
    let to = window_end + Duration::seconds(EDGE_SECONDS);

    let candidates: [(PowerReadingSource, &str); 4] = [
        (
            PowerReadingSource::ParallaxPower,
            r#"SELECT source_at, power_kw FROM timeseries.parallax_charge_power_samples
               WHERE vehicle_id = $1 AND source_at BETWEEN $2 AND $3
               ORDER BY source_at"#,
        ),
        (
            PowerReadingSource::ParallaxBreakdown,
            r#"SELECT source_at, power_kw FROM timeseries.parallax_charge_breakdown_samples
               WHERE vehicle_id = $1 AND source_at BETWEEN $2 AND $3 AND power_kw IS NOT NULL
               ORDER BY source_at"#,
        ),
        (
            PowerReadingSource::Telemetry,
            r#"SELECT ts, abs(power_kw) FROM timeseries.telemetry
               WHERE vehicle_id = $1 AND ts BETWEEN $2 AND $3 AND power_kw IS NOT NULL
               ORDER BY ts"#,
        ),
        (
            PowerReadingSource::ChargeGraph,
            // A Parallax point wins a timestamp it shares with a Rivian point.
            r#"SELECT DISTINCT ON (ts) ts, power_kw FROM (
                   SELECT source_at AS ts, power_kw, 2 AS precedence
                   FROM timeseries.parallax_charge_curve_points
                   WHERE vehicle_id = $1 AND charge_session_id = $4 AND power_kw IS NOT NULL
                   UNION ALL
                   SELECT ts, power_kw, 1 AS precedence
                   FROM riviamigo.rivian_charge_curve_points
                   WHERE vehicle_id = $1 AND charge_session_id = $4 AND power_kw IS NOT NULL
               ) graph
               WHERE ts BETWEEN $2 AND $3
               ORDER BY ts, precedence DESC"#,
        ),
    ];

    let mut power_source = None;
    let mut power = Vec::new();
    for (source, sql) in candidates {
        let mut query = sqlx::query_as::<_, (DateTime<Utc>, f64)>(sql)
            .bind(vehicle_id)
            .bind(from)
            .bind(to);
        if source == PowerReadingSource::ChargeGraph {
            query = query.bind(session_id);
        }
        let rows = query.fetch_all(pool).await?;
        let readings: Vec<PowerReadingPoint> = rows
            .into_iter()
            .filter(|(_, kw)| kw.is_finite())
            .map(|(ts, kw)| PowerReadingPoint { ts, kw })
            .collect();
        if readings.len() >= MIN_SOURCE_READINGS {
            power_source = Some(source);
            power = readings;
            break;
        }
    }

    // Battery level from telemetry. Parallax curve points round it to whole
    // percent and can run ahead of telemetry, so they fill in only when
    // telemetry has no battery level for the session.
    let mut battery = load_battery(
        pool,
        r#"SELECT ts, battery_level FROM timeseries.telemetry
           WHERE vehicle_id = $1 AND ts BETWEEN $2 AND $3 AND battery_level IS NOT NULL
           ORDER BY ts"#,
        vehicle_id,
        started_at,
        window_end,
        None,
    )
    .await?;
    if battery.len() < 2 {
        battery = load_battery(
            pool,
            r#"SELECT source_at, soc FROM timeseries.parallax_charge_curve_points
               WHERE vehicle_id = $1 AND source_at BETWEEN $2 AND $3
                 AND charge_session_id = $4 AND soc IS NOT NULL
               ORDER BY source_at"#,
            vehicle_id,
            started_at,
            window_end,
            Some(session_id),
        )
        .await?;
    }

    let power_thinned = thin_evenly(&mut power, MAX_READINGS);
    let battery_thinned = thin_evenly(&mut battery, MAX_READINGS);

    Ok(ChargeReadings {
        started_at,
        ended_at,
        power_source,
        power,
        battery,
        thinned: power_thinned || battery_thinned,
    })
}

async fn load_battery(
    pool: &PgPool,
    sql: &'static str,
    vehicle_id: Uuid,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
    session_id: Option<Uuid>,
) -> Result<Vec<BatteryReadingPoint>> {
    let mut query = sqlx::query_as::<_, (DateTime<Utc>, f64)>(sql)
        .bind(vehicle_id)
        .bind(from)
        .bind(to);
    if let Some(session_id) = session_id {
        query = query.bind(session_id);
    }
    Ok(query
        .fetch_all(pool)
        .await?
        .into_iter()
        .filter(|(_, soc)| soc.is_finite() && (0.0..=100.0).contains(soc))
        .map(|(ts, soc)| BatteryReadingPoint { ts, soc })
        .collect())
}

/// Keep at most `max` items spread evenly, always keeping the first and last.
/// Returns whether anything was removed.
pub fn thin_evenly<T: Clone>(items: &mut Vec<T>, max: usize) -> bool {
    if items.len() <= max || max < 2 {
        return false;
    }
    let last = items.len() - 1;
    let step = last as f64 / (max - 1) as f64;
    let kept = (0..max)
        .map(|index| items[((index as f64 * step).round() as usize).min(last)].clone())
        .collect();
    *items = kept;
    true
}

#[cfg(test)]
mod tests {
    use super::thin_evenly;

    #[test]
    fn thinning_keeps_both_ends_and_the_limit() {
        let mut items: Vec<usize> = (0..10_001).collect();
        assert!(thin_evenly(&mut items, 5_000));
        assert_eq!(items.len(), 5_000);
        assert_eq!(items.first(), Some(&0));
        assert_eq!(items.last(), Some(&10_000));
        assert!(items.windows(2).all(|pair| pair[0] < pair[1]));
    }

    #[test]
    fn short_series_are_left_alone() {
        let mut items = vec![1, 2, 3];
        assert!(!thin_evenly(&mut items, 5_000));
        assert_eq!(items, vec![1, 2, 3]);
    }
}
