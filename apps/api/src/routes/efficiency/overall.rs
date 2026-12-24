//! Overall efficiency: miles driven per kWh the battery gave up, parked use
//! included.
//!
//! This is a balance, not a sum of trip and parked estimates. The energy used
//! is what the battery held at the start of the range, plus what charging put
//! into it, less what it held at the end. Short trips and parked periods whose
//! own estimates are rough or rejected are therefore still counted.
//!
//! The balance only holds while driving is being recorded. When collection was
//! down, Rivian's history still supplies the charges but the trips are gone, so
//! a stretch the vehicle drove unrecorded is left out, energy and all.

use chrono::{DateTime, Duration, Utc};
use serde::Serialize;
use sqlx::PgPool;
use uuid::Uuid;

/// A battery level this old still describes the start of the range: a parked,
/// sleeping vehicle may report nothing for days.
const START_READING_LOOKBACK: Duration = Duration::days(7);
/// Below these, battery-level rounding and a single day's habits decide the
/// number more than the vehicle does, so none is shown.
const MIN_SPAN: Duration = Duration::hours(48);
const MIN_ENERGY_SHARE: f64 = 0.05;
const MIN_MILES: f64 = 1.0;
/// Readings further apart than this are checked for driving nobody recorded.
const GAP_HOURS: f64 = 1.0;
/// Odometer distance beyond the recorded trips that rounding cannot explain.
const UNRECORDED_MILES: f64 = 1.0;

#[derive(Debug, Clone, Copy, PartialEq, sqlx::FromRow)]
pub struct BatteryReading {
    pub ts: DateTime<Utc>,
    pub soc_pct: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, sqlx::FromRow)]
pub struct ChargeEnergy {
    pub started_at: DateTime<Utc>,
    pub ended_at: Option<DateTime<Utc>>,
    pub soc_start: Option<f64>,
    pub soc_end: Option<f64>,
    /// Rivian's energy into the battery, or the state-of-charge estimate.
    pub into_battery_kwh: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct OverallEfficiency {
    pub wh_per_mi: f64,
    pub energy_used_kwh: f64,
    pub miles: f64,
}

/// The part of a charge that happened between the two readings. A session that
/// crosses either edge counts only the share of its battery-level rise inside.
fn energy_between(
    charge: &ChargeEnergy,
    start: BatteryReading,
    end: BatteryReading,
    capacity_kwh: f64,
) -> f64 {
    let crosses_start = charge.started_at < start.ts;
    let crosses_end = charge.ended_at.is_none_or(|ended_at| ended_at > end.ts);
    if !crosses_start && !crosses_end {
        return charge.into_battery_kwh.unwrap_or(0.0).max(0.0);
    }
    let low = if crosses_start {
        Some(start.soc_pct)
    } else {
        charge.soc_start
    };
    let high = if crosses_end {
        Some(end.soc_pct)
    } else {
        charge.soc_end
    };
    let (Some(low), Some(high)) = (low, high) else {
        return 0.0;
    };
    let rise = (high - low).max(0.0);
    let whole = charge
        .soc_start
        .zip(charge.soc_end)
        .map(|(from, to)| to - from)
        .filter(|whole| *whole > 0.0);
    match (charge.into_battery_kwh, whole) {
        (Some(kwh), Some(whole)) => kwh.max(0.0) * (rise / whole).min(1.0),
        _ => rise / 100.0 * capacity_kwh,
    }
}

/// A stretch without readings in which the vehicle drove unrecorded.
#[derive(Debug, Clone, Copy, PartialEq, sqlx::FromRow)]
pub struct UnrecordedGap {
    pub before_ts: DateTime<Utc>,
    pub before_soc: f64,
    pub after_ts: DateTime<Utc>,
    pub after_soc: f64,
}

pub type Span = (BatteryReading, BatteryReading);

/// The range with the gaps, in time order, cut out of it.
pub fn recorded_spans(
    start: BatteryReading,
    end: BatteryReading,
    gaps: &[UnrecordedGap],
) -> Vec<Span> {
    let mut spans = Vec::with_capacity(gaps.len() + 1);
    let mut from = start;
    for gap in gaps {
        let before = BatteryReading {
            ts: gap.before_ts,
            soc_pct: gap.before_soc,
        };
        if before.ts > from.ts {
            spans.push((from, before));
        }
        from = BatteryReading {
            ts: gap.after_ts,
            soc_pct: gap.after_soc,
        };
    }
    if end.ts > from.ts {
        spans.push((from, end));
    }
    spans
}

/// `None` when the recorded part of the range is too short or too sparse to
/// mean anything.
pub fn overall_efficiency(
    spans: &[Span],
    capacity_kwh: f64,
    charges: &[ChargeEnergy],
    miles: f64,
) -> Option<OverallEfficiency> {
    let recorded = spans.iter().fold(Duration::zero(), |sum, (start, end)| {
        sum + (end.ts - start.ts)
    });
    if recorded < MIN_SPAN || capacity_kwh <= 0.0 || miles < MIN_MILES {
        return None;
    }
    let energy_used_kwh: f64 = spans
        .iter()
        .map(|&(start, end)| {
            let charged: f64 = charges
                .iter()
                .filter(|charge| {
                    charge.started_at < end.ts
                        && charge.ended_at.is_none_or(|ended_at| ended_at > start.ts)
                })
                .map(|charge| energy_between(charge, start, end, capacity_kwh))
                .sum();
            (start.soc_pct - end.soc_pct) / 100.0 * capacity_kwh + charged
        })
        .sum();
    // Negative or tiny use means a charge is missing from the record.
    if !energy_used_kwh.is_finite() || energy_used_kwh < capacity_kwh * MIN_ENERGY_SHARE {
        return None;
    }
    Some(OverallEfficiency {
        wh_per_mi: energy_used_kwh * 1000.0 / miles,
        energy_used_kwh,
        miles,
    })
}

/// Gaps between battery readings in which the odometer moved further than the
/// recorded trips. Without an odometer, a charge known only from Rivian's
/// history shows that nothing was being collected.
async fn load_unrecorded_gaps(
    pool: &PgPool,
    vehicle_id: Uuid,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
) -> Result<Vec<UnrecordedGap>, sqlx::Error> {
    sqlx::query_as(
        "WITH readings AS (
             SELECT ts AS before_ts, battery_level::float8 AS before_soc,
                    LEAD(ts) OVER (ORDER BY ts) AS after_ts,
                    LEAD(battery_level) OVER (ORDER BY ts)::float8 AS after_soc
             FROM timeseries.telemetry
             WHERE vehicle_id=$1 AND ts>=$2 AND ts<=$3 AND battery_level IS NOT NULL
         )
         SELECT before_ts, before_soc, after_ts, after_soc
         FROM readings
         LEFT JOIN LATERAL (
             SELECT ts, odometer_miles::float8 AS miles FROM timeseries.telemetry
             WHERE vehicle_id=$1 AND ts<=before_ts AND ts>=$2 AND odometer_miles IS NOT NULL
             ORDER BY ts DESC LIMIT 1) opened ON TRUE
         LEFT JOIN LATERAL (
             SELECT ts, odometer_miles::float8 AS miles FROM timeseries.telemetry
             WHERE vehicle_id=$1 AND ts>=after_ts AND ts<=$3 AND odometer_miles IS NOT NULL
             ORDER BY ts LIMIT 1) closed ON TRUE
         WHERE after_ts - before_ts > make_interval(secs => $4 * 3600)
           AND CASE WHEN opened.miles IS NOT NULL AND closed.miles IS NOT NULL
               THEN closed.miles - opened.miles - $5 > (
                   SELECT COALESCE(SUM(distance_miles), 0)::float8 FROM riviamigo.trips
                   WHERE vehicle_id=$1 AND started_at<closed.ts
                     AND COALESCE(ended_at, started_at)>opened.ts)
               ELSE EXISTS (
                   SELECT 1 FROM riviamigo.charge_sessions
                   WHERE vehicle_id=$1 AND started_at>=before_ts AND started_at<after_ts
                     AND soc_start IS NULL AND soc_end IS NULL)
               END
         ORDER BY before_ts",
    )
    .bind(vehicle_id)
    .bind(from)
    .bind(to)
    .bind(GAP_HOURS)
    .bind(UNRECORDED_MILES)
    .fetch_all(pool)
    .await
}

pub async fn load_overall_efficiency(
    pool: &PgPool,
    vehicle_id: Uuid,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
) -> Result<Option<OverallEfficiency>, sqlx::Error> {
    const READING: &str = "SELECT ts, battery_level::float8 AS soc_pct
         FROM timeseries.telemetry
         WHERE vehicle_id=$1 AND ts>=$2 AND ts<=$3 AND battery_level IS NOT NULL";
    let reading = |lower: DateTime<Utc>, upper: DateTime<Utc>, order: &'static str| async move {
        let sql = format!("{READING} ORDER BY ts {order} LIMIT 1");
        sqlx::query_as::<_, BatteryReading>(sqlx::AssertSqlSafe(sql.as_str()))
            .bind(vehicle_id)
            .bind(lower)
            .bind(upper)
            .fetch_optional(pool)
            .await
    };

    // The level the range opened with was reported before it. It is dated to
    // the range's start: nothing changed in between, or it would have reported.
    // A charge or trip recorded since then means collection was down, so that
    // reading is stale and the first one in the range opens it instead.
    let mut before = reading(from - START_READING_LOOKBACK, from, "DESC").await?;
    if let Some(last) = &before {
        let stale: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM riviamigo.charge_sessions
                            WHERE vehicle_id=$1 AND started_at>$2 AND started_at<$3)
                 OR EXISTS (SELECT 1 FROM riviamigo.trips
                            WHERE vehicle_id=$1 AND started_at>$2 AND started_at<$3)",
        )
        .bind(vehicle_id)
        .bind(last.ts)
        .bind(from)
        .fetch_one(pool)
        .await?;
        if stale {
            before = None;
        }
    }
    let first_reading = before.as_ref().map_or(from, |before| before.ts);
    let start = match before {
        Some(before) => Some(BatteryReading { ts: from, ..before }),
        None => reading(from, to, "ASC").await?,
    };
    let (Some(start), Some(end)) = (start, reading(from, to, "DESC").await?) else {
        return Ok(None);
    };
    let gaps = load_unrecorded_gaps(pool, vehicle_id, first_reading, end.ts).await?;
    let spans = recorded_spans(start, end, &gaps);

    let capacity_wh: Option<f64> = sqlx::query_scalar(
        "SELECT COALESCE(
            (SELECT battery_capacity_wh FROM timeseries.telemetry
             WHERE vehicle_id=$1 AND ts<=$2 AND battery_capacity_wh > 0
             ORDER BY ts DESC LIMIT 1),
            (SELECT battery_capacity_wh FROM riviamigo.vehicles WHERE id=$1))::float8",
    )
    .bind(vehicle_id)
    .bind(to)
    .fetch_one(pool)
    .await?;
    let Some(capacity_kwh) = capacity_wh.and_then(crate::routes::charging::normalize_capacity_kwh)
    else {
        return Ok(None);
    };

    let charges = sqlx::query_as::<_, ChargeEnergy>(
        "SELECT started_at, ended_at, soc_start::float8 AS soc_start, soc_end::float8 AS soc_end,
                COALESCE(energy_into_battery_kwh, energy_added_wh / 1000.0, kwh_added)::float8
                    AS into_battery_kwh
         FROM riviamigo.charge_sessions
         WHERE vehicle_id=$1 AND started_at<$3 AND (ended_at IS NULL OR ended_at>$2)",
    )
    .bind(vehicle_id)
    .bind(start.ts)
    .bind(end.ts)
    .fetch_all(pool)
    .await?;

    // The same trips as the Miles Driven card, where the energy is known too.
    let (starts, ends): (Vec<_>, Vec<_>) = spans.iter().map(|(from, to)| (from.ts, to.ts)).unzip();
    let miles: f64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(distance_miles), 0)::float8 FROM riviamigo.trips
         WHERE vehicle_id=$1 AND distance_miles > 0
           AND EXISTS (SELECT 1 FROM UNNEST($2::timestamptz[], $3::timestamptz[]) AS span(opens, closes)
                       WHERE started_at>=opens AND started_at<=closes)",
    )
    .bind(vehicle_id)
    .bind(starts)
    .bind(ends)
    .fetch_one(pool)
    .await?;

    Ok(overall_efficiency(&spans, capacity_kwh, &charges, miles))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn at(hours: i64) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 6, 1, 0, 0, 0).unwrap() + Duration::hours(hours)
    }
    fn level(hours: i64, soc_pct: f64) -> BatteryReading {
        BatteryReading {
            ts: at(hours),
            soc_pct,
        }
    }
    fn charge(from: i64, to: Option<i64>, soc: (f64, f64), kwh: Option<f64>) -> ChargeEnergy {
        ChargeEnergy {
            started_at: at(from),
            ended_at: to.map(at),
            soc_start: Some(soc.0),
            soc_end: Some(soc.1),
            into_battery_kwh: kwh,
        }
    }

    #[test]
    fn a_charge_during_the_range_does_not_distort_the_balance() {
        // 80% to 60% of 100 kWh, with 50 kWh charged in between: 70 kWh used.
        let result = overall_efficiency(
            &[(level(0, 80.0), level(168, 60.0))],
            100.0,
            &[charge(50, Some(55), (30.0, 80.0), Some(50.0))],
            100.0,
        )
        .unwrap();
        assert!((result.energy_used_kwh - 70.0).abs() < 1e-9);
        assert!((result.wh_per_mi - 700.0).abs() < 1e-9);
    }

    #[test]
    fn a_charge_across_an_edge_counts_only_the_part_inside() {
        let start = level(0, 50.0);
        let end = level(168, 60.0);
        // Started before the range at 30%, was at 50% when it opened: 3/5 inside.
        let opening = charge(-2, Some(3), (30.0, 80.0), Some(50.0));
        assert!((energy_between(&opening, start, end, 100.0) - 30.0).abs() < 1e-9);
        // Still charging at the end, from 40%, with no energy figure yet.
        let mut open = charge(165, None, (40.0, 0.0), None);
        open.soc_end = None;
        assert!((energy_between(&open, start, end, 100.0) - 20.0).abs() < 1e-9);
    }

    #[test]
    fn a_gap_with_unrecorded_driving_is_cut_out_with_its_charges() {
        let gap = |before: i64, after: i64| UnrecordedGap {
            before_ts: at(before),
            before_soc: 60.0,
            after_ts: at(after),
            after_soc: 90.0,
        };
        let spans = recorded_spans(level(0, 80.0), level(300, 50.0), &[gap(100, 200)]);
        assert_eq!(
            spans,
            [
                (level(0, 80.0), level(100, 60.0)),
                (level(200, 90.0), level(300, 50.0))
            ]
        );
        // 20 + 40 kWh; the 500 kWh charged on the unrecorded road trip is out.
        let mut away = charge(120, Some(180), (0.0, 0.0), Some(500.0));
        away.soc_start = None;
        away.soc_end = None;
        let result = overall_efficiency(&spans, 100.0, &[away], 120.0).unwrap();
        assert!((result.energy_used_kwh - 60.0).abs() < 1e-9);
        // A gap already open when the range starts moves the start behind it.
        assert_eq!(
            recorded_spans(level(0, 80.0), level(300, 50.0), &[gap(-5, 200)]),
            [(level(200, 90.0), level(300, 50.0))]
        );
    }

    #[test]
    fn short_sparse_or_contradictory_ranges_show_nothing() {
        let run = |hours, end_soc, miles| {
            overall_efficiency(
                &[(level(0, 80.0), level(hours, end_soc))],
                100.0,
                &[],
                miles,
            )
        };
        assert!(run(168, 60.0, 50.0).is_some());
        assert!(run(24, 60.0, 50.0).is_none(), "under two days");
        assert!(run(168, 77.0, 50.0).is_none(), "under 5% of the battery");
        assert!(run(168, 60.0, 0.0).is_none(), "nothing driven");
        assert!(run(168, 95.0, 50.0).is_none(), "an unrecorded charge");
    }
}
