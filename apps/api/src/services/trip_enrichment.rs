use std::{future::Future, time::Duration};

use anyhow::Result;
use chrono::{DateTime, NaiveDate, Utc};
use reqwest::Client;
use serde::Serialize;
use sqlx::{FromRow, PgPool};
use tracing::{debug, error, info, trace, warn};
use uuid::Uuid;

use crate::{
    db::vehicles::get_vehicle_owner_id,
    services::{
        cost::recompute_charge_session_cost,
        geofences::match_geofence,
        maintenance_jobs::{self, JobOutcome, MaintenanceJobKind},
        nominatim,
    },
};

const ADDRESS_CACHE_RADIUS_METERS: f64 = 100.0;
const RECONCILIATION_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);
const RECONCILIATION_ADDRESS_BATCH_SIZE: i64 = 100;
const RECONCILIATION_COORDINATE_BATCH_SIZE: i64 = 500;
/// How soon after a boundary a later fix may still stand in for a missing one.
const TELEMETRY_FIX_AFTER_SECS: f64 = 600.0;

/// The earliest fix that still places a parked vehicle at `at`: it stays
/// where its last fix put it, for up to 12 hours.
pub fn parked_fix_floor(at: DateTime<Utc>) -> DateTime<Utc> {
    at - chrono::Duration::hours(12)
}

/// Recover enrichment skipped while a sanitized restore or provider outage left
/// completed trips without weather or address data. The existing provider
/// lanes still own outbound rate limiting. Each pass is recorded as an
/// automatic run of the "Location and weather catch-up" job on Settings > Jobs,
/// and is skipped while someone's Run now pass is still going.
pub fn start_reconciliation_worker(pool: PgPool) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        info!("location and weather catch-up worker started");
        loop {
            let outcome = maintenance_jobs::run_automatic(
                &pool,
                MaintenanceJobKind::LocationWeatherCatchUp,
                || run_catch_up_pass(&pool),
            )
            .await;
            match outcome {
                Some(Ok(outcome)) => info!(
                    processed = outcome.processed,
                    changed = outcome.changed,
                    failed = outcome.failed,
                    "location and weather catch-up complete"
                ),
                Some(Err(error)) => warn!(
                    error = ?error,
                    "location and weather catch-up failed, retrying next pass"
                ),
                None => {}
            }
            tokio::time::sleep(RECONCILIATION_INTERVAL).await;
        }
    })
}

/// One catch-up pass over every vehicle: coordinates, saved places, and
/// addresses for trips and charging sessions, then weather lookups for trips
/// without an outside temperature. The 6-hourly worker and the Jobs page's
/// Run now both use this.
pub async fn run_catch_up_pass(pool: &PgPool) -> Result<JobOutcome> {
    let client = Client::builder().timeout(Duration::from_secs(20)).build()?;
    let places = reconcile_locations(pool, &client).await;
    let addresses = backfill_trip_addresses(pool, &client, None).await;
    let weather = enqueue_trip_weather_enrichment(pool, None).await;
    let (trips, weather) = match (addresses, weather) {
        (Ok(trips), Ok(weather)) => (trips, weather),
        (addresses, weather) => {
            let errors: Vec<String> = [addresses.err(), weather.err()]
                .into_iter()
                .flatten()
                .map(|error| format!("{error:#}"))
                .collect();
            anyhow::bail!(errors.join("; "));
        }
    };
    Ok(catch_up_outcome(places, trips, weather))
}

/// What the coordinate and saved-place steps of a pass did.
#[derive(Debug, Default)]
struct LocationSteps {
    trip_places: BackfillStats,
    sessions: BackfillStats,
    /// Steps that stopped on an error, in the words the job result uses.
    failed_steps: Vec<&'static str>,
}

impl LocationSteps {
    fn finished(&mut self, step: &'static str, result: Result<BackfillStats>) -> BackfillStats {
        result.unwrap_or_else(|error| {
            warn!(step, error = ?error, "location catch-up step failed");
            self.failed_steps.push(step);
            BackfillStats::default()
        })
    }
}

fn catch_up_outcome(
    places: LocationSteps,
    trips: BackfillStats,
    weather: BackfillStats,
) -> JobOutcome {
    let LocationSteps {
        trip_places,
        sessions,
        failed_steps,
    } = places;
    let addresses_filled = trips.filled + sessions.filled - sessions.saved_places;
    let failed_rows = trip_places.failed + trips.failed + sessions.failed + weather.failed;
    let mut parts = vec![
        saved_place_matches(trip_places.saved_places, sessions.saved_places),
        format!(
            "{} filled",
            maintenance_jobs::count(addresses_filled, "address", "addresses")
        ),
        format!(
            "{} queued",
            maintenance_jobs::count(weather.filled, "weather lookup", "weather lookups")
        ),
    ];
    if failed_rows > 0 {
        parts.push(format!("{failed_rows} failed"));
    }
    if !failed_steps.is_empty() {
        parts.push(format!("couldn't finish {}", failed_steps.join(", ")));
    }
    JobOutcome {
        processed: trip_places.scanned + trips.scanned + sessions.scanned + weather.scanned,
        changed: trip_places.saved_places + trips.filled + sessions.filled + weather.filled,
        failed: failed_rows + failed_steps.len(),
        summary: parts.join(" · "),
    }
}

fn saved_place_matches(trips: usize, sessions: usize) -> String {
    let mut matched = Vec::new();
    if trips > 0 || sessions == 0 {
        matched.push(maintenance_jobs::count(trips, "trip", "trips"));
    }
    if sessions > 0 {
        matched.push(maintenance_jobs::count(
            sessions,
            "charging session",
            "charging sessions",
        ));
    }
    let places = if trips + sessions == 1 {
        "a saved place"
    } else {
        "saved places"
    };
    format!("{} matched to {places}", matched.join(" and "))
}

/// Fill missing coordinates, then saved-place matches, for trips and charge
/// sessions. A step that fails is logged and named in the result, so one bad
/// step cannot starve the others; the address pass that follows picks up any
/// trips still unresolved.
async fn reconcile_locations(pool: &PgPool, client: &Client) -> LocationSteps {
    let mut steps = LocationSteps::default();
    let result = backfill_trip_coordinates(pool, None).await;
    steps.finished("trip coordinates", result);
    let result = backfill_trip_geofence_matches(pool, None).await;
    steps.trip_places = steps.finished("trip saved places", result);
    let result = backfill_charge_session_coordinates(pool, None).await;
    steps.finished("charging session coordinates", result);
    let result = backfill_charge_session_locations(pool, client, None).await;
    steps.sessions = steps.finished("charging session places", result);
    steps
}

/// Step-boundary counts for one backfill pass. Per-row outcomes are logged
/// where they happen; this is the summary a diagnosis starts from.
fn log_backfill_step(step: &'static str, vehicle_id: Option<Uuid>, stats: BackfillStats) {
    debug!(
        step,
        vehicle_id = vehicle_id.map(|id| id.to_string()),
        scanned = stats.scanned,
        filled = stats.filled,
        saved_places = stats.saved_places,
        failed = stats.failed,
        skipped = stats.skipped,
        "catch-up step complete"
    );
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct BackfillStats {
    pub scanned: usize,
    pub filled: usize,
    pub failed: usize,
    pub skipped: usize,
    /// Of `filled`, the rows matched to a saved place.
    pub saved_places: usize,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TripEnrichmentReport {
    pub geofence_matches: BackfillStats,
    pub address_matches: BackfillStats,
    pub outside_temps: BackfillStats,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct MatchedLocation {
    pub geofence_id: Option<Uuid>,
    pub address_id: Option<Uuid>,
    pub is_home: Option<bool>,
}

impl MatchedLocation {
    pub const fn none() -> Self {
        Self {
            geofence_id: None,
            address_id: None,
            is_home: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, FromRow, PartialEq, Eq)]
pub struct TripEnrichmentDiagnosticsRow {
    pub vehicle_id: Uuid,
    pub trip_day: NaiveDate,
    pub total_trips: i64,
    pub missing_start_address_id: i64,
    pub missing_end_address_id: i64,
    pub missing_start_geofence_id: i64,
    pub missing_end_geofence_id: i64,
    pub missing_outside_temp_c: i64,
    pub missing_start_address_with_coordinates: i64,
    pub missing_end_address_with_coordinates: i64,
    pub start_address_cached_matches: i64,
    pub end_address_cached_matches: i64,
    pub missing_outside_temp_with_coordinates: i64,
    pub missing_outside_temp_unrecoverable_no_start_coordinates: i64,
}

#[derive(Debug, FromRow)]
struct TripLocationRow {
    id: Uuid,
    vehicle_id: Uuid,
    start_geofence_id: Option<Uuid>,
    end_geofence_id: Option<Uuid>,
    start_lat: Option<f64>,
    start_lng: Option<f64>,
    end_lat: Option<f64>,
    end_lng: Option<f64>,
}

#[derive(Debug, FromRow)]
struct TripAddressRow {
    id: Uuid,
    vehicle_id: Uuid,
    started_at: DateTime<Utc>,
    start_lat: Option<f64>,
    start_lng: Option<f64>,
    start_address_id: Option<Uuid>,
    end_lat: Option<f64>,
    end_lng: Option<f64>,
    end_address_id: Option<Uuid>,
}

#[derive(Debug, FromRow)]
struct TripBoundaryRow {
    id: Uuid,
    vehicle_id: Uuid,
    started_at: DateTime<Utc>,
    ended_at: DateTime<Utc>,
    start_lat: Option<f64>,
    start_lng: Option<f64>,
    end_lat: Option<f64>,
    end_lng: Option<f64>,
}

#[derive(Debug, FromRow)]
struct ChargeSessionLocationRow {
    id: Uuid,
    vehicle_id: Uuid,
    location_lat: Option<f64>,
    location_lng: Option<f64>,
}

pub async fn enrich_trip_history_for_vehicle(
    pool: &PgPool,
    client: &Client,
    vehicle_id: Uuid,
) -> Result<TripEnrichmentReport> {
    let geofence_matches = backfill_trip_geofence_matches(pool, Some(vehicle_id)).await?;
    let address_matches = backfill_trip_addresses(pool, client, Some(vehicle_id)).await?;
    let outside_temps = enqueue_trip_weather_enrichment(pool, Some(vehicle_id)).await?;

    Ok(TripEnrichmentReport {
        geofence_matches,
        address_matches,
        outside_temps,
    })
}

pub async fn enrich_trip_history_for_vehicle_with_lookup<F, Fut>(
    pool: &PgPool,
    client: &Client,
    vehicle_id: Uuid,
    lookup: F,
) -> Result<TripEnrichmentReport>
where
    F: FnMut(f64, f64, DateTime<Utc>) -> Fut,
    Fut: Future<Output = Option<f64>>,
{
    let geofence_matches = backfill_trip_geofence_matches(pool, Some(vehicle_id)).await?;
    let address_matches = backfill_trip_addresses(pool, client, Some(vehicle_id)).await?;
    let outside_temps =
        backfill_trip_outside_temps_with_lookup(pool, Some(vehicle_id), lookup, None).await?;

    Ok(TripEnrichmentReport {
        geofence_matches,
        address_matches,
        outside_temps,
    })
}

pub async fn report_trip_enrichment_gaps(
    pool: &PgPool,
    vehicle_id: Option<Uuid>,
) -> Result<Vec<TripEnrichmentDiagnosticsRow>> {
    let rows = sqlx::query_as::<_, TripEnrichmentDiagnosticsRow>(
        r#"SELECT
               t.vehicle_id,
               (t.started_at AT TIME ZONE 'UTC')::date AS trip_day,
               COUNT(*)::int8 AS total_trips,
               COUNT(*) FILTER (WHERE t.start_address_id IS NULL)::int8 AS missing_start_address_id,
               COUNT(*) FILTER (WHERE t.end_address_id IS NULL)::int8 AS missing_end_address_id,
               COUNT(*) FILTER (WHERE t.start_geofence_id IS NULL)::int8 AS missing_start_geofence_id,
               COUNT(*) FILTER (WHERE t.end_geofence_id IS NULL)::int8 AS missing_end_geofence_id,
               COUNT(*) FILTER (WHERE t.outside_temp_c IS NULL)::int8 AS missing_outside_temp_c,
               COUNT(*) FILTER (
                   WHERE t.start_address_id IS NULL
                     AND t.start_lat IS NOT NULL
                     AND t.start_lng IS NOT NULL
                     AND NOT (t.start_lat = 0 AND t.start_lng = 0)
               )::int8 AS missing_start_address_with_coordinates,
               COUNT(*) FILTER (
                   WHERE t.end_address_id IS NULL
                     AND t.end_lat IS NOT NULL
                     AND t.end_lng IS NOT NULL
                     AND NOT (t.end_lat = 0 AND t.end_lng = 0)
               )::int8 AS missing_end_address_with_coordinates,
               COUNT(*) FILTER (
                   WHERE t.start_address_id IS NULL
                     AND t.start_lat IS NOT NULL
                     AND t.start_lng IS NOT NULL
                     AND NOT (t.start_lat = 0 AND t.start_lng = 0)
                     AND EXISTS (
                         SELECT 1
                         FROM riviamigo.addresses a
                         WHERE earth_distance(
                                   ll_to_earth(a.latitude, a.longitude),
                                   ll_to_earth(t.start_lat, t.start_lng)
                               ) < $2
                     )
               )::int8 AS start_address_cached_matches,
               COUNT(*) FILTER (
                   WHERE t.end_address_id IS NULL
                     AND t.end_lat IS NOT NULL
                     AND t.end_lng IS NOT NULL
                     AND NOT (t.end_lat = 0 AND t.end_lng = 0)
                     AND EXISTS (
                         SELECT 1
                         FROM riviamigo.addresses a
                         WHERE earth_distance(
                                   ll_to_earth(a.latitude, a.longitude),
                                   ll_to_earth(t.end_lat, t.end_lng)
                               ) < $2
                     )
               )::int8 AS end_address_cached_matches,
               COUNT(*) FILTER (
                   WHERE t.outside_temp_c IS NULL
                     AND t.start_lat IS NOT NULL
                     AND t.start_lng IS NOT NULL
                     AND NOT (t.start_lat = 0 AND t.start_lng = 0)
               )::int8 AS missing_outside_temp_with_coordinates,
               COUNT(*) FILTER (
                   WHERE t.outside_temp_c IS NULL
                     AND (
                         t.start_lat IS NULL
                         OR t.start_lng IS NULL
                         OR (t.start_lat = 0 AND t.start_lng = 0)
                     )
               )::int8 AS missing_outside_temp_unrecoverable_no_start_coordinates
           FROM riviamigo.trips t
           WHERE ($1::uuid IS NULL OR t.vehicle_id = $1)
           GROUP BY t.vehicle_id, trip_day
           ORDER BY trip_day DESC, t.vehicle_id"#,
    )
    .bind(vehicle_id)
    .bind(ADDRESS_CACHE_RADIUS_METERS)
    .fetch_all(pool)
    .await?;

    Ok(rows)
}

pub async fn match_geofence_location(
    pool: &PgPool,
    user_id: Uuid,
    lat: f64,
    lon: f64,
) -> Result<MatchedLocation> {
    let matched = match_geofence(pool, user_id, lat, lon).await?;

    Ok(match matched {
        Some(geofence) => MatchedLocation {
            geofence_id: Some(geofence.id),
            address_id: geofence.address_id,
            is_home: Some(geofence.is_home),
        },
        None => MatchedLocation::none(),
    })
}

pub async fn resolve_trip_location(
    pool: &PgPool,
    client: &Client,
    user_id: Uuid,
    lat: f64,
    lon: f64,
) -> Result<MatchedLocation> {
    let geofence_match = match_geofence_location(pool, user_id, lat, lon).await?;
    if geofence_match.geofence_id.is_some() || geofence_match.address_id.is_some() {
        return Ok(geofence_match);
    }

    Ok(MatchedLocation {
        address_id: resolve_address_id(pool, client, lat, lon).await,
        ..MatchedLocation::none()
    })
}

pub async fn resolve_address_id(
    pool: &PgPool,
    client: &Client,
    lat: f64,
    lon: f64,
) -> Option<Uuid> {
    if !has_usable_coordinate_pair(Some(lat), Some(lon)) {
        return None;
    }

    if let Some(id) = find_cached_address_id(pool, lat, lon).await {
        debug!(address_id = %id, "address cache hit");
        return Some(id);
    }

    debug!("address cache miss, reverse geocoding");
    reverse_geocode_and_store(pool, client, lat, lon).await
}

pub async fn backfill_trip_geofence_matches(
    pool: &PgPool,
    vehicle_id: Option<Uuid>,
) -> Result<BackfillStats> {
    let trips = sqlx::query_as::<_, TripLocationRow>(
        r#"SELECT id, vehicle_id, start_geofence_id, end_geofence_id,
                  start_lat, start_lng, end_lat, end_lng
           FROM riviamigo.trips
           WHERE ($1::uuid IS NULL OR vehicle_id = $1)
             AND (
               (start_geofence_id IS NULL AND start_lat IS NOT NULL AND start_lng IS NOT NULL AND NOT (start_lat = 0 AND start_lng = 0))
               OR
               (end_geofence_id IS NULL AND end_lat IS NOT NULL AND end_lng IS NOT NULL AND NOT (end_lat = 0 AND end_lng = 0))
             )"#,
    )
    .bind(vehicle_id)
    .fetch_all(pool)
    .await?;

    let mut stats = BackfillStats {
        scanned: trips.len(),
        ..BackfillStats::default()
    };

    for trip in &trips {
        let owner_id = match get_vehicle_owner_id(pool, trip.vehicle_id).await {
            Ok(Some(user_id)) => user_id,
            Ok(None) => {
                debug!(trip_id = %trip.id, reason = "owner_missing", "trip geofence match skipped");
                stats.failed += 1;
                continue;
            }
            Err(err) => {
                warn!(trip_id = %trip.id, error = %err, "trip owner lookup failed, geofence match skipped");
                stats.failed += 1;
                continue;
            }
        };

        let start_match = if has_usable_coordinate_pair(trip.start_lat, trip.start_lng) {
            match_geofence_location(
                pool,
                owner_id,
                trip.start_lat.expect("checked"),
                trip.start_lng.expect("checked"),
            )
            .await?
        } else {
            MatchedLocation::none()
        };

        let end_match = if has_usable_coordinate_pair(trip.end_lat, trip.end_lng) {
            match_geofence_location(
                pool,
                owner_id,
                trip.end_lat.expect("checked"),
                trip.end_lng.expect("checked"),
            )
            .await?
        } else {
            MatchedLocation::none()
        };

        // An end that already has a place is looked up again but is not news,
        // or every pass would report the same trip as matched.
        let newly_matched = (trip.start_geofence_id.is_none() && start_match.geofence_id.is_some())
            || (trip.end_geofence_id.is_none() && end_match.geofence_id.is_some());

        if start_match.geofence_id.is_none() && end_match.geofence_id.is_none() {
            stats.skipped += 1;
            continue;
        }

        if let Err(err) = sqlx::query(
            r#"UPDATE riviamigo.trips
               SET start_geofence_id = COALESCE(start_geofence_id, $2),
                   end_geofence_id   = COALESCE(end_geofence_id,   $3),
                   start_address_id  = COALESCE(start_address_id,  $4),
                   end_address_id    = COALESCE(end_address_id,    $5)
               WHERE id = $1"#,
        )
        .bind(trip.id)
        .bind(start_match.geofence_id)
        .bind(end_match.geofence_id)
        .bind(start_match.address_id)
        .bind(end_match.address_id)
        .execute(pool)
        .await
        {
            warn!(trip_id = %trip.id, error = %err, "trip geofence update failed");
            stats.failed += 1;
            continue;
        }

        upsert_trip_user_annotation(
            pool,
            trip.id,
            owner_id,
            start_match.geofence_id,
            end_match.geofence_id,
            start_match.address_id,
            end_match.address_id,
        )
        .await?;

        if newly_matched {
            stats.filled += 1;
            stats.saved_places += 1;
        } else {
            stats.skipped += 1;
        }
    }

    log_backfill_step("trip geofences", vehicle_id, stats);
    Ok(stats)
}

pub async fn backfill_charge_session_geofence_matches(
    pool: &PgPool,
    vehicle_id: Option<Uuid>,
) -> Result<BackfillStats> {
    let sessions = sqlx::query_as::<_, ChargeSessionLocationRow>(
        r#"SELECT id, vehicle_id, location_lat, location_lng
           FROM riviamigo.charge_sessions
           WHERE ($1::uuid IS NULL OR vehicle_id = $1)
             AND geofence_id IS NULL
             AND location_lat IS NOT NULL
             AND location_lng IS NOT NULL
             AND NOT (location_lat = 0 AND location_lng = 0)"#,
    )
    .bind(vehicle_id)
    .fetch_all(pool)
    .await?;

    let mut stats = BackfillStats {
        scanned: sessions.len(),
        ..BackfillStats::default()
    };

    for session in &sessions {
        let owner_id = match get_vehicle_owner_id(pool, session.vehicle_id).await {
            Ok(Some(user_id)) => user_id,
            Ok(None) => {
                debug!(session_id = %session.id, reason = "owner_missing", "charge session geofence match skipped");
                stats.failed += 1;
                continue;
            }
            Err(err) => {
                warn!(session_id = %session.id, error = %err, "charge session owner lookup failed, geofence match skipped");
                stats.failed += 1;
                continue;
            }
        };

        let matched = match_geofence_location(
            pool,
            owner_id,
            session.location_lat.expect("checked"),
            session.location_lng.expect("checked"),
        )
        .await?;

        let Some(geofence_id) = matched.geofence_id else {
            stats.skipped += 1;
            continue;
        };

        if let Err(err) = sqlx::query(
            r#"UPDATE riviamigo.charge_sessions
               SET geofence_id = COALESCE(geofence_id, $2),
                   address_id  = COALESCE(address_id,  $3),
                   is_home     = COALESCE(is_home,     $4)
               WHERE id = $1"#,
        )
        .bind(session.id)
        .bind(geofence_id)
        .bind(matched.address_id)
        .bind(matched.is_home)
        .execute(pool)
        .await
        {
            warn!(session_id = %session.id, error = %err, "charge session geofence update failed");
            stats.failed += 1;
            continue;
        }

        upsert_charge_session_user_annotation(
            pool,
            session.id,
            owner_id,
            Some(geofence_id),
            matched.address_id,
            matched.is_home,
        )
        .await?;

        stats.filled += 1;
        stats.saved_places += 1;
    }

    log_backfill_step("charge session geofences", vehicle_id, stats);
    Ok(stats)
}

pub async fn backfill_trip_addresses(
    pool: &PgPool,
    client: &Client,
    vehicle_id: Option<Uuid>,
) -> Result<BackfillStats> {
    let trips = sqlx::query_as::<_, TripAddressRow>(
        r#"SELECT id, vehicle_id, started_at, start_lat, start_lng, start_address_id, end_lat, end_lng, end_address_id
           FROM riviamigo.trips
           WHERE ($1::uuid IS NULL OR vehicle_id = $1)
             AND (
               (start_address_id IS NULL AND start_lat IS NOT NULL AND start_lng IS NOT NULL AND NOT (start_lat = 0 AND start_lng = 0))
               OR
               (end_address_id IS NULL AND end_lat IS NOT NULL AND end_lng IS NOT NULL AND NOT (end_lat = 0 AND end_lng = 0))
             )
           ORDER BY started_at DESC
           LIMIT $2"#,
    )
    .bind(vehicle_id)
    .bind(RECONCILIATION_ADDRESS_BATCH_SIZE)
    .fetch_all(pool)
    .await?;

    let mut stats = BackfillStats {
        scanned: trips.len(),
        ..BackfillStats::default()
    };

    for trip in &trips {
        let owner_id = get_vehicle_owner_id(pool, trip.vehicle_id).await?;
        let mut start_addr = trip.start_address_id;
        let mut end_addr = trip.end_address_id;
        let mut filled_any = false;
        let mut failed_any = false;

        if trip.start_address_id.is_none()
            && has_usable_coordinate_pair(trip.start_lat, trip.start_lng)
        {
            start_addr = resolve_address_id(
                pool,
                client,
                trip.start_lat.expect("checked"),
                trip.start_lng.expect("checked"),
            )
            .await;
            if start_addr.is_some() {
                filled_any = true;
            } else {
                debug!(trip_id = %trip.id, "trip start address unresolved");
                failed_any = true;
            }
        }

        if trip.end_address_id.is_none() && has_usable_coordinate_pair(trip.end_lat, trip.end_lng) {
            end_addr = resolve_address_id(
                pool,
                client,
                trip.end_lat.expect("checked"),
                trip.end_lng.expect("checked"),
            )
            .await;
            if end_addr.is_some() {
                filled_any = true;
            } else {
                debug!(trip_id = %trip.id, "trip end address unresolved");
                failed_any = true;
            }
        }

        if !filled_any {
            if failed_any {
                stats.failed += 1;
            } else {
                stats.skipped += 1;
            }
            continue;
        }

        if let Err(err) = sqlx::query(
            r#"UPDATE riviamigo.trips
               SET start_address_id = COALESCE($2, start_address_id),
                   end_address_id   = COALESCE($3, end_address_id)
               WHERE id = $1"#,
        )
        .bind(trip.id)
        .bind(start_addr)
        .bind(end_addr)
        .execute(pool)
        .await
        {
            warn!(trip_id = %trip.id, error = %err, "trip address update failed");
            stats.failed += 1;
            continue;
        }

        if let Some(user_id) = owner_id {
            upsert_trip_user_annotation(pool, trip.id, user_id, None, None, start_addr, end_addr)
                .await?;
        }

        stats.filled += 1;
        if failed_any {
            stats.failed += 1;
        }
    }

    log_backfill_step("trip addresses", vehicle_id, stats);
    Ok(stats)
}

/// Where the vehicle was at `at`: its latest usable GPS fix at or before `at`
/// and no earlier than `not_before`, since a parked vehicle makes no new fixes;
/// failing that, its first fix within 10 minutes after `at`. Charging frames
/// usually carry no GPS, so a session that opens without coordinates borrows
/// the fix the vehicle last reported.
pub async fn nearest_telemetry_fix(
    pool: &PgPool,
    vehicle_id: Uuid,
    at: DateTime<Utc>,
    not_before: DateTime<Utc>,
) -> Result<Option<(f64, f64)>> {
    macro_rules! fix_sql {
        ($window:literal) => {
            concat!(
                "SELECT latitude, longitude FROM timeseries.telemetry
                 WHERE vehicle_id = $1 AND import_id IS NULL
                   AND latitude IS NOT NULL AND longitude IS NOT NULL
                   AND NOT (latitude = 0 AND longitude = 0) ",
                $window
            )
        };
    }
    let before = sqlx::query_as::<_, (f64, f64)>(fix_sql!(
        "AND ts <= $2 AND ts >= $3 ORDER BY ts DESC LIMIT 1"
    ))
    .bind(vehicle_id)
    .bind(at)
    .bind(not_before)
    .fetch_optional(pool)
    .await?;
    if before.is_some() {
        return Ok(before);
    }
    Ok(sqlx::query_as::<_, (f64, f64)>(fix_sql!(
        "AND ts > $2 AND ts <= $2 + make_interval(secs => $3) ORDER BY ts ASC LIMIT 1"
    ))
    .bind(vehicle_id)
    .bind(at)
    .bind(TELEMETRY_FIX_AFTER_SECS)
    .fetch_optional(pool)
    .await?)
}

/// Recover trip start/end coordinates that were never recorded from the
/// telemetry fixes around the trip boundaries.
pub async fn backfill_trip_coordinates(
    pool: &PgPool,
    vehicle_id: Option<Uuid>,
) -> Result<BackfillStats> {
    let trips = sqlx::query_as::<_, TripBoundaryRow>(
        r#"SELECT id, vehicle_id, started_at, ended_at, start_lat, start_lng, end_lat, end_lng
           FROM riviamigo.trips
           WHERE ($1::uuid IS NULL OR vehicle_id = $1)
             AND (start_lat IS NULL OR start_lng IS NULL OR end_lat IS NULL OR end_lng IS NULL)
           ORDER BY started_at DESC
           LIMIT $2"#,
    )
    .bind(vehicle_id)
    .bind(RECONCILIATION_COORDINATE_BATCH_SIZE)
    .fetch_all(pool)
    .await?;

    let mut stats = BackfillStats {
        scanned: trips.len(),
        ..BackfillStats::default()
    };

    for trip in &trips {
        let start = if trip.start_lat.is_none() || trip.start_lng.is_none() {
            nearest_telemetry_fix(
                pool,
                trip.vehicle_id,
                trip.started_at,
                parked_fix_floor(trip.started_at),
            )
            .await?
        } else {
            None
        };
        let end = if trip.end_lat.is_none() || trip.end_lng.is_none() {
            // A trip that stored no fixes must not end where the car was parked before it.
            nearest_telemetry_fix(pool, trip.vehicle_id, trip.ended_at, trip.started_at).await?
        } else {
            None
        };

        if start.is_none() && end.is_none() {
            stats.skipped += 1;
            continue;
        }

        sqlx::query(
            r#"UPDATE riviamigo.trips
               SET start_lat = CASE WHEN start_lat IS NULL OR start_lng IS NULL THEN COALESCE($2, start_lat) ELSE start_lat END,
                   start_lng = CASE WHEN start_lat IS NULL OR start_lng IS NULL THEN COALESCE($3, start_lng) ELSE start_lng END,
                   end_lat   = CASE WHEN end_lat IS NULL OR end_lng IS NULL THEN COALESCE($4, end_lat) ELSE end_lat END,
                   end_lng   = CASE WHEN end_lat IS NULL OR end_lng IS NULL THEN COALESCE($5, end_lng) ELSE end_lng END
               WHERE id = $1"#,
        )
        .bind(trip.id)
        .bind(start.map(|(lat, _)| lat))
        .bind(start.map(|(_, lng)| lng))
        .bind(end.map(|(lat, _)| lat))
        .bind(end.map(|(_, lng)| lng))
        .execute(pool)
        .await?;
        stats.filled += 1;
    }

    log_backfill_step("trip coordinates", vehicle_id, stats);
    Ok(stats)
}

/// Give automatic-location charge sessions without coordinates the telemetry
/// fix recorded around their start.
pub async fn backfill_charge_session_coordinates(
    pool: &PgPool,
    vehicle_id: Option<Uuid>,
) -> Result<BackfillStats> {
    let sessions = sqlx::query_as::<_, (Uuid, Uuid, DateTime<Utc>)>(
        r#"SELECT id, vehicle_id, started_at
           FROM riviamigo.charge_sessions
           WHERE ($1::uuid IS NULL OR vehicle_id = $1)
             AND location_override_mode = 'automatic'
             AND (location_lat IS NULL OR location_lng IS NULL)
           ORDER BY started_at DESC
           LIMIT $2"#,
    )
    .bind(vehicle_id)
    .bind(RECONCILIATION_COORDINATE_BATCH_SIZE)
    .fetch_all(pool)
    .await?;

    let mut stats = BackfillStats {
        scanned: sessions.len(),
        ..BackfillStats::default()
    };

    for (session_id, session_vehicle_id, started_at) in sessions {
        let Some((lat, lng)) = nearest_telemetry_fix(
            pool,
            session_vehicle_id,
            started_at,
            parked_fix_floor(started_at),
        )
        .await?
        else {
            stats.skipped += 1;
            continue;
        };

        sqlx::query(
            r#"UPDATE riviamigo.charge_sessions
               SET location_lat = $2,
                   location_lng = $3,
                   source_location_lat = COALESCE(source_location_lat, $2),
                   source_location_lng = COALESCE(source_location_lng, $3)
               WHERE id = $1
                 AND location_override_mode = 'automatic'
                 AND (location_lat IS NULL OR location_lng IS NULL)"#,
        )
        .bind(session_id)
        .bind(lat)
        .bind(lng)
        .execute(pool)
        .await?;
        stats.filled += 1;
    }

    log_backfill_step("charge session coordinates", vehicle_id, stats);
    Ok(stats)
}

/// Resolve the saved place (geofence, home flag, address) for automatic-location
/// charge sessions that have coordinates but no place yet, reverse-geocoding
/// when no geofence matches. Sessions the user edited by hand are left alone.
pub async fn backfill_charge_session_locations(
    pool: &PgPool,
    client: &Client,
    vehicle_id: Option<Uuid>,
) -> Result<BackfillStats> {
    let sessions = sqlx::query_as::<_, ChargeSessionLocationRow>(
        r#"SELECT id, vehicle_id, location_lat, location_lng
           FROM riviamigo.charge_sessions
           WHERE ($1::uuid IS NULL OR vehicle_id = $1)
             AND location_override_mode = 'automatic'
             AND geofence_id IS NULL
             AND address_id IS NULL
             AND location_lat IS NOT NULL
             AND location_lng IS NOT NULL
             AND NOT (location_lat = 0 AND location_lng = 0)
           ORDER BY started_at DESC
           LIMIT $2"#,
    )
    .bind(vehicle_id)
    .bind(RECONCILIATION_ADDRESS_BATCH_SIZE)
    .fetch_all(pool)
    .await?;

    let mut stats = BackfillStats {
        scanned: sessions.len(),
        ..BackfillStats::default()
    };

    for session in &sessions {
        let owner_id = match get_vehicle_owner_id(pool, session.vehicle_id).await {
            Ok(Some(user_id)) => user_id,
            Ok(None) => {
                debug!(session_id = %session.id, reason = "owner_missing", "charge session place skipped");
                stats.failed += 1;
                continue;
            }
            Err(err) => {
                warn!(session_id = %session.id, error = %err, "charge session owner lookup failed, place skipped");
                stats.failed += 1;
                continue;
            }
        };

        let matched = resolve_trip_location(
            pool,
            client,
            owner_id,
            session.location_lat.expect("checked"),
            session.location_lng.expect("checked"),
        )
        .await?;

        if matched.geofence_id.is_none() && matched.address_id.is_none() {
            debug!(session_id = %session.id, reason = "no_place_match", "charge session place unresolved");
            stats.failed += 1;
            continue;
        }

        if let Err(err) = sqlx::query(
            r#"UPDATE riviamigo.charge_sessions
               SET geofence_id = COALESCE(geofence_id, $2),
                   address_id  = COALESCE(address_id,  $3),
                   is_home     = COALESCE(is_home,     $4)
               WHERE id = $1
                 AND location_override_mode = 'automatic'"#,
        )
        .bind(session.id)
        .bind(matched.geofence_id)
        .bind(matched.address_id)
        .bind(matched.is_home)
        .execute(pool)
        .await
        {
            warn!(session_id = %session.id, error = %err, "charge session place update failed");
            stats.failed += 1;
            continue;
        }

        upsert_charge_session_user_annotation(
            pool,
            session.id,
            owner_id,
            matched.geofence_id,
            matched.address_id,
            matched.is_home,
        )
        .await?;

        // A newly matched geofence can carry a cost profile (e.g. home rates).
        if matched.geofence_id.is_some() {
            if let Err(err) = recompute_charge_session_cost(pool, session.id).await {
                warn!(session_id = %session.id, error = ?err, "charge session cost recompute failed");
            }
            stats.saved_places += 1;
        }

        stats.filled += 1;
    }

    log_backfill_step("charge session locations", vehicle_id, stats);
    Ok(stats)
}

pub async fn backfill_trip_outside_temps(
    pool: &PgPool,
    _client: &Client,
    vehicle_id: Option<Uuid>,
) -> Result<BackfillStats> {
    enqueue_trip_weather_enrichment(pool, vehicle_id).await
}

pub async fn enqueue_trip_weather_enrichment(
    pool: &PgPool,
    vehicle_id: Option<Uuid>,
) -> Result<BackfillStats> {
    let trip_ids = sqlx::query_scalar::<_, Uuid>(
        r#"SELECT id
           FROM riviamigo.trips
           WHERE ($1::uuid IS NULL OR vehicle_id = $1)
             AND started_at IS NOT NULL
             AND ended_at IS NOT NULL
           ORDER BY started_at DESC"#,
    )
    .bind(vehicle_id)
    .fetch_all(pool)
    .await?;

    let mut stats = BackfillStats {
        scanned: trip_ids.len(),
        ..BackfillStats::default()
    };
    for trip_id in trip_ids {
        let result = sqlx::query(
            r#"INSERT INTO riviamigo.weather_enrichment_jobs
                 (trip_id, status, attempts, next_attempt_at, last_error, updated_at, completed_at)
               VALUES ($1, 'pending', 0, now(), NULL, now(), NULL)
               ON CONFLICT (trip_id) DO UPDATE SET
                 status = 'pending', attempts = 0, next_attempt_at = now(),
                 last_error = NULL, updated_at = now(), completed_at = NULL
               WHERE riviamigo.weather_enrichment_jobs.status IN ('failed', 'unavailable')"#,
        )
        .bind(trip_id)
        .execute(pool)
        .await?;
        if result.rows_affected() > 0 {
            stats.filled += 1;
        } else {
            stats.skipped += 1;
        }
    }

    debug!(
        vehicle_id = vehicle_id.map(|id| id.to_string()),
        scanned = stats.scanned,
        queued = stats.filled,
        skipped = stats.skipped,
        "weather enrichment jobs queued"
    );
    Ok(stats)
}

pub async fn backfill_trip_outside_temps_with_lookup<F, Fut>(
    pool: &PgPool,
    vehicle_id: Option<Uuid>,
    mut lookup: F,
    polite_delay: Option<Duration>,
) -> Result<BackfillStats>
where
    F: FnMut(f64, f64, DateTime<Utc>) -> Fut,
    Fut: Future<Output = Option<f64>>,
{
    let trips = sqlx::query_as::<_, TripAddressRow>(
        r#"SELECT id, vehicle_id, started_at, start_lat, start_lng, start_address_id, end_lat, end_lng, end_address_id
           FROM riviamigo.trips
           WHERE ($1::uuid IS NULL OR vehicle_id = $1)
             AND outside_temp_c IS NULL
             AND start_lat IS NOT NULL
             AND start_lng IS NOT NULL
             AND NOT (start_lat = 0 AND start_lng = 0)
           ORDER BY started_at DESC"#,
    )
    .bind(vehicle_id)
    .fetch_all(pool)
    .await?;

    let mut stats = BackfillStats {
        scanned: trips.len(),
        ..BackfillStats::default()
    };

    for trip in &trips {
        let temp_c = lookup(
            trip.start_lat.expect("checked"),
            trip.start_lng.expect("checked"),
            trip.started_at,
        )
        .await;

        match temp_c {
            Some(value) => {
                if let Err(err) =
                    sqlx::query("UPDATE riviamigo.trips SET outside_temp_c = $2 WHERE id = $1")
                        .bind(trip.id)
                        .bind(value)
                        .execute(pool)
                        .await
                {
                    warn!(trip_id = %trip.id, error = %err, "trip outside temperature update failed");
                    stats.failed += 1;
                } else {
                    stats.filled += 1;
                    trace!(trip_id = %trip.id, outside_temp_c = value, "trip outside temperature stored");
                }
            }
            None => {
                debug!(trip_id = %trip.id, reason = "no_provider_value", "trip outside temperature unavailable");
                stats.failed += 1;
            }
        }

        if let Some(delay) = polite_delay {
            tokio::time::sleep(delay).await;
        }
    }

    log_backfill_step("trip outside temperatures", vehicle_id, stats);
    Ok(stats)
}

async fn find_cached_address_id(pool: &PgPool, lat: f64, lon: f64) -> Option<Uuid> {
    sqlx::query_scalar(
        r#"SELECT id
           FROM riviamigo.addresses
           WHERE earth_distance(
                     ll_to_earth(latitude, longitude),
                     ll_to_earth($1, $2)
                 ) < $3
           ORDER BY earth_distance(
                     ll_to_earth(latitude, longitude),
                     ll_to_earth($1, $2)
                 )
           LIMIT 1"#,
    )
    .bind(lat)
    .bind(lon)
    .bind(ADDRESS_CACHE_RADIUS_METERS)
    .fetch_optional(pool)
    .await
    .inspect_err(|error| {
        // Treated as a cache miss, so the provider lookup still runs.
        warn!(error = %error, "address cache lookup failed");
    })
    .ok()
    .flatten()
}

async fn reverse_geocode_and_store(
    pool: &PgPool,
    client: &Client,
    lat: f64,
    lon: f64,
) -> Option<Uuid> {
    let started = std::time::Instant::now();
    let raw = match nominatim::reverse(pool, client, lat, lon).await {
        Ok(Some(raw)) => raw,
        Ok(None) => {
            debug!("reverse geocode returned no address");
            return None;
        }
        Err(crate::errors::AppError::ExternalConnectionDisabled(_)) => {
            debug!(
                provider = "nominatim",
                reason = "connection_disabled",
                "address lookup skipped"
            );
            return None;
        }
        Err(err) => {
            warn!(
                provider = "nominatim",
                error = %err,
                duration_ms = started.elapsed().as_millis() as u64,
                "address lookup failed, trip left without address"
            );
            return None;
        }
    };

    let Some(display_name) = raw
        .get("display_name")
        .and_then(|value| value.as_str())
        .map(str::to_string)
    else {
        debug!(
            provider = "nominatim",
            reason = "missing_display_name",
            "reverse geocode response unusable, address skipped"
        );
        return None;
    };
    let osm_id = raw.get("osm_id").and_then(|value| value.as_i64());
    let address = raw.get("address").and_then(|value| value.as_object());

    let road = address
        .and_then(|row| {
            row.get("road")
                .or_else(|| row.get("pedestrian"))
                .or_else(|| row.get("footway"))
        })
        .and_then(|value| value.as_str())
        .map(str::to_string);
    let city = address
        .and_then(|row| {
            row.get("city")
                .or_else(|| row.get("town"))
                .or_else(|| row.get("village"))
        })
        .and_then(|value| value.as_str())
        .map(str::to_string);
    let state = address
        .and_then(|row| row.get("state"))
        .and_then(|value| value.as_str())
        .map(str::to_string);
    let postcode = address
        .and_then(|row| row.get("postcode"))
        .and_then(|value| value.as_str())
        .map(str::to_string);
    let country = address
        .and_then(|row| row.get("country"))
        .and_then(|value| value.as_str())
        .map(str::to_string);

    let result: Result<Uuid, sqlx::Error> = if let Some(osm_id) = osm_id {
        sqlx::query_scalar(
            r#"INSERT INTO riviamigo.addresses
               (display_name, osm_id, latitude, longitude, road, city, state, postcode, country, raw)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
               ON CONFLICT (osm_id) DO UPDATE SET
                 display_name = EXCLUDED.display_name,
                 road         = EXCLUDED.road,
                 city         = EXCLUDED.city,
                 state        = EXCLUDED.state,
                 postcode     = EXCLUDED.postcode,
                 country      = EXCLUDED.country,
                 raw          = EXCLUDED.raw
               RETURNING id"#,
        )
        .bind(display_name)
        .bind(osm_id)
        .bind(lat)
        .bind(lon)
        .bind(road)
        .bind(city)
        .bind(state)
        .bind(postcode)
        .bind(country)
        .bind(raw)
        .fetch_one(pool)
        .await
    } else {
        sqlx::query_scalar(
            r#"INSERT INTO riviamigo.addresses
               (display_name, latitude, longitude, road, city, state, postcode, country, raw)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
               RETURNING id"#,
        )
        .bind(display_name)
        .bind(lat)
        .bind(lon)
        .bind(road)
        .bind(city)
        .bind(state)
        .bind(postcode)
        .bind(country)
        .bind(raw)
        .fetch_one(pool)
        .await
    };

    match result {
        Ok(id) => {
            debug!(address_id = %id, "address stored");
            Some(id)
        }
        Err(err) => {
            error!(error = %err, "address write failed, trip left without address");
            None
        }
    }
}

async fn upsert_trip_user_annotation(
    pool: &PgPool,
    trip_id: Uuid,
    user_id: Uuid,
    start_geofence_id: Option<Uuid>,
    end_geofence_id: Option<Uuid>,
    start_address_id: Option<Uuid>,
    end_address_id: Option<Uuid>,
) -> Result<()> {
    sqlx::query(
        r#"INSERT INTO riviamigo.trip_user_annotations
           (trip_id, user_id, start_geofence_id, end_geofence_id, start_address_id, end_address_id, matched_at)
           VALUES ($1, $2, $3, $4, $5, $6, now())
           ON CONFLICT (trip_id, user_id) DO UPDATE
           SET start_geofence_id = COALESCE(EXCLUDED.start_geofence_id, riviamigo.trip_user_annotations.start_geofence_id),
               end_geofence_id = COALESCE(EXCLUDED.end_geofence_id, riviamigo.trip_user_annotations.end_geofence_id),
               start_address_id = COALESCE(EXCLUDED.start_address_id, riviamigo.trip_user_annotations.start_address_id),
               end_address_id = COALESCE(EXCLUDED.end_address_id, riviamigo.trip_user_annotations.end_address_id),
               matched_at = now(),
               updated_at = now()"#,
    )
    .bind(trip_id)
    .bind(user_id)
    .bind(start_geofence_id)
    .bind(end_geofence_id)
    .bind(start_address_id)
    .bind(end_address_id)
    .execute(pool)
    .await?;

    Ok(())
}

async fn upsert_charge_session_user_annotation(
    pool: &PgPool,
    charge_session_id: Uuid,
    user_id: Uuid,
    geofence_id: Option<Uuid>,
    address_id: Option<Uuid>,
    is_home: Option<bool>,
) -> Result<()> {
    sqlx::query(
        r#"INSERT INTO riviamigo.charge_session_user_annotations
           (charge_session_id, user_id, geofence_id, address_id, is_home, computed_at)
           VALUES ($1, $2, $3, $4, $5, now())
           ON CONFLICT (charge_session_id, user_id) DO UPDATE
           SET geofence_id = COALESCE(EXCLUDED.geofence_id, riviamigo.charge_session_user_annotations.geofence_id),
               address_id = COALESCE(EXCLUDED.address_id, riviamigo.charge_session_user_annotations.address_id),
               is_home = COALESCE(EXCLUDED.is_home, riviamigo.charge_session_user_annotations.is_home),
               computed_at = now(),
               updated_at = now()"#,
    )
    .bind(charge_session_id)
    .bind(user_id)
    .bind(geofence_id)
    .bind(address_id)
    .bind(is_home)
    .execute(pool)
    .await?;

    Ok(())
}

fn has_usable_coordinate_pair(lat: Option<f64>, lng: Option<f64>) -> bool {
    matches!((lat, lng), (Some(lat), Some(lng)) if !(lat == 0.0 && lng == 0.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stats(filled: usize, saved_places: usize) -> BackfillStats {
        BackfillStats {
            scanned: filled,
            filled,
            saved_places,
            ..BackfillStats::default()
        }
    }

    fn summary(trip_places: usize, sessions: BackfillStats) -> String {
        let places = LocationSteps {
            trip_places: stats(trip_places, trip_places),
            sessions,
            ..LocationSteps::default()
        };
        catch_up_outcome(places, stats(0, 0), stats(0, 0)).summary
    }

    #[test]
    fn result_reports_saved_place_matches_apart_from_addresses() {
        assert_eq!(
            summary(2, stats(0, 0)),
            "2 trips matched to saved places · 0 addresses filled · 0 weather lookups queued"
        );
        assert_eq!(
            summary(1, stats(0, 0)),
            "1 trip matched to a saved place · 0 addresses filled · 0 weather lookups queued"
        );
        assert_eq!(
            summary(0, stats(3, 1)),
            "1 charging session matched to a saved place · 2 addresses filled · 0 weather lookups queued"
        );
        assert_eq!(
            summary(2, stats(2, 2)),
            "2 trips and 2 charging sessions matched to saved places · 0 addresses filled · 0 weather lookups queued"
        );
        assert_eq!(
            summary(0, stats(0, 0)),
            "0 trips matched to saved places · 0 addresses filled · 0 weather lookups queued"
        );
    }

    #[test]
    fn result_names_the_steps_that_failed() {
        let mut places = LocationSteps::default();
        places.finished(
            "trip saved places",
            Err(anyhow::anyhow!("database went away")),
        );
        places.finished("charging session places", Ok(stats(0, 0)));
        let outcome = catch_up_outcome(places, stats(0, 0), stats(0, 0));
        assert_eq!(outcome.failed, 1);
        assert_eq!(
            outcome.summary,
            "0 trips matched to saved places · 0 addresses filled · 0 weather lookups queued · couldn't finish trip saved places"
        );
    }
}
