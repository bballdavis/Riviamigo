//! Default, isolated in-process Parallax telemetry companion.
//!
//! This module deliberately does not call or modify the canonical
//! `ingestion::ws_client` flow. It opens its own allowlisted subscription and
//! persists only typed, privacy-filtered values.

use std::{
    collections::BTreeMap,
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};

use age::x25519::Identity;
use anyhow::{Context, Result};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use chrono::{DateTime, TimeZone, Utc};
use futures::{SinkExt, StreamExt};
use prost::Message as ProstMessage;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use tokio::{
    sync::{broadcast, mpsc, watch},
    task::JoinHandle,
};
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message};
use uuid::Uuid;

use crate::ingestion::rivian_ws_backoff::{self, HoldReason, SessionHold};
use crate::ingestion::session_store::{decrypt_tokens, RivianTokenBundle};
use crate::models::telemetry::{
    is_tire_pressure_no_reading_bar, ClosureTransition, PowerState, TelemetryEvent,
    MAX_TIRE_PRESSURE_BAR, PSI_PER_BAR,
};
use crate::services::ingestion_capture::{self, Kind as CaptureKind};
use crate::services::live_navigation;

mod continuity;
mod drive_data;
mod navigation;
mod ota;

const WS_URL: &str = "wss://api.rivian.com/gql-consumer-subscriptions/graphql";
const SUBSCRIPTION_ID: &str = "riviamigo-parallax-collector";
const SCHEMA_VERSION: i32 = 1;
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(30);
static TELEMETRY_FORWARD_DROP_LOG_COUNT: AtomicU64 = AtomicU64::new(0);
const VEHICLE_STATE_TOPICS: &[&str] = &[
    "vehicle.network.state",
    "dynamics.vehicle.efficiency",
    "dynamics.vehicle.mass_estimate",
    // Driving mode for the canonical event, and the cold limits. See
    // `drive_data`.
    drive_data::DRIVE_MODE_TOPIC,
    "energy_edge_compute.graphs.parked_energy_distributions",
    "energy_edge_compute.graphs.charge_session_breakdown",
    drive_data::BATTERY_STATE_TOPIC,
    "energy_edge_compute.graphs.charging_graph_global",
    "charging.session.time_estimation",
    "charging.session.status",
    "energy_edge_compute.graphs.cold_weather_soc",
    "vehicle.power.state",
    "dynamics.vehicle.gnss",
    "dynamics.vehicle.odometer",
    "dynamics.vehicle.gear",
    "body.closures.states",
    "body.locks.states",
    "dynamics.tires.state",
    "comfort.cabin.cabin_temperatures",
    "comfort.cabin.cabin_preconditioning_status",
    "comfort.cabin.defrost_defog_status",
    // Live charging power, about every five seconds while charging.
    "charging.session.power",
    // The live position fix joins the canonical GNSS path. The arrival time
    // is read for the live map only and never stored.
    "navigation.navigation_service.trip_progress",
    // The planned route and stops, for the live map only: held in memory for
    // the live socket and never stored. See `navigation`. The plan's numbers
    // (energy, charge, distance and time to the next stop) are stored without
    // any place, to compare with the drive. See `drive_data`.
    "navigation.navigation_service.trip_info",
    // OTA phase, download/install progress, schedule, and install blockers
    // for the firmware deployment. See `ota`.
    ota::DEPLOYMENT_STATE_TOPIC,
    drive_data::TRAILER_TOPIC,
    drive_data::ACTIVE_USER_TOPIC,
];

/// The subscription allowlist is also the decoder/persistence boundary.
/// Keeping the list in one place prevents an unsolicited topic from becoming
/// a raw-payload write path.
fn is_allowlisted_topic(topic: &str) -> bool {
    VEHICLE_STATE_TOPICS.contains(&topic)
}

/// Start the isolated Parallax companion for one vehicle.  The returned task
/// owns its socket and reconnect loop; a full or closed canonical channel can
/// never delay it. `active_sessions` is deliberately a watch channel: only the
/// latest canonical lifecycle context is relevant to enrichment consumers.
pub fn spawn_in_process(
    pool: PgPool,
    vehicle_id: Uuid,
    rivian_vehicle_id: String,
    age_key: String,
    channels: InProcessChannels,
    mut shutdown: broadcast::Receiver<()>,
) -> JoinHandle<()> {
    let InProcessChannels {
        telemetry_tx,
        mut active_sessions,
        mut legacy_motion,
    } = channels;
    tokio::spawn(async move {
        let owner_id = Uuid::new_v4();
        let mut lease_waits = FailureStreak::default();
        loop {
            match acquire_in_process_lease(&pool, vehicle_id, owner_id).await {
                Ok(true) => {
                    tracing::info!(vehicle_id = %vehicle_id, "parallax collector started");
                    break;
                }
                Ok(false) => {
                    let attempt = lease_waits.record();
                    if attempt == 1 {
                        tracing::warn!(vehicle_id = %vehicle_id, "parallax standalone owner detected; waiting for upgrade overlap to clear");
                    } else {
                        tracing::debug!(vehicle_id = %vehicle_id, attempt, "parallax standalone owner still present; waiting");
                    }
                }
                Err(error) => {
                    let attempt = lease_waits.record();
                    if attempt == 1 {
                        tracing::warn!(vehicle_id = %vehicle_id, error = ?error, "parallax lease acquisition failed; retrying");
                    } else {
                        tracing::debug!(vehicle_id = %vehicle_id, attempt, error = ?error, "parallax lease acquisition failed; retrying");
                    }
                }
            }
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(30)) => {}
                _ = shutdown.recv() => {
                    tracing::info!(vehicle_id = %vehicle_id, "parallax collector stopped");
                    return;
                }
            }
        }
        let mut backoff = 2u64;
        // Survives reconnects: a snapshot re-sent on the next connection is
        // recognised as one already handled.
        let mut seen = CollectorMemory::default();
        // A collector that was stopped abruptly leaves its last route in the
        // live hub. This one starts from what the vehicle sends it.
        live_navigation::publish(vehicle_id, None);
        let mut credential_failures = FailureStreak::default();
        let mut disconnects = FailureStreak::default();
        loop {
            let tokens = match crate::ingestion::rivian_poll::load_vehicle_tokens(
                vehicle_id, &pool, &age_key,
            )
            .await
            {
                Ok((_, tokens)) => {
                    let previous = credential_failures.recover();
                    if previous > 0 {
                        tracing::info!(vehicle_id = %vehicle_id, attempts = previous, "parallax credentials available again");
                    }
                    tokens
                }
                Err(error) => {
                    let attempt = credential_failures.record();
                    if attempt == 1 {
                        tracing::warn!(vehicle_id = %vehicle_id, error = ?error, "parallax credentials unavailable; retrying");
                    } else {
                        tracing::debug!(vehicle_id = %vehicle_id, attempt, error = ?error, "parallax credentials unavailable; retrying");
                    }
                    record_collector_state(&pool, vehicle_id, "error", Some(&error.to_string()))
                        .await;
                    tokio::select! {
                        _ = tokio::time::sleep(Duration::from_secs(rivian_ws_backoff::jittered_secs(backoff))) => {}
                        _ = shutdown.recv() => { break; }
                    }
                    backoff = (backoff * 2).min(120);
                    continue;
                }
            };
            let session_key = rivian_ws_backoff::session_key(&tokens.user_session_token);
            if let Some((remaining, reason)) = rivian_ws_backoff::remaining_hold(session_key) {
                tracing::debug!(
                    vehicle_id = %vehicle_id,
                    reason = reason.as_str(),
                    retry_seconds = remaining.as_secs(),
                    "parallax waiting out session hold"
                );
                record_collector_state(
                    &pool,
                    vehicle_id,
                    "reconnecting",
                    Some(&format!(
                        "waiting {}s after Rivian session hold: {}",
                        remaining.as_secs(),
                        reason.as_str()
                    )),
                )
                .await;
                if !rivian_ws_backoff::wait_for_hold(session_key, &mut shutdown).await {
                    break;
                }
            }
            let session = CollectorSession {
                vehicle_id,
                rivian_vehicle_id: rivian_vehicle_id.clone(),
                tokens,
            };
            let mut context = ConnectionContext {
                active_sessions: &mut active_sessions,
                legacy_motion: &mut legacy_motion,
                telemetry_tx: Some(&telemetry_tx),
                seen: &mut seen,
            };
            let result = tokio::select! {
                _ = shutdown.recv() => {
                    record_collector_state(&pool, vehicle_id, "disconnected", Some("shutdown")).await;
                    break;
                }
                result = collect_connection_with_context(&pool, &session, &mut context) => result
            };
            if result.is_ok() {
                let previous = disconnects.recover();
                if previous > 0 {
                    tracing::info!(vehicle_id = %vehicle_id, attempts = previous, "parallax collector connection restored");
                }
            }
            match result {
                Ok(ConnectionEnd::Renewed) => backoff = 2,
                Ok(ConnectionEnd::Replaced) => {
                    backoff = 2;
                    record_reconnect(&pool, vehicle_id).await;
                    // A short random pause keeps a silence replacement from
                    // reconnecting in lockstep with the legacy socket.
                    tokio::select! {
                        _ = tokio::time::sleep(Duration::from_millis(rand::random::<u64>() % 2_000)) => {}
                        _ = shutdown.recv() => { break; }
                    }
                }
                Err(error) if shutdown.try_recv().is_ok() => {
                    tracing::debug!(vehicle_id = %vehicle_id, error = ?error, "parallax collector stopped during shutdown");
                    break;
                }
                Err(error) => {
                    record_reconnect(&pool, vehicle_id).await;
                    let message = error.to_string();
                    record_collector_state(&pool, vehicle_id, "error", Some(&message)).await;
                    if let Some(SessionHold(reason)) = error.downcast_ref::<SessionHold>().copied()
                    {
                        // Held for both sockets; waited out before reconnecting.
                        let hold = rivian_ws_backoff::start_hold(session_key, reason);
                        tracing::warn!(vehicle_id = %vehicle_id, reason = reason.as_str(), hold_seconds = hold.as_secs(), "parallax socket held off; both subscription sockets wait before reconnecting");
                        continue;
                    }
                    let delay = rivian_ws_backoff::jittered_secs(backoff);
                    let attempt = disconnects.record();
                    if attempt == 1 {
                        tracing::warn!(vehicle_id = %vehicle_id, error = ?error, retry_seconds = delay, "parallax collector disconnected; reconnecting");
                    } else {
                        tracing::debug!(vehicle_id = %vehicle_id, attempt, error = ?error, retry_seconds = delay, "parallax collector disconnected; reconnecting");
                    }
                    tokio::select! {
                        _ = tokio::time::sleep(Duration::from_secs(delay)) => {}
                        _ = shutdown.recv() => { break; }
                    }
                    backoff = (backoff * 2).min(120);
                }
            }
        }
        // Nothing confirms the route once this collector stops.
        live_navigation::publish(vehicle_id, None);
        if let Err(error) = release_in_process_lease(&pool, vehicle_id, owner_id).await {
            tracing::warn!(vehicle_id = %vehicle_id, error = ?error, "parallax lease release failed; the next owner waits for it to expire");
        }
        tracing::info!(vehicle_id = %vehicle_id, "parallax collector stopped");
    })
}

/// One validated partial event for the canonical worker.
#[derive(Debug, Clone)]
pub struct ForwardedTelemetry {
    pub topic: String,
    pub event: TelemetryEvent,
    /// Current state re-learned from a re-sent snapshot: the vehicle did not
    /// report it just now, so it must not count as the vehicle being seen.
    pub snapshot: bool,
    /// The vehicle's own timestamp for the envelope. For a snapshot this is
    /// older than `event.ts`, which is when the state was learned.
    pub source_at: DateTime<Utc>,
}

/// Channels the canonical worker shares with the in-process companion.
pub struct InProcessChannels {
    /// Validated partial vehicle state for the canonical worker to merge.
    pub telemetry_tx: mpsc::Sender<ForwardedTelemetry>,
    /// The latest canonical charge-session context.
    pub active_sessions: watch::Receiver<crate::ingestion::worker::ActiveSessionContext>,
    /// Source time of the latest legacy sample that showed the vehicle moving.
    /// While it is recent, Parallax must deliver fresh data, not just snapshots.
    pub legacy_motion: watch::Receiver<Option<DateTime<Utc>>>,
}

/// Counts consecutive failures of one repeating operation. The first failure
/// of a streak is logged at warn; the repeats are debug, and a recovery is
/// logged once at info.
#[derive(Debug, Default)]
struct FailureStreak {
    failures: u32,
}

impl FailureStreak {
    /// Records a failure and returns its attempt number, starting at 1.
    fn record(&mut self) -> u32 {
        self.failures = self.failures.saturating_add(1);
        self.failures
    }

    /// Ends the streak and returns how many failures it had (0 when none).
    fn recover(&mut self) -> u32 {
        std::mem::take(&mut self.failures)
    }
}

/// Writes collector status from a path whose cause the caller already logs.
/// A failed status write there is a debug trace, not a second warning.
async fn record_collector_state(
    pool: &PgPool,
    vehicle_id: Uuid,
    status: &str,
    detail: Option<&str>,
) {
    if let Err(error) = set_collector_state(pool, vehicle_id, status, detail).await {
        tracing::debug!(vehicle_id = %vehicle_id, status, error = ?error, "parallax collector state write failed");
    }
}

async fn record_reconnect(pool: &PgPool, vehicle_id: Uuid) {
    if let Err(error) = sqlx::query("UPDATE riviamigo.parallax_collector_state SET reconnect_count=reconnect_count+1 WHERE vehicle_id=$1")
        .bind(vehicle_id).execute(pool).await
    {
        tracing::debug!(vehicle_id = %vehicle_id, error = %error, "parallax reconnect count update failed");
    }
}

async fn acquire_in_process_lease(pool: &PgPool, vehicle_id: Uuid, owner_id: Uuid) -> Result<bool> {
    let acquired = sqlx::query_scalar::<_, bool>(
        r#"INSERT INTO riviamigo.parallax_collector_state
               (vehicle_id,status,schema_version,owner_kind,owner_instance_id,last_error)
           VALUES ($1,'starting',$2,'in_process',$3,NULL)
           ON CONFLICT (vehicle_id) DO UPDATE SET
               status='starting', owner_kind='in_process', owner_instance_id=$3,
               last_error=NULL, updated_at=now()
           WHERE riviamigo.parallax_collector_state.owner_instance_id=$3
              OR riviamigo.parallax_collector_state.updated_at < now()-interval '2 minutes'
              OR riviamigo.parallax_collector_state.status='disconnected'
           RETURNING true"#,
    )
    .bind(vehicle_id)
    .bind(SCHEMA_VERSION)
    .bind(owner_id)
    .fetch_optional(pool)
    .await?
    .unwrap_or(false);
    Ok(acquired)
}

pub(crate) async fn release_in_process_lease(
    pool: &PgPool,
    vehicle_id: Uuid,
    owner_id: Uuid,
) -> Result<()> {
    sqlx::query(
        r#"UPDATE riviamigo.parallax_collector_state
           SET status='disconnected',owner_instance_id=NULL,last_error='shutdown',updated_at=now()
           WHERE vehicle_id=$1 AND owner_kind='in_process' AND owner_instance_id=$2"#,
    )
    .bind(vehicle_id)
    .bind(owner_id)
    .execute(pool)
    .await?;
    Ok(())
}

pub(crate) async fn update_parallax_power(
    pool: &PgPool,
    vehicle_id: Uuid,
    session_id: Uuid,
    power_kw: f64,
    observed_at: DateTime<Utc>,
) -> Result<u64> {
    Ok(sqlx::query("UPDATE riviamigo.charge_sessions SET parallax_live_power_kw=$1,parallax_power_observed_at=$4 WHERE id=$2 AND vehicle_id=$3 AND ended_at IS NULL AND (parallax_power_observed_at IS NULL OR $4>=parallax_power_observed_at)")
        .bind(power_kw).bind(session_id).bind(vehicle_id).bind(observed_at).execute(pool).await?.rows_affected())
}

#[derive(Debug)]
struct CollectorSession {
    vehicle_id: Uuid,
    rivian_vehicle_id: String,
    tokens: RivianTokenBundle,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct NetworkState {
    #[prost(int32, optional, tag = "1")]
    overall_state: Option<i32>,
    #[prost(int32, optional, tag = "3")]
    active_transport: Option<i32>,
    #[prost(message, optional, tag = "4")]
    wifi: Option<WifiState>,
    #[prost(message, optional, tag = "5")]
    cellular: Option<CellularState>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct WifiState {
    #[prost(int32, optional, tag = "1")]
    status: Option<i32>,
    // Tags 2 and 3 intentionally omitted: they can contain network identity.
    #[prost(int32, optional, tag = "7")]
    connection_state: Option<i32>,
    #[prost(int32, optional, tag = "8")]
    rssi_dbm: Option<i32>,
    #[prost(int32, optional, tag = "9")]
    link_speed_mbps: Option<i32>,
    #[prost(int32, optional, tag = "10")]
    frequency_mhz: Option<i32>,
    #[prost(int32, optional, tag = "11")]
    channel_width_mhz: Option<i32>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct CellularState {
    // Tag 1 (carrier name) is intentionally omitted.
    #[prost(string, optional, tag = "2")]
    access_technology: Option<String>,
    #[prost(int32, optional, tag = "4")]
    signal_dbm: Option<i32>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct EfficiencyState {
    #[prost(int32, optional, tag = "1")]
    reference_wh_per_km: Option<i32>,
    #[prost(int32, optional, tag = "2")]
    learned_wh_per_km: Option<i32>,
    #[prost(message, repeated, tag = "3")]
    mode_ranges: Vec<ModeRange>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct ModeRange {
    #[prost(int32, optional, tag = "1")]
    mode: Option<i32>,
    #[prost(int32, optional, tag = "2")]
    full_charge_range_km: Option<i32>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct MassEstimate {
    #[prost(int32, optional, tag = "1")]
    estimated_mass_kg: Option<i32>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct ParkedEnergyDistributions {
    #[prost(message, optional, tag = "1")]
    hours_24: Option<ParkedEnergyWindow>,
    #[prost(message, optional, tag = "2")]
    hours_8: Option<ParkedEnergyWindow>,
    #[prost(message, optional, tag = "3")]
    since_parked: Option<ParkedEnergyWindow>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct ParkedEnergyWindow {
    #[prost(float, optional, tag = "1")]
    total_kwh: Option<f32>,
    // Climate and vehicle systems were once read from each other's field.
    // Climate is the one that jumps while preconditioning; vehicle systems is
    // the steady draw of a parked vehicle.
    #[prost(float, optional, tag = "2")]
    climate_kwh: Option<f32>,
    #[prost(float, optional, tag = "3")]
    outlets_kwh: Option<f32>,
    #[prost(float, optional, tag = "4")]
    vehicle_systems_kwh: Option<f32>,
    #[prost(float, optional, tag = "5")]
    gear_guard_kwh: Option<f32>,
    #[prost(float, optional, tag = "6")]
    total_range_impact_km: Option<f32>,
    #[prost(float, optional, tag = "7")]
    climate_range_impact_km: Option<f32>,
    #[prost(float, optional, tag = "8")]
    outlets_range_impact_km: Option<f32>,
    #[prost(float, optional, tag = "9")]
    vehicle_systems_range_impact_km: Option<f32>,
    #[prost(float, optional, tag = "10")]
    gear_guard_range_impact_km: Option<f32>,
    #[prost(int32, optional, tag = "11")]
    duration_minutes: Option<i32>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct ChargeBreakdown {
    #[prost(float, optional, tag = "1")]
    total_kwh: Option<f32>,
    #[prost(float, optional, tag = "2")]
    pack_kwh: Option<f32>,
    #[prost(float, optional, tag = "3")]
    thermal_kwh: Option<f32>,
    /// Minutes of active charging; pauses while stopped.
    #[prost(int32, optional, tag = "6")]
    active_charging_minutes: Option<i32>,
    #[prost(float, optional, tag = "9")]
    current_power_kw: Option<f32>,
    // Tag 10 is the range-added rate (km/h), not a power reading; tag 11
    // (session cost) is intentionally omitted.
    #[prost(int32, optional, tag = "13")]
    charging_state: Option<i32>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct PowerStateMessage {
    #[prost(int32, optional, tag = "1")]
    state: Option<i32>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct GnssState {
    #[prost(double, optional, tag = "1")]
    latitude: Option<f64>,
    #[prost(double, optional, tag = "2")]
    longitude: Option<f64>,
    #[prost(double, optional, tag = "3")]
    altitude_m: Option<f64>,
    /// Ground speed in m/s. Proto3 leaves zero off the wire, so a stationary
    /// fix carries none; absence is treated as "not reported", never as 0.
    #[prost(float, optional, tag = "4")]
    speed_mps: Option<f32>,
    /// Course over ground, degrees.
    #[prost(float, optional, tag = "5")]
    bearing_deg: Option<f32>,
    // Tags 6-9 are the fix's error estimates; not modelled.
    /// Time of the fix in epoch ms: Unix time, or GPS time on some vehicles.
    #[prost(int64, optional, tag = "10")]
    fix_time_ms: Option<i64>,
}

/// GPS time starts on 1980-01-06 and has no leap seconds. Some vehicles send
/// the fix time on that scale instead of Unix time.
const GPS_EPOCH_OFFSET_MS: i64 = 315_964_800_000;
const GPS_LEAP_SECONDS_MS: i64 = 18_000;
/// A fix time this far from the envelope's timestamp is not trusted.
const FIX_TIME_MAX_LAG_SECONDS: i64 = 10 * 60;
const FIX_TIME_MAX_LEAD_SECONDS: i64 = 30;
const MPS_TO_MPH: f64 = 2.236_936_292;
/// Faster than any vehicle drives; a larger GNSS speed is a bad reading.
const MAX_GNSS_SPEED_MPS: f64 = 70.0;

/// The fix time as Unix time. Read both as Unix and as GPS time and keep the
/// reading nearer the envelope's own timestamp: the two scales differ by
/// about ten years, so the right one is never ambiguous, and unlike a fixed
/// cutoff date this keeps working as GPS time passes any given Unix date.
fn gnss_fix_time(raw_ms: i64, reference: DateTime<Utc>) -> Option<DateTime<Utc>> {
    let as_unix = Utc.timestamp_millis_opt(raw_ms).single();
    let as_gps = raw_ms
        .checked_add(GPS_EPOCH_OFFSET_MS - GPS_LEAP_SECONDS_MS)
        .and_then(|ms| Utc.timestamp_millis_opt(ms).single());
    let distance = |at: DateTime<Utc>| (at - reference).num_milliseconds().unsigned_abs();
    match (as_unix, as_gps) {
        (Some(unix), Some(gps)) => Some(if distance(gps) < distance(unix) {
            gps
        } else {
            unix
        }),
        (unix, gps) => unix.or(gps),
    }
}

/// Why a fix time was not trusted, with the raw value and how far each reading
/// of it (Unix, GPS) lands from the envelope time. These are timestamps, not
/// coordinates, so they are safe in a shared capture and show which unit the
/// vehicle actually sends if it is neither of the two this decoder knows.
fn implausible_fix_time_note(raw_ms: i64, source_at: DateTime<Utc>) -> String {
    let delta = |offset_ms: i64| {
        raw_ms
            .checked_add(offset_ms)
            .and_then(|ms| Utc.timestamp_millis_opt(ms).single())
            .map_or_else(
                || "out_of_range".to_string(),
                |at| (at - source_at).num_milliseconds().to_string(),
            )
    };
    format!(
        "ignored implausible GNSS fix time (fix_time_ms={raw_ms}, unix_delta_ms={}, gps_delta_ms={})",
        delta(0),
        delta(GPS_EPOCH_OFFSET_MS - GPS_LEAP_SECONDS_MS)
    )
}

#[derive(Clone, PartialEq, ProstMessage)]
struct GearState {
    #[prost(int32, optional, tag = "1")]
    gear: Option<i32>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct OdometerState {
    #[prost(uint64, optional, tag = "1")]
    kilometers: Option<u64>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct ClosureStates {
    #[prost(message, repeated, tag = "1")]
    states: Vec<ClosureState>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct ClosureState {
    #[prost(int32, optional, tag = "1")]
    position: Option<i32>,
    #[prost(int32, optional, tag = "2")]
    state: Option<i32>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct LockStates {
    #[prost(message, repeated, tag = "1")]
    states: Vec<LockState>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct LockState {
    #[prost(int32, optional, tag = "1")]
    position: Option<i32>,
    #[prost(int32, optional, tag = "2")]
    state: Option<i32>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct TireStates {
    #[prost(message, repeated, tag = "2")]
    states: Vec<TireState>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct TireState {
    #[prost(int32, optional, tag = "1")]
    position: Option<i32>,
    #[prost(int32, optional, tag = "2")]
    status: Option<i32>,
    #[prost(double, optional, tag = "3")]
    pressure_bar: Option<f64>,
    /// The app's validity enum: 0 valid, 1 invalid. Proto3 leaves 0 off the
    /// wire, so an absent value means valid.
    #[prost(int32, optional, tag = "4")]
    validity: Option<i32>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct CabinTemperatures {
    // Tag 1 (per-seat zone temperatures) is not modelled.
    /// Outside air temperature; not sent by every vehicle.
    #[prost(float, optional, tag = "2")]
    outside_c: Option<f32>,
    #[prost(float, optional, tag = "3")]
    cabin_c: Option<f32>,
    /// The driver's set point, the same value legacy reports as
    /// cabinClimateDriverTemperature.
    #[prost(float, optional, tag = "4")]
    driver_c: Option<f32>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct PreconditioningState {
    #[prost(int32, optional, tag = "1")]
    status: Option<i32>,
    #[prost(int32, optional, tag = "2")]
    kind: Option<i32>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct DefrostState {
    #[prost(int32, optional, tag = "1")]
    status: Option<i32>,
}

/// The charge port door. Matched against legacy chargePortState on an R1S:
/// opening, open, closing, and closed changed at the same moments.
const CLOSURE_CHARGE_PORT_POSITION: i32 = 10;
/// Stateless entry that ends every R2 closure frame.
const CLOSURE_SENTINEL_POSITION: i32 = 10000;

#[cfg(test)]
pub(crate) fn decode_vehicle_telemetry(
    topic: &str,
    payload: &[u8],
    source_at: DateTime<Utc>,
    vehicle_id: Uuid,
) -> Result<Option<TelemetryEvent>> {
    decode_vehicle_telemetry_with_notes(topic, payload, source_at, vehicle_id, &mut Vec::new())
}

/// Decode one allowlisted Parallax RVM into the canonical partial event.
///
/// This is deliberately pure: callers decide how to merge and persist the
/// partial event. Unknown RVMs return `Ok(None)`, while malformed payloads or
/// values outside the documented physical/enum ranges are rejected. Entries
/// skipped for an unexpected reason while the rest of the frame still decodes
/// are described in `notes` so callers can surface them through ingestion
/// diagnostics.
pub(crate) fn decode_vehicle_telemetry_with_notes(
    topic: &str,
    payload: &[u8],
    source_at: DateTime<Utc>,
    vehicle_id: Uuid,
    notes: &mut Vec<String>,
) -> Result<Option<TelemetryEvent>> {
    let mut event = TelemetryEvent::empty(vehicle_id, source_at);
    let mut meaningful = false;
    match topic {
        "vehicle.power.state" => {
            // A frame whose state has no canonical meaning is skipped with a
            // note, not rejected: rejecting would count a valid frame as a
            // decode error.
            let value = PowerStateMessage::decode(payload)?;
            let state = match value.state {
                Some(1) => Some(PowerState::Sleep),
                Some(2) => Some(PowerState::Standby),
                Some(3) => Some(PowerState::Ready),
                Some(4) => Some(PowerState::Go),
                // 5 vehicle reset, 6 OTA update, 7 shutdown: transitional
                // states with no canonical field. They neither wake nor sleep
                // the vehicle for trip detection.
                Some(state @ 5..=7) => {
                    notes.push(format!("skipped transitional power state {state}"));
                    None
                }
                None | Some(0) => {
                    notes.push("skipped unspecified power state".into());
                    None
                }
                Some(state) => {
                    notes.push(format!("skipped unknown power state {state}"));
                    None
                }
            };
            if let Some(state) = state {
                event.power_state = Some(state);
                event.power_state_ts = Some(source_at);
                meaningful = true;
            }
        }
        "dynamics.vehicle.gnss" => {
            let value = GnssState::decode(payload)?;
            // The fix's own time is when the position and speed were true.
            // Fall back to the envelope time when it is absent or implausible.
            let fix_at = match value.fix_time_ms.filter(|ms| *ms > 0) {
                Some(raw) => match gnss_fix_time(raw, source_at).filter(|at| {
                    *at <= source_at + chrono::Duration::seconds(FIX_TIME_MAX_LEAD_SECONDS)
                        && *at >= source_at - chrono::Duration::seconds(FIX_TIME_MAX_LAG_SECONDS)
                }) {
                    Some(at) => at,
                    None => {
                        notes.push(implausible_fix_time_note(raw, source_at));
                        source_at
                    }
                },
                None => source_at,
            };
            match (value.latitude, value.longitude) {
                (Some(latitude), Some(longitude))
                    if latitude.is_finite()
                        && (-90.0..=90.0).contains(&latitude)
                        && longitude.is_finite()
                        && (-180.0..=180.0).contains(&longitude) =>
                {
                    event.latitude = Some(latitude);
                    event.longitude = Some(longitude);
                    event.location_ts = Some(fix_at);
                    meaningful = true;
                    match value.altitude_m {
                        Some(altitude)
                            if altitude.is_finite()
                                && (-1_000.0..=20_000.0).contains(&altitude) =>
                        {
                            event.altitude_m = Some(altitude);
                        }
                        Some(_) => notes.push("skipped invalid GNSS altitude".into()),
                        None => {}
                    }
                }
                (None, None) => {}
                _ => notes.push("skipped invalid or incomplete GNSS position".into()),
            }
            if let Some(speed) = value.speed_mps.map(f64::from) {
                if speed.is_finite() && (0.0..=MAX_GNSS_SPEED_MPS).contains(&speed) {
                    event.speed_mph = Some(speed * MPS_TO_MPH);
                    event.speed_mph_ts = Some(fix_at);
                    meaningful = true;
                } else {
                    notes.push("skipped invalid GNSS speed".into());
                }
            }
            if let Some(bearing) = value.bearing_deg.map(f64::from) {
                if bearing.is_finite() && (0.0..=360.0).contains(&bearing) {
                    event.heading_deg = Some(bearing % 360.0);
                    meaningful = true;
                } else {
                    notes.push("skipped invalid GNSS bearing".into());
                }
            }
            if !meaningful && notes.is_empty() {
                notes.push("skipped empty GNSS frame".into());
            }
        }
        "dynamics.vehicle.odometer" => {
            let value = OdometerState::decode(payload)?;
            match value.kilometers {
                Some(kilometers) if kilometers <= 2_000_000 => {
                    event.odometer_miles = Some(kilometers as f64 * 0.621_371_192);
                    event.odometer_miles_ts = Some(source_at);
                    meaningful = true;
                }
                Some(kilometers) => notes.push(format!("skipped invalid odometer {kilometers} km")),
                None => notes.push("skipped odometer frame with no distance".into()),
            }
        }
        "dynamics.vehicle.gear" => {
            // Gear enum as observed on an R1S by apohor/rivolt and the app:
            // 1 P, 2 R, 3 N, 4 D. Values match the legacy gearStatus strings.
            // 0 is "not defined"; proto3 leaves it off the wire, so it arrives
            // as an empty frame and is skipped rather than rejected.
            let value = GearState::decode(payload)?;
            let gear = match value.gear {
                Some(1) => Some("park"),
                Some(2) => Some("reverse"),
                Some(3) => Some("neutral"),
                Some(4) => Some("drive"),
                None | Some(0) => {
                    notes.push("skipped undefined gear".into());
                    None
                }
                Some(other) => {
                    notes.push(format!("skipped unknown gear {other}"));
                    None
                }
            };
            if let Some(gear) = gear {
                event.gear_status = Some(gear.into());
                event.gear_status_ts = Some(source_at);
                meaningful = true;
            }
        }
        drive_data::DRIVE_MODE_TOPIC => {
            if let Some(mode) = drive_data::decode_drive_mode(payload, notes)? {
                event.drive_mode = Some(mode);
                meaningful = true;
            }
        }
        "navigation.navigation_service.trip_progress" => {
            let value = NavigationTripProgress::decode(payload)?;
            let Some(fix) = value.location_fix else {
                return Ok(None);
            };
            let fix_at = match fresh_navigation_fix_time(&fix, source_at) {
                Ok(fix_at) => fix_at,
                Err(note) => {
                    notes.push(note.into());
                    return Ok(None);
                }
            };
            let position = fix
                .location
                .and_then(|location| Some((location.latitude?, location.longitude?)))
                .filter(|(latitude, longitude)| {
                    latitude.is_finite()
                        && (-90.0..=90.0).contains(latitude)
                        && longitude.is_finite()
                        && (-180.0..=180.0).contains(longitude)
                });
            let Some((latitude, longitude)) = position else {
                notes.push("skipped navigation fix with no valid position".into());
                return Ok(None);
            };
            event.latitude = Some(latitude);
            event.longitude = Some(longitude);
            event.location_ts = Some(fix_at);
            if let Some(altitude) = fix
                .altitude_m
                .filter(|altitude| altitude.is_finite() && (-1_000.0..=20_000.0).contains(altitude))
            {
                event.altitude_m = Some(altitude);
            }
            if let Some(speed) = fix
                .speed_mps
                .map(f64::from)
                .filter(|speed| speed.is_finite() && (0.0..=MAX_GNSS_SPEED_MPS).contains(speed))
            {
                event.speed_mph = Some(speed * MPS_TO_MPH);
                event.speed_mph_ts = Some(fix_at);
            }
            if let Some(bearing) = fix
                .bearing_deg
                .map(f64::from)
                .filter(|bearing| bearing.is_finite() && (0.0..=360.0).contains(bearing))
            {
                event.heading_deg = Some(bearing % 360.0);
            }
            meaningful = true;
        }
        "body.closures.states" => {
            let value = ClosureStates::decode(payload)?;
            for state in value.states {
                let Some(position) = state.position else {
                    notes.push("skipped closure entry with no position".into());
                    continue;
                };
                // Every frame ends with this marker: stateless on the R2,
                // mirroring the window state on the R1.
                if position == CLOSURE_SENTINEL_POSITION {
                    continue;
                }
                // Protobuf omits a zero status, which the app enum defines as
                // unspecified: the vehicle does not have this closure (for
                // example the side bin or tonneau on an R1S).
                let Some(status) = state.state.filter(|status| *status != 0) else {
                    continue;
                };
                if position == CLOSURE_CHARGE_PORT_POSITION {
                    // Same meaning as legacy chargePortState: open or ajar
                    // count as open; opening, closing, and closed do not.
                    if (1..=5).contains(&status) {
                        event.charge_port_open = Some(matches!(status, 1 | 3));
                        meaningful = true;
                    } else {
                        notes.push(format!(
                            "skipped charge port with unexpected state {status}"
                        ));
                    }
                    continue;
                }
                let field = closure_field(&mut event, position);
                if field.is_none() {
                    notes.push(format!(
                        "skipped unmapped closure position {position} with state {status}"
                    ));
                    continue;
                }
                // App enum: 1 OPEN, 2 CLOSE, 3 AJAR, 4 OPENING, 5 CLOSING.
                // Every state except CLOSE is "not closed", as legacy reports.
                let closed = match status {
                    2 => true,
                    1 | 3 | 4 | 5 => false,
                    other => {
                        notes.push(format!(
                            "skipped closure position {position} with unexpected state {other}"
                        ));
                        continue;
                    }
                };
                if let Some(field) = field {
                    *field = Some(closed);
                    meaningful = true;
                }
                let transition = match status {
                    3 => Some(ClosureTransition::Ajar),
                    4 => Some(ClosureTransition::Opening),
                    5 => Some(ClosureTransition::Closing),
                    _ => None,
                };
                if let (Some(transition), Some(name)) = (transition, closure_field_name(position)) {
                    event
                        .closure_transitions
                        .get_or_insert_with(Default::default)
                        .insert(name.to_owned(), transition);
                }
            }
        }
        "body.locks.states" => {
            let value = LockStates::decode(payload)?;
            for state in value.states {
                let Some(position) = state.position else {
                    notes.push("skipped lock entry with no position".into());
                    continue;
                };
                // R1 vehicles also report positions with no canonical field
                // (14, 15). Skip those entries rather than losing the other
                // locks in the same frame.
                if lock_field_name(position).is_none() {
                    notes.push(format!("skipped unmapped lock position {position}"));
                    continue;
                }
                // App enum: 1 LOCKED, 2 UNLOCKED, 3 PARTIALLY_UNLOCKED.
                let locked = match state.state {
                    Some(1) => true,
                    Some(2 | 3) => false,
                    other => {
                        let reason = other.map_or_else(
                            || "missing state".into(),
                            |s| format!("unexpected state {s}"),
                        );
                        notes.push(format!("skipped lock position {position} with {reason}"));
                        continue;
                    }
                };
                meaningful |= set_lock(&mut event, position, locked)?;
            }
        }
        "dynamics.tires.state" => {
            let value = TireStates::decode(payload)?;
            // Each tire stands alone: one tire's warning or bad reading must
            // not hide the other pressures in the frame.
            for state in value.states {
                let Some(position) = state.position.filter(|p| (1..=4).contains(p)) else {
                    notes.push(format!("skipped tire with position {:?}", state.position));
                    continue;
                };
                // An invalid reading's pressure and status are stale: record
                // only that the sensor is invalid.
                match state.validity.unwrap_or(0) {
                    0 => {}
                    1 => {
                        meaningful |= set_tire(&mut event, position, None, None, false)?;
                        continue;
                    }
                    other => {
                        notes.push(format!("skipped tire {position} with validity {other}"));
                        continue;
                    }
                }
                let pressure_bar = match state.pressure_bar {
                    Some(bar) if is_tire_pressure_no_reading_bar(bar) => {
                        notes.push(format!("tire {position} pressure no reading"));
                        None
                    }
                    Some(bar)
                        if !(bar.is_finite() && (0.0..=MAX_TIRE_PRESSURE_BAR).contains(&bar)) =>
                    {
                        notes.push(format!("skipped tire {position} invalid pressure"));
                        None
                    }
                    other => other,
                };
                let status = match state.status {
                    None => None,
                    Some(status) => {
                        let label = tire_status_label(status);
                        if label.is_none() {
                            notes.push(format!("skipped tire {position} status {status}"));
                        }
                        label
                    }
                };
                if pressure_bar.is_none() && status.is_none() {
                    continue;
                }
                meaningful |= set_tire(&mut event, position, pressure_bar, status, true)?;
            }
        }
        "comfort.cabin.cabin_temperatures" => {
            let value = CabinTemperatures::decode(payload)?;
            for (name, reading, field) in [
                ("cabin", value.cabin_c, &mut event.cabin_temp_c),
                ("driver", value.driver_c, &mut event.driver_temp_c),
                ("outside", value.outside_c, &mut event.outside_temp_c),
            ] {
                let Some(reading) = reading else { continue };
                match valid_temperature(f64::from(reading)) {
                    Some(celsius) => {
                        *field = Some(celsius);
                        meaningful = true;
                    }
                    None => notes.push(format!("skipped invalid {name} temperature")),
                }
            }
        }
        "comfort.cabin.cabin_preconditioning_status" => {
            let value = PreconditioningState::decode(payload)?;
            // The app's enum, as the same strings legacy cabinPreconditioning
            // Status reports, so both sources agree. Proto3 leaves 0 off the
            // wire: an absent status is "undefined" (no preconditioning).
            let status = match value.status.unwrap_or(0) {
                0 => Some("undefined"),
                1 => Some("initiate"),
                2 => Some("active"),
                3 => Some("active_warning"),
                4 => Some("complete_maintain"),
                5 => Some("timeout_temp_not_achieved"),
                6 => Some("error_soc_low"),
                7 => Some("error_system_fault"),
                // Shown while driving: preconditioning cannot run (#65).
                8 => Some("unavailable"),
                9 => Some("timeout_complete"),
                other => {
                    notes.push(format!("skipped unknown preconditioning status {other}"));
                    None
                }
            };
            if let Some(status) = status {
                event.cabin_precon_status = Some(status.into());
                meaningful = true;
            }
            let kind = match value.kind {
                None | Some(0) => None,
                Some(1) => Some("user_selected"),
                Some(2) => Some("screen_protection"),
                Some(3) => Some("scheduled"),
                Some(4) => Some("auto_cabin_ventilation"),
                Some(other) => {
                    notes.push(format!("skipped unknown preconditioning type {other}"));
                    None
                }
            };
            if let Some(kind) = kind {
                event.cabin_precon_type = Some(kind.into());
                meaningful = true;
            }
        }
        "comfort.cabin.defrost_defog_status" => {
            let value = DefrostState::decode(payload)?;
            let status = match value.status.unwrap_or(0) {
                // 0 is "unspecified"; proto3 leaves it off the wire, so it
                // arrives as an empty frame. Skipped, not rejected.
                0 => {
                    notes.push("skipped unspecified defrost status".into());
                    None
                }
                // The R1S reports 4 whenever legacy reports "Off"; as in
                // rivian-python-client, only 2 means defrosting.
                1 | 4 => Some(false),
                2 => Some(true),
                other => {
                    notes.push(format!("skipped unknown defrost status {other}"));
                    None
                }
            };
            if let Some(status) = status {
                event.defrost_active = Some(status);
                meaningful = true;
            }
        }
        _ => return Ok(None),
    }
    Ok(meaningful.then_some(event))
}

fn valid_temperature(value: f64) -> Option<f64> {
    (value.is_finite() && (-80.0..=100.0).contains(&value)).then_some(value)
}

/// Canonical field for a closure position, or `None` when the position has no
/// canonical field.
fn closure_field(event: &mut TelemetryEvent, position: i32) -> Option<&mut Option<bool>> {
    Some(match position {
        1 => &mut event.door_front_left_closed,
        2 => &mut event.door_front_right_closed,
        3 => &mut event.door_rear_left_closed,
        4 => &mut event.door_rear_right_closed,
        5 => &mut event.closure_frunk_closed,
        // 6 is the tailgate in the Rivian app enum (via apohor/rivolt). On
        // the R1S, 6, 8, 9, and 11 are all "not fitted", and 8 and 9 share one
        // closure detail type, so they are the R1T side bins; left before
        // right follows the door ordering. Confirm with an R1T capture.
        6 => &mut event.closure_tailgate_closed,
        7 => &mut event.closure_liftgate_closed,
        8 => &mut event.side_bin_left_closed,
        9 => &mut event.side_bin_right_closed,
        11 => &mut event.tonneau_closed,
        // Windows, confirmed window by window on both the R1S and the R2.
        12 => &mut event.window_fl_closed,
        13 => &mut event.window_fr_closed,
        14 => &mut event.window_rl_closed,
        15 => &mut event.window_rr_closed,
        // The rear drop glass in the R2 liftgate.
        16 => &mut event.window_rear_closed,
        _ => return None,
    })
}

/// Name of the canonical field a closure position maps to, for captures.
/// Must agree with `closure_field`.
fn closure_field_name(position: i32) -> Option<&'static str> {
    Some(match position {
        1 => "door_front_left_closed",
        2 => "door_front_right_closed",
        3 => "door_rear_left_closed",
        4 => "door_rear_right_closed",
        5 => "closure_frunk_closed",
        6 => "closure_tailgate_closed",
        7 => "closure_liftgate_closed",
        8 => "side_bin_left_closed",
        9 => "side_bin_right_closed",
        CLOSURE_CHARGE_PORT_POSITION => "charge_port_open",
        11 => "tonneau_closed",
        12 => "window_fl_closed",
        13 => "window_fr_closed",
        14 => "window_rl_closed",
        15 => "window_rr_closed",
        16 => "window_rear_closed",
        _ => return None,
    })
}

/// Name of the canonical field a lock position maps to, for captures.
/// Must agree with `set_lock`.
fn lock_field_name(position: i32) -> Option<&'static str> {
    Some(match position {
        1 => "door_front_left_locked",
        2 => "door_front_right_locked",
        3 => "door_rear_left_locked",
        4 => "door_rear_right_locked",
        5 => "closure_frunk_locked",
        6 => "closure_tailgate_locked",
        7 => "closure_liftgate_locked",
        8 => "side_bin_left_locked",
        9 => "side_bin_right_locked",
        _ => return None,
    })
}

fn set_lock(event: &mut TelemetryEvent, position: i32, locked: bool) -> Result<bool> {
    match position {
        1 => event.door_front_left_locked = Some(locked),
        2 => event.door_front_right_locked = Some(locked),
        3 => event.door_rear_left_locked = Some(locked),
        4 => event.door_rear_right_locked = Some(locked),
        5 => event.closure_frunk_locked = Some(locked),
        // Same positions as the closures; on the R1S they lock and unlock
        // with legacy's tailgate and side-bin lock fields.
        6 => event.closure_tailgate_locked = Some(locked),
        7 => event.closure_liftgate_locked = Some(locked),
        8 => event.side_bin_left_locked = Some(locked),
        9 => event.side_bin_right_locked = Some(locked),
        other => anyhow::bail!("unknown lock position {other}"),
    }
    Ok(true)
}

/// The tire pressure status enum as the vehicle status page shows it. Normal
/// keeps legacy's "OK"; the warnings keep their kind.
fn tire_status_label(status: i32) -> Option<&'static str> {
    Some(match status {
        1 => "OK",
        2 => "warning_hard",
        3 => "warning_soft",
        4 => "warning_puncture",
        _ => return None,
    })
}

fn set_tire(
    event: &mut TelemetryEvent,
    position: i32,
    pressure_bar: Option<f64>,
    status: Option<&str>,
    valid: bool,
) -> Result<bool> {
    let pressure_psi = pressure_bar.map(|bar| bar * PSI_PER_BAR);
    let status = status.map(str::to_owned);
    let (psi, label, validity) = match position {
        1 => (
            &mut event.tire_fl_psi,
            &mut event.tire_fl_status,
            &mut event.tire_fl_valid,
        ),
        2 => (
            &mut event.tire_fr_psi,
            &mut event.tire_fr_status,
            &mut event.tire_fr_valid,
        ),
        3 => (
            &mut event.tire_rl_psi,
            &mut event.tire_rl_status,
            &mut event.tire_rl_valid,
        ),
        4 => (
            &mut event.tire_rr_psi,
            &mut event.tire_rr_status,
            &mut event.tire_rr_valid,
        ),
        other => anyhow::bail!("unknown tire position {other}"),
    };
    if pressure_psi.is_some() {
        *psi = pressure_psi;
    }
    if status.is_some() {
        *label = status;
    }
    *validity = Some(valid);
    Ok(true)
}

#[derive(Clone, PartialEq, ProstMessage)]
struct ChargingGraphGlobal {
    #[prost(message, repeated, tag = "1")]
    segments: Vec<ChargingGraphSegment>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct ChargingGraphSegment {
    #[prost(int32, optional, tag = "1")]
    soc: Option<i32>,
    #[prost(float, optional, tag = "2")]
    power_kw: Option<f32>,
    #[prost(int64, optional, tag = "3")]
    start_unix_ms: Option<i64>,
    #[prost(int64, optional, tag = "4")]
    end_unix_ms: Option<i64>,
    #[prost(int32, optional, tag = "6")]
    state: Option<i32>,
    /// 0 historical, 1 predictive (a forecast, not an observation), 2 not
    /// charging, 3 paused.
    #[prost(int32, optional, tag = "7")]
    bar_context: Option<i32>,
}

const GRAPH_BAR_PREDICTIVE: i32 = 1;

#[derive(Clone, PartialEq, ProstMessage)]
struct ChargingTimeEstimation {
    /// 0 none, 1 valid, 2 invalid, 3 pack discharging.
    #[prost(int32, optional, tag = "1")]
    validity: Option<i32>,
    #[prost(int32, optional, tag = "2")]
    remaining_minutes: Option<i32>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct ChargingSessionPower {
    /// kW. Proto3 leaves 0 off the wire.
    #[prost(float, optional, tag = "1")]
    power_kw: Option<f32>,
}

/// The charging state enum shared by charging.session.status and the
/// breakdown: 2 connecting and 3 active mean power is flowing.
fn charging_state_is_active(state: i32) -> bool {
    matches!(state, 2 | 3)
}

#[derive(Clone, PartialEq, ProstMessage)]
struct NavigationTripProgress {
    // Tags 1-5 (arrival times, stop index, distance and duration remaining)
    // are deliberately not modelled here. This struct feeds the stored
    // position, and a field it does not model cannot fail its decode. The
    // live map reads the arrival times through `NavigationTripArrival`.
    #[prost(message, optional, tag = "6")]
    location_fix: Option<NavigationGpsFix>,
}

/// The arrival times in a progress frame, read for the live map only and
/// never stored. Decoded apart from [`NavigationTripProgress`], so an
/// unexpected shape here costs the map its live arrival time and nothing
/// else: the position fix in the same frame is still stored.
#[derive(Clone, PartialEq, ProstMessage)]
struct NavigationTripArrival {
    /// Live arrival time at the next stop.
    #[prost(message, optional, tag = "1")]
    next_waypoint_eta: Option<NavigationTimestamp>,
    /// Live arrival time at the last stop.
    #[prost(message, optional, tag = "2")]
    final_destination_eta: Option<NavigationTimestamp>,
    // Tags 3-5 (stop index, distance and duration remaining) are not modelled.
}

#[derive(Clone, PartialEq, ProstMessage)]
struct NavigationTimestamp {
    #[prost(int64, optional, tag = "1")]
    seconds: Option<i64>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct NavigationGpsFix {
    #[prost(message, optional, tag = "1")]
    location: Option<NavigationCoordinate>,
    #[prost(float, optional, tag = "2")]
    speed_mps: Option<f32>,
    #[prost(float, optional, tag = "3")]
    bearing_deg: Option<f32>,
    #[prost(int64, optional, tag = "5")]
    fix_time_ms: Option<i64>,
    #[prost(double, optional, tag = "6")]
    altitude_m: Option<f64>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct NavigationCoordinate {
    #[prost(double, optional, tag = "1")]
    latitude: Option<f64>,
    #[prost(double, optional, tag = "2")]
    longitude: Option<f64>,
}

/// After navigation ends the vehicle keeps re-sending its last progress, so a
/// fix older than this is not the vehicle's position now.
const NAVIGATION_FIX_MAX_AGE_SECONDS: i64 = 5 * 60;

/// The time of a navigation position fix, when it is recent enough to be the
/// vehicle's position now. The error is the note saying why it is not.
fn fresh_navigation_fix_time(
    fix: &NavigationGpsFix,
    source_at: DateTime<Utc>,
) -> std::result::Result<DateTime<Utc>, &'static str> {
    let fix_at = fix
        .fix_time_ms
        .filter(|ms| *ms > 0)
        .and_then(|ms| gnss_fix_time(ms, source_at))
        .ok_or("skipped navigation position without a fix time")?;
    if fix_at < source_at - chrono::Duration::seconds(NAVIGATION_FIX_MAX_AGE_SECONDS)
        || fix_at > source_at + chrono::Duration::seconds(FIX_TIME_MAX_LEAD_SECONDS)
    {
        return Err("skipped stale navigation position");
    }
    Ok(fix_at)
}

#[derive(Clone, PartialEq, ProstMessage)]
struct ChargingStatus {
    #[prost(int32, optional, tag = "1")]
    plug_connection_status: Option<i32>,
    #[prost(int32, optional, tag = "2")]
    display_status: Option<i32>,
    #[prost(int32, optional, tag = "3")]
    evse_type: Option<i32>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct ColdWeatherSoc {
    #[prost(int32, optional, tag = "1")]
    available_soc_pct: Option<i32>,
    #[prost(int32, optional, tag = "2")]
    cold_limited_soc_pct: Option<i32>,
    #[prost(float, optional, tag = "3")]
    cold_range_impact_km: Option<f32>,
}

pub async fn run(database_url: &str) -> Result<()> {
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(8)
        .connect(database_url)
        .await
        .context("connect Parallax collector to Riviamigo database")?;
    crate::db::migrations::run_current_migrations(&pool)
        .await
        .context("apply Parallax telemetry migrations")?;

    let sessions = load_sessions(&pool).await?;
    if sessions.is_empty() {
        anyhow::bail!("no enrolled vehicle credentials were found");
    }

    let mut tasks = tokio::task::JoinSet::new();
    for session in sessions {
        let pool = pool.clone();
        tasks.spawn(async move { run_vehicle(pool, session).await });
    }

    tokio::select! {
        _ = tokio::signal::ctrl_c() => {
            tracing::info!("parallax collector shutdown requested");
            tasks.abort_all();
        }
        result = tasks.join_next() => {
            match result {
                Some(Ok(Err(error))) => return Err(error),
                Some(Err(error)) => return Err(error.into()),
                _ => {}
            }
        }
    }
    Ok(())
}

async fn load_sessions(pool: &PgPool) -> Result<Vec<CollectorSession>> {
    let rows = sqlx::query_as::<_, (Uuid, String, Vec<u8>, String)>(
        r#"SELECT v.id, v.rivian_vehicle_id, c.encrypted_tokens,
                  (SELECT value FROM riviamigo.system_config WHERE key = 'age_key')
           FROM riviamigo.vehicles v
           JOIN riviamigo.vehicle_credentials c ON c.vehicle_id = v.id
           WHERE v.rivian_vehicle_id IS NOT NULL
           ORDER BY v.display_priority, v.created_at"#,
    )
    .fetch_all(pool)
    .await?;

    rows.into_iter()
        .map(|(vehicle_id, rivian_vehicle_id, encrypted, age_key)| {
            let identity = age_key
                .parse::<Identity>()
                .map_err(|_| anyhow::anyhow!("database Age identity is invalid"))?;
            let tokens = decrypt_tokens(&encrypted, &identity)?;
            tokens.validate()?;
            Ok(CollectorSession {
                vehicle_id,
                rivian_vehicle_id,
                tokens,
            })
        })
        .collect()
}

async fn run_vehicle(pool: PgPool, session: CollectorSession) -> Result<()> {
    let mut backoff = 2u64;
    let (_sessions_tx, mut active_sessions) =
        watch::channel(crate::ingestion::worker::ActiveSessionContext::default());
    let (_motion_tx, mut legacy_motion) = watch::channel(None);
    let mut seen = CollectorMemory::default();
    let session_key = rivian_ws_backoff::session_key(&session.tokens.user_session_token);
    let mut disconnects = FailureStreak::default();
    loop {
        while let Some((remaining, _)) = rivian_ws_backoff::remaining_hold(session_key) {
            tokio::time::sleep(remaining).await;
        }
        let mut context = ConnectionContext {
            active_sessions: &mut active_sessions,
            legacy_motion: &mut legacy_motion,
            telemetry_tx: None,
            seen: &mut seen,
        };
        match collect_connection_with_context(&pool, &session, &mut context).await {
            Ok(_) => {
                backoff = 2;
                let previous = disconnects.recover();
                if previous > 0 {
                    tracing::info!(vehicle_id = %session.vehicle_id, attempts = previous, "parallax collector connection restored");
                }
            }
            Err(error) => {
                record_collector_state(
                    &pool,
                    session.vehicle_id,
                    "error",
                    Some(&error.to_string()),
                )
                .await;
                if let Some(SessionHold(reason)) = error.downcast_ref::<SessionHold>().copied() {
                    rivian_ws_backoff::start_hold(session_key, reason);
                    continue;
                }
                let delay = rivian_ws_backoff::jittered_secs(backoff);
                let attempt = disconnects.record();
                if attempt == 1 {
                    tracing::warn!(
                        vehicle_id = %session.vehicle_id,
                        error = ?error,
                        retry_seconds = delay,
                        "parallax collector disconnected; reconnecting"
                    );
                } else {
                    tracing::debug!(
                        vehicle_id = %session.vehicle_id,
                        attempt,
                        error = ?error,
                        retry_seconds = delay,
                        "parallax collector disconnected; reconnecting"
                    );
                }
                tokio::time::sleep(Duration::from_secs(delay)).await;
                backoff = (backoff * 2).min(120);
            }
        }
    }
}

/// How a connection that did not fail ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ConnectionEnd {
    /// Rivian closed the socket at the end of its connection TTL.
    Renewed,
    /// The silence watchdog gave up on this socket.
    Replaced,
}

/// Per-collector state a connection borrows; it outlives one socket.
struct ConnectionContext<'a> {
    active_sessions: &'a mut watch::Receiver<crate::ingestion::worker::ActiveSessionContext>,
    legacy_motion: &'a mut watch::Receiver<Option<DateTime<Utc>>>,
    telemetry_tx: Option<&'a mpsc::Sender<ForwardedTelemetry>>,
    seen: &'a mut CollectorMemory,
}

/// How long the subscription may deliver nothing before it is re-sent on the
/// open socket. Matches Rivian's own client.
const SILENCE_RESUBSCRIBE_AFTER: Duration = Duration::from_secs(60);
/// The longest a parked vehicle's quiet subscription waits before a re-send.
/// Motion on the legacy socket cuts it back to one minute at once.
const PARKED_SILENCE_MAX: Duration = Duration::from_secs(10 * 60);
/// Re-sent subscriptions that may go unanswered before the socket is replaced.
const MAX_UNANSWERED_RESUBSCRIBES: u32 = 2;
/// While the legacy socket shows the vehicle moving, Parallax must deliver a
/// frame with a fresh vehicle timestamp within this window. Re-sent snapshots
/// prove the socket is open, not that the vehicle is still reporting (#75).
const MOVING_FRESH_DATA_WINDOW: Duration = Duration::from_secs(120);
/// A legacy motion sample this recent means the vehicle is moving.
const LEGACY_MOTION_RECENT_SECONDS: i64 = 120;
/// A frame whose vehicle timestamp is this recent is live data.
const FRESH_FRAME_MAX_AGE_SECONDS: i64 = 120;
const WATCHDOG_TICK: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WatchdogAction {
    None,
    Resubscribe,
    Reconnect,
}

/// Decides when a quiet subscription is re-sent or its socket replaced.
#[derive(Debug)]
struct SilenceWatchdog {
    last_frame: tokio::time::Instant,
    last_fresh_frame: tokio::time::Instant,
    last_recovery: Option<tokio::time::Instant>,
    unanswered: u32,
    /// Silence tolerated before a re-send. Starts at one minute and doubles
    /// while a parked vehicle answers each re-send with snapshots only, so a
    /// sleeping vehicle is not re-subscribed every minute all night.
    quiet_after: Duration,
}

impl SilenceWatchdog {
    fn new(now: tokio::time::Instant) -> Self {
        Self {
            last_frame: now,
            last_fresh_frame: now,
            last_recovery: None,
            unanswered: 0,
            quiet_after: SILENCE_RESUBSCRIBE_AFTER,
        }
    }

    /// Any frame for the subscription. Only fresh data answers a recovery
    /// while the vehicle is moving; otherwise a snapshot is enough.
    fn on_frame(&mut self, now: tokio::time::Instant, fresh: bool, moving: bool) {
        self.last_frame = now;
        if fresh || moving {
            self.quiet_after = SILENCE_RESUBSCRIBE_AFTER;
        } else if self.unanswered > 0 {
            // A re-send answered by snapshots only: the vehicle is parked.
            self.quiet_after = (self.quiet_after * 2).min(PARKED_SILENCE_MAX);
        }
        if fresh {
            self.last_fresh_frame = now;
        }
        if fresh || !moving {
            self.unanswered = 0;
        }
    }

    fn check(&mut self, now: tokio::time::Instant, moving: bool) -> WatchdogAction {
        let quiet_after = if moving {
            SILENCE_RESUBSCRIBE_AFTER
        } else {
            self.quiet_after
        };
        let silent = now.duration_since(self.last_frame) >= quiet_after;
        let stale_while_moving =
            moving && now.duration_since(self.last_fresh_frame) >= MOVING_FRESH_DATA_WINDOW;
        if !(silent || stale_while_moving) {
            return WatchdogAction::None;
        }
        if self
            .last_recovery
            .is_some_and(|at| now.duration_since(at) < SILENCE_RESUBSCRIBE_AFTER)
        {
            return WatchdogAction::None;
        }
        self.last_recovery = Some(now);
        if self.unanswered >= MAX_UNANSWERED_RESUBSCRIBES {
            WatchdogAction::Reconnect
        } else {
            self.unanswered += 1;
            WatchdogAction::Resubscribe
        }
    }
}

fn legacy_shows_motion(latest: Option<DateTime<Utc>>, now: DateTime<Utc>) -> bool {
    latest.is_some_and(|at| {
        at <= now + chrono::Duration::seconds(30)
            && now - at <= chrono::Duration::seconds(LEGACY_MOTION_RECENT_SECONDS)
    })
}

/// The id of the `generation`-th subscription on one socket. The first keeps
/// the historical id; re-sent subscriptions get a new one, because the
/// protocol does not allow an id to be reused while it may still be active.
fn subscription_id(generation: u32) -> String {
    if generation == 0 {
        SUBSCRIPTION_ID.to_owned()
    } else {
        format!("{SUBSCRIPTION_ID}-{generation}")
    }
}

async fn collect_connection_with_context(
    pool: &PgPool,
    session: &CollectorSession,
    context: &mut ConnectionContext<'_>,
) -> Result<ConnectionEnd> {
    let mut request = WS_URL.into_client_request()?;
    request
        .headers_mut()
        .insert("Sec-WebSocket-Protocol", "graphql-transport-ws".parse()?);
    request.headers_mut().insert(
        "A-Sess",
        session
            .tokens
            .app_session_token
            .parse()
            .context("invalid Rivian app session header")?,
    );
    request.headers_mut().insert(
        "U-Sess",
        session
            .tokens
            .user_session_token
            .parse()
            .context("invalid Rivian user session header")?,
    );
    if !session.tokens.csrf_token.is_empty() {
        request.headers_mut().insert(
            "Csrf-Token",
            session
                .tokens
                .csrf_token
                .parse()
                .context("invalid Rivian CSRF header")?,
        );
    }
    let session_key = rivian_ws_backoff::session_key(&session.tokens.user_session_token);
    let (mut websocket, _) = tokio_tungstenite::connect_async(request).await?;
    websocket
        .send(Message::Text(
            json!({
                "type": "connection_init",
                "payload": {
                    "client-name": "com.rivian.ios.consumer-apollo-ios",
                    "client-version": "1.13.0-1494",
                    "dc-cid": format!("m-ios-{}", Uuid::new_v4()),
                    "u-sess": session.tokens.user_session_token,
                }
            })
            .to_string()
            .into(),
        ))
        .await?;

    wait_for_ack(&mut websocket, session.vehicle_id).await?;
    let mut generation = 0u32;
    let mut current_id = subscription_id(generation);
    websocket
        .send(Message::Text(
            subscription_message(&current_id, &session.rivian_vehicle_id)
                .to_string()
                .into(),
        ))
        .await?;
    // A database hiccup must not close a live socket; the heartbeat below
    // retries the state write on its next tick.
    let mut connected_recorded = match set_collector_state(
        pool,
        session.vehicle_id,
        "connected",
        None,
    )
    .await
    {
        Ok(()) => true,
        Err(error) => {
            tracing::warn!(vehicle_id = %session.vehicle_id, error = ?error, "parallax collector state update failed");
            false
        }
    };
    ingestion_capture::record(
        session.vehicle_id,
        CaptureKind::ParallaxConnection,
        json!({ "event": "subscribed", "topics": VEHICLE_STATE_TOPICS.len() }),
    );
    tracing::info!(vehicle_id = %session.vehicle_id, "parallax subscription established");

    // Per-connection streaks: a failing frame or heartbeat warns once on this
    // socket and is quiet on repeats; a new socket starts a fresh streak.
    let mut storage_failures = FailureStreak::default();
    let mut heartbeat_failures = FailureStreak::default();
    let mut heartbeat = tokio::time::interval(HEARTBEAT_INTERVAL);
    heartbeat.tick().await;
    let mut watchdog_tick = tokio::time::interval(WATCHDOG_TICK);
    watchdog_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    watchdog_tick.tick().await;
    let mut watchdog = SilenceWatchdog::new(tokio::time::Instant::now());
    loop {
        tokio::select! {
            message = websocket.next() => {
                let Some(message) = message else {
                    anyhow::bail!("Parallax socket ended");
                };
                match message? {
                    Message::Ping(payload) => websocket.send(Message::Pong(payload)).await?,
                    Message::Text(text) => {
                        let Ok(value) = serde_json::from_str::<Value>(&text) else {
                            tracing::trace!(vehicle_id = %session.vehicle_id, bytes = text.len(), "parallax frame is not JSON; ignored");
                            continue;
                        };
                        // Frames for an earlier subscription on this socket
                        // (completed by a re-send) are ignored.
                        if value.get("id").and_then(Value::as_str) != Some(current_id.as_str()) {
                            continue;
                        }
                        match value.get("type").and_then(Value::as_str) {
                            Some("next") => {
                                let Some(envelope) =
                                    value.pointer("/payload/data/parallaxMessages")
                                else {
                                    continue;
                                };
                                rivian_ws_backoff::mark_healthy(session_key);
                                let now = Utc::now();
                                let fresh = parse_source_at(envelope.get("timestamp"))
                                    .is_some_and(|at| now - at <= chrono::Duration::seconds(FRESH_FRAME_MAX_AGE_SECONDS));
                                let moving = legacy_shows_motion(*context.legacy_motion.borrow(), now);
                                watchdog.on_frame(tokio::time::Instant::now(), fresh, moving);
                                let active = context.active_sessions.borrow_and_update().clone();
                                if let Err(error) = persist_envelope(pool, session.vehicle_id, envelope, &active, context.telemetry_tx, context.seen).await {
                                    if error.downcast_ref::<sqlx::Error>().is_some() {
                                        // A valid frame could not be stored: warn once per socket.
                                        let attempt = storage_failures.record();
                                        if attempt == 1 {
                                            tracing::warn!(vehicle_id = %session.vehicle_id, error = ?error, "parallax frame storage failed; frame skipped");
                                        } else {
                                            tracing::debug!(vehicle_id = %session.vehicle_id, attempt, error = ?error, "parallax frame storage failed; frame skipped");
                                        }
                                    } else {
                                        // Per-frame detail; the decode error counter records the total.
                                        tracing::trace!(vehicle_id = %session.vehicle_id, error = ?error, "parallax frame rejected");
                                    }
                                    if let Err(error) = sqlx::query("UPDATE riviamigo.parallax_collector_state SET decode_error_count=decode_error_count+1,last_frame_at=now(),updated_at=now() WHERE vehicle_id=$1")
                                        .bind(session.vehicle_id).execute(pool).await
                                    {
                                        tracing::debug!(vehicle_id = %session.vehicle_id, error = %error, "parallax decode error count update failed");
                                    }
                                }
                            }
                            Some("error") => {
                                ingestion_capture::record(
                                    session.vehicle_id,
                                    CaptureKind::ParallaxConnection,
                                    json!({ "event": "subscription_rejected", "generation": generation }),
                                );
                                anyhow::bail!("Parallax subscription rejected")
                            }
                            Some("complete") => {
                                ingestion_capture::record(
                                    session.vehicle_id,
                                    CaptureKind::ParallaxConnection,
                                    json!({ "event": "subscription_completed", "generation": generation }),
                                );
                                anyhow::bail!("Parallax subscription completed")
                            }
                            _ => {}
                        }
                    }
                    Message::Close(frame) => {
                        // Rivian closes every subscription when its connection
                        // TTL runs out. That is a routine renewal, not a
                        // failure: returning Ok resets the backoff so the
                        // collector resubscribes immediately instead of
                        // sitting offline for up to two minutes.
                        let renewal =
                            crate::ingestion::ws_client::is_rivian_connection_ttl_expired(frame.as_ref());
                        let hold = rivian_ws_backoff::hold_reason_for_close(frame.as_ref());
                        ingestion_capture::record(
                            session.vehicle_id,
                            CaptureKind::ParallaxConnection,
                            json!({
                                "event": if renewal { "ttl_expired" } else if hold.is_some() { "session_hold" } else { "closed" },
                                "hold_reason": hold.map(HoldReason::as_str),
                                // The close reason is provider text that can carry
                                // identifiers; the hold reason already classifies it.
                                "close_code": frame.as_ref().map(|f| u16::from(f.code)),
                            }),
                        );
                        record_collector_state(pool, session.vehicle_id, "disconnected", None).await;
                        if renewal {
                            return Ok(ConnectionEnd::Renewed);
                        }
                        if let Some(reason) = hold {
                            return Err(SessionHold(reason).into());
                        }
                        // The close reason is provider text; only the code is reported.
                        anyhow::bail!(
                            "Parallax socket closed with code {}",
                            frame.as_ref().map_or(0, |f| u16::from(f.code))
                        );
                    }
                    _ => {}
                }
            }
            _ = watchdog_tick.tick() => {
                let moving = legacy_shows_motion(*context.legacy_motion.borrow(), Utc::now());
                match watchdog.check(tokio::time::Instant::now(), moving) {
                    WatchdogAction::None => {}
                    WatchdogAction::Resubscribe => {
                        let previous = std::mem::replace(&mut current_id, {
                            generation += 1;
                            subscription_id(generation)
                        });
                        tracing::debug!(vehicle_id = %session.vehicle_id, generation, moving, "parallax subscription quiet; re-sending on the open socket");
                        ingestion_capture::record(
                            session.vehicle_id,
                            CaptureKind::ParallaxConnection,
                            json!({ "event": "resubscribed", "generation": generation, "legacy_moving": moving }),
                        );
                        websocket
                            .send(Message::Text(json!({ "id": previous, "type": "complete" }).to_string().into()))
                            .await?;
                        websocket
                            .send(Message::Text(
                                subscription_message(&current_id, &session.rivian_vehicle_id)
                                    .to_string()
                                    .into(),
                            ))
                            .await?;
                        if let Err(error) = sqlx::query("UPDATE riviamigo.parallax_collector_state SET resubscribe_count=resubscribe_count+1 WHERE vehicle_id=$1")
                            .bind(session.vehicle_id).execute(pool).await
                        {
                            tracing::debug!(vehicle_id = %session.vehicle_id, error = %error, "parallax resubscribe count update failed");
                        }
                    }
                    WatchdogAction::Reconnect => {
                        tracing::warn!(vehicle_id = %session.vehicle_id, moving, "parallax subscription stayed quiet after re-sending; replacing the socket");
                        ingestion_capture::record(
                            session.vehicle_id,
                            CaptureKind::ParallaxConnection,
                            json!({ "event": "silence_reconnect", "generation": generation, "legacy_moving": moving }),
                        );
                        if let Err(error) = websocket.close(None).await {
                            tracing::debug!(vehicle_id = %session.vehicle_id, error = %error, "parallax socket close failed");
                        }
                        return Ok(ConnectionEnd::Replaced);
                    }
                }
            }
            _ = heartbeat.tick() => {
                if connected_recorded {
                    touch_collector_heartbeat(pool, session.vehicle_id, context.seen.continuity.heard_at(), &mut heartbeat_failures).await?;
                } else {
                    // The earlier write failed: record "connected" now
                    // instead of treating the missing state as a takeover.
                    connected_recorded = match set_collector_state(pool, session.vehicle_id, "connected", None).await {
                        Ok(()) => true,
                        Err(error) => {
                            tracing::debug!(vehicle_id = %session.vehicle_id, error = ?error, "parallax connected state still not recorded");
                            false
                        }
                    };
                }
                continuity::settle_late_trips(pool, session.vehicle_id, Utc::now(), context.seen).await;
            }
        }
    }
}

/// Refresh the collector heartbeat. A database error is logged and retried on
/// the next tick rather than closing a live socket; a row that is missing or
/// no longer connected (another owner took over) still ends the connection.
async fn touch_collector_heartbeat(
    pool: &PgPool,
    vehicle_id: Uuid,
    heard_at: Option<DateTime<Utc>>,
    failures: &mut FailureStreak,
) -> Result<()> {
    let result = match sqlx::query(
        r#"UPDATE riviamigo.parallax_collector_state
           SET updated_at = now(), last_heard_at = COALESCE($2, last_heard_at)
           WHERE vehicle_id = $1 AND status = 'connected'"#,
    )
    .bind(vehicle_id)
    .bind(heard_at)
    .execute(pool)
    .await
    {
        Ok(result) => {
            let previous = failures.recover();
            if previous > 0 {
                tracing::info!(vehicle_id = %vehicle_id, attempts = previous, "parallax collector heartbeat recovered");
            }
            result
        }
        Err(error) => {
            let attempt = failures.record();
            if attempt == 1 {
                tracing::warn!(vehicle_id = %vehicle_id, error = %error, "parallax collector heartbeat failed; keeping the socket open");
            } else {
                tracing::debug!(vehicle_id = %vehicle_id, attempt, error = %error, "parallax collector heartbeat failed; keeping the socket open");
            }
            return Ok(());
        }
    };
    if result.rows_affected() != 1 {
        anyhow::bail!("Parallax collector heartbeat state is missing or disconnected");
    }
    Ok(())
}

async fn wait_for_ack<S>(websocket: &mut S, vehicle_id: Uuid) -> Result<()>
where
    S: StreamExt<Item = Result<Message, tokio_tungstenite::tungstenite::Error>>
        + SinkExt<Message, Error = tokio_tungstenite::tungstenite::Error>
        + Unpin,
{
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        let Ok(next) = tokio::time::timeout_at(deadline, websocket.next()).await else {
            ingestion_capture::record(
                vehicle_id,
                CaptureKind::ParallaxConnection,
                json!({ "event": "not_acknowledged" }),
            );
            return Err(SessionHold(HoldReason::NotAcknowledged).into());
        };
        let message = next.context("socket ended before Parallax acknowledgement")??;
        match message {
            Message::Text(text)
                if serde_json::from_str::<Value>(&text)?
                    .get("type")
                    .and_then(Value::as_str)
                    == Some("connection_ack") =>
            {
                return Ok(());
            }
            Message::Ping(payload) => websocket.send(Message::Pong(payload)).await?,
            Message::Close(frame) => {
                if let Some(reason) = rivian_ws_backoff::hold_reason_for_close(frame.as_ref()) {
                    ingestion_capture::record(
                        vehicle_id,
                        CaptureKind::ParallaxConnection,
                        json!({ "event": "session_hold", "hold_reason": reason.as_str() }),
                    );
                    return Err(SessionHold(reason).into());
                }
                // The close reason is provider text; only the code is reported.
                anyhow::bail!(
                    "Parallax socket closed before acknowledgement with code {}",
                    frame.as_ref().map_or(0, |f| u16::from(f.code))
                );
            }
            _ => {}
        }
    }
}

fn subscription_message(id: &str, vehicle_id: &str) -> Value {
    json!({
        "id": id,
        "type": "subscribe",
        "payload": {
            "operationName": "ParallaxMessages",
            "variables": { "vehicleId": vehicle_id, "rvms": VEHICLE_STATE_TOPICS },
            "query": "subscription ParallaxMessages($vehicleId: String!, $rvms: [String!]) { parallaxMessages(vehicleId: $vehicleId, rvms: $rvms) { payload timestamp rvm } }"
        }
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EnvelopeOutcome {
    Empty,
    Ignored,
    Decoded,
    Rejected,
}

impl EnvelopeOutcome {
    fn as_str(self) -> &'static str {
        match self {
            Self::Empty => "empty",
            Self::Ignored => "ignored",
            Self::Decoded => "decoded",
            Self::Rejected => "rejected",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ForwardOutcome {
    NotApplicable,
    NotAttached,
    NoCanonicalData,
    Stale,
    Enqueued,
    Full,
    Closed,
    NotEvaluated,
}

impl ForwardOutcome {
    fn as_str(self) -> &'static str {
        match self {
            Self::NotApplicable => "not_applicable",
            Self::NotAttached => "not_attached",
            Self::NoCanonicalData => "no_canonical_data",
            Self::Stale => "stale",
            Self::Enqueued => "enqueued",
            Self::Full => "full",
            Self::Closed => "closed",
            Self::NotEvaluated => "not_evaluated",
        }
    }
}

/// Facts gathered while handling one envelope, for an ingestion capture.
#[derive(Debug)]
struct EnvelopeReport {
    forward_outcome: ForwardOutcome,
    decoded: Option<Value>,
    notes: Vec<String>,
    /// A re-sent value older than the live window, forwarded as current state.
    snapshot: bool,
}

impl EnvelopeReport {
    fn new() -> Self {
        Self {
            forward_outcome: ForwardOutcome::NotApplicable,
            decoded: None,
            notes: Vec::new(),
            snapshot: false,
        }
    }
}

/// Source timestamps older than this are a snapshot Rivian re-sent (after a
/// subscribe or reconnect), not live data.
const SNAPSHOT_MIN_AGE_SECONDS: i64 = 5 * 60;
/// Vehicle clocks may run slightly ahead of ours.
const SOURCE_FUTURE_TOLERANCE_SECONDS: i64 = 30;
/// Vehicle-reported time is written at most this often.
const VEHICLE_REPORTED_WRITE_INTERVAL_SECONDS: i64 = 5;
/// Topics whose re-sent snapshot is still the vehicle's current state: they
/// report changes only, so the latest value holds until the next change. After
/// a restart mid-drive the snapshot is the only way to learn the vehicle is in
/// "go" or in gear. Measurements (position, odometer, pressures, temperatures)
/// are deliberately absent: an old reading must not pass for a new one.
fn is_state_snapshot_topic(topic: &str) -> bool {
    matches!(
        topic,
        "vehicle.power.state"
            | "dynamics.vehicle.gear"
            | drive_data::DRIVE_MODE_TOPIC
            | "body.closures.states"
            | "body.locks.states"
            | "comfort.cabin.cabin_preconditioning_status"
            | "comfort.cabin.defrost_defog_status"
    )
}

/// Re-date a snapshot as state learned now. The value's own timestamp (for
/// example `power_state_ts`) keeps the time it last changed, which trip and
/// state fusion order by; momentary closure motion is not current state.
fn relearned_snapshot(mut event: TelemetryEvent, received_at: DateTime<Utc>) -> TelemetryEvent {
    event.ts = received_at;
    event.closure_transitions = None;
    event
}

/// The last envelope handled per topic, so a snapshot Rivian re-sends after a
/// re-subscribe or reconnect is processed once.
#[derive(Debug, Default)]
pub(crate) struct CollectorMemory {
    last: std::collections::HashMap<String, (DateTime<Utc>, Vec<u8>)>,
    vehicle_reported_written: Option<DateTime<Utc>>,
    /// This vehicle's GNSS frames have carried a speed at least once.
    gnss_reports_speed: bool,
    charging: ChargingGate,
    /// The route and arrival time for the live map. Memory only.
    navigation: navigation::NavigationTracker,
    drive_data: drive_data::DriveDataMemory,
    continuity: continuity::Continuity,
}

/// Whether charging power is flowing, from charging.session.status. Power
/// readings are gated on it because they are not reset when charging stops.
#[derive(Debug, Default)]
pub(crate) struct ChargingGate {
    active: Option<bool>,
    observed_at: Option<DateTime<Utc>>,
    /// The last `charging.session.power` reading stored as a sample.
    last_power_sample: Option<(DateTime<Utc>, f64)>,
}

/// A stored power reading is kept at least this often while power flows.
const POWER_SAMPLE_INTERVAL_SECONDS: i64 = 15;
/// A change this large is stored at once, so ramps and steps keep their shape.
const POWER_SAMPLE_CHANGE_KW: f64 = 0.5;

impl ChargingGate {
    /// Whether a status frame with this timestamp is at least as new as the
    /// current state.
    fn accepts(&self, observed_at: DateTime<Utc>) -> bool {
        self.observed_at
            .is_none_or(|current| observed_at >= current)
    }

    /// Apply a status frame; frames older than the current one are ignored.
    /// Returns the previous state when it was replaced.
    fn observe(&mut self, active: bool, observed_at: DateTime<Utc>) -> Option<bool> {
        if !self.accepts(observed_at) {
            return None;
        }
        let previous = self.active;
        self.active = Some(active);
        self.observed_at = Some(observed_at);
        previous
    }

    /// Whether a power reading should be stored as a sample: the first one,
    /// one at least 15 seconds after the last stored, a change of 0.5 kW or
    /// more, or a reading older than the last stored (a late frame).
    fn wants_power_sample(&self, observed_at: DateTime<Utc>, power_kw: f64) -> bool {
        match self.last_power_sample {
            None => true,
            Some((last_at, last_kw)) => {
                observed_at < last_at
                    || (observed_at - last_at).num_seconds() >= POWER_SAMPLE_INTERVAL_SECONDS
                    || (power_kw - last_kw).abs() >= POWER_SAMPLE_CHANGE_KW
            }
        }
    }

    /// Record a stored power sample. A late frame does not move the marker back.
    fn stored_power_sample(&mut self, observed_at: DateTime<Utc>, power_kw: f64) {
        if self
            .last_power_sample
            .is_none_or(|(last_at, _)| observed_at >= last_at)
        {
            self.last_power_sample = Some((observed_at, power_kw));
        }
    }
}

/// Store one measured charging-power reading. Keyed by vehicle and vehicle
/// timestamp, so a re-sent frame is stored once.
async fn insert_power_sample(
    pool: &PgPool,
    vehicle_id: Uuid,
    session_id: Option<Uuid>,
    power_kw: f64,
    source_at: DateTime<Utc>,
) -> Result<()> {
    sqlx::query(
        r#"INSERT INTO timeseries.parallax_charge_power_samples
               (vehicle_id, source_at, power_kw, charge_session_id, schema_version)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (vehicle_id, source_at) DO NOTHING"#,
    )
    .bind(vehicle_id)
    .bind(source_at)
    .bind(power_kw)
    .bind(session_id)
    .bind(SCHEMA_VERSION)
    .execute(pool)
    .await?;
    Ok(())
}

impl CollectorMemory {
    /// Whether this exact payload with this exact vehicle timestamp was
    /// already handled for the topic.
    fn is_repeat(&self, topic: &str, source_at: DateTime<Utc>, hash: &[u8]) -> bool {
        self.last
            .get(topic)
            .is_some_and(|(at, seen)| *at == source_at && seen.as_slice() == hash)
    }

    /// Record a handled envelope. Called only once it was fully handled, so a
    /// failed write or a full worker channel is retried on the next re-send.
    fn remember(&mut self, topic: &str, source_at: DateTime<Utc>, hash: &[u8]) {
        self.last
            .insert(topic.to_owned(), (source_at, hash.to_vec()));
    }

    /// Proto3 leaves a zero speed off the wire. Once this vehicle has shown
    /// that its GNSS frames carry speed, a positioned fix without one means
    /// stopped (0), so the latest speed does not stay at the last moving
    /// value. Before that, absence stays "not reported", so a vehicle that
    /// never sends speed keeps its derived estimate.
    fn complete_gnss_speed(&mut self, mut event: TelemetryEvent) -> TelemetryEvent {
        if event.speed_mph.is_some() {
            self.gnss_reports_speed = true;
        } else if self.gnss_reports_speed && event.location_ts.is_some() {
            event.speed_mph = Some(0.0);
            event.speed_mph_ts = event.location_ts;
        }
        event
    }

    /// Whether the newest vehicle timestamp advanced enough to be written.
    fn vehicle_reported_advanced(&mut self, source_at: DateTime<Utc>) -> bool {
        if self.vehicle_reported_written.is_some_and(|written| {
            source_at < written + chrono::Duration::seconds(VEHICLE_REPORTED_WRITE_INTERVAL_SECONDS)
        }) {
            return false;
        }
        self.vehicle_reported_written = Some(source_at);
        true
    }
}

/// Raw payload bytes kept in a capture, per envelope.
const CAPTURE_PAYLOAD_MAX_BYTES: usize = 4096;

/// Raw payloads are captured only for topics that cannot carry location,
/// place names, a driver's profile, a trailer's (its other fields are not
/// known), or network identity, so a capture stays shareable.
fn capture_payload_allowed(topic: &str) -> bool {
    !matches!(
        topic,
        "dynamics.vehicle.gnss"
            | "vehicle.network.state"
            | "navigation.navigation_service.trip_progress"
            | "navigation.navigation_service.trip_info"
            | drive_data::ACTIVE_USER_TOPIC
            | drive_data::TRAILER_TOPIC
    )
}

/// Whether a progress frame shows the vehicle is driving its route right now:
/// the frame itself is current, and so is the position fix inside it. The
/// vehicle keeps re-sending its last progress after navigation ends, with a
/// new frame time around the old fix.
fn confirms_navigation(
    progress: &NavigationTripProgress,
    source_at: DateTime<Utc>,
    received_at: DateTime<Utc>,
) -> bool {
    let current = source_at >= received_at - chrono::Duration::seconds(SNAPSHOT_MIN_AGE_SECONDS);
    current
        && progress
            .location_fix
            .as_ref()
            .is_some_and(|fix| fresh_navigation_fix_time(fix, source_at).is_ok())
}

/// Publish what a navigation frame changed, log the start and end of
/// navigation, and describe the frame in a running capture. Only counts are
/// logged or captured: the route itself goes to the live socket and nowhere
/// else.
fn apply_navigation(
    vehicle_id: Uuid,
    tracker: &navigation::NavigationTracker,
    outcome: navigation::NavigationOutcome,
    report: &mut EnvelopeReport,
    capturing: bool,
) {
    match outcome.transition {
        Some(navigation::NavigationTransition::Started) => {
            tracing::info!(vehicle_id = %vehicle_id, "navigation started");
        }
        Some(navigation::NavigationTransition::Ended) => {
            tracing::info!(vehicle_id = %vehicle_id, "navigation ended");
        }
        None => {}
    }
    if outcome.summary["navigation"] == "route" {
        tracing::debug!(vehicle_id = %vehicle_id, summary = %outcome.summary, "navigation route received");
    }
    if outcome.changed {
        live_navigation::publish(vehicle_id, tracker.snapshot());
    }
    if capturing {
        let decoded = report.decoded.get_or_insert_with(|| json!({}));
        if let (Some(decoded), Value::Object(summary)) = (decoded.as_object_mut(), outcome.summary)
        {
            decoded.extend(summary);
        }
    }
}

/// Every entry of a body frame with the canonical field it maps to (or
/// `null`), so a capture shows positions the decoder does not know.
fn body_entries(topic: &str, payload: &[u8]) -> Option<Value> {
    let entries: Vec<(Option<i32>, Option<i32>, Option<&'static str>)> = match topic {
        "body.closures.states" => ClosureStates::decode(payload)
            .ok()?
            .states
            .into_iter()
            .map(|entry| {
                let field = entry.position.and_then(closure_field_name);
                (entry.position, entry.state, field)
            })
            .collect(),
        "body.locks.states" => LockStates::decode(payload)
            .ok()?
            .states
            .into_iter()
            .map(|entry| {
                let field = entry.position.and_then(lock_field_name);
                (entry.position, entry.state, field)
            })
            .collect(),
        _ => return None,
    };
    Some(Value::Array(
        entries
            .into_iter()
            .map(|(position, state, field)| {
                json!({ "position": position, "state": state, "field": field })
            })
            .collect(),
    ))
}

fn capture_envelope(
    vehicle_id: Uuid,
    topic: &str,
    payload: Option<&[u8]>,
    received_at: DateTime<Utc>,
    source_at: DateTime<Utc>,
    outcome: &str,
    report: &EnvelopeReport,
) {
    let mut fields = json!({
        "topic": topic,
        "source_at": source_at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        "source_age_ms": (received_at - source_at).num_milliseconds(),
        "payload_bytes": payload.map(<[u8]>::len),
        "outcome": outcome,
        "forward_outcome": report.forward_outcome.as_str(),
    });
    if report.snapshot {
        fields["snapshot"] = Value::from(true);
    }
    if let Some(payload) = payload {
        if capture_payload_allowed(topic) {
            let kept = &payload[..payload.len().min(CAPTURE_PAYLOAD_MAX_BYTES)];
            fields["payload_hex"] = Value::from(hex::encode(kept));
            if kept.len() < payload.len() {
                fields["payload_truncated"] = Value::from(true);
            }
        }
        if let Some(entries) = body_entries(topic, payload) {
            fields["entries"] = entries;
        }
    }
    if let Some(decoded) = &report.decoded {
        fields["decoded"] = decoded.clone();
    }
    if !report.notes.is_empty() {
        fields["notes"] = json!(report.notes);
    }
    ingestion_capture::record(vehicle_id, CaptureKind::ParallaxEnvelope, fields);
}

fn is_canonical_telemetry_topic(topic: &str) -> bool {
    matches!(
        topic,
        "vehicle.power.state"
            | "dynamics.vehicle.gnss"
            | "dynamics.vehicle.odometer"
            | "dynamics.vehicle.gear"
            | drive_data::DRIVE_MODE_TOPIC
            | "body.closures.states"
            | "body.locks.states"
            | "dynamics.tires.state"
            | "comfort.cabin.cabin_temperatures"
            | "comfort.cabin.cabin_preconditioning_status"
            | "comfort.cabin.defrost_defog_status"
            | "navigation.navigation_service.trip_progress"
    )
}

async fn persist_envelope(
    pool: &PgPool,
    vehicle_id: Uuid,
    envelope: &Value,
    active_session: &crate::ingestion::worker::ActiveSessionContext,
    telemetry_tx: Option<&mpsc::Sender<ForwardedTelemetry>>,
    seen: &mut CollectorMemory,
) -> Result<()> {
    let topic = envelope
        .get("rvm")
        .and_then(Value::as_str)
        .context("missing RVM topic")?;
    let capturing = ingestion_capture::is_capturing(vehicle_id);
    let received_at = Utc::now();
    let reported_at = parse_source_at(envelope.get("timestamp"));
    let source_at = reported_at.unwrap_or(received_at);
    // The server can send unsolicited data. Only the exact subscription
    // allowlist may reach a decoder or persistence branch.
    if !is_allowlisted_topic(topic) {
        if capturing {
            capture_envelope(
                vehicle_id,
                topic,
                None,
                received_at,
                source_at,
                "not_allowlisted",
                &EnvelopeReport::new(),
            );
        }
        return Ok(());
    }
    let mut report = EnvelopeReport::new();
    let payload = match envelope
        .get("payload")
        .and_then(Value::as_str)
        .context("missing Parallax payload")
        .and_then(|encoded| BASE64.decode(encoded).map_err(Into::into))
    {
        Ok(payload) => payload,
        Err(error) => {
            if capturing {
                report.forward_outcome = ForwardOutcome::NotEvaluated;
                report.notes.push(error.to_string());
                capture_envelope(
                    vehicle_id,
                    topic,
                    None,
                    received_at,
                    source_at,
                    EnvelopeOutcome::Rejected.as_str(),
                    &report,
                );
            }
            return Err(error);
        }
    };
    // Before the repeat check: a state re-sent unchanged is what tells that it
    // held while the feed was down.
    continuity::record_heard(pool, vehicle_id, received_at, seen).await;
    let payload_hash = Sha256::digest(&payload).to_vec();
    if seen.is_repeat(topic, source_at, &payload_hash) {
        // Already handled: Rivian re-sends the latest value of every topic on
        // each subscribe, with its original timestamp.
        if capturing {
            capture_envelope(
                vehicle_id,
                topic,
                Some(&payload),
                received_at,
                source_at,
                "duplicate",
                &report,
            );
        }
        return Ok(());
    }
    if let Some(reported_at) = reported_at.filter(|at| {
        *at <= received_at + chrono::Duration::seconds(SOURCE_FUTURE_TOLERANCE_SECONDS)
    }) {
        continuity::record_news(pool, vehicle_id, reported_at, received_at, seen).await;
        continuity::record_vehicle_reported(pool, vehicle_id, reported_at, seen).await;
    }
    let result = persist_allowlisted_envelope(
        pool,
        vehicle_id,
        topic,
        &payload,
        received_at,
        source_at,
        active_session,
        telemetry_tx,
        &mut report,
        capturing,
        seen,
    )
    .await;
    if result.is_ok()
        && !matches!(
            report.forward_outcome,
            ForwardOutcome::Full | ForwardOutcome::Closed
        )
    {
        seen.remember(topic, source_at, &payload_hash);
    }
    if capturing {
        if let Err(error) = &result {
            report.notes.push(error.to_string());
        }
        capture_envelope(
            vehicle_id,
            topic,
            Some(&payload),
            received_at,
            source_at,
            result
                .as_ref()
                .copied()
                .unwrap_or(EnvelopeOutcome::Rejected)
                .as_str(),
            &report,
        );
    }
    result.map(|_| ())
}

#[allow(clippy::too_many_arguments)]
async fn persist_allowlisted_envelope(
    pool: &PgPool,
    vehicle_id: Uuid,
    topic: &str,
    payload: &[u8],
    received_at: DateTime<Utc>,
    source_at: DateTime<Utc>,
    active_session: &crate::ingestion::worker::ActiveSessionContext,
    telemetry_tx: Option<&mpsc::Sender<ForwardedTelemetry>>,
    report: &mut EnvelopeReport,
    capturing: bool,
    memory: &mut CollectorMemory,
) -> Result<EnvelopeOutcome> {
    let hash = Sha256::digest(payload).to_vec();
    let associated_session = matching_active_session(active_session, source_at);

    // The canonical worker owns merging and persistence. A full or closed
    // channel must never interrupt this companion's independent storage path.
    let mut canonical_outcome = None;
    if is_canonical_telemetry_topic(topic) {
        report.forward_outcome = ForwardOutcome::NotEvaluated;
        let decoded = decode_vehicle_telemetry_with_notes(
            topic,
            payload,
            source_at,
            vehicle_id,
            &mut report.notes,
        );
        match decoded {
            Ok(Some(event)) => {
                let event = if topic == "dynamics.vehicle.gnss" {
                    memory.complete_gnss_speed(event)
                } else {
                    event
                };
                canonical_outcome = Some(EnvelopeOutcome::Decoded);
                if capturing {
                    report.decoded = Some(ingestion_capture::present_fields(&event));
                }
                let future = source_at
                    > received_at + chrono::Duration::seconds(SOURCE_FUTURE_TOLERANCE_SECONDS);
                let old =
                    source_at < received_at - chrono::Duration::seconds(SNAPSHOT_MIN_AGE_SECONDS);
                let event = if old && is_state_snapshot_topic(topic) {
                    report.snapshot = true;
                    relearned_snapshot(event, received_at)
                } else {
                    event
                };
                if future || (old && !report.snapshot) {
                    report.forward_outcome = ForwardOutcome::Stale;
                } else if let Some(telemetry_tx) = telemetry_tx {
                    match telemetry_tx.try_send(ForwardedTelemetry {
                        topic: topic.to_owned(),
                        event,
                        snapshot: report.snapshot,
                        source_at,
                    }) {
                        Ok(()) => report.forward_outcome = ForwardOutcome::Enqueued,
                        Err(error) => {
                            let (reason, outcome) = match &error {
                                mpsc::error::TrySendError::Full(_) => {
                                    ("full", ForwardOutcome::Full)
                                }
                                mpsc::error::TrySendError::Closed(_) => {
                                    ("closed", ForwardOutcome::Closed)
                                }
                            };
                            report.forward_outcome = outcome;
                            let count = TELEMETRY_FORWARD_DROP_LOG_COUNT
                                .fetch_add(1, Ordering::Relaxed)
                                + 1;
                            tracing::trace!(
                                vehicle_id = %vehicle_id,
                                topic,
                                reason,
                                "parallax telemetry dropped before canonical worker"
                            );
                            // Sampled: the first drop and each power of two
                            // after it, so a stalled worker stays visible.
                            if count == 1 || count.is_power_of_two() {
                                tracing::warn!(
                                    vehicle_id = %vehicle_id,
                                    topic,
                                    reason,
                                    count,
                                    "parallax telemetry dropped before canonical worker"
                                );
                            }
                        }
                    }
                } else {
                    report.forward_outcome = ForwardOutcome::NotAttached;
                }
            }
            Ok(None) => {
                canonical_outcome = Some(if report.notes.is_empty() {
                    EnvelopeOutcome::Empty
                } else {
                    EnvelopeOutcome::Ignored
                });
                report.forward_outcome = ForwardOutcome::NoCanonicalData;
            }
            Err(error) => {
                anyhow::bail!("typed Parallax decoder rejected topic {topic}: {error:#}");
            }
        }
    }

    // A frame dated ahead of the clock must not keep navigation alive longer.
    let navigation_at = source_at.min(received_at);
    if topic == navigation::TRIP_PROGRESS_TOPIC {
        // Decoded again for the live map. The vehicle re-sends its last
        // progress after navigation ends, so only a current frame with a
        // fresh position fix counts.
        let progress = NavigationTripProgress::decode(payload)?;
        let confirms = confirms_navigation(&progress, source_at, received_at);
        // The arrival times are a convenience for the map: when they cannot
        // be read, the route stays up with its planned arrival time.
        let arrival = NavigationTripArrival::decode(payload).unwrap_or_else(|_| {
            report
                .notes
                .push("skipped navigation arrival times that could not be read".into());
            NavigationTripArrival::default()
        });
        let outcome = memory
            .navigation
            .observe_trip_progress(&arrival, navigation_at, confirms);
        apply_navigation(vehicle_id, &memory.navigation, outcome, report, capturing);
    }

    match topic {
        navigation::TRIP_INFO_TOPIC => {
            let outcome =
                memory
                    .navigation
                    .observe_trip_info(payload, navigation_at, &mut report.notes)?;
            apply_navigation(vehicle_id, &memory.navigation, outcome, report, capturing);
            // The comparison is a convenience: a plan that cannot be read
            // leaves the live route as it is.
            match drive_data::decode_plan(payload) {
                Ok(plan) => {
                    memory
                        .drive_data
                        .store_plan(pool, vehicle_id, &plan, navigation_at)
                        .await?;
                }
                Err(_) => report
                    .notes
                    .push("skipped navigation plan figures that could not be read".into()),
            }
        }
        "vehicle.network.state" => {
            let value = NetworkState::decode(payload)?;
            let wifi = value.wifi.unwrap_or_default();
            let cellular = value.cellular.unwrap_or_default();
            let rssi = without_signal_sentinel(wifi.rssi_dbm);
            let cellular_signal = without_signal_sentinel(cellular.signal_dbm);
            sqlx::query(
                r#"INSERT INTO timeseries.parallax_network_samples
                   (vehicle_id, source_at, received_at, payload_hash, overall_state,
                    active_transport, wifi_status, wifi_connected, wifi_rssi_dbm,
                    wifi_link_speed_mbps, wifi_frequency_mhz, wifi_channel_width_mhz,
                    cellular_access_technology, cellular_signal_dbm, schema_version)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
                   ON CONFLICT DO NOTHING"#,
            )
            .bind(vehicle_id)
            .bind(source_at)
            .bind(received_at)
            .bind(hash)
            .bind(value.overall_state)
            .bind(value.active_transport)
            .bind(wifi.status)
            .bind(wifi.status == Some(2) && rssi.is_some())
            .bind(rssi)
            .bind(wifi.link_speed_mbps)
            .bind(wifi.frequency_mhz)
            .bind(wifi.channel_width_mhz)
            .bind(cellular.access_technology.filter(|v| v.len() <= 16))
            .bind(cellular_signal)
            .bind(SCHEMA_VERSION)
            .execute(pool)
            .await?;
        }
        "dynamics.vehicle.efficiency" => {
            let value = EfficiencyState::decode(payload)?;
            let ranges: BTreeMap<String, i32> = value
                .mode_ranges
                .into_iter()
                .filter_map(|item| Some((item.mode?.to_string(), item.full_charge_range_km?)))
                .collect();
            sqlx::query(
                r#"INSERT INTO timeseries.parallax_efficiency_samples
                   (vehicle_id, source_at, received_at, payload_hash, reference_wh_per_km,
                    learned_wh_per_km, mode_ranges_km, schema_version)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING"#,
            )
            .bind(vehicle_id)
            .bind(source_at)
            .bind(received_at)
            .bind(hash)
            .bind(value.reference_wh_per_km)
            .bind(value.learned_wh_per_km)
            .bind(sqlx::types::Json(ranges))
            .bind(SCHEMA_VERSION)
            .execute(pool)
            .await?;
        }
        "dynamics.vehicle.mass_estimate" => {
            let value = MassEstimate::decode(payload)?;
            if let Some(mass) = value
                .estimated_mass_kg
                .filter(|mass| (1000..=10_000).contains(mass))
            {
                sqlx::query(
                    r#"INSERT INTO timeseries.parallax_mass_samples
                       (vehicle_id, source_at, received_at, payload_hash, estimated_mass_kg, schema_version)
                       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING"#,
                )
                .bind(vehicle_id).bind(source_at).bind(received_at).bind(hash)
                .bind(mass).bind(SCHEMA_VERSION).execute(pool).await?;
            }
        }
        "energy_edge_compute.graphs.parked_energy_distributions" => {
            let value = ParkedEnergyDistributions::decode(payload)?;
            for (window, sample) in [
                ("24h", value.hours_24),
                ("8h", value.hours_8),
                ("since_parked", value.since_parked),
            ] {
                if let Some(sample) = sample {
                    persist_parked_window(
                        pool,
                        vehicle_id,
                        source_at,
                        received_at,
                        &hash,
                        window,
                        sample,
                    )
                    .await?;
                }
            }
        }
        "energy_edge_compute.graphs.charge_session_breakdown" => {
            let value = ChargeBreakdown::decode(payload)?;
            let total_kwh = f64_opt(value.total_kwh).filter(|v| v.is_finite() && *v >= 0.0);
            let pack_kwh = f64_opt(value.pack_kwh).filter(|v| *v >= 0.0);
            let thermal_kwh = f64_opt(value.thermal_kwh).filter(|v| *v >= 0.0);
            let duration_minutes = value.active_charging_minutes.filter(|v| *v >= 0);
            // The last breakdown before charging stops keeps its power, so it
            // counts only while charging.session.status says power flows.
            // Before any status arrives, the frame's own state decides.
            let flowing = memory
                .charging
                .active
                .unwrap_or_else(|| value.charging_state.is_some_and(charging_state_is_active));
            let current_power_kw = value
                .current_power_kw
                .map(f64::from)
                .filter(|v| v.is_finite() && (0.0..=500.0).contains(v))
                .filter(|_| flowing);
            if total_kwh.is_none() && current_power_kw.is_none() && value.charging_state.is_none() {
                record_empty_frame(pool, vehicle_id).await?;
                return Ok(EnvelopeOutcome::Empty);
            }
            sqlx::query(
                r#"INSERT INTO timeseries.parallax_charge_breakdown_samples
                   (vehicle_id, source_at, received_at, payload_hash, charge_session_id, total_kwh, pack_kwh,
                    thermal_kwh, duration_minutes, charging_state, completion_state, schema_version, power_kw)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT DO NOTHING"#,
            )
            .bind(vehicle_id)
            .bind(source_at)
            .bind(received_at)
            .bind(hash)
            .bind(associated_session)
            .bind(total_kwh)
            .bind(pack_kwh)
            .bind(thermal_kwh)
            .bind(duration_minutes)
            .bind(value.charging_state)
            .bind(None::<i32>)
            .bind(SCHEMA_VERSION)
            .bind(current_power_kw)
            .execute(pool)
            .await?;
            if let Some(session_id) = associated_session {
                if pack_kwh.is_some() || thermal_kwh.is_some() {
                    // Where the energy went so far, beside the total below.
                    sqlx::query(
                        "UPDATE riviamigo.charge_sessions SET
                             parallax_pack_energy_kwh=COALESCE($1,parallax_pack_energy_kwh),
                             parallax_pack_energy_observed_at=CASE WHEN $1 IS NULL THEN parallax_pack_energy_observed_at ELSE $5 END,
                             parallax_thermal_energy_kwh=COALESCE($2,parallax_thermal_energy_kwh),
                             parallax_thermal_energy_observed_at=CASE WHEN $2 IS NULL THEN parallax_thermal_energy_observed_at ELSE $5 END
                         WHERE id=$3 AND vehicle_id=$4 AND ended_at IS NULL
                           AND $5>=COALESCE(GREATEST(parallax_pack_energy_observed_at,parallax_thermal_energy_observed_at),$5)",
                    )
                    .bind(pack_kwh)
                    .bind(thermal_kwh)
                    .bind(session_id)
                    .bind(vehicle_id)
                    .bind(source_at)
                    .execute(pool)
                    .await?;
                }
                if let Some(total_kwh) = total_kwh {
                    sqlx::query("UPDATE riviamigo.charge_sessions SET parallax_total_charged_kwh=$1,parallax_total_energy_observed_at=$4 WHERE id=$2 AND vehicle_id=$3 AND ended_at IS NULL AND (parallax_total_energy_observed_at IS NULL OR $4>=parallax_total_energy_observed_at)")
                        .bind(total_kwh).bind(session_id).bind(vehicle_id).bind(source_at).execute(pool).await?;
                }
                if let Some(power_kw) = current_power_kw {
                    update_parallax_power(pool, vehicle_id, session_id, power_kw, source_at)
                        .await?;
                }
            }
        }
        drive_data::BATTERY_STATE_TOPIC => {
            let reading = match drive_data::decode_battery(payload, &mut report.notes) {
                Ok(v) => v,
                Err(error) => {
                    tracing::trace!(vehicle_id = %vehicle_id, topic, error = %error, "parallax frame did not decode");
                    record_decode_error(pool, vehicle_id).await?;
                    return Ok(EnvelopeOutcome::Rejected);
                }
            };
            drive_data::note_missing_temperature(vehicle_id, payload);
            if reading.is_empty() {
                record_empty_frame(pool, vehicle_id).await?;
                return Ok(EnvelopeOutcome::Empty);
            }
            if capturing {
                report.decoded = Some(json!(reading));
            }
            memory
                .drive_data
                .store_battery(pool, vehicle_id, &reading, source_at.min(received_at))
                .await?;
            if let (Some(session_id), Some(capacity)) = (associated_session, reading.capacity_kwh) {
                sqlx::query("UPDATE riviamigo.charge_sessions SET parallax_pack_capacity_kwh=$1,parallax_pack_capacity_observed_at=$4 WHERE id=$2 AND vehicle_id=$3 AND ended_at IS NULL AND (parallax_pack_capacity_observed_at IS NULL OR $4>=parallax_pack_capacity_observed_at)")
                    .bind(capacity).bind(session_id).bind(vehicle_id).bind(source_at).execute(pool).await?;
            }
        }
        "energy_edge_compute.graphs.charging_graph_global" => {
            let value = match ChargingGraphGlobal::decode(payload) {
                Ok(v) => v,
                Err(error) => {
                    tracing::trace!(vehicle_id = %vehicle_id, topic, error = %error, "parallax frame did not decode");
                    record_decode_error(pool, vehicle_id).await?;
                    return Ok(EnvelopeOutcome::Rejected);
                }
            };
            let mut persisted = 0usize;
            let mut latest_power: Option<(DateTime<Utc>, f64)> = None;
            for (index, segment) in value.segments.into_iter().enumerate() {
                // A predictive bar is the vehicle's forecast, not an
                // observed point on the charging curve.
                if segment.bar_context == Some(GRAPH_BAR_PREDICTIVE) {
                    continue;
                }
                let Some(ms) = segment.start_unix_ms else {
                    continue;
                };
                let Some(ts) = Utc.timestamp_millis_opt(ms).single() else {
                    continue;
                };
                let power_kw = segment
                    .power_kw
                    .filter(|v| v.is_finite() && (0.0..=500.0).contains(v));
                let soc = segment.soc.filter(|v| (0..=100).contains(v));
                if power_kw.is_none() && soc.is_none() {
                    continue;
                }
                if let Some(power) = power_kw {
                    if latest_power.is_none_or(|(latest_ts, _)| ts >= latest_ts) {
                        latest_power = Some((ts, f64::from(power)));
                    }
                }
                let session_id = matching_active_session(active_session, ts);
                sqlx::query("INSERT INTO timeseries.parallax_charge_curve_points (vehicle_id,source_at,segment_index,charge_session_id,power_kw,soc,delivered_energy_kwh,received_at,schema_version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING")
                        .bind(vehicle_id).bind(ts).bind(index as i32).bind(session_id)
                        .bind(power_kw.map(f64::from)).bind(soc.map(f64::from))
                        .bind(None::<f64>).bind(received_at).bind(SCHEMA_VERSION)
                        .execute(pool).await?;
                persisted += 1;
            }
            if persisted == 0 {
                record_empty_frame(pool, vehicle_id).await?;
                return Ok(EnvelopeOutcome::Empty);
            }
            if let Some((observed_at, power)) =
                latest_power.filter(|_| memory.charging.active != Some(false))
            {
                if let Some(session_id) = matching_active_session(active_session, observed_at) {
                    update_parallax_power(pool, vehicle_id, session_id, power, observed_at).await?;
                }
            }
        }
        "charging.session.time_estimation" => {
            let value = match ChargingTimeEstimation::decode(payload) {
                Ok(v) => v,
                Err(error) => {
                    tracing::trace!(vehicle_id = %vehicle_id, topic, error = %error, "parallax frame did not decode");
                    record_decode_error(pool, vehicle_id).await?;
                    return Ok(EnvelopeOutcome::Rejected);
                }
            };
            // Only a valid estimate is used; invalid and pack-discharging
            // estimates carry no meaningful time.
            let Some(minutes) = value
                .remaining_minutes
                .filter(|v| (0..=2_880).contains(v))
                .filter(|_| value.validity == Some(1))
            else {
                record_empty_frame(pool, vehicle_id).await?;
                return Ok(EnvelopeOutcome::Empty);
            };
            if let Some(session_id) = associated_session {
                sqlx::query("UPDATE riviamigo.charge_sessions SET parallax_time_remaining_minutes=$1,parallax_time_observed_at=$4 WHERE id=$2 AND vehicle_id=$3 AND ended_at IS NULL AND (parallax_time_observed_at IS NULL OR $4>=parallax_time_observed_at)")
                    .bind(minutes).bind(session_id).bind(vehicle_id).bind(source_at).execute(pool).await?;
            }
        }
        "charging.session.status" => {
            let value = match ChargingStatus::decode(payload) {
                Ok(v) => v,
                Err(error) => {
                    tracing::trace!(vehicle_id = %vehicle_id, topic, error = %error, "parallax frame did not decode");
                    record_decode_error(pool, vehicle_id).await?;
                    return Ok(EnvelopeOutcome::Rejected);
                }
            };
            if value.plug_connection_status.is_none()
                && value.display_status.is_none()
                && value.evse_type.is_none()
            {
                record_empty_frame(pool, vehicle_id).await?;
                return Ok(EnvelopeOutcome::Empty);
            }
            // The reliable source for whether power is flowing: a stopped
            // charge does not send a final zero power reading.
            let unplugged = value.plug_connection_status == Some(1);
            let flowing = !unplugged && value.display_status.is_some_and(charging_state_is_active);
            if memory.charging.accepts(source_at) {
                // Zero the live power first: if that write fails, the gate
                // stays open so the re-sent status retries it.
                if memory.charging.active == Some(true) && !flowing {
                    // A stopped charge sends no final zero reading, so the
                    // stored series ends here explicitly.
                    insert_power_sample(pool, vehicle_id, associated_session, 0.0, source_at)
                        .await?;
                    memory.charging.stored_power_sample(source_at, 0.0);
                    if let Some(session_id) = associated_session {
                        update_parallax_power(pool, vehicle_id, session_id, 0.0, source_at).await?;
                    }
                }
                memory.charging.observe(flowing, source_at);
            }
            if let Some(session_id) = associated_session {
                let state = format!(
                    "plug={};display={};evse={}",
                    value
                        .plug_connection_status
                        .map_or_else(|| "unknown".into(), |v| v.to_string()),
                    value
                        .display_status
                        .map_or_else(|| "unknown".into(), |v| v.to_string()),
                    value
                        .evse_type
                        .map_or_else(|| "unknown".into(), |v| v.to_string()),
                );
                // The EVSE type names AC or DC outright, so it replaces any
                // rate-based guess.
                let charger_type =
                    crate::services::charge_sessions::charger_type_from_evse(value.evse_type);
                sqlx::query("UPDATE riviamigo.charge_sessions SET parallax_charger_status=$1,parallax_status_observed_at=$4,charger_type=COALESCE($5,charger_type) WHERE id=$2 AND vehicle_id=$3 AND ended_at IS NULL AND (parallax_status_observed_at IS NULL OR $4>=parallax_status_observed_at)")
                    .bind(state).bind(session_id).bind(vehicle_id).bind(source_at).bind(charger_type).execute(pool).await?;
            }
        }
        "charging.session.power" => {
            let value = ChargingSessionPower::decode(payload)?;
            // Only while charging.session.status says power is flowing; the
            // last reading is not reset to zero when charging stops.
            if memory.charging.active != Some(true) {
                record_empty_frame(pool, vehicle_id).await?;
                return Ok(EnvelopeOutcome::Ignored);
            }
            let Some(power_kw) = Some(f64::from(value.power_kw.unwrap_or(0.0)))
                .filter(|v| v.is_finite() && (0.0..=500.0).contains(v))
            else {
                record_decode_error(pool, vehicle_id).await?;
                return Ok(EnvelopeOutcome::Rejected);
            };
            if memory.charging.wants_power_sample(source_at, power_kw) {
                insert_power_sample(pool, vehicle_id, associated_session, power_kw, source_at)
                    .await?;
                memory.charging.stored_power_sample(source_at, power_kw);
            }
            if let Some(session_id) = associated_session {
                update_parallax_power(pool, vehicle_id, session_id, power_kw, source_at).await?;
            }
        }
        "energy_edge_compute.graphs.cold_weather_soc" => {
            let value = ColdWeatherSoc::decode(payload)?;
            sqlx::query(
                r#"INSERT INTO timeseries.parallax_cold_weather_samples
                   (vehicle_id, source_at, received_at, payload_hash, available_soc_pct,
                    cold_limited_soc_pct, cold_range_impact_km, schema_version)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING"#,
            )
            .bind(vehicle_id)
            .bind(source_at)
            .bind(received_at)
            .bind(hash)
            .bind(value.available_soc_pct)
            .bind(value.cold_limited_soc_pct)
            .bind(f64_opt(value.cold_range_impact_km))
            .bind(SCHEMA_VERSION)
            .execute(pool)
            .await?;
        }
        ota::DEPLOYMENT_STATE_TOPIC => {
            let Some(sample) = ota::decode_deployment_state(payload, &mut report.notes)? else {
                record_empty_frame(pool, vehicle_id).await?;
                return Ok(EnvelopeOutcome::Empty);
            };
            if capturing {
                report.decoded = Some(json!(sample));
            }
            ota::insert_sample(pool, vehicle_id, source_at, received_at, &hash, &sample).await?;
        }
        // The mode itself went to the canonical worker above; the frame counts
        // as handled either way, since it always says something about limits.
        drive_data::DRIVE_MODE_TOPIC => {
            memory
                .drive_data
                .store_cold_limits(pool, vehicle_id, payload, source_at.min(received_at))
                .await?;
        }
        drive_data::TRAILER_TOPIC => {
            let Some(connected) = drive_data::decode_trailer(payload, &mut report.notes)? else {
                record_empty_frame(pool, vehicle_id).await?;
                return Ok(EnvelopeOutcome::Empty);
            };
            if capturing {
                report.decoded = Some(json!({ "trailer_connected": connected }));
            }
            memory
                .drive_data
                .store_trailer(pool, vehicle_id, connected, source_at.min(received_at))
                .await?;
        }
        drive_data::ACTIVE_USER_TOPIC => {
            memory
                .drive_data
                .store_driver(pool, vehicle_id, payload, source_at.min(received_at))
                .await?;
        }
        _ => {
            let outcome = canonical_outcome.unwrap_or(EnvelopeOutcome::Ignored);
            if outcome != EnvelopeOutcome::Decoded {
                record_empty_frame(pool, vehicle_id).await?;
                return Ok(outcome);
            }
        }
    }

    sqlx::query(
        r#"UPDATE riviamigo.parallax_collector_state
           SET last_event_at = $2, last_frame_at=$2, last_meaningful_frame_at=$2,
               status = 'connected', last_error = NULL, updated_at = now()
           WHERE vehicle_id = $1"#,
    )
    .bind(vehicle_id)
    .bind(received_at)
    .execute(pool)
    .await?;
    Ok(canonical_outcome.unwrap_or(EnvelopeOutcome::Decoded))
}

async fn record_decode_error(pool: &PgPool, vehicle_id: Uuid) -> Result<()> {
    sqlx::query("UPDATE riviamigo.parallax_collector_state SET decode_error_count=decode_error_count+1, last_error='unsupported or malformed charging schema', updated_at=now() WHERE vehicle_id=$1")
        .bind(vehicle_id).execute(pool).await?;
    Ok(())
}

async fn record_empty_frame(pool: &PgPool, vehicle_id: Uuid) -> Result<()> {
    sqlx::query("UPDATE riviamigo.parallax_collector_state SET empty_frame_count=empty_frame_count+1,last_frame_at=now(),updated_at=now() WHERE vehicle_id=$1")
        .bind(vehicle_id).execute(pool).await?;
    Ok(())
}

fn matching_active_session(
    context: &crate::ingestion::worker::ActiveSessionContext,
    source_at: DateTime<Utc>,
) -> Option<Uuid> {
    let id = context.session_id?;
    if context
        .started_at
        .is_some_and(|started| source_at < started)
        || context.ended_at.is_some_and(|ended| source_at > ended)
    {
        None
    } else {
        Some(id)
    }
}

#[allow(clippy::too_many_arguments)]
async fn persist_parked_window(
    pool: &PgPool,
    vehicle_id: Uuid,
    source_at: DateTime<Utc>,
    received_at: DateTime<Utc>,
    hash: &[u8],
    window: &str,
    value: ParkedEnergyWindow,
) -> Result<()> {
    let parked_started_at = value
        .duration_minutes
        .map(|minutes| source_at - chrono::Duration::minutes(i64::from(minutes)));
    sqlx::query(
        r#"INSERT INTO timeseries.parallax_parked_energy_samples
           (vehicle_id, source_at, received_at, payload_hash, period_window, parked_started_at,
            duration_minutes, total_kwh, vehicle_systems_kwh, outlets_kwh, climate_kwh,
            gear_guard_kwh, total_range_impact_km, vehicle_systems_range_impact_km,
            outlets_range_impact_km, climate_range_impact_km, gear_guard_range_impact_km,
            schema_version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
           ON CONFLICT DO NOTHING"#,
    )
    .bind(vehicle_id)
    .bind(source_at)
    .bind(received_at)
    .bind(hash)
    .bind(window)
    .bind(parked_started_at)
    .bind(value.duration_minutes)
    .bind(f64_opt(value.total_kwh))
    .bind(f64_opt(value.vehicle_systems_kwh))
    .bind(f64_opt(value.outlets_kwh))
    .bind(f64_opt(value.climate_kwh))
    .bind(f64_opt(value.gear_guard_kwh))
    .bind(f64_opt(value.total_range_impact_km))
    .bind(f64_opt(value.vehicle_systems_range_impact_km))
    .bind(f64_opt(value.outlets_range_impact_km))
    .bind(f64_opt(value.climate_range_impact_km))
    .bind(f64_opt(value.gear_guard_range_impact_km))
    .bind(SCHEMA_VERSION)
    .execute(pool)
    .await?;
    Ok(())
}

async fn set_collector_state(
    pool: &PgPool,
    vehicle_id: Uuid,
    status: &str,
    error: Option<&str>,
) -> Result<()> {
    sqlx::query(
        r#"INSERT INTO riviamigo.parallax_collector_state
           (vehicle_id, status, connected_at, last_error, schema_version)
           VALUES ($1,$2,CASE WHEN $2 = 'connected' THEN now() END,$3,$4)
           ON CONFLICT (vehicle_id) DO UPDATE SET
             status = EXCLUDED.status,
             connected_at = CASE WHEN EXCLUDED.status = 'connected'
                THEN COALESCE(riviamigo.parallax_collector_state.connected_at, now())
                ELSE riviamigo.parallax_collector_state.connected_at END,
             last_error = EXCLUDED.last_error,
             schema_version = EXCLUDED.schema_version,
             updated_at = now()"#,
    )
    .bind(vehicle_id)
    .bind(status)
    .bind(error.map(|value| value.chars().take(500).collect::<String>()))
    .bind(SCHEMA_VERSION)
    .execute(pool)
    .await?;
    Ok(())
}

fn parse_source_at(value: Option<&Value>) -> Option<DateTime<Utc>> {
    let value = value?;
    if let Some(text) = value.as_str() {
        if let Ok(parsed) = DateTime::parse_from_rfc3339(text) {
            return Some(parsed.with_timezone(&Utc));
        }
        if let Ok(millis) = text.parse::<i64>() {
            return Utc.timestamp_millis_opt(millis).single();
        }
    }
    value
        .as_i64()
        .and_then(|millis| Utc.timestamp_millis_opt(millis).single())
}

fn without_signal_sentinel(value: Option<i32>) -> Option<i32> {
    value.filter(|value| (-150..=0).contains(value))
}

fn f64_opt(value: Option<f32>) -> Option<f64> {
    value.map(f64::from).filter(|value| value.is_finite())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ingestion::{
        trip_detector::{compute_distance_odometer_or_gps, TripDetectorState, TripEvent},
        trip_signals::TripSignalFusion,
    };

    #[test]
    fn decoded_r2_power_and_sparse_gnss_complete_a_trip() {
        let vehicle_id = Uuid::new_v4();
        let at = Utc::now();
        let mut fusion = TripSignalFusion::new(true);
        let mut detector = TripDetectorState::new(vehicle_id);
        let power = decode_vehicle_telemetry(
            "vehicle.power.state",
            &PowerStateMessage { state: Some(4) }.encode_to_vec(),
            at,
            vehicle_id,
        )
        .unwrap()
        .unwrap();
        detector.process(&fusion.fuse(&power));
        for (seconds, longitude) in [
            (10, -97.0),
            (40, -96.999),
            (70, -96.998),
            (100, -96.997),
            (130, -96.996),
        ] {
            let ts = at + chrono::Duration::seconds(seconds);
            let fix = decode_vehicle_telemetry(
                "dynamics.vehicle.gnss",
                &GnssState {
                    latitude: Some(30.0),
                    longitude: Some(longitude),
                    altitude_m: None,
                    ..Default::default()
                }
                .encode_to_vec(),
                ts,
                vehicle_id,
            )
            .unwrap()
            .unwrap();
            let transition = detector.process(&fusion.fuse(&fix));
            if seconds == 70 {
                assert!(matches!(transition, TripEvent::TripStarted { .. }));
            }
        }
        let stopped_at = at + chrono::Duration::seconds(140);
        let sleep = decode_vehicle_telemetry(
            "vehicle.power.state",
            &PowerStateMessage { state: Some(1) }.encode_to_vec(),
            stopped_at,
            vehicle_id,
        )
        .unwrap()
        .unwrap();
        let TripEvent::TripEnded { trip } = detector.process(&fusion.fuse(&sleep)) else {
            panic!("expected completed R2 trip")
        };
        assert!(
            compute_distance_odometer_or_gps(
                trip.start_odometer_mi,
                trip.end_odometer_mi,
                &trip.points
            ) >= 0.1
        );
    }

    #[test]
    fn watchdog_resubscribes_after_silence_then_replaces_the_socket() {
        let start = tokio::time::Instant::now();
        let mut watchdog = SilenceWatchdog::new(start);
        let at = |seconds| start + Duration::from_secs(seconds);
        assert_eq!(watchdog.check(at(45), false), WatchdogAction::None);
        assert_eq!(watchdog.check(at(60), false), WatchdogAction::Resubscribe);
        // Not again until the re-send has had a full window to answer.
        assert_eq!(watchdog.check(at(90), false), WatchdogAction::None);
        assert_eq!(watchdog.check(at(120), false), WatchdogAction::Resubscribe);
        assert_eq!(watchdog.check(at(180), false), WatchdogAction::Reconnect);
    }

    #[test]
    fn a_parked_vehicle_snapshot_answers_the_resubscribe() {
        let start = tokio::time::Instant::now();
        let mut watchdog = SilenceWatchdog::new(start);
        let at = |seconds| start + Duration::from_secs(seconds);
        let mut last_frame = 0;
        let mut expected_wait = 60;
        for _ in 0..10 {
            assert_eq!(
                watchdog.check(at(last_frame + expected_wait - 1), false),
                WatchdogAction::None
            );
            assert_eq!(
                watchdog.check(at(last_frame + expected_wait), false),
                WatchdogAction::Resubscribe,
                "a sleeping vehicle is re-sent, never torn down"
            );
            last_frame += expected_wait + 1;
            watchdog.on_frame(at(last_frame), false, false);
            // Each snapshot-only answer doubles the wait, up to ten minutes.
            expected_wait = (expected_wait * 2).min(600);
        }
        // Motion on the legacy socket checks again after one minute.
        assert_eq!(
            watchdog.check(at(last_frame + 60), true),
            WatchdogAction::Resubscribe
        );
    }

    #[test]
    fn snapshots_do_not_satisfy_the_watchdog_while_legacy_shows_motion() {
        let start = tokio::time::Instant::now();
        let mut watchdog = SilenceWatchdog::new(start);
        let at = |seconds| start + Duration::from_secs(seconds);
        // Re-sent snapshots keep arriving, but nothing fresh (#75).
        for second in (10..=110).step_by(10) {
            watchdog.on_frame(at(second), false, true);
            assert_eq!(watchdog.check(at(second), true), WatchdogAction::None);
        }
        watchdog.on_frame(at(120), false, true);
        assert_eq!(watchdog.check(at(120), true), WatchdogAction::Resubscribe);
        watchdog.on_frame(at(150), false, true);
        assert_eq!(watchdog.check(at(180), true), WatchdogAction::Resubscribe);
        watchdog.on_frame(at(200), false, true);
        assert_eq!(watchdog.check(at(240), true), WatchdogAction::Reconnect);

        // Fresh data clears the escalation.
        let mut watchdog = SilenceWatchdog::new(start);
        assert_eq!(watchdog.check(at(120), true), WatchdogAction::Resubscribe);
        watchdog.on_frame(at(125), true, true);
        assert_eq!(watchdog.check(at(130), true), WatchdogAction::None);
        assert_eq!(watchdog.unanswered, 0);
    }

    #[test]
    fn legacy_motion_must_be_recent() {
        let now = Utc::now();
        assert!(legacy_shows_motion(
            Some(now - chrono::Duration::seconds(30)),
            now
        ));
        assert!(!legacy_shows_motion(
            Some(now - chrono::Duration::minutes(5)),
            now
        ));
        assert!(!legacy_shows_motion(
            Some(now + chrono::Duration::minutes(5)),
            now
        ));
        assert!(!legacy_shows_motion(None, now));
    }

    #[test]
    fn resubscribes_use_a_new_id_on_the_same_socket() {
        assert_eq!(subscription_id(0), SUBSCRIPTION_ID);
        assert_ne!(subscription_id(1), subscription_id(0));
        assert_eq!(
            subscription_message(&subscription_id(2), "v")["id"],
            "riviamigo-parallax-collector-2"
        );
    }

    #[test]
    fn dedupe_drops_only_an_identical_resent_envelope() {
        let mut seen = CollectorMemory::default();
        let at = Utc::now();
        assert!(!seen.is_repeat("vehicle.power.state", at, b"a"));
        assert!(
            !seen.is_repeat("vehicle.power.state", at, b"a"),
            "not yet handled (for example a failed write) is retried"
        );
        seen.remember("vehicle.power.state", at, b"a");
        assert!(seen.is_repeat("vehicle.power.state", at, b"a"));
        assert!(!seen.is_repeat("dynamics.vehicle.gear", at, b"a"));
        assert!(
            !seen.is_repeat("vehicle.power.state", at, b"b"),
            "new value"
        );
        seen.remember("vehicle.power.state", at, b"b");
        assert!(
            !seen.is_repeat(
                "vehicle.power.state",
                at + chrono::Duration::seconds(1),
                b"b"
            ),
            "same value reported again by the vehicle"
        );
        assert!(seen.vehicle_reported_advanced(at));
        assert!(!seen.vehicle_reported_advanced(at + chrono::Duration::seconds(1)));
        assert!(seen.vehicle_reported_advanced(at + chrono::Duration::seconds(6)));
    }

    #[test]
    fn restart_mid_drive_relearns_go_from_the_snapshot() {
        let vehicle_id = Uuid::new_v4();
        let now = Utc::now();
        let changed_at = now - chrono::Duration::minutes(25);
        assert!(is_state_snapshot_topic("vehicle.power.state"));
        assert!(is_state_snapshot_topic("dynamics.vehicle.gear"));
        assert!(!is_state_snapshot_topic("dynamics.vehicle.gnss"));
        assert!(!is_state_snapshot_topic("dynamics.vehicle.odometer"));
        let decoded = decode_vehicle_telemetry(
            "vehicle.power.state",
            &PowerStateMessage { state: Some(4) }.encode_to_vec(),
            changed_at,
            vehicle_id,
        )
        .unwrap()
        .unwrap();
        let mut event = relearned_snapshot(decoded, now);
        assert_eq!(event.ts, now);
        assert_eq!(
            event.power_state_ts,
            Some(changed_at),
            "keeps when it changed"
        );

        // A fresh fusion (worker restart) accepts it and carries it forward.
        let mut fusion = TripSignalFusion::default();
        let (joined, diag) = fusion.fuse_from(&event, true);
        assert_eq!(joined.power_state, Some(PowerState::Go));
        assert_eq!(diag.reported_power_outcome, "accepted");
        event = TelemetryEvent::empty(vehicle_id, now + chrono::Duration::seconds(30));
        assert_eq!(fusion.fuse(&event).power_state, Some(PowerState::Go));
    }

    #[test]
    fn snapshot_drops_momentary_closure_motion() {
        let mut event = TelemetryEvent::empty(Uuid::nil(), Utc::now() - chrono::Duration::hours(2));
        event.closure_transitions = Some(
            [(
                "closure_frunk_closed".to_owned(),
                ClosureTransition::Opening,
            )]
            .into(),
        );
        event.closure_frunk_closed = Some(false);
        let event = relearned_snapshot(event, Utc::now());
        assert!(event.closure_transitions.is_none());
        assert_eq!(event.closure_frunk_closed, Some(false));
    }

    fn decode_with_notes(
        topic: &str,
        payload: &[u8],
        at: DateTime<Utc>,
    ) -> (Option<TelemetryEvent>, Vec<String>) {
        let mut notes = Vec::new();
        let event =
            decode_vehicle_telemetry_with_notes(topic, payload, at, Uuid::nil(), &mut notes)
                .unwrap();
        (event, notes)
    }

    #[test]
    fn gnss_speed_heading_and_fix_time_are_decoded() {
        let source_at = Utc::now();
        let fix_at = source_at - chrono::Duration::seconds(2);
        let (event, notes) = decode_with_notes(
            "dynamics.vehicle.gnss",
            &GnssState {
                latitude: Some(40.0),
                longitude: Some(-105.0),
                speed_mps: Some(13.4112),
                bearing_deg: Some(271.5),
                fix_time_ms: Some(fix_at.timestamp_millis()),
                ..Default::default()
            }
            .encode_to_vec(),
            source_at,
        );
        let event = event.unwrap();
        assert!(notes.is_empty());
        assert!((event.speed_mph.unwrap() - 30.0).abs() < 0.01);
        assert_eq!(event.heading_deg, Some(271.5));
        assert_eq!(
            event.location_ts.unwrap().timestamp_millis(),
            fix_at.timestamp_millis()
        );
        assert_eq!(event.speed_mph_ts, event.location_ts);
        assert_eq!(
            event.ts, source_at,
            "the envelope time stays the event time"
        );
    }

    #[test]
    fn gnss_fix_time_on_the_gps_scale_is_corrected() {
        let source_at = Utc::now();
        let unix_ms = (source_at - chrono::Duration::seconds(1)).timestamp_millis();
        let gps_ms = unix_ms - GPS_EPOCH_OFFSET_MS + GPS_LEAP_SECONDS_MS;
        assert_eq!(
            gnss_fix_time(gps_ms, source_at).unwrap().timestamp_millis(),
            unix_ms
        );
        assert_eq!(
            gnss_fix_time(unix_ms, source_at)
                .unwrap()
                .timestamp_millis(),
            unix_ms
        );
        // Still right once GPS milliseconds pass 2020 in Unix terms (2030+).
        let later = Utc.with_ymd_and_hms(2031, 6, 1, 12, 0, 0).unwrap();
        let later_gps = later.timestamp_millis() - GPS_EPOCH_OFFSET_MS + GPS_LEAP_SECONDS_MS;
        assert_eq!(gnss_fix_time(later_gps, later), Some(later));
        assert_eq!(gnss_fix_time(later.timestamp_millis(), later), Some(later));

        let (event, notes) = decode_with_notes(
            "dynamics.vehicle.gnss",
            &GnssState {
                latitude: Some(40.0),
                longitude: Some(-105.0),
                fix_time_ms: Some(gps_ms),
                ..Default::default()
            }
            .encode_to_vec(),
            source_at,
        );
        assert!(notes.is_empty());
        assert_eq!(
            event.unwrap().location_ts.unwrap().timestamp_millis(),
            unix_ms
        );

        // A fix time far from the envelope falls back to the envelope time.
        let (event, notes) = decode_with_notes(
            "dynamics.vehicle.gnss",
            &GnssState {
                latitude: Some(40.0),
                longitude: Some(-105.0),
                fix_time_ms: Some((source_at - chrono::Duration::hours(3)).timestamp_millis()),
                ..Default::default()
            }
            .encode_to_vec(),
            source_at,
        );
        let raw = (source_at - chrono::Duration::hours(3)).timestamp_millis();
        let delta_ms =
            |ms: i64| (Utc.timestamp_millis_opt(ms).unwrap() - source_at).num_milliseconds();
        assert_eq!(
            notes,
            vec![format!(
                "ignored implausible GNSS fix time (fix_time_ms={raw}, unix_delta_ms={}, gps_delta_ms={})",
                delta_ms(raw),
                delta_ms(raw + GPS_EPOCH_OFFSET_MS - GPS_LEAP_SECONDS_MS),
            )]
        );
        assert_eq!(event.unwrap().location_ts, Some(source_at));

        // A value that is no millisecond clock at all still names itself.
        let (_, notes) = decode_with_notes(
            "dynamics.vehicle.gnss",
            &GnssState {
                latitude: Some(40.0),
                longitude: Some(-105.0),
                fix_time_ms: Some(i64::MAX),
                ..Default::default()
            }
            .encode_to_vec(),
            source_at,
        );
        assert_eq!(
            notes,
            vec![format!(
                "ignored implausible GNSS fix time (fix_time_ms={}, unix_delta_ms=out_of_range, gps_delta_ms=out_of_range)",
                i64::MAX
            )]
        );
    }

    #[test]
    fn a_vehicle_known_to_report_speed_reads_a_missing_speed_as_stopped() {
        let mut memory = CollectorMemory::default();
        let at = Utc::now();
        let mut fix = TelemetryEvent::empty(Uuid::nil(), at);
        fix.latitude = Some(30.0);
        fix.longitude = Some(-97.0);
        fix.location_ts = Some(at);
        assert_eq!(memory.complete_gnss_speed(fix.clone()).speed_mph, None);
        let mut moving = fix.clone();
        moving.speed_mph = Some(12.0);
        memory.complete_gnss_speed(moving);
        let stopped = memory.complete_gnss_speed(fix);
        assert_eq!(stopped.speed_mph, Some(0.0));
        assert_eq!(stopped.speed_mph_ts, Some(at));
    }

    #[test]
    fn a_stationary_fix_reports_no_speed_rather_than_zero() {
        let (event, _) = decode_with_notes(
            "dynamics.vehicle.gnss",
            &GnssState {
                latitude: Some(40.0),
                longitude: Some(-105.0),
                ..Default::default()
            }
            .encode_to_vec(),
            Utc::now(),
        );
        assert_eq!(event.unwrap().speed_mph, None);
    }

    #[test]
    fn frames_without_a_canonical_value_are_skipped_not_rejected() {
        let at = Utc::now();
        for (topic, payload, note) in [
            ("dynamics.vehicle.gnss", vec![], "skipped empty GNSS frame"),
            ("dynamics.vehicle.gear", vec![], "skipped undefined gear"),
            (
                "comfort.cabin.defrost_defog_status",
                vec![],
                "skipped unspecified defrost status",
            ),
            (
                "vehicle.power.state",
                vec![],
                "skipped unspecified power state",
            ),
            (
                "vehicle.power.state",
                PowerStateMessage { state: Some(5) }.encode_to_vec(),
                "skipped transitional power state 5",
            ),
            (
                "vehicle.power.state",
                PowerStateMessage { state: Some(6) }.encode_to_vec(),
                "skipped transitional power state 6",
            ),
            (
                "vehicle.power.state",
                PowerStateMessage { state: Some(7) }.encode_to_vec(),
                "skipped transitional power state 7",
            ),
        ] {
            let (event, notes) = decode_with_notes(topic, &payload, at);
            assert!(event.is_none(), "{topic}");
            assert_eq!(notes, vec![note], "{topic}");
        }
    }

    #[test]
    fn a_puncture_on_one_tire_keeps_every_pressure() {
        let tire = |position, status| TireState {
            position: Some(position),
            status: Some(status),
            pressure_bar: Some(2.8),
            ..Default::default()
        };
        let payload = TireStates {
            states: vec![tire(1, 1), tire(2, 4), tire(3, 3), tire(4, 9)],
        }
        .encode_to_vec();
        let (event, notes) = decode_with_notes("dynamics.tires.state", &payload, Utc::now());
        let event = event.unwrap();
        assert!(event.tire_fl_psi.is_some());
        assert!(
            event.tire_fr_psi.is_some(),
            "puncture warning keeps the pressure"
        );
        assert!(
            event.tire_rl_psi.is_some(),
            "soft warning keeps the pressure"
        );
        assert!(
            event.tire_rr_psi.is_some(),
            "only the unknown status is skipped"
        );
        assert_eq!(event.tire_rr_status, None);
        assert_eq!(event.tire_fr_status.as_deref(), Some("warning_puncture"));
        assert_eq!(event.tire_rl_status.as_deref(), Some("warning_soft"));
        assert_eq!(notes, vec!["skipped tire 4 status 9"]);
    }

    #[test]
    fn r2_gnss_speed_starts_a_trip_on_the_first_moving_fix() {
        let vehicle_id = Uuid::new_v4();
        let at = Utc::now();
        let mut fusion = TripSignalFusion::new(true);
        let mut detector = TripDetectorState::new(vehicle_id);
        let power = decode_vehicle_telemetry(
            "vehicle.power.state",
            &PowerStateMessage { state: Some(4) }.encode_to_vec(),
            at,
            vehicle_id,
        )
        .unwrap()
        .unwrap();
        detector.process(&fusion.fuse(&power));
        let ts = at + chrono::Duration::seconds(10);
        let fix = decode_vehicle_telemetry(
            "dynamics.vehicle.gnss",
            &GnssState {
                latitude: Some(30.0),
                longitude: Some(-97.0),
                speed_mps: Some(8.0),
                fix_time_ms: Some(ts.timestamp_millis()),
                ..Default::default()
            }
            .encode_to_vec(),
            ts,
            vehicle_id,
        )
        .unwrap()
        .unwrap();
        // Derived GNSS speed needs two moving segments (about a minute on an
        // R2); the vehicle's own speed starts the trip at once.
        assert!(matches!(
            detector.process(&fusion.fuse(&fix)),
            TripEvent::TripStarted { .. }
        ));
    }

    #[test]
    fn an_invalid_tire_reading_records_only_the_invalid_sensor() {
        let payload = TireStates {
            states: vec![
                TireState {
                    position: Some(1),
                    status: Some(1),
                    pressure_bar: Some(2.8),
                    validity: Some(1),
                },
                TireState {
                    position: Some(2),
                    status: Some(2),
                    pressure_bar: Some(2.1),
                    validity: None,
                },
            ],
        }
        .encode_to_vec();
        let (event, notes) = decode_with_notes("dynamics.tires.state", &payload, Utc::now());
        let event = event.unwrap();
        assert!(notes.is_empty());
        assert_eq!(event.tire_fl_valid, Some(false));
        assert_eq!(event.tire_fl_psi, None, "a stale pressure is not reported");
        assert_eq!(event.tire_fl_status, None);
        assert_eq!(event.tire_fr_valid, Some(true));
        assert_eq!(event.tire_fr_status.as_deref(), Some("warning_hard"));
    }

    /// Rivian's 6.38 bar "no reading" placeholder can arrive marked valid.
    #[test]
    fn a_placeholder_tire_pressure_is_skipped() {
        let payload = TireStates {
            states: vec![TireState {
                position: Some(1),
                status: Some(1),
                pressure_bar: Some(6.38),
                validity: None,
            }],
        }
        .encode_to_vec();
        let (event, notes) = decode_with_notes("dynamics.tires.state", &payload, Utc::now());
        let event = event.unwrap();
        assert_eq!(notes, vec!["tire 1 pressure no reading".to_string()]);
        assert_eq!(event.tire_fl_psi, None);
        assert_eq!(event.tire_fl_status.as_deref(), Some("OK"));
    }

    #[test]
    fn standby_power_keeps_its_source_time() {
        let at = Utc::now();
        let (event, notes) = decode_with_notes(
            "vehicle.power.state",
            &PowerStateMessage { state: Some(2) }.encode_to_vec(),
            at,
        );
        assert!(notes.is_empty());
        let event = event.unwrap();
        assert_eq!(event.power_state, Some(PowerState::Standby));
        assert_eq!(event.power_state_ts, Some(at));
    }

    #[test]
    fn cabin_frame_carries_outside_temperature() {
        let (event, notes) = decode_with_notes(
            "comfort.cabin.cabin_temperatures",
            &CabinTemperatures {
                outside_c: Some(-4.5),
                cabin_c: Some(19.0),
                ..Default::default()
            }
            .encode_to_vec(),
            Utc::now(),
        );
        assert!(notes.is_empty());
        let event = event.unwrap();
        assert_eq!(event.outside_temp_c, Some(-4.5));
        assert_eq!(event.cabin_temp_c, Some(19.0));
    }

    #[test]
    fn r2_rear_drop_glass_maps_to_the_rear_window() {
        let payload = closure_frame(&[(16, Some(1)), (CLOSURE_SENTINEL_POSITION, None)]);
        let (event, notes) = decode_with_notes("body.closures.states", &payload, Utc::now());
        assert!(notes.is_empty());
        assert_eq!(event.unwrap().window_rear_closed, Some(false));
        assert_eq!(closure_field_name(16), Some("window_rear_closed"));
    }

    fn navigation_progress(fix_at: Option<DateTime<Utc>>, speed_mps: Option<f32>) -> Vec<u8> {
        NavigationTripProgress {
            location_fix: Some(NavigationGpsFix {
                location: Some(NavigationCoordinate {
                    latitude: Some(30.25),
                    longitude: Some(-97.75),
                }),
                speed_mps,
                bearing_deg: Some(90.0),
                fix_time_ms: fix_at.map(|at| at.timestamp_millis()),
                altitude_m: Some(150.0),
            }),
        }
        .encode_to_vec()
    }

    #[test]
    fn navigation_progress_contributes_only_the_vehicle_position() {
        let source_at = Utc::now();
        let fix_at = source_at - chrono::Duration::seconds(3);
        let (event, notes) = decode_with_notes(
            "navigation.navigation_service.trip_progress",
            &navigation_progress(Some(fix_at), Some(20.0)),
            source_at,
        );
        assert!(notes.is_empty());
        let event = event.unwrap();
        assert_eq!(event.latitude, Some(30.25));
        assert_eq!(
            event.location_ts.unwrap().timestamp_millis(),
            fix_at.timestamp_millis()
        );
        assert!((event.speed_mph.unwrap() - 44.74).abs() < 0.01);
        assert_eq!(event.heading_deg, Some(90.0));
        assert!(is_canonical_telemetry_topic(
            "navigation.navigation_service.trip_progress"
        ));
        assert!(is_allowlisted_topic(
            "navigation.navigation_service.trip_progress"
        ));
        assert!(
            !capture_payload_allowed("navigation.navigation_service.trip_progress"),
            "raw progress carries location and destination timing"
        );
        assert!(!is_state_snapshot_topic(
            "navigation.navigation_service.trip_progress"
        ));
    }

    #[test]
    fn only_current_progress_with_a_fresh_fix_confirms_navigation() {
        let now = Utc::now();
        let progress = |fix_at: Option<DateTime<Utc>>| {
            NavigationTripProgress::decode(navigation_progress(fix_at, Some(20.0)).as_slice())
                .unwrap()
        };
        let seconds = chrono::Duration::seconds;
        assert!(confirms_navigation(
            &progress(Some(now - seconds(3))),
            now,
            now
        ));
        // Re-sent after navigation ended: a new frame around the old fix.
        assert!(!confirms_navigation(
            &progress(Some(now - chrono::Duration::minutes(6))),
            now,
            now
        ));
        // An old frame replayed on subscribe, however fresh its fix was then.
        let old = now - chrono::Duration::minutes(6);
        assert!(!confirms_navigation(
            &progress(Some(old - seconds(3))),
            old,
            now
        ));
        // No fix time, or no fix at all.
        assert!(!confirms_navigation(&progress(None), now, now));
        assert!(!confirms_navigation(
            &NavigationTripProgress::default(),
            now,
            now
        ));
    }

    #[test]
    fn navigation_route_is_subscribed_but_never_stored_or_captured() {
        let topic = "navigation.navigation_service.trip_info";
        assert!(is_allowlisted_topic(topic));
        // It never becomes a telemetry event, so it cannot reach history or
        // the latest-status row.
        assert!(!is_canonical_telemetry_topic(topic));
        assert!(
            decode_vehicle_telemetry(topic, &[], Utc::now(), Uuid::new_v4())
                .unwrap()
                .is_none()
        );
        assert!(
            !capture_payload_allowed(topic),
            "a raw route carries place names and coordinates"
        );
    }

    #[test]
    fn unreadable_arrival_times_do_not_cost_the_position_fix() {
        let source_at = Utc::now();
        // Tag 1 as a plain number instead of a timestamp message: the arrival
        // times cannot be read, but the fix in tag 6 must still be stored.
        let mut frame = vec![0x08, 0x2a];
        frame.extend(navigation_progress(
            Some(source_at - chrono::Duration::seconds(3)),
            Some(20.0),
        ));
        assert!(NavigationTripArrival::decode(frame.as_slice()).is_err());
        let (event, notes) = decode_with_notes(
            "navigation.navigation_service.trip_progress",
            &frame,
            source_at,
        );
        assert!(notes.is_empty());
        let event = event.expect("the position fix is still decoded");
        assert_eq!(event.latitude, Some(30.25));
        // And the frame still confirms the vehicle is driving its route.
        let progress = NavigationTripProgress::decode(frame.as_slice()).unwrap();
        assert!(confirms_navigation(&progress, source_at, source_at));
    }

    #[test]
    fn navigation_progress_stores_nothing_without_a_live_fix() {
        let source_at = Utc::now();
        // The next-stop arrival time (tag 1) and distance remaining (tag 4)
        // never reach the canonical event; with no live fix there is nothing
        // to store.
        let destination_only = [
            0x0a, 0x02, 0x08, 0x01, 0x21, 0, 0, 0, 0, 0, 0x88, 0xc3, 0x40,
        ];
        let (event, notes) = decode_with_notes(
            "navigation.navigation_service.trip_progress",
            &destination_only,
            source_at,
        );
        assert!(event.is_none());
        assert!(notes.is_empty());

        // After navigation ends the last progress keeps being re-sent.
        let (event, notes) = decode_with_notes(
            "navigation.navigation_service.trip_progress",
            &navigation_progress(Some(source_at - chrono::Duration::minutes(6)), Some(20.0)),
            source_at,
        );
        assert!(event.is_none());
        assert_eq!(notes, vec!["skipped stale navigation position"]);

        let (event, notes) = decode_with_notes(
            "navigation.navigation_service.trip_progress",
            &navigation_progress(None, Some(20.0)),
            source_at,
        );
        assert!(event.is_none());
        assert_eq!(
            notes,
            vec!["skipped navigation position without a fix time"]
        );
    }

    #[test]
    fn charging_gate_follows_the_newest_status() {
        let at = Utc::now();
        let mut gate = ChargingGate::default();
        assert_eq!(gate.observe(true, at), None);
        assert_eq!(gate.active, Some(true));
        // An older (re-sent) status cannot override a newer one.
        assert_eq!(gate.observe(false, at - chrono::Duration::minutes(1)), None);
        assert_eq!(gate.active, Some(true));
        assert_eq!(
            gate.observe(false, at + chrono::Duration::seconds(5)),
            Some(true)
        );
        assert_eq!(gate.active, Some(false));
        assert!(charging_state_is_active(2) && charging_state_is_active(3));
        assert!(!charging_state_is_active(4) && !charging_state_is_active(8));
    }

    #[test]
    fn power_samples_are_thinned_but_keep_changes() {
        let at = Utc::now();
        let seconds = chrono::Duration::seconds;
        let mut gate = ChargingGate::default();
        assert!(gate.wants_power_sample(at, 11.2));
        gate.stored_power_sample(at, 11.2);
        // A steady five-second stream is stored about every 15 seconds.
        assert!(!gate.wants_power_sample(at + seconds(5), 11.3));
        assert!(!gate.wants_power_sample(at + seconds(10), 11.1));
        assert!(gate.wants_power_sample(at + seconds(15), 11.2));
        // A step of 0.5 kW or more is stored at once.
        assert!(gate.wants_power_sample(at + seconds(5), 10.6));
        // A late frame is stored, and does not move the marker back.
        assert!(gate.wants_power_sample(at - seconds(5), 11.2));
        gate.stored_power_sample(at - seconds(5), 11.2);
        assert!(!gate.wants_power_sample(at + seconds(5), 11.2));
    }

    #[test]
    fn breakdown_and_graph_decode_the_reference_layout() {
        // Captured breakdown: total, pack, system energy, 171 active minutes,
        // free session, charging state 1.
        let charge = ChargeBreakdown::decode(
            BASE64
                .decode("DWdmtkEVZ2auQS0AAIA/MKsBWgBgAWgB")
                .unwrap()
                .as_slice(),
        )
        .unwrap();
        assert!((charge.pack_kwh.unwrap() - 21.8).abs() < 0.01);
        assert_eq!(charge.active_charging_minutes, Some(171));
        assert_eq!(charge.charging_state, Some(1));

        let predictive = ChargingGraphSegment {
            soc: Some(80),
            power_kw: Some(7.0),
            start_unix_ms: Some(1_000),
            bar_context: Some(GRAPH_BAR_PREDICTIVE),
            ..Default::default()
        };
        let decoded = ChargingGraphGlobal::decode(
            ChargingGraphGlobal {
                segments: vec![predictive],
            }
            .encode_to_vec()
            .as_slice(),
        )
        .unwrap();
        assert_eq!(decoded.segments[0].bar_context, Some(GRAPH_BAR_PREDICTIVE));
        let power = ChargingSessionPower::decode([0x0d, 0, 0, 0x30, 0x41].as_slice()).unwrap();
        assert_eq!(power.power_kw, Some(11.0));
    }

    #[test]
    fn parked_energy_wire_contract_decodes_units() {
        let window = ParkedEnergyWindow {
            total_kwh: Some(1.25),
            vehicle_systems_kwh: Some(0.75),
            climate_kwh: Some(0.5),
            total_range_impact_km: Some(4.2),
            duration_minutes: Some(480),
            ..Default::default()
        };
        let payload = ParkedEnergyDistributions {
            hours_8: Some(window),
            ..Default::default()
        }
        .encode_to_vec();
        let decoded = ParkedEnergyDistributions::decode(payload.as_slice()).unwrap();
        let decoded = decoded.hours_8.unwrap();
        assert_eq!(decoded.duration_minutes, Some(480));
        assert_eq!(decoded.total_kwh, Some(1.25));
        assert_eq!(decoded.total_range_impact_km, Some(4.2));
    }

    #[test]
    fn parked_climate_and_vehicle_systems_are_read_from_their_own_fields() {
        // Written by number, not through the struct, so swapping the two
        // again fails: 2 climate, 4 vehicle systems, 7 and 9 their range.
        let mut wire = Vec::new();
        for (tag, value) in [(2_u8, 0.9_f32), (4, 1.8), (7, 3.0), (9, 6.0)] {
            wire.push(tag << 3 | 5);
            wire.extend(value.to_le_bytes());
        }
        let window = ParkedEnergyWindow::decode(wire.as_slice()).unwrap();
        assert_eq!(window.climate_kwh, Some(0.9));
        assert_eq!(window.vehicle_systems_kwh, Some(1.8));
        assert_eq!(window.climate_range_impact_km, Some(3.0));
        assert_eq!(window.vehicle_systems_range_impact_km, Some(6.0));
    }

    #[test]
    fn network_decoder_does_not_model_identifiers() {
        let payload = NetworkState {
            overall_state: Some(1),
            active_transport: Some(4),
            wifi: Some(WifiState {
                status: Some(2),
                rssi_dbm: Some(-56),
                link_speed_mbps: Some(117),
                frequency_mhz: Some(2437),
                channel_width_mhz: Some(20),
                ..Default::default()
            }),
            cellular: Some(CellularState {
                access_technology: Some("LTE".into()),
                signal_dbm: Some(-255),
            }),
        }
        .encode_to_vec();
        let decoded = NetworkState::decode(payload.as_slice()).unwrap();
        assert_eq!(decoded.wifi.unwrap().rssi_dbm, Some(-56));
        assert_eq!(
            without_signal_sentinel(decoded.cellular.unwrap().signal_dbm),
            None
        );
    }

    #[test]
    fn subscription_uses_one_allowlist_for_every_vehicle() {
        let expected = VEHICLE_STATE_TOPICS
            .iter()
            .map(|topic| Value::String((*topic).into()))
            .collect::<Vec<_>>();
        for vehicle_id in ["vehicle-a", "vehicle-b", "vehicle-c"] {
            let message = subscription_message(SUBSCRIPTION_ID, vehicle_id);
            let topics = message["payload"]["variables"]["rvms"].as_array().unwrap();
            assert_eq!(topics, &expected);
        }
        assert!(expected.iter().any(|topic| topic == "vehicle.power.state"));
        assert!(expected
            .iter()
            .any(|topic| topic == "dynamics.vehicle.gnss"));
        assert!(expected
            .iter()
            .any(|topic| topic == "energy_edge_compute.graphs.parked_energy_distributions"));
    }

    #[test]
    fn unsolicited_topics_cannot_cross_the_allowlist() {
        assert!(VEHICLE_STATE_TOPICS
            .iter()
            .all(|topic| is_allowlisted_topic(topic)));
        assert!(!is_allowlisted_topic("unknown.vehicle.topic"));
        assert!(!is_canonical_telemetry_topic("unknown.vehicle.topic"));
    }

    #[test]
    fn captured_vehicle_payloads_decode_with_verified_units() {
        let efficiency = EfficiencyState::decode(
            BASE64
                .decode("CM8BEPgBGgUIARCTBBoFCAIQkwQaBQgDENcDGgUIBBDhAxoFCAUQrQMaBQgGEOQDGgUIBxCtAxoFCAgQ5AMaBQgJEK0DGgUIChDkAw==")
                .unwrap()
                .as_slice(),
        )
        .unwrap();
        assert_eq!(efficiency.reference_wh_per_km, Some(207));
        assert_eq!(efficiency.learned_wh_per_km, Some(248));
        assert_eq!(efficiency.mode_ranges[0].full_charge_range_km, Some(531));

        let mass = MassEstimate::decode(BASE64.decode("CNgY").unwrap().as_slice()).unwrap();
        assert_eq!(mass.estimated_mass_kg, Some(3160));

        let network = NetworkState::decode(
            BASE64
                .decode("CAESBAgBEAISBAgCEAISBAgDEAISBAgEEAIYBCIoCAIQAhoIRGF2aXNJb1Q4BEDI//////////8BSBpQ7BJYFGAEaAJwAioYCgRBVCZUEgNMVEUYAyCB/v////////8B")
                .unwrap()
                .as_slice(),
        )
        .unwrap();
        let wifi = network.wifi.unwrap();
        assert_eq!(wifi.rssi_dbm, Some(-56));
        assert_eq!(wifi.link_speed_mbps, Some(26));
        assert_eq!(wifi.frequency_mhz, Some(2412));

        let charge = ChargeBreakdown::decode(
            BASE64
                .decode("DWdmtkEVZ2auQS0AAIA/MKsBWgBgAWgB")
                .unwrap()
                .as_slice(),
        )
        .unwrap();
        assert!((charge.total_kwh.unwrap() - 22.8).abs() < 0.01);

        let cold = ColdWeatherSoc::decode(BASE64.decode("CEI=").unwrap().as_slice()).unwrap();
        assert_eq!(cold.available_soc_pct, Some(66));
    }

    #[test]
    fn charging_topic_fixtures_decode_only_proven_fields() {
        let battery = drive_data::HvBatteryState::decode(
            [
                0x0a, 0x12, 0x09, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x49, 0x40, 0x11, 0x00, 0x00,
                0x00, 0x00, 0x00, 0x00, 0x39, 0x40,
            ]
            .as_slice(),
        )
        .unwrap();
        assert_eq!(battery.charge_state.unwrap().capacity_kwh, Some(25.0));

        // Tag 1 is the validity enum, tag 2 the minutes remaining.
        let time = ChargingTimeEstimation::decode([0x08, 0x01, 0x10, 0x2a].as_slice()).unwrap();
        assert_eq!(time.validity, Some(1));
        assert_eq!(time.remaining_minutes, Some(42));

        let status =
            ChargingStatus::decode([0x08, 0x01, 0x10, 0x02, 0x18, 0x03].as_slice()).unwrap();
        assert_eq!(status.plug_connection_status, Some(1));
        assert_eq!(status.display_status, Some(2));
        assert_eq!(status.evse_type, Some(3));

        let graph = ChargingGraphGlobal::decode(
            [
                0x0a, 0x0f, 0x08, 0x32, 0x15, 0x00, 0x00, 0x30, 0x41, 0x18, 0xe8, 0x07, 0x20, 0xd0,
                0x0f, 0x30, 0x03,
            ]
            .as_slice(),
        )
        .unwrap();
        assert_eq!(graph.segments.len(), 1);
        assert_eq!(graph.segments[0].start_unix_ms, Some(1000));
        assert_eq!(graph.segments[0].power_kw, Some(11.0));
        assert_eq!(graph.segments[0].soc, Some(50));
    }

    #[test]
    fn r2_vehicle_topics_decode_into_timestamped_partial_events() {
        let vehicle_id = Uuid::new_v4();
        let source_at = Utc::now();
        let power = decode_vehicle_telemetry(
            "vehicle.power.state",
            &PowerStateMessage { state: Some(4) }.encode_to_vec(),
            source_at,
            vehicle_id,
        )
        .unwrap()
        .unwrap();
        assert_eq!(power.vehicle_id, vehicle_id);
        assert_eq!(power.ts, source_at);
        assert_eq!(power.power_state, Some(PowerState::Go));
        assert_eq!(power.power_state_ts, Some(source_at));

        let gnss = decode_vehicle_telemetry(
            "dynamics.vehicle.gnss",
            &GnssState {
                latitude: Some(40.0),
                longitude: Some(-105.0),
                altitude_m: Some(1_600.0),
                ..Default::default()
            }
            .encode_to_vec(),
            source_at,
            vehicle_id,
        )
        .unwrap()
        .unwrap();
        assert_eq!(gnss.latitude, Some(40.0));
        assert_eq!(gnss.longitude, Some(-105.0));
        assert_eq!(gnss.altitude_m, Some(1_600.0));
        assert_eq!(gnss.location_ts, Some(source_at));

        let odometer = decode_vehicle_telemetry(
            "dynamics.vehicle.odometer",
            &OdometerState {
                kilometers: Some(100),
            }
            .encode_to_vec(),
            source_at,
            vehicle_id,
        )
        .unwrap()
        .unwrap();
        assert!((odometer.odometer_miles.unwrap() - 62.1371).abs() < 0.001);
        assert_eq!(odometer.odometer_miles_ts, Some(source_at));
    }

    #[test]
    fn r2_body_climate_and_tire_topics_map_public_fixture_shapes() {
        let vehicle_id = Uuid::new_v4();
        let source_at = Utc::now();
        let body = decode_vehicle_telemetry(
            "body.closures.states",
            &ClosureStates {
                states: vec![ClosureState {
                    position: Some(1),
                    state: Some(2),
                }],
            }
            .encode_to_vec(),
            source_at,
            vehicle_id,
        )
        .unwrap()
        .unwrap();
        assert_eq!(body.door_front_left_closed, Some(true));

        let tire = decode_vehicle_telemetry(
            "dynamics.tires.state",
            &TireStates {
                states: vec![TireState {
                    position: Some(1),
                    status: Some(1),
                    pressure_bar: Some(2.5),
                    ..Default::default()
                }],
            }
            .encode_to_vec(),
            source_at,
            vehicle_id,
        )
        .unwrap()
        .unwrap();
        assert!((tire.tire_fl_psi.unwrap() - 36.2594).abs() < 0.001);
        assert_eq!(tire.tire_fl_status.as_deref(), Some("OK"));
        assert_eq!(tire.tire_fl_valid, Some(true));

        let climate = decode_vehicle_telemetry(
            "comfort.cabin.cabin_temperatures",
            &CabinTemperatures {
                cabin_c: Some(21.5),
                driver_c: Some(20.0),
                ..Default::default()
            }
            .encode_to_vec(),
            source_at,
            vehicle_id,
        )
        .unwrap()
        .unwrap();
        assert_eq!(climate.cabin_temp_c, Some(21.5));
        assert_eq!(climate.driver_temp_c, Some(20.0));
    }

    #[test]
    fn preconditioning_empty_and_known_enum_states_are_canonicalized() {
        let vehicle_id = Uuid::new_v4();
        let source_at = Utc::now();
        let empty = decode_vehicle_telemetry(
            "comfort.cabin.cabin_preconditioning_status",
            &[],
            source_at,
            vehicle_id,
        )
        .unwrap()
        .unwrap();
        // Proto3 leaves 0 off the wire: an empty frame is "undefined".
        assert_eq!(empty.cabin_precon_status.as_deref(), Some("undefined"));

        // The app's enum, as the strings legacy reports.
        for (state, expected) in [
            (0, "undefined"),
            (1, "initiate"),
            (2, "active"),
            (3, "active_warning"),
            (4, "complete_maintain"),
            (5, "timeout_temp_not_achieved"),
            (6, "error_soc_low"),
            (7, "error_system_fault"),
            (8, "unavailable"),
            (9, "timeout_complete"),
        ] {
            let event = decode_vehicle_telemetry(
                "comfort.cabin.cabin_preconditioning_status",
                &PreconditioningState {
                    status: Some(state),
                    ..Default::default()
                }
                .encode_to_vec(),
                source_at,
                vehicle_id,
            )
            .unwrap()
            .unwrap();
            assert_eq!(event.cabin_precon_status.as_deref(), Some(expected));
        }
    }

    #[test]
    fn unknown_or_missing_preconditioning_state_has_no_canonical_update() {
        let vehicle_id = Uuid::new_v4();
        let source_at = Utc::now();
        let mut notes = Vec::new();
        assert!(decode_vehicle_telemetry_with_notes(
            "comfort.cabin.cabin_preconditioning_status",
            &PreconditioningState {
                status: Some(12),
                ..Default::default()
            }
            .encode_to_vec(),
            source_at,
            vehicle_id,
            &mut notes,
        )
        .unwrap()
        .is_none());
        assert_eq!(notes, vec!["skipped unknown preconditioning status 12"]);

        // The type is kept even when the status is not.
        notes.clear();
        let event = decode_vehicle_telemetry_with_notes(
            "comfort.cabin.cabin_preconditioning_status",
            &PreconditioningState {
                status: Some(12),
                kind: Some(3),
            }
            .encode_to_vec(),
            source_at,
            vehicle_id,
            &mut notes,
        )
        .unwrap()
        .unwrap();
        assert_eq!(event.cabin_precon_status, None);
        assert_eq!(event.cabin_precon_type.as_deref(), Some("scheduled"));

        assert!(decode_vehicle_telemetry(
            "comfort.cabin.cabin_preconditioning_status",
            &[0x0a, 0xff],
            source_at,
            vehicle_id,
        )
        .is_err());
    }

    fn closure_frame(entries: &[(i32, Option<i32>)]) -> Vec<u8> {
        ClosureStates {
            states: entries
                .iter()
                .map(|&(position, state)| ClosureState {
                    position: Some(position),
                    state,
                })
                .collect(),
        }
        .encode_to_vec()
    }

    #[test]
    fn capture_field_names_agree_with_the_decoder_mappings() {
        for position in -1..=40 {
            let mut event = TelemetryEvent::empty(Uuid::nil(), Utc::now());
            assert_eq!(
                closure_field(&mut event, position).is_some()
                    || position == CLOSURE_CHARGE_PORT_POSITION,
                closure_field_name(position).is_some(),
                "closure position {position}"
            );
            assert_eq!(
                set_lock(&mut event, position, true).is_ok(),
                lock_field_name(position).is_some(),
                "lock position {position}"
            );
        }
    }

    #[test]
    fn capture_lists_every_body_entry_including_unmapped_positions() {
        let entries = body_entries(
            "body.closures.states",
            &closure_frame(&[(1, Some(1)), (20, Some(2)), (10000, None)]),
        )
        .unwrap();
        assert_eq!(
            entries,
            json!([
                { "position": 1, "state": 1, "field": "door_front_left_closed" },
                { "position": 20, "state": 2, "field": null },
                { "position": 10000, "state": null, "field": null },
            ])
        );
        assert!(body_entries("vehicle.power.state", &[]).is_none());
    }

    fn lock_frame(entries: &[(i32, Option<i32>)]) -> Vec<u8> {
        LockStates {
            states: entries
                .iter()
                .map(|&(position, state)| LockState {
                    position: Some(position),
                    state,
                })
                .collect(),
        }
        .encode_to_vec()
    }

    #[test]
    fn r1_lock_frame_keeps_mapped_locks_and_notes_extra_positions() {
        // Observed R1S frame mid-lock: doors still unlocked (2), every other
        // position already locked (1).
        let mut notes = Vec::new();
        let event = decode_vehicle_telemetry_with_notes(
            "body.locks.states",
            &lock_frame(&[
                (1, Some(2)),
                (2, Some(2)),
                (3, Some(2)),
                (4, Some(2)),
                (5, Some(1)),
                (6, Some(1)),
                (7, Some(1)),
                (8, Some(1)),
                (9, Some(1)),
                (14, Some(1)),
                (15, Some(1)),
            ]),
            Utc::now(),
            Uuid::new_v4(),
            &mut notes,
        )
        .unwrap()
        .unwrap();
        assert_eq!(event.door_front_left_locked, Some(false));
        assert_eq!(event.door_rear_right_locked, Some(false));
        assert_eq!(event.closure_frunk_locked, Some(true));
        assert_eq!(event.closure_liftgate_locked, Some(true));
        assert_eq!(event.closure_tailgate_locked, Some(true));
        assert_eq!(event.side_bin_left_locked, Some(true));
        assert_eq!(event.side_bin_right_locked, Some(true));
        assert_eq!(
            notes,
            [14, 15]
                .iter()
                .map(|p| format!("skipped unmapped lock position {p}"))
                .collect::<Vec<_>>()
        );

        let mut notes = Vec::new();
        let event = decode_vehicle_telemetry_with_notes(
            "body.locks.states",
            &lock_frame(&[(1, Some(9)), (2, None), (5, Some(1))]),
            Utc::now(),
            Uuid::new_v4(),
            &mut notes,
        )
        .unwrap()
        .unwrap();
        assert_eq!(event.door_front_left_locked, None);
        assert_eq!(event.closure_frunk_locked, Some(true));
        assert_eq!(notes.len(), 2);
    }

    #[test]
    fn gear_frames_map_to_legacy_gear_strings() {
        for (raw, expected) in [(1, "park"), (2, "reverse"), (3, "neutral"), (4, "drive")] {
            let event = decode_vehicle_telemetry(
                "dynamics.vehicle.gear",
                &GearState { gear: Some(raw) }.encode_to_vec(),
                Utc::now(),
                Uuid::new_v4(),
            )
            .unwrap()
            .unwrap();
            assert_eq!(event.gear_status.as_deref(), Some(expected));
        }
        assert!(is_allowlisted_topic("dynamics.vehicle.gear"));

        let mut notes = Vec::new();
        let event = decode_vehicle_telemetry_with_notes(
            "dynamics.vehicle.gear",
            &GearState { gear: Some(9) }.encode_to_vec(),
            Utc::now(),
            Uuid::new_v4(),
            &mut notes,
        )
        .unwrap();
        assert!(event.is_none());
        assert_eq!(notes, vec!["skipped unknown gear 9"]);
    }

    #[test]
    fn defrost_status_four_is_off_and_unknown_values_are_noted() {
        // Observed R1S frame `08 04` while legacy reported "Off".
        let event = decode_vehicle_telemetry(
            "comfort.cabin.defrost_defog_status",
            &[0x08, 0x04],
            Utc::now(),
            Uuid::new_v4(),
        )
        .unwrap()
        .unwrap();
        assert_eq!(event.defrost_active, Some(false));

        let mut notes = Vec::new();
        let event = decode_vehicle_telemetry_with_notes(
            "comfort.cabin.defrost_defog_status",
            &[0x08, 0x07],
            Utc::now(),
            Uuid::new_v4(),
            &mut notes,
        )
        .unwrap();
        assert!(event.is_none());
        assert_eq!(notes, vec!["skipped unknown defrost status 7"]);
    }

    #[test]
    fn charge_port_follows_legacy_charge_port_state() {
        // Observed R1S sequence: closed, opening, open, closing, closed. Legacy
        // reported close, opening, open, closing, close at the same moments.
        for (status, open) in [(2, false), (4, false), (1, true), (5, false), (3, true)] {
            let event = decode_vehicle_telemetry(
                "body.closures.states",
                &closure_frame(&[(10, Some(status))]),
                Utc::now(),
                Uuid::new_v4(),
            )
            .unwrap()
            .unwrap();
            assert_eq!(event.charge_port_open, Some(open), "status {status}");
            assert!(event.closure_transitions.is_none());
        }
        assert_eq!(closure_field_name(10), Some("charge_port_open"));
    }

    #[test]
    fn capture_never_keeps_location_or_network_payloads() {
        assert!(!capture_payload_allowed("dynamics.vehicle.gnss"));
        assert!(!capture_payload_allowed("vehicle.network.state"));
        assert!(capture_payload_allowed("body.closures.states"));
        assert!(capture_payload_allowed("vehicle.power.state"));
    }

    #[test]
    fn r2_closure_frame_decodes_observed_shape_and_reports_unexpected_entries() {
        let vehicle_id = Uuid::new_v4();
        let source_at = Utc::now();

        // Observed R2 frame while the liftgate closes and the front-left
        // window is open: the rear glass (16) maps to the rear window, and
        // the stateless sentinel (10000) is an expected, silent skip.
        let mut notes = Vec::new();
        let event = decode_vehicle_telemetry_with_notes(
            "body.closures.states",
            &closure_frame(&[
                (1, Some(2)),
                (2, Some(2)),
                (3, Some(2)),
                (4, Some(2)),
                (5, Some(1)),
                (7, Some(3)),
                (12, Some(1)),
                (13, Some(2)),
                (14, Some(2)),
                (15, Some(2)),
                (16, Some(2)),
                (10000, None),
            ]),
            source_at,
            vehicle_id,
            &mut notes,
        )
        .unwrap()
        .unwrap();
        assert!(notes.is_empty(), "unexpected notes: {notes:?}");
        assert_eq!(event.door_front_left_closed, Some(true));
        assert_eq!(event.door_rear_right_closed, Some(true));
        assert_eq!(event.closure_frunk_closed, Some(false));
        // AJAR while the powered liftgate closes is still "not closed".
        assert_eq!(event.closure_liftgate_closed, Some(false));
        assert_eq!(event.window_rear_closed, Some(true));
        assert_eq!(event.window_fl_closed, Some(false));
        assert_eq!(event.window_rr_closed, Some(true));

        // Unexpected states and positions are skipped without discarding the
        // frame, and each one is reported for ingestion diagnostics.
        let mut notes = Vec::new();
        let event = decode_vehicle_telemetry_with_notes(
            "body.closures.states",
            &closure_frame(&[
                (1, Some(4)),
                (2, None),
                (5, Some(2)),
                (20, Some(2)),
                (10000, None),
            ]),
            source_at,
            vehicle_id,
            &mut notes,
        )
        .unwrap()
        .unwrap();
        // OPENING is not closed; a missing status means the closure is not
        // fitted and is skipped silently.
        assert_eq!(event.door_front_left_closed, Some(false));
        assert_eq!(event.door_front_right_closed, None);
        assert_eq!(event.closure_frunk_closed, Some(true));
        assert_eq!(
            notes,
            vec!["skipped unmapped closure position 20 with state 2"]
        );
    }

    #[test]
    fn r1_closure_frame_maps_app_positions_and_skips_absent_closures() {
        // Observed R1S frame with the frunk and liftgate open: the tailgate
        // (6), side bins (8, 9), and tonneau (11) are not fitted, and
        // position 10 is the charge port door.
        let mut notes = Vec::new();
        let event = decode_vehicle_telemetry_with_notes(
            "body.closures.states",
            &closure_frame(&[
                (1, Some(2)),
                (2, Some(2)),
                (3, Some(2)),
                (4, Some(2)),
                (5, Some(1)),
                (6, None),
                (7, Some(1)),
                (8, None),
                (9, None),
                (10, Some(2)),
                (11, None),
                (12, Some(2)),
                (13, Some(2)),
                (14, Some(2)),
                (15, Some(2)),
                (10000, Some(2)),
            ]),
            Utc::now(),
            Uuid::new_v4(),
            &mut notes,
        )
        .unwrap()
        .unwrap();
        assert_eq!(event.door_rear_right_closed, Some(true));
        assert_eq!(event.closure_frunk_closed, Some(false));
        assert_eq!(event.closure_liftgate_closed, Some(false));
        assert_eq!(event.closure_tailgate_closed, None);
        assert_eq!(event.side_bin_left_closed, None);
        assert_eq!(event.side_bin_right_closed, None);
        assert_eq!(event.tonneau_closed, None);
        assert_eq!(event.window_rr_closed, Some(true));
        assert_eq!(event.charge_port_open, Some(false));
        assert!(notes.is_empty(), "{notes:?}");

        // An R1T: tailgate closing, left side bin open, right side bin and
        // tonneau closed.
        let mut notes = Vec::new();
        let event = decode_vehicle_telemetry_with_notes(
            "body.closures.states",
            &closure_frame(&[(6, Some(5)), (8, Some(1)), (9, Some(2)), (11, Some(2))]),
            Utc::now(),
            Uuid::new_v4(),
            &mut notes,
        )
        .unwrap()
        .unwrap();
        assert_eq!(event.closure_tailgate_closed, Some(false));
        assert_eq!(
            event.closure_transitions,
            Some(std::collections::BTreeMap::from([(
                "closure_tailgate_closed".to_owned(),
                ClosureTransition::Closing,
            )]))
        );
        assert_eq!(event.side_bin_left_closed, Some(false));
        assert_eq!(event.side_bin_right_closed, Some(true));
        assert_eq!(event.tonneau_closed, Some(true));
        assert!(notes.is_empty(), "{notes:?}");
    }

    #[test]
    fn closure_transitional_states_mean_not_closed() {
        let vehicle_id = Uuid::new_v4();
        let source_at = Utc::now();
        let mut notes = Vec::new();
        let event = decode_vehicle_telemetry_with_notes(
            "body.closures.states",
            &closure_frame(&[
                (1, Some(2)),
                (5, Some(3)),
                (7, Some(3)),
                (16, Some(3)),
                (20, Some(3)),
                (10000, Some(3)),
            ]),
            source_at,
            vehicle_id,
            &mut notes,
        )
        .unwrap()
        .unwrap();
        // AJAR closures are not closed; the rear drop glass has no field.
        assert_eq!(event.door_front_left_closed, Some(true));
        assert_eq!(event.closure_frunk_closed, Some(false));
        assert_eq!(event.closure_liftgate_closed, Some(false));
        // An unknown position, or a sentinel that carries a state, is
        // reported even while in the moving state.
        assert_eq!(
            notes,
            vec!["skipped unmapped closure position 20 with state 3"]
        );
    }

    #[test]
    fn r2_decoder_rejects_bad_values_and_ignores_unknown_topics() {
        let vehicle_id = Uuid::new_v4();
        let source_at = Utc::now();
        // A bad value skips that part of the frame, never the whole frame.
        let mut notes = Vec::new();
        assert!(decode_vehicle_telemetry_with_notes(
            "dynamics.vehicle.gnss",
            &GnssState {
                latitude: Some(91.0),
                longitude: Some(0.0),
                ..Default::default()
            }
            .encode_to_vec(),
            source_at,
            vehicle_id,
            &mut notes,
        )
        .unwrap()
        .is_none());
        assert_eq!(notes, vec!["skipped invalid or incomplete GNSS position"]);
        let mut notes = Vec::new();
        assert!(decode_vehicle_telemetry_with_notes(
            "vehicle.power.state",
            &PowerStateMessage { state: Some(99) }.encode_to_vec(),
            source_at,
            vehicle_id,
            &mut notes,
        )
        .unwrap()
        .is_none());
        assert_eq!(notes, vec!["skipped unknown power state 99"]);
        assert!(
            decode_vehicle_telemetry("vehicle.power.state", &[0x0a, 0xff], source_at, vehicle_id)
                .is_err(),
            "only an undecodable payload is rejected"
        );
        assert!(
            decode_vehicle_telemetry("unlisted.topic", &[], source_at, vehicle_id)
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn unknown_charging_schema_decodes_to_no_authoritative_fields() {
        let unknown = [0xa0, 0x06, 0x01];
        assert_eq!(
            drive_data::HvBatteryState::decode(unknown.as_slice())
                .unwrap()
                .charge_state,
            None
        );
        assert!(ChargingGraphGlobal::decode(unknown.as_slice())
            .unwrap()
            .segments
            .is_empty());
        assert_eq!(
            ChargingTimeEstimation::decode(unknown.as_slice())
                .unwrap()
                .remaining_minutes,
            None
        );
        let status = ChargingStatus::decode(unknown.as_slice()).unwrap();
        assert!(
            status.plug_connection_status.is_none()
                && status.display_status.is_none()
                && status.evse_type.is_none()
        );
    }

    #[test]
    fn session_association_enforces_canonical_window() {
        let started = Utc::now();
        let id = Uuid::new_v4();
        let context = crate::ingestion::worker::ActiveSessionContext {
            session_id: Some(id),
            started_at: Some(started),
            ended_at: None,
        };
        assert_eq!(matching_active_session(&context, started), Some(id));
        assert_eq!(
            matching_active_session(&context, started - chrono::Duration::seconds(1)),
            None
        );
        let terminal = crate::ingestion::worker::ActiveSessionContext {
            ended_at: Some(started + chrono::Duration::minutes(1)),
            ..context
        };
        assert_eq!(
            matching_active_session(&terminal, started + chrono::Duration::minutes(2)),
            None
        );
    }
}
