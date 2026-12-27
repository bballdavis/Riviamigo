//! What a trip was like beyond its telemetry: pack temperature, how long the
//! cold held the vehicle back, whether it was towing, who drove, and the
//! navigation plan it set out with.
//!
//! All of it is worked out from stored readings for the trip's time span, so
//! a trip can be settled again at any time (after a history rebuild, or when
//! a user drops their own correction) and comes out the same.

use chrono::{DateTime, Duration, Utc};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use crate::services::drive_state::Signal;

/// No leg that small is worth planning: less than this is what is left over at
/// the end of the last one, not a figure for the next.
pub(crate) const MIN_PLAN_ENERGY_KWH: f64 = 0.05;
/// A plan to another stop differs by more than this in distance: more than a
/// minute of driving could change it.
pub(crate) const PLAN_DISTANCE_JUMP_M: f64 = 3_000.0;
/// After setting off, the vehicle takes this long at most to work out the
/// energy for a leg planned while parked.
const PLAN_ENERGY_WAIT: Duration = Duration::minutes(10);

/// Someone who unlocked with another key and then picked their own profile
/// is still the driver.
const DRIVER_SETTLE: Duration = Duration::seconds(60);
/// A steady pack is stored every five minutes, so the reading before the trip still
/// describes its start.
const TEMPERATURE_LEAD: Duration = Duration::minutes(6);
/// A plan made this soon after leaving is still the one the trip set out with.
const PLAN_SETTLE: Duration = Duration::minutes(2);
/// A plan older than this at departure is left over from something else.
const PLAN_MAX_AGE: Duration = Duration::hours(1);
/// Share of the known time a trailer was connected for a trip to be towing.
const TOWING_SHARE: f64 = 0.5;

#[derive(Debug, sqlx::FromRow)]
struct TripSpan {
    vehicle_id: Uuid,
    started_at: DateTime<Utc>,
    ended_at: DateTime<Utc>,
    distance_miles: Option<f64>,
    end_odometer_mi: Option<f64>,
    soc_start: Option<f64>,
    soc_end: Option<f64>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
struct StateRow {
    signal: String,
    source: String,
    source_at: DateTime<Utc>,
    value: Option<String>,
}

/// What a signal was from `source_at` on; None while no feed could tell.
#[derive(Debug, Clone, PartialEq)]
struct StateChange {
    signal: String,
    source_at: DateTime<Utc>,
    value: Option<String>,
}

#[derive(Debug, sqlx::FromRow)]
struct TemperatureSample {
    source_at: DateTime<Utc>,
    cell_temp_avg_c: f64,
    cell_temp_min_c: f64,
    cell_temp_max_c: f64,
}

#[derive(Debug, Clone, PartialEq, sqlx::FromRow)]
struct PlanSample {
    source_at: DateTime<Utc>,
    active: bool,
    start_soc: Option<f64>,
    arrival_soc: Option<f64>,
    energy_kwh: Option<f64>,
    distance_m: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct PackTemperature {
    average_c: f64,
    min_c: f64,
    max_c: f64,
}

/// Settle again, once after startup, the trips saved with a leftover as their
/// planned energy. Settled, none of them matches any more.
pub fn start_leftover_plan_repair(pool: PgPool) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        match repair_leftover_plans(&pool).await {
            Ok(0) => {}
            Ok(trips) => tracing::info!(trips, "planned energy repaired on saved trips"),
            Err(error) => {
                tracing::warn!(error = %error, "planned energy on saved trips could not be repaired");
            }
        }
    })
}

async fn repair_leftover_plans(pool: &PgPool) -> Result<usize, sqlx::Error> {
    let trips: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM riviamigo.trips
         WHERE ended_at IS NOT NULL AND plan_energy_kwh < $1
         ORDER BY ended_at",
    )
    .bind(MIN_PLAN_ENERGY_KWH)
    .fetch_all(pool)
    .await?;
    let mut repaired = 0;
    for trip_id in trips {
        match settle(pool, trip_id).await {
            Ok(()) => repaired += 1,
            Err(error) if is_refused(&error) => {
                tracing::warn!(trip_id = %trip_id, error = %error, "trip drive data could not be worked out");
            }
            Err(error) => return Err(error),
        }
    }
    Ok(repaired)
}

/// Settle again the trips that ended at or after `since`, oldest first: a
/// report dated inside one has only now arrived, or the feed is back after a
/// silence. Stops once `budget` is spent, so a month of trips cannot hold up
/// the caller, and returns where to go on from.
pub async fn settle_ended_since(
    pool: &PgPool,
    vehicle_id: Uuid,
    since: DateTime<Utc>,
    budget: std::time::Duration,
) -> Result<Option<DateTime<Utc>>, sqlx::Error> {
    let started = std::time::Instant::now();
    // The start bound is what the index can use; no trip lasts two days.
    let trips: Vec<(Uuid, DateTime<Utc>)> = sqlx::query_as(
        "SELECT id, ended_at FROM riviamigo.trips
         WHERE vehicle_id = $1 AND started_at >= $2 - interval '2 days' AND ended_at >= $2
         ORDER BY ended_at",
    )
    .bind(vehicle_id)
    .bind(since)
    .fetch_all(pool)
    .await?;
    for (index, (trip_id, ended_at)) in trips.iter().enumerate() {
        // Always at least one, so every call gets further.
        if index > 0 && started.elapsed() >= budget {
            return Ok(Some(*ended_at));
        }
        match settle(pool, *trip_id).await {
            Ok(()) => {}
            // Its own figures are refused; the trips after it still can be.
            Err(error) if is_refused(&error) => {
                tracing::warn!(trip_id = %trip_id, error = %error, "trip drive data could not be worked out");
            }
            Err(error) => return Err(error),
        }
    }
    Ok(None)
}

/// The database would not take the values (SQLSTATE classes 22 and 23), so
/// another try cannot do better. A deadlock or a lost connection can.
fn is_refused(error: &sqlx::Error) -> bool {
    error
        .as_database_error()
        .and_then(|error| error.code())
        .is_some_and(|code| code.starts_with("22") || code.starts_with("23"))
}

/// Work out one trip's drive data and save it. A trailer or driver the user
/// set by hand is kept.
pub async fn settle(pool: &PgPool, trip_id: Uuid) -> Result<(), sqlx::Error> {
    // The row stays locked while its readings are read, so of two settlings
    // at once the later one always sees everything the earlier one did.
    let mut tx = pool.begin().await?;
    let Some(trip) = sqlx::query_as::<_, TripSpan>(
        "SELECT vehicle_id, started_at, ended_at, distance_miles::float8 AS distance_miles,
                end_odometer_mi::float8 AS end_odometer_mi, soc_start::float8 AS soc_start,
                soc_end::float8 AS soc_end
         FROM riviamigo.trips WHERE id = $1 AND ended_at IS NOT NULL FOR UPDATE",
    )
    .bind(trip_id)
    .fetch_optional(&mut *tx)
    .await?
    else {
        return Ok(());
    };

    let temperature = load_temperature(&mut tx, &trip).await?;
    let changes = load_state_changes(&mut tx, &trip).await?;
    let on_seconds = |signal| flag_seconds(&changes, signal, trip.started_at, trip.ended_at);
    let limited = |signal| on_seconds(signal).map(|(on, _)| on.round() as i32);
    let trailer = on_seconds(Signal::Trailer).map(|(on, known)| on / known >= TOWING_SHARE);
    let driver = driver_of(&changes, trip.started_at, trip.ended_at);
    let (plan, figure) = plan_of(&load_plans(&mut tx, &trip).await?, trip.started_at).unzip();
    let (driven_mi, used_kwh) = match &plan {
        Some(plan) => since_plan(&mut tx, &trip, plan.source_at).await?,
        None => (None, None),
    };
    let energy_kwh = match (&plan, figure.flatten()) {
        (Some(plan), Some(figure)) => {
            planned_kwh(&mut tx, &trip, plan.source_at, used_kwh, &figure).await?
        }
        _ => None,
    };

    sqlx::query(
        "UPDATE riviamigo.trips SET
             pack_temp_avg_c = $2, pack_temp_min_c = $3, pack_temp_max_c = $4,
             accel_limited_cold_seconds = $5, regen_limited_cold_seconds = $6,
             power_limited_cold_seconds = $7,
             trailer_connected = CASE WHEN trailer_source = 'manual' THEN trailer_connected ELSE $8 END,
             trailer_source = CASE WHEN trailer_source = 'manual' THEN 'manual'
                                   WHEN $8 IS NOT NULL THEN 'vehicle' END,
             driver_id = CASE WHEN driver_source = 'manual' THEN driver_id
                              ELSE (SELECT id FROM riviamigo.vehicle_drivers WHERE id = $9) END,
             driver_source = CASE WHEN driver_source = 'manual' THEN 'manual'
                                  WHEN $9 IS NOT NULL THEN 'vehicle' END,
             plan_at = $10, plan_start_soc = $11, plan_arrival_soc = $12, plan_energy_kwh = $13,
             plan_distance_mi = $14, plan_driven_mi = $15, plan_used_kwh = $16
         WHERE id = $1",
    )
    .bind(trip_id)
    .bind(temperature.map(|t| t.average_c))
    .bind(temperature.map(|t| t.min_c))
    .bind(temperature.map(|t| t.max_c))
    .bind(limited(Signal::AccelLimitedCold))
    .bind(limited(Signal::RegenLimitedCold))
    .bind(limited(Signal::PowerLimitedCold))
    .bind(trailer)
    .bind(driver)
    .bind(plan.as_ref().map(|plan| plan.source_at))
    .bind(plan.as_ref().and_then(|plan| plan.start_soc))
    .bind(plan.as_ref().and_then(|plan| plan.arrival_soc))
    .bind(energy_kwh)
    .bind(
        plan.as_ref()
            .and_then(|plan| plan.distance_m)
            .map(|meters| meters / 1_609.344),
    )
    .bind(driven_mi)
    .bind(used_kwh)
    .execute(&mut *tx)
    .await?;
    tx.commit().await
}

async fn load_temperature(
    db: &mut PgConnection,
    trip: &TripSpan,
) -> Result<Option<PackTemperature>, sqlx::Error> {
    let samples = sqlx::query_as::<_, TemperatureSample>(
        "SELECT source_at, cell_temp_avg_c, cell_temp_min_c, cell_temp_max_c
         FROM timeseries.parallax_battery_samples
         WHERE vehicle_id = $1 AND source_at >= $2 AND source_at <= $3
         ORDER BY source_at",
    )
    .bind(trip.vehicle_id)
    .bind(trip.started_at - TEMPERATURE_LEAD)
    .bind(trip.ended_at)
    .fetch_all(db)
    .await?;
    Ok(pack_temperature(&samples, trip.started_at, trip.ended_at))
}

/// Readings are stored as they change, so each one counts for as long as it
/// held rather than once.
fn pack_temperature(
    samples: &[TemperatureSample],
    from: DateTime<Utc>,
    to: DateTime<Utc>,
) -> Option<PackTemperature> {
    // Readings replaced before the trip began are not part of it.
    let first = samples
        .iter()
        .rposition(|sample| sample.source_at <= from)
        .unwrap_or(0);
    let samples = &samples[first..];
    let last = samples.last()?;
    let times: Vec<_> = samples.iter().map(|sample| sample.source_at).collect();
    let held = held_seconds(&times, from, to);
    let total: f64 = held.iter().sum();
    let average_c = if total > 0.0 {
        samples
            .iter()
            .zip(&held)
            .map(|(sample, seconds)| sample.cell_temp_avg_c * seconds)
            .sum::<f64>()
            / total
    } else {
        last.cell_temp_avg_c
    };
    Some(PackTemperature {
        average_c,
        min_c: samples
            .iter()
            .map(|sample| sample.cell_temp_min_c)
            .fold(f64::INFINITY, f64::min),
        max_c: samples
            .iter()
            .map(|sample| sample.cell_temp_max_c)
            .fold(f64::NEG_INFINITY, f64::max),
    })
}

/// How long each of a series of held values lasted inside a span.
fn held_seconds(times: &[DateTime<Utc>], from: DateTime<Utc>, to: DateTime<Utc>) -> Vec<f64> {
    times
        .iter()
        .enumerate()
        .map(|(index, at)| {
            let until = times.get(index + 1).copied().unwrap_or(to).min(to);
            ((until - (*at).max(from)).num_milliseconds() as f64 / 1_000.0).max(0.0)
        })
        .collect()
}

/// Every change during the trip, and the value each signal began it with.
///
/// A Parallax value counts only if the vehicle has been heard there since the
/// trip began: until then the feed may be down, and what it last said is not
/// certain. Once it is back, a row without a value marks the part it missed.
async fn load_state_changes(
    db: &mut PgConnection,
    trip: &TripSpan,
) -> Result<Vec<StateChange>, sqlx::Error> {
    let rows = sqlx::query_as::<_, StateRow>(
        "WITH known AS (
             SELECT signal, source, source_at, value FROM timeseries.vehicle_drive_state_changes
             WHERE vehicle_id = $1 AND source_at <= $3
               AND (source <> 'parallax' OR COALESCE(
                    (SELECT last_vehicle_reported_at >= $2
                     FROM riviamigo.parallax_collector_state WHERE vehicle_id = $1), true)))
         SELECT signal, source, source_at, value FROM (
             SELECT DISTINCT ON (signal, source) signal, source, source_at, value
             FROM known WHERE source_at <= $2
             ORDER BY signal, source, source_at DESC) opening
         UNION ALL
         SELECT signal, source, source_at, value FROM known WHERE source_at > $2
         ORDER BY source_at",
    )
    .bind(trip.vehicle_id)
    .bind(trip.started_at)
    .bind(trip.ended_at)
    .fetch_all(db)
    .await?;
    Ok(one_timeline(rows))
}

/// Both feeds as one line of events, oldest first. Whichever spoke last is
/// right, so a quiet feed cannot hold on to an old value against a live one;
/// one that went down leaves it to the other.
fn one_timeline(rows: Vec<StateRow>) -> Vec<StateChange> {
    let mut latest: Vec<StateRow> = Vec::new();
    rows.into_iter()
        .map(|row| {
            let (signal, source_at) = (row.signal.clone(), row.source_at);
            latest.retain(|held| held.signal != row.signal || held.source != row.source);
            // Kept in the order they spoke, so the last one with a value wins.
            latest.push(row);
            let value = latest
                .iter()
                .rev()
                .filter(|held| held.signal == signal)
                .find_map(|held| held.value.clone());
            StateChange {
                signal,
                source_at,
                value,
            }
        })
        .collect()
}

/// Seconds a flag was on, and seconds it was known at all. None when it was
/// not known for any of them.
fn flag_seconds(
    changes: &[StateChange],
    signal: Signal,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
) -> Option<(f64, f64)> {
    let rows: Vec<_> = changes
        .iter()
        .filter(|row| row.signal == signal.as_str())
        .collect();
    let times: Vec<_> = rows.iter().map(|row| row.source_at).collect();
    let (mut on, mut known) = (0.0, 0.0);
    for (row, seconds) in rows.iter().zip(held_seconds(&times, from, to)) {
        match row.value.as_deref() {
            Some("true") => {
                on += seconds;
                known += seconds;
            }
            Some(_) => known += seconds,
            None => {}
        }
    }
    (known > 0.0).then_some((on, known))
}

/// Who was driving once the trip had settled; None when nobody was signed in
/// or the vehicle has never said.
fn driver_of(changes: &[StateChange], from: DateTime<Utc>, to: DateTime<Utc>) -> Option<Uuid> {
    let settled = (from + DRIVER_SETTLE).min(to);
    changes
        .iter()
        .rfind(|row| row.signal == Signal::Driver.as_str() && row.source_at <= settled)
        .and_then(|row| Uuid::parse_str(row.value.as_deref()?).ok())
}

async fn load_plans(
    db: &mut PgConnection,
    trip: &TripSpan,
) -> Result<Vec<PlanSample>, sqlx::Error> {
    sqlx::query_as::<_, PlanSample>(
        "SELECT source_at, active, start_soc, arrival_soc, energy_kwh, distance_m
         FROM timeseries.parallax_trip_plan_samples
         WHERE vehicle_id = $1 AND source_at >= $2 AND source_at <= $3
         ORDER BY source_at",
    )
    .bind(trip.vehicle_id)
    .bind(trip.started_at - PLAN_MAX_AGE)
    .bind(trip.ended_at)
    .fetch_all(db)
    .await
}

/// The plan the trip set out with, else the first one made along the way.
/// Later ones are recomputed from the drive itself and would only ever agree.
///
/// Beside it, the sample to take its energy from: the plan itself, or, as a leg
/// planned while parked gets that figure only after leaving, a later one.
fn plan_of(
    plans: &[PlanSample],
    started_at: DateTime<Utc>,
) -> Option<(PlanSample, Option<PlanSample>)> {
    let settled = started_at + PLAN_SETTLE;
    let chosen = plans
        .iter()
        .rposition(|plan| plan.source_at <= settled)
        .filter(|&index| plans[index].active)
        .or_else(|| {
            plans
                .iter()
                .position(|plan| plan.active && plan.source_at > settled)
        })?;
    let plan = &plans[chosen];
    let figure = if planned_energy(plan).is_some() {
        Some(plan)
    } else {
        plans[chosen + 1..]
            .iter()
            .take_while(|later| {
                later.source_at <= started_at + PLAN_ENERGY_WAIT && same_stop(plan, later)
            })
            .find(|later| planned_energy(later).is_some())
    };
    // One made before leaving and only updated since counts from before, or the
    // first miles would be missing beside the whole leg's distance.
    let made_at = plans[..chosen]
        .iter()
        .rposition(|earlier| earlier.source_at <= started_at)
        .filter(|&before| {
            plan.source_at <= settled
                && plans[before..chosen]
                    .iter()
                    .all(|earlier| earlier.active && same_stop(earlier, plan))
        })
        .map_or(plan.source_at, |before| plans[before].source_at);
    let basis = PlanSample {
        source_at: made_at,
        ..plan.clone()
    };
    Some((basis, figure.cloned()))
}

/// Rows already stored hold leftovers too.
fn planned_energy(plan: &PlanSample) -> Option<f64> {
    plan.energy_kwh.filter(|kwh| *kwh >= MIN_PLAN_ENERGY_KWH)
}

fn same_stop(plan: &PlanSample, later: &PlanSample) -> bool {
    later.active
        && matches!(
            (plan.distance_m, later.distance_m),
            (Some(before), Some(now)) if (now - before).abs() <= PLAN_DISTANCE_JUMP_M
        )
}

/// The energy planned from `plan_at`: what `figure` says was left, plus what had
/// been used by then, where the battery level can tell.
async fn planned_kwh(
    db: &mut PgConnection,
    trip: &TripSpan,
    plan_at: DateTime<Utc>,
    used_kwh: Option<f64>,
    figure: &PlanSample,
) -> Result<Option<f64>, sqlx::Error> {
    let Some(left) = planned_energy(figure) else {
        return Ok(None);
    };
    if figure.source_at == plan_at {
        return Ok(Some(left));
    }
    let (_, used_after) = since_plan(db, trip, figure.source_at).await?;
    let used_before = used_kwh
        .zip(used_after)
        .map_or(0.0, |(all, after)| (all - after).max(0.0));
    Ok(Some(left + used_before))
}

/// Miles driven and energy used from the plan to the end of the trip.
async fn since_plan(
    db: &mut PgConnection,
    trip: &TripSpan,
    plan_at: DateTime<Utc>,
) -> Result<(Option<f64>, Option<f64>), sqlx::Error> {
    let (odometer, soc, capacity_wh): (Option<f64>, Option<f64>, Option<f64>) = sqlx::query_as(
        "SELECT
             (SELECT odometer_miles::float8 FROM timeseries.telemetry
              WHERE vehicle_id = $1 AND ts >= $2 AND ts <= $3 AND odometer_miles IS NOT NULL
              ORDER BY ts DESC LIMIT 1),
             (SELECT battery_level::float8 FROM timeseries.telemetry
              WHERE vehicle_id = $1 AND ts >= $2 AND ts <= $3 AND battery_level IS NOT NULL
              ORDER BY ts DESC LIMIT 1),
             COALESCE(
                 (SELECT battery_capacity_wh::float8 FROM timeseries.telemetry
                  WHERE vehicle_id = $1 AND ts <= $4 AND ts >= $4 - interval '30 days'
                    AND battery_capacity_wh > 0
                  ORDER BY ts DESC LIMIT 1),
                 (SELECT battery_capacity_wh::float8 FROM riviamigo.vehicles WHERE id = $1))",
    )
    .bind(trip.vehicle_id)
    .bind(trip.started_at)
    .bind(plan_at)
    .bind(trip.ended_at)
    .fetch_one(db)
    .await?;
    // Made before leaving: the whole trip counts.
    let whole_trip = plan_at <= trip.started_at;
    let driven = if whole_trip {
        trip.distance_miles
    } else {
        match (odometer, trip.end_odometer_mi) {
            (Some(at_plan), Some(end)) => Some(end - at_plan),
            // Too soon after leaving for a reading of its own.
            _ if plan_at <= trip.started_at + PLAN_SETTLE => trip.distance_miles,
            _ => None,
        }
    };
    // The level is reported only when it changes, so no reading before the
    // plan means it was still what the trip started with.
    let soc_at_plan = if whole_trip {
        trip.soc_start
    } else {
        soc.or(trip.soc_start)
    };
    let used = match (soc_at_plan, trip.soc_end, capacity_wh) {
        (Some(from), Some(to), Some(capacity)) => {
            crate::routes::charging::normalize_capacity_kwh(capacity)
                .map(|kwh| (from - to) / 100.0 * kwh)
        }
        _ => None,
    };
    Ok((driven.filter(|miles| *miles >= 0.0), used))
}

#[cfg(test)]
#[path = "trip_drive_data/tests.rs"]
mod tests;
