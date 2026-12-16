//! Periodic and event-triggered polling of the Rivian consumer GraphQL API.
//!
//! This module is intentionally separate from rivian_auth.rs (which owns the
//! login flow) and ws_client.rs (which owns the real-time subscription).
//!
//! ## Stewardship
//! Every outbound HTTP call increments `outbound_graphql_requests` in
//! `riviamigo.rivian_stewardship_counters`.  The caller is responsible for
//! invoking [`increment_poll_counter`] after each successful request.

use crate::ingestion::{
    parser,
    ws_client::{WsInboundEvent, WsInboundKind},
};
use anyhow::{anyhow, Result};
use chrono::{DateTime, Utc};
use futures::future::BoxFuture;
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::sync::mpsc;
use uuid::Uuid;

use crate::ingestion::rivian_auth::rivian_refresh_csrf;
use crate::ingestion::session_store::{decrypt_tokens, encrypt_tokens, RivianTokenBundle};
use crate::services::charge_backfill::{self, ChargeBackfillError};
use crate::services::charge_sessions::{
    self, ChargeSessionPayloadRef, ChargeSessionSummaryPayload, UnmatchedInsertPolicy,
};

pub mod account_access;
mod capture;
mod live_session;
mod transport;

use account_access::{gated, is_unavailable, operations as op};
use capture::capture_poll;
pub(crate) use live_session::{live_session_redis_key, LIVE_SESSION_TTL_SECONDS};
pub use live_session::{
    normalize_charging_session, persist_charging_session_chart, persist_live_session_data,
    LiveSessionData,
};

static BASELINE_FORWARD_DROP_LOG_COUNT: AtomicU64 = AtomicU64::new(0);

pub use transport::{gql_request, AuthError, RequestError};

/// The vehicle has no stored Rivian credentials (never connected, or a
/// sanitized restore removed them).
#[derive(Debug, thiserror::Error)]
#[error("vehicle {vehicle_id} has no Rivian credentials")]
pub struct CredentialsMissing {
    vehicle_id: Uuid,
}

/// The Rivian account no longer lists this vehicle.
#[derive(Debug, thiserror::Error)]
#[error("vehicle {rivian_vehicle_id} not found in getUserInfo")]
pub struct VehicleNotListed {
    rivian_vehicle_id: String,
}

// ── URL constants ────────────────────────────────────────────────────────────

// Rivian retired the separate charging endpoint (`/api/gql/chrg/user/graphql`)
// on 2026-12-02; it now answers every request with a 404 page. The wallbox,
// charge-history and live-session queries are served by the gateway.
const GATEWAY_URL: &str = "https://rivian.com/api/gql/gateway/graphql";

fn json_number_as_f64(value: Option<&serde_json::Value>) -> Option<f64> {
    match value {
        Some(serde_json::Value::Number(n)) => n.as_f64(),
        Some(serde_json::Value::String(s)) => s.parse().ok(),
        _ => None,
    }
}

// ── Token-refresh helpers ────────────────────────────────────────────────────

/// Returns `true` when the error is the typed [`AuthError`] marker — i.e. the
/// Rivian API explicitly reported an authentication failure (HTTP 401 or
/// GraphQL `extensions.code = "UNAUTHENTICATED"`).  Substring matching of
/// `Error::to_string()` was previously used here and produced false positives
/// against our own error-wrapper strings.
fn is_auth_error(e: &anyhow::Error) -> bool {
    e.downcast_ref::<AuthError>().is_some()
}

/// Refresh the CSRF/app-session tokens and persist the updated bundle.
/// The access token is preserved unchanged — only the short-lived CSRF pair rotates.
async fn try_refresh_csrf(
    vehicle_id: Uuid,
    rejected_tokens: &RivianTokenBundle,
    client: &reqwest::Client,
    pool: &PgPool,
    age_key: &str,
) -> Result<RivianTokenBundle> {
    tracing::debug!(vehicle_id = %vehicle_id, "rivian csrf session refresh started");
    let identity = age_key
        .parse::<age::x25519::Identity>()
        .map_err(|e| anyhow!("bad age key: {e}"))?;

    // The credential row is the per-vehicle refresh coordinator. Holding its
    // row lock across refresh prevents concurrent REST callers from persisting
    // an older token bundle over a newer one.
    let mut tx = pool.begin().await?;
    let encrypted_current = sqlx::query_scalar::<_, Vec<u8>>(
        "SELECT encrypted_tokens FROM riviamigo.vehicle_credentials WHERE vehicle_id=$1 FOR UPDATE",
    )
    .bind(vehicle_id)
    .fetch_one(&mut *tx)
    .await?;
    let current_tokens = decrypt_tokens(&encrypted_current, &identity)?;
    if session_token_snapshot_changed(rejected_tokens, &current_tokens) {
        // Another request refreshed while this caller waited for the row lock.
        // Reuse that newer bundle instead of rotating a second time.
        tx.commit().await?;
        tracing::debug!(
            vehicle_id = %vehicle_id,
            reason = "concurrent_refresh",
            "rivian csrf session refresh skipped"
        );
        return Ok(current_tokens);
    }
    let new_tokens = rivian_refresh_csrf(client, &current_tokens)
        .await
        .map_err(|e| anyhow!("CSRF refresh failed: {e}"))?;

    let encrypted = encrypt_tokens(&new_tokens, &identity)?;

    sqlx::query(
        "INSERT INTO riviamigo.vehicle_credentials
            (vehicle_id, encrypted_tokens, token_created_at, last_refreshed_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (vehicle_id) DO UPDATE
         SET encrypted_tokens = EXCLUDED.encrypted_tokens,
             last_refreshed_at = now()",
    )
    .bind(vehicle_id)
    .bind(&encrypted)
    .bind(new_tokens.created_at)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    tracing::debug!(vehicle_id = %vehicle_id, "rivian csrf session refreshed");
    Ok(new_tokens)
}

fn session_token_snapshot_changed(left: &RivianTokenBundle, right: &RivianTokenBundle) -> bool {
    left.app_session_token != right.app_session_token
        || left.user_session_token != right.user_session_token
        || left.csrf_token != right.csrf_token
        || left.created_at != right.created_at
}

pub(crate) async fn load_vehicle_tokens(
    vehicle_id: Uuid,
    pool: &PgPool,
    age_key: &str,
) -> Result<(String, RivianTokenBundle)> {
    let identity = age_key
        .parse::<age::x25519::Identity>()
        .map_err(|e| anyhow!("bad age key: {e}"))?;

    let row = sqlx::query_as::<_, (String, Vec<u8>)>(
        "SELECT v.rivian_vehicle_id, c.encrypted_tokens
         FROM riviamigo.vehicles v
         JOIN riviamigo.vehicle_credentials c ON c.vehicle_id = v.id
         WHERE v.id = $1",
    )
    .bind(vehicle_id)
    .fetch_optional(pool)
    .await?
    .ok_or(CredentialsMissing { vehicle_id })?;

    let (rivian_vehicle_id, encrypted_tokens) = row;
    let tokens = decrypt_tokens(&encrypted_tokens, &identity)
        .map_err(|e| anyhow!("failed to decrypt Rivian credentials: {e}"))?;
    tokens
        .validate()
        .map_err(|e| anyhow!("Rivian credential bundle is invalid: {e}"))?;

    Ok((rivian_vehicle_id, tokens))
}

async fn with_vehicle_auth_retry<T, F>(
    vehicle_id: Uuid,
    pool: &PgPool,
    client: &reqwest::Client,
    age_key: &str,
    operation_name: &'static str,
    mut operation: F,
) -> Result<T>
where
    for<'a> F: FnMut(
        &'a str,
        &'a RivianTokenBundle,
        &'a PgPool,
        &'a reqwest::Client,
    ) -> BoxFuture<'a, Result<T>>,
{
    let (rivian_vehicle_id, current_tokens) =
        load_vehicle_tokens(vehicle_id, pool, age_key).await?;

    match operation(&rivian_vehicle_id, &current_tokens, pool, client).await {
        Ok(value) => {
            reset_auth_failure_counter(pool, vehicle_id).await;
            Ok(value)
        }
        Err(error) if is_auth_error(&error) => {
            // CSRF/app-session may have expired — rotate them and retry once.
            // This mirrors the HA integration's RivianExpiredTokenError handler.
            // The access token itself is long-lived and is never refreshed here.
            tracing::debug!(
                vehicle_id = %vehicle_id,
                operation = operation_name,
                "rivian auth rejected; rotating csrf and retrying"
            );

            let refreshed_tokens =
                match try_refresh_csrf(vehicle_id, &current_tokens, client, pool, age_key).await {
                    Ok(tokens) => tokens,
                    Err(refresh_error) => {
                        // The caller that receives this error logs the failure
                        // once; this line only records the refresh step.
                        tracing::debug!(
                            vehicle_id = %vehicle_id,
                            operation = operation_name,
                            error = ?refresh_error,
                            "rivian csrf refresh failed"
                        );
                        record_auth_failure(pool, vehicle_id, &refresh_error.to_string()).await;
                        return Err(refresh_error);
                    }
                };

            match operation(&rivian_vehicle_id, &refreshed_tokens, pool, client).await {
                Ok(value) => {
                    reset_auth_failure_counter(pool, vehicle_id).await;
                    Ok(value)
                }
                Err(retry_error) if is_auth_error(&retry_error) => {
                    // Transient 401s can survive a single CSRF refresh.  Don't
                    // flip needs_reauth on the first occurrence — only after we
                    // see this happen consecutively over a meaningful window.
                    tracing::debug!(
                        vehicle_id = %vehicle_id,
                        operation = operation_name,
                        "rivian operation still unauthenticated after csrf refresh"
                    );
                    record_auth_failure(pool, vehicle_id, &retry_error.to_string()).await;
                    Err(retry_error)
                }
                Err(other) => Err(other),
            }
        }
        Err(error) => Err(error),
    }
}

/// Threshold for flipping auth_state to `needs_reauth`.  A single transient
/// 401 is recoverable via the CSRF rotation that already ran; we only mark
/// the credentials as dead once we've seen repeated post-rotation failures.
const NEEDS_REAUTH_FAILURE_THRESHOLD: i32 = 3;

/// Increment the consecutive-failure counter.  Flip `auth_state` to
/// `needs_reauth` only after the counter crosses the threshold.
async fn record_auth_failure(pool: &PgPool, vehicle_id: Uuid, reason: &str) {
    let updated: Option<i32> = match sqlx::query_scalar(
        r#"INSERT INTO riviamigo.vehicle_runtime_state
               (vehicle_id, consecutive_auth_failures, last_auth_failure_at, updated_at)
           VALUES ($1, 1, now(), now())
           ON CONFLICT (vehicle_id) DO UPDATE
               SET consecutive_auth_failures = vehicle_runtime_state.consecutive_auth_failures + 1,
                   last_auth_failure_at = now(),
                   updated_at = now()
           RETURNING consecutive_auth_failures"#,
    )
    .bind(vehicle_id)
    .fetch_optional(pool)
    .await
    {
        Ok(value) => value,
        Err(error) => {
            tracing::warn!(
                vehicle_id = %vehicle_id,
                error = %error,
                "rivian auth failure counter update failed"
            );
            None
        }
    };

    let count = updated.unwrap_or(1);
    tracing::debug!(
        vehicle_id = %vehicle_id,
        consecutive_auth_failures = count,
        "rivian auth failure counted"
    );

    if count == NEEDS_REAUTH_FAILURE_THRESHOLD {
        // Logged once per incident: the counter crosses the threshold here and
        // only resets after a successful call.
        tracing::warn!(
            vehicle_id = %vehicle_id,
            reason = "rivian_auth_expired",
            consecutive_auth_failures = count,
            "rivian reauthentication required"
        );
    }
    if count >= NEEDS_REAUTH_FAILURE_THRESHOLD {
        mark_needs_reauth(pool, vehicle_id, reason).await;
    }
}

async fn reset_auth_failure_counter(pool: &PgPool, vehicle_id: Uuid) {
    if let Err(error) = sqlx::query(
        "UPDATE riviamigo.vehicle_runtime_state
            SET consecutive_auth_failures = 0,
                last_auth_failure_at = NULL,
                updated_at = now()
          WHERE vehicle_id = $1
            AND consecutive_auth_failures <> 0",
    )
    .bind(vehicle_id)
    .execute(pool)
    .await
    {
        tracing::warn!(
            vehicle_id = %vehicle_id,
            error = %error,
            "rivian auth failure counter reset failed"
        );
    }
}

/// Write an auth-required state into `vehicle_runtime_state` while keeping
/// collector health separate from credential status.
async fn mark_needs_reauth(pool: &PgPool, vehicle_id: Uuid, reason: &str) {
    if let Err(error) = sqlx::query(
        r#"INSERT INTO riviamigo.vehicle_runtime_state
           (vehicle_id, is_online, worker_health, worker_health_msg, auth_state, auth_reason_code, updated_at)
           VALUES ($1, false, 'error', $2, 'needs_reauth', 'rivian_auth_expired', now())
           ON CONFLICT (vehicle_id) DO UPDATE
           SET is_online = false,
               worker_health = 'error',
               worker_health_msg = $2,
               auth_state = 'needs_reauth',
               auth_reason_code = 'rivian_auth_expired',
               updated_at = now()"#,
    )
    .bind(vehicle_id)
    .bind(reason)
    .execute(pool)
    .await
    {
        tracing::warn!(
            vehicle_id = %vehicle_id,
            error = %error,
            "rivian needs-reauth state write failed"
        );
    }
}

// ── Stewardship counter ──────────────────────────────────────────────────────

pub async fn increment_poll_counter(pool: &PgPool, vehicle_id: Uuid) {
    let today = Utc::now().date_naive();
    // Best-effort metric on every outbound call. A failing database also fails
    // the call itself, which is logged once by its caller, so this stays at
    // DEBUG to avoid a warning per request during an outage.
    if let Err(error) = sqlx::query(
        "INSERT INTO riviamigo.rivian_stewardship_counters
             (vehicle_id, day, outbound_graphql_requests)
         VALUES ($1, $2, 1)
         ON CONFLICT (vehicle_id, day)
         DO UPDATE SET outbound_graphql_requests =
             rivian_stewardship_counters.outbound_graphql_requests + 1",
    )
    .bind(vehicle_id)
    .bind(today)
    .execute(pool)
    .await
    {
        tracing::debug!(
            vehicle_id = %vehicle_id,
            error = %error,
            "rivian stewardship counter update failed"
        );
    }
}

// ── Vehicle enrichment (getUserInfo static fields) ───────────────────────────

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UserInfoEnrichmentData {
    current_user: Option<CurrentUserEnrichment>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CurrentUserEnrichment {
    vehicles: Option<Vec<VehicleEnrichmentItem>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VehicleEnrichmentItem {
    id: String,
    vin: Option<String>,
    vehicle: Option<VehicleEnrichmentDetails>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VehicleEnrichmentDetails {
    mobile_configuration: Option<MobileConfiguration>,
    vehicle_state: Option<VehicleStateEnrichment>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MobileConfiguration {
    trim_option: Option<MobileConfigOption>,
    #[allow(dead_code)]
    exterior_color_option: Option<MobileConfigOption>,
    interior_color_option: Option<MobileConfigOption>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
struct MobileConfigOption {
    option_id: Option<String>,
    option_name: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VehicleStateEnrichment {
    #[serde(rename = "supportedFeatures")]
    supported_features: Option<Vec<SupportedFeature>>,
}

/// API response shape — `status` field is received from Rivian but not used locally.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
struct SupportedFeature {
    name: Option<String>,
    status: Option<String>,
}

/// Fetch the VIN and static configuration fields and upsert into `vehicles`.
pub async fn fetch_vehicle_enrichment(
    rivian_vehicle_id: &str,
    vehicle_id: Uuid,
    pool: &PgPool,
    client: &reqwest::Client,
    tokens: &RivianTokenBundle,
) -> Result<()> {
    let item = request_vehicle_enrichment(rivian_vehicle_id, client, tokens, GATEWAY_URL).await?;
    save_vehicle_enrichment(pool, vehicle_id, item.vehicle, item.vin.as_deref()).await?;

    increment_poll_counter(pool, vehicle_id).await;
    tracing::debug!(vehicle_id=%vehicle_id, "vehicle enrichment upserted");
    Ok(())
}

async fn request_vehicle_enrichment(
    rivian_vehicle_id: &str,
    client: &reqwest::Client,
    tokens: &RivianTokenBundle,
    gateway_url: &str,
) -> Result<VehicleEnrichmentItem> {
    const Q: &str = r#"
        query getUserInfo {
          currentUser {
            vehicles {
              id
              vin
              vehicle {
                mobileConfiguration {
                  trimOption          { optionId optionName }
                  exteriorColorOption { optionId optionName }
                  interiorColorOption { optionId optionName }
                }
                vehicleState {
                  supportedFeatures {
                    name
                    status
                  }
                }
              }
            }
          }
        }
    "#;

    let data: UserInfoEnrichmentData = gql_request(
        client,
        gateway_url,
        tokens,
        "getUserInfo",
        Q,
        serde_json::Value::Null,
    )
    .await?;

    data.current_user
        .and_then(|u| u.vehicles)
        .unwrap_or_default()
        .into_iter()
        .find(|v| v.id == rivian_vehicle_id)
        .ok_or_else(|| {
            VehicleNotListed {
                rivian_vehicle_id: rivian_vehicle_id.to_owned(),
            }
            .into()
        })
}

async fn save_vehicle_enrichment(
    pool: &PgPool,
    vehicle_id: Uuid,
    details: Option<VehicleEnrichmentDetails>,
    vin: Option<&str>,
) -> Result<()> {
    let vin = crate::models::vehicle::normalized_vin(vin);
    let mobile_config = details
        .as_ref()
        .and_then(|d| d.mobile_configuration.as_ref());
    let interior_color = mobile_config
        .and_then(|m| m.interior_color_option.as_ref())
        .and_then(|o| o.option_name.clone());
    let trim = mobile_config
        .and_then(|m| m.trim_option.as_ref())
        .and_then(|o| o.option_name.clone());

    let features_json: Option<serde_json::Value> = details
        .and_then(|d| d.vehicle_state)
        .and_then(|state| state.supported_features)
        .map(|feats| {
            serde_json::Value::Array(
                feats
                    .into_iter()
                    .filter_map(|f| f.name)
                    .map(serde_json::Value::String)
                    .collect(),
            )
        });

    // `None` means the vehicle row was removed while enrichment was in flight.
    let saved_vin: Option<Option<String>> = sqlx::query_scalar(
        "UPDATE riviamigo.vehicles
         SET interior_color     = COALESCE($2, interior_color),
             trim               = COALESCE($3, trim),
             supported_features = COALESCE($4, supported_features),
             vin                = COALESCE($5, vin),
             updated_at         = now()
         WHERE id = $1
         RETURNING vin",
    )
    .bind(vehicle_id)
    .bind(interior_color)
    .bind(trim)
    .bind(features_json)
    .bind(vin)
    .fetch_optional(pool)
    .await?;

    // Model year is derived from the stored VIN at read time; report only
    // whether one is decodable, never the VIN itself.
    if let Some(saved_vin) = saved_vin {
        if saved_vin
            .as_deref()
            .and_then(crate::models::vehicle::model_year_from_vin)
            .is_none()
        {
            tracing::warn!(
                vehicle_id = %vehicle_id,
                reason = "no_decodable_vin",
                "vehicle model year unavailable"
            );
        }
    }
    Ok(())
}

// ── Wallboxes ─────────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WallboxesData {
    get_registered_wallboxes: Option<Vec<WallboxItem>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WallboxItem {
    wallbox_id: Option<String>,
    name: Option<String>,
    latitude: Option<f64>,
    longitude: Option<f64>,
    max_power: Option<serde_json::Value>,
    model: Option<String>,
    serial_number: Option<String>,
    #[serde(rename = "softwareVersion")]
    firmware_version: Option<String>,
    linked: Option<bool>,
}

/// Fetch registered home wallboxes and upsert into `riviamigo.wallboxes`.
pub async fn fetch_wallboxes(
    user_id: Uuid,
    vehicle_id: Uuid,
    pool: &PgPool,
    client: &reqwest::Client,
    tokens: &RivianTokenBundle,
) -> Result<()> {
    const Q: &str = r#"
        query getRegisteredWallboxes {
          getRegisteredWallboxes {
            wallboxId
            name
            latitude
            longitude
            maxPower
            model
            serialNumber
            softwareVersion
            linked
          }
        }
    "#;

    let data: WallboxesData = gql_request(
        client,
        GATEWAY_URL,
        tokens,
        "getRegisteredWallboxes",
        Q,
        serde_json::Value::Null,
    )
    .await?;

    let boxes = data.get_registered_wallboxes.unwrap_or_default();
    for wb in &boxes {
        let Some(wb_id) = &wb.wallbox_id else {
            continue;
        };
        sqlx::query(
            "INSERT INTO riviamigo.wallboxes
                 (user_id, rivian_wallbox_id, name, latitude, longitude,
                  max_power_kw, model, serial_number, firmware_version, linked)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
             ON CONFLICT (user_id, rivian_wallbox_id) DO UPDATE SET
                 name             = EXCLUDED.name,
                 latitude         = EXCLUDED.latitude,
                 longitude        = EXCLUDED.longitude,
                 max_power_kw     = EXCLUDED.max_power_kw,
                 model            = EXCLUDED.model,
                 serial_number    = EXCLUDED.serial_number,
                 firmware_version = EXCLUDED.firmware_version,
                 linked           = EXCLUDED.linked,
                 updated_at       = now()",
        )
        .bind(user_id)
        .bind(wb_id)
        .bind(&wb.name)
        .bind(wb.latitude)
        .bind(wb.longitude)
        .bind(json_number_as_f64(wb.max_power.as_ref()))
        .bind(&wb.model)
        .bind(&wb.serial_number)
        .bind(&wb.firmware_version)
        .bind(wb.linked)
        .execute(pool)
        .await?;
    }

    increment_poll_counter(pool, vehicle_id).await;
    tracing::debug!(vehicle_id = %vehicle_id, count = boxes.len(), "wallboxes upserted");
    Ok(())
}

pub async fn fetch_vehicle_enrichment_for_vehicle(
    vehicle_id: Uuid,
    pool: &PgPool,
    client: &reqwest::Client,
    age_key: &str,
) -> Result<()> {
    gated(pool, vehicle_id, op::VEHICLE_ENRICHMENT, || async move {
        with_vehicle_auth_retry(
            vehicle_id,
            pool,
            client,
            age_key,
            "fetch_vehicle_enrichment",
            move |rivian_vehicle_id, tokens, pool, client| {
                Box::pin(async move {
                    fetch_vehicle_enrichment(rivian_vehicle_id, vehicle_id, pool, client, tokens)
                        .await
                })
            },
        )
        .await
    })
    .await
}

pub async fn fetch_wallboxes_for_vehicle(
    user_id: Uuid,
    vehicle_id: Uuid,
    pool: &PgPool,
    client: &reqwest::Client,
    age_key: &str,
) -> Result<()> {
    gated(pool, vehicle_id, op::WALLBOXES, || async move {
        with_vehicle_auth_retry(
            vehicle_id,
            pool,
            client,
            age_key,
            "fetch_wallboxes",
            move |_rivian_vehicle_id, tokens, pool, client| {
                Box::pin(
                    async move { fetch_wallboxes(user_id, vehicle_id, pool, client, tokens).await },
                )
            },
        )
        .await
    })
    .await
}

// ── Charge session history ────────────────────────────────────────────────────

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct CompletedSessionsData {
    get_completed_session_summaries: Option<Vec<ChargeSessionSummaryPayload>>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
struct CompletedSessionItem {
    /// Rivian's own session identifier
    transaction_id: Option<String>,
    start_instant: Option<DateTime<Utc>>,
    end_instant: Option<DateTime<Utc>>,
    charger_type: Option<String>,
    currency_code: Option<String>,
    /// kWh added during the session
    total_energy_kwh: Option<f64>,
    /// km of range added
    range_added_km: Option<f64>,
    city: Option<String>,
    vehicle_id: Option<String>,
    vehicle_name: Option<String>,
    /// e.g. "Rivian", "Electrify America"
    vendor: Option<String>,
    /// Total billed amount in USD (Rivian network only)
    paid_total: Option<f64>,
    is_public: Option<bool>,
    /// SoC at session start (0–100)
    is_home_charger: Option<bool>,
    /// SoC at session end (0–100)
    is_roaming_network: Option<bool>,
    meta: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct LiveSessionHistoryData {
    get_live_session_history: Option<LiveSessionHistory>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct LiveSessionHistory {
    chart_data: Option<Vec<LiveCurvePoint>>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct LiveCurvePoint {
    kw: Option<f64>,
    time: Option<DateTime<Utc>>,
}

const RECENT_INCREMENTAL_INSERT_LOOKBACK_DAYS: i64 = 30;
const LIVE_CURVE_OVERLAP_MINUTES: i64 = 5;

async fn record_charge_history_sync_started(pool: &PgPool, vehicle_id: Uuid) {
    if let Err(error) = sqlx::query(
        r#"INSERT INTO riviamigo.vehicle_runtime_state
           (vehicle_id, last_charge_history_sync_at, updated_at)
           VALUES ($1, now(), now())
           ON CONFLICT (vehicle_id) DO UPDATE
           SET last_charge_history_sync_at = now(),
               updated_at = now()"#,
    )
    .bind(vehicle_id)
    .execute(pool)
    .await
    {
        tracing::warn!(
            vehicle_id = %vehicle_id,
            error = %error,
            "charge history sync start record failed"
        );
    }
}

async fn record_charge_history_sync_succeeded(pool: &PgPool, vehicle_id: Uuid) {
    if let Err(error) = sqlx::query(
        r#"INSERT INTO riviamigo.vehicle_runtime_state
           (vehicle_id, last_charge_history_sync_at, last_charge_history_success_at, updated_at)
           VALUES ($1, now(), now(), now())
           ON CONFLICT (vehicle_id) DO UPDATE
           SET last_charge_history_sync_at = now(),
               last_charge_history_success_at = now(),
               updated_at = now()"#,
    )
    .bind(vehicle_id)
    .execute(pool)
    .await
    {
        tracing::warn!(
            vehicle_id = %vehicle_id,
            error = %error,
            "charge history sync success record failed"
        );
    }
}

/// Fetch completed charge sessions from Rivian's charge history.
///
/// ## Modes
/// - **`full_backfill = false`** (post-session enrichment): enriches existing
///   local rows by matching on `rivian_session_id` then by start-time window.
///   Recent completed sessions without a local match are inserted so missed
///   telemetry sessions can still land in the canonical charging history.
/// - **`full_backfill = true`** (first-start backfill): additionally INSERTs
///   sessions that have no local match at all, tagged with `source = 'rivian_api'`.
///   Paginates until the API returns fewer than `PAGE_SIZE` results (cap: 50 pages).
///   Before applying a non-empty history it removes API-only sessions that
///   Rivian places on other vehicles
///   ([`charge_sessions::remove_other_vehicle_api_sessions`]).
pub async fn fetch_charge_history(
    rivian_vehicle_id: &str,
    vehicle_id: Uuid,
    pool: &PgPool,
    client: &reqwest::Client,
    tokens: &RivianTokenBundle,
) -> Result<usize> {
    fetch_charge_history_inner_v2(rivian_vehicle_id, vehicle_id, false, pool, client, tokens).await
}

pub async fn fetch_charge_history_for_vehicle(
    vehicle_id: Uuid,
    pool: &PgPool,
    client: &reqwest::Client,
    age_key: &str,
) -> Result<usize> {
    gated(pool, vehicle_id, op::CHARGE_HISTORY, || async move {
        record_charge_history_sync_started(pool, vehicle_id).await;
        let result = with_vehicle_auth_retry(
            vehicle_id,
            pool,
            client,
            age_key,
            "fetch_charge_history",
            move |rivian_vehicle_id, tokens, pool, client| {
                Box::pin(async move {
                    fetch_charge_history(rivian_vehicle_id, vehicle_id, pool, client, tokens).await
                })
            },
        )
        .await;

        if result.is_ok() {
            record_charge_history_sync_succeeded(pool, vehicle_id).await;
        }

        result
    })
    .await
}

/// Same as [`fetch_charge_history`] but inserts new sessions from the API that
/// have no local counterpart (for the first-start full backfill flow).
pub async fn fetch_charge_history_full(
    rivian_vehicle_id: &str,
    vehicle_id: Uuid,
    pool: &PgPool,
    client: &reqwest::Client,
    tokens: &RivianTokenBundle,
) -> Result<usize> {
    let reconciled =
        fetch_charge_history_inner_v2(rivian_vehicle_id, vehicle_id, true, pool, client, tokens)
            .await?;
    account_access::record_allowed(pool, vehicle_id, op::CHARGE_HISTORY).await;
    Ok(reconciled)
}

async fn fetch_charge_history_inner_v2(
    rivian_vehicle_id: &str,
    vehicle_id: Uuid,
    full_backfill: bool,
    pool: &PgPool,
    client: &reqwest::Client,
    tokens: &RivianTokenBundle,
) -> Result<usize> {
    // Hold a distributed per-vehicle transaction lock across the upstream fetch
    // and reconciliation writes. SQLx rolls back a dropped transaction before
    // reusing its pooled connection, so cancellation cannot leak the lock.
    let mut lock_transaction = pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("rivian-charge-history:{vehicle_id}"))
        .execute(&mut *lock_transaction)
        .await?;

    let result = fetch_charge_history_locked(
        rivian_vehicle_id,
        vehicle_id,
        full_backfill,
        pool,
        client,
        tokens,
    )
    .await;
    if let Err(error) = lock_transaction.rollback().await {
        if result.is_ok() {
            // Returned to the caller, which logs it once.
            return Err(anyhow!(
                "failed to release charge-history transaction lock: {error}"
            ));
        }
        tracing::error!(
            vehicle_id = %vehicle_id,
            error = %error,
            "charge history lock release failed"
        );
    }

    result
}

async fn fetch_charge_history_locked(
    rivian_vehicle_id: &str,
    vehicle_id: Uuid,
    full_backfill: bool,
    pool: &PgPool,
    client: &reqwest::Client,
    tokens: &RivianTokenBundle,
) -> Result<usize> {
    const Q: &str = r#"
        query getCompletedSessionSummaries {
          getCompletedSessionSummaries {
            transactionId
            startInstant
            endInstant
            totalEnergyKwh
            rangeAddedKm
            vendor
            paidTotal
            chargerType
            currencyCode
            city
            vehicleId
            vehicleName
            isPublic
            isHomeCharger
            isRoamingNetwork
            meta {
              transactionIdGroupingKey
              dataSources
            }
          }
        }
    "#;

    let data: CompletedSessionsData = gql_request(
        client,
        GATEWAY_URL,
        tokens,
        "getCompletedSessionSummaries",
        Q,
        serde_json::Value::Null,
    )
    .await?;

    increment_poll_counter(pool, vehicle_id).await;

    let insert_policy = if full_backfill {
        UnmatchedInsertPolicy::Always
    } else {
        UnmatchedInsertPolicy::RecentOnly {
            now: Utc::now(),
            lookback_days: RECENT_INCREMENTAL_INSERT_LOOKBACK_DAYS,
        }
    };

    let mut total_processed = 0usize;
    let mut total_linked = 0usize;
    let mut payloads_reused = 0usize;
    let mut payloads_inserted = 0usize;
    let mut payloads_repaired = 0usize;
    let mut payloads_evidence_expired = 0usize;
    let mut payload_audit_failures = 0usize;
    let mut payload_audit_error_sample: Option<String> = None;
    let summaries = data.get_completed_session_summaries.unwrap_or_default();
    // A full backfill first drops sessions Rivian places on other vehicles.
    // It runs under this vehicle's lock and only once Rivian has returned its
    // history, so any of this vehicle's own sessions caught up in them are
    // re-created from that history below.
    if full_backfill && !summaries.is_empty() {
        charge_sessions::remove_other_vehicle_api_sessions(pool, vehicle_id).await?;
    }
    // A foreign summary in this response proves the Rivian account has other
    // vehicles, so an unidentified summary cannot be attributed safely.
    let response_has_foreign = summaries.iter().any(|summary| {
        summary.vehicle_match(rivian_vehicle_id) == charge_sessions::SummaryVehicleMatch::Foreign
    });
    let allow_unidentified = !summaries.is_empty()
        && !response_has_foreign
        && charge_sessions::vehicles_accepting_unidentified_summaries(pool, Some(vehicle_id))
            .await?
            .contains(&vehicle_id);
    let mut attribution = charge_sessions::SummaryAttributionCounts::default();
    for summary in &summaries {
        if !attribution.admit(summary.vehicle_match(rivian_vehicle_id), allow_unidentified) {
            continue;
        }

        let payload = serde_json::to_value(summary).unwrap_or_else(|_| serde_json::json!({}));
        let payload_ref = match record_charge_payload_with_ref(
            pool,
            vehicle_id,
            "getCompletedSessionSummaries",
            summary.transaction_id.as_deref(),
            summary.vehicle_id.as_deref(),
            payload,
        )
        .await
        {
            Ok(ChargePayloadRecordOutcome::Recorded {
                payload_ref,
                repaired,
            }) => {
                if repaired {
                    payloads_repaired += 1;
                }
                if payload_ref.unchanged {
                    payloads_reused += 1;
                } else {
                    payloads_inserted += 1;
                }
                Some(payload_ref)
            }
            Ok(ChargePayloadRecordOutcome::EvidenceExpired) => {
                payloads_evidence_expired += 1;
                None
            }
            Err(_error) => {
                payload_audit_failures += 1;
                if payload_audit_error_sample.is_none() {
                    payload_audit_error_sample = Some(safe_charge_audit_error(&_error));
                }
                None
            }
        };

        let already_linked_session = unchanged_linked_session(payload_ref);
        let matched_session_id = if let Some(session_id) = already_linked_session {
            Some(session_id)
        } else {
            charge_sessions::reconcile_completed_session_summary(
                pool,
                vehicle_id,
                summary,
                insert_policy,
                payload_ref,
            )
            .await?
        };

        if let (Some(payload_ref), Some(session_id)) = (
            payload_ref.filter(|_| already_linked_session.is_none()),
            matched_session_id,
        ) {
            sqlx::query(
                "UPDATE riviamigo.rivian_charge_payloads
                 SET charge_session_id = $2
                 WHERE id = $1
                   AND charge_session_id IS DISTINCT FROM $2",
            )
            .bind(payload_ref.payload_id)
            .bind(session_id)
            .execute(pool)
            .await?;
        }

        if let Some(session_id) = matched_session_id.filter(|_| already_linked_session.is_none()) {
            total_linked += 1;
            let _ = crate::services::cost::recompute_charge_session_cost(pool, session_id).await?;
        }

        total_processed += 1;
    }

    attribution.log(Some(vehicle_id), "charge history sync");
    if payloads_repaired > 0 || payload_audit_failures > 0 {
        tracing::warn!(
            vehicle_id = %vehicle_id,
            payloads_repaired,
            payload_audit_failures,
            error_sample = payload_audit_error_sample.as_deref().unwrap_or("none"),
            "charge history payload audit needed repair"
        );
    }
    if payloads_evidence_expired > 0 {
        // Retention expiry recurs on every sync that revisits an old session.
        tracing::debug!(
            vehicle_id = %vehicle_id,
            payloads_evidence_expired,
            "charge history retained payload evidence expired"
        );
    }

    tracing::debug!(
        vehicle_id=%vehicle_id,
        total_processed,
        total_linked,
        payloads_inserted,
        payloads_reused,
        full_backfill,
        "charge history synced"
    );

    Ok(total_processed)
}

fn unchanged_linked_session(payload_ref: Option<ChargeSessionPayloadRef>) -> Option<Uuid> {
    payload_ref.and_then(|payload| {
        if payload.unchanged {
            payload.charge_session_id
        } else {
            None
        }
    })
}

fn safe_charge_audit_error(error: &anyhow::Error) -> String {
    let text = error.to_string();
    let lower = text.to_ascii_lowercase();
    if [
        "payload",
        "fingerprint",
        "identity",
        "transaction",
        "vehicle",
    ]
    .iter()
    .any(|term| lower.contains(term))
    {
        return "sensitive_audit_error".to_owned();
    }
    text.chars().take(256).collect()
}

async fn record_charge_payload_with_ref(
    pool: &PgPool,
    vehicle_id: Uuid,
    operation: &str,
    rivian_transaction_id: Option<&str>,
    rivian_vehicle_id: Option<&str>,
    payload: serde_json::Value,
) -> Result<ChargePayloadRecordOutcome> {
    let mut tx = pool.begin().await?;
    let (identity_key, fingerprint) = sqlx::query_as::<_, (Vec<u8>, Vec<u8>)>(
        r#"SELECT
               riviamigo.charge_payload_identity_key(
                   $1::uuid, $2, $3, $4,
                   riviamigo.charge_payload_fingerprint($5::jsonb)
               ),
               riviamigo.charge_payload_fingerprint($5::jsonb)"#,
    )
    .bind(vehicle_id)
    .bind(operation)
    .bind(rivian_transaction_id)
    .bind(rivian_vehicle_id)
    .bind(&payload)
    .fetch_one(&mut *tx)
    .await?;

    let identity = sqlx::query_as::<_, (String, Vec<u8>, Uuid, Option<Uuid>)>(
        r#"SELECT operation, payload_fingerprint, vehicle_id, canonical_payload_id
           FROM riviamigo.rivian_charge_payload_identities
           WHERE identity_key = $1
           FOR UPDATE"#,
    )
    .bind(&identity_key)
    .fetch_optional(&mut *tx)
    .await?;

    if let Some((identity_operation, identity_fingerprint, identity_vehicle, canonical_id)) =
        identity
    {
        if identity_vehicle != vehicle_id
            || identity_operation != operation
            || identity_fingerprint != fingerprint
        {
            return Err(anyhow!("charge payload identity metadata is inconsistent"));
        }

        let canonical = match canonical_id {
            Some(id) => {
                sqlx::query_as::<
                    _,
                    (
                        DateTime<Utc>,
                        Option<Uuid>,
                        Uuid,
                        String,
                        Option<String>,
                        Option<String>,
                        Option<Vec<u8>>,
                        bool,
                    ),
                >(
                    r#"SELECT payload.captured_at,
                          CASE WHEN cs.vehicle_id = payload.vehicle_id
                               THEN payload.charge_session_id ELSE NULL END,
                          payload.vehicle_id,
                          payload.operation, payload.rivian_transaction_id,
                          payload.rivian_vehicle_id, payload.payload_fingerprint,
                          (riviamigo.charge_payload_fingerprint(payload.payload) = $2)
                   FROM riviamigo.rivian_charge_payloads payload
                   LEFT JOIN riviamigo.charge_sessions cs
                     ON cs.id = payload.charge_session_id
                   WHERE payload.id = $1"#,
                )
                .bind(id)
                .bind(&fingerprint)
                .fetch_optional(&mut *tx)
                .await?
            }
            None => None,
        };
        let canonical_evidence_missing = canonical_id.is_none() || canonical.is_none();

        if let (
            Some(id),
            Some((
                captured_at,
                session_id,
                payload_vehicle,
                payload_operation,
                payload_transaction,
                payload_rivian_vehicle,
                stored_fingerprint,
                semantic_match,
            )),
        ) = (canonical_id, canonical)
        {
            if payload_vehicle == vehicle_id
                && payload_operation == operation
                && payload_transaction.as_deref() == rivian_transaction_id
                && payload_rivian_vehicle.as_deref() == rivian_vehicle_id
                && semantic_match
            {
                if stored_fingerprint.as_deref() != Some(fingerprint.as_slice()) {
                    sqlx::query("UPDATE riviamigo.rivian_charge_payloads SET payload_fingerprint = $2 WHERE id = $1")
                        .bind(id)
                        .bind(&fingerprint)
                        .execute(&mut *tx)
                        .await?;
                }
                tx.commit().await?;
                return Ok(ChargePayloadRecordOutcome::Recorded {
                    payload_ref: ChargeSessionPayloadRef {
                        payload_id: id,
                        captured_at,
                        charge_session_id: session_id,
                        unchanged: true,
                    },
                    repaired: false,
                });
            }
        }

        let survivor = find_exact_payload_survivor(
            &mut tx,
            vehicle_id,
            operation,
            rivian_transaction_id,
            rivian_vehicle_id,
            &fingerprint,
        )
        .await?;

        if let Some((payload_id, captured_at, charge_session_id)) = survivor {
            sqlx::query(
            "UPDATE riviamigo.rivian_charge_payloads SET payload_fingerprint = $2 WHERE id = $1",
        )
        .bind(payload_id)
        .bind(&fingerprint)
        .execute(&mut *tx)
        .await?;
            sqlx::query(
                "UPDATE riviamigo.rivian_charge_payload_identities
                 SET canonical_payload_id = $2
                 WHERE identity_key = $1",
            )
            .bind(&identity_key)
            .bind(payload_id)
            .execute(&mut *tx)
            .await?;
            if let Some(previous_payload_id) = canonical_id {
                repair_payload_aliases(&mut tx, previous_payload_id, payload_id, captured_at)
                    .await?;
            }
            tx.commit().await?;
            return Ok(ChargePayloadRecordOutcome::Recorded {
                payload_ref: ChargeSessionPayloadRef {
                    payload_id,
                    captured_at,
                    charge_session_id,
                    unchanged: true,
                },
                repaired: true,
            });
        }

        if !canonical_evidence_missing {
            return Err(anyhow!("charge payload canonical evidence is inconsistent"));
        }

        clear_expired_payload_aliases(&mut tx, canonical_id).await?;
        sqlx::query(
            "UPDATE riviamigo.rivian_charge_payload_identities
             SET canonical_payload_id = NULL
             WHERE identity_key = $1",
        )
        .bind(&identity_key)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        return Ok(ChargePayloadRecordOutcome::EvidenceExpired);
    }

    // No durable identity exists yet. A historical payload can still be
    // claimed without inserting another JSON copy while the backfill worker
    // catches up.
    let survivor = find_exact_payload_survivor(
        &mut tx,
        vehicle_id,
        operation,
        rivian_transaction_id,
        rivian_vehicle_id,
        &fingerprint,
    )
    .await?;
    if let Some((payload_id, captured_at, charge_session_id)) = survivor {
        let won_identity = sqlx::query_scalar::<_, Vec<u8>>(
            "INSERT INTO riviamigo.rivian_charge_payload_identities
             (identity_key, vehicle_id, operation, payload_fingerprint, canonical_payload_id)
             VALUES ($1,$2,$3,$4,$5)
             ON CONFLICT (identity_key) DO NOTHING
             RETURNING identity_key",
        )
        .bind(&identity_key)
        .bind(vehicle_id)
        .bind(operation)
        .bind(&fingerprint)
        .bind(payload_id)
        .fetch_optional(&mut *tx)
        .await?
        .is_some();

        if !won_identity {
            let previous_payload_id: Option<Uuid> = sqlx::query_scalar(
                "SELECT canonical_payload_id
                 FROM riviamigo.rivian_charge_payload_identities
                 WHERE identity_key = $1
                 FOR UPDATE",
            )
            .bind(&identity_key)
            .fetch_one(&mut *tx)
            .await?;
            sqlx::query(
                "UPDATE riviamigo.rivian_charge_payload_identities
                 SET canonical_payload_id = $2
                 WHERE identity_key = $1",
            )
            .bind(&identity_key)
            .bind(payload_id)
            .execute(&mut *tx)
            .await?;
            if previous_payload_id.is_some_and(|previous| previous != payload_id) {
                repair_payload_aliases(
                    &mut tx,
                    previous_payload_id.expect("checked above"),
                    payload_id,
                    captured_at,
                )
                .await?;
            }
        }
        tx.commit().await?;
        return Ok(ChargePayloadRecordOutcome::Recorded {
            payload_ref: ChargeSessionPayloadRef {
                payload_id,
                captured_at,
                charge_session_id,
                unchanged: true,
            },
            repaired: !won_identity,
        });
    }

    let charge_session_id: Option<Uuid> = if let Some(transaction_id) = rivian_transaction_id {
        sqlx::query_scalar("SELECT cs.id FROM riviamigo.charge_sessions cs LEFT JOIN riviamigo.charge_session_external_aliases alias ON alias.charge_session_id = cs.id WHERE cs.vehicle_id = $1 AND (cs.rivian_session_id = $2 OR alias.external_id = $2) ORDER BY cs.started_at DESC LIMIT 1")
            .bind(vehicle_id).bind(transaction_id).fetch_optional(&mut *tx).await?
    } else {
        None
    };
    let payload_id = Uuid::new_v4();
    let captured_at = sqlx::query_as::<_, (DateTime<Utc>,)>("INSERT INTO riviamigo.rivian_charge_payloads (id, vehicle_id, charge_session_id, operation, rivian_transaction_id, rivian_vehicle_id, payload_fingerprint, payload) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING captured_at")
        .bind(payload_id).bind(vehicle_id).bind(charge_session_id).bind(operation).bind(rivian_transaction_id).bind(rivian_vehicle_id).bind(&fingerprint).bind(&payload).fetch_one(&mut *tx).await?.0;
    let won_identity = sqlx::query_scalar::<_, Vec<u8>>("INSERT INTO riviamigo.rivian_charge_payload_identities (identity_key, vehicle_id, operation, payload_fingerprint, canonical_payload_id) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (identity_key) DO NOTHING RETURNING identity_key")
        .bind(&identity_key).bind(vehicle_id).bind(operation).bind(&fingerprint).bind(payload_id).fetch_optional(&mut *tx).await?.is_some();
    if won_identity {
        tx.commit().await?;
        return Ok(ChargePayloadRecordOutcome::Recorded {
            payload_ref: ChargeSessionPayloadRef {
                payload_id,
                captured_at,
                charge_session_id,
                unchanged: false,
            },
            repaired: false,
        });
    }

    sqlx::query("DELETE FROM riviamigo.rivian_charge_payloads WHERE id = $1")
        .bind(payload_id)
        .execute(&mut *tx)
        .await?;
    let existing = sqlx::query_as::<_, (Option<Uuid>,)>(
        "SELECT canonical_payload_id
         FROM riviamigo.rivian_charge_payload_identities
         WHERE identity_key = $1
         FOR UPDATE",
    )
    .bind(&identity_key)
    .fetch_one(&mut *tx)
    .await?;
    let Some(existing_payload_id) = existing.0 else {
        tx.commit().await?;
        return Ok(ChargePayloadRecordOutcome::EvidenceExpired);
    };
    let existing = sqlx::query_as::<_, (DateTime<Utc>, Option<Uuid>)>(
        "SELECT payload.captured_at, payload.charge_session_id
         FROM riviamigo.rivian_charge_payloads payload
         WHERE payload.id = $1",
    )
    .bind(existing_payload_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((captured_at, charge_session_id)) = existing else {
        clear_expired_payload_aliases(&mut tx, Some(existing_payload_id)).await?;
        sqlx::query("UPDATE riviamigo.rivian_charge_payload_identities SET canonical_payload_id = NULL WHERE identity_key = $1")
            .bind(&identity_key)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        return Ok(ChargePayloadRecordOutcome::EvidenceExpired);
    };
    tx.commit().await?;
    Ok(ChargePayloadRecordOutcome::Recorded {
        payload_ref: ChargeSessionPayloadRef {
            payload_id: existing_payload_id,
            captured_at,
            charge_session_id,
            unchanged: true,
        },
        repaired: false,
    })
}

#[derive(Debug)]
enum ChargePayloadRecordOutcome {
    Recorded {
        payload_ref: ChargeSessionPayloadRef,
        repaired: bool,
    },
    /// The durable semantic identity remains, but retention has expired every
    /// matching JSON payload. The caller must continue normal session
    /// reconciliation without manufacturing replacement evidence.
    EvidenceExpired,
}

async fn find_exact_payload_survivor(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    vehicle_id: Uuid,
    operation: &str,
    rivian_transaction_id: Option<&str>,
    rivian_vehicle_id: Option<&str>,
    fingerprint: &[u8],
) -> Result<Option<(Uuid, DateTime<Utc>, Option<Uuid>)>> {
    Ok(sqlx::query_as::<_, (Uuid, DateTime<Utc>, Option<Uuid>)>(
        r#"SELECT payload.id, payload.captured_at,
                  CASE WHEN cs.vehicle_id = payload.vehicle_id
                       THEN payload.charge_session_id ELSE NULL END
           FROM riviamigo.rivian_charge_payloads payload
           LEFT JOIN riviamigo.charge_sessions cs ON cs.id = payload.charge_session_id
           WHERE payload.vehicle_id = $1 AND payload.operation = $2
             AND payload.rivian_transaction_id IS NOT DISTINCT FROM $3::text
             AND payload.rivian_vehicle_id IS NOT DISTINCT FROM $4::text
             AND riviamigo.charge_payload_fingerprint(payload.payload) = $5
           ORDER BY (payload.charge_session_id IS NOT NULL AND cs.vehicle_id = $1) DESC,
                    payload.captured_at, payload.id
           LIMIT 1 FOR UPDATE OF payload"#,
    )
    .bind(vehicle_id)
    .bind(operation)
    .bind(rivian_transaction_id)
    .bind(rivian_vehicle_id)
    .bind(fingerprint)
    .fetch_optional(&mut **tx)
    .await?)
}

async fn repair_payload_aliases(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    previous_payload_id: Uuid,
    replacement_payload_id: Uuid,
    replacement_captured_at: DateTime<Utc>,
) -> Result<()> {
    sqlx::query(
        "UPDATE riviamigo.charge_session_external_aliases
         SET latest_payload_id = $2,
             latest_payload_captured_at = $3
         WHERE latest_payload_id = $1",
    )
    .bind(previous_payload_id)
    .bind(replacement_payload_id)
    .bind(replacement_captured_at)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn clear_expired_payload_aliases(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    previous_payload_id: Option<Uuid>,
) -> Result<()> {
    if let Some(previous_payload_id) = previous_payload_id {
        sqlx::query(
            "UPDATE riviamigo.charge_session_external_aliases
             SET latest_payload_id = NULL,
                 latest_payload_captured_at = NULL
             WHERE latest_payload_id = $1",
        )
        .bind(previous_payload_id)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

const LIVE_SESSION_HISTORY_QUERY: &str = r#"
    query getLiveSessionHistory($vehicleId: ID!) {
      getLiveSessionHistory(vehicleId: $vehicleId) {
        chartData { kw time }
      }
    }
"#;

pub async fn fetch_live_session_history(
    rivian_vehicle_id: &str,
    vehicle_id: Uuid,
    active_session_id: Option<Uuid>,
    pool: &PgPool,
    client: &reqwest::Client,
    tokens: &RivianTokenBundle,
) -> Result<usize> {
    let data: LiveSessionHistoryData = gql_request(
        client,
        GATEWAY_URL,
        tokens,
        "getLiveSessionHistory",
        LIVE_SESSION_HISTORY_QUERY,
        serde_json::json!({ "vehicleId": rivian_vehicle_id }),
    )
    .await?;
    increment_poll_counter(pool, vehicle_id).await;

    let points = data
        .get_live_session_history
        .and_then(|history| history.chart_data)
        .unwrap_or_default();
    let latest_stored: Option<DateTime<Utc>> = sqlx::query_scalar(
        "SELECT MAX(ts) FROM riviamigo.rivian_charge_curve_points WHERE vehicle_id = $1",
    )
    .bind(vehicle_id)
    .fetch_one(pool)
    .await?;
    let cutoff =
        latest_stored.map(|latest| latest - chrono::Duration::minutes(LIVE_CURVE_OVERLAP_MINUTES));
    let records_received = points.len();
    let mut selected = points
        .into_iter()
        .filter_map(|point| point.time.map(|ts| (ts, point.kw)))
        .filter(|(ts, _)| cutoff.is_none_or(|cutoff| *ts >= cutoff))
        .collect::<Vec<_>>();
    selected.sort_by_key(|(ts, _)| *ts);
    if selected.is_empty() {
        tracing::debug!(
            vehicle_id=%vehicle_id,
            records_received,
            records_selected=0,
            curve_points_changed=0,
            "live charge curve unchanged"
        );
        return Ok(0);
    }

    let timestamps = selected.iter().map(|(ts, _)| *ts).collect::<Vec<_>>();
    let power = selected.iter().map(|(_, power)| *power).collect::<Vec<_>>();
    let actions = sqlx::query_scalar::<_, bool>(
        r#"INSERT INTO riviamigo.rivian_charge_curve_points
               (vehicle_id, charge_session_id, ts, power_kw)
           SELECT $1, $2, incoming.ts, incoming.power_kw
           FROM unnest($3::timestamptz[], $4::double precision[])
               AS incoming(ts, power_kw)
           ON CONFLICT (vehicle_id, ts)
           DO UPDATE SET
               charge_session_id = COALESCE(
                   rivian_charge_curve_points.charge_session_id,
                   EXCLUDED.charge_session_id
               ),
               power_kw = COALESCE(
                   EXCLUDED.power_kw,
                   rivian_charge_curve_points.power_kw
               )
           WHERE rivian_charge_curve_points.charge_session_id IS DISTINCT FROM
                     COALESCE(
                         rivian_charge_curve_points.charge_session_id,
                         EXCLUDED.charge_session_id
                     )
              OR rivian_charge_curve_points.power_kw IS DISTINCT FROM
                     COALESCE(
                         EXCLUDED.power_kw,
                         rivian_charge_curve_points.power_kw
                     )
           RETURNING xmax = 0"#,
    )
    .bind(vehicle_id)
    .bind(active_session_id)
    .bind(&timestamps)
    .bind(&power)
    .fetch_all(pool)
    .await?;

    tracing::debug!(
        vehicle_id=%vehicle_id,
        records_received,
        records_selected=selected.len(),
        curve_points_changed=actions.len(),
        "live charge curve synchronized"
    );

    Ok(actions.len())
}

pub async fn fetch_live_session_history_for_vehicle(
    vehicle_id: Uuid,
    active_session_id: Option<Uuid>,
    pool: &PgPool,
    client: &reqwest::Client,
    age_key: &str,
) -> Result<usize> {
    gated(pool, vehicle_id, op::LIVE_SESSION_HISTORY, || async move {
        with_vehicle_auth_retry(
            vehicle_id,
            pool,
            client,
            age_key,
            "fetch_live_session_history",
            move |rivian_vehicle_id, tokens, pool, client| {
                Box::pin(async move {
                    fetch_live_session_history(
                        rivian_vehicle_id,
                        vehicle_id,
                        active_session_id,
                        pool,
                        client,
                        tokens,
                    )
                    .await
                })
            },
        )
        .await
    })
    .await
}

// ── Charging schedule ─────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChargingScheduleData {
    get_vehicle: Option<VehicleChargingSchedules>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VehicleChargingSchedules {
    charging_schedules: Option<Vec<ChargePolicyItem>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChargePolicyItem {
    enabled: Option<bool>,
    start_time: Option<i32>,
    duration: Option<i32>,
    amperage: Option<f64>,
    location: Option<ChargingScheduleLocation>,
    week_days: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChargingScheduleLocation {
    latitude: Option<f64>,
    longitude: Option<f64>,
}

/// Fetch the vehicle's charging schedule and upsert into `charging_schedules`.
pub async fn fetch_charging_schedule(
    rivian_vehicle_id: &str,
    vehicle_id: Uuid,
    pool: &PgPool,
    client: &reqwest::Client,
    tokens: &RivianTokenBundle,
) -> Result<()> {
    const Q: &str = r#"
        query GetChargingSchedule($vehicleId: String!) {
          getVehicle(id: $vehicleId) {
            chargingSchedules {
              enabled
              startTime
              duration
              amperage
              location {
                latitude
                longitude
              }
              weekDays
            }
          }
        }
    "#;

    let vars = serde_json::json!({ "vehicleId": rivian_vehicle_id });
    let data: ChargingScheduleData =
        gql_request(client, GATEWAY_URL, tokens, "GetChargingSchedule", Q, vars).await?;

    let policy = data
        .get_vehicle
        .and_then(|s| s.charging_schedules)
        .and_then(|mut schedules| schedules.pop());

    if let Some(p) = policy {
        let week_days: Option<Vec<String>> = p.week_days;
        sqlx::query(
            "INSERT INTO riviamigo.charging_schedules
                 (vehicle_id, enabled, start_time_minutes, duration_minutes,
                  amperage, location_lat, location_lng, week_days, rivian_updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
             ON CONFLICT (vehicle_id) DO UPDATE SET
                 enabled            = EXCLUDED.enabled,
                 start_time_minutes = EXCLUDED.start_time_minutes,
                 duration_minutes   = EXCLUDED.duration_minutes,
                 amperage           = EXCLUDED.amperage,
                 location_lat       = EXCLUDED.location_lat,
                 location_lng       = EXCLUDED.location_lng,
                 week_days          = EXCLUDED.week_days,
                 rivian_updated_at  = EXCLUDED.rivian_updated_at,
                 updated_at         = now()",
        )
        .bind(vehicle_id)
        .bind(p.enabled.unwrap_or(false))
        .bind(p.start_time)
        .bind(p.duration)
        .bind(p.amperage)
        .bind(p.location.as_ref().and_then(|l| l.latitude))
        .bind(p.location.as_ref().and_then(|l| l.longitude))
        .bind(week_days.as_deref())
        .bind(Option::<DateTime<Utc>>::None)
        .execute(pool)
        .await?;
    }

    increment_poll_counter(pool, vehicle_id).await;
    tracing::debug!(vehicle_id=%vehicle_id, "charging schedule upserted");
    Ok(())
}

pub async fn fetch_charging_schedule_for_vehicle(
    vehicle_id: Uuid,
    pool: &PgPool,
    client: &reqwest::Client,
    age_key: &str,
) -> Result<()> {
    gated(pool, vehicle_id, op::CHARGING_SCHEDULE, || async move {
        with_vehicle_auth_retry(
            vehicle_id,
            pool,
            client,
            age_key,
            "fetch_charging_schedule",
            move |rivian_vehicle_id, tokens, pool, client| {
                Box::pin(async move {
                    fetch_charging_schedule(rivian_vehicle_id, vehicle_id, pool, client, tokens)
                        .await
                })
            },
        )
        .await
    })
    .await
}

// ── Departure schedules ───────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DepartureSchedulesData {
    get_departure_schedules: Option<Vec<DepartureScheduleItem>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DepartureScheduleItem {
    id: Option<String>,
    name: Option<String>,
    enabled: Option<bool>,
    occurrence: Option<serde_json::Value>,
    preconditioning_settings: Option<serde_json::Value>,
}

/// Fetch departure/preconditioning schedules and upsert into `departure_schedules`.
pub async fn fetch_departure_schedules(
    rivian_vehicle_id: &str,
    vehicle_id: Uuid,
    pool: &PgPool,
    client: &reqwest::Client,
    tokens: &RivianTokenBundle,
) -> Result<()> {
    const Q: &str = r#"
        query getDepartureSchedules($vehicleId: String!) {
          getDepartureSchedules(vehicleId: $vehicleId) {
            id
            name
            enabled
            occurrence
            preconditioningSettings
          }
        }
    "#;

    let vars = serde_json::json!({ "vehicleId": rivian_vehicle_id });
    let data: DepartureSchedulesData = gql_request(
        client,
        GATEWAY_URL,
        tokens,
        "getDepartureSchedules",
        Q,
        vars,
    )
    .await?;

    for sched in data.get_departure_schedules.unwrap_or_default() {
        let Some(rivian_id) = &sched.id else { continue };
        sqlx::query(
            "INSERT INTO riviamigo.departure_schedules
                 (vehicle_id, rivian_schedule_id, name, enabled,
                  occurrence, comfort_settings)
             VALUES ($1,$2,$3,$4,$5,$6)
             ON CONFLICT (vehicle_id, rivian_schedule_id) DO UPDATE SET
                 name             = EXCLUDED.name,
                 enabled          = EXCLUDED.enabled,
                 occurrence       = EXCLUDED.occurrence,
                 comfort_settings = EXCLUDED.comfort_settings,
                 updated_at       = now()",
        )
        .bind(vehicle_id)
        .bind(rivian_id)
        .bind(&sched.name)
        .bind(sched.enabled.unwrap_or(false))
        .bind(&sched.occurrence)
        .bind(&sched.preconditioning_settings)
        .execute(pool)
        .await?;
    }

    increment_poll_counter(pool, vehicle_id).await;
    tracing::debug!(vehicle_id=%vehicle_id, "departure schedules upserted");
    Ok(())
}

// ── OTA details ───────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OtaDetailsData {
    get_ota_update_details: Option<OtaDetailsPayload>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OtaDetailsPayload {
    release_notes_url: Option<String>,
}

/// Fetch OTA update details and store the release notes URL in `vehicles`.
pub async fn fetch_ota_details(
    rivian_vehicle_id: &str,
    vehicle_id: Uuid,
    pool: &PgPool,
    client: &reqwest::Client,
    tokens: &RivianTokenBundle,
) -> Result<()> {
    const Q: &str = r#"
        query getOTAUpdateDetails($vehicleId: String!) {
          getOTAUpdateDetails(vehicleId: $vehicleId) {
            releaseNotesUrl
          }
        }
    "#;

    let vars = serde_json::json!({ "vehicleId": rivian_vehicle_id });
    let data: OtaDetailsData =
        gql_request(client, GATEWAY_URL, tokens, "getOTAUpdateDetails", Q, vars).await?;

    let url = data
        .get_ota_update_details
        .and_then(|d| d.release_notes_url);

    if let Some(ref url) = url {
        sqlx::query(
            "UPDATE riviamigo.vehicles SET ota_release_notes_url = $2, updated_at = now() WHERE id = $1",
        )
        .bind(vehicle_id)
        .bind(url)
        .execute(pool)
        .await?;
    }

    increment_poll_counter(pool, vehicle_id).await;
    // The release notes URL is not logged: it is provider output and may carry a query string.
    tracing::debug!(
        vehicle_id = %vehicle_id,
        release_notes_present = url.is_some(),
        "ota details upserted"
    );
    Ok(())
}

// ── Charging schedule mutation ────────────────────────────────────────────────

/// Input for creating or updating the charging schedule.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChargingScheduleInput {
    pub enabled: bool,
    pub start_time_minutes: Option<i32>,
    pub duration_minutes: Option<i32>,
    pub amperage: Option<f64>,
    pub location_lat: Option<f64>,
    pub location_lng: Option<f64>,
    pub week_days: Option<Vec<String>>,
}

/// Mutation response — field received from Rivian but success is inferred from HTTP status.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
struct MutateChargingScheduleData {
    update_vehicle_charging_settings: Option<serde_json::Value>,
}

/// Send the `updateVehicleChargingSettings` mutation to Rivian and upsert
/// the result into `charging_schedules`.
pub async fn mutate_charging_schedule(
    rivian_vehicle_id: &str,
    vehicle_id: Uuid,
    input: &ChargingScheduleInput,
    pool: &PgPool,
    client: &reqwest::Client,
    tokens: &RivianTokenBundle,
) -> Result<()> {
    const M: &str = r#"
        mutation updateVehicleChargingSettings($vehicleId: String!, $chargePolicy: ChargePolicyInput!) {
          updateVehicleChargingSettings(vehicleId: $vehicleId, chargePolicy: $chargePolicy) {
            __typename
          }
        }
    "#;

    let policy = serde_json::json!({
        "enabled": input.enabled,
        "startTime": input.start_time_minutes,
        "duration": input.duration_minutes,
        "amperage": input.amperage,
        "latitude": input.location_lat,
        "longitude": input.location_lng,
        "weekDays": input.week_days,
    });
    let vars = serde_json::json!({
        "vehicleId": rivian_vehicle_id,
        "chargePolicy": policy,
    });

    let _: MutateChargingScheduleData = gql_request(
        client,
        GATEWAY_URL,
        tokens,
        "updateVehicleChargingSettings",
        M,
        vars,
    )
    .await?;

    increment_poll_counter(pool, vehicle_id).await;

    // Refresh from API to pick up server-side normalisation.
    fetch_charging_schedule(rivian_vehicle_id, vehicle_id, pool, client, tokens).await
}

pub async fn mutate_charging_schedule_for_vehicle(
    vehicle_id: Uuid,
    input: &ChargingScheduleInput,
    pool: &PgPool,
    client: &reqwest::Client,
    age_key: &str,
) -> Result<()> {
    let input = input.clone();
    with_vehicle_auth_retry(
        vehicle_id,
        pool,
        client,
        age_key,
        "mutate_charging_schedule",
        move |rivian_vehicle_id, tokens, pool, client| {
            let input = input.clone();
            Box::pin(async move {
                mutate_charging_schedule(
                    rivian_vehicle_id,
                    vehicle_id,
                    &input,
                    pool,
                    client,
                    tokens,
                )
                .await
            })
        },
    )
    .await?;
    // The mutation re-reads the schedule, so the background read works again.
    account_access::record_allowed(pool, vehicle_id, op::CHARGING_SCHEDULE).await;
    Ok(())
}

// ── Departure schedule mutations ──────────────────────────────────────────────

/// Input for creating or updating a departure schedule.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DepartureScheduleInput {
    pub name: Option<String>,
    pub enabled: bool,
    pub occurrence: Option<serde_json::Value>,
    pub comfort_settings: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateDepartureData {
    create_departure_schedule: Option<CreatedDeparture>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreatedDeparture {
    id: Option<String>,
}

/// Create a new departure schedule on Rivian and insert into the DB.
/// Returns the Rivian schedule id.
pub async fn create_departure_schedule(
    rivian_vehicle_id: &str,
    vehicle_id: Uuid,
    input: &DepartureScheduleInput,
    pool: &PgPool,
    client: &reqwest::Client,
    tokens: &RivianTokenBundle,
) -> Result<String> {
    const M: &str = r#"
        mutation createDepartureSchedule($vehicleId: String!, $input: DepartureScheduleInput!) {
          createDepartureSchedule(vehicleId: $vehicleId, input: $input) {
            id
          }
        }
    "#;

    let vars = serde_json::json!({
        "vehicleId": rivian_vehicle_id,
        "input": {
            "name": input.name,
            "enabled": input.enabled,
            "occurrence": input.occurrence,
            "preconditioningSettings": input.comfort_settings,
        },
    });

    let data: CreateDepartureData = gql_request(
        client,
        GATEWAY_URL,
        tokens,
        "createDepartureSchedule",
        M,
        vars,
    )
    .await?;

    increment_poll_counter(pool, vehicle_id).await;

    let rivian_id = data
        .create_departure_schedule
        .and_then(|d| d.id)
        .ok_or_else(|| anyhow!("createDepartureSchedule returned no id"))?;

    sqlx::query(
        "INSERT INTO riviamigo.departure_schedules
             (vehicle_id, rivian_schedule_id, name, enabled, occurrence, comfort_settings)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (vehicle_id, rivian_schedule_id) DO UPDATE SET
             name             = EXCLUDED.name,
             enabled          = EXCLUDED.enabled,
             occurrence       = EXCLUDED.occurrence,
             comfort_settings = EXCLUDED.comfort_settings,
             updated_at       = now()",
    )
    .bind(vehicle_id)
    .bind(&rivian_id)
    .bind(&input.name)
    .bind(input.enabled)
    .bind(&input.occurrence)
    .bind(&input.comfort_settings)
    .execute(pool)
    .await?;

    Ok(rivian_id)
}

pub async fn create_departure_schedule_for_vehicle(
    vehicle_id: Uuid,
    input: &DepartureScheduleInput,
    pool: &PgPool,
    client: &reqwest::Client,
    age_key: &str,
) -> Result<String> {
    let input = input.clone();
    with_vehicle_auth_retry(
        vehicle_id,
        pool,
        client,
        age_key,
        "create_departure_schedule",
        move |rivian_vehicle_id, tokens, pool, client| {
            let input = input.clone();
            Box::pin(async move {
                create_departure_schedule(
                    rivian_vehicle_id,
                    vehicle_id,
                    &input,
                    pool,
                    client,
                    tokens,
                )
                .await
            })
        },
    )
    .await
}

/// Mutation response — field received from Rivian but success is inferred from HTTP status.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
struct UpdateDepartureData {
    update_departure_schedule: Option<serde_json::Value>,
}

/// Update an existing departure schedule on Rivian and in the DB.
pub async fn update_departure_schedule(
    rivian_vehicle_id: &str,
    vehicle_id: Uuid,
    rivian_schedule_id: &str,
    input: &DepartureScheduleInput,
    pool: &PgPool,
    client: &reqwest::Client,
    tokens: &RivianTokenBundle,
) -> Result<()> {
    const M: &str = r#"
        mutation updateDepartureSchedule($vehicleId: String!, $scheduleId: String!, $input: DepartureScheduleInput!) {
          updateDepartureSchedule(vehicleId: $vehicleId, scheduleId: $scheduleId, input: $input) {
            __typename
          }
        }
    "#;

    let vars = serde_json::json!({
        "vehicleId": rivian_vehicle_id,
        "scheduleId": rivian_schedule_id,
        "input": {
            "name": input.name,
            "enabled": input.enabled,
            "occurrence": input.occurrence,
            "preconditioningSettings": input.comfort_settings,
        },
    });

    let _: UpdateDepartureData = gql_request(
        client,
        GATEWAY_URL,
        tokens,
        "updateDepartureSchedule",
        M,
        vars,
    )
    .await?;

    increment_poll_counter(pool, vehicle_id).await;

    sqlx::query(
        "UPDATE riviamigo.departure_schedules SET
             name             = COALESCE($3, name),
             enabled          = $4,
             occurrence       = COALESCE($5, occurrence),
             comfort_settings = COALESCE($6, comfort_settings),
             updated_at       = now()
         WHERE vehicle_id = $1 AND rivian_schedule_id = $2",
    )
    .bind(vehicle_id)
    .bind(rivian_schedule_id)
    .bind(&input.name)
    .bind(input.enabled)
    .bind(&input.occurrence)
    .bind(&input.comfort_settings)
    .execute(pool)
    .await?;

    Ok(())
}

pub async fn update_departure_schedule_for_vehicle(
    vehicle_id: Uuid,
    rivian_schedule_id: &str,
    input: &DepartureScheduleInput,
    pool: &PgPool,
    client: &reqwest::Client,
    age_key: &str,
) -> Result<()> {
    let rivian_schedule_id = rivian_schedule_id.to_string();
    let input = input.clone();
    with_vehicle_auth_retry(
        vehicle_id,
        pool,
        client,
        age_key,
        "update_departure_schedule",
        move |rivian_vehicle_id, tokens, pool, client| {
            let rivian_schedule_id = rivian_schedule_id.clone();
            let input = input.clone();
            Box::pin(async move {
                update_departure_schedule(
                    rivian_vehicle_id,
                    vehicle_id,
                    &rivian_schedule_id,
                    &input,
                    pool,
                    client,
                    tokens,
                )
                .await
            })
        },
    )
    .await
}

/// Mutation response — field received from Rivian but success is inferred from HTTP status.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
struct DeleteDepartureData {
    delete_departure_schedule: Option<serde_json::Value>,
}

/// Delete a departure schedule on Rivian and remove from the DB.
pub async fn delete_departure_schedule(
    rivian_vehicle_id: &str,
    vehicle_id: Uuid,
    rivian_schedule_id: &str,
    pool: &PgPool,
    client: &reqwest::Client,
    tokens: &RivianTokenBundle,
) -> Result<()> {
    const M: &str = r#"
        mutation deleteDepartureSchedule($vehicleId: String!, $scheduleId: String!) {
          deleteDepartureSchedule(vehicleId: $vehicleId, scheduleId: $scheduleId) {
            __typename
          }
        }
    "#;

    let vars = serde_json::json!({
        "vehicleId": rivian_vehicle_id,
        "scheduleId": rivian_schedule_id,
    });

    let _: DeleteDepartureData = gql_request(
        client,
        GATEWAY_URL,
        tokens,
        "deleteDepartureSchedule",
        M,
        vars,
    )
    .await?;

    increment_poll_counter(pool, vehicle_id).await;

    sqlx::query(
        "DELETE FROM riviamigo.departure_schedules WHERE vehicle_id = $1 AND rivian_schedule_id = $2",
    )
    .bind(vehicle_id)
    .bind(rivian_schedule_id)
    .execute(pool)
    .await?;

    Ok(())
}

pub async fn delete_departure_schedule_for_vehicle(
    vehicle_id: Uuid,
    rivian_schedule_id: &str,
    pool: &PgPool,
    client: &reqwest::Client,
    age_key: &str,
) -> Result<()> {
    let rivian_schedule_id = rivian_schedule_id.to_string();
    with_vehicle_auth_retry(
        vehicle_id,
        pool,
        client,
        age_key,
        "delete_departure_schedule",
        move |rivian_vehicle_id, tokens, pool, client| {
            let rivian_schedule_id = rivian_schedule_id.clone();
            Box::pin(async move {
                delete_departure_schedule(
                    rivian_vehicle_id,
                    vehicle_id,
                    &rivian_schedule_id,
                    pool,
                    client,
                    tokens,
                )
                .await
            })
        },
    )
    .await
}

// ── Poll task entry points ────────────────────────────────────────────────────

// ── Startup / periodic polls ──────────────────────────────────────────────────

/// Read the account's role on this vehicle from Rivian and store it. Best
/// effort: on any failure the stored role stays as it was.
async fn refresh_account_access(
    vehicle_id: Uuid,
    pool: &PgPool,
    client: &reqwest::Client,
    age_key: &str,
    at_worker_start: bool,
) {
    use crate::ingestion::rivian_auth::{VehicleRolesData, VEHICLE_ROLES_QUERY};

    // Never gated, so it also serves as the worker's sign-in check: an expired
    // session here counts toward needs_reauth like any other background read.
    // Rivian refuses it to a keyless Authorized Driver account (#201).
    let result = with_vehicle_auth_retry(
        vehicle_id,
        pool,
        client,
        age_key,
        "check_account_access",
        |rivian_vehicle_id, tokens, _pool, client| {
            Box::pin(async move {
                let data: VehicleRolesData = gql_request(
                    client,
                    GATEWAY_URL,
                    tokens,
                    "getUserInfo",
                    VEHICLE_ROLES_QUERY,
                    serde_json::Value::Null,
                )
                .await?;
                Ok(data.access_by_vehicle().get(rivian_vehicle_id).copied())
            })
        },
    )
    .await;
    match result {
        Ok(access) => {
            tracing::debug!(
                vehicle_id = %vehicle_id,
                access = access.map(account_access::RivianAccess::as_str),
                "rivian account access checked"
            );
            account_access::store_access(pool, vehicle_id, access).await;
            account_access::record_role_answered(pool, vehicle_id).await;
        }
        Err(error) => {
            // A keyless Authorized Driver account is refused even this read
            // (#201), but so is an owner's long-running session once it has
            // drifted. Only a refusal at sign-in is noted for Settings and the
            // Charging page to ask; here it is logged, at info once per worker
            // start and at debug on the periodic recheck.
            if at_worker_start && account_access::is_role_refusal(&error) {
                tracing::info!(
                    vehicle_id = %vehicle_id,
                    operation = account_access::operations::ACCOUNT_ROLE,
                    error = %error,
                    "rivian account role not available to this account"
                );
            } else {
                tracing::debug!(
                    vehicle_id = %vehicle_id,
                    error = %error,
                    "rivian account access check failed"
                );
            }
        }
    }
}

/// Run all one-shot startup polls for a vehicle.  Errors are logged but not
/// fatal — a failure in one poll must not prevent others from running.
///
/// If `history_backfilled_at IS NULL` (first time this vehicle's worker has
/// ever run), a full charge-history backfill is performed that also inserts
/// sessions sourced entirely from the Rivian API.  On subsequent starts only
/// the most recent page is fetched to pick up any sessions missed since the
/// last run.
pub async fn run_startup_polls(
    vehicle_id: Uuid,
    user_id: Uuid,
    pool: PgPool,
    client: reqwest::Client,
    age_key: String,
    baseline_tx: mpsc::Sender<WsInboundEvent>,
) {
    tracing::debug!(vehicle_id = %vehicle_id, "startup polls started");

    // Proactively rotate the CSRF/app-session pair before any operation runs.
    // The stored pair from the last session may have expired during downtime;
    // doing this once at boot avoids the otherwise-guaranteed "first poll 401
    // → CSRF refresh → retry" dance on every restart.
    match load_vehicle_tokens(vehicle_id, &pool, &age_key).await {
        Ok((_, current_tokens)) => {
            match try_refresh_csrf(vehicle_id, &current_tokens, &client, &pool, &age_key).await {
                Ok(_) => {
                    tracing::debug!(vehicle_id = %vehicle_id, "boot csrf rotation complete");
                }
                Err(error) => {
                    // The first poll repeats the refresh and logs any failure it leaves.
                    tracing::debug!(
                        vehicle_id = %vehicle_id,
                        error = ?error,
                        "boot csrf rotation failed; first poll will retry"
                    );
                }
            }
        }
        Err(error) => {
            tracing::debug!(
                vehicle_id = %vehicle_id,
                error = ?error,
                "boot csrf rotation skipped: credentials unavailable"
            );
        }
    }

    // Read the account's role first: a driver account's refusals below are
    // then recognized on the first run.
    refresh_account_access(vehicle_id, &pool, &client, &age_key, true).await;

    // A one-shot baseline fills fields that did not change after the socket
    // subscribed. Keep the selection small and tolerate schema differences.
    const STATE_Q: &str = "query GetVehicleState($vehicleID: String!) { vehicleState(id: $vehicleID) { powerState { timeStamp value } gnssLocation { latitude longitude timeStamp } batteryLevel { timeStamp value } distanceToEmpty { timeStamp value } vehicleMileage { timeStamp value } chargerState { timeStamp value } } }";
    let baseline = gated(&pool, vehicle_id, op::VEHICLE_STATE, || {
        with_vehicle_auth_retry(
            vehicle_id,
            &pool,
            &client,
            &age_key,
            "GetVehicleState",
            |rivian_id, tokens, _, client| {
                Box::pin(async move {
                    gql_request::<serde_json::Value>(
                        client,
                        GATEWAY_URL,
                        tokens,
                        "GetVehicleState",
                        STATE_Q,
                        serde_json::json!({"vehicleID": rivian_id}),
                    )
                    .await
                })
            },
        )
    })
    .await;
    capture_poll(
        vehicle_id,
        "vehicle_state_baseline",
        &baseline,
        serde_json::Value::Null,
    );
    match baseline {
        Ok(data) => {
            increment_poll_counter(&pool, vehicle_id).await;
            let raw = serde_json::json!({"type":"next","payload":{"data":data}}).to_string();
            let parsed = parser::parse_ws_message(&raw, vehicle_id);
            if let Err(error) = &parsed {
                tracing::warn!(
                    vehicle_id = %vehicle_id,
                    source = "vehicle_state_baseline",
                    error = %error,
                    "vehicle-state baseline skipped: parse failed"
                );
            }
            if let Ok(Some(event)) = parsed {
                let baseline_event = WsInboundEvent {
                    kind: WsInboundKind::Telemetry,
                    received_at: Utc::now(),
                    // Kept so an ingestion capture records the baseline's
                    // fields and their source timestamps.
                    raw,
                    message_type: Some("baseline".into()),
                    telemetry: Some(event),
                    charging_session: None,
                    battery_cell_type: None,
                };
                if let Err(error) = baseline_tx.try_send(baseline_event) {
                    let count = BASELINE_FORWARD_DROP_LOG_COUNT.fetch_add(1, Ordering::Relaxed) + 1;
                    let reason = match &error {
                        mpsc::error::TrySendError::Full(_) => "full",
                        mpsc::error::TrySendError::Closed(_) => "closed",
                    };
                    tracing::debug!(
                        vehicle_id = %vehicle_id,
                        source = "vehicle_state_baseline",
                        reason,
                        "vehicle-state baseline dropped"
                    );
                    if count == 1 || count.is_power_of_two() {
                        tracing::warn!(
                            vehicle_id = %vehicle_id,
                            source = "vehicle_state_baseline",
                            reason,
                            sampled_drop_count = count,
                            "vehicle-state baseline dropped"
                        );
                    }
                }
            }
        }
        Err(error) => {
            if is_auth_error(&error) {
                tracing::debug!(
                    vehicle_id = %vehicle_id,
                    source = "vehicle_state_baseline",
                    "vehicle-state baseline skipped: authentication required"
                );
            } else if is_unavailable(&error) {
                tracing::debug!(
                    vehicle_id = %vehicle_id,
                    source = "vehicle_state_baseline",
                    "vehicle-state baseline skipped: not available to this account"
                );
            } else {
                tracing::warn!(
                    vehicle_id = %vehicle_id,
                    source = "vehicle_state_baseline",
                    error = ?error,
                    "vehicle-state baseline failed"
                );
            }
        }
    }

    let enrichment =
        fetch_vehicle_enrichment_for_vehicle(vehicle_id, &pool, &client, &age_key).await;
    capture_poll(
        vehicle_id,
        "vehicle_enrichment",
        &enrichment,
        serde_json::Value::Null,
    );
    if let Err(e) = enrichment {
        if is_auth_error(&e) {
            tracing::debug!(
                vehicle_id = %vehicle_id,
                operation = "fetch_vehicle_enrichment",
                "vehicle enrichment skipped: authentication required"
            );
        } else if is_unavailable(&e) {
            tracing::debug!(
                vehicle_id = %vehicle_id,
                operation = "fetch_vehicle_enrichment",
                "vehicle enrichment skipped: not available to this account"
            );
        } else {
            tracing::warn!(
                vehicle_id = %vehicle_id,
                operation = "fetch_vehicle_enrichment",
                error = ?e,
                "vehicle enrichment failed"
            );
        }
    }

    let wallboxes =
        fetch_wallboxes_for_vehicle(user_id, vehicle_id, &pool, &client, &age_key).await;
    capture_poll(vehicle_id, "wallboxes", &wallboxes, serde_json::Value::Null);
    if let Err(e) = wallboxes {
        if is_unavailable(&e) {
            tracing::debug!(
                vehicle_id = %vehicle_id,
                operation = "fetch_wallboxes",
                "wallbox sync skipped: not available to this account"
            );
        } else {
            tracing::warn!(
                vehicle_id = %vehicle_id,
                operation = "fetch_wallboxes",
                error = ?e,
                "wallbox sync failed"
            );
        }
    }

    // Check whether this vehicle has already been fully backfilled. If the
    // check itself fails, assume a backfill is needed, as before.
    let needs_full_backfill: bool = match sqlx::query_scalar::<_, bool>(
        "SELECT history_backfilled_at IS NULL FROM riviamigo.vehicles WHERE id = $1",
    )
    .bind(vehicle_id)
    .fetch_optional(&pool)
    .await
    {
        Ok(value) => value.unwrap_or(true),
        Err(error) => {
            tracing::warn!(
                vehicle_id = %vehicle_id,
                error = %error,
                reason = "backfill_state_unknown",
                "charge history backfill check failed; assuming backfill required"
            );
            true
        }
    };

    if needs_full_backfill {
        // Rivian refuses charge history to some accounts; the first-start
        // backfill is skipped like the sync while it does.
        let backfill = gated(&pool, vehicle_id, op::CHARGE_HISTORY, || async {
            tracing::info!(vehicle_id = %vehicle_id, "full charge history backfill started");
            match charge_backfill::run(&pool, &client, &age_key, vehicle_id).await {
                Ok(count) => Ok(Some(count)),
                Err(ChargeBackfillError::AlreadyRunning) => Ok(None),
                // Unwrapped so a refusal in the request is recognized.
                Err(ChargeBackfillError::Other(error)) => Err(error),
                Err(error) => Err(anyhow::Error::from(error)),
            }
        })
        .await;
        match backfill {
            Ok(Some(count)) => {
                tracing::info!(vehicle_id = %vehicle_id, count, "full charge history backfill complete");
            }
            Ok(None) => {
                tracing::debug!(
                    vehicle_id = %vehicle_id,
                    reason = "backfill_in_progress",
                    "charge history backfill skipped: running incremental sync"
                );
                match fetch_charge_history_for_vehicle(vehicle_id, &pool, &client, &age_key).await {
                    Ok(count) => {
                        tracing::debug!(vehicle_id = %vehicle_id, count, "charge history sync complete");
                    }
                    Err(e) => {
                        if is_auth_error(&e) {
                            tracing::debug!(
                                vehicle_id = %vehicle_id,
                                operation = "fetch_charge_history",
                                "charge history sync skipped: authentication required"
                            );
                        } else if is_unavailable(&e) {
                            tracing::debug!(
                                vehicle_id = %vehicle_id,
                                operation = "fetch_charge_history",
                                "charge history sync skipped: not available to this account"
                            );
                        } else {
                            tracing::warn!(
                                vehicle_id = %vehicle_id,
                                operation = "fetch_charge_history",
                                error = ?e,
                                "charge history sync failed"
                            );
                        }
                    }
                }
            }
            Err(e) if is_unavailable(&e) => {
                tracing::debug!(
                    vehicle_id = %vehicle_id,
                    operation = "charge_history_backfill",
                    "full charge history backfill skipped: not available to this account"
                );
            }
            Err(e) => {
                tracing::warn!(
                    vehicle_id = %vehicle_id,
                    error = %e,
                    "full charge history backfill failed"
                );
            }
        }
    } else {
        // Incremental enrich: just reconcile any sessions that appeared since last run.
        let history = fetch_charge_history_for_vehicle(vehicle_id, &pool, &client, &age_key).await;
        let detail = history.as_ref().map_or(
            serde_json::Value::Null,
            |n| serde_json::json!({ "reconciled": n }),
        );
        capture_poll(vehicle_id, "charge_history", &history, detail);
        match history {
            Ok(count) => {
                tracing::debug!(vehicle_id = %vehicle_id, count, "charge history sync complete");
            }
            Err(e) => {
                if is_auth_error(&e) {
                    tracing::debug!(
                        vehicle_id = %vehicle_id,
                        operation = "fetch_charge_history",
                        "charge history sync skipped: authentication required"
                    );
                } else if is_unavailable(&e) {
                    tracing::debug!(
                        vehicle_id = %vehicle_id,
                        operation = "fetch_charge_history",
                        "charge history sync skipped: not available to this account"
                    );
                } else {
                    tracing::warn!(
                        vehicle_id = %vehicle_id,
                        operation = "fetch_charge_history",
                        error = ?e,
                        "charge history sync failed"
                    );
                }
            }
        }
    }

    let schedule = fetch_charging_schedule_for_vehicle(vehicle_id, &pool, &client, &age_key).await;
    capture_poll(
        vehicle_id,
        "charging_schedule",
        &schedule,
        serde_json::Value::Null,
    );
    if let Err(e) = schedule {
        if is_auth_error(&e) {
            tracing::debug!(
                vehicle_id = %vehicle_id,
                operation = "fetch_charging_schedule",
                "charging schedule sync skipped: authentication required"
            );
        } else if is_unavailable(&e) {
            tracing::debug!(
                vehicle_id = %vehicle_id,
                operation = "fetch_charging_schedule",
                "charging schedule sync skipped: not available to this account"
            );
        } else {
            tracing::warn!(
                vehicle_id = %vehicle_id,
                operation = "fetch_charging_schedule",
                error = ?e,
                "charging schedule sync failed"
            );
        }
    }

    // NOTE: `getDepartureSchedules` does not exist in Rivian's schema — departure
    // schedules are subscription-only.  The call has been intentionally removed.

    tracing::info!(vehicle_id = %vehicle_id, "startup polls complete");
}

/// Periodic and event-driven poll loop.
///
/// - Watches `power_state_rx` so it can adapt cadence with [`poll_interval`].
/// - Responds to `PollEvent` signals: charge session ended → re-sync history;
///   OTA version changed → fetch release notes.
pub(crate) struct PollLoopSignals {
    pub power_state_rx: tokio::sync::watch::Receiver<Option<crate::models::telemetry::PowerState>>,
    pub charging_rx: tokio::sync::watch::Receiver<bool>,
    pub shutdown: tokio::sync::broadcast::Receiver<()>,
}

pub(crate) async fn run_poll_loop(
    vehicle_id: Uuid,
    pool: PgPool,
    client: reqwest::Client,
    age_key: String,
    signals: PollLoopSignals,
    _redis: redis::Client,
) {
    let PollLoopSignals {
        mut power_state_rx,
        mut charging_rx,
        mut shutdown,
    } = signals;

    use crate::ingestion::poller::poll_interval;
    tracing::info!(vehicle_id = %vehicle_id, "poll loop started");
    let mut last_charge_history_sync = tokio::time::Instant::now();
    let mut periodic_sync_failures: u32 = 0;

    loop {
        let current_power = power_state_rx.borrow().clone();
        let actively_charging = *charging_rx.borrow();
        let sleep_dur = if actively_charging {
            std::time::Duration::from_secs(30)
        } else {
            poll_interval(current_power.as_ref())
        };
        tracing::trace!(
            vehicle_id = %vehicle_id,
            sleep_seconds = sleep_dur.as_secs(),
            actively_charging,
            "poll cycle scheduled"
        );

        // Adaptive sleep — bail early on shutdown or power state change.
        tokio::select! {
            _ = tokio::time::sleep(sleep_dur) => {},
            _ = power_state_rx.changed() => {
                // Power state changed; re-evaluate immediately.
            },
            _ = charging_rx.changed() => {
                // Charger status changed; re-evaluate immediately.
            },
            _ = shutdown.recv() => {
                tracing::info!(vehicle_id = %vehicle_id, "poll loop stopped");
                return;
            }
        }

        let current_power = power_state_rx.borrow().clone();

        // Live charging data is pushed by the chargingSession WebSocket
        // subscription. REST history is intentionally limited to post-session
        // reconciliation below; it is not a live-telemetry replacement.

        let charge_history_interval = match current_power {
            Some(crate::models::telemetry::PowerState::Charging)
            | Some(crate::models::telemetry::PowerState::Ready) => {
                std::time::Duration::from_secs(300)
            }
            _ => std::time::Duration::from_secs(1800),
        };

        if last_charge_history_sync.elapsed() >= charge_history_interval {
            last_charge_history_sync = tokio::time::Instant::now();
            let history =
                fetch_charge_history_for_vehicle(vehicle_id, &pool, &client, &age_key).await;
            let detail = history.as_ref().map_or(
                serde_json::Value::Null,
                |n| serde_json::json!({ "reconciled": n }),
            );
            capture_poll(vehicle_id, "charge_history_periodic", &history, detail);
            match history {
                Ok(count) => {
                    if periodic_sync_failures > 0 {
                        tracing::info!(
                            vehicle_id = %vehicle_id,
                            attempts = periodic_sync_failures,
                            "periodic charge history sync recovered"
                        );
                        periodic_sync_failures = 0;
                    }
                    tracing::debug!(vehicle_id = %vehicle_id, reconciled = count, "periodic charge history sync complete");
                }
                Err(error) => {
                    if is_auth_error(&error) {
                        tracing::debug!(
                            vehicle_id = %vehicle_id,
                            operation = "fetch_charge_history",
                            "periodic charge history sync skipped: authentication required"
                        );
                    } else if is_unavailable(&error) {
                        tracing::debug!(
                            vehicle_id = %vehicle_id,
                            operation = "fetch_charge_history",
                            "periodic charge history sync skipped: not available to this account"
                        );
                        // Without this read nothing else checks the session on
                        // this cadence, so an expired sign-in would otherwise
                        // surface only when the skip ends.
                        refresh_account_access(vehicle_id, &pool, &client, &age_key, false).await;
                    } else {
                        // Repeats on every cadence tick while Rivian is failing:
                        // warn once, then count the rest at DEBUG until recovery.
                        periodic_sync_failures = periodic_sync_failures.saturating_add(1);
                        if periodic_sync_failures == 1 {
                            tracing::warn!(
                                vehicle_id = %vehicle_id,
                                operation = "fetch_charge_history",
                                error = ?error,
                                "periodic charge history sync failed"
                            );
                        } else {
                            tracing::debug!(
                                vehicle_id = %vehicle_id,
                                operation = "fetch_charge_history",
                                attempt = periodic_sync_failures,
                                error = ?error,
                                "periodic charge history sync failed again"
                            );
                        }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        live_session_redis_key, record_charge_payload_with_ref, unchanged_linked_session,
        ChargePayloadRecordOutcome, LIVE_SESSION_HISTORY_QUERY, LIVE_SESSION_TTL_SECONDS,
    };
    use crate::ingestion::parser::parse_charging_session_message;
    use crate::ingestion::session_store::{decrypt_tokens, encrypt_tokens, RivianTokenBundle};
    use crate::services::charge_payload_identity::reconcile_retained_payload_references;
    use crate::services::charge_sessions::{
        self, infer_is_rivian_network, normalize_api_charger_type, ChargeSessionExternalAlias,
        ChargeSessionPayloadRef, ExternalAliasKind, UnmatchedInsertPolicy,
    };
    use age::secrecy::ExposeSecret;
    use axum::{extract::State, routing::post, Json, Router};
    use chrono::Utc;
    use serde_json::json;
    use sqlx::{postgres::PgPoolOptions, PgPool};
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };

    fn recorded_payload(outcome: ChargePayloadRecordOutcome) -> (ChargeSessionPayloadRef, bool) {
        match outcome {
            ChargePayloadRecordOutcome::Recorded {
                payload_ref,
                repaired,
            } => (payload_ref, repaired),
            ChargePayloadRecordOutcome::EvidenceExpired => {
                panic!("expected retained charge-payload evidence")
            }
        }
    }

    /// A migrated charge test database, dropped when this value is dropped.
    struct DisposableDatabase {
        pool: PgPool,
        _database: crate::db::test_database::TestDatabase,
    }

    impl DisposableDatabase {
        async fn new() -> Self {
            let database =
                crate::db::test_database::TestDatabase::create("riviamigo_charge_test").await;
            let pool = PgPoolOptions::new()
                .max_connections(8)
                .connect(database.url())
                .await
                .expect("connect to disposable charge test database");
            crate::db::migrations::run_current_migrations(&pool)
                .await
                .expect("migrate disposable charge test database");
            Self {
                pool,
                _database: database,
            }
        }

        /// Closes the pool before the guard drops the database.
        async fn cleanup(self) {
            self.pool.close().await;
        }
    }

    async fn seed_vehicle(pool: &PgPool) -> uuid::Uuid {
        let user_id: uuid::Uuid = sqlx::query_scalar(
            "INSERT INTO riviamigo.users (email, password_hash) VALUES ($1, 'test-only') RETURNING id",
        )
        .bind(format!("charge-test-{}@example.test", uuid::Uuid::new_v4()))
        .fetch_one(pool)
        .await
        .expect("seed test user");
        sqlx::query_scalar(
            "INSERT INTO riviamigo.vehicles (user_id, rivian_vehicle_id, model, name) VALUES ($1, $2, 'test', 'Charge test') RETURNING id",
        )
        .bind(user_id)
        .bind(format!("charge-test-{}", uuid::Uuid::new_v4()))
        .fetch_one(pool)
        .await
        .expect("seed test vehicle")
    }

    #[test]
    fn vehicle_model_year_is_read_from_enrichment_vin() {
        for (vin, year) in [
            (Some("7FCTGAAL0RN000001"), Some(2024)),
            (Some("7FCTGAAL0SN000001"), Some(2025)),
            (Some("7FCTGAAL0TN000001"), Some(2026)),
            (None, None),
        ] {
            let data: super::UserInfoEnrichmentData = serde_json::from_value(json!({
                "currentUser": { "vehicles": [{
                    "id": "test-vehicle",
                    "vin": vin,
                    "vehicle": {}
                }] }
            }))
            .unwrap();
            let item = data.current_user.unwrap().vehicles.unwrap().remove(0);
            assert_eq!(
                item.vin
                    .as_deref()
                    .and_then(crate::models::vehicle::model_year_from_vin),
                year
            );
        }
    }

    #[tokio::test]
    async fn vehicle_enrichment_requests_account_vin() {
        let app = Router::new().route(
            "/graphql",
            post(|Json(body): Json<serde_json::Value>| async move {
                let query = body["query"].as_str().unwrap();
                assert!(query.contains("vin"));
                Json(json!({ "data": { "currentUser": { "vehicles": [
                    { "id": "other", "vin": "7FCTGAAL0RN000001", "vehicle": {} },
                    { "id": "target", "vin": "7FCTGAAL0SN000001", "vehicle": {} }
                ] } } }))
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let tokens = RivianTokenBundle {
            access_token: "test-access".into(),
            refresh_token: "test-refresh".into(),
            app_session_token: "test-app".into(),
            user_session_token: "test-user".into(),
            csrf_token: "test-csrf".into(),
            created_at: Utc::now(),
        };
        let item = super::request_vehicle_enrichment(
            "target",
            &reqwest::Client::new(),
            &tokens,
            &format!("http://{address}/graphql"),
        )
        .await
        .unwrap();
        assert_eq!(item.id, "target");
        assert_eq!(
            item.vin
                .as_deref()
                .and_then(crate::models::vehicle::model_year_from_vin),
            Some(2025)
        );
        server.abort();
    }

    #[tokio::test]
    #[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
    async fn vehicle_enrichment_backfills_vin_without_overwriting_capacity() {
        let db = DisposableDatabase::new().await;
        let vehicle_id = seed_vehicle(&db.pool).await;
        sqlx::query(
            "UPDATE riviamigo.vehicles
             SET battery_capacity_wh = 135000, battery_config = 'R1T / R1S Large (Gen 1)'
             WHERE id = $1",
        )
        .bind(vehicle_id)
        .execute(&db.pool)
        .await
        .unwrap();

        for (details, vin) in [
            (Some(json!({})), Some(" 7FCTGAAL0SN000001 ")),
            (Some(json!({})), None),
            (Some(json!({})), Some("   ")),
            (None, None),
        ] {
            super::save_vehicle_enrichment(
                &db.pool,
                vehicle_id,
                details.map(|value| serde_json::from_value(value).unwrap()),
                vin,
            )
            .await
            .unwrap();

            let saved: (Option<f64>, Option<String>, Option<String>) = sqlx::query_as(
                "SELECT battery_capacity_wh, battery_config, vin
                 FROM riviamigo.vehicles WHERE id = $1",
            )
            .bind(vehicle_id)
            .fetch_one(&db.pool)
            .await
            .unwrap();
            assert_eq!(
                saved,
                (
                    Some(135000.0),
                    Some("R1T / R1S Large (Gen 1)".into()),
                    Some("7FCTGAAL0SN000001".into())
                )
            );
        }

        // A vehicle deleted while enrichment was in flight is not an error.
        super::save_vehicle_enrichment(
            &db.pool,
            uuid::Uuid::new_v4(),
            None,
            Some("7FCTGAAL0SN000001"),
        )
        .await
        .expect("enrichment for a removed vehicle is a no-op");
        db.cleanup().await;
    }

    async fn payload_count(pool: &PgPool, vehicle_id: uuid::Uuid) -> i64 {
        sqlx::query_scalar(
            "SELECT count(*) FROM riviamigo.rivian_charge_payloads WHERE vehicle_id = $1",
        )
        .bind(vehicle_id)
        .fetch_one(pool)
        .await
        .expect("count payloads")
    }

    async fn seed_charge_session(pool: &PgPool, vehicle_id: uuid::Uuid) -> uuid::Uuid {
        sqlx::query_scalar(
            "INSERT INTO riviamigo.charge_sessions (vehicle_id, started_at)
             VALUES ($1, now()) RETURNING id",
        )
        .bind(vehicle_id)
        .fetch_one(pool)
        .await
        .expect("seed charge session")
    }

    async fn seed_sibling_vehicle(
        pool: &PgPool,
        vehicle_id: uuid::Uuid,
        rivian_vehicle_id: &str,
    ) -> uuid::Uuid {
        sqlx::query_scalar(
            "INSERT INTO riviamigo.vehicles (user_id, rivian_vehicle_id, model, name)
             SELECT user_id, $2, 'test', 'Charge test sibling'
             FROM riviamigo.vehicles WHERE id = $1
             RETURNING id",
        )
        .bind(vehicle_id)
        .bind(rivian_vehicle_id)
        .fetch_one(pool)
        .await
        .expect("seed sibling vehicle")
    }

    async fn vehicle_rivian_id(pool: &PgPool, vehicle_id: uuid::Uuid) -> String {
        sqlx::query_scalar("SELECT rivian_vehicle_id FROM riviamigo.vehicles WHERE id = $1")
            .bind(vehicle_id)
            .fetch_one(pool)
            .await
            .expect("load rivian vehicle id")
    }

    #[allow(clippy::too_many_arguments)]
    async fn seed_api_attributed_session(
        pool: &PgPool,
        vehicle_id: uuid::Uuid,
        source: &str,
        rivian_session_id: Option<&str>,
        rivian_vehicle_id: Option<&str>,
        started_at: &str,
        ended_at: &str,
    ) -> uuid::Uuid {
        let session_id: uuid::Uuid = sqlx::query_scalar(
            "INSERT INTO riviamigo.charge_sessions
                 (vehicle_id, started_at, ended_at, api_started_at, api_ended_at,
                  source, data_confidence, rivian_session_id, rivian_vehicle_id)
             VALUES ($1, $2::timestamptz, $3::timestamptz,
                     CASE WHEN $4 = 'telemetry' THEN NULL ELSE $2::timestamptz END,
                     CASE WHEN $4 = 'telemetry' THEN NULL ELSE $3::timestamptz END,
                     $4, $5, $6, $7)
             RETURNING id",
        )
        .bind(vehicle_id)
        .bind(started_at)
        .bind(ended_at)
        .bind(source)
        .bind(charge_sessions::confidence_for_source(source))
        .bind(rivian_session_id)
        .bind(rivian_vehicle_id)
        .fetch_one(pool)
        .await
        .expect("seed attributed charge session");
        if let Some(external_id) = rivian_session_id {
            charge_sessions::upsert_external_aliases(
                pool,
                session_id,
                &[ChargeSessionExternalAlias {
                    external_id: external_id.to_string(),
                    alias_kind: ExternalAliasKind::Legacy,
                    transaction_id_grouping_key: None,
                }],
                None,
            )
            .await
            .expect("seed charge session alias");
        }
        session_id
    }

    async fn session_exists(pool: &PgPool, session_id: uuid::Uuid) -> bool {
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM riviamigo.charge_sessions WHERE id = $1)")
            .bind(session_id)
            .fetch_one(pool)
            .await
            .expect("check session exists")
    }

    async fn session_vehicle(pool: &PgPool, session_id: uuid::Uuid) -> uuid::Uuid {
        sqlx::query_scalar("SELECT vehicle_id FROM riviamigo.charge_sessions WHERE id = $1")
            .bind(session_id)
            .fetch_one(pool)
            .await
            .expect("load session vehicle")
    }

    #[tokio::test]
    #[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
    async fn charge_history_replay_filters_account_wide_payloads_by_vehicle() {
        let db = DisposableDatabase::new().await;
        let mut accepted_vehicles = Vec::new();
        let mut refused_vehicles = Vec::new();
        // (has_sibling, stores_foreign_summary): a foreign summary proves the
        // Rivian account has other vehicles even when the owner has one.
        for (has_sibling, stores_foreign) in [(false, false), (false, true), (true, true)] {
            let accepts_unidentified = !has_sibling && !stores_foreign;
            let vehicle_id = seed_vehicle(&db.pool).await;
            // Demo vehicles never count toward the single-vehicle rule.
            seed_sibling_vehicle(
                &db.pool,
                vehicle_id,
                &format!("demo-r1t-{}", uuid::Uuid::new_v4()),
            )
            .await;
            if has_sibling {
                seed_sibling_vehicle(
                    &db.pool,
                    vehicle_id,
                    &format!("charge-test-sibling-{}", uuid::Uuid::new_v4()),
                )
                .await;
            }
            if accepts_unidentified {
                accepted_vehicles.push(vehicle_id);
            } else {
                refused_vehicles.push(vehicle_id);
            }
            let rivian_vehicle_id = vehicle_rivian_id(&db.pool, vehicle_id).await;

            let mut transaction_ids = Vec::new();
            for (label, upstream_vehicle, started_at) in [
                (
                    "matching",
                    Some(rivian_vehicle_id.as_str()),
                    "2026-06-20T10:00:00Z",
                ),
                ("foreign", Some("another-vehicle"), "2026-06-21T10:00:00Z"),
                ("unidentified", None, "2026-06-22T10:00:00Z"),
                // Issue #122: another EV on the Rivian Wall Charger.
                ("wallbox", None, "2026-06-23T10:00:00Z"),
            ]
            .into_iter()
            .filter(|(label, _, _)| stores_foreign || *label != "foreign")
            {
                let transaction_id = format!("{label}-{vehicle_id}");
                let mut payload = json!({
                    "transactionId": transaction_id,
                    "vehicleId": upstream_vehicle,
                    "startInstant": started_at,
                    "endInstant": started_at.replace("T10", "T11"),
                    "totalEnergyKwh": 12.5
                });
                if label == "wallbox" {
                    payload["chargerType"] = json!("WALLBOX");
                    payload["isHomeCharger"] = json!(true);
                    payload["meta"] = json!({ "dataSources": [format!("TXN:{transaction_id}")] });
                }
                record_charge_payload_with_ref(
                    &db.pool,
                    vehicle_id,
                    "getCompletedSessionSummaries",
                    Some(&transaction_id),
                    upstream_vehicle,
                    payload,
                )
                .await
                .unwrap();
                transaction_ids.push(transaction_id);
            }

            let linked = charge_sessions::replay_charge_payload_summaries(
                &db.pool,
                Some(vehicle_id),
                UnmatchedInsertPolicy::Always,
            )
            .await
            .unwrap();
            let case = format!("has_sibling={has_sibling} stores_foreign={stores_foreign}");
            // The Wall Charger session is never attributed, even to a sole
            // vehicle that accepts other unidentified summaries.
            let unidentified = transaction_ids
                .iter()
                .find(|id| id.starts_with("unidentified-"))
                .unwrap()
                .clone();
            let expected = if accepts_unidentified {
                vec![transaction_ids[0].clone(), unidentified]
            } else {
                vec![transaction_ids[0].clone()]
            };
            assert_eq!(linked, expected.len() as u64, "{case}");
            let sessions: Vec<String> = sqlx::query_scalar(
                "SELECT rivian_session_id FROM riviamigo.charge_sessions
                 WHERE vehicle_id = $1 ORDER BY started_at",
            )
            .bind(vehicle_id)
            .fetch_all(&db.pool)
            .await
            .unwrap();
            assert_eq!(sessions, expected, "{case}");
            let linked_transactions: Vec<String> = sqlx::query_scalar(
                "SELECT rivian_transaction_id FROM riviamigo.rivian_charge_payloads
                 WHERE vehicle_id = $1 AND charge_session_id IS NOT NULL
                 ORDER BY rivian_transaction_id",
            )
            .bind(vehicle_id)
            .fetch_all(&db.pool)
            .await
            .unwrap();
            let mut expected_links = expected.clone();
            expected_links.sort();
            assert_eq!(linked_transactions, expected_links);
            assert_eq!(
                payload_count(&db.pool, vehicle_id).await,
                transaction_ids.len() as i64
            );
            // Sessions built from unidentified summaries carry no upstream
            // vehicle ID, so they are never reported as misattributed, and
            // only Wall Charger sessions are slated for removal.
            let diagnostics = charge_sessions::diagnose_charge_sessions(&db.pool, Some(vehicle_id))
                .await
                .unwrap();
            assert_eq!(diagnostics.misattributed_sessions, 0);
            assert_eq!(diagnostics.other_vehicle_api_sessions, 0);
        }

        let accepting = charge_sessions::vehicles_accepting_unidentified_summaries(&db.pool, None)
            .await
            .unwrap();
        for vehicle_id in accepted_vehicles {
            assert!(accepting.contains(&vehicle_id));
        }
        for vehicle_id in refused_vehicles {
            assert!(!accepting.contains(&vehicle_id));
        }
        db.cleanup().await;
    }

    #[tokio::test]
    #[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
    async fn charge_history_reassigns_misattributed_api_sessions_to_same_user_owner() {
        let db = DisposableDatabase::new().await;
        let vehicle_a = seed_vehicle(&db.pool).await;
        let rivian_a = vehicle_rivian_id(&db.pool, vehicle_a).await;
        let rivian_b = format!("charge-test-owner-{}", uuid::Uuid::new_v4());
        let vehicle_b = seed_sibling_vehicle(&db.pool, vehicle_a, &rivian_b).await;
        let other_user_vehicle = seed_vehicle(&db.pool).await;
        let rivian_other_user = vehicle_rivian_id(&db.pool, other_user_vehicle).await;

        // B's real charge, misattributed to A while A was polling.
        let foreign_api = seed_api_attributed_session(
            &db.pool,
            vehicle_a,
            "rivian_api",
            Some("txn-b"),
            Some(&rivian_b),
            "2026-07-01T10:00:00Z",
            "2026-07-01T11:00:00Z",
        )
        .await;
        // A's real charge, misattributed to B while B was polling.
        let reverse_api = seed_api_attributed_session(
            &db.pool,
            vehicle_b,
            "rivian_api",
            Some("txn-a"),
            Some(&rivian_a),
            "2026-07-05T10:00:00Z",
            "2026-07-05T11:00:00Z",
        )
        .await;
        // Mixed-source rows carry telemetry evidence from their current vehicle.
        let mixed = seed_api_attributed_session(
            &db.pool,
            vehicle_a,
            "telemetry+rivian_api",
            Some("txn-mixed"),
            Some(&rivian_b),
            "2026-07-02T10:00:00Z",
            "2026-07-02T11:00:00Z",
        )
        .await;
        // The upstream vehicle belongs to a different user: no same-user owner.
        let other_user = seed_api_attributed_session(
            &db.pool,
            vehicle_a,
            "rivian_api",
            Some("txn-other-user"),
            Some(&rivian_other_user),
            "2026-07-03T10:00:00Z",
            "2026-07-03T11:00:00Z",
        )
        .await;
        let unknown_vehicle = seed_api_attributed_session(
            &db.pool,
            vehicle_a,
            "rivian_api",
            Some("txn-unknown"),
            Some("unknown-upstream-vehicle"),
            "2026-07-04T10:00:00Z",
            "2026-07-04T11:00:00Z",
        )
        .await;
        // An API-only label with charge-curve samples is not moved either.
        let curve_backed = seed_api_attributed_session(
            &db.pool,
            vehicle_a,
            "rivian_api",
            Some("txn-curve"),
            Some(&rivian_b),
            "2026-07-06T10:00:00Z",
            "2026-07-06T11:00:00Z",
        )
        .await;
        sqlx::query(
            "INSERT INTO riviamigo.rivian_charge_curve_points (vehicle_id, charge_session_id, ts, power_kw)
             VALUES ($1, $2, '2026-07-06T10:30:00Z', 11)",
        )
        .bind(vehicle_a)
        .bind(curve_backed)
        .execute(&db.pool)
        .await
        .unwrap();
        // B's own telemetry for the misattributed charge.
        let b_telemetry = seed_api_attributed_session(
            &db.pool,
            vehicle_b,
            "telemetry",
            None,
            None,
            "2026-07-01T09:55:00Z",
            "2026-07-01T11:05:00Z",
        )
        .await;

        let before_a = charge_sessions::diagnose_charge_sessions(&db.pool, Some(vehicle_a))
            .await
            .unwrap();
        assert_eq!(before_a.misattributed_sessions, 5);
        // Only rows naming a Rivian outside the user's vehicles are removable;
        // B's row is moved and the curve-backed row is spared.
        assert_eq!(before_a.other_vehicle_api_sessions, 2);
        let before_b = charge_sessions::diagnose_charge_sessions(&db.pool, Some(vehicle_b))
            .await
            .unwrap();
        assert_eq!(before_b.misattributed_sessions, 1);

        // Unrelated scope moves nothing.
        assert_eq!(
            charge_sessions::reassign_misattributed_api_sessions(
                &db.pool,
                Some(other_user_vehicle)
            )
            .await
            .unwrap(),
            0
        );

        // B's account-wide summary, as retained by B's own backfill.
        let b_summary = json!({
            "transactionId": "txn-b",
            "vehicleId": rivian_b,
            "startInstant": "2026-07-01T10:00:00Z",
            "endInstant": "2026-07-01T11:00:00Z",
            "totalEnergyKwh": 30.0
        });
        record_charge_payload_with_ref(
            &db.pool,
            vehicle_b,
            "getCompletedSessionSummaries",
            Some("txn-b"),
            Some(&rivian_b),
            b_summary.clone(),
        )
        .await
        .unwrap();

        // B's canonicalization handles both scopes: a row owned by B on A and
        // a row owned by A on B.
        let stats = charge_sessions::canonicalize_charge_sessions(&db.pool, Some(vehicle_b))
            .await
            .unwrap();
        assert_eq!(stats.misattributed_sessions_reassigned, 2);
        assert_eq!(session_vehicle(&db.pool, reverse_api).await, vehicle_a);
        for untouched in [mixed, other_user, unknown_vehicle, curve_backed] {
            assert_eq!(session_vehicle(&db.pool, untouched).await, vehicle_a);
        }
        // The moved row merged into B's telemetry session in the same run.
        assert_eq!(stats.duplicate_rows_deleted, 1);
        let b_sessions: Vec<(uuid::Uuid, Option<String>, Option<String>)> = sqlx::query_as(
            "SELECT id, rivian_session_id, source FROM riviamigo.charge_sessions
             WHERE vehicle_id = $1",
        )
        .bind(vehicle_b)
        .fetch_all(&db.pool)
        .await
        .unwrap();
        assert_eq!(
            b_sessions,
            vec![(
                b_telemetry,
                Some("txn-b".to_string()),
                Some("telemetry+rivian_api".to_string())
            )]
        );
        assert!(!session_exists(&db.pool, foreign_api).await);
        let b_payload_session: Option<uuid::Uuid> = sqlx::query_scalar(
            "SELECT charge_session_id FROM riviamigo.rivian_charge_payloads WHERE vehicle_id = $1",
        )
        .bind(vehicle_b)
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert_eq!(b_payload_session, Some(b_telemetry));

        // A subsequent backfill for B reconciles against B's session instead
        // of colliding with the globally unique Rivian session ID.
        let summary: charge_sessions::ChargeSessionSummaryPayload =
            serde_json::from_value(b_summary).unwrap();
        let reconciled = charge_sessions::reconcile_completed_session_summary(
            &db.pool,
            vehicle_b,
            &summary,
            UnmatchedInsertPolicy::Always,
            None,
        )
        .await
        .unwrap();
        assert_eq!(reconciled, Some(b_telemetry));
        let repeated = charge_sessions::canonicalize_charge_sessions(&db.pool, Some(vehicle_b))
            .await
            .unwrap();
        assert_eq!(repeated.misattributed_sessions_reassigned, 0);
        assert_eq!(repeated.duplicate_rows_deleted, 0);

        // Canonicalization never removes sessions; the API-only rows naming a
        // Rivian outside the user's vehicles wait for A's backfill.
        let a_stats = charge_sessions::canonicalize_charge_sessions(&db.pool, Some(vehicle_a))
            .await
            .unwrap();
        assert_eq!(a_stats.misattributed_sessions_reassigned, 0);
        let canonical_a = charge_sessions::diagnose_charge_sessions(&db.pool, Some(vehicle_a))
            .await
            .unwrap();
        assert_eq!(canonical_a.misattributed_sessions, 4);
        assert_eq!(canonical_a.other_vehicle_api_sessions, 2);
        // B's scope never removes A's rows.
        assert_eq!(
            charge_sessions::remove_other_vehicle_api_sessions(&db.pool, vehicle_b)
                .await
                .unwrap()
                .removed,
            0
        );
        assert_eq!(
            charge_sessions::remove_other_vehicle_api_sessions(&db.pool, vehicle_a)
                .await
                .unwrap()
                .removed,
            2
        );
        for removed in [other_user, unknown_vehicle] {
            assert!(!session_exists(&db.pool, removed).await);
        }
        for kept in [mixed, curve_backed] {
            assert_eq!(session_vehicle(&db.pool, kept).await, vehicle_a);
        }
        let after_a = charge_sessions::diagnose_charge_sessions(&db.pool, Some(vehicle_a))
            .await
            .unwrap();
        assert_eq!(after_a.misattributed_sessions, 2);
        assert_eq!(after_a.other_vehicle_api_sessions, 0);
        let after_b = charge_sessions::diagnose_charge_sessions(&db.pool, Some(vehicle_b))
            .await
            .unwrap();
        assert_eq!(after_b.misattributed_sessions, 0);
        db.cleanup().await;
    }

    /// Issue #122: a non-Rivian EV sharing the owner's Rivian Wall Charger.
    /// Earlier releases attributed its sessions, which carry no `vehicleId`, to
    /// the user's only vehicle. The backfill's removal step deletes Wall
    /// Charger sessions no vehicle reported and sessions naming another Rivian,
    /// and keeps every other row, including other sessions without a vehicle
    /// ID.
    #[tokio::test]
    #[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
    async fn charge_history_removes_sessions_without_vehicle_evidence() {
        let db = DisposableDatabase::new().await;
        let vehicle_id = seed_vehicle(&db.pool).await;
        let rivian_vehicle_id = vehicle_rivian_id(&db.pool, vehicle_id).await;

        /// A Wall Charger summary carrying only the charger's transaction.
        fn wall_charger_summary(
            transaction_id: Option<&str>,
            upstream_vehicle: Option<&str>,
            day: u32,
        ) -> serde_json::Value {
            json!({
                "transactionId": transaction_id,
                "vehicleId": upstream_vehicle,
                "startInstant": format!("2026-08-{day:02}T22:00:00Z"),
                "endInstant": format!("2026-08-{day:02}T23:30:00Z"),
                "chargerType": "WALLBOX",
                "isHomeCharger": true,
                "meta": { "dataSources": [format!("TXN:{}", transaction_id.unwrap_or("none"))] }
            })
        }

        async fn seed_with_meta(
            pool: &PgPool,
            vehicle_id: uuid::Uuid,
            source: &str,
            transaction_id: Option<&str>,
            upstream_vehicle: Option<&str>,
            day: u32,
        ) -> uuid::Uuid {
            let started_at = format!("2026-08-{day:02}T22:00:00Z");
            let ended_at = format!("2026-08-{day:02}T23:30:00Z");
            let session_id = seed_api_attributed_session(
                pool,
                vehicle_id,
                source,
                transaction_id,
                upstream_vehicle,
                &started_at,
                &ended_at,
            )
            .await;
            sqlx::query("UPDATE riviamigo.charge_sessions SET rivian_meta = $2 WHERE id = $1")
                .bind(session_id)
                .bind(wall_charger_summary(transaction_id, upstream_vehicle, day))
                .execute(pool)
                .await
                .expect("seed rivian_meta");
            session_id
        }

        async fn link_payload(
            pool: &PgPool,
            vehicle_id: uuid::Uuid,
            session_id: uuid::Uuid,
            transaction_id: &str,
            upstream_vehicle: Option<&str>,
            day: u32,
        ) {
            record_charge_payload_with_ref(
                pool,
                vehicle_id,
                "getCompletedSessionSummaries",
                Some(transaction_id),
                upstream_vehicle,
                wall_charger_summary(Some(transaction_id), upstream_vehicle, day),
            )
            .await
            .expect("retain summary payload");
            sqlx::query(
                "UPDATE riviamigo.rivian_charge_payloads SET charge_session_id = $2
                 WHERE vehicle_id = $1 AND rivian_transaction_id = $3",
            )
            .bind(vehicle_id)
            .bind(session_id)
            .bind(transaction_id)
            .execute(pool)
            .await
            .expect("link summary payload");
        }

        // Removed: the other EV's Wall Charger session with its payload still
        // retained, an older one whose payload has expired, a session naming
        // a Rivian that is not the user's, and one the user corrected by hand.
        let wallbox = seed_with_meta(
            &db.pool,
            vehicle_id,
            "rivian_api",
            Some("txn-wallbox"),
            None,
            1,
        )
        .await;
        link_payload(&db.pool, vehicle_id, wallbox, "txn-wallbox", None, 1).await;
        let expired = seed_with_meta(
            &db.pool,
            vehicle_id,
            "rivian_api",
            Some("txn-expired"),
            Some(""),
            2,
        )
        .await;
        let other_rivian = seed_with_meta(
            &db.pool,
            vehicle_id,
            "rivian_api",
            Some("txn-other-rivian"),
            Some("someone-elses-rivian"),
            3,
        )
        .await;
        let corrected = seed_with_meta(
            &db.pool,
            vehicle_id,
            "rivian_api",
            Some("txn-corrected"),
            None,
            4,
        )
        .await;
        sqlx::query(
            "UPDATE riviamigo.charge_sessions
             SET cost_override_mode = 'free', location_override_mode = 'none'
             WHERE id = $1",
        )
        .bind(corrected)
        .execute(&db.pool)
        .await
        .unwrap();

        // Kept: the vehicle's own API-only session.
        let own = seed_with_meta(
            &db.pool,
            vehicle_id,
            "rivian_api",
            Some("txn-own"),
            Some(&rivian_vehicle_id),
            5,
        )
        .await;
        // Kept: rows with no stored summary, or a stored summary without a
        // `vehicleId` key, are not evidence either way.
        let legacy = seed_api_attributed_session(
            &db.pool,
            vehicle_id,
            "rivian_api",
            Some("txn-legacy"),
            None,
            "2026-08-06T22:00:00Z",
            "2026-08-06T23:30:00Z",
        )
        .await;
        let keyless = seed_with_meta(
            &db.pool,
            vehicle_id,
            "rivian_api",
            Some("txn-keyless"),
            None,
            7,
        )
        .await;
        sqlx::query(
            "UPDATE riviamigo.charge_sessions SET rivian_meta = rivian_meta - 'vehicleId' WHERE id = $1",
        )
        .bind(keyless)
        .execute(&db.pool)
        .await
        .unwrap();
        // Kept: a retained summary naming the vehicle is linked to the row,
        // whether the row has no Rivian vehicle ID or another Rivian's ID that
        // an older release kept when the own summary was merged into it.
        let confirmed = seed_with_meta(
            &db.pool,
            vehicle_id,
            "rivian_api",
            Some("txn-confirmed"),
            None,
            8,
        )
        .await;
        link_payload(
            &db.pool,
            vehicle_id,
            confirmed,
            "txn-confirmed",
            Some(&rivian_vehicle_id),
            8,
        )
        .await;
        let absorbed = seed_with_meta(
            &db.pool,
            vehicle_id,
            "rivian_api",
            Some("txn-absorbed-foreign"),
            Some("someone-elses-rivian"),
            9,
        )
        .await;
        link_payload(
            &db.pool,
            vehicle_id,
            absorbed,
            "txn-absorbed-own",
            Some(&rivian_vehicle_id),
            9,
        )
        .await;
        // Kept: the vehicle's own telemetry, Rivian charge curve, or Parallax
        // charge curve references the row.
        let telemetry_ref = seed_with_meta(
            &db.pool,
            vehicle_id,
            "rivian_api",
            Some("txn-telemetry-ref"),
            None,
            10,
        )
        .await;
        sqlx::query(
            "INSERT INTO timeseries.telemetry (ts, vehicle_id, charge_session_id)
             VALUES ('2026-08-10T22:30:00Z', $1, $2)",
        )
        .bind(vehicle_id)
        .bind(telemetry_ref)
        .execute(&db.pool)
        .await
        .unwrap();
        let curve_ref = seed_with_meta(
            &db.pool,
            vehicle_id,
            "rivian_api",
            Some("txn-curve-ref"),
            None,
            11,
        )
        .await;
        sqlx::query(
            "INSERT INTO riviamigo.rivian_charge_curve_points (vehicle_id, charge_session_id, ts, power_kw)
             VALUES ($1, $2, '2026-08-11T22:30:00Z', 11)",
        )
        .bind(vehicle_id)
        .bind(curve_ref)
        .execute(&db.pool)
        .await
        .unwrap();
        let parallax_ref = seed_with_meta(
            &db.pool,
            vehicle_id,
            "rivian_api",
            Some("txn-parallax-ref"),
            None,
            12,
        )
        .await;
        sqlx::query(
            "INSERT INTO timeseries.parallax_charge_curve_points
                 (vehicle_id, source_at, segment_index, charge_session_id, power_kw)
             VALUES ($1, '2026-08-12T22:30:00Z', 0, $2, 11)",
        )
        .bind(vehicle_id)
        .bind(parallax_ref)
        .execute(&db.pool)
        .await
        .unwrap();
        // Kept: a mixed-source row is never API-only.
        let mixed = seed_with_meta(
            &db.pool,
            vehicle_id,
            "telemetry+rivian_api",
            Some("txn-mixed"),
            None,
            13,
        )
        .await;
        // Kept: sessions without a vehicle ID that are not Wall Charger
        // sessions no vehicle reported: an unnamed public charge, and a Wall
        // Charger charge that the vehicle reported itself.
        let public_unidentified = seed_with_meta(
            &db.pool,
            vehicle_id,
            "rivian_api",
            Some("txn-public"),
            None,
            15,
        )
        .await;
        sqlx::query(
            "UPDATE riviamigo.charge_sessions
             SET rivian_meta = rivian_meta - 'chargerType' - 'isHomeCharger'
                 || '{\"isPublic\": true, \"meta\": {\"dataSources\": [\"CDRS:cdr-public\", \"TXN:txn-public\"]}}'::jsonb
             WHERE id = $1",
        )
        .bind(public_unidentified)
        .execute(&db.pool)
        .await
        .unwrap();
        let vehicle_reported_wallbox = seed_with_meta(
            &db.pool,
            vehicle_id,
            "rivian_api",
            Some("txn-reported-wallbox"),
            None,
            16,
        )
        .await;
        sqlx::query(
            "UPDATE riviamigo.charge_sessions
             SET rivian_meta = jsonb_set(
                 rivian_meta, '{meta,dataSources}',
                 '[\"TXN:txn-reported-wallbox\", \"VTXN:vtxn-reported-wallbox\"]'::jsonb)
             WHERE id = $1",
        )
        .bind(vehicle_reported_wallbox)
        .execute(&db.pool)
        .await
        .unwrap();
        // Kept: a Wall Charger row into which an older release merged a
        // vehicle-reported summary, shown by its `vtxn` alias.
        let merged_vehicle_report = seed_with_meta(
            &db.pool,
            vehicle_id,
            "rivian_api",
            Some("txn-merged-report"),
            None,
            17,
        )
        .await;
        charge_sessions::upsert_external_aliases(
            &db.pool,
            merged_vehicle_report,
            &[ChargeSessionExternalAlias {
                external_id: "vtxn-merged-report".to_string(),
                alias_kind: ExternalAliasKind::Vtxn,
                transaction_id_grouping_key: None,
            }],
            None,
        )
        .await
        .unwrap();
        // Removed, then re-created: an older release merged the vehicle's own
        // summary into another Rivian's row, and the own payload has expired.
        let absorbed_expired = seed_with_meta(
            &db.pool,
            vehicle_id,
            "rivian_api",
            Some("txn-absorbed-expired-other"),
            Some("someone-elses-rivian"),
            14,
        )
        .await;
        charge_sessions::upsert_external_aliases(
            &db.pool,
            absorbed_expired,
            &[ChargeSessionExternalAlias {
                external_id: "txn-absorbed-expired-own".to_string(),
                alias_kind: ExternalAliasKind::Txn,
                transaction_id_grouping_key: None,
            }],
            None,
        )
        .await
        .unwrap();

        let doomed = [wallbox, expired, other_rivian, corrected, absorbed_expired];
        let before = charge_sessions::diagnose_charge_sessions(&db.pool, Some(vehicle_id))
            .await
            .unwrap();
        assert_eq!(before.other_vehicle_api_sessions, doomed.len() as i64);
        // Canonicalization alone never removes sessions.
        charge_sessions::canonicalize_charge_sessions(&db.pool, Some(vehicle_id))
            .await
            .unwrap();
        for session in doomed {
            assert!(session_exists(&db.pool, session).await);
        }

        let removal = charge_sessions::remove_other_vehicle_api_sessions(&db.pool, vehicle_id)
            .await
            .unwrap();
        assert_eq!(
            removal,
            charge_sessions::OtherVehicleSessionRemoval {
                removed: doomed.len() as u64,
                corrected: 1,
            }
        );
        for session in doomed {
            assert!(!session_exists(&db.pool, session).await);
        }
        // Applying Rivian's history, as the backfill does next, re-creates the
        // own session that was inside the removed row.
        let own_summary: charge_sessions::ChargeSessionSummaryPayload =
            serde_json::from_value(json!({
                "transactionId": "txn-absorbed-expired-own",
                "vehicleId": rivian_vehicle_id,
                "startInstant": "2026-08-14T22:05:00Z",
                "endInstant": "2026-08-14T23:20:00Z",
                "totalEnergyKwh": 18.0
            }))
            .unwrap();
        let recreated = charge_sessions::reconcile_completed_session_summary(
            &db.pool,
            vehicle_id,
            &own_summary,
            UnmatchedInsertPolicy::Always,
            None,
        )
        .await
        .unwrap()
        .expect("own session re-created");
        assert_ne!(recreated, absorbed_expired);
        let recreated_vehicle: Option<String> = sqlx::query_scalar(
            "SELECT rivian_vehicle_id FROM riviamigo.charge_sessions WHERE id = $1",
        )
        .bind(recreated)
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert_eq!(
            recreated_vehicle.as_deref(),
            Some(rivian_vehicle_id.as_str())
        );
        for kept in [
            own,
            legacy,
            keyless,
            confirmed,
            absorbed,
            telemetry_ref,
            curve_ref,
            parallax_ref,
            mixed,
            public_unidentified,
            vehicle_reported_wallbox,
            merged_vehicle_report,
        ] {
            assert!(session_exists(&db.pool, kept).await, "{kept}");
        }
        // The removed row's aliases go with it; its payload stays, unlinked,
        // and replay does not attribute it again.
        let wallbox_aliases: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM riviamigo.charge_session_external_aliases
             WHERE external_id = 'txn-wallbox'",
        )
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert_eq!(wallbox_aliases, 0);
        let wallbox_payload: Option<uuid::Uuid> = sqlx::query_scalar(
            "SELECT charge_session_id FROM riviamigo.rivian_charge_payloads
             WHERE vehicle_id = $1 AND rivian_transaction_id = 'txn-wallbox'",
        )
        .bind(vehicle_id)
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert_eq!(wallbox_payload, None);

        charge_sessions::canonicalize_charge_sessions(&db.pool, Some(vehicle_id))
            .await
            .unwrap();
        let after = charge_sessions::diagnose_charge_sessions(&db.pool, Some(vehicle_id))
            .await
            .unwrap();
        assert_eq!(after.other_vehicle_api_sessions, 0);
        // Only the absorbed row still names another Rivian.
        assert_eq!(after.misattributed_sessions, 1);
        // Replay applied the confirming summary to its row.
        let confirmed_vehicle: Option<String> = sqlx::query_scalar(
            "SELECT rivian_vehicle_id FROM riviamigo.charge_sessions WHERE id = $1",
        )
        .bind(confirmed)
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert_eq!(
            confirmed_vehicle.as_deref(),
            Some(rivian_vehicle_id.as_str())
        );
        let remaining: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM riviamigo.charge_sessions WHERE vehicle_id = $1",
        )
        .bind(vehicle_id)
        .fetch_one(&db.pool)
        .await
        .unwrap();
        // Twelve kept rows plus the re-created own session.
        assert_eq!(remaining, 13);
        assert_eq!(
            charge_sessions::remove_other_vehicle_api_sessions(&db.pool, vehicle_id)
                .await
                .unwrap(),
            charge_sessions::OtherVehicleSessionRemoval::default()
        );
        db.cleanup().await;
    }

    #[tokio::test]
    #[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
    async fn charge_history_merge_promotes_only_unowned_external_ids() {
        let db = DisposableDatabase::new().await;
        for foreign_owner in [false, true] {
            let vehicle_id = seed_vehicle(&db.pool).await;
            let canonical = seed_charge_session(&db.pool, vehicle_id).await;
            let duplicate = seed_charge_session(&db.pool, vehicle_id).await;
            let local_id = format!("local-{vehicle_id}");
            let preferred_id = format!("preferred-{vehicle_id}");
            sqlx::query(
                "UPDATE riviamigo.charge_sessions
                 SET source = 'telemetry', rivian_session_id = $2,
                     ended_at = started_at + interval '1 hour'
                 WHERE id = $1",
            )
            .bind(canonical)
            .bind(&local_id)
            .execute(&db.pool)
            .await
            .unwrap();
            sqlx::query("UPDATE riviamigo.charge_sessions SET source = 'rivian_api' WHERE id = $1")
                .bind(duplicate)
                .execute(&db.pool)
                .await
                .unwrap();
            let owner = if foreign_owner {
                let other_vehicle = seed_vehicle(&db.pool).await;
                seed_charge_session(&db.pool, other_vehicle).await
            } else {
                duplicate
            };
            sqlx::query(
                "UPDATE riviamigo.charge_sessions SET rivian_session_id = $2 WHERE id = $1",
            )
            .bind(owner)
            .bind(&preferred_id)
            .execute(&db.pool)
            .await
            .unwrap();
            charge_sessions::upsert_external_aliases(
                &db.pool,
                duplicate,
                &[ChargeSessionExternalAlias {
                    external_id: preferred_id.clone(),
                    alias_kind: ExternalAliasKind::Cdrs,
                    transaction_id_grouping_key: None,
                }],
                None,
            )
            .await
            .unwrap();

            let stats = charge_sessions::canonicalize_charge_sessions(&db.pool, Some(vehicle_id))
                .await
                .unwrap();
            assert_eq!(stats.clusters_merged, 1);
            assert_eq!(stats.duplicate_rows_deleted, 1);
            let sessions: Vec<(uuid::Uuid, String)> = sqlx::query_as(
                "SELECT id, rivian_session_id FROM riviamigo.charge_sessions WHERE vehicle_id = $1",
            )
            .bind(vehicle_id)
            .fetch_all(&db.pool)
            .await
            .unwrap();
            assert_eq!(
                sessions,
                vec![(
                    canonical,
                    if foreign_owner {
                        local_id
                    } else {
                        preferred_id.clone()
                    }
                )]
            );
            let alias_owner: uuid::Uuid = sqlx::query_scalar(
                "SELECT charge_session_id FROM riviamigo.charge_session_external_aliases
                 WHERE external_id = $1",
            )
            .bind(&preferred_id)
            .fetch_one(&db.pool)
            .await
            .unwrap();
            assert_eq!(alias_owner, canonical);
            if foreign_owner {
                let unchanged_owner: uuid::Uuid = sqlx::query_scalar(
                    "SELECT id FROM riviamigo.charge_sessions WHERE rivian_session_id = $1",
                )
                .bind(&preferred_id)
                .fetch_one(&db.pool)
                .await
                .unwrap();
                assert_eq!(unchanged_owner, owner);
            }
            let repeated =
                charge_sessions::canonicalize_charge_sessions(&db.pool, Some(vehicle_id))
                    .await
                    .unwrap();
            assert_eq!(repeated.duplicate_rows_deleted, 0);
        }
        db.cleanup().await;
    }

    #[tokio::test]
    #[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
    async fn concurrent_auth_rejections_refresh_once_without_stale_overwrite() {
        let db = DisposableDatabase::new().await;
        let vehicle_id = seed_vehicle(&db.pool).await;
        let identity = age::x25519::Identity::generate();
        let age_key = identity.to_string().expose_secret().to_owned();
        let rejected = RivianTokenBundle {
            access_token: "access".into(),
            refresh_token: "refresh".into(),
            app_session_token: "rejected-app".into(),
            user_session_token: "user".into(),
            csrf_token: "rejected-csrf".into(),
            created_at: Utc::now(),
        };
        let encrypted = encrypt_tokens(&rejected, &identity).unwrap();
        sqlx::query(
            "INSERT INTO riviamigo.vehicle_credentials(vehicle_id,encrypted_tokens,token_created_at) VALUES($1,$2,$3)",
        )
        .bind(vehicle_id)
        .bind(encrypted)
        .bind(rejected.created_at)
        .execute(&db.pool)
        .await
        .unwrap();

        let refresh_count = Arc::new(AtomicUsize::new(0));
        let app = Router::new()
            .route(
                "/graphql",
                post(
                    |State(count): State<Arc<AtomicUsize>>, Json(_body): Json<serde_json::Value>| async move {
                        count.fetch_add(1, Ordering::SeqCst);
                        Json(json!({"data":{"createCsrfToken":{"csrfToken":"fresh-csrf","appSessionToken":"fresh-app"}}}))
                    },
                ),
            )
            .with_state(refresh_count.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        std::env::set_var(
            "RIVIAN_GRAPHQL_GATEWAY_URL",
            format!("http://{address}/graphql"),
        );

        let client = reqwest::Client::new();
        let (left, right) = tokio::join!(
            super::try_refresh_csrf(vehicle_id, &rejected, &client, &db.pool, &age_key),
            super::try_refresh_csrf(vehicle_id, &rejected, &client, &db.pool, &age_key),
        );
        let left = left.unwrap();
        let right = right.unwrap();
        assert_eq!(refresh_count.load(Ordering::SeqCst), 1);
        assert_eq!(left.csrf_token, "fresh-csrf");
        assert_eq!(right.csrf_token, "fresh-csrf");

        let persisted = sqlx::query_scalar::<_, Vec<u8>>(
            "SELECT encrypted_tokens FROM riviamigo.vehicle_credentials WHERE vehicle_id=$1",
        )
        .bind(vehicle_id)
        .fetch_one(&db.pool)
        .await
        .unwrap();
        let persisted = decrypt_tokens(&persisted, &identity).unwrap();
        assert_eq!(persisted.csrf_token, "fresh-csrf");
        assert_eq!(persisted.app_session_token, "fresh-app");

        std::env::remove_var("RIVIAN_GRAPHQL_GATEWAY_URL");
        server.abort();
        db.cleanup().await;
    }

    #[tokio::test]
    #[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
    async fn record_charge_payload_reuses_a_valid_canonical() {
        let db = DisposableDatabase::new().await;
        let vehicle_id = seed_vehicle(&db.pool).await;
        let payload = serde_json::json!({"state":"complete","energy":12.5});
        let first = recorded_payload(
            record_charge_payload_with_ref(
                &db.pool,
                vehicle_id,
                "history",
                Some("tx-1"),
                Some("rv-1"),
                payload.clone(),
            )
            .await
            .unwrap(),
        );
        let second = recorded_payload(
            record_charge_payload_with_ref(
                &db.pool,
                vehicle_id,
                "history",
                Some("tx-1"),
                Some("rv-1"),
                payload,
            )
            .await
            .unwrap(),
        );
        assert!(!first.0.unchanged);
        assert!(!first.1);
        assert!(second.0.unchanged);
        assert_eq!(first.0.payload_id, second.0.payload_id);
        assert_eq!(payload_count(&db.pool, vehicle_id).await, 1);
        db.cleanup().await;
    }

    #[tokio::test]
    #[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
    async fn record_charge_payload_repairs_an_orphan_survivor_without_duplicate() {
        let db = DisposableDatabase::new().await;
        let vehicle_id = seed_vehicle(&db.pool).await;
        let payload = serde_json::json!({"state":"orphan"});
        let orphaned = recorded_payload(
            record_charge_payload_with_ref(
                &db.pool,
                vehicle_id,
                "history",
                Some("tx-orphan"),
                Some("rv-1"),
                payload.clone(),
            )
            .await
            .unwrap(),
        )
        .0;
        let survivor = uuid::Uuid::new_v4();
        sqlx::query("INSERT INTO riviamigo.rivian_charge_payloads (id, vehicle_id, operation, rivian_transaction_id, rivian_vehicle_id, payload) VALUES ($1,$2,'history','tx-orphan','rv-1',$3)")
            .bind(survivor).bind(vehicle_id).bind(&payload).execute(&db.pool).await.unwrap();
        let alias_session_id = seed_charge_session(&db.pool, vehicle_id).await;
        sqlx::query(
            "INSERT INTO riviamigo.charge_session_external_aliases
             (charge_session_id, external_id, alias_kind, latest_payload_id, latest_payload_captured_at)
             VALUES ($1, 'orphan-alias', 'test', $2, now())",
        )
        .bind(alias_session_id)
        .bind(orphaned.payload_id)
        .execute(&db.pool)
        .await
        .unwrap();
        sqlx::query("DELETE FROM riviamigo.rivian_charge_payloads WHERE id = $1")
            .bind(orphaned.payload_id)
            .execute(&db.pool)
            .await
            .unwrap();
        let result = recorded_payload(
            record_charge_payload_with_ref(
                &db.pool,
                vehicle_id,
                "history",
                Some("tx-orphan"),
                Some("rv-1"),
                payload,
            )
            .await
            .unwrap(),
        );
        assert!(result.1);
        assert_eq!(result.0.payload_id, survivor);
        assert_eq!(payload_count(&db.pool, vehicle_id).await, 1);
        let canonical: uuid::Uuid = sqlx::query_scalar(
            "SELECT canonical_payload_id FROM riviamigo.rivian_charge_payload_identities",
        )
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert_eq!(canonical, survivor);
        let alias_payload_id: Option<uuid::Uuid> = sqlx::query_scalar(
            "SELECT latest_payload_id FROM riviamigo.charge_session_external_aliases
             WHERE charge_session_id = $1 AND external_id = 'orphan-alias'",
        )
        .bind(alias_session_id)
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert_eq!(alias_payload_id, Some(survivor));
        db.cleanup().await;
    }

    #[tokio::test]
    #[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
    async fn record_charge_payload_tombstones_expired_evidence_without_replacement() {
        let db = DisposableDatabase::new().await;
        let vehicle_id = seed_vehicle(&db.pool).await;
        let payload = serde_json::json!({"state":"replaced"});
        let first = recorded_payload(
            record_charge_payload_with_ref(
                &db.pool,
                vehicle_id,
                "history",
                Some("tx-replaced"),
                Some("rv-1"),
                payload.clone(),
            )
            .await
            .unwrap(),
        )
        .0;
        sqlx::query("DELETE FROM riviamigo.rivian_charge_payloads WHERE id = $1")
            .bind(first.payload_id)
            .execute(&db.pool)
            .await
            .unwrap();
        let expired = record_charge_payload_with_ref(
            &db.pool,
            vehicle_id,
            "history",
            Some("tx-replaced"),
            Some("rv-1"),
            payload,
        )
        .await
        .unwrap();
        assert!(matches!(
            expired,
            ChargePayloadRecordOutcome::EvidenceExpired
        ));
        assert_eq!(payload_count(&db.pool, vehicle_id).await, 0);
        let canonical: Option<uuid::Uuid> = sqlx::query_scalar(
            "SELECT canonical_payload_id FROM riviamigo.rivian_charge_payload_identities",
        )
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert_eq!(canonical, None);
        db.cleanup().await;
    }

    #[tokio::test]
    #[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
    async fn record_charge_payload_concurrent_calls_converge_on_one_row() {
        let db = DisposableDatabase::new().await;
        let vehicle_id = seed_vehicle(&db.pool).await;
        let payload = serde_json::json!({"state":"concurrent"});
        let calls = (0..8).map(|_| {
            record_charge_payload_with_ref(
                &db.pool,
                vehicle_id,
                "history",
                Some("tx-concurrent"),
                Some("rv-1"),
                payload.clone(),
            )
        });
        let results = futures::future::join_all(calls).await;
        let ids: std::collections::HashSet<_> = results
            .into_iter()
            .map(|result| recorded_payload(result.unwrap()).0.payload_id)
            .collect();
        assert_eq!(ids.len(), 1);
        assert_eq!(payload_count(&db.pool, vehicle_id).await, 1);
        db.cleanup().await;
    }

    #[tokio::test]
    #[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
    async fn concurrent_expired_payload_replay_never_recreates_json_evidence() {
        let db = DisposableDatabase::new().await;
        let vehicle_id = seed_vehicle(&db.pool).await;
        let payload = serde_json::json!({"state":"expired-concurrent"});
        let original = recorded_payload(
            record_charge_payload_with_ref(
                &db.pool,
                vehicle_id,
                "history",
                Some("tx-expired-concurrent"),
                Some("rv-1"),
                payload.clone(),
            )
            .await
            .unwrap(),
        )
        .0;
        sqlx::query("DELETE FROM riviamigo.rivian_charge_payloads WHERE id = $1")
            .bind(original.payload_id)
            .execute(&db.pool)
            .await
            .unwrap();

        let results = futures::future::join_all((0..8).map(|_| {
            record_charge_payload_with_ref(
                &db.pool,
                vehicle_id,
                "history",
                Some("tx-expired-concurrent"),
                Some("rv-1"),
                payload.clone(),
            )
        }))
        .await;
        assert!(results
            .into_iter()
            .all(|result| matches!(result.unwrap(), ChargePayloadRecordOutcome::EvidenceExpired)));
        assert_eq!(payload_count(&db.pool, vehicle_id).await, 0);
        db.cleanup().await;
    }

    #[tokio::test]
    #[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
    async fn retention_reconciler_clears_orphan_identity_and_alias_cache() {
        let db = DisposableDatabase::new().await;
        let vehicle_id = seed_vehicle(&db.pool).await;
        let payload = serde_json::json!({"state":"reconcile-orphan"});
        let recorded = recorded_payload(
            record_charge_payload_with_ref(
                &db.pool,
                vehicle_id,
                "history",
                Some("tx-reconcile"),
                Some("rv-1"),
                payload,
            )
            .await
            .unwrap(),
        )
        .0;
        let session_id = seed_charge_session(&db.pool, vehicle_id).await;
        sqlx::query(
            "INSERT INTO riviamigo.charge_session_external_aliases
             (charge_session_id, external_id, alias_kind, latest_payload_id, latest_payload_captured_at)
             VALUES ($1, 'retention-orphan', 'test', $2, now())",
        )
        .bind(session_id)
        .bind(recorded.payload_id)
        .execute(&db.pool)
        .await
        .unwrap();
        sqlx::query("DELETE FROM riviamigo.rivian_charge_payloads WHERE id = $1")
            .bind(recorded.payload_id)
            .execute(&db.pool)
            .await
            .unwrap();

        assert_eq!(
            reconcile_retained_payload_references(&db.pool, 10)
                .await
                .unwrap(),
            (1, 1)
        );
        let canonical: Option<uuid::Uuid> = sqlx::query_scalar(
            "SELECT canonical_payload_id FROM riviamigo.rivian_charge_payload_identities",
        )
        .fetch_one(&db.pool)
        .await
        .unwrap();
        let alias: (Option<uuid::Uuid>, Option<chrono::DateTime<Utc>>) = sqlx::query_as(
            "SELECT latest_payload_id, latest_payload_captured_at
             FROM riviamigo.charge_session_external_aliases
             WHERE charge_session_id = $1 AND external_id = 'retention-orphan'",
        )
        .bind(session_id)
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert_eq!(canonical, None);
        assert_eq!(alias, (None, None));
        db.cleanup().await;
    }

    #[tokio::test]
    #[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
    async fn retention_reconciler_clears_stale_alias_when_identity_keeps_a_survivor() {
        let db = DisposableDatabase::new().await;
        let vehicle_id = seed_vehicle(&db.pool).await;
        let keeper = recorded_payload(
            record_charge_payload_with_ref(
                &db.pool,
                vehicle_id,
                "history",
                Some("tx-keeper"),
                Some("rv-1"),
                serde_json::json!({"state":"keeper"}),
            )
            .await
            .unwrap(),
        )
        .0;
        let victim = uuid::Uuid::new_v4();
        sqlx::query(
            "INSERT INTO riviamigo.rivian_charge_payloads
             (id, vehicle_id, operation, payload)
             VALUES ($1, $2, 'compaction-victim', '{\"state\":\"victim\"}'::jsonb)",
        )
        .bind(victim)
        .bind(vehicle_id)
        .execute(&db.pool)
        .await
        .unwrap();
        let session_id = seed_charge_session(&db.pool, vehicle_id).await;
        sqlx::query(
            "INSERT INTO riviamigo.charge_session_external_aliases
             (charge_session_id, external_id, alias_kind, latest_payload_id, latest_payload_captured_at)
             VALUES ($1, 'compactor-race', 'test', $2, now())",
        )
        .bind(session_id)
        .bind(victim)
        .execute(&db.pool)
        .await
        .unwrap();
        sqlx::query("DELETE FROM riviamigo.rivian_charge_payloads WHERE id = $1")
            .bind(victim)
            .execute(&db.pool)
            .await
            .unwrap();

        assert_eq!(
            reconcile_retained_payload_references(&db.pool, 10)
                .await
                .unwrap(),
            (0, 1)
        );
        let canonical: Option<uuid::Uuid> = sqlx::query_scalar(
            "SELECT canonical_payload_id FROM riviamigo.rivian_charge_payload_identities",
        )
        .fetch_one(&db.pool)
        .await
        .unwrap();
        let alias: (Option<uuid::Uuid>, Option<chrono::DateTime<Utc>>) = sqlx::query_as(
            "SELECT latest_payload_id, latest_payload_captured_at
             FROM riviamigo.charge_session_external_aliases
             WHERE charge_session_id = $1 AND external_id = 'compactor-race'",
        )
        .bind(session_id)
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert_eq!(canonical, Some(keeper.payload_id));
        assert_eq!(alias, (None, None));
        db.cleanup().await;
    }

    #[tokio::test]
    #[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
    async fn retention_reference_migration_preserves_the_ninety_day_policy() {
        let db = DisposableDatabase::new().await;
        let nullable: String = sqlx::query_scalar(
            "SELECT is_nullable
             FROM information_schema.columns
             WHERE table_schema = 'riviamigo'
               AND table_name = 'rivian_charge_payload_identities'
               AND column_name = 'canonical_payload_id'",
        )
        .fetch_one(&db.pool)
        .await
        .unwrap();
        let retention_is_unchanged: bool = sqlx::query_scalar(
            "SELECT EXISTS (
                 SELECT 1
                 FROM timescaledb_information.jobs
                 WHERE hypertable_schema = 'riviamigo'
                   AND hypertable_name = 'rivian_charge_payloads'
                   AND proc_name = 'policy_retention'
                   AND (config ->> 'drop_after')::interval = interval '90 days'
             )",
        )
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert_eq!(nullable, "YES");
        assert!(retention_is_unchanged);
        db.cleanup().await;
    }

    #[test]
    fn live_session_redis_contract_uses_expected_key_and_ttl() {
        let vehicle_id = uuid::Uuid::parse_str("76d88de5-f6fa-41cb-b560-126defb7885b").unwrap();
        assert_eq!(
            live_session_redis_key(vehicle_id),
            "vehicle:76d88de5-f6fa-41cb-b560-126defb7885b:live_session"
        );
        assert_eq!(LIVE_SESSION_TTL_SECONDS, 120);
    }

    #[test]
    fn charging_session_normalization_keeps_observed_values_and_converts_seconds() {
        let event = parse_charging_session_message(
            r#"{"type":"next","payload":{"data":{"chargingSession":{"chartData":[{"soc":66.0,"powerKW":9.5,"startTime":"2026-08-18T12:00:00Z"}],"liveData":{"powerKW":9.5,"totalChargedEnergy":12.5,"rangeAddedThisSession":44.0,"timeRemaining":120,"vehicleChargerState":"charging_active","startTime":"2026-08-18T12:00:00Z"}}}}}"#,
        )
        .unwrap()
        .unwrap();

        let live = super::normalize_charging_session(&event, Utc::now()).unwrap();
        assert_eq!(live.soc_pct, Some(66.0));
        assert_eq!(live.power_kw, Some(9.5));
        assert_eq!(live.energy_kwh, Some(12.5));
        assert_eq!(live.range_added_km, Some(44.0));
        assert_eq!(live.time_remaining_min, Some(2.0));
        assert_eq!(
            live.vehicle_charger_state.as_deref(),
            Some("charging_active")
        );
    }

    #[test]
    fn empty_charging_session_frame_does_not_publish_null_snapshot() {
        let event = parse_charging_session_message(
            r#"{"type":"next","payload":{"data":{"chargingSession":{"liveData":{"powerKW":null,"kilometersChargedPerHour":null,"rangeAddedThisSession":null,"totalChargedEnergy":null,"timeElapsed":null,"timeRemaining":null,"price":null,"currency":null,"isFreeSession":null,"vehicleChargerState":null,"startTime":null},"chartData":[]}}}}"#,
        )
        .unwrap()
        .unwrap();

        assert!(super::normalize_charging_session(&event, Utc::now()).is_none());
    }

    #[test]
    fn live_history_query_uses_the_current_id_variable_contract() {
        assert!(LIVE_SESSION_HISTORY_QUERY.contains("$vehicleId: ID!"));
        assert!(!LIVE_SESSION_HISTORY_QUERY.contains("$vehicleId: String!"));
    }

    #[test]
    fn only_unchanged_payloads_with_a_live_session_link_skip_reconciliation() {
        let session_id = uuid::Uuid::new_v4();
        let base = ChargeSessionPayloadRef {
            payload_id: uuid::Uuid::new_v4(),
            captured_at: Utc::now(),
            charge_session_id: Some(session_id),
            unchanged: true,
        };

        assert_eq!(unchanged_linked_session(Some(base)), Some(session_id));
        assert_eq!(
            unchanged_linked_session(Some(ChargeSessionPayloadRef {
                unchanged: false,
                ..base
            })),
            None
        );
        assert_eq!(
            unchanged_linked_session(Some(ChargeSessionPayloadRef {
                charge_session_id: None,
                ..base
            })),
            None
        );
    }

    #[test]
    fn normalizes_documented_charger_types() {
        assert_eq!(normalize_api_charger_type(Some("wallbox")), Some("ac"));
        assert_eq!(normalize_api_charger_type(Some("Level2")), Some("ac"));
        assert_eq!(normalize_api_charger_type(Some("dcfc")), Some("dc"));
        assert_eq!(normalize_api_charger_type(Some("mystery")), None);
    }

    // ── Regression: home-session inference bug ──────────────────────────────
    // The previous version inferred `is_rivian_network = Some(true)` whenever
    // `isRoamingNetwork=false` AND `isHomeCharger` was null/false — which
    // mis-flagged home AC sessions as paid Rivian-network rows and let the
    // cost service substitute `rivian_paid_total` for the real profile cost.
    // The fix: infer ONLY from an explicit known vendor string.

    #[test]
    fn home_session_with_null_vendor_is_not_rivian_network() {
        // The exact shape Rivian returns for a typical home charger: no vendor
        // tag, no roaming/home-charger flags set.
        assert_eq!(infer_is_rivian_network(None), None);
    }

    #[test]
    fn known_paid_networks_are_identified() {
        assert_eq!(infer_is_rivian_network(Some("Rivian")), Some(true));
        assert_eq!(
            infer_is_rivian_network(Some("Electrify America")),
            Some(true)
        );
        assert_eq!(infer_is_rivian_network(Some("EVgo")), Some(true));
        assert_eq!(infer_is_rivian_network(Some("ChargePoint")), Some(true));
        assert_eq!(infer_is_rivian_network(Some("Tesla")), Some(true));
    }

    #[test]
    fn unknown_vendor_is_not_a_paid_network() {
        // Defensive: an unrecognized vendor name should not be assumed paid.
        assert_eq!(
            infer_is_rivian_network(Some("Some Random EVSE")),
            Some(false)
        );
    }

    #[test]
    fn vendor_matching_is_case_insensitive() {
        assert_eq!(infer_is_rivian_network(Some("RIVIAN")), Some(true));
        assert_eq!(infer_is_rivian_network(Some("rivian")), Some(true));
    }

    #[test]
    fn vendor_matching_ignores_spacing_and_suffixes() {
        for vendor in [
            "ELECTRIFY_AMERICA",
            "ElectrifyAmerica",
            " Electrify America ",
            "Rivian Adventure Network",
            "Tesla Supercharger",
            "EVgo Fast Charging",
            "IONNA",
        ] {
            assert_eq!(
                infer_is_rivian_network(Some(vendor)),
                Some(true),
                "{vendor}"
            );
        }
        assert_eq!(infer_is_rivian_network(Some("   ")), None);
    }

    #[test]
    fn charger_type_inference_keeps_level_2_networks_unknown() {
        use crate::services::charge_sessions::infer_api_charger_type;
        assert_eq!(infer_api_charger_type(Some("Rivian"), None), Some("dc"));
        assert_eq!(
            infer_api_charger_type(Some("RIVIAN_ADVENTURE_NETWORK"), None),
            Some("dc")
        );
        assert_eq!(infer_api_charger_type(Some("Rivian Waypoints"), None), None);
        assert_eq!(infer_api_charger_type(Some("ChargePoint"), None), None);
        assert_eq!(
            infer_api_charger_type(Some("Tesla"), Some(true)),
            Some("ac")
        );
    }
}
