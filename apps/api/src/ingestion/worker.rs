//! Per-vehicle ingestion worker: WS + poll + trip/charge detection + DB writes.

use chrono::{DateTime, Duration, Utc};
use redis::AsyncCommands;
use sqlx::{pool::PoolConnection, PgPool, Postgres};
use tokio::sync::{broadcast, mpsc, watch};
use uuid::Uuid;

use crate::{
    config::Config,
    db::vehicles::get_vehicle_owner_id,
    ingestion::{
        charge_detector::{ActiveChargeSessionSnapshot, ChargeDetectorState, ChargeEvent},
        closure_motion::{ClosureMotionMap, ClosureMotionTracker},
        parser, rivian_poll,
        session_store::{decrypt_tokens, RivianTokenBundle},
        tire_validity::TireValidityGate,
        trip_detector::{
            compute_distance_odometer_or_gps, compute_trip_energy, TripDetectorState, TripEvent,
        },
        trip_signals::{FusionDiagnostics, TripSignalFusion},
        ws_client::{self, WsInboundEvent, WsInboundKind},
    },
    models::{
        state_period::VehicleState,
        telemetry::{ChargerState, PowerState, TelemetryEvent},
    },
    services::{
        drive_state::{flag, Signal, Source, StateRecorder},
        geofences::match_geofence,
        ingestion_capture::{self, Kind as CaptureKind},
        trip_drive_data,
        trip_enrichment::{resolve_trip_location, MatchedLocation},
        trip_routes::build_route_preview,
        weather_enrichment,
    },
};

#[cfg(test)]
mod charge_close_tests;
#[cfg(test)]
mod cold_limit_tests;
mod gnss_gate;
mod lock_clock;
mod mode_clock;
#[cfg(test)]
mod standby_tests;
mod state_decisions;

use gnss_gate::GnssClock;
use lock_clock::LockClock;
use mode_clock::ModeClock;
use state_decisions::{is_synthetic_control, runtime_health_update_for_ws_control};

/// `message_type` of a Parallax cabin temperature frame.
const PARALLAX_CABIN_MESSAGE: &str = "parallax:comfort.cabin.cabin_temperatures";
const MIN_TRIP_DISTANCE_MILES: f64 = 0.1;
const ADVISORY_LOCK_NAMESPACE: i64 = 0x52_49_56_57; // "RIVW"
const WS_WATCHDOG_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(600);
/// Legacy fused speed above this means the vehicle is moving (Parallax watchdog).
const LEGACY_MOTION_MPH: f64 = 5.0;
/// Working out a trip's drive data takes milliseconds; ingestion never waits longer than this.
const TRIP_SETTLE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);
/// A cold limit that changed this long ago has only now been told.
const LATE_COLD_LIMIT: chrono::Duration = chrono::Duration::minutes(5);
/// Trips older than this keep what they have.
const LATE_COLD_LIMIT_MAX_AGE: chrono::Duration = chrono::Duration::days(30);
const LATE_SETTLE_BUDGET: std::time::Duration = std::time::Duration::from_secs(120);
const CHARGE_DETECTOR_REHYDRATE_LOOKBACK_HOURS: i32 = 12;
const CHARGE_DETECTOR_REHYDRATE_STALENESS_MINUTES: i32 = 120;
const STATE_PERIOD_RECONCILE_LOOKBACK_HOURS: i64 = 24;
const STATE_PERIOD_RECONCILE_INTERVAL: std::time::Duration =
    std::time::Duration::from_secs(15 * 60);

/// Lifecycle context shared with isolated enrichment consumers.  Canonical
/// telemetry is the only producer; consumers may associate samples but never
/// create or close a session.
#[derive(Debug, Clone, Default)]
pub struct ActiveSessionContext {
    pub session_id: Option<Uuid>,
    pub started_at: Option<DateTime<Utc>>,
    pub ended_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LegacyChargingSessionClass {
    Null,
    Missing,
    Malformed,
    AllNull,
    Meaningful,
}

impl LegacyChargingSessionClass {
    fn as_str(self) -> &'static str {
        match self {
            Self::Null => "null",
            Self::Missing => "missing",
            Self::Malformed => "malformed",
            Self::AllNull => "all_null",
            Self::Meaningful => "meaningful",
        }
    }
}

/// Classify legacy frames without treating empty frames as fresh data.
pub fn classify_legacy_charging_session(
    value: Option<&serde_json::Value>,
) -> LegacyChargingSessionClass {
    let Some(value) = value else {
        return LegacyChargingSessionClass::Missing;
    };
    if value.is_null() {
        return LegacyChargingSessionClass::Null;
    }
    let Some(object) = value.as_object() else {
        return LegacyChargingSessionClass::Malformed;
    };
    if object.is_empty() {
        return LegacyChargingSessionClass::AllNull;
    }
    if object.values().all(serde_json::Value::is_null) {
        LegacyChargingSessionClass::AllNull
    } else {
        LegacyChargingSessionClass::Meaningful
    }
}

#[derive(Debug, sqlx::FromRow)]
struct ActiveChargeDetectorRow {
    session_id: Uuid,
    started_at: DateTime<Utc>,
    last_charge_ts: DateTime<Utc>,
    last_power_ts: Option<DateTime<Utc>>,
    location_lat: Option<f64>,
    location_lng: Option<f64>,
    soc_start: Option<f64>,
    last_soc: Option<f64>,
    charge_limit: Option<f64>,
    battery_capacity_wh: Option<f64>,
    energy_used_wh: Option<f64>,
    peak_charge_kw: Option<f64>,
}

#[derive(Debug, Clone)]
struct ActiveStatePeriod {
    id: i64,
    state: VehicleState,
    started_at: DateTime<Utc>,
}

#[derive(Debug, sqlx::FromRow)]
struct ActiveStatePeriodRow {
    id: i64,
    state: String,
    started_at: DateTime<Utc>,
}

#[derive(Debug, sqlx::FromRow)]
struct StateTailRow {
    ts: DateTime<Utc>,
    power_state: Option<String>,
    charger_state: Option<String>,
    ota_status: Option<String>,
    ota_current_status: Option<String>,
    is_online: Option<bool>,
}

/// Why a vehicle worker returned, so the supervisor knows whether to start it
/// again on its own.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkerExit {
    /// It was told to stop.
    Stopped,
    /// It cannot run until something changes (credentials, the server key, the
    /// vehicle row, the collection pause). The action that changes it (a
    /// reconnect, a resume) starts the worker again.
    NeedsAction,
    /// A dependency was unavailable (the database, Redis, or the collector lock
    /// held by another instance). Starting again later can succeed.
    Retry,
}

pub async fn run_vehicle_worker(
    vehicle_id: Uuid,
    pool: PgPool,
    redis: redis::Client,
    age_key: String,
    config: Config,
    shutdown: broadcast::Receiver<()>,
) -> WorkerExit {
    tracing::debug!(vehicle_id = %vehicle_id, "worker task starting");

    let identity = match age_key.parse::<age::x25519::Identity>() {
        Ok(k) => k,
        Err(e) => {
            tracing::error!(
                vehicle_id=%vehicle_id,
                error=%e,
                reason="age_key_invalid",
                "worker stopped: server age key is invalid"
            );
            return WorkerExit::NeedsAction;
        }
    };

    // Load credentials
    let creds_row = sqlx::query_scalar::<_, Vec<u8>>(
        "SELECT encrypted_tokens FROM riviamigo.vehicle_credentials WHERE vehicle_id = $1",
    )
    .bind(vehicle_id)
    .fetch_optional(&pool)
    .await;

    let _tokens: RivianTokenBundle = match creds_row {
        Ok(Some(encrypted_tokens)) => match decrypt_tokens(&encrypted_tokens, &identity) {
            Ok(t) => t,
            Err(e) => {
                tracing::error!(
                    vehicle_id=%vehicle_id,
                    error=?e,
                    reason="credentials_invalid",
                    "worker stopped: stored rivian credentials could not be decrypted"
                );
                upsert_health(
                    &pool,
                    vehicle_id,
                    false,
                    "error",
                    &e.to_string(),
                    Some("needs_reauth"),
                    Some("credentials_invalid"),
                )
                .await;
                return WorkerExit::NeedsAction;
            }
        },
        Ok(None) => {
            tracing::error!(
                vehicle_id=%vehicle_id,
                reason="credentials_missing",
                "worker stopped: rivian credentials are missing; reconnect the vehicle"
            );
            upsert_health(
                &pool,
                vehicle_id,
                false,
                "error",
                "Rivian credentials are missing; reconnect the vehicle",
                Some("needs_reauth"),
                Some("credentials_missing"),
            )
            .await;
            return WorkerExit::NeedsAction;
        }
        Err(e) => {
            tracing::warn!(
                vehicle_id=%vehicle_id,
                error=%e,
                reason="credentials_lookup_failed",
                "worker stopped on a transient failure; it will restart"
            );
            return WorkerExit::Retry;
        }
    };

    let mut lock_conn = match acquire_collector_lock(&pool, vehicle_id).await {
        Ok(Some(conn)) => conn,
        Ok(None) => {
            increment_counter(&pool, vehicle_id, "collector_lock_skips").await;
            upsert_health(
                &pool,
                vehicle_id,
                false,
                "passive",
                "collector lock held",
                Some("authorized"),
                None,
            )
            .await;
            tracing::info!(vehicle_id = %vehicle_id, "collector lock held by another instance; worker staying passive");
            return WorkerExit::Retry;
        }
        Err(e) => {
            tracing::warn!(
                vehicle_id=%vehicle_id,
                error=%e,
                reason="collector_lock_failed",
                "worker stopped on a transient failure; it will restart"
            );
            return WorkerExit::Retry;
        }
    };

    upsert_health(
        &pool,
        vehicle_id,
        false,
        "starting",
        "Initializing Rivian telemetry collector",
        Some("authorized"),
        None,
    )
    .await;

    let (ev_tx, mut ev_rx) = mpsc::channel::<WsInboundEvent>(256);
    // Keep Parallax delivery bounded and independent from the legacy socket.
    let (parallax_tx, mut parallax_rx) = mpsc::channel::<crate::parallax::ForwardedTelemetry>(256);

    // Get rivian_vehicle_id. A failed read is not the same as a missing row:
    // only a vehicle that is gone should stop the worker for good.
    let riv_id: Result<Option<String>, sqlx::Error> =
        sqlx::query_scalar("SELECT rivian_vehicle_id FROM riviamigo.vehicles WHERE id = $1")
            .bind(vehicle_id)
            .fetch_optional(&pool)
            .await;

    let rivian_vehicle_id = match riv_id {
        Ok(Some(id)) => id,
        Ok(None) => {
            tracing::warn!(
                vehicle_id=%vehicle_id,
                reason="vehicle_missing",
                "worker stopped: vehicle row not found"
            );
            release_collector_lock_logged(&mut lock_conn, vehicle_id).await;
            return WorkerExit::NeedsAction;
        }
        Err(e) => {
            tracing::warn!(
                vehicle_id=%vehicle_id,
                error=%e,
                reason="vehicle_lookup_failed",
                "worker stopped on a transient failure; it will restart"
            );
            release_collector_lock_logged(&mut lock_conn, vehicle_id).await;
            return WorkerExit::Retry;
        }
    };
    // Fetch owner user_id (needed for wallbox enrichment).
    let user_id: Option<Uuid> =
        match sqlx::query_scalar("SELECT user_id FROM riviamigo.vehicles WHERE id = $1")
            .bind(vehicle_id)
            .fetch_optional(&pool)
            .await
        {
            Ok(user_id) => user_id,
            Err(error) => {
                tracing::warn!(
                    vehicle_id=%vehicle_id,
                    error=%error,
                    "owner lookup failed; wallbox enrichment runs without an owner"
                );
                None
            }
        };

    // The worker holds this connection for its whole lifetime, so it must
    // survive a Redis restart. A bare MultiplexedConnection stays dead after
    // the server drops it; ConnectionManager reconnects on the next command.
    let mut redis_conn = match redis.get_connection_manager().await {
        Ok(c) => c,
        Err(e) => {
            tracing::warn!(
                vehicle_id=%vehicle_id,
                error=%e,
                reason="redis_connect_failed",
                "redis connection failed; worker will retry"
            );
            upsert_health(
                &pool,
                vehicle_id,
                false,
                "error",
                "Telemetry collector could not connect to Redis",
                Some("authorized"),
                None,
            )
            .await;
            release_collector_lock_logged(&mut lock_conn, vehicle_id).await;
            return WorkerExit::Retry;
        }
    };
    let mut live_publish = LivePublishHealth::default();
    let mut frame_writes = FrameWriteHealth::default();

    let mut worker_shutdown = shutdown.resubscribe();
    let spawn_ws_loop = || {
        let ws_shutdown = shutdown.resubscribe();
        let ev_tx_ws = ev_tx.clone();
        let riv_id_clone = rivian_vehicle_id.clone();
        let ws_config = config.clone();
        let ws_pool = pool.clone();
        let ws_age_key = age_key.clone();
        tokio::spawn(async move {
            ws_client::run_ws_loop(
                vehicle_id,
                riv_id_clone,
                ws_pool,
                ws_age_key,
                ev_tx_ws,
                ws_shutdown,
                ws_config,
            )
            .await;
        })
    };
    let http_client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .unwrap_or_else(|error| {
            tracing::warn!(
                vehicle_id=%vehicle_id,
                error=%error,
                "http client build failed; using a client without the request timeout"
            );
            reqwest::Client::default()
        });

    // ── Poll tasks ───────────────────────────────────────────────────────────
    // Channel to push PowerState changes from the main event loop to the poll loop.
    let (power_state_tx, power_state_rx) = watch::channel::<Option<PowerState>>(None);
    let (charging_tx, charging_rx) = watch::channel(false);
    let (active_session_tx, active_session_rx) =
        watch::channel::<ActiveSessionContext>(ActiveSessionContext::default());
    // Source time of the latest legacy sample showing motion. The Parallax
    // watchdog uses it to tell a quiet parked vehicle from a dead subscription.
    let (legacy_motion_tx, legacy_motion_rx) = watch::channel::<Option<DateTime<Utc>>>(None);

    // Repair only the bounded active tail before detector rehydration.  The
    // service is transactional and journal-idempotent; broad historical
    // canonicalization is intentionally not part of worker startup.
    if let Err(error) =
        crate::services::charge_session_repair::heal_active_tail(&pool, vehicle_id).await
    {
        tracing::warn!(vehicle_id=%vehicle_id, error=%error, "active charge-session startup healing failed");
    }

    // Finished sessions take the charger type Rivian's EVSE type names, and
    // an AC type too fast for AC becomes DC. One bounded update; it changes
    // nothing once every session agrees.
    match crate::services::charge_sessions::reconcile_charger_types(&pool, Some(vehicle_id)).await {
        Ok(0) => {}
        Ok(corrected) => tracing::info!(
            vehicle_id=%vehicle_id,
            corrected,
            "charge-session charger types corrected"
        ),
        Err(error) => {
            tracing::warn!(vehicle_id=%vehicle_id, error=%error, "charge-session charger type correction failed");
        }
    }

    // Sessions recorded before charging windows were trimmed to measured
    // power and battery rises are checked once, in small detached batches,
    // after network sessions missing their Rivian-billed price are repriced.
    {
        let pool2 = pool.clone();
        tokio::spawn(async move {
            match crate::services::cost::reprice_unapplied_paid_totals(&pool2, vehicle_id).await {
                Ok(0) => {}
                Ok(repriced) => tracing::info!(
                    vehicle_id=%vehicle_id,
                    repriced,
                    "network charge sessions repriced from their Rivian-billed totals"
                ),
                Err(error) => {
                    tracing::warn!(vehicle_id=%vehicle_id, error=%error, "network charge-session repricing failed");
                }
            }
            for _ in 0..20 {
                match crate::services::charge_window::trim_vehicle_sessions(
                    &pool2,
                    Some(vehicle_id),
                    true,
                    Some(50),
                )
                .await
                {
                    Ok(summary) => {
                        if summary.trimmed > 0 {
                            tracing::info!(
                                vehicle_id=%vehicle_id,
                                checked = summary.checked,
                                trimmed = summary.trimmed,
                                "historical charge sessions trimmed to active charging"
                            );
                        }
                        // A batch where every session failed would come back
                        // the same next time.
                        if summary.checked < 50 || summary.failed == summary.checked {
                            break;
                        }
                    }
                    Err(error) => {
                        tracing::warn!(vehicle_id=%vehicle_id, error=%error, "historical charge-window trim failed");
                        break;
                    }
                }
            }
            // Then sessions recorded before Rivian's delivered energy was
            // kept get it from the stored breakdown readings and history
            // records, once each, in the same small batches.
            for _ in 0..20 {
                match crate::services::charge_energy::settle_unsettled_sessions(
                    &pool2,
                    Some(vehicle_id),
                    50,
                )
                .await
                {
                    Ok(summary) => {
                        if summary.updated > 0 {
                            tracing::info!(
                                vehicle_id=%vehicle_id,
                                checked = summary.checked,
                                updated = summary.updated,
                                "historical charge sessions given Rivian-reported energy"
                            );
                        }
                        if summary.checked < 50 || summary.failed == summary.checked {
                            break;
                        }
                    }
                    Err(error) => {
                        tracing::warn!(vehicle_id=%vehicle_id, error=%error, "historical charge-session energy settle failed");
                        break;
                    }
                }
            }
            // Last, with energy settled: sessions priced when every top-up
            // got the session fee are repriced once.
            match crate::services::cost::reprice_session_fees_per_plug_in(&pool2, vehicle_id).await
            {
                Ok(0) => {}
                Ok(repriced) => tracing::info!(
                    vehicle_id=%vehicle_id,
                    repriced,
                    "charge sessions repriced with one session fee per plug-in"
                ),
                Err(error) => {
                    tracing::warn!(vehicle_id=%vehicle_id, error=%error, "session-fee repricing failed");
                }
            }
            // Costs stored before the fee was kept separately get it where
            // it can be told from the cost, which itself never changes.
            match crate::services::cost::fill_stored_session_fees(&pool2, vehicle_id).await {
                Ok(0) => {}
                Ok(filled) => tracing::info!(
                    vehicle_id=%vehicle_id,
                    filled,
                    "stored charge sessions given their session-fee breakdown"
                ),
                Err(error) => {
                    tracing::warn!(vehicle_id=%vehicle_id, error=%error, "stored session-fee lookup failed");
                }
            }
        });
    }

    let mut trip_det = TripDetectorState::new(vehicle_id);
    let mut trip_signals = TripSignalFusion::default();
    let mut active_session_started_at = None;
    let mut charge_det =
        if let Some(snapshot) = load_active_charge_snapshot(&pool, vehicle_id).await {
            tracing::info!(
                vehicle_id=%vehicle_id,
                charge_session_id=%snapshot.session_id,
                started_at=%snapshot.started_at,
                "rehydrated active charge detector state from stamped telemetry"
            );
            active_session_started_at = Some(snapshot.started_at);
            ChargeDetectorState::from_snapshot(vehicle_id, snapshot)
        } else {
            ChargeDetectorState::new(vehicle_id)
        };
    let _ = active_session_tx.send(ActiveSessionContext {
        session_id: charge_det.active_session_id(),
        started_at: active_session_started_at,
        ended_at: None,
    });

    // Historical association is deliberately detached and chunked. It may
    // enrich old graph samples, but cannot delay or drive canonical ingestion.
    {
        let pool2 = pool.clone();
        tokio::spawn(async move {
            for _ in 0..10 {
                match crate::services::charge_session_repair::reconcile_unassociated_parallax_samples(
                    &pool2, vehicle_id, 250,
                )
                .await
                {
                    Ok(stats) if stats.scanned == 250 => continue,
                    Ok(_) => break,
                    Err(error) => {
                        tracing::warn!(vehicle_id=%vehicle_id, error=%error, "historical parallax session reconciliation failed");
                        break;
                    }
                }
            }
        });
    }

    // Start all acquisition companions only after repair and detector
    // rehydration have published the canonical active-session context.
    {
        let uid = user_id.unwrap_or(Uuid::nil());
        let pool2 = pool.clone();
        let client2 = http_client.clone();
        let age_key2 = age_key.clone();
        let baseline_tx = ev_tx.clone();
        tokio::spawn(async move {
            rivian_poll::run_startup_polls(vehicle_id, uid, pool2, client2, age_key2, baseline_tx)
                .await;
        });
    }
    {
        let pool2 = pool.clone();
        let client2 = http_client.clone();
        let redis2 = redis.clone();
        let age_key2 = age_key.clone();
        let poll_shutdown = shutdown.resubscribe();
        tokio::spawn(async move {
            rivian_poll::run_poll_loop(
                vehicle_id,
                pool2,
                client2,
                age_key2,
                rivian_poll::PollLoopSignals {
                    power_state_rx,
                    charging_rx,
                    shutdown: poll_shutdown,
                },
                redis2,
            )
            .await;
        });
    }
    let mut parallax_handle = if parallax_enabled() {
        Some(crate::parallax::spawn_in_process(
            pool.clone(),
            vehicle_id,
            rivian_vehicle_id.clone(),
            age_key.clone(),
            crate::parallax::InProcessChannels {
                telemetry_tx: parallax_tx,
                active_sessions: active_session_rx,
                legacy_motion: legacy_motion_rx,
            },
            shutdown.resubscribe(),
        ))
    } else {
        if let Err(error) = sqlx::query(
            "INSERT INTO riviamigo.parallax_collector_state(vehicle_id,status,last_error,schema_version) VALUES($1,'disabled','PARALLAX_ENABLED=false',1) ON CONFLICT(vehicle_id) DO UPDATE SET status='disabled',last_error='PARALLAX_ENABLED=false',updated_at=now()",
        )
        .bind(vehicle_id)
        .execute(&pool)
        .await
        {
            tracing::warn!(vehicle_id=%vehicle_id, error=%error, "parallax disabled state write failed");
        }
        None
    };
    // ────────────────────────────────────────────────────────────────────────

    // Rehydrate the detector before opening the socket.  This ordering is
    // important on restart: the first frame must be evaluated against the
    // existing session UUID instead of racing startup with a fresh detector.
    let mut ws_handle = spawn_ws_loop();
    // State periods are durable state, not a best-effort in-memory overlay.
    // Rehydrate before processing any new payload so a worker restart can close
    // the existing period instead of colliding with the partial unique index.
    let mut active_state_period = match reconcile_state_period_tail(&pool, vehicle_id, None).await {
        Ok(period) => period,
        Err(error) => {
            tracing::warn!(vehicle_id=%vehicle_id, error=%error, "state-period startup reconciliation failed; will retry during ingestion");
            match load_open_state_period(&pool, vehicle_id).await {
                Ok(period) => period,
                Err(error) => {
                    tracing::warn!(vehicle_id=%vehicle_id, error=%error, "state-period startup rehydration failed");
                    None
                }
            }
        }
    };
    // Software version tracking: the open history entry as last recorded.
    // `None` until the first version is seen, so the first one is always
    // reconciled with the database.
    let mut open_software: Option<OpenSoftwareVersion> = None;
    // OTA available version tracking (triggers release notes fetch on change).
    let mut last_ota_available_version: Option<String> = None;
    let mut persistence_gate = TelemetryPersistenceGate::new(vehicle_id);
    persistence_gate.gnss = GnssClock::seeded(&pool, vehicle_id).await;
    let mut facing_inputs = crate::services::vehicle_facing::FacingInputs::default();
    let mut raw_cleanup_tick: u64 = 0;
    // Shared counter batch — flushed every 50 events to amortize DB upserts.
    let mut counter_batch = CounterBatch::new(vehicle_id);
    let mut counter_flush_tick: u64 = 0;
    let mut legacy_counts = [0_i64; 5];
    let mut legacy_last_class: Option<LegacyChargingSessionClass> = None;
    let mut legacy_last_frame_at: Option<DateTime<Utc>> = None;
    let mut legacy_last_meaningful_at: Option<DateTime<Utc>> = None;
    let mut legacy_last_log = tokio::time::Instant::now() - std::time::Duration::from_secs(60);

    // Track the most recent inbound WS/control event so we can restart a
    // connection that stays silently wedged while still holding the worker lock.
    let mut last_ws_inbound_at = tokio::time::Instant::now();
    let mut closure_motion = ClosureMotionTracker::default();
    let mut tire_validity = TireValidityGate::default();
    let mut mode_clock = ModeClock::default();
    let mut lock_clock = LockClock::seeded(&pool, vehicle_id, Utc::now()).await;
    let mut drive_states = StateRecorder::new(Source::VehicleState);
    let mut state_reconcile_interval = tokio::time::interval(STATE_PERIOD_RECONCILE_INTERVAL);
    state_reconcile_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    // Startup reconciliation above already covered the current tail.
    state_reconcile_interval.tick().await;
    let exit = loop {
        // Set (with the vehicle's original timestamp) for Parallax state
        // re-learned from a re-sent snapshot.
        let mut snapshot_source_at: Option<DateTime<Utc>> = None;
        let inbound = tokio::select! {
            _ = worker_shutdown.recv() => {
                break WorkerExit::Stopped;
            }
            _ = state_reconcile_interval.tick() => {
                match reconcile_state_period_tail(&pool, vehicle_id, active_state_period.clone()).await {
                    Ok(period) => active_state_period = period,
                    Err(error) => tracing::warn!(vehicle_id=%vehicle_id, error=%error, "state-period tail reconciliation failed"),
                }
                continue;
            }
            _ = tokio::time::sleep_until(last_ws_inbound_at + WS_WATCHDOG_TIMEOUT) => {
                tracing::warn!(
                    vehicle_id=%vehicle_id,
                    timeout_seconds=WS_WATCHDOG_TIMEOUT.as_secs(),
                    reason="rivian_ws_silent",
                    "websocket silent past the watchdog timeout; restarting websocket collector"
                );
                upsert_health(
                    &pool,
                    vehicle_id,
                    false,
                    "stale",
                    "No Rivian WS messages received within the watchdog window; restarting websocket collector",
                    None,
                    Some("rivian_ws_silent"),
                )
                .await;
                ws_handle.abort();
                let _ = (&mut ws_handle).await;
                ws_handle = spawn_ws_loop();
                last_ws_inbound_at = tokio::time::Instant::now();
                continue;
            }
            // Normal event path.
            msg = ev_rx.recv() => match msg {
                Some(ev) => ev,
                // Unexpected: the worker keeps a sender for its websocket
                // loop. Let the supervisor start a fresh worker.
                None => {
                    tracing::warn!(
                        vehicle_id=%vehicle_id,
                        reason="event_channel_closed",
                        "worker stopped on a transient failure; it will restart"
                    );
                    break WorkerExit::Retry;
                }
            },
            parallax_event = parallax_rx.recv(), if parallax_handle.is_some() && !parallax_rx.is_closed() => match parallax_event {
                Some(forwarded) => {
                    snapshot_source_at = forwarded.snapshot.then_some(forwarded.source_at);
                    WsInboundEvent {
                        kind: WsInboundKind::Telemetry,
                        received_at: Utc::now(),
                        raw: String::new(),
                        message_type: Some(format!("parallax:{}", forwarded.topic)),
                        telemetry: Some(forwarded.event),
                        charging_session: None,
                        battery_cell_type: None,
                    }
                }
                None => continue,
            },
            // Monitor the WS task; log if it exits unexpectedly.
            result = &mut ws_handle => {
                match result {
                    Ok(()) => tracing::warn!(vehicle_id=%vehicle_id, reason="ws_task_exited", "websocket task exited cleanly; restarting websocket collector"),
                    Err(e) if e.is_panic() => tracing::error!(vehicle_id=%vehicle_id, reason="ws_task_panicked", "websocket task panicked; restarting websocket collector"),
                    Err(e) => tracing::warn!(vehicle_id=%vehicle_id, error=%e, reason="ws_task_failed", "websocket task exited with an error; restarting websocket collector"),
                }
                upsert_health(
                    &pool,
                    vehicle_id,
                    false,
                    "degraded",
                    "Rivian websocket collector exited unexpectedly; restarting",
                    None,
                    Some("rivian_ws_restarting"),
                )
                .await;
                ws_handle = spawn_ws_loop();
                last_ws_inbound_at = tokio::time::Instant::now();
                continue;
            }
        };
        let is_parallax = inbound
            .message_type
            .as_deref()
            .is_some_and(|kind| kind.starts_with("parallax:"));
        tracing::trace!(
            vehicle_id=%vehicle_id,
            kind=?inbound.kind,
            message_type=inbound.message_type.as_deref().unwrap_or("none"),
            is_parallax=is_parallax,
            has_telemetry=inbound.telemetry.is_some(),
            "frame received"
        );
        let capturing = ingestion_capture::is_capturing(vehicle_id);
        if capturing && !is_parallax {
            if let Some((kind, fields)) = legacy_capture_fields(&inbound) {
                ingestion_capture::record(vehicle_id, kind, fields);
            }
        }
        if !is_parallax && inbound.message_type.as_deref() != Some("baseline") {
            last_ws_inbound_at = tokio::time::Instant::now();
            handle_inbound_accounting(&pool, vehicle_id, &config, &inbound, &mut counter_batch)
                .await;
        }
        raw_cleanup_tick += 1;
        counter_flush_tick += 1;
        if raw_cleanup_tick.is_multiple_of(500) {
            cleanup_raw_events(&pool, config.rivian_raw_event_retention_days).await;
        }
        if counter_flush_tick.is_multiple_of(50) {
            counter_batch.flush(&pool).await;
            flush_legacy_charging_diagnostics(
                &pool,
                vehicle_id,
                &mut legacy_counts,
                legacy_last_class,
                legacy_last_frame_at,
                legacy_last_meaningful_at,
            )
            .await;
        }

        if inbound.kind == WsInboundKind::ChargingSession {
            if let Ok(raw) = serde_json::from_str::<serde_json::Value>(&inbound.raw) {
                let class =
                    classify_legacy_charging_session(raw.pointer("/payload/data/chargingSession"));
                legacy_counts[match class {
                    LegacyChargingSessionClass::Null => 0,
                    LegacyChargingSessionClass::Missing => 1,
                    LegacyChargingSessionClass::Malformed => 2,
                    LegacyChargingSessionClass::AllNull => 3,
                    LegacyChargingSessionClass::Meaningful => 4,
                }] += 1;
                legacy_last_frame_at = Some(inbound.received_at);
                if class == LegacyChargingSessionClass::Meaningful {
                    legacy_last_meaningful_at = Some(inbound.received_at);
                }
                if legacy_last_class != Some(class)
                    && legacy_last_log.elapsed() >= std::time::Duration::from_secs(60)
                {
                    tracing::debug!(vehicle_id=%vehicle_id, classification=class.as_str(),
                        "legacy chargingSession frame classification changed");
                    legacy_last_log = tokio::time::Instant::now();
                }
                legacy_last_class = Some(class);
            }
        }

        if let Some(battery_cell_type) = inbound.battery_cell_type.as_deref() {
            if let Err(error) = upsert_battery_cell_type(&pool, vehicle_id, battery_cell_type).await
            {
                tracing::warn!(vehicle_id=%vehicle_id, error=%error, "battery cell type upsert failed");
            }
        }

        let Some(mut event) = inbound.telemetry else {
            // A chargingSession frame can arrive without a telemetry sample.
            // Keep the live projection fresh when a canonical session is known.
            if let Some(charging_session) = inbound.charging_session.as_ref() {
                apply_charging_session_update(
                    &pool,
                    &mut redis_conn,
                    vehicle_id,
                    charging_session,
                    inbound.received_at,
                    charge_det.active_session_id(),
                )
                .await;
            }
            continue;
        };

        if inbound.kind == WsInboundKind::Heartbeat {
            upsert_seen(
                &pool,
                vehicle_id,
                event.is_online.unwrap_or(true),
                event.ts,
                inbound.received_at,
                SeenKind::Heartbeat,
            )
            .await;
            continue;
        }

        // Before anything reads the sample: a parked vehicle's "not valid"
        // tire flags must not reach the live stream or the stored status.
        tire_validity.observe(&mut event);
        // Likewise a delayed lock report or a re-sent drive mode must not undo
        // a newer one.
        lock_clock.observe(&mut event, snapshot_source_at, inbound.received_at);
        mode_clock.observe(&mut event, snapshot_source_at, inbound.received_at);
        if !is_parallax {
            record_cold_limits(&pool, vehicle_id, &event, &mut drive_states).await;
        }

        let trip_id = trip_det.trip_id_for(&event);
        let charge_event = if is_parallax {
            // Parallax frames are partial vehicle state, not charge lifecycle
            // frames. A stream of GNSS updates must not time out a legacy
            // charge session or alter its canonical identity.
            ChargeEvent::NoChange
        } else {
            charge_det.process(&event)
        };

        if matches!(charge_event, ChargeEvent::SessionStarted) {
            active_session_started_at = Some(event.ts);
            if let Some(started_session_id) = charge_det.active_session_id() {
                tracing::info!(vehicle_id=%vehicle_id, session_id=%started_session_id, "charge session started");
            }
        }
        let context = match &charge_event {
            ChargeEvent::SessionEnded(session) => ActiveSessionContext {
                session_id: None,
                started_at: Some(session.started_at),
                ended_at: Some(event.ts),
            },
            _ => ActiveSessionContext {
                session_id: charge_det.active_session_id(),
                started_at: active_session_started_at,
                ended_at: None,
            },
        };
        let _ = active_session_tx.send(context);
        if matches!(charge_event, ChargeEvent::SessionEnded(_)) {
            active_session_started_at = None;
        }
        let session_id = match &charge_event {
            ChargeEvent::SessionEnded(session) => Some(session.session_id),
            _ => charge_det.active_session_id(),
        };

        if let Some(session_id) = session_id {
            let materialized =
                ensure_active_charge_session(&pool, vehicle_id, session_id, &event).await;
            match (
                frame_writes.charge_session.observe(materialized.is_ok()),
                &materialized,
            ) {
                (OutageTransition::Failed, Err(error)) => tracing::warn!(
                    vehicle_id=%vehicle_id,
                    session_id=%session_id,
                    error=?error,
                    "active charge session materialization failed"
                ),
                (OutageTransition::Recovered, _) => tracing::info!(
                    vehicle_id=%vehicle_id,
                    "active charge session materialization recovered"
                ),
                (_, Err(error)) => tracing::trace!(
                    vehicle_id=%vehicle_id,
                    session_id=%session_id,
                    error=?error,
                    "active charge session materialization failed"
                ),
                _ => {}
            }
        }

        // Materialize the canonical row first.  The first useful legacy
        // chargingSession frame often shares this inbound envelope with the
        // telemetry sample that starts the detector session.
        if let Some(charging_session) = inbound.charging_session.as_ref() {
            apply_charging_session_update(
                &pool,
                &mut redis_conn,
                vehicle_id,
                charging_session,
                inbound.received_at,
                session_id,
            )
            .await;
        }

        // Publish live snapshot to Redis
        let motion = closure_motion.observe(&event, Utc::now());
        let snapshot = build_snapshot(&event, motion.as_ref());
        let topic = format!("vehicle:{vehicle_id}:status");
        let published = redis_conn.publish::<_, _, ()>(&topic, &snapshot).await;
        match (live_publish.observe(published.is_ok()), published) {
            (LivePublishTransition::Failed, Err(e)) => tracing::warn!(
                vehicle_id=%vehicle_id,
                error=%e,
                "redis publish failed; live status updates are paused until Redis is reachable"
            ),
            (LivePublishTransition::Recovered, _) => tracing::info!(
                vehicle_id=%vehicle_id,
                "redis publish recovered; live status updates resumed"
            ),
            (_, Err(e)) => {
                tracing::trace!(vehicle_id=%vehicle_id, error=%e, "redis publish failed");
            }
            _ => {}
        }

        // Update runtime state. A re-sent snapshot is state learned again,
        // not the vehicle reporting, so it must not refresh "last seen".
        let is_snapshot = snapshot_source_at.is_some();
        if !is_snapshot {
            upsert_seen(
                &pool,
                vehicle_id,
                event.is_online.unwrap_or(true),
                event.ts,
                inbound.received_at,
                SeenKind::Payload,
            )
            .await;
        }

        // A snapshot still updates the latest state, dated by the vehicle's
        // original timestamp so the latest-event time does not jump to now.
        let latest_status_result = match snapshot_source_at {
            Some(source_at) => {
                let mut dated = event.clone();
                dated.ts = source_at;
                upsert_latest_status(&pool, &dated).await
            }
            None => upsert_latest_status(&pool, &event).await,
        };
        match (
            frame_writes
                .latest_status
                .observe(latest_status_result.is_ok()),
            &latest_status_result,
        ) {
            (OutageTransition::Failed, Err(error)) => tracing::warn!(
                vehicle_id=%vehicle_id,
                error=?error,
                "latest-status upsert failed; live status is stale until the database recovers"
            ),
            (OutageTransition::Recovered, _) => tracing::info!(
                vehicle_id=%vehicle_id,
                "latest-status upsert recovered"
            ),
            (_, Err(error)) => tracing::trace!(
                vehicle_id=%vehicle_id,
                error=?error,
                "latest-status upsert failed"
            ),
            _ => {}
        }

        // Re-learned state is a re-sent value, not a new reading: it adds no
        // telemetry history row (counted as a duplicate) and no state-period
        // transition dated now.
        // Readings that are invalid or not newer than ones already seen are
        // dropped from the stored event; trip detection reads the original.
        let stored_event = if is_snapshot {
            event.clone()
        } else {
            persistence_gate.gnss.sanitize(&event, inbound.received_at)
        };
        let is_cabin_frame = inbound.message_type.as_deref() == Some(PARALLAX_CABIN_MESSAGE);
        let persistence_decision = if is_snapshot {
            PersistenceDecision::Suppress(SuppressionReason::Duplicate)
        } else if config.rivian_suppress_duplicate_telemetry {
            persistence_gate.decide_frame(&stored_event, is_cabin_frame)
        } else {
            PersistenceDecision::Persist
        };

        tracing::trace!(
            vehicle_id=%vehicle_id,
            persistence=persistence_label(&persistence_decision),
            "telemetry frame persistence decided"
        );
        if matches!(persistence_decision, PersistenceDecision::Persist) {
            let written = write_telemetry(&pool, &stored_event, trip_id, session_id).await;
            match (frame_writes.telemetry.observe(written.is_ok()), &written) {
                (OutageTransition::Failed, Err(error)) => tracing::error!(
                    vehicle_id=%vehicle_id,
                    error=?error,
                    "telemetry write failed; samples are not stored until the database recovers"
                ),
                (OutageTransition::Recovered, _) => tracing::info!(
                    vehicle_id=%vehicle_id,
                    "telemetry write recovered"
                ),
                (_, Err(error)) => tracing::trace!(
                    vehicle_id=%vehicle_id,
                    error=?error,
                    "telemetry write failed"
                ),
                _ => {}
            }
            if written.is_ok() {
                if is_cabin_frame {
                    persistence_gate.cabin_stored(&stored_event);
                }
                counter_batch.increment("telemetry_writes_persisted");
                mark_persisted(&pool, vehicle_id, event.ts).await;
                // The saved facing is worked out from stored telemetry, so it
                // is marked stale only after the row that can change it commits.
                if facing_inputs.stored(
                    event.gear_status.as_deref(),
                    event.speed_mph,
                    event.heading_deg,
                ) {
                    let marked =
                        crate::services::vehicle_facing::mark_stale(&pool, vehicle_id).await;
                    match (frame_writes.facing.observe(marked.is_ok()), &marked) {
                        (OutageTransition::Failed, Err(error)) => tracing::warn!(
                            vehicle_id=%vehicle_id,
                            error=%error,
                            "vehicle facing could not be marked stale; retrying with the next stored row"
                        ),
                        (OutageTransition::Recovered, _) => tracing::info!(
                            vehicle_id=%vehicle_id,
                            "vehicle facing mark stale recovered"
                        ),
                        (_, Err(error)) => tracing::trace!(
                            vehicle_id=%vehicle_id,
                            error=%error,
                            "vehicle facing mark stale failed"
                        ),
                        _ => {}
                    }
                    if marked.is_ok() {
                        facing_inputs.marked();
                    }
                }
            }
        } else if let PersistenceDecision::Suppress(reason) = persistence_decision {
            counter_batch.increment("telemetry_writes_suppressed");
            counter_batch.increment(reason.counter_column());
        }

        // ── State period tracking ────────────────────────────────────────────
        let charge_active = charge_det.active_session_id().is_some();
        let lifecycle = lifecycle_updates(&event, is_parallax, charge_active);
        if lifecycle.state_period && !is_snapshot {
            let current_state = infer_vehicle_state(&event);
            let transitioned = transition_state_period(
                &pool,
                vehicle_id,
                active_state_period.clone(),
                current_state,
                event.ts,
            )
            .await;
            match (
                frame_writes.state_period.observe(transitioned.is_ok()),
                &transitioned,
            ) {
                (OutageTransition::Failed, Err(error)) => tracing::warn!(
                    vehicle_id=%vehicle_id,
                    event_ts=%event.ts,
                    error=?error,
                    "state-period transition failed; durable state will be retried"
                ),
                (OutageTransition::Recovered, _) => tracing::info!(
                    vehicle_id=%vehicle_id,
                    "state-period transition recovered"
                ),
                (_, Err(error)) => tracing::trace!(
                    vehicle_id=%vehicle_id,
                    event_ts=%event.ts,
                    error=?error,
                    "state-period transition failed"
                ),
                _ => {}
            }
            if let Ok(period) = transitioned {
                active_state_period = period;
            }
        }

        // Keep the poll loop informed of the latest power state so it can
        // adapt its cadence (e.g. switch to 30-second live-session polling
        // while Charging).
        if lifecycle.power_state {
            let _ = power_state_tx.send(event.power_state.clone());
        }
        if lifecycle.charging {
            let _ = charging_tx.send(event.is_actively_charging());
        }
        if capturing {
            ingestion_capture::record(
                vehicle_id,
                CaptureKind::Ingestion,
                ingestion_capture_fields(
                    &event,
                    inbound.message_type.as_deref(),
                    is_parallax,
                    &charge_event,
                    &persistence_decision,
                    lifecycle,
                    charge_active,
                ),
            );
        }

        // ── Software version tracking ────────────────────────────────────────
        let reported_version = event.ota_current_version.as_deref();
        let reported_hash = event.ota_current_version_git_hash.as_deref();
        if reported_version.is_some() {
            let needs_write = match &open_software {
                None => true,
                Some(open) => {
                    software_version_action(Some(open), reported_version, reported_hash)
                        != SoftwareVersionAction::Keep
                }
            };
            if needs_write {
                if let Some(open) = record_software_version(
                    &pool,
                    vehicle_id,
                    reported_version,
                    reported_hash,
                    event.ts,
                )
                .await
                {
                    open_software = Some(open);
                }
            }
        }

        // ── OTA available version change ─────────────────────────────────────
        // OTA version arrives via WS telemetry; the getOTAUpdateDetails query
        // does not exist in Rivian's schema so we only track version changes
        // for logging purposes.
        if let Some(avail_ver) = &event.ota_available_version {
            if Some(avail_ver) != last_ota_available_version.as_ref() {
                tracing::debug!(vehicle_id=%vehicle_id, version=%avail_ver, "OTA available version changed");
                last_ota_available_version = Some(avail_ver.clone());
            }
        }

        // ── Trip detection ───────────────────────────────────────────────────
        let (trip_sample, fusion) = trip_signals.fuse_from(&event, is_parallax);
        if !is_parallax
            && trip_sample
                .speed_mph
                .is_some_and(|speed| speed > LEGACY_MOTION_MPH)
        {
            let _ = legacy_motion_tx.send(Some(trip_sample.speed_mph_ts.unwrap_or(event.ts)));
        }
        let start_decision = trip_det.start_decision(&trip_sample);
        let trip_event = trip_det.process(&trip_sample);
        if capturing {
            record_trip_diagnostics(
                vehicle_id,
                &event,
                &trip_sample,
                &fusion,
                trip_det.active_trip_id().is_some(),
                start_decision,
                &trip_event,
            );
        }
        if let TripEvent::TripEnded { trip } = trip_event {
            let distance = compute_distance_odometer_or_gps(
                trip.start_odometer_mi,
                trip.end_odometer_mi,
                &trip.points,
            );
            if distance >= MIN_TRIP_DISTANCE_MILES {
                match persist_trip(&pool, &http_client, &trip, distance).await {
                    Ok(()) => tracing::info!(
                        vehicle_id=%vehicle_id,
                        trip_id=%trip.trip_id,
                        distance_miles=distance,
                        duration_ms=(trip.ended_at - trip.started_at).num_milliseconds(),
                        "trip closed"
                    ),
                    Err(error) => tracing::error!(
                        vehicle_id=%vehicle_id,
                        trip_id=%trip.trip_id,
                        error=?error,
                        "trip persist failed"
                    ),
                }
            } else {
                tracing::debug!(
                    vehicle_id=%vehicle_id,
                    trip_id=%trip.trip_id,
                    distance_miles=distance,
                    reason="below_min_distance",
                    "trip discarded"
                );
            }
        }

        // ── Charge detection ─────────────────────────────────────────────────
        if let ChargeEvent::SessionEnded(session) = charge_event {
            // Canonical vehicle-state telemetry owns lifecycle.  Remove the
            // live projection immediately so a late/empty chargingSession
            // frame cannot resurrect a closed session.
            let live_key = rivian_poll::live_session_redis_key(vehicle_id);
            if let Err(error) = redis_conn.del::<_, ()>(&live_key).await {
                tracing::warn!(vehicle_id=%vehicle_id, error=%error, "live session cache delete failed; the entry expires by ttl");
            }
            match persist_charge_session(&pool, &session).await {
                Ok(()) => tracing::info!(
                    vehicle_id=%vehicle_id,
                    session_id=%session.session_id,
                    duration_ms=(session.ended_at - session.started_at).num_milliseconds(),
                    "charge session closed"
                ),
                Err(error) => tracing::error!(
                    vehicle_id=%vehicle_id,
                    session_id=%session.session_id,
                    error=?error,
                    "charge session persist failed"
                ),
            }
            // Trigger incremental charge history sync to enrich the new session
            // with Rivian API fields (network vendor, range added, etc.).
            let pool2 = pool.clone();
            let client2 = http_client.clone();
            let age_key2 = age_key.clone();
            tokio::spawn(async move {
                if let Err(e) = rivian_poll::fetch_live_session_history_for_vehicle(
                    vehicle_id,
                    Some(session.session_id),
                    &pool2,
                    &client2,
                    &age_key2,
                )
                .await
                {
                    if rivian_poll::account_access::is_unavailable(&e) {
                        tracing::debug!(vehicle_id=%vehicle_id, "live charge history sync skipped: not available to this account");
                    } else {
                        tracing::warn!(vehicle_id=%vehicle_id, error=?e, "live charge history sync failed");
                    }
                }
                if let Err(e) = rivian_poll::fetch_charge_history_for_vehicle(
                    vehicle_id, &pool2, &client2, &age_key2,
                )
                .await
                {
                    if rivian_poll::account_access::is_unavailable(&e) {
                        tracing::debug!(vehicle_id=%vehicle_id, "post-session charge history sync skipped: not available to this account");
                    } else {
                        tracing::warn!(vehicle_id=%vehicle_id, error=?e, "post-session charge history sync failed");
                    }
                }
            });
        }
    };

    // Flush any remaining accumulated counters before the worker exits.
    counter_batch.flush(&pool).await;
    flush_legacy_charging_diagnostics(
        &pool,
        vehicle_id,
        &mut legacy_counts,
        legacy_last_class,
        legacy_last_frame_at,
        legacy_last_meaningful_at,
    )
    .await;
    ws_handle.abort();
    let _ = (&mut ws_handle).await;
    if let Some(mut handle) = parallax_handle.take() {
        tokio::select! {
            _ = &mut handle => {}
            _ = tokio::time::sleep(std::time::Duration::from_secs(5)) => {
                handle.abort();
                let _ = handle.await;
            }
        }
    }
    release_collector_lock_logged(&mut lock_conn, vehicle_id).await;
    exit
}

/// Releases the collector lock on a path that is already leaving the worker.
/// A failed release is logged here because nothing else would report it.
async fn release_collector_lock_logged(conn: &mut PoolConnection<Postgres>, vehicle_id: Uuid) {
    if let Err(error) = release_collector_lock(conn, vehicle_id).await {
        tracing::warn!(vehicle_id=%vehicle_id, error=?error, "collector lock release failed");
    }
}

async fn flush_legacy_charging_diagnostics(
    pool: &PgPool,
    vehicle_id: Uuid,
    counts: &mut [i64; 5],
    last_class: Option<LegacyChargingSessionClass>,
    last_frame_at: Option<DateTime<Utc>>,
    last_meaningful_at: Option<DateTime<Utc>>,
) {
    if counts.iter().all(|count| *count == 0) {
        return;
    }
    let result = sqlx::query(
        r#"INSERT INTO riviamigo.parallax_collector_state (
               vehicle_id,status,schema_version,legacy_last_frame_at,
               legacy_last_meaningful_frame_at,legacy_last_classification,
               legacy_null_count,legacy_missing_count,legacy_malformed_count,
               legacy_all_null_count,legacy_meaningful_count)
           VALUES ($1,'starting',1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT(vehicle_id) DO UPDATE SET
               legacy_last_frame_at=GREATEST(riviamigo.parallax_collector_state.legacy_last_frame_at,EXCLUDED.legacy_last_frame_at),
               legacy_last_meaningful_frame_at=GREATEST(riviamigo.parallax_collector_state.legacy_last_meaningful_frame_at,EXCLUDED.legacy_last_meaningful_frame_at),
               legacy_last_classification=EXCLUDED.legacy_last_classification,
               legacy_null_count=riviamigo.parallax_collector_state.legacy_null_count+EXCLUDED.legacy_null_count,
               legacy_missing_count=riviamigo.parallax_collector_state.legacy_missing_count+EXCLUDED.legacy_missing_count,
               legacy_malformed_count=riviamigo.parallax_collector_state.legacy_malformed_count+EXCLUDED.legacy_malformed_count,
               legacy_all_null_count=riviamigo.parallax_collector_state.legacy_all_null_count+EXCLUDED.legacy_all_null_count,
               legacy_meaningful_count=riviamigo.parallax_collector_state.legacy_meaningful_count+EXCLUDED.legacy_meaningful_count"#,
    ).bind(vehicle_id).bind(last_frame_at).bind(last_meaningful_at)
     .bind(last_class.map(LegacyChargingSessionClass::as_str))
     .bind(counts[0]).bind(counts[1]).bind(counts[2]).bind(counts[3]).bind(counts[4])
     .execute(pool).await;
    if let Err(error) = result {
        tracing::warn!(vehicle_id=%vehicle_id, error=%error, "legacy charging diagnostics flush failed; counts are kept for the next flush");
    } else {
        *counts = [0; 5];
    }
}

fn parallax_enabled() -> bool {
    !matches!(
        std::env::var("PARALLAX_ENABLED")
            .ok()
            .as_deref()
            .map(str::trim)
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("false" | "0" | "no" | "off")
    )
}

async fn upsert_battery_cell_type(
    pool: &PgPool,
    vehicle_id: Uuid,
    battery_cell_type: &str,
) -> anyhow::Result<()> {
    sqlx::query(
        "UPDATE riviamigo.vehicles
         SET battery_cell_type = COALESCE($2, battery_cell_type),
             updated_at = now()
         WHERE id = $1",
    )
    .bind(vehicle_id)
    .bind(battery_cell_type)
    .execute(pool)
    .await?;
    Ok(())
}

async fn ensure_active_charge_session(
    pool: &PgPool,
    vehicle_id: Uuid,
    session_id: Uuid,
    event: &TelemetryEvent,
) -> anyhow::Result<()> {
    let location = match (event.latitude, event.longitude) {
        (Some(latitude), Some(longitude))
            if latitude.is_finite()
                && longitude.is_finite()
                && (-90.0..=90.0).contains(&latitude)
                && (-180.0..=180.0).contains(&longitude)
                && !(latitude == 0.0 && longitude == 0.0) =>
        {
            Some((latitude, longitude))
        }
        _ => None,
    };
    sqlx::query(
        r#"INSERT INTO riviamigo.charge_sessions
           (id, vehicle_id, started_at,
            location_lat, location_lng, source_location_lat, source_location_lng,
            soc_start, charge_limit, source, data_confidence)
           SELECT $1, $2,
                  COALESCE(MIN(t.ts), $3),
                  $6, $7, $6, $7,
                  COALESCE(
                      (ARRAY_AGG(t.battery_level ORDER BY t.ts)
                       FILTER (WHERE t.battery_level IS NOT NULL))[1],
                      $4
                  ),
                  COALESCE(MAX(t.battery_limit), $5),
                  'telemetry',
                  'telemetry'
           FROM timeseries.telemetry t
           WHERE t.vehicle_id = $2
             AND t.charge_session_id = $1
           ON CONFLICT (id) DO UPDATE SET
             started_at = COALESCE(riviamigo.charge_sessions.started_at, EXCLUDED.started_at),
             location_lat = COALESCE(riviamigo.charge_sessions.location_lat, EXCLUDED.location_lat),
             location_lng = COALESCE(riviamigo.charge_sessions.location_lng, EXCLUDED.location_lng),
             source_location_lat = COALESCE(riviamigo.charge_sessions.source_location_lat, EXCLUDED.source_location_lat),
             source_location_lng = COALESCE(riviamigo.charge_sessions.source_location_lng, EXCLUDED.source_location_lng),
             soc_start = COALESCE(riviamigo.charge_sessions.soc_start, EXCLUDED.soc_start),
             charge_limit = COALESCE(riviamigo.charge_sessions.charge_limit, EXCLUDED.charge_limit)"#,
    )
    .bind(session_id)
    .bind(vehicle_id)
    .bind(event.ts)
    .bind(event.battery_level)
    .bind(event.battery_limit)
    .bind(location.map(|(latitude, _)| latitude))
    .bind(location.map(|(_, longitude)| longitude))
    .execute(pool)
    .await?;
    Ok(())
}

/// Tracks whether a write that runs once per telemetry frame is failing, so an
/// outage is logged once at its first failure (and its recovery once at info)
/// instead of once per frame. Later failures of the same outage are trace only.
#[derive(Debug, Default)]
struct OutageLatch {
    failing: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum OutageTransition {
    Failed,
    Recovered,
    Unchanged,
}

impl OutageLatch {
    fn observe(&mut self, ok: bool) -> OutageTransition {
        match (self.failing, ok) {
            (false, false) => {
                self.failing = true;
                OutageTransition::Failed
            }
            (true, true) => {
                self.failing = false;
                OutageTransition::Recovered
            }
            _ => OutageTransition::Unchanged,
        }
    }
}

/// Live-status publishing latch. The names predate `OutageLatch`; they are kept
/// so the publish-health tests read unchanged.
type LivePublishHealth = OutageLatch;
type LivePublishTransition = OutageTransition;

/// Outage latches for the writes the worker performs on every telemetry frame.
#[derive(Debug, Default)]
struct FrameWriteHealth {
    telemetry: OutageLatch,
    latest_status: OutageLatch,
    charge_session: OutageLatch,
    state_period: OutageLatch,
    facing: OutageLatch,
}

async fn apply_charging_session_update(
    pool: &PgPool,
    redis_conn: &mut redis::aio::ConnectionManager,
    vehicle_id: Uuid,
    event: &parser::ChargingSessionEvent,
    received_at: DateTime<Utc>,
    active_session_id: Option<Uuid>,
) {
    let live_key = rivian_poll::live_session_redis_key(vehicle_id);
    let live = rivian_poll::normalize_charging_session(event, received_at);

    match live {
        Some(live) if active_session_id.is_some() => {
            if let Ok(json) = serde_json::to_string(&live) {
                if let Err(error) = redis_conn
                    .set_ex::<_, _, ()>(&live_key, json, rivian_poll::LIVE_SESSION_TTL_SECONDS)
                    .await
                {
                    tracing::warn!(vehicle_id=%vehicle_id, error=%error, "live session Redis write failed");
                }
            }
            if let Err(error) =
                rivian_poll::persist_live_session_data(pool, active_session_id, &live).await
            {
                tracing::warn!(vehicle_id=%vehicle_id, error=%error, "live session database update failed");
            }
        }
        Some(_) => {
            // A late legacy frame cannot recreate state after canonical
            // vehicleState ended the session.
            if let Err(error) = redis_conn.del::<_, ()>(&live_key).await {
                tracing::trace!(vehicle_id=%vehicle_id, error=%error, "late live session Redis cleanup failed");
            }
        }
        None if should_clear_live_session(event) => {
            // An explicit root null means the legacy projection is no longer
            // meaningful. Never leave a stale Redis snapshot visible.
            if let Err(error) = redis_conn.del::<_, ()>(&live_key).await {
                tracing::trace!(vehicle_id=%vehicle_id, error=%error, "null live session Redis cleanup failed");
            }
        }
        None => {
            // An all-null object or liveData:null is only an empty partial
            // update. Preserve the existing TTL snapshot; a later meaningful
            // frame can refresh it, while natural expiry handles staleness.
        }
    }

    if let Err(error) = rivian_poll::persist_charging_session_chart(
        pool,
        vehicle_id,
        active_session_id,
        &event.chart_data,
    )
    .await
    {
        tracing::warn!(vehicle_id=%vehicle_id, error=%error, "live charge curve update failed");
    }
}

fn should_clear_live_session(event: &parser::ChargingSessionEvent) -> bool {
    event.explicit_null
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SeenKind {
    Payload,
    Heartbeat,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PersistenceDecision {
    Persist,
    Suppress(SuppressionReason),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SuppressionReason {
    Empty,
    Duplicate,
    Threshold,
}

impl SuppressionReason {
    fn counter_column(self) -> &'static str {
        match self {
            Self::Empty => "telemetry_suppressed_empty",
            Self::Duplicate => "telemetry_suppressed_duplicate",
            Self::Threshold => "telemetry_suppressed_threshold",
        }
    }
}

#[derive(Debug)]
struct TelemetryPersistenceGate {
    vehicle_id: Uuid,
    latest: Option<TelemetryEvent>,
    last_persisted: Option<TelemetryEvent>,
    last_persisted_at: Option<DateTime<Utc>>,
    /// Position and speed are judged on their own timestamps.
    gnss: GnssClock,
    /// The newest Parallax cabin sample stored by this worker.
    last_cabin_stored_at: Option<DateTime<Utc>>,
}

impl TelemetryPersistenceGate {
    fn new(vehicle_id: Uuid) -> Self {
        Self {
            vehicle_id,
            latest: None,
            last_persisted: None,
            last_persisted_at: None,
            gnss: GnssClock::default(),
            last_cabin_stored_at: None,
        }
    }

    /// `decide`, except that a Parallax cabin frame with a cabin reading is
    /// kept whenever it is newer than the last one stored, whatever the
    /// vehicle is doing and even if the value did not change (issue #289).
    ///
    /// That topic carries cabin, driver and outside temperatures only, all
    /// dated by the vehicle, so nothing else rides along. The merged state and
    /// the last stored row stay as they were, so these frames neither delay
    /// nor trigger the driving, charging and parked thresholds. Legacy frames
    /// take the normal path: another field can give an old temperature a new
    /// frame time.
    fn decide_frame(
        &mut self,
        event: &TelemetryEvent,
        is_cabin_frame: bool,
    ) -> PersistenceDecision {
        if !is_cabin_frame || event.cabin_temp_c.is_none() {
            return self.decide(event);
        }
        if self
            .last_cabin_stored_at
            .is_none_or(|stored| event.ts > stored)
        {
            PersistenceDecision::Persist
        } else {
            PersistenceDecision::Suppress(SuppressionReason::Duplicate)
        }
    }

    /// Call only once the row is written: a failed write must leave the
    /// reading eligible. Nothing retries it, and the collector passes an
    /// identical frame on only once, so usually the next sample fills in.
    fn cabin_stored(&mut self, event: &TelemetryEvent) {
        if event.cabin_temp_c.is_some() {
            self.last_cabin_stored_at = self.last_cabin_stored_at.max(Some(event.ts));
        }
    }

    fn decide(&mut self, event: &TelemetryEvent) -> PersistenceDecision {
        if !event_has_meaningful_payload(event) {
            return PersistenceDecision::Suppress(SuppressionReason::Empty);
        }

        let previous = self.latest.clone();
        if previous
            .as_ref()
            .is_some_and(|state| event_is_duplicate_patch(event, state))
        {
            return PersistenceDecision::Suppress(SuppressionReason::Duplicate);
        }

        let mut next = previous
            .clone()
            .unwrap_or_else(|| blank_event(self.vehicle_id, event.ts));
        patch_event(&mut next, event);
        self.latest = Some(next.clone());

        let should_persist = match previous.as_ref() {
            None => true,
            Some(prev) => {
                immediate_change(event, prev)
                    || self.active_threshold_change(event, &next)
                    || self.parked_threshold_change(event, &next)
                    || self.gnss.wants_row(event)
            }
        };

        if should_persist {
            // The stored row is the event itself.
            self.last_persisted_at = self.last_persisted_at.max(Some(event.ts));
            self.gnss.stored(event);
            self.last_persisted = Some(next);
            PersistenceDecision::Persist
        } else {
            PersistenceDecision::Suppress(SuppressionReason::Threshold)
        }
    }

    fn active_threshold_change(&self, event: &TelemetryEvent, next: &TelemetryEvent) -> bool {
        let mode = inferred_activity(next);
        let elapsed = self
            .last_persisted_at
            .map(|ts| event.ts.signed_duration_since(ts).num_seconds())
            .unwrap_or(i64::MAX);

        match mode {
            ActivityMode::Driving => {
                elapsed >= 5
                    && (changed_f64(
                        event.speed_mph,
                        latest_f64(&self.last_persisted, |e| e.speed_mph),
                        1.0,
                    ) || changed_f64(
                        event.battery_level,
                        latest_f64(&self.last_persisted, |e| e.battery_level),
                        0.1,
                    ))
            }
            ActivityMode::Charging => {
                elapsed >= 15
                    && (changed_f64(
                        event.battery_level,
                        latest_f64(&self.last_persisted, |e| e.battery_level),
                        0.1,
                    ) || changed_f64(
                        event.power_kw,
                        latest_f64(&self.last_persisted, |e| e.power_kw),
                        0.5,
                    ))
            }
            ActivityMode::Parked => false,
        }
    }

    fn parked_threshold_change(&self, event: &TelemetryEvent, next: &TelemetryEvent) -> bool {
        if inferred_activity(next) != ActivityMode::Parked {
            return false;
        }

        changed_f64(
            event.battery_level,
            latest_f64(&self.last_persisted, |e| e.battery_level),
            0.5,
        ) || tire_material_change(event, &self.last_persisted)
            || changed_f64(
                event.cabin_temp_c,
                latest_f64(&self.last_persisted, |e| e.cabin_temp_c),
                2.0,
            )
            || changed_f64(
                event.driver_temp_c,
                latest_f64(&self.last_persisted, |e| e.driver_temp_c),
                2.0,
            )
            || changed_f64(
                event.outside_temp_c,
                latest_f64(&self.last_persisted, |e| e.outside_temp_c),
                2.0,
            )
            || changed_bool(
                event.hvac_active,
                latest_bool(&self.last_persisted, |e| e.hvac_active),
            )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ActivityMode {
    Driving,
    Charging,
    Parked,
}

fn inferred_activity(event: &TelemetryEvent) -> ActivityMode {
    if matches!(event.charger_state, Some(ChargerState::Charging))
        || matches!(event.power_state, Some(PowerState::Charging))
    {
        return ActivityMode::Charging;
    }
    if matches!(event.power_state, Some(PowerState::Drive | PowerState::Go)) {
        return ActivityMode::Driving;
    }
    ActivityMode::Parked
}

fn blank_event(vehicle_id: Uuid, ts: DateTime<Utc>) -> TelemetryEvent {
    TelemetryEvent::empty(vehicle_id, ts)
}

macro_rules! patch_opt {
    ($target:expr, $source:expr, $field:ident) => {
        if $source.$field.is_some() {
            $target.$field = $source.$field.clone();
        }
    };
}

fn patch_event(target: &mut TelemetryEvent, source: &TelemetryEvent) {
    target.ts = source.ts;
    patch_opt!(target, source, latitude);
    patch_opt!(target, source, longitude);
    patch_opt!(target, source, altitude_m);
    patch_opt!(target, source, speed_mph);
    patch_opt!(target, source, location_ts);
    patch_opt!(target, source, speed_mph_ts);
    patch_opt!(target, source, battery_level);
    patch_opt!(target, source, battery_capacity_wh);
    patch_opt!(target, source, distance_to_empty_mi);
    patch_opt!(target, source, battery_limit);
    patch_opt!(target, source, battery_level_ts);
    patch_opt!(target, source, distance_to_empty_mi_ts);
    patch_opt!(target, source, battery_limit_ts);
    patch_opt!(target, source, power_state);
    patch_opt!(target, source, charger_state);
    patch_opt!(target, source, charger_status);
    patch_opt!(target, source, time_to_end_of_charge_min);
    patch_opt!(target, source, power_state_ts);
    patch_opt!(target, source, charger_state_ts);
    patch_opt!(target, source, charger_status_ts);
    patch_opt!(target, source, time_to_end_of_charge_min_ts);
    patch_opt!(target, source, drive_mode);
    patch_opt!(target, source, gear_status);
    patch_opt!(target, source, gear_status_ts);
    patch_opt!(target, source, cabin_temp_c);
    patch_opt!(target, source, driver_temp_c);
    patch_opt!(target, source, outside_temp_c);
    patch_opt!(target, source, hvac_active);
    patch_opt!(target, source, power_kw);
    patch_opt!(target, source, regen_power_kw);
    patch_opt!(target, source, heading_deg);
    patch_opt!(target, source, odometer_miles);
    patch_opt!(target, source, odometer_miles_ts);
    patch_opt!(target, source, tire_fl_psi);
    patch_opt!(target, source, tire_fr_psi);
    patch_opt!(target, source, tire_rl_psi);
    patch_opt!(target, source, tire_rr_psi);
    patch_opt!(target, source, tire_fl_status);
    patch_opt!(target, source, tire_fr_status);
    patch_opt!(target, source, tire_rl_status);
    patch_opt!(target, source, tire_rr_status);
    patch_opt!(target, source, tire_fl_valid);
    patch_opt!(target, source, tire_fr_valid);
    patch_opt!(target, source, tire_rl_valid);
    patch_opt!(target, source, tire_rr_valid);
    patch_opt!(target, source, door_front_left_locked);
    patch_opt!(target, source, door_front_right_locked);
    patch_opt!(target, source, door_rear_left_locked);
    patch_opt!(target, source, door_rear_right_locked);
    patch_opt!(target, source, door_front_left_closed);
    patch_opt!(target, source, door_front_right_closed);
    patch_opt!(target, source, door_rear_left_closed);
    patch_opt!(target, source, door_rear_right_closed);
    patch_opt!(target, source, closure_frunk_locked);
    patch_opt!(target, source, closure_frunk_closed);
    patch_opt!(target, source, closure_liftgate_locked);
    patch_opt!(target, source, closure_liftgate_closed);
    patch_opt!(target, source, closure_tailgate_locked);
    patch_opt!(target, source, closure_tailgate_closed);
    patch_opt!(target, source, ota_current_version);
    patch_opt!(target, source, ota_available_version);
    patch_opt!(target, source, ota_status);
    patch_opt!(target, source, ota_current_status);
    patch_opt!(target, source, ota_download_progress);
    patch_opt!(target, source, ota_install_progress);
    patch_opt!(target, source, ota_install_ready);
    patch_opt!(target, source, ota_install_duration_min);
    patch_opt!(target, source, ota_install_type);
    patch_opt!(target, source, ota_install_time);
    patch_opt!(target, source, ota_current_version_git_hash);
    patch_opt!(target, source, ota_available_version_git_hash);
    patch_opt!(target, source, hv_thermal_event);
    patch_opt!(target, source, twelve_volt_health);
    patch_opt!(target, source, is_online);
    // Extended vehicle state fields
    patch_opt!(target, source, charge_port_open);
    patch_opt!(target, source, charger_derate_active);
    patch_opt!(target, source, cabin_precon_status);
    patch_opt!(target, source, cabin_precon_type);
    patch_opt!(target, source, pet_mode_active);
    patch_opt!(target, source, pet_mode_temp_ok);
    patch_opt!(target, source, defrost_active);
    patch_opt!(target, source, steering_wheel_heat);
    patch_opt!(target, source, seat_fl_heat);
    patch_opt!(target, source, seat_fr_heat);
    patch_opt!(target, source, seat_rl_heat);
    patch_opt!(target, source, seat_rr_heat);
    patch_opt!(target, source, seat_fl_vent);
    patch_opt!(target, source, seat_fr_vent);
    patch_opt!(target, source, tonneau_locked);
    patch_opt!(target, source, tonneau_closed);
    patch_opt!(target, source, side_bin_left_locked);
    patch_opt!(target, source, side_bin_right_locked);
    patch_opt!(target, source, side_bin_left_closed);
    patch_opt!(target, source, side_bin_right_closed);
    patch_opt!(target, source, window_fl_closed);
    patch_opt!(target, source, window_fr_closed);
    patch_opt!(target, source, window_rl_closed);
    patch_opt!(target, source, window_rr_closed);
    patch_opt!(target, source, window_rear_closed);
    patch_opt!(target, source, gear_guard_locked);
    patch_opt!(target, source, gear_guard_video_status);
    patch_opt!(target, source, wiper_fluid_low);
    patch_opt!(target, source, brake_fluid_low);
    patch_opt!(target, source, alarm_active);
    patch_opt!(target, source, service_mode);
}

macro_rules! duplicate_field {
    ($event:expr, $state:expr, $field:ident) => {
        $event.$field.is_none() || $event.$field == $state.$field
    };
}

fn event_is_duplicate_patch(event: &TelemetryEvent, state: &TelemetryEvent) -> bool {
    duplicate_field!(event, state, latitude)
        && duplicate_field!(event, state, longitude)
        && duplicate_field!(event, state, altitude_m)
        && duplicate_field!(event, state, speed_mph)
        && duplicate_field!(event, state, battery_level)
        && duplicate_field!(event, state, battery_capacity_wh)
        && duplicate_field!(event, state, distance_to_empty_mi)
        && duplicate_field!(event, state, battery_limit)
        && duplicate_field!(event, state, power_state)
        && duplicate_field!(event, state, charger_state)
        && duplicate_field!(event, state, charger_status)
        && duplicate_field!(event, state, time_to_end_of_charge_min)
        && duplicate_field!(event, state, drive_mode)
        && duplicate_field!(event, state, gear_status)
        && duplicate_field!(event, state, cabin_temp_c)
        && duplicate_field!(event, state, driver_temp_c)
        && duplicate_field!(event, state, outside_temp_c)
        && duplicate_field!(event, state, hvac_active)
        && duplicate_field!(event, state, power_kw)
        && duplicate_field!(event, state, regen_power_kw)
        && duplicate_field!(event, state, heading_deg)
        && duplicate_field!(event, state, odometer_miles)
        && duplicate_field!(event, state, tire_fl_psi)
        && duplicate_field!(event, state, tire_fr_psi)
        && duplicate_field!(event, state, tire_rl_psi)
        && duplicate_field!(event, state, tire_rr_psi)
        && duplicate_field!(event, state, tire_fl_status)
        && duplicate_field!(event, state, tire_fr_status)
        && duplicate_field!(event, state, tire_rl_status)
        && duplicate_field!(event, state, tire_rr_status)
        && duplicate_field!(event, state, tire_fl_valid)
        && duplicate_field!(event, state, tire_fr_valid)
        && duplicate_field!(event, state, tire_rl_valid)
        && duplicate_field!(event, state, tire_rr_valid)
        && duplicate_field!(event, state, door_front_left_locked)
        && duplicate_field!(event, state, door_front_right_locked)
        && duplicate_field!(event, state, door_rear_left_locked)
        && duplicate_field!(event, state, door_rear_right_locked)
        && duplicate_field!(event, state, door_front_left_closed)
        && duplicate_field!(event, state, door_front_right_closed)
        && duplicate_field!(event, state, door_rear_left_closed)
        && duplicate_field!(event, state, door_rear_right_closed)
        && duplicate_field!(event, state, closure_frunk_locked)
        && duplicate_field!(event, state, closure_frunk_closed)
        && duplicate_field!(event, state, closure_liftgate_locked)
        && duplicate_field!(event, state, closure_liftgate_closed)
        && duplicate_field!(event, state, closure_tailgate_locked)
        && duplicate_field!(event, state, closure_tailgate_closed)
        && duplicate_field!(event, state, ota_current_version)
        && duplicate_field!(event, state, ota_available_version)
        && duplicate_field!(event, state, ota_status)
        && duplicate_field!(event, state, ota_current_status)
        && duplicate_field!(event, state, ota_download_progress)
        && duplicate_field!(event, state, ota_install_progress)
        && duplicate_field!(event, state, ota_install_ready)
        && duplicate_field!(event, state, ota_install_duration_min)
        && duplicate_field!(event, state, ota_install_type)
        && duplicate_field!(event, state, ota_install_time)
        && duplicate_field!(event, state, ota_current_version_git_hash)
        && duplicate_field!(event, state, ota_available_version_git_hash)
        && duplicate_field!(event, state, hv_thermal_event)
        && duplicate_field!(event, state, twelve_volt_health)
        && duplicate_field!(event, state, is_online)
        && duplicate_field!(event, state, charge_port_open)
        && duplicate_field!(event, state, charger_derate_active)
        && duplicate_field!(event, state, cabin_precon_status)
        && duplicate_field!(event, state, cabin_precon_type)
        && duplicate_field!(event, state, pet_mode_active)
        && duplicate_field!(event, state, pet_mode_temp_ok)
        && duplicate_field!(event, state, defrost_active)
        && duplicate_field!(event, state, steering_wheel_heat)
        && duplicate_field!(event, state, seat_fl_heat)
        && duplicate_field!(event, state, seat_fr_heat)
        && duplicate_field!(event, state, seat_rl_heat)
        && duplicate_field!(event, state, seat_rr_heat)
        && duplicate_field!(event, state, seat_fl_vent)
        && duplicate_field!(event, state, seat_fr_vent)
        && duplicate_field!(event, state, tonneau_locked)
        && duplicate_field!(event, state, tonneau_closed)
        && duplicate_field!(event, state, side_bin_left_locked)
        && duplicate_field!(event, state, side_bin_right_locked)
        && duplicate_field!(event, state, side_bin_left_closed)
        && duplicate_field!(event, state, side_bin_right_closed)
        && duplicate_field!(event, state, window_fl_closed)
        && duplicate_field!(event, state, window_fr_closed)
        && duplicate_field!(event, state, window_rl_closed)
        && duplicate_field!(event, state, window_rr_closed)
        && duplicate_field!(event, state, window_rear_closed)
        && duplicate_field!(event, state, gear_guard_locked)
        && duplicate_field!(event, state, gear_guard_video_status)
        && duplicate_field!(event, state, wiper_fluid_low)
        && duplicate_field!(event, state, brake_fluid_low)
        && duplicate_field!(event, state, alarm_active)
        && duplicate_field!(event, state, service_mode)
}

fn event_has_meaningful_payload(event: &TelemetryEvent) -> bool {
    !event_is_duplicate_patch(event, &blank_event(event.vehicle_id, event.ts))
}

fn immediate_change(event: &TelemetryEvent, prev: &TelemetryEvent) -> bool {
    changed_enum(&event.power_state, &prev.power_state)
        || changed_enum(&event.charger_state, &prev.charger_state)
        || changed_string(
            event.charger_status.as_deref(),
            prev.charger_status.as_deref(),
        )
        || changed_string(
            event
                .drive_mode
                .as_ref()
                .map(|d| format!("{d:?}").to_lowercase())
                .as_deref(),
            prev.drive_mode
                .as_ref()
                .map(|d| format!("{d:?}").to_lowercase())
                .as_deref(),
        )
        || changed_string(event.gear_status.as_deref(), prev.gear_status.as_deref())
        || changed_f64(event.odometer_miles, prev.odometer_miles, 0.01)
        || changed_bool(event.is_online, prev.is_online)
        || closure_or_lock_change(event, prev)
        || software_change(event, prev)
        || tire_status_change(event, prev)
}

fn closure_or_lock_change(event: &TelemetryEvent, prev: &TelemetryEvent) -> bool {
    changed_bool(event.door_front_left_locked, prev.door_front_left_locked)
        || changed_bool(event.door_front_right_locked, prev.door_front_right_locked)
        || changed_bool(event.door_rear_left_locked, prev.door_rear_left_locked)
        || changed_bool(event.door_rear_right_locked, prev.door_rear_right_locked)
        || changed_bool(event.door_front_left_closed, prev.door_front_left_closed)
        || changed_bool(event.door_front_right_closed, prev.door_front_right_closed)
        || changed_bool(event.door_rear_left_closed, prev.door_rear_left_closed)
        || changed_bool(event.door_rear_right_closed, prev.door_rear_right_closed)
        || changed_bool(event.closure_frunk_locked, prev.closure_frunk_locked)
        || changed_bool(event.closure_frunk_closed, prev.closure_frunk_closed)
        || changed_bool(event.closure_liftgate_locked, prev.closure_liftgate_locked)
        || changed_bool(event.closure_liftgate_closed, prev.closure_liftgate_closed)
        || changed_bool(event.closure_tailgate_locked, prev.closure_tailgate_locked)
        || changed_bool(event.closure_tailgate_closed, prev.closure_tailgate_closed)
        || changed_bool(event.tonneau_locked, prev.tonneau_locked)
        || changed_bool(event.tonneau_closed, prev.tonneau_closed)
        || changed_bool(event.side_bin_left_locked, prev.side_bin_left_locked)
        || changed_bool(event.side_bin_right_locked, prev.side_bin_right_locked)
        || changed_bool(event.side_bin_left_closed, prev.side_bin_left_closed)
        || changed_bool(event.side_bin_right_closed, prev.side_bin_right_closed)
        || changed_bool(event.window_fl_closed, prev.window_fl_closed)
        || changed_bool(event.window_fr_closed, prev.window_fr_closed)
        || changed_bool(event.window_rl_closed, prev.window_rl_closed)
        || changed_bool(event.window_rr_closed, prev.window_rr_closed)
        || changed_bool(event.window_rear_closed, prev.window_rear_closed)
        || changed_bool(event.gear_guard_locked, prev.gear_guard_locked)
        || changed_bool(event.charge_port_open, prev.charge_port_open)
        || changed_bool(event.charger_derate_active, prev.charger_derate_active)
        || changed_bool(event.pet_mode_active, prev.pet_mode_active)
        || changed_bool(event.pet_mode_temp_ok, prev.pet_mode_temp_ok)
        || changed_bool(event.defrost_active, prev.defrost_active)
        || changed_bool(event.wiper_fluid_low, prev.wiper_fluid_low)
        || changed_bool(event.brake_fluid_low, prev.brake_fluid_low)
        || changed_bool(event.alarm_active, prev.alarm_active)
        || changed_bool(event.service_mode, prev.service_mode)
        || changed_string(
            event.cabin_precon_status.as_deref(),
            prev.cabin_precon_status.as_deref(),
        )
        || changed_string(
            event.cabin_precon_type.as_deref(),
            prev.cabin_precon_type.as_deref(),
        )
        || changed_string(
            event.gear_guard_video_status.as_deref(),
            prev.gear_guard_video_status.as_deref(),
        )
        || changed_i32(event.steering_wheel_heat, prev.steering_wheel_heat)
        || changed_i32(event.seat_fl_heat, prev.seat_fl_heat)
        || changed_i32(event.seat_fr_heat, prev.seat_fr_heat)
        || changed_i32(event.seat_rl_heat, prev.seat_rl_heat)
        || changed_i32(event.seat_rr_heat, prev.seat_rr_heat)
        || changed_i32(event.seat_fl_vent, prev.seat_fl_vent)
        || changed_i32(event.seat_fr_vent, prev.seat_fr_vent)
}

fn software_change(event: &TelemetryEvent, prev: &TelemetryEvent) -> bool {
    changed_string(
        event.ota_current_version.as_deref(),
        prev.ota_current_version.as_deref(),
    ) || changed_string(
        event.ota_available_version.as_deref(),
        prev.ota_available_version.as_deref(),
    ) || changed_string(event.ota_status.as_deref(), prev.ota_status.as_deref())
        || changed_string(
            event.ota_current_status.as_deref(),
            prev.ota_current_status.as_deref(),
        )
        || changed_i32(event.ota_download_progress, prev.ota_download_progress)
        || changed_i32(event.ota_install_progress, prev.ota_install_progress)
        || changed_string(
            event.ota_install_ready.as_deref(),
            prev.ota_install_ready.as_deref(),
        )
        || changed_i32(
            event.ota_install_duration_min,
            prev.ota_install_duration_min,
        )
        || changed_string(
            event.ota_install_type.as_deref(),
            prev.ota_install_type.as_deref(),
        )
        || changed_enum(&event.ota_install_time, &prev.ota_install_time)
        || changed_string(
            event.ota_current_version_git_hash.as_deref(),
            prev.ota_current_version_git_hash.as_deref(),
        )
        || changed_string(
            event.ota_available_version_git_hash.as_deref(),
            prev.ota_available_version_git_hash.as_deref(),
        )
}

fn tire_status_change(event: &TelemetryEvent, prev: &TelemetryEvent) -> bool {
    changed_string(
        event.tire_fl_status.as_deref(),
        prev.tire_fl_status.as_deref(),
    ) || changed_string(
        event.tire_fr_status.as_deref(),
        prev.tire_fr_status.as_deref(),
    ) || changed_string(
        event.tire_rl_status.as_deref(),
        prev.tire_rl_status.as_deref(),
    ) || changed_string(
        event.tire_rr_status.as_deref(),
        prev.tire_rr_status.as_deref(),
    )
}

fn tire_material_change(event: &TelemetryEvent, last: &Option<TelemetryEvent>) -> bool {
    changed_f64(event.tire_fl_psi, latest_f64(last, |e| e.tire_fl_psi), 0.5)
        || changed_f64(event.tire_fr_psi, latest_f64(last, |e| e.tire_fr_psi), 0.5)
        || changed_f64(event.tire_rl_psi, latest_f64(last, |e| e.tire_rl_psi), 0.5)
        || changed_f64(event.tire_rr_psi, latest_f64(last, |e| e.tire_rr_psi), 0.5)
}

fn changed_f64(current: Option<f64>, previous: Option<f64>, threshold: f64) -> bool {
    match (current, previous) {
        (Some(c), Some(p)) => (c - p).abs() >= threshold,
        (Some(_), None) => true,
        _ => false,
    }
}

fn changed_bool(current: Option<bool>, previous: Option<bool>) -> bool {
    current.is_some() && current != previous
}

fn changed_i32(current: Option<i32>, previous: Option<i32>) -> bool {
    current.is_some() && current != previous
}

fn changed_string(current: Option<&str>, previous: Option<&str>) -> bool {
    current.is_some() && current != previous
}

fn changed_enum<T: PartialEq>(current: &Option<T>, previous: &Option<T>) -> bool {
    current.is_some() && current != previous
}

fn latest_f64(
    event: &Option<TelemetryEvent>,
    getter: impl Fn(&TelemetryEvent) -> Option<f64>,
) -> Option<f64> {
    event.as_ref().and_then(getter)
}

fn latest_bool(
    event: &Option<TelemetryEvent>,
    getter: impl Fn(&TelemetryEvent) -> Option<bool>,
) -> Option<bool> {
    event.as_ref().and_then(getter)
}

fn haversine_m(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let radius_m = 6_371_000.0_f64;
    let dlat = (lat2 - lat1).to_radians();
    let dlon = (lon2 - lon1).to_radians();
    let lat1 = lat1.to_radians();
    let lat2 = lat2.to_radians();
    let a = (dlat / 2.0).sin().powi(2) + lat1.cos() * lat2.cos() * (dlon / 2.0).sin().powi(2);
    2.0 * radius_m * a.sqrt().asin()
}

/// Batches stewardship counter increments and flushes them in a single upsert.
struct CounterBatch {
    vehicle_id: Uuid,
    counts: std::collections::HashMap<&'static str, i64>,
    flush_health: OutageLatch,
    raw_event_health: OutageLatch,
}

impl CounterBatch {
    fn new(vehicle_id: Uuid) -> Self {
        Self {
            vehicle_id,
            counts: std::collections::HashMap::new(),
            flush_health: OutageLatch::default(),
            raw_event_health: OutageLatch::default(),
        }
    }

    fn increment(&mut self, column: &str) {
        if let Some(col) = stewardship_counter_column(column) {
            *self.counts.entry(col).or_insert(0) += 1;
        }
    }

    /// Flush accumulated counts to the DB and reset the batch for reuse.
    async fn flush(&mut self, pool: &PgPool) {
        if self.counts.is_empty() {
            return;
        }
        let cols: Vec<&'static str> = self.counts.keys().copied().collect();
        let set_clause = cols
            .iter()
            .map(|c| format!("{c} = riviamigo.rivian_stewardship_counters.{c} + EXCLUDED.{c}"))
            .collect::<Vec<_>>()
            .join(", ");
        let col_list = cols.join(", ");
        let placeholders: Vec<String> = cols
            .iter()
            .enumerate()
            .map(|(i, _)| format!("${}", i + 3))
            .collect();
        let sql = format!(
            "INSERT INTO riviamigo.rivian_stewardship_counters (vehicle_id, day, {col_list}) \
             VALUES ($1, CURRENT_DATE, {vals}) \
             ON CONFLICT (vehicle_id, day) DO UPDATE SET {set_clause}, updated_at = now()",
            vals = placeholders.join(", "),
        );
        let mut q = sqlx::query(sqlx::AssertSqlSafe(sql.as_str()))
            .bind(self.vehicle_id)
            .bind(chrono::Utc::now().date_naive());
        for col in &cols {
            q = q.bind(*self.counts.get(col).unwrap_or(&0));
        }
        let result = q.execute(pool).await;
        match (self.flush_health.observe(result.is_ok()), &result) {
            (OutageTransition::Failed, Err(error)) => tracing::warn!(
                vehicle_id=%self.vehicle_id,
                error=%error,
                "stewardship counter flush failed; this batch's counts were dropped"
            ),
            (OutageTransition::Recovered, _) => tracing::info!(
                vehicle_id=%self.vehicle_id,
                "stewardship counter flush recovered"
            ),
            (_, Err(error)) => tracing::trace!(
                vehicle_id=%self.vehicle_id,
                error=%error,
                "stewardship counter flush failed"
            ),
            _ => {}
        }
        self.counts.clear();
    }
}

/// Accumulate per-event counters into `batch`. The caller is responsible for
/// flushing `batch` to the DB periodically (every N events) to amortize the
/// cost of the upsert across many messages.
async fn handle_inbound_accounting(
    pool: &PgPool,
    vehicle_id: Uuid,
    config: &Config,
    inbound: &WsInboundEvent,
    batch: &mut CounterBatch,
) {
    if !is_synthetic_control(inbound.message_type.as_deref()) {
        batch.increment("ws_messages_received");
        match inbound.kind {
            WsInboundKind::Control => {
                batch.increment("ws_control_messages_received");
            }
            WsInboundKind::Heartbeat => {
                batch.increment("ws_heartbeats_received");
            }
            WsInboundKind::Telemetry => {
                batch.increment("ws_payload_messages_received");
            }
            WsInboundKind::ChargingSession => {
                batch.increment("ws_payload_messages_received");
            }
        }
    }
    match inbound.message_type.as_deref() {
        Some("connection_ack") => {
            batch.increment("ws_connections_opened");
            tracing::info!(vehicle_id=%vehicle_id, "rivian websocket connected");
            // The account card reflects a successful authenticated Rivian
            // session, rather than only the time credentials were saved.
            crate::services::external_connections::record_attempt(
                pool,
                crate::services::external_connections::RIVIAN_ACCOUNT,
            )
            .await;
            crate::services::external_connections::record_success(
                pool,
                crate::services::external_connections::RIVIAN_ACCOUNT,
            )
            .await;
        }
        Some("reconnect") => batch.increment("ws_reconnects"),
        Some("connection_init" | "subscribe") => {
            batch.increment("outbound_messages_sent");
        }
        _ => {}
    }
    if let Some(update) = runtime_health_update_for_ws_control(inbound) {
        if matches!(
            inbound.message_type.as_deref(),
            Some("ws_handshake_rejected" | "ws_schema_rejected")
        ) {
            crate::services::external_connections::record_failure(
                pool,
                crate::services::external_connections::RIVIAN_ACCOUNT,
                &update.worker_health_msg,
            )
            .await;
        }
        upsert_health(
            pool,
            vehicle_id,
            update.online,
            update.worker_health,
            &update.worker_health_msg,
            Some(update.auth_state),
            update.auth_reason_code,
        )
        .await;
    }
    if config.rivian_persist_raw_events {
        persist_raw_event(pool, batch, vehicle_id, inbound).await;
    }
}

async fn persist_raw_event(
    pool: &PgPool,
    batch: &mut CounterBatch,
    vehicle_id: Uuid,
    inbound: &WsInboundEvent,
) {
    let payload_json = serde_json::from_str::<serde_json::Value>(&inbound.raw).ok();
    let result = sqlx::query(
        r#"
        INSERT INTO riviamigo.rivian_ws_raw_events
          (vehicle_id, received_at, event_type, message_type, payload_json, payload_text)
        VALUES ($1, $2, $3, $4, $5, $6)
        "#,
    )
    .bind(vehicle_id)
    .bind(inbound.received_at)
    .bind(inbound.kind.as_str())
    .bind(inbound.message_type.as_deref())
    .bind(payload_json)
    .bind(&inbound.raw)
    .execute(pool)
    .await;

    match (batch.raw_event_health.observe(result.is_ok()), &result) {
        (OutageTransition::Failed, Err(error)) => tracing::warn!(
            vehicle_id=%vehicle_id,
            error=%error,
            "raw event persist failed; raw capture is incomplete until the database recovers"
        ),
        (OutageTransition::Recovered, _) => tracing::info!(
            vehicle_id=%vehicle_id,
            "raw event persist recovered"
        ),
        (_, Err(error)) => tracing::trace!(
            vehicle_id=%vehicle_id,
            error=%error,
            "raw event persist failed"
        ),
        _ => {}
    }
    if result.is_ok() {
        batch.increment("raw_events_persisted");
    }
}

async fn cleanup_raw_events(pool: &PgPool, retention_days: i64) {
    // Use a non-blocking advisory lock (id 0x726d_5241 = "rmRA") so that
    // concurrent workers skip the DELETE rather than pile up on the same rows.
    let got_lock: bool = match sqlx::query_scalar("SELECT pg_try_advisory_lock(0x726d5241::bigint)")
        .fetch_one(pool)
        .await
    {
        Ok(got_lock) => got_lock,
        Err(error) => {
            tracing::warn!(error=%error, "raw event cleanup skipped: lock query failed");
            return;
        }
    };
    if !got_lock {
        return;
    }

    if let Err(error) = sqlx::query(
        "DELETE FROM riviamigo.rivian_ws_raw_events WHERE received_at < now() - ($1::int * INTERVAL '1 day')",
    )
    .bind(retention_days.max(1) as i32)
    .execute(pool)
    .await
    {
        tracing::warn!(error=%error, "websocket raw event retention cleanup failed");
    }

    if let Err(error) = sqlx::query(
        "DELETE FROM riviamigo.rivian_parallax_events WHERE received_at < now() - ($1::int * INTERVAL '1 day')",
    )
    .bind(retention_days.max(1) as i32)
    .execute(pool)
    .await
    {
        tracing::warn!(error=%error, "parallax event retention cleanup failed");
    }

    // Release the session-level lock immediately so other workers can take it next cycle.
    if let Err(error) = sqlx::query("SELECT pg_advisory_unlock(0x726d5241::bigint)")
        .execute(pool)
        .await
    {
        tracing::warn!(error=%error, "raw event cleanup advisory unlock failed");
    }
}

async fn increment_counter(pool: &PgPool, vehicle_id: Uuid, column: &str) {
    let Some(column) = stewardship_counter_column(column) else {
        return;
    };
    let sql = format!(
        "INSERT INTO riviamigo.rivian_stewardship_counters (vehicle_id, day, {column}) \
         VALUES ($1, CURRENT_DATE, 1) \
         ON CONFLICT (vehicle_id, day) DO UPDATE \
         SET {column} = riviamigo.rivian_stewardship_counters.{column} + 1, updated_at = now()"
    );
    if let Err(error) = sqlx::query(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(vehicle_id)
        .execute(pool)
        .await
    {
        tracing::warn!(vehicle_id=%vehicle_id, column=%column, error=%error, "stewardship counter update failed");
    }
}

fn stewardship_counter_column(column: &str) -> Option<&'static str> {
    match column {
        "ws_messages_received" => Some("ws_messages_received"),
        "ws_heartbeats_received" => Some("ws_heartbeats_received"),
        "ws_payload_messages_received" => Some("ws_payload_messages_received"),
        "ws_control_messages_received" => Some("ws_control_messages_received"),
        "ws_connections_opened" => Some("ws_connections_opened"),
        "ws_reconnects" => Some("ws_reconnects"),
        "outbound_messages_sent" => Some("outbound_messages_sent"),
        "outbound_graphql_requests" => Some("outbound_graphql_requests"),
        "telemetry_writes_persisted" => Some("telemetry_writes_persisted"),
        "telemetry_writes_suppressed" => Some("telemetry_writes_suppressed"),
        "telemetry_suppressed_duplicate" => Some("telemetry_suppressed_duplicate"),
        "telemetry_suppressed_empty" => Some("telemetry_suppressed_empty"),
        "telemetry_suppressed_threshold" => Some("telemetry_suppressed_threshold"),
        "collector_lock_skips" => Some("collector_lock_skips"),
        "raw_events_persisted" => Some("raw_events_persisted"),
        _ => None,
    }
}

fn collector_lock_key(vehicle_id: Uuid) -> i64 {
    let bytes = vehicle_id.as_bytes();
    let mut first = [0u8; 8];
    let mut second = [0u8; 8];
    first.copy_from_slice(&bytes[0..8]);
    second.copy_from_slice(&bytes[8..16]);
    i64::from_be_bytes(first) ^ i64::from_be_bytes(second) ^ ADVISORY_LOCK_NAMESPACE
}

async fn load_active_charge_snapshot(
    pool: &PgPool,
    vehicle_id: Uuid,
) -> Option<ActiveChargeSessionSnapshot> {
    let row = match sqlx::query_as::<_, ActiveChargeDetectorRow>(
        r#"
        WITH active_samples AS (
            SELECT
                t.charge_session_id,
                t.ts,
                t.latitude,
                t.longitude,
                t.battery_level,
                t.battery_capacity_wh,
                t.battery_limit,
                t.power_kw,
                LAG(t.ts) OVER (PARTITION BY t.charge_session_id ORDER BY t.ts) AS prev_ts,
                LAG(ABS(t.power_kw)) OVER (PARTITION BY t.charge_session_id ORDER BY t.ts) AS prev_power_kw
            FROM timeseries.telemetry t
            LEFT JOIN riviamigo.charge_sessions cs
              ON cs.id = t.charge_session_id
            WHERE t.vehicle_id = $1
              AND t.charge_session_id IS NOT NULL
              -- Both materialized and not-yet-materialized sessions are
              -- eligible.  The old cs.id IS NULL predicate discarded the
              -- exact row ensure_active_charge_session had just created.
              AND (cs.id IS NULL OR cs.ended_at IS NULL)
              AND t.ts >= now() - ($2::int * interval '1 hour')
        ),
        candidate_sessions AS (
            SELECT
                charge_session_id AS session_id,
                MIN(ts) AS started_at,
                MAX(ts) AS last_charge_ts,
                MAX(ts) FILTER (WHERE power_kw IS NOT NULL) AS last_power_ts,
                (ARRAY_AGG(latitude ORDER BY ts) FILTER (
                    WHERE latitude IS NOT NULL
                      AND longitude IS NOT NULL
                      AND NOT (latitude = 0 AND longitude = 0)
                ))[1] AS location_lat,
                (ARRAY_AGG(longitude ORDER BY ts) FILTER (
                    WHERE latitude IS NOT NULL
                      AND longitude IS NOT NULL
                      AND NOT (latitude = 0 AND longitude = 0)
                ))[1] AS location_lng,
                (ARRAY_AGG(battery_level ORDER BY ts) FILTER (WHERE battery_level IS NOT NULL))[1] AS soc_start,
                (ARRAY_AGG(battery_level ORDER BY ts DESC) FILTER (WHERE battery_level IS NOT NULL))[1] AS last_soc,
                MAX(battery_limit) AS charge_limit,
                (ARRAY_AGG(battery_capacity_wh ORDER BY ts DESC) FILTER (WHERE battery_capacity_wh IS NOT NULL))[1] AS battery_capacity_wh,
                SUM(
                    CASE
                        WHEN prev_ts IS NULL OR prev_power_kw IS NULL THEN 0
                        WHEN prev_power_kw <= 0 OR prev_power_kw > 300 THEN 0
                        ELSE prev_power_kw * 1000.0 * (EXTRACT(EPOCH FROM (ts - prev_ts)) / 3600.0)
                    END
                ) AS energy_used_wh,
                MAX(ABS(power_kw)) FILTER (WHERE power_kw IS NOT NULL AND ABS(power_kw) <= 300) AS peak_charge_kw
            FROM active_samples
            GROUP BY charge_session_id
        )
        SELECT
            session_id,
            started_at,
            last_charge_ts,
            last_power_ts,
            location_lat,
            location_lng,
            soc_start,
            last_soc,
            charge_limit,
            battery_capacity_wh,
            energy_used_wh,
            peak_charge_kw
        FROM candidate_sessions
        WHERE last_charge_ts >= now() - ($3::int * interval '1 minute')
        ORDER BY last_charge_ts DESC
        LIMIT 1
        "#,
    )
    .bind(vehicle_id)
    .bind(CHARGE_DETECTOR_REHYDRATE_LOOKBACK_HOURS)
    .bind(CHARGE_DETECTOR_REHYDRATE_STALENESS_MINUTES)
    .fetch_optional(pool)
    .await
    {
        Ok(row) => row?,
        Err(error) => {
            tracing::warn!(
                vehicle_id=%vehicle_id,
                error=%error,
                "active charge snapshot lookup failed; charge detector starts without rehydration"
            );
            return None;
        }
    };

    Some(ActiveChargeSessionSnapshot {
        session_id: row.session_id,
        started_at: row.started_at,
        location_lat: row.location_lat,
        location_lng: row.location_lng,
        soc_start: row.soc_start,
        last_soc: row.last_soc,
        charge_limit: row.charge_limit,
        battery_capacity_wh: row.battery_capacity_wh,
        last_charge_ts: row.last_charge_ts,
        last_power_ts: row.last_power_ts,
        energy_used_wh: row.energy_used_wh.unwrap_or(0.0),
        peak_charge_kw: row.peak_charge_kw.unwrap_or(0.0),
    })
}

async fn acquire_collector_lock(
    pool: &PgPool,
    vehicle_id: Uuid,
) -> anyhow::Result<Option<PoolConnection<Postgres>>> {
    let mut conn = pool.acquire().await?;
    let acquired: bool = sqlx::query_scalar("SELECT pg_try_advisory_lock($1)")
        .bind(collector_lock_key(vehicle_id))
        .fetch_one(&mut *conn)
        .await?;
    Ok(acquired.then_some(conn))
}

async fn release_collector_lock(
    conn: &mut PoolConnection<Postgres>,
    vehicle_id: Uuid,
) -> anyhow::Result<()> {
    let _: bool = sqlx::query_scalar("SELECT pg_advisory_unlock($1)")
        .bind(collector_lock_key(vehicle_id))
        .fetch_one(&mut **conn)
        .await?;
    Ok(())
}

/// Native telemetry upsert. On a conflict with a row native collection wrote,
/// the new frame fills in its values and keeps the row's others. On a
/// conflict with a row a history import wrote, the frame replaces the row: its
/// imported values are dropped rather than adopted, so they can no longer
/// outlive an undo or count as collected.
pub(crate) const WRITE_TELEMETRY_SQL: &str = r#"INSERT INTO timeseries.telemetry
           (ts, vehicle_id, latitude, longitude, altitude_m, speed_mph,
            battery_level, battery_capacity_wh, distance_to_empty_mi, battery_limit,
            power_state, charger_state, charger_status, time_to_end_of_charge_min,
            drive_mode, gear_status, cabin_temp_c, driver_temp_c, outside_temp_c, hvac_active,
            power_kw, regen_power_kw, heading_deg, odometer_miles,
            tire_fl_psi, tire_fr_psi, tire_rl_psi, tire_rr_psi,
            tire_fl_status, tire_fr_status, tire_rl_status, tire_rr_status,
            tire_fl_valid, tire_fr_valid, tire_rl_valid, tire_rr_valid,
            door_front_left_locked, door_front_right_locked, door_rear_left_locked, door_rear_right_locked,
            door_front_left_closed, door_front_right_closed, door_rear_left_closed, door_rear_right_closed,
            closure_frunk_locked, closure_frunk_closed, closure_liftgate_locked, closure_liftgate_closed,
            closure_tailgate_locked, closure_tailgate_closed,
            ota_current_version, ota_available_version, ota_status, ota_current_status,
            hv_thermal_event, twelve_volt_health, is_online,
            trip_id, charge_session_id,
            charge_port_open, charger_derate_active, cabin_precon_status, cabin_precon_type,
            pet_mode_active, pet_mode_temp_ok, defrost_active, steering_wheel_heat,
            seat_fl_heat, seat_fr_heat, seat_rl_heat, seat_rr_heat,
            seat_fl_vent, seat_fr_vent,
            tonneau_locked, tonneau_closed, side_bin_left_locked, side_bin_right_locked,
            side_bin_left_closed, side_bin_right_closed,
            window_fl_closed, window_fr_closed, window_rl_closed, window_rr_closed,
            gear_guard_locked, gear_guard_video_status,
            wiper_fluid_low, brake_fluid_low, alarm_active, service_mode,
            window_rear_closed,
            ota_download_progress, ota_install_progress, ota_install_ready,
            ota_install_duration_min, ota_install_type, ota_install_time,
            ota_current_version_git_hash, ota_available_version_git_hash)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,
                    $21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,
                    $41,$42,$43,$44,$45,$46,$47,$48,$49,$50,$51,$52,$53,$54,$55,$56,$57,$58,$59,$60,
                    $61,$62,$63,$64,$65,$66,$67,$68,$69,$70,$71,$72,$73,$74,$75,$76,$77,$78,$79,$80,
                    $81,$82,$83,$84,$85,$86,$87,$88,$89,$90,$91,$92,$93,$94,$95,$96,$97,$98)
            ON CONFLICT (vehicle_id, ts) DO UPDATE
            SET
              -- A row native collection touches becomes native, so history import
              -- undo never removes it. When the row was imported, every value is
              -- the collected one (the old value is kept only where the existing
              -- row is itself native): imported values never survive in a native
              -- row. All SET expressions read the row as it was, so import_id
              -- below is still the imported value.
              import_id                 = NULL,
              latitude                  = COALESCE(EXCLUDED.latitude, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.latitude END),
              longitude                 = COALESCE(EXCLUDED.longitude, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.longitude END),
              altitude_m                = COALESCE(EXCLUDED.altitude_m, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.altitude_m END),
              speed_mph                 = COALESCE(EXCLUDED.speed_mph, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.speed_mph END),
              battery_level             = COALESCE(EXCLUDED.battery_level, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.battery_level END),
              battery_capacity_wh       = COALESCE(EXCLUDED.battery_capacity_wh, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.battery_capacity_wh END),
              distance_to_empty_mi      = COALESCE(EXCLUDED.distance_to_empty_mi, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.distance_to_empty_mi END),
              battery_limit             = COALESCE(EXCLUDED.battery_limit, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.battery_limit END),
              power_state               = COALESCE(EXCLUDED.power_state, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.power_state END),
              charger_state             = COALESCE(EXCLUDED.charger_state, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.charger_state END),
              charger_status            = COALESCE(EXCLUDED.charger_status, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.charger_status END),
              time_to_end_of_charge_min = COALESCE(EXCLUDED.time_to_end_of_charge_min, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.time_to_end_of_charge_min END),
              drive_mode                = CASE
                                           WHEN EXCLUDED.drive_mode IS NOT NULL AND EXCLUDED.drive_mode <> 'unknown' THEN EXCLUDED.drive_mode
                                           ELSE COALESCE(CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.drive_mode END, EXCLUDED.drive_mode)
                                         END,
              gear_status               = COALESCE(EXCLUDED.gear_status, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.gear_status END),
              cabin_temp_c              = COALESCE(EXCLUDED.cabin_temp_c, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.cabin_temp_c END),
              driver_temp_c             = COALESCE(EXCLUDED.driver_temp_c, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.driver_temp_c END),
              outside_temp_c            = COALESCE(EXCLUDED.outside_temp_c, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.outside_temp_c END),
              hvac_active               = COALESCE(EXCLUDED.hvac_active, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.hvac_active END),
              power_kw                  = COALESCE(EXCLUDED.power_kw, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.power_kw END),
              regen_power_kw            = COALESCE(EXCLUDED.regen_power_kw, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.regen_power_kw END),
              heading_deg               = COALESCE(EXCLUDED.heading_deg, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.heading_deg END),
              odometer_miles            = COALESCE(EXCLUDED.odometer_miles, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.odometer_miles END),
              tire_fl_psi                 = COALESCE(EXCLUDED.tire_fl_psi, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.tire_fl_psi END),
              tire_fr_psi                 = COALESCE(EXCLUDED.tire_fr_psi, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.tire_fr_psi END),
              tire_rl_psi                 = COALESCE(EXCLUDED.tire_rl_psi, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.tire_rl_psi END),
              tire_rr_psi                 = COALESCE(EXCLUDED.tire_rr_psi, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.tire_rr_psi END),
              tire_fl_status              = COALESCE(EXCLUDED.tire_fl_status, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.tire_fl_status END),
              tire_fr_status              = COALESCE(EXCLUDED.tire_fr_status, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.tire_fr_status END),
              tire_rl_status              = COALESCE(EXCLUDED.tire_rl_status, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.tire_rl_status END),
              tire_rr_status              = COALESCE(EXCLUDED.tire_rr_status, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.tire_rr_status END),
              tire_fl_valid               = COALESCE(EXCLUDED.tire_fl_valid, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.tire_fl_valid END),
              tire_fr_valid               = COALESCE(EXCLUDED.tire_fr_valid, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.tire_fr_valid END),
              tire_rl_valid               = COALESCE(EXCLUDED.tire_rl_valid, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.tire_rl_valid END),
              tire_rr_valid               = COALESCE(EXCLUDED.tire_rr_valid, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.tire_rr_valid END),
              door_front_left_locked      = COALESCE(EXCLUDED.door_front_left_locked, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.door_front_left_locked END),
              door_front_right_locked     = COALESCE(EXCLUDED.door_front_right_locked, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.door_front_right_locked END),
              door_rear_left_locked       = COALESCE(EXCLUDED.door_rear_left_locked, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.door_rear_left_locked END),
              door_rear_right_locked      = COALESCE(EXCLUDED.door_rear_right_locked, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.door_rear_right_locked END),
              door_front_left_closed      = COALESCE(EXCLUDED.door_front_left_closed, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.door_front_left_closed END),
              door_front_right_closed     = COALESCE(EXCLUDED.door_front_right_closed, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.door_front_right_closed END),
              door_rear_left_closed       = COALESCE(EXCLUDED.door_rear_left_closed, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.door_rear_left_closed END),
              door_rear_right_closed      = COALESCE(EXCLUDED.door_rear_right_closed, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.door_rear_right_closed END),
              closure_frunk_locked        = COALESCE(EXCLUDED.closure_frunk_locked, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.closure_frunk_locked END),
              closure_frunk_closed        = COALESCE(EXCLUDED.closure_frunk_closed, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.closure_frunk_closed END),
              closure_liftgate_locked     = COALESCE(EXCLUDED.closure_liftgate_locked, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.closure_liftgate_locked END),
              closure_liftgate_closed     = COALESCE(EXCLUDED.closure_liftgate_closed, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.closure_liftgate_closed END),
              closure_tailgate_locked     = COALESCE(EXCLUDED.closure_tailgate_locked, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.closure_tailgate_locked END),
              closure_tailgate_closed     = COALESCE(EXCLUDED.closure_tailgate_closed, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.closure_tailgate_closed END),
              ota_current_version         = COALESCE(EXCLUDED.ota_current_version, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.ota_current_version END),
              ota_available_version       = COALESCE(EXCLUDED.ota_available_version, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.ota_available_version END),
              ota_status                  = COALESCE(EXCLUDED.ota_status, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.ota_status END),
              ota_current_status          = COALESCE(EXCLUDED.ota_current_status, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.ota_current_status END),
              ota_download_progress       = COALESCE(EXCLUDED.ota_download_progress, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.ota_download_progress END),
              ota_install_progress        = COALESCE(EXCLUDED.ota_install_progress, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.ota_install_progress END),
              ota_install_ready           = COALESCE(EXCLUDED.ota_install_ready, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.ota_install_ready END),
              ota_install_duration_min    = COALESCE(EXCLUDED.ota_install_duration_min, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.ota_install_duration_min END),
              ota_install_type            = COALESCE(EXCLUDED.ota_install_type, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.ota_install_type END),
              ota_install_time            = COALESCE(EXCLUDED.ota_install_time, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.ota_install_time END),
              ota_current_version_git_hash = COALESCE(EXCLUDED.ota_current_version_git_hash, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.ota_current_version_git_hash END),
              ota_available_version_git_hash = COALESCE(EXCLUDED.ota_available_version_git_hash, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.ota_available_version_git_hash END),
              hv_thermal_event            = COALESCE(EXCLUDED.hv_thermal_event, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.hv_thermal_event END),
              twelve_volt_health          = COALESCE(EXCLUDED.twelve_volt_health, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.twelve_volt_health END),
              trip_id                     = COALESCE(EXCLUDED.trip_id, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.trip_id END),
              charge_session_id           = COALESCE(EXCLUDED.charge_session_id, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.charge_session_id END),
              charge_port_open            = COALESCE(EXCLUDED.charge_port_open, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.charge_port_open END),
              charger_derate_active       = COALESCE(EXCLUDED.charger_derate_active, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.charger_derate_active END),
              cabin_precon_status         = COALESCE(EXCLUDED.cabin_precon_status, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.cabin_precon_status END),
              cabin_precon_type           = COALESCE(EXCLUDED.cabin_precon_type, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.cabin_precon_type END),
              pet_mode_active             = COALESCE(EXCLUDED.pet_mode_active, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.pet_mode_active END),
              pet_mode_temp_ok            = COALESCE(EXCLUDED.pet_mode_temp_ok, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.pet_mode_temp_ok END),
              defrost_active              = COALESCE(EXCLUDED.defrost_active, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.defrost_active END),
              steering_wheel_heat         = COALESCE(EXCLUDED.steering_wheel_heat, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.steering_wheel_heat END),
              seat_fl_heat                = COALESCE(EXCLUDED.seat_fl_heat, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.seat_fl_heat END),
              seat_fr_heat                = COALESCE(EXCLUDED.seat_fr_heat, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.seat_fr_heat END),
              seat_rl_heat                = COALESCE(EXCLUDED.seat_rl_heat, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.seat_rl_heat END),
              seat_rr_heat                = COALESCE(EXCLUDED.seat_rr_heat, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.seat_rr_heat END),
              seat_fl_vent                = COALESCE(EXCLUDED.seat_fl_vent, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.seat_fl_vent END),
              seat_fr_vent                = COALESCE(EXCLUDED.seat_fr_vent, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.seat_fr_vent END),
              tonneau_locked              = COALESCE(EXCLUDED.tonneau_locked, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.tonneau_locked END),
              tonneau_closed              = COALESCE(EXCLUDED.tonneau_closed, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.tonneau_closed END),
              side_bin_left_locked        = COALESCE(EXCLUDED.side_bin_left_locked, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.side_bin_left_locked END),
              side_bin_right_locked       = COALESCE(EXCLUDED.side_bin_right_locked, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.side_bin_right_locked END),
              side_bin_left_closed        = COALESCE(EXCLUDED.side_bin_left_closed, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.side_bin_left_closed END),
              side_bin_right_closed       = COALESCE(EXCLUDED.side_bin_right_closed, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.side_bin_right_closed END),
              window_fl_closed            = COALESCE(EXCLUDED.window_fl_closed, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.window_fl_closed END),
              window_fr_closed            = COALESCE(EXCLUDED.window_fr_closed, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.window_fr_closed END),
              window_rl_closed            = COALESCE(EXCLUDED.window_rl_closed, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.window_rl_closed END),
              window_rr_closed            = COALESCE(EXCLUDED.window_rr_closed, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.window_rr_closed END),
              window_rear_closed          = COALESCE(EXCLUDED.window_rear_closed, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.window_rear_closed END),
              gear_guard_locked           = COALESCE(EXCLUDED.gear_guard_locked, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.gear_guard_locked END),
              gear_guard_video_status     = COALESCE(EXCLUDED.gear_guard_video_status, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.gear_guard_video_status END),
              wiper_fluid_low             = COALESCE(EXCLUDED.wiper_fluid_low, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.wiper_fluid_low END),
              brake_fluid_low             = COALESCE(EXCLUDED.brake_fluid_low, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.brake_fluid_low END),
              alarm_active                = COALESCE(EXCLUDED.alarm_active, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.alarm_active END),
              service_mode                = COALESCE(EXCLUDED.service_mode, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.service_mode END),
              is_online                 = COALESCE(EXCLUDED.is_online, CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.is_online END)"#;

/// Write one telemetry frame (see [`WRITE_TELEMETRY_SQL`]).
pub async fn write_telemetry(
    pool: &PgPool,
    e: &TelemetryEvent,
    trip_id: Option<Uuid>,
    charge_session_id: Option<Uuid>,
) -> anyhow::Result<()> {
    sqlx::query(WRITE_TELEMETRY_SQL)
        .bind(e.ts)
        .bind(e.vehicle_id)
        .bind(e.latitude)
        .bind(e.longitude)
        .bind(e.altitude_m)
        .bind(e.speed_mph)
        .bind(e.battery_level)
        .bind(e.battery_capacity_wh)
        .bind(e.distance_to_empty_mi)
        .bind(e.battery_limit)
        .bind(
            e.power_state
                .as_ref()
                .map(|p| format!("{p:?}").to_lowercase()),
        )
        .bind(
            e.charger_state
                .as_ref()
                .map(|c| format!("{c:?}").to_lowercase()),
        )
        .bind(&e.charger_status)
        .bind(e.time_to_end_of_charge_min)
        .bind(e.drive_mode.as_ref().map(|d| d.as_str()))
        .bind(&e.gear_status)
        .bind(e.cabin_temp_c)
        .bind(e.driver_temp_c)
        .bind(e.outside_temp_c)
        .bind(e.hvac_active)
        .bind(e.power_kw)
        .bind(e.regen_power_kw)
        .bind(e.heading_deg)
        .bind(e.odometer_miles)
        .bind(e.tire_fl_psi)
        .bind(e.tire_fr_psi)
        .bind(e.tire_rl_psi)
        .bind(e.tire_rr_psi)
        .bind(&e.tire_fl_status)
        .bind(&e.tire_fr_status)
        .bind(&e.tire_rl_status)
        .bind(&e.tire_rr_status)
        .bind(e.tire_fl_valid)
        .bind(e.tire_fr_valid)
        .bind(e.tire_rl_valid)
        .bind(e.tire_rr_valid)
        .bind(e.door_front_left_locked)
        .bind(e.door_front_right_locked)
        .bind(e.door_rear_left_locked)
        .bind(e.door_rear_right_locked)
        .bind(e.door_front_left_closed)
        .bind(e.door_front_right_closed)
        .bind(e.door_rear_left_closed)
        .bind(e.door_rear_right_closed)
        .bind(e.closure_frunk_locked)
        .bind(e.closure_frunk_closed)
        .bind(e.closure_liftgate_locked)
        .bind(e.closure_liftgate_closed)
        .bind(e.closure_tailgate_locked)
        .bind(e.closure_tailgate_closed)
        .bind(&e.ota_current_version)
        .bind(&e.ota_available_version)
        .bind(&e.ota_status)
        .bind(&e.ota_current_status)
        .bind(&e.hv_thermal_event)
        .bind(&e.twelve_volt_health)
        .bind(e.is_online)
        .bind(trip_id)
        .bind(charge_session_id)
        // Extended fields
        .bind(e.charge_port_open)
        .bind(e.charger_derate_active)
        .bind(&e.cabin_precon_status)
        .bind(&e.cabin_precon_type)
        .bind(e.pet_mode_active)
        .bind(e.pet_mode_temp_ok)
        .bind(e.defrost_active)
        .bind(e.steering_wheel_heat)
        .bind(e.seat_fl_heat)
        .bind(e.seat_fr_heat)
        .bind(e.seat_rl_heat)
        .bind(e.seat_rr_heat)
        .bind(e.seat_fl_vent)
        .bind(e.seat_fr_vent)
        .bind(e.tonneau_locked)
        .bind(e.tonneau_closed)
        .bind(e.side_bin_left_locked)
        .bind(e.side_bin_right_locked)
        .bind(e.side_bin_left_closed)
        .bind(e.side_bin_right_closed)
        .bind(e.window_fl_closed)
        .bind(e.window_fr_closed)
        .bind(e.window_rl_closed)
        .bind(e.window_rr_closed)
        .bind(e.gear_guard_locked)
        .bind(&e.gear_guard_video_status)
        .bind(e.wiper_fluid_low)
        .bind(e.brake_fluid_low)
        .bind(e.alarm_active)
        .bind(e.service_mode)
        .bind(e.window_rear_closed)
        .bind(e.ota_download_progress)
        .bind(e.ota_install_progress)
        .bind(&e.ota_install_ready)
        .bind(e.ota_install_duration_min)
        .bind(&e.ota_install_type)
        .bind(e.ota_install_time)
        .bind(&e.ota_current_version_git_hash)
        .bind(&e.ota_available_version_git_hash)
        .execute(pool)
        .await?;
    Ok(())
}

async fn upsert_latest_status(pool: &PgPool, e: &TelemetryEvent) -> anyhow::Result<()> {
    sqlx::query(
        r#"INSERT INTO riviamigo.vehicle_latest_status (
             vehicle_id, ts, latitude, longitude, altitude_m, speed_mph, location_ts, speed_mph_ts,
             battery_level, battery_capacity_wh, distance_to_empty_mi, battery_limit,
             battery_level_ts, distance_to_empty_mi_ts, battery_limit_ts,
             power_state, power_state_ts,
             charger_state, charger_state_ts, charger_status, charger_status_ts,
             time_to_end_of_charge_min, time_to_end_of_charge_min_ts,
             drive_mode, gear_status, cabin_temp_c, driver_temp_c, outside_temp_c,
             heading_deg, odometer_miles, odometer_miles_ts,
             tire_fl_psi, tire_fr_psi, tire_rl_psi, tire_rr_psi,
             tire_fl_status, tire_fr_status, tire_rl_status, tire_rr_status,
             tire_fl_valid, tire_fr_valid, tire_rl_valid, tire_rr_valid,
             door_front_left_locked, door_front_right_locked, door_rear_left_locked, door_rear_right_locked,
             door_front_left_closed, door_front_right_closed, door_rear_left_closed, door_rear_right_closed,
             closure_frunk_locked, closure_frunk_closed, closure_liftgate_locked, closure_liftgate_closed,
             closure_tailgate_locked, closure_tailgate_closed,
             ota_current_version, ota_available_version, ota_status, ota_current_status,
             hv_thermal_event, twelve_volt_health,
             charge_port_open, charger_derate_active, cabin_precon_status, cabin_precon_type,
             pet_mode_active, pet_mode_temp_ok, defrost_active, steering_wheel_heat,
             seat_fl_heat, seat_fr_heat, seat_rl_heat, seat_rr_heat, seat_fl_vent, seat_fr_vent,
             tonneau_locked, tonneau_closed, side_bin_left_locked, side_bin_right_locked,
             side_bin_left_closed, side_bin_right_closed,
             window_fl_closed, window_fr_closed, window_rl_closed, window_rr_closed,
             gear_guard_locked, gear_guard_video_status, wiper_fluid_low, brake_fluid_low,
             alarm_active, service_mode, window_rear_closed,
             ota_download_progress, ota_install_progress, ota_install_ready,
             ota_install_duration_min, ota_install_type, ota_install_time,
             ota_current_version_git_hash, ota_available_version_git_hash, ota_ts, updated_at
            ) VALUES (
              $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,
              $11,$12,$13,$14,$15,$16,$17,$18,$19,$20,
              $21,$22,$23,$24,$25,$26,$27,$28,$29,$30,
              $31,$32,$33,$34,$35,$36,$37,$38,$39,$40,
              $41,$42,$43,$44,$45,$46,$47,$48,$49,$50,
              $51,$52,$53,$54,$55,$56,$57,$58,$59,$60,
              $61,$62,$63,$64,$65,$66,$67,$68,$69,$70,
              $71,$72,$73,$74,$75,$76,$77,$78,$79,$80,
              $81,$82,$83,$84,$85,$86,$87,$88,$89,$90,
              $91,$92,$93,$94,$95,$96,$97,$98,$99,$100,
              $101,$102,$103,now()
            )
           ON CONFLICT (vehicle_id) DO UPDATE SET
             ts = GREATEST(EXCLUDED.ts, riviamigo.vehicle_latest_status.ts),
             latitude = CASE
                 WHEN EXCLUDED.location_ts IS NOT NULL
                  AND (riviamigo.vehicle_latest_status.location_ts IS NULL OR EXCLUDED.location_ts >= riviamigo.vehicle_latest_status.location_ts)
                 THEN COALESCE(EXCLUDED.latitude, riviamigo.vehicle_latest_status.latitude)
                 ELSE riviamigo.vehicle_latest_status.latitude
             END,
             longitude = CASE
                 WHEN EXCLUDED.location_ts IS NOT NULL
                  AND (riviamigo.vehicle_latest_status.location_ts IS NULL OR EXCLUDED.location_ts >= riviamigo.vehicle_latest_status.location_ts)
                 THEN COALESCE(EXCLUDED.longitude, riviamigo.vehicle_latest_status.longitude)
                 ELSE riviamigo.vehicle_latest_status.longitude
             END,
             altitude_m = COALESCE(EXCLUDED.altitude_m, riviamigo.vehicle_latest_status.altitude_m),
             speed_mph = CASE
                 WHEN EXCLUDED.speed_mph_ts IS NOT NULL
                  AND (riviamigo.vehicle_latest_status.speed_mph_ts IS NULL OR EXCLUDED.speed_mph_ts >= riviamigo.vehicle_latest_status.speed_mph_ts)
                 THEN COALESCE(EXCLUDED.speed_mph, riviamigo.vehicle_latest_status.speed_mph)
                 ELSE riviamigo.vehicle_latest_status.speed_mph
             END,
             location_ts = CASE
                 WHEN EXCLUDED.location_ts IS NOT NULL
                  AND (riviamigo.vehicle_latest_status.location_ts IS NULL OR EXCLUDED.location_ts >= riviamigo.vehicle_latest_status.location_ts)
                 THEN EXCLUDED.location_ts
                 ELSE riviamigo.vehicle_latest_status.location_ts
             END,
             speed_mph_ts = CASE
                 WHEN EXCLUDED.speed_mph_ts IS NOT NULL
                  AND (riviamigo.vehicle_latest_status.speed_mph_ts IS NULL OR EXCLUDED.speed_mph_ts >= riviamigo.vehicle_latest_status.speed_mph_ts)
                 THEN EXCLUDED.speed_mph_ts
                 ELSE riviamigo.vehicle_latest_status.speed_mph_ts
             END,
             battery_level = CASE
                 WHEN EXCLUDED.battery_level_ts IS NOT NULL
                  AND (riviamigo.vehicle_latest_status.battery_level_ts IS NULL OR EXCLUDED.battery_level_ts >= riviamigo.vehicle_latest_status.battery_level_ts)
                 THEN COALESCE(EXCLUDED.battery_level, riviamigo.vehicle_latest_status.battery_level)
                 ELSE riviamigo.vehicle_latest_status.battery_level
             END,
             battery_capacity_wh = COALESCE(EXCLUDED.battery_capacity_wh, riviamigo.vehicle_latest_status.battery_capacity_wh),
             distance_to_empty_mi = CASE
                 WHEN EXCLUDED.distance_to_empty_mi_ts IS NOT NULL
                  AND (riviamigo.vehicle_latest_status.distance_to_empty_mi_ts IS NULL OR EXCLUDED.distance_to_empty_mi_ts >= riviamigo.vehicle_latest_status.distance_to_empty_mi_ts)
                 THEN COALESCE(EXCLUDED.distance_to_empty_mi, riviamigo.vehicle_latest_status.distance_to_empty_mi)
                 ELSE riviamigo.vehicle_latest_status.distance_to_empty_mi
             END,
             battery_limit = CASE
                 WHEN EXCLUDED.battery_limit_ts IS NOT NULL
                  AND (riviamigo.vehicle_latest_status.battery_limit_ts IS NULL OR EXCLUDED.battery_limit_ts >= riviamigo.vehicle_latest_status.battery_limit_ts)
                 THEN COALESCE(EXCLUDED.battery_limit, riviamigo.vehicle_latest_status.battery_limit)
                 ELSE riviamigo.vehicle_latest_status.battery_limit
             END,
             battery_level_ts = CASE
                 WHEN EXCLUDED.battery_level_ts IS NOT NULL
                  AND (riviamigo.vehicle_latest_status.battery_level_ts IS NULL OR EXCLUDED.battery_level_ts >= riviamigo.vehicle_latest_status.battery_level_ts)
                 THEN EXCLUDED.battery_level_ts
                 ELSE riviamigo.vehicle_latest_status.battery_level_ts
             END,
             distance_to_empty_mi_ts = CASE
                 WHEN EXCLUDED.distance_to_empty_mi_ts IS NOT NULL
                  AND (riviamigo.vehicle_latest_status.distance_to_empty_mi_ts IS NULL OR EXCLUDED.distance_to_empty_mi_ts >= riviamigo.vehicle_latest_status.distance_to_empty_mi_ts)
                 THEN EXCLUDED.distance_to_empty_mi_ts
                 ELSE riviamigo.vehicle_latest_status.distance_to_empty_mi_ts
             END,
             battery_limit_ts = CASE
                 WHEN EXCLUDED.battery_limit_ts IS NOT NULL
                  AND (riviamigo.vehicle_latest_status.battery_limit_ts IS NULL OR EXCLUDED.battery_limit_ts >= riviamigo.vehicle_latest_status.battery_limit_ts)
                 THEN EXCLUDED.battery_limit_ts
                 ELSE riviamigo.vehicle_latest_status.battery_limit_ts
             END,
             power_state = CASE
                 WHEN EXCLUDED.power_state_ts IS NOT NULL
                  AND (riviamigo.vehicle_latest_status.power_state_ts IS NULL OR EXCLUDED.power_state_ts >= riviamigo.vehicle_latest_status.power_state_ts)
                 THEN COALESCE(EXCLUDED.power_state, riviamigo.vehicle_latest_status.power_state)
                 ELSE riviamigo.vehicle_latest_status.power_state
             END,
             power_state_ts = CASE
                 WHEN EXCLUDED.power_state_ts IS NOT NULL
                  AND (riviamigo.vehicle_latest_status.power_state_ts IS NULL OR EXCLUDED.power_state_ts >= riviamigo.vehicle_latest_status.power_state_ts)
                 THEN EXCLUDED.power_state_ts
                 ELSE riviamigo.vehicle_latest_status.power_state_ts
             END,
             charger_state = CASE
                 WHEN EXCLUDED.charger_state_ts IS NOT NULL
                  AND (riviamigo.vehicle_latest_status.charger_state_ts IS NULL OR EXCLUDED.charger_state_ts >= riviamigo.vehicle_latest_status.charger_state_ts)
                 THEN COALESCE(EXCLUDED.charger_state, riviamigo.vehicle_latest_status.charger_state)
                 ELSE riviamigo.vehicle_latest_status.charger_state
             END,
             charger_state_ts = CASE
                 WHEN EXCLUDED.charger_state_ts IS NOT NULL
                  AND (riviamigo.vehicle_latest_status.charger_state_ts IS NULL OR EXCLUDED.charger_state_ts >= riviamigo.vehicle_latest_status.charger_state_ts)
                 THEN EXCLUDED.charger_state_ts
                 ELSE riviamigo.vehicle_latest_status.charger_state_ts
             END,
             charger_status = CASE
                 WHEN EXCLUDED.charger_status_ts IS NOT NULL
                  AND (riviamigo.vehicle_latest_status.charger_status_ts IS NULL OR EXCLUDED.charger_status_ts >= riviamigo.vehicle_latest_status.charger_status_ts)
                 THEN COALESCE(EXCLUDED.charger_status, riviamigo.vehicle_latest_status.charger_status)
                 ELSE riviamigo.vehicle_latest_status.charger_status
             END,
             charger_status_ts = CASE
                 WHEN EXCLUDED.charger_status_ts IS NOT NULL
                  AND (riviamigo.vehicle_latest_status.charger_status_ts IS NULL OR EXCLUDED.charger_status_ts >= riviamigo.vehicle_latest_status.charger_status_ts)
                 THEN EXCLUDED.charger_status_ts
                 ELSE riviamigo.vehicle_latest_status.charger_status_ts
             END,
             time_to_end_of_charge_min = CASE
                 WHEN EXCLUDED.time_to_end_of_charge_min_ts IS NOT NULL
                  AND (riviamigo.vehicle_latest_status.time_to_end_of_charge_min_ts IS NULL OR EXCLUDED.time_to_end_of_charge_min_ts >= riviamigo.vehicle_latest_status.time_to_end_of_charge_min_ts)
                 THEN COALESCE(EXCLUDED.time_to_end_of_charge_min, riviamigo.vehicle_latest_status.time_to_end_of_charge_min)
                 ELSE riviamigo.vehicle_latest_status.time_to_end_of_charge_min
             END,
             time_to_end_of_charge_min_ts = CASE
                 WHEN EXCLUDED.time_to_end_of_charge_min_ts IS NOT NULL
                  AND (riviamigo.vehicle_latest_status.time_to_end_of_charge_min_ts IS NULL OR EXCLUDED.time_to_end_of_charge_min_ts >= riviamigo.vehicle_latest_status.time_to_end_of_charge_min_ts)
                 THEN EXCLUDED.time_to_end_of_charge_min_ts
                 ELSE riviamigo.vehicle_latest_status.time_to_end_of_charge_min_ts
             END,
             drive_mode = COALESCE(NULLIF(EXCLUDED.drive_mode, 'unknown'), riviamigo.vehicle_latest_status.drive_mode),
             gear_status = COALESCE(EXCLUDED.gear_status, riviamigo.vehicle_latest_status.gear_status),
             cabin_temp_c = COALESCE(EXCLUDED.cabin_temp_c, riviamigo.vehicle_latest_status.cabin_temp_c),
             driver_temp_c = COALESCE(EXCLUDED.driver_temp_c, riviamigo.vehicle_latest_status.driver_temp_c),
             outside_temp_c = COALESCE(EXCLUDED.outside_temp_c, riviamigo.vehicle_latest_status.outside_temp_c),
             heading_deg = COALESCE(EXCLUDED.heading_deg, riviamigo.vehicle_latest_status.heading_deg),
             odometer_miles = CASE
                 WHEN EXCLUDED.odometer_miles_ts IS NOT NULL
                  AND (riviamigo.vehicle_latest_status.odometer_miles_ts IS NULL OR EXCLUDED.odometer_miles_ts >= riviamigo.vehicle_latest_status.odometer_miles_ts)
                 THEN COALESCE(EXCLUDED.odometer_miles, riviamigo.vehicle_latest_status.odometer_miles)
                 ELSE riviamigo.vehicle_latest_status.odometer_miles
             END,
             odometer_miles_ts = CASE
                 WHEN EXCLUDED.odometer_miles_ts IS NOT NULL
                  AND (riviamigo.vehicle_latest_status.odometer_miles_ts IS NULL OR EXCLUDED.odometer_miles_ts >= riviamigo.vehicle_latest_status.odometer_miles_ts)
                 THEN EXCLUDED.odometer_miles_ts
                 ELSE riviamigo.vehicle_latest_status.odometer_miles_ts
             END,
             tire_fl_psi = COALESCE(EXCLUDED.tire_fl_psi, riviamigo.vehicle_latest_status.tire_fl_psi),
             tire_fr_psi = COALESCE(EXCLUDED.tire_fr_psi, riviamigo.vehicle_latest_status.tire_fr_psi),
             tire_rl_psi = COALESCE(EXCLUDED.tire_rl_psi, riviamigo.vehicle_latest_status.tire_rl_psi),
             tire_rr_psi = COALESCE(EXCLUDED.tire_rr_psi, riviamigo.vehicle_latest_status.tire_rr_psi),
             tire_fl_status = COALESCE(EXCLUDED.tire_fl_status, riviamigo.vehicle_latest_status.tire_fl_status),
             tire_fr_status = COALESCE(EXCLUDED.tire_fr_status, riviamigo.vehicle_latest_status.tire_fr_status),
             tire_rl_status = COALESCE(EXCLUDED.tire_rl_status, riviamigo.vehicle_latest_status.tire_rl_status),
             tire_rr_status = COALESCE(EXCLUDED.tire_rr_status, riviamigo.vehicle_latest_status.tire_rr_status),
             tire_fl_valid = COALESCE(EXCLUDED.tire_fl_valid, riviamigo.vehicle_latest_status.tire_fl_valid),
             tire_fr_valid = COALESCE(EXCLUDED.tire_fr_valid, riviamigo.vehicle_latest_status.tire_fr_valid),
             tire_rl_valid = COALESCE(EXCLUDED.tire_rl_valid, riviamigo.vehicle_latest_status.tire_rl_valid),
             tire_rr_valid = COALESCE(EXCLUDED.tire_rr_valid, riviamigo.vehicle_latest_status.tire_rr_valid),
             door_front_left_locked = COALESCE(EXCLUDED.door_front_left_locked, riviamigo.vehicle_latest_status.door_front_left_locked),
             door_front_right_locked = COALESCE(EXCLUDED.door_front_right_locked, riviamigo.vehicle_latest_status.door_front_right_locked),
             door_rear_left_locked = COALESCE(EXCLUDED.door_rear_left_locked, riviamigo.vehicle_latest_status.door_rear_left_locked),
             door_rear_right_locked = COALESCE(EXCLUDED.door_rear_right_locked, riviamigo.vehicle_latest_status.door_rear_right_locked),
             door_front_left_closed = COALESCE(EXCLUDED.door_front_left_closed, riviamigo.vehicle_latest_status.door_front_left_closed),
             door_front_right_closed = COALESCE(EXCLUDED.door_front_right_closed, riviamigo.vehicle_latest_status.door_front_right_closed),
             door_rear_left_closed = COALESCE(EXCLUDED.door_rear_left_closed, riviamigo.vehicle_latest_status.door_rear_left_closed),
             door_rear_right_closed = COALESCE(EXCLUDED.door_rear_right_closed, riviamigo.vehicle_latest_status.door_rear_right_closed),
             closure_frunk_locked = COALESCE(EXCLUDED.closure_frunk_locked, riviamigo.vehicle_latest_status.closure_frunk_locked),
             closure_frunk_closed = COALESCE(EXCLUDED.closure_frunk_closed, riviamigo.vehicle_latest_status.closure_frunk_closed),
             closure_liftgate_locked = COALESCE(EXCLUDED.closure_liftgate_locked, riviamigo.vehicle_latest_status.closure_liftgate_locked),
             closure_liftgate_closed = COALESCE(EXCLUDED.closure_liftgate_closed, riviamigo.vehicle_latest_status.closure_liftgate_closed),
             closure_tailgate_locked = COALESCE(EXCLUDED.closure_tailgate_locked, riviamigo.vehicle_latest_status.closure_tailgate_locked),
             closure_tailgate_closed = COALESCE(EXCLUDED.closure_tailgate_closed, riviamigo.vehicle_latest_status.closure_tailgate_closed),
             ota_current_version = COALESCE(EXCLUDED.ota_current_version, riviamigo.vehicle_latest_status.ota_current_version),
             ota_available_version = COALESCE(EXCLUDED.ota_available_version, riviamigo.vehicle_latest_status.ota_available_version),
             ota_status = COALESCE(EXCLUDED.ota_status, riviamigo.vehicle_latest_status.ota_status),
             ota_current_status = COALESCE(EXCLUDED.ota_current_status, riviamigo.vehicle_latest_status.ota_current_status),
             ota_download_progress = COALESCE(EXCLUDED.ota_download_progress, riviamigo.vehicle_latest_status.ota_download_progress),
             ota_install_progress = COALESCE(EXCLUDED.ota_install_progress, riviamigo.vehicle_latest_status.ota_install_progress),
             ota_install_ready = COALESCE(EXCLUDED.ota_install_ready, riviamigo.vehicle_latest_status.ota_install_ready),
             ota_install_duration_min = COALESCE(EXCLUDED.ota_install_duration_min, riviamigo.vehicle_latest_status.ota_install_duration_min),
             ota_install_type = COALESCE(EXCLUDED.ota_install_type, riviamigo.vehicle_latest_status.ota_install_type),
             ota_install_time = COALESCE(EXCLUDED.ota_install_time, riviamigo.vehicle_latest_status.ota_install_time),
             ota_current_version_git_hash = COALESCE(EXCLUDED.ota_current_version_git_hash, riviamigo.vehicle_latest_status.ota_current_version_git_hash),
             ota_available_version_git_hash = COALESCE(EXCLUDED.ota_available_version_git_hash, riviamigo.vehicle_latest_status.ota_available_version_git_hash),
             ota_ts = GREATEST(EXCLUDED.ota_ts, riviamigo.vehicle_latest_status.ota_ts),
             hv_thermal_event = COALESCE(EXCLUDED.hv_thermal_event, riviamigo.vehicle_latest_status.hv_thermal_event),
             twelve_volt_health = COALESCE(EXCLUDED.twelve_volt_health, riviamigo.vehicle_latest_status.twelve_volt_health),
             charge_port_open = COALESCE(EXCLUDED.charge_port_open, riviamigo.vehicle_latest_status.charge_port_open),
             charger_derate_active = COALESCE(EXCLUDED.charger_derate_active, riviamigo.vehicle_latest_status.charger_derate_active),
             cabin_precon_status = COALESCE(EXCLUDED.cabin_precon_status, riviamigo.vehicle_latest_status.cabin_precon_status),
             cabin_precon_type = COALESCE(EXCLUDED.cabin_precon_type, riviamigo.vehicle_latest_status.cabin_precon_type),
             pet_mode_active = COALESCE(EXCLUDED.pet_mode_active, riviamigo.vehicle_latest_status.pet_mode_active),
             pet_mode_temp_ok = COALESCE(EXCLUDED.pet_mode_temp_ok, riviamigo.vehicle_latest_status.pet_mode_temp_ok),
             defrost_active = COALESCE(EXCLUDED.defrost_active, riviamigo.vehicle_latest_status.defrost_active),
             steering_wheel_heat = COALESCE(EXCLUDED.steering_wheel_heat, riviamigo.vehicle_latest_status.steering_wheel_heat),
             seat_fl_heat = COALESCE(EXCLUDED.seat_fl_heat, riviamigo.vehicle_latest_status.seat_fl_heat),
             seat_fr_heat = COALESCE(EXCLUDED.seat_fr_heat, riviamigo.vehicle_latest_status.seat_fr_heat),
             seat_rl_heat = COALESCE(EXCLUDED.seat_rl_heat, riviamigo.vehicle_latest_status.seat_rl_heat),
             seat_rr_heat = COALESCE(EXCLUDED.seat_rr_heat, riviamigo.vehicle_latest_status.seat_rr_heat),
             seat_fl_vent = COALESCE(EXCLUDED.seat_fl_vent, riviamigo.vehicle_latest_status.seat_fl_vent),
             seat_fr_vent = COALESCE(EXCLUDED.seat_fr_vent, riviamigo.vehicle_latest_status.seat_fr_vent),
             tonneau_locked = COALESCE(EXCLUDED.tonneau_locked, riviamigo.vehicle_latest_status.tonneau_locked),
             tonneau_closed = COALESCE(EXCLUDED.tonneau_closed, riviamigo.vehicle_latest_status.tonneau_closed),
             side_bin_left_locked = COALESCE(EXCLUDED.side_bin_left_locked, riviamigo.vehicle_latest_status.side_bin_left_locked),
             side_bin_right_locked = COALESCE(EXCLUDED.side_bin_right_locked, riviamigo.vehicle_latest_status.side_bin_right_locked),
             side_bin_left_closed = COALESCE(EXCLUDED.side_bin_left_closed, riviamigo.vehicle_latest_status.side_bin_left_closed),
             side_bin_right_closed = COALESCE(EXCLUDED.side_bin_right_closed, riviamigo.vehicle_latest_status.side_bin_right_closed),
             window_fl_closed = COALESCE(EXCLUDED.window_fl_closed, riviamigo.vehicle_latest_status.window_fl_closed),
             window_fr_closed = COALESCE(EXCLUDED.window_fr_closed, riviamigo.vehicle_latest_status.window_fr_closed),
             window_rl_closed = COALESCE(EXCLUDED.window_rl_closed, riviamigo.vehicle_latest_status.window_rl_closed),
             window_rr_closed = COALESCE(EXCLUDED.window_rr_closed, riviamigo.vehicle_latest_status.window_rr_closed),
             window_rear_closed = COALESCE(EXCLUDED.window_rear_closed, riviamigo.vehicle_latest_status.window_rear_closed),
             gear_guard_locked = COALESCE(EXCLUDED.gear_guard_locked, riviamigo.vehicle_latest_status.gear_guard_locked),
             gear_guard_video_status = COALESCE(EXCLUDED.gear_guard_video_status, riviamigo.vehicle_latest_status.gear_guard_video_status),
             wiper_fluid_low = COALESCE(EXCLUDED.wiper_fluid_low, riviamigo.vehicle_latest_status.wiper_fluid_low),
             brake_fluid_low = COALESCE(EXCLUDED.brake_fluid_low, riviamigo.vehicle_latest_status.brake_fluid_low),
             alarm_active = COALESCE(EXCLUDED.alarm_active, riviamigo.vehicle_latest_status.alarm_active),
             service_mode = COALESCE(EXCLUDED.service_mode, riviamigo.vehicle_latest_status.service_mode),
             updated_at = now()"#,
    )
    .bind(e.vehicle_id)
    .bind(e.ts)
    .bind(e.latitude)
    .bind(e.longitude)
    .bind(e.altitude_m)
    .bind(e.speed_mph)
    .bind(e.location_ts)
    .bind(e.speed_mph_ts)
    .bind(e.battery_level)
    .bind(e.battery_capacity_wh)
    .bind(e.distance_to_empty_mi)
    .bind(e.battery_limit)
    .bind(e.battery_level_ts)
    .bind(e.distance_to_empty_mi_ts)
    .bind(e.battery_limit_ts)
    .bind(e.power_state.as_ref().map(|p| format!("{p:?}").to_lowercase()))
    .bind(e.power_state_ts)
    .bind(e.charger_state.as_ref().map(|c| format!("{c:?}").to_lowercase()))
    .bind(e.charger_state_ts)
    .bind(&e.charger_status)
    .bind(e.charger_status_ts)
    .bind(e.time_to_end_of_charge_min)
    .bind(e.time_to_end_of_charge_min_ts)
    .bind(e.drive_mode.as_ref().map(|d| d.as_str()))
    .bind(&e.gear_status)
    .bind(e.cabin_temp_c)
    .bind(e.driver_temp_c)
    .bind(e.outside_temp_c)
    .bind(e.heading_deg)
    .bind(e.odometer_miles)
    .bind(e.odometer_miles_ts)
    .bind(e.tire_fl_psi)
    .bind(e.tire_fr_psi)
    .bind(e.tire_rl_psi)
    .bind(e.tire_rr_psi)
    .bind(&e.tire_fl_status)
    .bind(&e.tire_fr_status)
    .bind(&e.tire_rl_status)
    .bind(&e.tire_rr_status)
    .bind(e.tire_fl_valid)
    .bind(e.tire_fr_valid)
    .bind(e.tire_rl_valid)
    .bind(e.tire_rr_valid)
    .bind(e.door_front_left_locked)
    .bind(e.door_front_right_locked)
    .bind(e.door_rear_left_locked)
    .bind(e.door_rear_right_locked)
    .bind(e.door_front_left_closed)
    .bind(e.door_front_right_closed)
    .bind(e.door_rear_left_closed)
    .bind(e.door_rear_right_closed)
    .bind(e.closure_frunk_locked)
    .bind(e.closure_frunk_closed)
    .bind(e.closure_liftgate_locked)
    .bind(e.closure_liftgate_closed)
    .bind(e.closure_tailgate_locked)
    .bind(e.closure_tailgate_closed)
    .bind(&e.ota_current_version)
    .bind(&e.ota_available_version)
    .bind(&e.ota_status)
    .bind(&e.ota_current_status)
    .bind(&e.hv_thermal_event)
    .bind(&e.twelve_volt_health)
    .bind(e.charge_port_open)
    .bind(e.charger_derate_active)
    .bind(&e.cabin_precon_status)
    .bind(&e.cabin_precon_type)
    .bind(e.pet_mode_active)
    .bind(e.pet_mode_temp_ok)
    .bind(e.defrost_active)
    .bind(e.steering_wheel_heat)
    .bind(e.seat_fl_heat)
    .bind(e.seat_fr_heat)
    .bind(e.seat_rl_heat)
    .bind(e.seat_rr_heat)
    .bind(e.seat_fl_vent)
    .bind(e.seat_fr_vent)
    .bind(e.tonneau_locked)
    .bind(e.tonneau_closed)
    .bind(e.side_bin_left_locked)
    .bind(e.side_bin_right_locked)
    .bind(e.side_bin_left_closed)
    .bind(e.side_bin_right_closed)
    .bind(e.window_fl_closed)
    .bind(e.window_fr_closed)
    .bind(e.window_rl_closed)
    .bind(e.window_rr_closed)
    .bind(e.gear_guard_locked)
    .bind(&e.gear_guard_video_status)
    .bind(e.wiper_fluid_low)
    .bind(e.brake_fluid_low)
    .bind(e.alarm_active)
    .bind(e.service_mode)
    .bind(e.window_rear_closed)
    .bind(e.ota_download_progress)
    .bind(e.ota_install_progress)
    .bind(&e.ota_install_ready)
    .bind(e.ota_install_duration_min)
    .bind(&e.ota_install_type)
    .bind(e.ota_install_time)
    .bind(&e.ota_current_version_git_hash)
    .bind(&e.ota_available_version_git_hash)
    .bind(carries_ota(e).then_some(e.ts))
    .execute(pool)
    .await?;

    Ok(())
}

/// Whether the frame reports any OTA value. Its time becomes the latest
/// status `ota_ts`, which, unlike `ts`, does not move with other readings.
fn carries_ota(e: &TelemetryEvent) -> bool {
    e.ota_current_version.is_some()
        || e.ota_available_version.is_some()
        || e.ota_status.is_some()
        || e.ota_current_status.is_some()
        || e.ota_download_progress.is_some()
        || e.ota_install_progress.is_some()
        || e.ota_install_ready.is_some()
        || e.ota_install_duration_min.is_some()
        || e.ota_install_type.is_some()
        || e.ota_install_time.is_some()
        || e.ota_current_version_git_hash.is_some()
        || e.ota_available_version_git_hash.is_some()
}

/// Build a sparse JSON snapshot for the frontend WebSocket clients.
///
/// Only fields present in this telemetry event are included — None fields are
/// omitted entirely rather than serialised as `null`.  This prevents the
/// frontend from receiving a null for a field it hasn't heard about yet and
/// mistakenly overwriting a previously-good sensor reading with a blank value.
/// `motion` is the full live closure-motion map, sent only when it changed so
/// clients replace the previous map (an empty map clears it).
fn build_snapshot(e: &TelemetryEvent, motion: Option<&ClosureMotionMap>) -> String {
    use serde_json::{json, Map, Value};

    let mut data: Map<String, Value> = Map::new();

    // Helper macro: insert only when the Option is Some.
    macro_rules! set_opt {
        ($key:literal, $expr:expr) => {
            if let Some(v) = $expr {
                data.insert($key.into(), json!(v));
            }
        };
    }

    set_opt!("battery_level", e.battery_level);
    set_opt!("battery_level_ts", e.battery_level_ts);
    set_opt!(
        "battery_capacity_kwh",
        e.battery_capacity_wh.map(|wh| wh / 1000.0)
    );
    set_opt!("distance_to_empty_mi", e.distance_to_empty_mi);
    set_opt!("range_miles_ts", e.distance_to_empty_mi_ts);
    set_opt!("battery_limit", e.battery_limit);
    set_opt!("battery_limit_ts", e.battery_limit_ts);
    set_opt!(
        "power_state",
        e.power_state
            .as_ref()
            .map(|p| format!("{p:?}").to_lowercase())
    );
    set_opt!("power_state_ts", e.power_state_ts);
    set_opt!(
        "charger_state",
        e.charger_state
            .as_ref()
            .map(|c| format!("{c:?}").to_lowercase())
    );
    set_opt!("charger_state_ts", e.charger_state_ts);
    set_opt!("charger_status", e.charger_status.as_deref());
    set_opt!("charger_status_ts", e.charger_status_ts);
    set_opt!("time_to_end_of_charge_min", e.time_to_end_of_charge_min);
    set_opt!(
        "time_to_end_of_charge_min_ts",
        e.time_to_end_of_charge_min_ts
    );
    set_opt!("speed_mph", e.speed_mph);
    set_opt!("speed_mph_ts", e.speed_mph_ts);
    set_opt!("altitude_m", e.altitude_m);
    set_opt!("heading_deg", e.heading_deg);
    set_opt!("odometer_miles", e.odometer_miles);
    set_opt!("odometer_miles_ts", e.odometer_miles_ts);
    set_opt!(
        "drive_mode",
        e.drive_mode
            .as_ref()
            .map(|dm| format!("{dm:?}").to_lowercase())
    );
    set_opt!("gear_status", e.gear_status.as_deref());
    set_opt!("cabin_temp_c", e.cabin_temp_c);
    set_opt!("driver_temp_c", e.driver_temp_c);
    set_opt!("outside_temp_c", e.outside_temp_c);
    set_opt!("hvac_active", e.hvac_active);
    set_opt!("power_kw", e.power_kw);
    set_opt!("regen_power_kw", e.regen_power_kw);
    set_opt!("tire_fl_psi", e.tire_fl_psi);
    set_opt!("tire_fr_psi", e.tire_fr_psi);
    set_opt!("tire_rl_psi", e.tire_rl_psi);
    set_opt!("tire_rr_psi", e.tire_rr_psi);
    set_opt!("tire_fl_status", e.tire_fl_status.as_deref());
    set_opt!("tire_fr_status", e.tire_fr_status.as_deref());
    set_opt!("tire_rl_status", e.tire_rl_status.as_deref());
    set_opt!("tire_rr_status", e.tire_rr_status.as_deref());
    set_opt!("tire_fl_valid", e.tire_fl_valid);
    set_opt!("tire_fr_valid", e.tire_fr_valid);
    set_opt!("tire_rl_valid", e.tire_rl_valid);
    set_opt!("tire_rr_valid", e.tire_rr_valid);
    set_opt!("door_front_left_locked", e.door_front_left_locked);
    set_opt!("door_front_right_locked", e.door_front_right_locked);
    set_opt!("door_rear_left_locked", e.door_rear_left_locked);
    set_opt!("door_rear_right_locked", e.door_rear_right_locked);
    set_opt!("door_front_left_closed", e.door_front_left_closed);
    set_opt!("door_front_right_closed", e.door_front_right_closed);
    set_opt!("door_rear_left_closed", e.door_rear_left_closed);
    set_opt!("door_rear_right_closed", e.door_rear_right_closed);
    set_opt!("closure_frunk_locked", e.closure_frunk_locked);
    set_opt!("closure_frunk_closed", e.closure_frunk_closed);
    set_opt!("closure_liftgate_locked", e.closure_liftgate_locked);
    set_opt!("closure_liftgate_closed", e.closure_liftgate_closed);
    set_opt!("closure_tailgate_locked", e.closure_tailgate_locked);
    set_opt!("closure_tailgate_closed", e.closure_tailgate_closed);
    set_opt!("ota_status", e.ota_status.as_deref());
    set_opt!("ota_current_status", e.ota_current_status.as_deref());
    set_opt!("ota_available_version", e.ota_available_version.as_deref());
    set_opt!("ota_current_version", e.ota_current_version.as_deref());
    set_opt!("ota_download_progress", e.ota_download_progress);
    set_opt!("ota_install_progress", e.ota_install_progress);
    set_opt!("ota_install_ready", e.ota_install_ready.as_deref());
    set_opt!("ota_install_duration_min", e.ota_install_duration_min);
    set_opt!("ota_install_type", e.ota_install_type.as_deref());
    set_opt!("ota_install_time", e.ota_install_time);
    set_opt!(
        "ota_current_version_git_hash",
        e.ota_current_version_git_hash.as_deref()
    );
    set_opt!(
        "ota_available_version_git_hash",
        e.ota_available_version_git_hash.as_deref()
    );
    set_opt!("hv_thermal_event", e.hv_thermal_event.as_deref());
    set_opt!("twelve_volt_health", e.twelve_volt_health.as_deref());
    // Derived convenience field for the frontend software-update display.
    set_opt!(
        "software_update_status",
        e.ota_status.as_deref().or(e.ota_current_status.as_deref())
    );

    // Extended vehicle state fields
    set_opt!("charge_port_open", e.charge_port_open);
    set_opt!("charger_derate_active", e.charger_derate_active);
    set_opt!("cabin_precon_status", e.cabin_precon_status.as_deref());
    set_opt!("cabin_precon_type", e.cabin_precon_type.as_deref());
    set_opt!("pet_mode_active", e.pet_mode_active);
    set_opt!("pet_mode_temp_ok", e.pet_mode_temp_ok);
    set_opt!("defrost_active", e.defrost_active);
    set_opt!("steering_wheel_heat", e.steering_wheel_heat);
    set_opt!("seat_fl_heat", e.seat_fl_heat);
    set_opt!("seat_fr_heat", e.seat_fr_heat);
    set_opt!("seat_rl_heat", e.seat_rl_heat);
    set_opt!("seat_rr_heat", e.seat_rr_heat);
    set_opt!("seat_fl_vent", e.seat_fl_vent);
    set_opt!("seat_fr_vent", e.seat_fr_vent);
    set_opt!("tonneau_locked", e.tonneau_locked);
    set_opt!("tonneau_closed", e.tonneau_closed);
    set_opt!("side_bin_left_locked", e.side_bin_left_locked);
    set_opt!("side_bin_right_locked", e.side_bin_right_locked);
    set_opt!("side_bin_left_closed", e.side_bin_left_closed);
    set_opt!("side_bin_right_closed", e.side_bin_right_closed);
    set_opt!("window_fl_closed", e.window_fl_closed);
    set_opt!("window_fr_closed", e.window_fr_closed);
    set_opt!("window_rl_closed", e.window_rl_closed);
    set_opt!("window_rr_closed", e.window_rr_closed);
    set_opt!("window_rear_closed", e.window_rear_closed);
    set_opt!("gear_guard_locked", e.gear_guard_locked);
    set_opt!(
        "gear_guard_video_status",
        e.gear_guard_video_status.as_deref()
    );
    set_opt!("wiper_fluid_low", e.wiper_fluid_low);
    set_opt!("brake_fluid_low", e.brake_fluid_low);
    set_opt!("alarm_active", e.alarm_active);
    set_opt!("service_mode", e.service_mode);

    // Location composite — only when both coordinates are present.
    if let Some((lat, lng)) = e.latitude.zip(e.longitude) {
        data.insert("location".into(), json!({ "lat": lat, "lng": lng }));
    }
    set_opt!("location_ts", e.location_ts);

    // is_online is always emitted; it defaults to true when Rivian hasn't
    // included a cloudConnection field in this particular event.
    data.insert("is_online".into(), json!(e.is_online.unwrap_or(true)));

    if let Some(motion) = motion {
        data.insert("closure_motion".into(), json!(motion));
    }
    json!({ "type": "status", "ts": e.ts, "data": Value::Object(data) }).to_string()
}

#[cfg(test)]
mod snapshot_tests {
    use super::build_snapshot;
    use crate::models::telemetry::{ChargerState, TelemetryEvent};
    use chrono::{TimeZone, Utc};
    use serde_json::Value;
    use uuid::Uuid;

    fn event_with_partial_fields() -> TelemetryEvent {
        TelemetryEvent {
            battery_level: Some(79.0),
            battery_level_ts: Some(Utc.with_ymd_and_hms(2026, 6, 19, 12, 0, 0).unwrap()),
            battery_capacity_wh: Some(135_000.0),
            battery_limit: Some(70.0),
            battery_limit_ts: Some(Utc.with_ymd_and_hms(2026, 6, 19, 12, 1, 0).unwrap()),
            charger_state: Some(ChargerState::Disconnected),
            charger_state_ts: Some(Utc.with_ymd_and_hms(2026, 6, 19, 12, 2, 0).unwrap()),
            tire_fl_psi: Some(36.5),
            ..TelemetryEvent::empty(Uuid::new_v4(), Utc::now())
        }
    }

    #[test]
    fn build_snapshot_sends_closure_motion_only_when_it_changed() {
        let event = event_with_partial_fields();
        let unchanged: Value = serde_json::from_str(&build_snapshot(&event, None)).unwrap();
        assert!(unchanged["data"].get("closure_motion").is_none());

        let motion = crate::ingestion::closure_motion::ClosureMotionMap::from([(
            "closure_frunk_closed".to_owned(),
            crate::ingestion::closure_motion::ClosureMotion::Closing,
        )]);
        let moving: Value = serde_json::from_str(&build_snapshot(&event, Some(&motion))).unwrap();
        assert_eq!(
            moving["data"]["closure_motion"],
            serde_json::json!({ "closure_frunk_closed": "closing" })
        );

        let settled: Value = serde_json::from_str(&build_snapshot(
            &event,
            Some(&crate::ingestion::closure_motion::ClosureMotionMap::new()),
        ))
        .unwrap();
        assert_eq!(settled["data"]["closure_motion"], serde_json::json!({}));
    }

    #[test]
    fn build_snapshot_omits_absent_partial_fields_instead_of_emitting_nulls() {
        let payload: Value =
            serde_json::from_str(&build_snapshot(&event_with_partial_fields(), None)).unwrap();
        let data = payload["data"].as_object().unwrap();

        assert_eq!(data.get("battery_level").unwrap(), 79.0);
        assert_eq!(
            data.get("battery_level_ts").and_then(Value::as_str),
            Some("2026-06-19T12:00:00Z")
        );
        assert_eq!(data.get("battery_capacity_kwh").unwrap(), 135.0);
        assert_eq!(data.get("battery_limit").unwrap(), 70.0);
        assert_eq!(
            data.get("battery_limit_ts").and_then(Value::as_str),
            Some("2026-06-19T12:01:00Z")
        );
        assert_eq!(data.get("charger_state").unwrap(), "disconnected");
        assert_eq!(
            data.get("charger_state_ts").and_then(Value::as_str),
            Some("2026-06-19T12:02:00Z")
        );
        assert_eq!(data.get("tire_fl_psi").unwrap(), 36.5);
        assert_eq!(data.get("is_online").unwrap(), true);
        assert!(!data.contains_key("cabin_temp_c"));
        assert!(!data.contains_key("tire_fr_psi"));
        assert!(!data.contains_key("location"));
    }

    #[test]
    fn build_snapshot_includes_location_only_when_both_coordinates_exist() {
        let mut event = event_with_partial_fields();
        event.latitude = Some(30.25);

        let payload: Value = serde_json::from_str(&build_snapshot(&event, None)).unwrap();
        assert!(!payload["data"]
            .as_object()
            .unwrap()
            .contains_key("location"));

        event.longitude = Some(-97.75);
        let payload: Value = serde_json::from_str(&build_snapshot(&event, None)).unwrap();
        assert_eq!(payload["data"]["location"]["lat"], 30.25);
        assert_eq!(payload["data"]["location"]["lng"], -97.75);
    }
}

async fn last_battery_level_at(pool: &PgPool, vehicle_id: Uuid, at: DateTime<Utc>) -> Option<f64> {
    match sqlx::query_scalar(
        r#"SELECT battery_level
           FROM timeseries.telemetry
           WHERE vehicle_id = $1 AND ts <= $2 AND battery_level IS NOT NULL
             AND import_id IS NULL
             -- Collected rows are never below a before_native import, so
             -- the scan never walks imported history.
             AND ts >= COALESCE((SELECT max(LEAST(h.range_end, h.created_at))
                                 FROM riviamigo.history_imports h
                                 WHERE h.vehicle_id = $1 AND h.mode = 'before_native' AND h.range_end IS NOT NULL),
                                '-infinity')
           ORDER BY ts DESC
           LIMIT 1"#,
    )
    .bind(vehicle_id)
    .bind(at)
    .fetch_optional(pool)
    .await
    {
        Ok(level) => level,
        Err(error) => {
            tracing::warn!(
                vehicle_id=%vehicle_id,
                error=%error,
                "battery level lookup failed; trip state of charge is left unset"
            );
            None
        }
    }
}

/// Keep the cold limits the main feed reports. Parallax stores its own.
async fn record_cold_limits(
    pool: &PgPool,
    vehicle_id: Uuid,
    event: &TelemetryEvent,
    states: &mut StateRecorder,
) {
    for (signal, limited, at) in [
        (
            Signal::AccelLimitedCold,
            event.accel_limited_cold,
            event.accel_limited_cold_ts,
        ),
        (
            Signal::RegenLimitedCold,
            event.regen_limited_cold,
            event.regen_limited_cold_ts,
        ),
    ] {
        let Some(limited) = limited else { continue };
        let at = at.unwrap_or(event.ts).min(Utc::now());
        let known_from = match states
            .observe(pool, vehicle_id, signal, flag(limited), at)
            .await
        {
            Ok(known_from) => known_from,
            Err(error) => {
                tracing::warn!(
                    vehicle_id=%vehicle_id,
                    signal=signal.as_str(),
                    error=%error,
                    "cold limit could not be stored; it is retried when the vehicle reports it again"
                );
                continue;
            }
        };
        // Told late, after this feed was away: trips since then counted the
        // old value.
        let Some(since) = known_from.filter(|at| Utc::now() - *at >= LATE_COLD_LIMIT) else {
            continue;
        };
        // Beside the telemetry, which must not wait for a list of trips.
        let since = since.max(Utc::now() - LATE_COLD_LIMIT_MAX_AGE);
        let pool = pool.clone();
        tokio::spawn(async move {
            match trip_drive_data::settle_ended_since(&pool, vehicle_id, since, LATE_SETTLE_BUDGET)
                .await
            {
                Ok(None) => {}
                Ok(Some(rest)) => tracing::warn!(
                    vehicle_id=%vehicle_id,
                    signal=signal.as_str(),
                    rest=%rest,
                    "later trips keep an old cold limit; there were too many to settle again"
                ),
                Err(error) => tracing::warn!(
                    vehicle_id=%vehicle_id,
                    signal=signal.as_str(),
                    error=%error,
                    "trips could not be settled again after a late cold limit"
                ),
            }
        });
    }
}

async fn persist_trip(
    pool: &PgPool,
    http_client: &reqwest::Client,
    trip: &crate::ingestion::trip_detector::CompletedTripData,
    distance: f64,
) -> anyhow::Result<()> {
    let duration = (trip.ended_at - trip.started_at).num_seconds() as i32;
    let max_speed = trip
        .points
        .iter()
        .map(|p| p.speed_mph)
        .fold(0.0_f64, f64::max);
    let avg_speed = if duration > 0 {
        Some(distance / (duration as f64 / 3600.0))
    } else {
        None
    };

    // The detector only knows battery levels it saw in this process, and the
    // vehicle reports one only when it changes. After a restart, or on a short
    // trip with no change, fall back to the last persisted reading.
    let soc_start = match trip.soc_start {
        Some(soc) => Some(soc),
        None => last_battery_level_at(pool, trip.vehicle_id, trip.started_at).await,
    };
    let soc_end = match trip.soc_end {
        Some(soc) => Some(soc),
        None => last_battery_level_at(pool, trip.vehicle_id, trip.ended_at).await,
    };

    // Energy ensemble
    let (energy_wh, energy_strategy, efficiency_wh_per_mi) = match compute_trip_energy(
        soc_start,
        soc_end,
        trip.battery_capacity_wh,
        trip.range_start_mi,
        trip.range_end_mi,
        distance,
        None,
    ) {
        Some((wh, strat)) => {
            let eff = if distance > 0.0 {
                Some(wh / distance)
            } else {
                None
            };
            (Some(wh), Some(strat.to_string()), eff)
        }
        None => {
            // Fallback: use SOC-based efficiency
            let eff = match (soc_start, soc_end, trip.battery_capacity_wh) {
                (Some(s0), Some(s1), Some(cap)) if distance > 0.0 && s0 > s1 => {
                    Some(((s0 - s1) / 100.0) * cap / distance)
                }
                _ => None,
            };
            (None, None, eff)
        }
    };

    let start = trip.points.first();
    let end = trip.points.last();

    let owner_id = get_vehicle_owner_id(pool, trip.vehicle_id).await?;
    let start_match = match (owner_id, start) {
        (Some(user_id), Some(point)) => {
            resolve_trip_location(pool, http_client, user_id, point.lat, point.lng).await?
        }
        _ => MatchedLocation::none(),
    };
    let end_match = match (owner_id, end) {
        (Some(user_id), Some(point)) => {
            resolve_trip_location(pool, http_client, user_id, point.lat, point.lng).await?
        }
        _ => MatchedLocation::none(),
    };

    let route_points = trip
        .points
        .iter()
        .map(|point| (point.lat, point.lng))
        .collect::<Vec<_>>();
    let route_preview = serde_json::to_value(build_route_preview(&route_points))?;

    sqlx::query(
        r#"INSERT INTO riviamigo.trips
           (id, vehicle_id, started_at, ended_at,
            start_lat, start_lng, end_lat, end_lng,
            distance_miles, duration_seconds,
            soc_start, soc_end,
            efficiency_wh_per_mile, max_speed_mph, avg_speed_mph, drive_mode,
            start_odometer_mi, end_odometer_mi,
            start_position_ts, end_position_ts,
            start_geofence_id, end_geofence_id,
            start_address_id, end_address_id,
            range_start_mi, range_end_mi,
            power_max_kw, power_min_kw,
            elevation_gain_m, elevation_loss_m,
            inside_temp_avg_c, outside_temp_c, regen_wh, energy_wh, energy_strategy,
            route_preview, route_preview_version)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,1)"#,
    )
        .bind(trip.trip_id)
        .bind(trip.vehicle_id)
        .bind(trip.started_at)
        .bind(trip.ended_at)
        .bind(start.map(|p| p.lat))
        .bind(start.map(|p| p.lng))
        .bind(end.map(|p| p.lat))
        .bind(end.map(|p| p.lng))
        .bind(distance)
        .bind(duration)
        .bind(soc_start)
        .bind(soc_end)
        .bind(efficiency_wh_per_mi)
        .bind(max_speed)
        .bind(avg_speed)
        .bind(trip.dominant_drive_mode.as_deref())
        .bind(trip.start_odometer_mi)
        .bind(trip.end_odometer_mi)
        .bind(start.map(|p| p.ts))
        .bind(end.map(|p| p.ts))
        .bind(start_match.geofence_id)
        .bind(end_match.geofence_id)
        .bind(start_match.address_id)
        .bind(end_match.address_id)
        .bind(trip.range_start_mi)
        .bind(trip.range_end_mi)
        .bind(trip.power_max_kw)
        .bind(trip.power_min_kw)
        .bind(trip.elevation_gain_m)
        .bind(trip.elevation_loss_m)
        .bind(trip.inside_temp_avg_c)
        .bind(Option::<f64>::None)
        .bind(trip.regen_wh)
        .bind(energy_wh)
        .bind(energy_strategy.as_deref())
        .bind(route_preview)
        .execute(pool)
        .await?;

    weather_enrichment::enqueue(pool, trip.trip_id).await?;
    if let Some(user_id) = owner_id {
        sqlx::query(
            r#"INSERT INTO riviamigo.trip_user_annotations
               (trip_id, user_id, start_geofence_id, end_geofence_id, start_address_id, end_address_id, matched_at)
               VALUES ($1, $2, $3, $4, $5, $6, now())
               ON CONFLICT (trip_id, user_id) DO UPDATE
               SET start_geofence_id = EXCLUDED.start_geofence_id,
                   end_geofence_id = EXCLUDED.end_geofence_id,
                   start_address_id = EXCLUDED.start_address_id,
                   end_address_id = EXCLUDED.end_address_id,
                   matched_at = now(),
                   updated_at = now()"#,
        )
        .bind(trip.trip_id)
        .bind(user_id)
        .bind(start_match.geofence_id)
        .bind(end_match.geofence_id)
        .bind(start_match.address_id)
        .bind(end_match.address_id)
        .execute(pool)
        .await?;
    }

    // Last and bounded: the trip is saved either way, and without this it
    // only lacks the extras.
    match tokio::time::timeout(
        TRIP_SETTLE_TIMEOUT,
        trip_drive_data::settle(pool, trip.trip_id),
    )
    .await
    {
        Ok(Ok(())) => {}
        Ok(Err(error)) => tracing::warn!(
            vehicle_id=%trip.vehicle_id,
            trip_id=%trip.trip_id,
            error=%error,
            "trip drive data could not be worked out"
        ),
        Err(_) => tracing::warn!(
            vehicle_id=%trip.vehicle_id,
            trip_id=%trip.trip_id,
            "trip drive data took too long and was skipped"
        ),
    }

    Ok(())
}

/// Where a completed session happened. Charging frames rarely carry GPS, so
/// when the detector never saw a fix, use the row's stored location and then
/// the vehicle's nearest telemetry fix, so the saved place and address can
/// still be matched.
async fn charge_session_coordinates(
    pool: &PgPool,
    session: &crate::ingestion::charge_detector::CompletedChargeSession,
) -> (Option<f64>, Option<f64>) {
    if let (Some(lat), Some(lng)) = (session.location_lat, session.location_lng) {
        return (Some(lat), Some(lng));
    }

    let stored = sqlx::query_as::<_, (Option<f64>, Option<f64>)>(
        "SELECT location_lat, location_lng FROM riviamigo.charge_sessions WHERE id = $1",
    )
    .bind(session.session_id)
    .fetch_optional(pool)
    .await;
    match stored {
        Ok(Some((Some(lat), Some(lng)))) => return (Some(lat), Some(lng)),
        Ok(_) => {}
        Err(error) => {
            tracing::warn!(session_id=%session.session_id, error=%error, "stored charge location lookup failed; trying the nearest telemetry fix");
        }
    }

    match crate::services::trip_enrichment::nearest_telemetry_fix(
        pool,
        session.vehicle_id,
        session.started_at,
        crate::services::trip_enrichment::parked_fix_floor(session.started_at),
    )
    .await
    {
        Ok(Some((lat, lng))) => (Some(lat), Some(lng)),
        Ok(None) => (None, None),
        Err(error) => {
            tracing::warn!(session_id=%session.session_id, error=%error, "nearest telemetry fix lookup failed; charge location is left unset");
            (None, None)
        }
    }
}

async fn persist_charge_session(
    pool: &PgPool,
    session: &crate::ingestion::charge_detector::CompletedChargeSession,
) -> anyhow::Result<()> {
    let duration_minutes = ((session.ended_at - session.started_at).num_seconds() / 60) as i32;
    let http_client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .unwrap_or_else(|error| {
            tracing::warn!(
                session_id=%session.session_id,
                error=%error,
                "http client build failed; using a client without the request timeout"
            );
            reqwest::Client::default()
        });
    let owner_id = get_vehicle_owner_id(pool, session.vehicle_id).await?;
    let (location_lat, location_lng) = charge_session_coordinates(pool, session).await;
    let location_match = match (owner_id, location_lat, location_lng) {
        (Some(user_id), Some(lat), Some(lon)) => {
            resolve_trip_location(pool, &http_client, user_id, lat, lon).await?
        }
        _ => MatchedLocation::none(),
    };
    let energy_added_kwh = session.energy_added_wh.map(|wh| wh / 1000.0);

    sqlx::query(concat!(
        r#"INSERT INTO riviamigo.charge_sessions
           (id, vehicle_id, started_at, ended_at,
            location_lat, location_lng, source_location_lat, source_location_lng,
            is_home,
            soc_start, soc_end, charge_limit, duration_minutes,
            kwh_added, max_charge_rate_kw, cost_usd,
            energy_added_wh, energy_used_wh,
            avg_charge_rate_kw, peak_voltage,
            geofence_id, address_id, cost_profile_id, cost_method,
            charger_type, source, data_confidence)
              VALUES ($1,$2,$3,$4,$5,$6,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,'telemetry','telemetry')
              ON CONFLICT (id) DO UPDATE SET
                  started_at = LEAST(charge_sessions.started_at, EXCLUDED.started_at),
                  ended_at = EXCLUDED.ended_at,
                  location_lat = COALESCE(EXCLUDED.location_lat, charge_sessions.location_lat),
                  location_lng = COALESCE(EXCLUDED.location_lng, charge_sessions.location_lng),
                  source_location_lat = COALESCE(EXCLUDED.source_location_lat, charge_sessions.source_location_lat),
                  source_location_lng = COALESCE(EXCLUDED.source_location_lng, charge_sessions.source_location_lng),
                  is_home = COALESCE(EXCLUDED.is_home, charge_sessions.is_home),
                  soc_start = COALESCE(charge_sessions.soc_start, EXCLUDED.soc_start),
                  soc_end = EXCLUDED.soc_end,
                  charge_limit = COALESCE(EXCLUDED.charge_limit, charge_sessions.charge_limit),
                  duration_minutes = EXCLUDED.duration_minutes,
                  -- A Rivian figure (settled delivered energy or the live
                  -- total) is never replaced by the state-of-charge estimate.
                  kwh_added = CASE
                      WHEN charge_sessions.delivered_energy_source IS NOT NULL
                        OR charge_sessions.live_total_charged_kwh IS NOT NULL
                      THEN COALESCE(charge_sessions.kwh_added, EXCLUDED.kwh_added)
                      ELSE COALESCE(EXCLUDED.kwh_added, charge_sessions.kwh_added)
                  END,
                  max_charge_rate_kw = COALESCE(EXCLUDED.max_charge_rate_kw, charge_sessions.max_charge_rate_kw),
                  energy_added_wh = COALESCE(EXCLUDED.energy_added_wh, charge_sessions.energy_added_wh),
                  energy_used_wh = COALESCE(EXCLUDED.energy_used_wh, charge_sessions.energy_used_wh),
                  avg_charge_rate_kw = COALESCE(EXCLUDED.avg_charge_rate_kw, charge_sessions.avg_charge_rate_kw),
                  peak_voltage = COALESCE(EXCLUDED.peak_voltage, charge_sessions.peak_voltage),
                  geofence_id = COALESCE(EXCLUDED.geofence_id, charge_sessions.geofence_id),
                  address_id = COALESCE(EXCLUDED.address_id, charge_sessions.address_id),
                  charger_type = COALESCE("#,
        crate::evse_charger_type_sql!("charge_sessions.parallax_charger_status"),
        r#", EXCLUDED.charger_type, charge_sessions.charger_type),
                  source = COALESCE(charge_sessions.source, EXCLUDED.source),
                  data_confidence = COALESCE(charge_sessions.data_confidence, EXCLUDED.data_confidence)"#,
        ),
    )
    .bind(session.session_id)
    .bind(session.vehicle_id)
    .bind(session.started_at)
    .bind(session.ended_at)
    .bind(location_lat)
    .bind(location_lng)
    .bind(location_match.is_home)
    .bind(session.soc_start)
    .bind(session.soc_end)
    .bind(session.charge_limit)
    .bind(duration_minutes)
    .bind(energy_added_kwh)
    .bind(session.peak_charge_kw)
    .bind(Option::<f64>::None)
    .bind(session.energy_added_wh)
    .bind(session.energy_used_wh)
    .bind(session.avg_charge_rate_kw)
    .bind(session.peak_charge_kw)
    .bind(location_match.geofence_id)
    .bind(location_match.address_id)
    .bind(Option::<Uuid>::None)
    .bind(Option::<&str>::None)
    .bind(session.charger_type.as_deref())
    .execute(pool)
    .await?;

    if let Some(user_id) = owner_id {
        sqlx::query(
            r#"INSERT INTO riviamigo.charge_session_user_annotations
               (charge_session_id, user_id, geofence_id, address_id, is_home, computed_at)
               VALUES ($1, $2, $3, $4, $5, now())
               ON CONFLICT (charge_session_id, user_id) DO UPDATE
               SET geofence_id = EXCLUDED.geofence_id,
                   address_id = EXCLUDED.address_id,
                   is_home = EXCLUDED.is_home,
                   computed_at = now(),
                   updated_at = now()"#,
        )
        .bind(session.session_id)
        .bind(user_id)
        .bind(location_match.geofence_id)
        .bind(location_match.address_id)
        .bind(location_match.is_home)
        .execute(pool)
        .await?;
    }

    // The detector's window runs from the first to the last charging status;
    // trim it to when power actually flowed, then price it.
    crate::services::charge_window::trim_and_price_session(pool, session.session_id).await?;
    // Rivian's final breakdown reading can arrive after the session closes;
    // read the session's energy again once it has had time to.
    let late_pool = pool.clone();
    let session_id = session.session_id;
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(20 * 60)).await;
        crate::services::charge_energy::settle_and_reprice(&late_pool, session_id).await;
    });
    Ok(())
}

#[allow(dead_code)]
async fn match_point(
    pool: &PgPool,
    user_id: Uuid,
    lat: f64,
    lon: f64,
) -> anyhow::Result<MatchedLocation> {
    let matched = match_geofence(pool, user_id, lat, lon).await?;

    Ok(match matched {
        Some(geofence) => MatchedLocation {
            geofence_id: Some(geofence.id),
            address_id: geofence.address_id,
            is_home: Some(geofence.is_home),
        },
        None => {
            // No named geofence — reverse-geocode so trips get road/city labels.
            let address_id = reverse_geocode_and_store(pool, lat, lon).await;
            MatchedLocation {
                geofence_id: None,
                address_id,
                is_home: None,
            }
        }
    })
}

/// Call Nominatim reverse geocoding, store the result in `riviamigo.addresses`,
/// and return the row's UUID.  Returns `None` on any network / DB error so
/// callers can degrade gracefully.
#[allow(dead_code)]
async fn reverse_geocode_and_store(pool: &PgPool, lat: f64, lon: f64) -> Option<Uuid> {
    let slot = crate::services::nominatim::acquire_slot(
        crate::services::nominatim::NominatimLane::BackgroundReverseGeocode,
    )
    .await;

    // ── HTTP request ──────────────────────────────────────────────────────
    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            tracing::warn!(error=%e, provider="nominatim", "reverse geocode client build failed");
            return None;
        }
    };

    let lat_s = lat.to_string();
    let lon_s = lon.to_string();
    let resp = match client
        .get("https://nominatim.openstreetmap.org/reverse")
        .header(
            reqwest::header::USER_AGENT,
            "riviamigo-api/0.1 (contact: support@riviamigo.com)",
        )
        .query(&[
            ("format", "jsonv2"),
            ("addressdetails", "1"),
            ("lat", lat_s.as_str()),
            ("lon", lon_s.as_str()),
        ])
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            crate::services::nominatim::report_outcome(None, None).await;
            tracing::warn!(error=%e, provider="nominatim", "reverse geocode request failed");
            return None;
        }
    };

    let status = resp.status();
    let retry_after = crate::services::nominatim::retry_after_from_headers(resp.headers());
    crate::services::nominatim::report_outcome(Some(status.as_u16()), retry_after).await;

    if !status.is_success() {
        tracing::warn!(
            status=%status,
            provider="nominatim",
            lane=?slot.lane,
            queued_ms=slot.queued_ms,
            gate_wait_ms=slot.gate_wait_ms,
            scheduled_interval_ms=slot.effective_interval_ms,
            retry_seconds = retry_after.map(|duration| duration.as_secs()),
            "reverse geocode upstream returned an error"
        );
        return None;
    }

    let raw: serde_json::Value = match resp.json().await {
        Ok(v) => v,
        Err(e) => {
            tracing::warn!(error=%e, provider="nominatim", "reverse geocode response decode failed");
            return None;
        }
    };

    // ── parse ─────────────────────────────────────────────────────────────
    let Some(display_name) = raw
        .get("display_name")
        .and_then(|value| value.as_str())
        .map(str::to_string)
    else {
        tracing::debug!(
            provider = "nominatim",
            reason = "no_display_name",
            "reverse geocode returned no result"
        );
        return None;
    };
    let osm_id = raw.get("osm_id").and_then(|v| v.as_i64());
    let addr = raw.get("address").and_then(|v| v.as_object());

    let road: Option<String> = addr
        .and_then(|a| {
            a.get("road")
                .or_else(|| a.get("pedestrian"))
                .or_else(|| a.get("footway"))
        })
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let city: Option<String> = addr
        .and_then(|a| {
            a.get("city")
                .or_else(|| a.get("town"))
                .or_else(|| a.get("village"))
        })
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let state: Option<String> = addr
        .and_then(|a| a.get("state"))
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let postcode: Option<String> = addr
        .and_then(|a| a.get("postcode"))
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let country: Option<String> = addr
        .and_then(|a| a.get("country"))
        .and_then(|v| v.as_str())
        .map(str::to_string);

    // ── persist ───────────────────────────────────────────────────────────
    let result: Result<Uuid, sqlx::Error> = if let Some(oid) = osm_id {
        sqlx::query_scalar(
            r#"INSERT INTO riviamigo.addresses
               (display_name, osm_id, latitude, longitude, road, city, state, postcode, country, raw)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
               ON CONFLICT (osm_id) DO UPDATE SET
                 display_name = EXCLUDED.display_name,
                 road = EXCLUDED.road,
                 city = EXCLUDED.city,
                 state = EXCLUDED.state,
                 postcode = EXCLUDED.postcode,
                 country = EXCLUDED.country,
                 raw = EXCLUDED.raw
               RETURNING id"#,
        )
        .bind(display_name)
        .bind(oid)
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
        Ok(id) => Some(id),
        Err(e) => {
            tracing::warn!(error=%e, provider="nominatim", "reverse geocode address write failed; the location is saved without an address");
            None
        }
    }
}

/// Which lifecycle signals an inbound frame may drive.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct LifecycleUpdates {
    state_period: bool,
    power_state: bool,
    charging: bool,
}

/// Both sources send partial frames, so a frame only drives a lifecycle
/// signal when it carries the data that signal is based on. A legacy update
/// with only a door or window change used to be read as an Unknown state
/// (splitting the state timeline into seconds-long periods) and as "not
/// charging" (dropping the poll loop out of its live-session cadence).
///
/// Parallax power also has no Charging value (only Sleep/Unknown/Ready/Go).
/// While a canonical charge session is open, a Parallax frame without
/// charger state must not close the Charging period or change the poll
/// cadence.
fn lifecycle_updates(
    event: &TelemetryEvent,
    is_parallax: bool,
    charge_active: bool,
) -> LifecycleUpdates {
    if is_parallax && charge_active && event.charger_state.is_none() {
        return LifecycleUpdates {
            state_period: false,
            power_state: false,
            charging: false,
        };
    }
    let has_power = event.power_state.is_some();
    let has_charge = event.charger_state.is_some() || event.charger_status.is_some();
    LifecycleUpdates {
        // Unknown is only a real state when the vehicle reported a power value
        // we do not recognize; otherwise it means the frame said nothing.
        state_period: has_power || infer_vehicle_state(event) != VehicleState::Unknown,
        power_state: has_power,
        charging: has_power || has_charge,
    }
}

/// Infer a coarse VehicleState from the latest telemetry event.
fn infer_vehicle_state(e: &TelemetryEvent) -> VehicleState {
    infer_vehicle_state_values(
        e.power_state.as_ref(),
        e.charger_state.as_ref(),
        e.ota_status.as_deref(),
        e.ota_current_status.as_deref(),
        e.is_online,
    )
}

fn infer_vehicle_state_values(
    power_state: Option<&PowerState>,
    charger_state: Option<&ChargerState>,
    ota_status: Option<&str>,
    ota_current_status: Option<&str>,
    is_online: Option<bool>,
) -> VehicleState {
    if matches!(charger_state, Some(ChargerState::Charging)) {
        return VehicleState::Charging;
    }
    // Rivian sends TitleCase statuses ("Installing"); compare without case.
    let installing =
        |status: Option<&str>| status.is_some_and(|s| s.eq_ignore_ascii_case("installing"));
    if installing(ota_status) || installing(ota_current_status) {
        return VehicleState::Updating;
    }
    match power_state {
        Some(PowerState::Drive | PowerState::Go) => VehicleState::Drive,
        Some(PowerState::Sleep) => VehicleState::Sleep,
        Some(PowerState::Charging) => VehicleState::Charging,
        Some(PowerState::Ready) => {
            if is_online == Some(false) {
                VehicleState::Offline
            } else {
                VehicleState::Ready
            }
        }
        Some(PowerState::Standby) if is_online != Some(false) => VehicleState::Standby,
        _ => {
            if is_online == Some(false) {
                VehicleState::Offline
            } else {
                VehicleState::Unknown
            }
        }
    }
}

async fn load_open_state_period(
    pool: &PgPool,
    vehicle_id: Uuid,
) -> anyhow::Result<Option<ActiveStatePeriod>> {
    let row = sqlx::query_as::<_, ActiveStatePeriodRow>(
        r#"SELECT id, state, started_at
           FROM riviamigo.vehicle_state_periods
           WHERE vehicle_id = $1 AND ended_at IS NULL
           ORDER BY started_at DESC
           LIMIT 1"#,
    )
    .bind(vehicle_id)
    .fetch_optional(pool)
    .await?;
    row.map(|row| {
        Ok(ActiveStatePeriod {
            id: row.id,
            state: row.state.parse().map_err(anyhow::Error::msg)?,
            started_at: row.started_at,
        })
    })
    .transpose()
}

async fn transition_state_period(
    pool: &PgPool,
    vehicle_id: Uuid,
    cached: Option<ActiveStatePeriod>,
    next_state: VehicleState,
    observed_at: DateTime<Utc>,
) -> anyhow::Result<Option<ActiveStatePeriod>> {
    let mut transaction = pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))")
        .bind("riviamigo-state-period")
        .bind(vehicle_id.to_string())
        .execute(&mut *transaction)
        .await?;

    let current = sqlx::query_as::<_, ActiveStatePeriodRow>(
        r#"SELECT id, state, started_at
           FROM riviamigo.vehicle_state_periods
           WHERE vehicle_id = $1 AND ended_at IS NULL
           ORDER BY started_at DESC
           LIMIT 1"#,
    )
    .bind(vehicle_id)
    .fetch_optional(&mut *transaction)
    .await?
    .map(|row| -> anyhow::Result<_> {
        Ok(ActiveStatePeriod {
            id: row.id,
            state: row.state.parse().map_err(anyhow::Error::msg)?,
            started_at: row.started_at,
        })
    })
    .transpose()?;

    if current
        .as_ref()
        .is_some_and(|period| period.state == next_state)
    {
        transaction.commit().await?;
        return Ok(current);
    }
    if current
        .as_ref()
        .is_some_and(|period| observed_at < period.started_at)
    {
        tracing::debug!(vehicle_id=%vehicle_id, observed_at=%observed_at, active_started_at=%current.as_ref().expect("checked").started_at, "ignoring out-of-order state-period event");
        transaction.commit().await?;
        return Ok(current.or(cached));
    }

    if let Some(period) = current {
        sqlx::query(
            "UPDATE riviamigo.vehicle_state_periods SET ended_at = $1 WHERE id = $2 AND ended_at IS NULL",
        )
        .bind(observed_at)
        .bind(period.id)
        .execute(&mut *transaction)
        .await?;
    }

    let inserted = sqlx::query_as::<_, ActiveStatePeriodRow>(
        r#"INSERT INTO riviamigo.vehicle_state_periods (vehicle_id, state, started_at)
           VALUES ($1, $2, $3)
           ON CONFLICT (vehicle_id) WHERE ended_at IS NULL DO NOTHING
           RETURNING id, state, started_at"#,
    )
    .bind(vehicle_id)
    .bind(next_state.to_string())
    .bind(observed_at)
    .fetch_optional(&mut *transaction)
    .await?;
    transaction.commit().await?;

    if let Some(row) = inserted {
        return Ok(Some(ActiveStatePeriod {
            id: row.id,
            state: row.state.parse().map_err(anyhow::Error::msg)?,
            started_at: row.started_at,
        }));
    }

    tracing::warn!(vehicle_id=%vehicle_id, "state-period insert conflicted; reloading durable open period");
    load_open_state_period(pool, vehicle_id).await
}

async fn reconcile_state_period_tail(
    pool: &PgPool,
    vehicle_id: Uuid,
    cached: Option<ActiveStatePeriod>,
) -> anyhow::Result<Option<ActiveStatePeriod>> {
    let since = Utc::now() - Duration::hours(STATE_PERIOD_RECONCILE_LOOKBACK_HOURS);
    let latest = sqlx::query_as::<_, StateTailRow>(
        // Only rows that say something about the vehicle state; a partial row
        // (a door or tire update) would otherwise read as Unknown.
        r#"SELECT ts, power_state, charger_state, ota_status, ota_current_status, is_online
           FROM timeseries.telemetry
           WHERE vehicle_id = $1 AND ts >= $2 AND import_id IS NULL
             AND (power_state IS NOT NULL OR charger_state IS NOT NULL OR is_online IS NOT NULL
                  OR ota_status IS NOT NULL OR ota_current_status IS NOT NULL)
           ORDER BY ts DESC
           LIMIT 1"#,
    )
    .bind(vehicle_id)
    .bind(since)
    .fetch_optional(pool)
    .await?;

    let Some(latest) = latest else {
        return load_open_state_period(pool, vehicle_id).await;
    };
    let power_state = latest
        .power_state
        .as_deref()
        .and_then(|value| value.parse().ok());
    let charger_state = latest
        .charger_state
        .as_deref()
        .and_then(|value| value.parse().ok());
    let state = infer_vehicle_state_values(
        power_state.as_ref(),
        charger_state.as_ref(),
        latest.ota_status.as_deref(),
        latest.ota_current_status.as_deref(),
        latest.is_online,
    );
    // Same rule as live frames: Unknown counts only when the vehicle
    // reported it.
    if state == VehicleState::Unknown && power_state.is_none() {
        return load_open_state_period(pool, vehicle_id).await;
    }
    transition_state_period(pool, vehicle_id, cached, state, latest.ts).await
}

/// The open software history entry: the version installed now and, when
/// Rivian reported it, the build's git hash.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenSoftwareVersion {
    pub version: String,
    pub git_hash: Option<String>,
}

/// What a reported version and git hash do to the software history.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SoftwareVersionAction {
    /// Nothing new.
    Keep,
    /// The open entry's hash was unknown; record it on that entry.
    FillHash(String),
    /// Close the open entry, if any, and open this one.
    Open(OpenSoftwareVersion),
}

/// A new entry opens when the version changes, or when the version is the
/// same but both the open entry's hash and the reported hash are known and
/// differ (a re-shipped build). A known hash for an open entry without one
/// fills it in.
///
/// A hash counts only beside a version in the same frame. Rivian sends a null
/// for every unchanged field, so a hash alone cannot say which version it
/// belongs to: it may be a new build arriving ahead of its version. Every
/// (re)subscribe sends a full snapshot, which records the hash with its
/// version.
pub fn software_version_action(
    open: Option<&OpenSoftwareVersion>,
    reported_version: Option<&str>,
    reported_hash: Option<&str>,
) -> SoftwareVersionAction {
    let Some(version) = reported_version else {
        return SoftwareVersionAction::Keep;
    };
    let opened = || {
        SoftwareVersionAction::Open(OpenSoftwareVersion {
            version: version.to_string(),
            git_hash: reported_hash.map(str::to_string),
        })
    };
    let Some(open) = open.filter(|open| open.version == version) else {
        return opened();
    };
    match (open.git_hash.as_deref(), reported_hash) {
        (None, Some(hash)) => SoftwareVersionAction::FillHash(hash.to_string()),
        (Some(known), Some(hash)) if known != hash => opened(),
        _ => SoftwareVersionAction::Keep,
    }
}

/// Apply a reported version and git hash to the vehicle's software history
/// and return the open entry afterwards. The open entry is read and changed
/// in one transaction so two writers cannot both open one. Returns `None`
/// after a database error, which is logged.
pub(crate) async fn record_software_version(
    pool: &PgPool,
    vehicle_id: Uuid,
    reported_version: Option<&str>,
    reported_hash: Option<&str>,
    at: chrono::DateTime<Utc>,
) -> Option<OpenSoftwareVersion> {
    match apply_software_version(pool, vehicle_id, reported_version, reported_hash, at).await {
        Ok(open) => open,
        Err(error) => {
            tracing::error!(
                vehicle_id=%vehicle_id,
                error=%error,
                "software version history update failed"
            );
            None
        }
    }
}

async fn apply_software_version(
    pool: &PgPool,
    vehicle_id: Uuid,
    reported_version: Option<&str>,
    reported_hash: Option<&str>,
    at: chrono::DateTime<Utc>,
) -> anyhow::Result<Option<OpenSoftwareVersion>> {
    let mut tx = pool.begin().await?;
    let open = sqlx::query_as::<_, (String, Option<String>)>(
        r#"SELECT version, git_hash
           FROM riviamigo.software_versions
           WHERE vehicle_id = $1 AND observed_until IS NULL
           ORDER BY installed_at DESC
           LIMIT 1
           FOR UPDATE"#,
    )
    .bind(vehicle_id)
    .fetch_optional(&mut *tx)
    .await?
    .map(|(version, git_hash)| OpenSoftwareVersion { version, git_hash });

    let result = match software_version_action(open.as_ref(), reported_version, reported_hash) {
        SoftwareVersionAction::Keep => open,
        SoftwareVersionAction::FillHash(hash) => {
            sqlx::query(
                r#"UPDATE riviamigo.software_versions
                   SET git_hash = $2
                   WHERE vehicle_id = $1 AND observed_until IS NULL"#,
            )
            .bind(vehicle_id)
            .bind(&hash)
            .execute(&mut *tx)
            .await?;
            tracing::debug!(vehicle_id=%vehicle_id, "software version git hash recorded");
            open.map(|open| OpenSoftwareVersion {
                git_hash: Some(hash),
                ..open
            })
        }
        SoftwareVersionAction::Open(next) => {
            if open.is_some() {
                sqlx::query(
                    r#"UPDATE riviamigo.software_versions
                       SET observed_until = $1
                       WHERE vehicle_id = $2 AND observed_until IS NULL"#,
                )
                .bind(at)
                .bind(vehicle_id)
                .execute(&mut *tx)
                .await?;
            }
            sqlx::query(
                r#"INSERT INTO riviamigo.software_versions
                   (vehicle_id, version, git_hash, installed_at)
                   VALUES ($1, $2, $3, $4)"#,
            )
            .bind(vehicle_id)
            .bind(&next.version)
            .bind(&next.git_hash)
            .bind(at)
            .execute(&mut *tx)
            .await?;
            tracing::debug!(vehicle_id=%vehicle_id, version=%next.version, "software version recorded");
            Some(next)
        }
    };
    tx.commit().await?;
    Ok(result)
}

async fn upsert_health(
    pool: &PgPool,
    vehicle_id: Uuid,
    online: bool,
    health: &str,
    msg: &str,
    auth_state: Option<&str>,
    auth_reason_code: Option<&str>,
) {
    if let Err(error) = sqlx::query(
        r#"INSERT INTO riviamigo.vehicle_runtime_state
           (vehicle_id, is_online, worker_health, worker_health_msg, auth_state, auth_reason_code, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,now())
           ON CONFLICT (vehicle_id) DO UPDATE
           SET is_online=$2,
               worker_health=$3,
               worker_health_msg=$4,
               auth_state=CASE
                   WHEN riviamigo.vehicle_runtime_state.auth_state = 'needs_reauth'
                        AND $5 = 'authorized'
                     THEN riviamigo.vehicle_runtime_state.auth_state
                   ELSE COALESCE($5, riviamigo.vehicle_runtime_state.auth_state)
               END,
               auth_reason_code=CASE
                   WHEN riviamigo.vehicle_runtime_state.auth_state = 'needs_reauth'
                        AND $5 = 'authorized'
                     THEN riviamigo.vehicle_runtime_state.auth_reason_code
                   WHEN $5 IS NULL AND $6 IS NULL THEN riviamigo.vehicle_runtime_state.auth_reason_code
                   ELSE $6
               END,
               updated_at=now()"#,
    )
    .bind(vehicle_id)
    .bind(online)
    .bind(health)
    .bind(msg)
    .bind(auth_state)
    .bind(auth_reason_code)
    .execute(pool)
    .await
    {
        tracing::warn!(vehicle_id=%vehicle_id, error=%error, worker_health=health, "runtime health write failed");
    }
}

async fn upsert_seen(
    pool: &PgPool,
    vehicle_id: Uuid,
    online: bool,
    ts: DateTime<Utc>,
    received_at: DateTime<Utc>,
    kind: SeenKind,
) {
    let (payload_at, heartbeat_at, payload_received_at, heartbeat_received_at) = match kind {
        SeenKind::Payload => (Some(ts), None, Some(received_at), None),
        SeenKind::Heartbeat => (None, Some(ts), None, Some(received_at)),
    };
    if let Err(error) = sqlx::query(
        r#"INSERT INTO riviamigo.vehicle_runtime_state
           (vehicle_id, is_online, last_event_at, last_seen_at, last_payload_at, last_heartbeat_at,
            last_ws_received_at, last_ws_payload_received_at, last_ws_heartbeat_received_at, updated_at)
           VALUES ($1,$2,$3,$3,$4,$5,$6,$7,$8,now())
           ON CONFLICT (vehicle_id) DO UPDATE
           SET is_online=$2,
               last_event_at=$3,
               last_seen_at=$3,
               last_payload_at=COALESCE($4, riviamigo.vehicle_runtime_state.last_payload_at),
               last_heartbeat_at=COALESCE($5, riviamigo.vehicle_runtime_state.last_heartbeat_at),
               last_ws_received_at=$6,
               last_ws_payload_received_at=COALESCE($7, riviamigo.vehicle_runtime_state.last_ws_payload_received_at),
               last_ws_heartbeat_received_at=COALESCE($8, riviamigo.vehicle_runtime_state.last_ws_heartbeat_received_at),
               updated_at=now()"#,
    )
    .bind(vehicle_id)
    .bind(online)
    .bind(ts)
    .bind(payload_at)
    .bind(heartbeat_at)
    .bind(received_at)
    .bind(payload_received_at)
    .bind(heartbeat_received_at)
    .execute(pool)
    .await
    {
        // Runs on every frame, so it is trace only; the telemetry write latch
        // reports a database outage once.
        tracing::trace!(vehicle_id=%vehicle_id, error=%error, "runtime seen-state write failed");
    }
}

async fn mark_persisted(pool: &PgPool, vehicle_id: Uuid, ts: DateTime<Utc>) {
    if let Err(error) = sqlx::query(
        r#"INSERT INTO riviamigo.vehicle_runtime_state
           (vehicle_id, last_persisted_at, updated_at)
           VALUES ($1,$2,now())
           ON CONFLICT (vehicle_id) DO UPDATE
           SET last_persisted_at=$2, updated_at=now()"#,
    )
    .bind(vehicle_id)
    .bind(ts)
    .execute(pool)
    .await
    {
        // Runs on every persisted frame, so it is trace only; the telemetry
        // write latch reports a database outage once.
        tracing::trace!(vehicle_id=%vehicle_id, error=%error, "persisted-at write failed");
    }
}

#[cfg(test)]
mod live_session_tests {
    use super::should_clear_live_session;
    use crate::ingestion::parser::parse_charging_session_message;

    #[test]
    fn only_explicit_root_null_clears_live_snapshot() {
        let explicit_null = parse_charging_session_message(
            r#"{"type":"next","payload":{"data":{"chargingSession":null}}}"#,
        )
        .unwrap()
        .unwrap();
        let empty_partial = parse_charging_session_message(
            r#"{"type":"next","payload":{"data":{"chargingSession":{"liveData":null,"chartData":[]}}}}"#,
        )
        .unwrap()
        .unwrap();

        assert!(should_clear_live_session(&explicit_null));
        assert!(!should_clear_live_session(&empty_partial));
    }
}

#[cfg(test)]
mod stewardship_tests {
    use super::*;
    use chrono::Duration;

    fn event(vehicle_id: Uuid, offset_seconds: i64) -> TelemetryEvent {
        blank_event(vehicle_id, Utc::now() + Duration::seconds(offset_seconds))
    }

    fn cabin_sample(id: Uuid, ts: DateTime<Utc>, celsius: f64) -> TelemetryEvent {
        let mut cabin = blank_event(id, ts);
        cabin.cabin_temp_c = Some(celsius);
        cabin
    }

    const DUPLICATE: PersistenceDecision =
        PersistenceDecision::Suppress(SuppressionReason::Duplicate);

    #[test]
    fn newer_parallax_cabin_samples_are_kept_while_driving_and_charging() {
        let id = Uuid::nil();
        for activity in [PowerState::Go, PowerState::Charging, PowerState::Ready] {
            let mut gate = TelemetryPersistenceGate::new(id);
            let mut baseline = event(id, 0);
            baseline.power_state = Some(activity);
            baseline.speed_mph = Some(10.0);
            baseline.battery_level = Some(50.0);
            assert_eq!(
                gate.decide_frame(&baseline, false),
                PersistenceDecision::Persist
            );

            // Unchanged, then a change far below the parked threshold.
            for (seconds, celsius) in [(1, 20.0), (2, 20.0), (3, 20.25)] {
                let cabin = cabin_sample(id, baseline.ts + Duration::seconds(seconds), celsius);
                // A failed write records nothing, so a retry is still taken.
                for _ in 0..2 {
                    assert_eq!(
                        gate.decide_frame(&cabin, true),
                        PersistenceDecision::Persist
                    );
                }
                gate.cabin_stored(&cabin);
                assert_eq!(gate.decide_frame(&cabin, true), DUPLICATE);
            }
            let older = cabin_sample(id, baseline.ts, 30.0);
            assert_eq!(gate.decide_frame(&older, true), DUPLICATE);

            // The movement and charging baseline did not move.
            assert_eq!(gate.last_persisted_at, Some(baseline.ts));
            assert_eq!(gate.latest.as_ref().unwrap().cabin_temp_c, None);
        }
    }

    #[test]
    fn a_cabin_sample_does_not_delay_the_next_driving_row() {
        let id = Uuid::nil();
        let mut gate = TelemetryPersistenceGate::new(id);
        let mut drive = event(id, 0);
        drive.power_state = Some(PowerState::Go);
        drive.battery_level = Some(50.0);
        gate.decide_frame(&drive, false);

        let cabin = cabin_sample(id, drive.ts + Duration::seconds(4), 20.0);
        assert_eq!(
            gate.decide_frame(&cabin, true),
            PersistenceDecision::Persist
        );
        gate.cabin_stored(&cabin);

        // Five seconds after the drive row, one after the cabin row.
        let mut next = blank_event(id, drive.ts + Duration::seconds(5));
        next.battery_level = Some(49.5);
        assert_eq!(
            gate.decide_frame(&next, false),
            PersistenceDecision::Persist
        );
    }

    #[test]
    fn other_frames_with_a_cabin_value_use_the_normal_gate() {
        let id = Uuid::nil();
        let mut gate = TelemetryPersistenceGate::new(id);
        let mut legacy = event(id, 0);
        legacy.cabin_temp_c = Some(20.0);
        assert_eq!(
            gate.decide_frame(&legacy, false),
            PersistenceDecision::Persist
        );
        // An old temperature under another field's newer time.
        legacy.ts += Duration::seconds(1);
        assert_eq!(gate.decide_frame(&legacy, false), DUPLICATE);
        // A cabin frame without a cabin reading is an ordinary partial frame.
        let mut outside = blank_event(id, legacy.ts + Duration::seconds(1));
        outside.outside_temp_c = Some(5.0);
        assert_eq!(
            gate.decide_frame(&outside, true),
            PersistenceDecision::Persist
        );
        outside.ts += Duration::seconds(1);
        assert_eq!(gate.decide_frame(&outside, true), DUPLICATE);
        assert_eq!(gate.last_cabin_stored_at, None);
    }

    #[test]
    fn empty_event_is_suppressed() {
        let vehicle_id = Uuid::new_v4();
        let mut gate = TelemetryPersistenceGate::new(vehicle_id);

        assert_eq!(
            gate.decide(&event(vehicle_id, 0)),
            PersistenceDecision::Suppress(SuppressionReason::Empty)
        );
    }

    #[test]
    fn duplicate_sparse_payload_is_suppressed_after_first_persist() {
        let vehicle_id = Uuid::new_v4();
        let mut gate = TelemetryPersistenceGate::new(vehicle_id);
        let mut first = event(vehicle_id, 0);
        first.battery_level = Some(72.0);

        assert_eq!(gate.decide(&first), PersistenceDecision::Persist);

        let mut duplicate = event(vehicle_id, 30);
        duplicate.battery_level = Some(72.0);
        assert_eq!(
            gate.decide(&duplicate),
            PersistenceDecision::Suppress(SuppressionReason::Duplicate)
        );
    }

    #[test]
    fn material_soc_change_persists_when_parked() {
        let vehicle_id = Uuid::new_v4();
        let mut gate = TelemetryPersistenceGate::new(vehicle_id);
        let mut first = event(vehicle_id, 0);
        first.power_state = Some(PowerState::Ready);
        first.battery_level = Some(72.0);
        assert_eq!(gate.decide(&first), PersistenceDecision::Persist);

        let mut changed = event(vehicle_id, 300);
        changed.battery_level = Some(71.4);
        assert_eq!(gate.decide(&changed), PersistenceDecision::Persist);
    }

    #[test]
    fn small_parked_soc_change_is_threshold_suppressed() {
        let vehicle_id = Uuid::new_v4();
        let mut gate = TelemetryPersistenceGate::new(vehicle_id);
        let mut first = event(vehicle_id, 0);
        first.power_state = Some(PowerState::Ready);
        first.battery_level = Some(72.0);
        assert_eq!(gate.decide(&first), PersistenceDecision::Persist);

        let mut changed = event(vehicle_id, 300);
        changed.battery_level = Some(71.8);
        assert_eq!(
            gate.decide(&changed),
            PersistenceDecision::Suppress(SuppressionReason::Threshold)
        );
    }

    #[test]
    fn driving_location_threshold_persists() {
        let vehicle_id = Uuid::new_v4();
        let mut gate = TelemetryPersistenceGate::new(vehicle_id);
        let mut first = event(vehicle_id, 0);
        first.power_state = Some(PowerState::Drive);
        first.latitude = Some(30.0);
        first.longitude = Some(-97.0);
        assert_eq!(gate.decide(&first), PersistenceDecision::Persist);

        let mut moved = event(vehicle_id, 6);
        moved.latitude = Some(30.0003);
        moved.longitude = Some(-97.0);
        assert_eq!(gate.decide(&moved), PersistenceDecision::Persist);
    }

    #[test]
    fn ws_schema_rejection_keeps_auth_state_authorized() {
        let inbound = WsInboundEvent {
            kind: WsInboundKind::Control,
            received_at: Utc::now(),
            raw: serde_json::json!({
                "type": "ws_schema_rejected",
                "reason": "Cannot query field \"vehiclePowerOutput\" on type \"VehicleState\".",
            })
            .to_string(),
            message_type: Some("ws_schema_rejected".into()),
            telemetry: None,
            charging_session: None,
            battery_cell_type: None,
        };

        let update = runtime_health_update_for_ws_control(&inbound).expect("update");
        assert_eq!(update.worker_health, "degraded");
        assert_eq!(update.auth_state, "authorized");
        assert_eq!(update.auth_reason_code, Some("rivian_ws_schema_rejected"));
        assert!(update.worker_health_msg.contains("vehiclePowerOutput"));
    }

    #[test]
    fn ws_no_active_subscriptions_is_degraded_not_auth_failure() {
        let inbound = WsInboundEvent {
            kind: WsInboundKind::Control,
            received_at: Utc::now(),
            raw: serde_json::json!({
                "type": "ws_no_active_subscriptions",
                "reason": "Socket with no active subscriptions, disconnecting",
            })
            .to_string(),
            message_type: Some("ws_no_active_subscriptions".into()),
            telemetry: None,
            charging_session: None,
            battery_cell_type: None,
        };

        let update = runtime_health_update_for_ws_control(&inbound).expect("update");
        assert_eq!(update.worker_health, "degraded");
        assert_eq!(update.auth_state, "authorized");
        assert_eq!(
            update.auth_reason_code,
            Some("rivian_ws_no_active_subscriptions")
        );
    }

    #[test]
    fn parallax_power_frames_cannot_end_an_active_charge() {
        let mut event = blank_event(Uuid::nil(), Utc::now());
        event.power_state = Some(PowerState::Ready);
        let blocked = LifecycleUpdates {
            state_period: false,
            power_state: false,
            charging: false,
        };
        assert_eq!(lifecycle_updates(&event, true, true), blocked);
        event.power_state = Some(PowerState::Sleep);
        assert_eq!(lifecycle_updates(&event, true, true), blocked);
    }

    #[test]
    fn lifecycle_updates_keep_legacy_and_idle_parallax_behaviour() {
        let all = LifecycleUpdates {
            state_period: true,
            power_state: true,
            charging: true,
        };
        let mut event = blank_event(Uuid::nil(), Utc::now());
        event.power_state = Some(PowerState::Ready);
        // Legacy power frames drive the lifecycle, charge or not.
        assert_eq!(lifecycle_updates(&event, false, true), all);
        // Without an open session, Parallax power behaves as before.
        assert_eq!(lifecycle_updates(&event, true, false), all);
        // Parallax frames that carry charger state still count.
        event.charger_state = Some(ChargerState::Charging);
        assert_eq!(lifecycle_updates(&event, true, true), all);
        // A frame with no lifecycle fields changes nothing, from either
        // source.
        let empty = blank_event(Uuid::nil(), Utc::now());
        let none = LifecycleUpdates {
            state_period: false,
            power_state: false,
            charging: false,
        };
        assert_eq!(lifecycle_updates(&empty, true, false), none);
        assert_eq!(lifecycle_updates(&empty, false, false), none);
    }

    #[test]
    fn partial_legacy_frames_do_not_fragment_the_state_timeline() {
        // Observed R1S legacy frame: a door change with no power state.
        let mut door_only = blank_event(Uuid::nil(), Utc::now());
        door_only.door_front_left_closed = Some(false);
        let updates = lifecycle_updates(&door_only, false, true);
        assert!(!updates.state_period);
        assert!(!updates.power_state);
        // Mid-charge, it must not drop the live-session poll cadence either.
        assert!(!updates.charging);

        // Standby and an unrecognized power value are both real reports.
        for power in [PowerState::Standby, PowerState::Unknown] {
            let mut reported = blank_event(Uuid::nil(), Utc::now());
            reported.power_state = Some(power);
            assert!(lifecycle_updates(&reported, false, false).state_period);
        }

        // Charger and offline evidence still move the timeline without power.
        let mut charging = blank_event(Uuid::nil(), Utc::now());
        charging.charger_state = Some(ChargerState::Charging);
        let updates = lifecycle_updates(&charging, false, false);
        assert!(updates.state_period && updates.charging && !updates.power_state);
        let mut offline = blank_event(Uuid::nil(), Utc::now());
        offline.is_online = Some(false);
        assert!(lifecycle_updates(&offline, false, false).state_period);
        // A disconnected charger alone says nothing about the vehicle state.
        let mut disconnected = blank_event(Uuid::nil(), Utc::now());
        disconnected.charger_state = Some(ChargerState::Disconnected);
        let updates = lifecycle_updates(&disconnected, false, false);
        assert!(!updates.state_period && updates.charging);
    }

    #[test]
    fn standby_is_explicit_and_yields_to_stronger_evidence() {
        let mut sample = blank_event(Uuid::nil(), Utc::now());
        // Silence is not standby.
        assert_eq!(infer_vehicle_state(&sample), VehicleState::Unknown);
        sample.power_state = Some("Standby".parse().unwrap());
        assert_eq!(sample.power_state, Some(PowerState::Standby));
        assert_eq!(infer_vehicle_state(&sample), VehicleState::Standby);
        sample.is_online = Some(false);
        assert_eq!(infer_vehicle_state(&sample), VehicleState::Offline);
        sample.ota_status = Some("Installing".to_owned());
        assert_eq!(infer_vehicle_state(&sample), VehicleState::Updating);
        sample.charger_state = Some(ChargerState::Charging);
        assert_eq!(infer_vehicle_state(&sample), VehicleState::Charging);
        // A Parallax power frame cannot close an open charge's period.
        sample.charger_state = None;
        assert!(!lifecycle_updates(&sample, true, true).state_period);
        // The stored and published text is the enum name.
        assert_eq!(
            serde_json::to_value(PowerState::Standby).unwrap(),
            serde_json::json!("standby")
        );
        assert_eq!("standby".parse(), Ok(VehicleState::Standby));
        assert_eq!(VehicleState::Standby.to_string(), "standby");
    }

    #[test]
    fn state_inference_keeps_charging_and_offline_precedence_stable() {
        assert_eq!(
            infer_vehicle_state_values(
                Some(&PowerState::Sleep),
                Some(&ChargerState::Charging),
                None,
                None,
                Some(true),
            ),
            VehicleState::Charging
        );
        assert_eq!(
            infer_vehicle_state_values(Some(&PowerState::Ready), None, None, None, Some(false)),
            VehicleState::Offline
        );
    }

    #[test]
    fn an_installing_status_means_updating_in_any_case() {
        for status in ["Installing", "installing", "INSTALLING"] {
            assert_eq!(
                infer_vehicle_state_values(
                    Some(&PowerState::Ready),
                    None,
                    Some(status),
                    None,
                    Some(true)
                ),
                VehicleState::Updating
            );
        }
        assert_eq!(
            infer_vehicle_state_values(
                Some(&PowerState::Ready),
                None,
                Some("Downloading"),
                None,
                Some(true)
            ),
            VehicleState::Ready
        );
    }
}

fn field_age(
    event: &TelemetryEvent,
    present: bool,
    observed_at: Option<DateTime<Utc>>,
) -> Option<i64> {
    present.then(|| (event.ts - observed_at.unwrap_or(event.ts)).num_seconds())
}

/// Legacy WebSocket traffic as a capture record: vehicle-state fields with
/// their source timestamps, charging-session fields, or connection events.
/// Location values are reduced to a presence marker.
fn legacy_capture_fields(inbound: &WsInboundEvent) -> Option<(CaptureKind, serde_json::Value)> {
    let raw = serde_json::from_str::<serde_json::Value>(&inbound.raw).ok();
    match inbound.kind {
        WsInboundKind::Heartbeat => None,
        WsInboundKind::Control => Some((
            CaptureKind::LegacyConnection,
            serde_json::json!({
                "message_type": inbound.message_type,
                "detail": raw.as_ref().and_then(control_capture_detail),
            }),
        )),
        WsInboundKind::Telemetry | WsInboundKind::ChargingSession => {
            let data = raw.as_ref()?.pointer("/payload/data")?;
            let mut fields = serde_json::Map::new();
            if let Some(state) = data
                .get("vehicleState")
                .and_then(serde_json::Value::as_object)
            {
                for (key, value) in state {
                    let Some(value) = value.as_object() else {
                        continue;
                    };
                    let time_stamp = value.get("timeStamp").cloned();
                    if key == "gnssLocation" {
                        fields.insert(
                            "gnssLocationPresent".into(),
                            serde_json::json!({ "timeStamp": time_stamp }),
                        );
                    } else {
                        fields.insert(
                            key.clone(),
                            serde_json::json!({ "value": value.get("value"), "timeStamp": time_stamp }),
                        );
                    }
                }
            }
            let charging_session = data
                .get("chargingSession")
                .and_then(serde_json::Value::as_object)
                .map(|session| {
                    session
                        .iter()
                        .filter(|(_, value)| !value.is_null())
                        .map(|(key, value)| (key.clone(), value.clone()))
                        .collect::<serde_json::Map<_, _>>()
                });
            Some((
                CaptureKind::LegacyFrame,
                serde_json::json!({
                    "frame": inbound.kind.as_str(),
                    "message_type": inbound.message_type,
                    "fields": fields,
                    "charging_session": charging_session,
                }),
            ))
        }
    }
}

/// Control-frame keys that carry only protocol state, never provider text.
const CONTROL_DETAIL_KEYS: &[&str] = &[
    "type",
    "id",
    "subscription_id",
    "operation",
    "hold_reason",
    "backoff_seconds",
    "http_status",
    "disabled_vehicle_state_fields",
    "invalid_fields",
];

/// The shareable part of a control frame. Rivian error messages and close
/// reasons are free text that can name the vehicle, so only allowlisted keys
/// and GraphQL error codes are kept.
fn control_capture_detail(raw: &serde_json::Value) -> Option<serde_json::Value> {
    let object = raw.as_object()?;
    let mut detail: serde_json::Map<String, serde_json::Value> = CONTROL_DETAIL_KEYS
        .iter()
        .filter_map(|key| Some(((*key).to_owned(), object.get(*key)?.clone())))
        .collect();
    let errors = match object.get("payload") {
        Some(serde_json::Value::Array(errors)) => errors.iter().collect::<Vec<_>>(),
        Some(error @ serde_json::Value::Object(map)) if map.contains_key("message") => {
            vec![error]
        }
        _ => Vec::new(),
    };
    if !errors.is_empty() {
        let codes: Vec<&str> = errors
            .iter()
            .filter_map(|error| error.pointer("/extensions/code")?.as_str())
            .collect();
        detail.insert("error_count".into(), errors.len().into());
        detail.insert("error_codes".into(), codes.into());
    }
    Some(serde_json::Value::Object(detail))
}

fn persistence_label(decision: &PersistenceDecision) -> &'static str {
    match decision {
        PersistenceDecision::Persist => "persisted",
        PersistenceDecision::Suppress(SuppressionReason::Empty) => "suppressed_empty",
        PersistenceDecision::Suppress(SuppressionReason::Duplicate) => "suppressed_duplicate",
        PersistenceDecision::Suppress(SuppressionReason::Threshold) => "suppressed_threshold",
    }
}

/// What the worker did with one inbound sample, for a capture.
fn ingestion_capture_fields(
    event: &TelemetryEvent,
    message_type: Option<&str>,
    is_parallax: bool,
    charge_event: &ChargeEvent,
    persistence: &PersistenceDecision,
    lifecycle: LifecycleUpdates,
    charge_active: bool,
) -> serde_json::Value {
    let state_period = if lifecycle.state_period {
        serde_json::to_value(infer_vehicle_state(event)).unwrap_or_default()
    } else if is_parallax && charge_active && event.charger_state.is_none() {
        "skipped_parallax_charge_guard".into()
    } else {
        "no_lifecycle_fields".into()
    };
    serde_json::json!({
        "source": match (is_parallax, message_type) {
            (true, kind) => kind.unwrap_or("parallax"),
            (false, Some("baseline")) => "baseline",
            (false, _) => "legacy",
        },
        "event_ts": event.ts.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        "sample_age_ms": (Utc::now() - event.ts).num_milliseconds(),
        "values": ingestion_capture::present_fields(event),
        "persistence": persistence_label(persistence),
        "state_period": state_period,
        "power_tx_sent": lifecycle.power_state,
        "charging_tx_sent": lifecycle.charging,
        "charge_active": charge_active,
        "charge_lifecycle_eligible": !is_parallax,
        "charge_transition": match charge_event {
            ChargeEvent::SessionStarted => "started",
            ChargeEvent::SessionEnded(_) => "ended",
            ChargeEvent::NoChange => "no_change",
        },
        "actively_charging": event.is_actively_charging(),
    })
}

/// Why the trip detector did what it did for one sample. Never includes
/// coordinates, odometer readings, or completed-trip contents.
fn trip_diagnostics_fields(
    event: &TelemetryEvent,
    trip_sample: &TelemetryEvent,
    fusion: &FusionDiagnostics,
    trip_active: bool,
    start_decision: &str,
    trip_event: &TripEvent,
) -> serde_json::Value {
    serde_json::json!({
        "trip_active": trip_active,
        "fused_power": trip_sample.power_state.is_some() && event.power_state.is_none(),
        "derived_speed": trip_sample.speed_mph.is_some() && event.speed_mph.is_none(),
        "effective_power": trip_sample.power_state,
        "power_origin": fusion.power_origin,
        "power_policy": fusion.power_policy,
        "power_outcome": fusion.power_outcome,
        "reported_power_outcome": fusion.reported_power_outcome,
        "power_age_seconds": field_age(trip_sample, trip_sample.power_state.is_some(), trip_sample.power_state_ts),
        "effective_gear": trip_sample.gear_status,
        "gear_origin": fusion.gear_origin,
        "gear_age_seconds": field_age(trip_sample, trip_sample.gear_status.is_some(), trip_sample.gear_status_ts),
        "speed_mph": trip_sample.speed_mph,
        "speed_origin": fusion.speed_origin,
        "reported_speed_outcome": fusion.reported_speed_outcome,
        "speed_age_seconds": field_age(trip_sample, trip_sample.speed_mph.is_some(), trip_sample.speed_mph_ts),
        "gnss_outcome": fusion.gnss_outcome,
        "gnss_interval_seconds": fusion.gnss_interval_seconds,
        "gnss_distance_miles": fusion.gnss_distance_miles,
        "moving_segments": fusion.moving_segments,
        "odometer_outcome": fusion.odometer_outcome,
        "odometer_interval_seconds": fusion.odometer_interval_seconds,
        "odometer_delta_miles": fusion.odometer_delta_miles,
        "start_decision": start_decision,
        "trip_transition": trip_event.transition_name(),
    })
}

fn record_trip_diagnostics(
    vehicle_id: Uuid,
    event: &TelemetryEvent,
    trip_sample: &TelemetryEvent,
    fusion: &FusionDiagnostics,
    trip_active: bool,
    start_decision: &str,
    trip_event: &TripEvent,
) {
    ingestion_capture::record(
        vehicle_id,
        CaptureKind::Trip,
        trip_diagnostics_fields(
            event,
            trip_sample,
            fusion,
            trip_active,
            start_decision,
            trip_event,
        ),
    );
}

#[cfg(test)]
mod diagnostic_capture_tests {
    use super::*;

    #[test]
    fn completed_trip_diagnostics_explain_decision_without_trip_contents() {
        let at = Utc::now();
        let mut detector = TripDetectorState::new(Uuid::nil());
        let mut source = TelemetryEvent::empty(Uuid::nil(), at);
        source.power_state = Some(PowerState::Go);
        source.speed_mph = Some(30.0);
        source.latitude = Some(33.1234567);
        source.longitude = Some(-97.7654321);
        source.odometer_miles = Some(123456.789);
        detector.process(&source);
        let mut stopped = source.clone();
        stopped.ts += Duration::seconds(60);
        stopped.power_state = Some(PowerState::Sleep);
        let transition = detector.process(&stopped);
        assert!(matches!(&transition, TripEvent::TripEnded { .. }));
        let fields = trip_diagnostics_fields(
            &stopped,
            &stopped,
            &FusionDiagnostics::default(),
            false,
            "already_active",
            &transition,
        );
        assert_eq!(fields["trip_transition"], "ended");
        assert_eq!(fields["speed_mph"], 30.0);
        assert_eq!(fields["start_decision"], "already_active");
        let output = ingestion_capture::sanitize(fields).to_string();
        for private in [
            "33.1234567",
            "97.7654321",
            "123456.789",
            "CompletedTripData",
            "points",
        ] {
            assert!(
                !output.contains(private),
                "private trip contents in diagnostics: {private}"
            );
        }
    }

    #[test]
    fn legacy_frames_keep_values_and_timestamps_but_not_location() {
        let inbound = WsInboundEvent {
            kind: WsInboundKind::Telemetry,
            received_at: Utc::now(),
            raw: serde_json::json!({
                "type": "next",
                "payload": { "data": { "vehicleState": {
                    "doorFrontLeftClosed": { "value": "open", "timeStamp": "2026-09-30T21:10:47.971Z" },
                    "gnssLocation": { "latitude": 33.1234567, "longitude": -97.7654321, "timeStamp": "2026-09-30T21:10:47.000Z" },
                    "gnssSpeed": null,
                } } }
            })
            .to_string(),
            message_type: Some("next".into()),
            telemetry: None,
            charging_session: None,
            battery_cell_type: None,
        };
        let (kind, fields) = legacy_capture_fields(&inbound).unwrap();
        assert_eq!(kind, CaptureKind::LegacyFrame);
        assert_eq!(
            fields["fields"]["doorFrontLeftClosed"],
            serde_json::json!({ "value": "open", "timeStamp": "2026-09-30T21:10:47.971Z" })
        );
        assert_eq!(
            fields["fields"]["gnssLocationPresent"]["timeStamp"],
            "2026-09-30T21:10:47.000Z"
        );
        assert!(fields["fields"].get("gnssSpeed").is_none());
        let text = ingestion_capture::sanitize(fields).to_string();
        assert!(!text.contains("33.1234567") && !text.contains("97.7654321"));
    }

    #[test]
    fn control_frames_keep_protocol_state_but_not_provider_text() {
        let control = |raw: serde_json::Value| WsInboundEvent {
            kind: WsInboundKind::Control,
            received_at: Utc::now(),
            raw: raw.to_string(),
            message_type: raw["type"].as_str().map(String::from),
            telemetry: None,
            charging_session: None,
            battery_cell_type: None,
        };
        let rivian_vehicle_id = "01-234567890";

        let (_, fields) = legacy_capture_fields(&control(serde_json::json!({
            "type": "error",
            "id": "1",
            "payload": [{
                "message": format!("vehicle {rivian_vehicle_id} is not accessible"),
                "extensions": { "code": "FORBIDDEN" },
            }],
        })))
        .unwrap();
        assert_eq!(
            fields["detail"],
            serde_json::json!({
                "type": "error",
                "id": "1",
                "error_count": 1,
                "error_codes": ["FORBIDDEN"],
            })
        );

        for raw in [
            serde_json::json!({
                "type": "ws_schema_rejected",
                "reason": format!("Cannot query field for {rivian_vehicle_id}"),
                "invalid_fields": ["cabinPreconditioningType"],
            }),
            serde_json::json!({
                "type": "ws_no_active_subscriptions",
                "reason": format!("no subscriptions for {rivian_vehicle_id}"),
            }),
            serde_json::json!({
                "type": "connection_error",
                "payload": { "message": format!("{rivian_vehicle_id} rejected") },
            }),
        ] {
            let (_, fields) = legacy_capture_fields(&control(raw)).unwrap();
            let text = fields.to_string();
            assert!(!text.contains(rivian_vehicle_id), "{text}");
            assert!(fields["detail"]["type"].is_string(), "{text}");
        }

        let (_, fields) = legacy_capture_fields(&control(serde_json::json!({
            "type": "reconnect",
            "hold_reason": "rate_limited",
            "backoff_seconds": 30,
        })))
        .unwrap();
        assert_eq!(
            fields["detail"],
            serde_json::json!({ "type": "reconnect", "hold_reason": "rate_limited", "backoff_seconds": 30 })
        );
    }

    #[test]
    fn ingestion_fields_explain_the_parallax_charge_guard() {
        let mut event = TelemetryEvent::empty(Uuid::nil(), Utc::now());
        event.power_state = Some(PowerState::Ready);
        event.latitude = Some(33.1234567);
        let lifecycle = lifecycle_updates(&event, true, true);
        let fields = ingestion_capture_fields(
            &event,
            Some("parallax:vehicle.power.state"),
            true,
            &ChargeEvent::NoChange,
            &PersistenceDecision::Persist,
            lifecycle,
            true,
        );
        assert_eq!(fields["source"], "parallax:vehicle.power.state");
        assert_eq!(fields["state_period"], "skipped_parallax_charge_guard");
        assert_eq!(fields["power_tx_sent"], false);
        assert_eq!(fields["persistence"], "persisted");
        assert_eq!(fields["values"]["power_state"], "ready");
        assert!(fields["values"].get("latitude").is_none());
    }
}

#[cfg(test)]
mod live_publish_health_tests {
    use super::{LivePublishHealth, LivePublishTransition};

    #[test]
    fn outage_and_recovery_are_each_reported_once() {
        let mut health = LivePublishHealth::default();
        assert_eq!(health.observe(true), LivePublishTransition::Unchanged);
        assert_eq!(health.observe(false), LivePublishTransition::Failed);
        assert_eq!(health.observe(false), LivePublishTransition::Unchanged);
        assert_eq!(health.observe(false), LivePublishTransition::Unchanged);
        assert_eq!(health.observe(true), LivePublishTransition::Recovered);
        assert_eq!(health.observe(true), LivePublishTransition::Unchanged);
        assert_eq!(health.observe(false), LivePublishTransition::Failed);
    }
}

// Needs a live Redis. Run with: cargo test -- --ignored
#[cfg(test)]
mod redis_reconnect_tests {
    use redis::AsyncCommands;

    fn redis_client() -> redis::Client {
        let url = std::env::var("REDIS_URL").unwrap_or_else(|_| "redis://127.0.0.1/".into());
        redis::Client::open(url).expect("redis client")
    }

    async fn kill_client(admin: &mut redis::aio::MultiplexedConnection, id: i64) {
        let killed: i64 = redis::cmd("CLIENT")
            .arg("KILL")
            .arg("ID")
            .arg(id)
            .query_async(admin)
            .await
            .expect("CLIENT KILL");
        assert_eq!(killed, 1, "expected to kill exactly one connection");
    }

    /// A Redis restart drops the worker's long-lived connection. The worker
    /// must publish again afterwards without being restarted itself.
    #[tokio::test]
    #[ignore]
    async fn worker_connection_recovers_after_server_drops_it() {
        let client = redis_client();
        let mut admin = client
            .get_multiplexed_async_connection()
            .await
            .expect("admin connection");
        let mut conn = client
            .get_connection_manager()
            .await
            .expect("connection manager");

        let id: i64 = redis::cmd("CLIENT")
            .arg("ID")
            .query_async(&mut conn)
            .await
            .expect("CLIENT ID");
        kill_client(&mut admin, id).await;

        // The first command after the drop may fail while the manager
        // notices; a later one must succeed on the new connection.
        let mut recovered = false;
        for _ in 0..20 {
            if conn
                .publish::<_, _, i64>("riviamigo:test:reconnect", "ping")
                .await
                .is_ok()
            {
                recovered = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        assert!(
            recovered,
            "ConnectionManager did not reconnect after the server dropped it"
        );
    }
}

#[cfg(test)]
mod software_version_tests {
    use super::{
        record_software_version, software_version_action, upsert_latest_status, write_telemetry,
        OpenSoftwareVersion, SoftwareVersionAction,
    };
    use crate::models::telemetry::TelemetryEvent;
    use chrono::{DateTime, Duration, TimeZone, Utc};
    use sqlx::{postgres::PgPoolOptions, PgPool};
    use uuid::Uuid;

    fn open(version: &str, hash: Option<&str>) -> OpenSoftwareVersion {
        OpenSoftwareVersion {
            version: version.into(),
            git_hash: hash.map(str::to_string),
        }
    }

    fn opened(version: &str, hash: Option<&str>) -> SoftwareVersionAction {
        SoftwareVersionAction::Open(open(version, hash))
    }

    #[test]
    fn a_first_version_opens_an_entry() {
        assert_eq!(
            software_version_action(None, Some("2026.36.1"), Some("0a1b2c3d")),
            opened("2026.36.1", Some("0a1b2c3d"))
        );
        assert_eq!(
            software_version_action(None, Some("2026.36.1"), None),
            opened("2026.36.1", None)
        );
    }

    #[test]
    fn a_hash_without_any_version_is_ignored() {
        assert_eq!(
            software_version_action(None, None, Some("0a1b2c3d")),
            SoftwareVersionAction::Keep
        );
    }

    #[test]
    fn a_version_change_opens_an_entry() {
        let current = open("2026.36.1", Some("0a1b2c3d"));
        assert_eq!(
            software_version_action(Some(&current), Some("2026.40.0"), None),
            opened("2026.40.0", None)
        );
        assert_eq!(
            software_version_action(Some(&current), Some("2026.40.0"), Some("9f8e7d6c")),
            opened("2026.40.0", Some("9f8e7d6c"))
        );
    }

    #[test]
    fn the_same_version_with_a_different_known_hash_opens_an_entry() {
        let current = open("2026.36.1", Some("0a1b2c3d"));
        assert_eq!(
            software_version_action(Some(&current), Some("2026.36.1"), Some("9f8e7d6c")),
            opened("2026.36.1", Some("9f8e7d6c"))
        );
    }

    #[test]
    fn a_known_hash_fills_in_an_unknown_one() {
        let current = open("2026.36.1", None);
        assert_eq!(
            software_version_action(Some(&current), Some("2026.36.1"), Some("0a1b2c3d")),
            SoftwareVersionAction::FillHash("0a1b2c3d".into())
        );
    }

    #[test]
    fn a_hash_without_a_version_in_the_same_frame_changes_nothing() {
        for current in [open("2026.36.1", None), open("2026.36.1", Some("0a1b2c3d"))] {
            assert_eq!(
                software_version_action(Some(&current), None, Some("9f8e7d6c")),
                SoftwareVersionAction::Keep
            );
        }
    }

    #[test]
    fn the_same_version_and_hash_or_a_missing_hash_changes_nothing() {
        let current = open("2026.36.1", Some("0a1b2c3d"));
        for (version, hash) in [
            (Some("2026.36.1"), Some("0a1b2c3d")),
            (Some("2026.36.1"), None),
            (None, Some("0a1b2c3d")),
            (None, None),
        ] {
            assert_eq!(
                software_version_action(Some(&current), version, hash),
                SoftwareVersionAction::Keep
            );
        }
    }

    async fn migrated_pool(prefix: &str) -> (crate::db::test_database::TestDatabase, PgPool) {
        let database = crate::db::test_database::TestDatabase::create(prefix).await;
        let pool = PgPoolOptions::new()
            .max_connections(2)
            .connect(database.url())
            .await
            .expect("connect");
        crate::db::migrations::run_current_migrations(&pool)
            .await
            .expect("migrate");
        (database, pool)
    }

    async fn seed_vehicle(pool: &PgPool) -> Uuid {
        let user_id: Uuid = sqlx::query_scalar(
            "INSERT INTO riviamigo.users (email, password_hash) VALUES ($1, 'test-only') RETURNING id",
        )
        .bind(format!("sw-test-{}@example.test", Uuid::new_v4()))
        .fetch_one(pool)
        .await
        .expect("seed user");
        sqlx::query_scalar(
            "INSERT INTO riviamigo.vehicles (user_id, rivian_vehicle_id, model, name)
             VALUES ($1, $2, 'R1T', 'Test truck') RETURNING id",
        )
        .bind(user_id)
        .bind(Uuid::new_v4().to_string())
        .fetch_one(pool)
        .await
        .expect("seed vehicle")
    }

    async fn history(
        pool: &PgPool,
        vehicle_id: Uuid,
    ) -> Vec<(String, Option<String>, Option<DateTime<Utc>>)> {
        sqlx::query_as(
            "SELECT version, git_hash, observed_until FROM riviamigo.software_versions
             WHERE vehicle_id = $1 ORDER BY installed_at, id",
        )
        .bind(vehicle_id)
        .fetch_all(pool)
        .await
        .expect("read history")
    }

    #[tokio::test]
    #[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
    async fn software_history_follows_versions_and_git_hashes() {
        let (_database, pool) = migrated_pool("riviamigo_software_version_test").await;
        let vehicle_id = seed_vehicle(&pool).await;
        let t0 = Utc.with_ymd_and_hms(2026, 12, 1, 10, 0, 0).unwrap();
        let at = |minutes: i64| t0 + Duration::minutes(minutes);

        // A version without a hash, then a hash alone (ignored), then both:
        // the hash is filled in, no new entry.
        let open = record_software_version(&pool, vehicle_id, Some("2026.36.1"), None, at(0)).await;
        assert_eq!(open.unwrap().git_hash, None);
        let open = record_software_version(&pool, vehicle_id, None, Some("0a1b2c3d"), at(1)).await;
        assert_eq!(open.unwrap().git_hash, None);
        let open = record_software_version(
            &pool,
            vehicle_id,
            Some("2026.36.1"),
            Some("0a1b2c3d"),
            at(1),
        )
        .await;
        assert_eq!(open.unwrap().git_hash.as_deref(), Some("0a1b2c3d"));
        assert_eq!(
            history(&pool, vehicle_id).await,
            vec![("2026.36.1".into(), Some("0a1b2c3d".into()), None)]
        );

        // The same version and hash: nothing changes.
        record_software_version(
            &pool,
            vehicle_id,
            Some("2026.36.1"),
            Some("0a1b2c3d"),
            at(2),
        )
        .await;
        assert_eq!(history(&pool, vehicle_id).await.len(), 1);

        // The same version, a different known hash: a re-shipped build.
        record_software_version(
            &pool,
            vehicle_id,
            Some("2026.36.1"),
            Some("9f8e7d6c"),
            at(3),
        )
        .await;
        // A new build's hash arriving ahead of its version does not land on
        // the old version; the new version then opens with its hash.
        record_software_version(&pool, vehicle_id, None, Some("11112222"), at(4)).await;
        assert_eq!(history(&pool, vehicle_id).await.len(), 2);
        let open = record_software_version(
            &pool,
            vehicle_id,
            Some("2026.40.0"),
            Some("11112222"),
            at(5),
        )
        .await;
        assert_eq!(
            open,
            Some(OpenSoftwareVersion {
                version: "2026.40.0".into(),
                git_hash: Some("11112222".into()),
            })
        );
        assert_eq!(
            history(&pool, vehicle_id).await,
            vec![
                ("2026.36.1".into(), Some("0a1b2c3d".into()), Some(at(3))),
                ("2026.36.1".into(), Some("9f8e7d6c".into()), Some(at(5))),
                ("2026.40.0".into(), Some("11112222".into()), None),
            ]
        );
        pool.close().await;
    }

    #[tokio::test]
    #[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
    async fn text_heat_levels_are_stored_and_off_replaces_a_level() {
        let (_database, pool) = migrated_pool("riviamigo_heat_level_test").await;
        let vehicle_id = seed_vehicle(&pool).await;
        let t0 = Utc.with_ymd_and_hms(2026, 12, 1, 10, 0, 0).unwrap();

        for (minutes, seat, wheel) in [(0, "Level_2", "Level_1"), (1, "Off", "Off")] {
            let msg = serde_json::json!({
                "type": "next",
                "payload": { "data": { "vehicleState": {
                    "seatFrontLeftHeat": { "value": seat },
                    "steeringWheelHeat": { "value": wheel }
                }}}
            })
            .to_string();
            let mut event = crate::ingestion::parser::parse_ws_message(&msg, vehicle_id)
                .unwrap()
                .unwrap();
            event.ts = t0 + Duration::minutes(minutes);
            write_telemetry(&pool, &event, None, None).await.unwrap();
            upsert_latest_status(&pool, &event).await.unwrap();

            let latest: (Option<i16>, Option<i16>) = sqlx::query_as(
                "SELECT seat_fl_heat, steering_wheel_heat
                 FROM riviamigo.vehicle_latest_status WHERE vehicle_id = $1",
            )
            .bind(vehicle_id)
            .fetch_one(&pool)
            .await
            .unwrap();
            let expected = (event.seat_fl_heat, event.steering_wheel_heat);
            assert_eq!((latest.0.map(i32::from), latest.1.map(i32::from)), expected);
            assert_eq!(expected.0, Some(if minutes == 0 { 2 } else { 0 }));
        }
        let history: Vec<(Option<i16>,)> = sqlx::query_as(
            "SELECT seat_fl_heat FROM timeseries.telemetry WHERE vehicle_id = $1 ORDER BY ts",
        )
        .bind(vehicle_id)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(history, vec![(Some(2),), (Some(0),)]);
        pool.close().await;
    }

    #[tokio::test]
    #[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
    async fn ota_progress_fields_are_stored_and_kept_until_replaced() {
        let (_database, pool) = migrated_pool("riviamigo_ota_progress_test").await;
        let vehicle_id = seed_vehicle(&pool).await;
        let t0 = Utc.with_ymd_and_hms(2026, 12, 1, 10, 0, 0).unwrap();

        let first = TelemetryEvent {
            ota_current_version: Some("2026.36.1".into()),
            ota_download_progress: Some(42),
            ota_install_progress: Some(0),
            ota_install_ready: Some("ota_not_available".into()),
            ota_install_duration_min: Some(50),
            ota_install_type: Some("standard".into()),
            ota_install_time: Some(1_790_977_560),
            ota_current_version_git_hash: Some("0a1b2c3d".into()),
            ota_available_version_git_hash: Some("9f8e7d6c".into()),
            ..TelemetryEvent::empty(vehicle_id, t0)
        };
        write_telemetry(&pool, &first, None, None).await.unwrap();
        upsert_latest_status(&pool, &first).await.unwrap();
        // A later frame with only the download progress.
        let second = TelemetryEvent {
            ota_download_progress: Some(80),
            ..TelemetryEvent::empty(vehicle_id, t0 + Duration::minutes(1))
        };
        write_telemetry(&pool, &second, None, None).await.unwrap();
        upsert_latest_status(&pool, &second).await.unwrap();
        // A later frame without OTA values does not move ota_ts.
        let third = TelemetryEvent {
            battery_level: Some(70.0),
            ..TelemetryEvent::empty(vehicle_id, t0 + Duration::minutes(2))
        };
        upsert_latest_status(&pool, &third).await.unwrap();
        let ota_ts: Option<DateTime<Utc>> = sqlx::query_scalar(
            "SELECT ota_ts FROM riviamigo.vehicle_latest_status WHERE vehicle_id = $1",
        )
        .bind(vehicle_id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(ota_ts, Some(t0 + Duration::minutes(1)));

        let stored: (Option<i32>, Option<i64>, Option<String>) = sqlx::query_as(
            "SELECT ota_download_progress, ota_install_time, ota_available_version_git_hash
             FROM timeseries.telemetry WHERE vehicle_id = $1 AND ts = $2",
        )
        .bind(vehicle_id)
        .bind(t0)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            stored,
            (Some(42), Some(1_790_977_560), Some("9f8e7d6c".into()))
        );

        #[derive(Debug, PartialEq, sqlx::FromRow)]
        struct LatestOta {
            ota_download_progress: Option<i32>,
            ota_install_progress: Option<i32>,
            ota_install_ready: Option<String>,
            ota_install_duration_min: Option<i32>,
            ota_install_type: Option<String>,
            ota_install_time: Option<i64>,
            ota_current_version_git_hash: Option<String>,
            ota_available_version_git_hash: Option<String>,
        }
        let latest: LatestOta = sqlx::query_as(
            "SELECT ota_download_progress, ota_install_progress, ota_install_ready,
                    ota_install_duration_min, ota_install_type, ota_install_time,
                    ota_current_version_git_hash, ota_available_version_git_hash
             FROM riviamigo.vehicle_latest_status WHERE vehicle_id = $1",
        )
        .bind(vehicle_id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            latest,
            LatestOta {
                ota_download_progress: Some(80),
                ota_install_progress: Some(0),
                ota_install_ready: Some("ota_not_available".into()),
                ota_install_duration_min: Some(50),
                ota_install_type: Some("standard".into()),
                ota_install_time: Some(1_790_977_560),
                ota_current_version_git_hash: Some("0a1b2c3d".into()),
                ota_available_version_git_hash: Some("9f8e7d6c".into()),
            }
        );
        pool.close().await;
    }
}
