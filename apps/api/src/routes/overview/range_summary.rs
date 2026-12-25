//! What the Overview's stat rows did over a date range (issue #285): drive
//! modes, altitude, cabin temperature, speed and software.
//!
//! Drive modes and speed come from completed trips, each counted whole in the
//! range it started in, like the trip list. Altitude and cabin temperature
//! have no usable rollup (`telemetry_1min` has no altitude, only averages for
//! the cabin, and is not refreshed for rows written more than seven days
//! late), so both come from one index scan of the vehicle's telemetry between
//! the range's bounds.

use std::str::FromStr;

use axum::{
    extract::{Path, Query, State},
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use uuid::Uuid;

use crate::{
    db::vehicles::require_vehicle_read_access,
    errors::AppError,
    middleware::auth::{require_vehicle_access, AppState, AuthUser},
    models::telemetry::DriveMode,
    routes::trips::resolve_time_bounds,
    services::admitted_read::AdmittedRead,
};

const DEFAULT_DAYS: i64 = 90;
const UNKNOWN_MODE: &str = "unknown";
/// The length of the periods the cabin average weighs equally. Matches the
/// `time_bucket` interval in [`TELEMETRY_SQL`].
const CABIN_PERIOD_MINUTES: i64 = 5;

/// Each 5-minute period with a cabin reading counts once, at its own average,
/// so a burst of samples weighs no more than a single one and a parked hour
/// with no readings weighs nothing. The limits on both readings are the ones
/// ingestion applies; the main Rivian feed's readings do not pass through
/// them.
const TELEMETRY_SQL: &str = "
    SELECT min(altitude_low) AS altitude_low, max(altitude_high) AS altitude_high,
           min(cabin_low) AS cabin_low, max(cabin_high) AS cabin_high,
           avg(cabin_avg) AS cabin_avg, count(cabin_avg) AS cabin_periods
    FROM (
        SELECT min(altitude_m) FILTER (WHERE altitude_m BETWEEN -1000 AND 20000) AS altitude_low,
               max(altitude_m) FILTER (WHERE altitude_m BETWEEN -1000 AND 20000) AS altitude_high,
               min(cabin_temp_c) FILTER (WHERE cabin_temp_c BETWEEN -80 AND 100) AS cabin_low,
               max(cabin_temp_c) FILTER (WHERE cabin_temp_c BETWEEN -80 AND 100) AS cabin_high,
               avg(cabin_temp_c) FILTER (WHERE cabin_temp_c BETWEEN -80 AND 100) AS cabin_avg
        FROM timeseries.telemetry
        WHERE vehicle_id = $1 AND ts >= $2 AND ts <= $3
          AND (altitude_m IS NOT NULL OR cabin_temp_c IS NOT NULL)
        GROUP BY time_bucket(INTERVAL '5 minutes', ts)
    ) periods";

#[derive(Deserialize)]
pub(super) struct RangeParams {
    from: Option<DateTime<Utc>>,
    to: Option<DateTime<Utc>>,
    lifetime: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DriveModeShare {
    /// A canonical mode (`all_purpose`, `sport`, ...), or `unknown` for trips
    /// saved without one.
    pub drive_mode: String,
    pub trip_count: i64,
    pub distance_miles: f64,
    /// Time from start to end of each trip, stops included.
    pub duration_seconds: i64,
    /// Share of the miles of every trip in the range, 0 to 100.
    pub distance_pct: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AltitudeRange {
    pub lowest_m: f64,
    pub highest_m: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CabinTemperature {
    pub lowest_c: f64,
    pub highest_c: f64,
    /// Average over the time the vehicle was reporting a cabin temperature.
    pub average_c: f64,
    /// That time, to the 5-minute period.
    pub covered_minutes: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DrivingSpeed {
    /// Null when no trip in the range has speed readings.
    pub top_mph: Option<f64>,
    /// Distance over driving time, stops included.
    pub average_mph: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, sqlx::FromRow)]
pub struct InstalledSoftware {
    pub version: String,
    /// Tells apart two builds shipped under one version number.
    pub git_hash: Option<String>,
    /// Null when only the version is known.
    pub installed_at: Option<DateTime<Utc>>,
    /// The first version on record: `installed_at` is when it was first seen,
    /// and it may have been installed earlier.
    pub first_recorded: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SoftwareSummary {
    /// What the vehicle runs now, whatever the range.
    pub current: Option<InstalledSoftware>,
    /// Other versions installed in the range, newest first.
    pub others: Vec<InstalledSoftware>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct OverviewRangeSummary {
    /// Most miles first, `unknown` last. Empty without trips.
    pub drive_modes: Vec<DriveModeShare>,
    pub altitude: Option<AltitudeRange>,
    pub cabin: Option<CabinTemperature>,
    pub speed: Option<DrivingSpeed>,
    pub software: SoftwareSummary,
}

#[derive(sqlx::FromRow)]
struct ModeRow {
    drive_mode: Option<String>,
    trip_count: i64,
    distance_miles: f64,
    duration_seconds: i64,
    top_mph: Option<f64>,
}

#[derive(sqlx::FromRow)]
struct TelemetryRow {
    altitude_low: Option<f64>,
    altitude_high: Option<f64>,
    cabin_low: Option<f64>,
    cabin_high: Option<f64>,
    cabin_avg: Option<f64>,
    cabin_periods: i64,
}

#[derive(sqlx::FromRow)]
struct SoftwareRow {
    #[sqlx(flatten)]
    software: InstalledSoftware,
    is_current: bool,
}

/// Older rows can hold Rivian's own names (`everyday`); a name this version
/// does not know is kept, so it is not mistaken for a missing one.
fn canonical_mode(raw: Option<&str>) -> String {
    let name = raw.unwrap_or_default().trim().to_lowercase();
    match DriveMode::from_str(&name) {
        Ok(DriveMode::Unknown) | Err(()) if name.is_empty() => UNKNOWN_MODE.into(),
        Ok(DriveMode::Unknown) | Err(()) => name,
        Ok(mode) => mode.as_str().into(),
    }
}

fn drive_mode_shares(rows: &[ModeRow]) -> Vec<DriveModeShare> {
    let total: f64 = rows.iter().map(|row| row.distance_miles).sum();
    let mut shares: Vec<DriveModeShare> = Vec::new();
    for row in rows {
        let drive_mode = canonical_mode(row.drive_mode.as_deref());
        let index = shares
            .iter()
            .position(|share| share.drive_mode == drive_mode)
            .unwrap_or_else(|| {
                shares.push(DriveModeShare {
                    drive_mode,
                    trip_count: 0,
                    distance_miles: 0.0,
                    duration_seconds: 0,
                    distance_pct: 0.0,
                });
                shares.len() - 1
            });
        let share = &mut shares[index];
        share.trip_count += row.trip_count;
        share.distance_miles += row.distance_miles;
        share.duration_seconds += row.duration_seconds;
    }
    for share in &mut shares {
        share.distance_pct = share.distance_miles / total * 100.0;
    }
    shares.sort_by(|a, b| {
        (a.drive_mode == UNKNOWN_MODE)
            .cmp(&(b.drive_mode == UNKNOWN_MODE))
            .then(b.distance_miles.total_cmp(&a.distance_miles))
            .then_with(|| a.drive_mode.cmp(&b.drive_mode))
    });
    shares
}

fn driving_speed(rows: &[ModeRow]) -> Option<DrivingSpeed> {
    let miles: f64 = rows.iter().map(|row| row.distance_miles).sum();
    let seconds: i64 = rows.iter().map(|row| row.duration_seconds).sum();
    let speed = DrivingSpeed {
        top_mph: rows
            .iter()
            .filter_map(|row| row.top_mph)
            .max_by(f64::total_cmp),
        average_mph: (seconds > 0).then(|| miles / (seconds as f64 / 3600.0)),
    };
    (speed.top_mph.is_some() || speed.average_mph.is_some()).then_some(speed)
}

pub async fn load_range_summary(
    conn: &mut PgConnection,
    vehicle_id: Uuid,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
) -> Result<OverviewRangeSummary, sqlx::Error> {
    // The same trips as the Total Distance metric. A trip saved without speed
    // readings stores a top speed of 0.
    let trips = sqlx::query_as::<_, ModeRow>(
        "SELECT drive_mode, count(*) AS trip_count,
                sum(distance_miles)::float8 AS distance_miles,
                sum(COALESCE(duration_seconds::float8,
                    EXTRACT(EPOCH FROM (ended_at - started_at))))::bigint AS duration_seconds,
                max(NULLIF(max_speed_mph, 0)) AS top_mph
         FROM riviamigo.trips
         WHERE vehicle_id = $1 AND started_at >= $2 AND started_at <= $3 AND distance_miles > 0
         GROUP BY drive_mode",
    )
    .bind(vehicle_id)
    .bind(from)
    .bind(to)
    .fetch_all(&mut *conn)
    .await?;

    let telemetry = sqlx::query_as::<_, TelemetryRow>(TELEMETRY_SQL)
        .bind(vehicle_id)
        .bind(from)
        .bind(to)
        .fetch_one(&mut *conn)
        .await?;

    let mut software = SoftwareSummary {
        current: None,
        others: Vec::new(),
    };
    let versions = sqlx::query_as::<_, SoftwareRow>(
        "SELECT sv.version, sv.git_hash, sv.installed_at, sv.observed_until IS NULL AS is_current,
                NOT EXISTS (SELECT 1 FROM riviamigo.software_versions earlier
                            WHERE earlier.vehicle_id = $1
                              AND earlier.installed_at < sv.installed_at) AS first_recorded
         FROM riviamigo.software_versions sv
         WHERE sv.vehicle_id = $1
           AND (sv.observed_until IS NULL OR (sv.installed_at >= $2 AND sv.installed_at <= $3))
         ORDER BY sv.installed_at DESC",
    )
    .bind(vehicle_id)
    .bind(from)
    .bind(to)
    .fetch_all(&mut *conn)
    .await?;
    for row in versions {
        if row.is_current {
            software.current = Some(row.software);
        } else {
            software.others.push(row.software);
        }
    }
    if software.current.is_none() {
        // As on the Health page: the last reported version, install time unknown.
        software.current = sqlx::query_as::<_, InstalledSoftware>(
            "SELECT ota_current_version AS version, ota_current_version_git_hash AS git_hash,
                    NULL::timestamptz AS installed_at, false AS first_recorded
             FROM riviamigo.vehicle_latest_status
             WHERE vehicle_id = $1 AND ota_current_version IS NOT NULL",
        )
        .bind(vehicle_id)
        .fetch_optional(&mut *conn)
        .await?;
    }

    Ok(OverviewRangeSummary {
        drive_modes: drive_mode_shares(&trips),
        altitude: telemetry.altitude_low.zip(telemetry.altitude_high).map(
            |(lowest_m, highest_m)| AltitudeRange {
                lowest_m,
                highest_m,
            },
        ),
        cabin: telemetry
            .cabin_low
            .zip(telemetry.cabin_high)
            .zip(telemetry.cabin_avg)
            .map(|((lowest_c, highest_c), average_c)| CabinTemperature {
                lowest_c,
                highest_c,
                average_c,
                covered_minutes: telemetry.cabin_periods * CABIN_PERIOD_MINUTES,
            }),
        speed: driving_speed(&trips),
        software,
    })
}

pub(super) async fn get_range_summary(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(vehicle_id): Path<Uuid>,
    Query(p): Query<RangeParams>,
) -> Result<Json<OverviewRangeSummary>, AppError> {
    require_vehicle_access(&auth, vehicle_id)?;
    require_vehicle_read_access(&state.pool, &auth, vehicle_id).await?;
    let (from, to) = resolve_time_bounds(p.from, p.to, p.lifetime.unwrap_or(false), DEFAULT_DAYS);

    // A range can cover years of telemetry: admitted, timed out and cancelled
    // like the metric reads.
    let seconds = state.config.security.metrics_timeout_seconds;
    let permit = state
        .resources
        .heavy(auth.user_id, &state.config.security)?;
    tokio::time::timeout(std::time::Duration::from_secs(seconds), async {
        let mut tx = AdmittedRead::begin(&state.pool, permit, seconds).await?;
        let summary = load_range_summary(&mut tx, vehicle_id, from, to).await?;
        tx.commit().await?;
        Ok(Json(summary))
    })
    .await
    .map_err(|_| AppError::DependencyUnavailable("Range summary deadline exceeded".into()))?
}

#[cfg(test)]
mod tests {
    use super::canonical_mode;

    #[test]
    fn drive_modes_use_one_name_each() {
        assert_eq!(canonical_mode(Some("everyday")), "all_purpose");
        assert_eq!(canonical_mode(Some("Sport")), "sport");
        assert_eq!(canonical_mode(Some("launch")), "launch");
        for missing in [None, Some(""), Some(" "), Some("unknown")] {
            assert_eq!(canonical_mode(missing), "unknown");
        }
    }
}
