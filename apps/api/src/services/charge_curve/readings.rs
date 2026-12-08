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
/// Long series are thinned in the database, so a session left open for days
/// never loads more than [`MAX_READINGS`] rows per series.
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

    // Each query selects `ts` and `value`, finite values only.
    let candidates: [(PowerReadingSource, &str); 4] = [
        (
            PowerReadingSource::ParallaxPower,
            r#"SELECT source_at AS ts, power_kw AS value
               FROM timeseries.parallax_charge_power_samples
               WHERE vehicle_id = $1 AND source_at BETWEEN $2 AND $3
                 AND power_kw NOT IN ('NaN', 'Infinity', '-Infinity')"#,
        ),
        (
            PowerReadingSource::ParallaxBreakdown,
            r#"SELECT source_at AS ts, power_kw AS value
               FROM timeseries.parallax_charge_breakdown_samples
               WHERE vehicle_id = $1 AND source_at BETWEEN $2 AND $3
                 AND power_kw NOT IN ('NaN', 'Infinity', '-Infinity')"#,
        ),
        (
            PowerReadingSource::Telemetry,
            r#"SELECT ts, abs(power_kw) AS value FROM timeseries.telemetry
               WHERE vehicle_id = $1 AND ts BETWEEN $2 AND $3
                 AND power_kw NOT IN ('NaN', 'Infinity', '-Infinity')"#,
        ),
        (
            PowerReadingSource::ChargeGraph,
            // A Parallax point wins a timestamp it shares with a Rivian point.
            r#"SELECT DISTINCT ON (ts) ts, power_kw AS value FROM (
                   SELECT source_at AS ts, power_kw, 2 AS precedence
                   FROM timeseries.parallax_charge_curve_points
                   WHERE vehicle_id = $1 AND charge_session_id = $4
                     AND power_kw NOT IN ('NaN', 'Infinity', '-Infinity')
                   UNION ALL
                   SELECT ts, power_kw, 1 AS precedence
                   FROM riviamigo.rivian_charge_curve_points
                   WHERE vehicle_id = $1 AND charge_session_id = $4
                     AND power_kw NOT IN ('NaN', 'Infinity', '-Infinity')
               ) graph
               WHERE ts BETWEEN $2 AND $3
               ORDER BY ts, precedence DESC"#,
        ),
    ];

    let mut power_source = None;
    let mut power = Series::default();
    for (source, sql) in candidates {
        let session = (source == PowerReadingSource::ChargeGraph).then_some(session_id);
        let series = load_series(pool, sql, vehicle_id, from, to, session).await?;
        if series.total >= MIN_SOURCE_READINGS {
            power_source = Some(source);
            power = series;
            break;
        }
    }

    // Battery level from telemetry. Parallax curve points round it to whole
    // percent and can run ahead of telemetry, so they fill in only when
    // telemetry has no battery level for the session. Non-positive readings
    // (Rivian wake-from-sleep 0% dropouts) are excluded so they do not plunge
    // the trace or stretch the battery axis to zero.
    let mut battery = load_series(
        pool,
        r#"SELECT ts, battery_level AS value FROM timeseries.telemetry
           WHERE vehicle_id = $1 AND ts BETWEEN $2 AND $3
             AND battery_level > 0 AND battery_level <= 100"#,
        vehicle_id,
        started_at,
        window_end,
        None,
    )
    .await?;
    if battery.total < 2 {
        battery = load_series(
            pool,
            r#"SELECT source_at AS ts, soc AS value FROM timeseries.parallax_charge_curve_points
               WHERE vehicle_id = $1 AND source_at BETWEEN $2 AND $3
                 AND charge_session_id = $4 AND soc > 0 AND soc <= 100"#,
            vehicle_id,
            started_at,
            window_end,
            Some(session_id),
        )
        .await?;
    }

    Ok(ChargeReadings {
        started_at,
        ended_at,
        power_source,
        thinned: power.thinned() || battery.thinned(),
        power: power
            .rows
            .into_iter()
            .map(|(ts, kw)| PowerReadingPoint { ts, kw })
            .collect(),
        battery: battery
            .rows
            .into_iter()
            .map(|(ts, soc)| BatteryReadingPoint { ts, soc })
            .collect(),
    })
}

/// A series as loaded: at most [`MAX_READINGS`] rows, and how many matched.
#[derive(Default)]
struct Series {
    rows: Vec<(DateTime<Utc>, f64)>,
    total: usize,
}

impl Series {
    fn thinned(&self) -> bool {
        self.total > self.rows.len()
    }
}

/// Run a readings query, which selects `ts` and `value`, and keep at most
/// [`MAX_READINGS`] rows spread evenly, always the first and the last. The
/// database picks the rows, so a long series is never loaded whole.
async fn load_series(
    pool: &PgPool,
    sql: &str,
    vehicle_id: Uuid,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
    session_id: Option<Uuid>,
) -> Result<Series> {
    let sql = thinned_sql(sql);
    let mut query = sqlx::query_as::<_, (DateTime<Utc>, f64, i64)>(sqlx::AssertSqlSafe(sql))
        .bind(vehicle_id)
        .bind(from)
        .bind(to);
    if let Some(session_id) = session_id {
        query = query.bind(session_id);
    }
    let rows = query.fetch_all(pool).await?;
    let total = rows
        .first()
        .map_or(0, |(_, _, total)| usize::try_from(*total).unwrap_or(0));
    Ok(Series {
        rows: rows.into_iter().map(|(ts, value, _)| (ts, value)).collect(),
        total,
    })
}

/// Wrap a readings query so it returns at most [`MAX_READINGS`] rows in time
/// order, each with the number of rows that matched. Of a longer series it
/// keeps the rows at evenly spaced positions, including the first and last.
/// Only the inner query and a constant are interpolated; values are bound.
fn thinned_sql(readings: &str) -> String {
    let max = MAX_READINGS;
    format!(
        r#"WITH readings AS ({readings}),
           numbered AS (
               SELECT ts, value,
                      row_number() OVER (ORDER BY ts) - 1 AS position,
                      count(*) OVER () AS total
               FROM readings
           ),
           kept AS (
               SELECT DISTINCT round(step * (total - 1)::float8 / ({max} - 1))::bigint AS position
               FROM (SELECT max(total) AS total FROM numbered) series,
                    generate_series(0, {max} - 1) AS step
               WHERE total > {max}
           )
           SELECT ts, value, total FROM numbered
           WHERE total <= {max} OR position IN (SELECT position FROM kept)
           ORDER BY ts"#
    )
}

#[cfg(test)]
mod tests {
    use super::{thinned_sql, MAX_READINGS};

    #[test]
    fn the_thinning_query_wraps_the_readings_and_caps_the_rows() {
        let sql = thinned_sql("SELECT ts, value FROM readings_table");
        assert!(sql.starts_with("WITH readings AS (SELECT ts, value FROM readings_table)"));
        assert!(sql.contains(&format!("WHERE total <= {MAX_READINGS} OR")));
        assert!(sql.contains(&format!("generate_series(0, {MAX_READINGS} - 1)")));
    }
}
