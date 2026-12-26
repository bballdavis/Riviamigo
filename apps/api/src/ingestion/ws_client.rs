//! Rivian WebSocket subscription client with reconnect logic.

use chrono::{DateTime, Utc};
use futures::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU32, Ordering};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::{
    client::IntoClientRequest, protocol::CloseFrame, Error as WsError, Message,
};
use uuid::Uuid;

use crate::models::telemetry::TelemetryEvent;
use crate::{
    config::Config,
    ingestion::{
        parser,
        rivian_ws_backoff::{self, HoldReason, SessionHold},
        session_store::RivianTokenBundle,
    },
};

const WS_URL: &str = "wss://api.rivian.com/gql-consumer-subscriptions/graphql";
const RIVIAN_CONNECTION_TTL_EXPIRED_CODE: u16 = 4420;
const RIVIAN_CONNECTION_TTL_EXPIRED_REASON: &str = "Connection TTL expired";
const RIVIAN_NO_ACTIVE_SUBSCRIPTIONS_CODE: u16 = 4410;
/// How long Rivian may take to acknowledge `connection_init`.
const CONNECTION_ACK_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);
const VEHICLE_STATE_FIELD_FAILURE_DISABLE_THRESHOLD: u32 = 2;
const KNOWN_UNSUPPORTED_VEHICLE_STATE_FIELDS: &[&str] = &[
    "cabinClimateExteriorTemperature",
    "cabinClimateRunning",
    "vehiclePowerOutput",
    "regenerativeBrakingPower",
];

#[derive(Debug, Clone, PartialEq, Eq)]
enum WsLoopEnd {
    Shutdown,
    ConnectionTtlExpired,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WsInboundKind {
    Control,
    Heartbeat,
    Telemetry,
    ChargingSession,
}

impl WsInboundKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Control => "control",
            Self::Heartbeat => "heartbeat",
            Self::Telemetry => "telemetry",
            Self::ChargingSession => "charging_session",
        }
    }
}

#[derive(Debug, Clone)]
pub struct WsInboundEvent {
    pub kind: WsInboundKind,
    pub received_at: DateTime<Utc>,
    pub raw: String,
    pub message_type: Option<String>,
    pub telemetry: Option<TelemetryEvent>,
    pub charging_session: Option<parser::ChargingSessionEvent>,
    pub battery_cell_type: Option<String>,
}

#[derive(Debug, Clone, Copy)]
struct VehicleStateField {
    name: &'static str,
    selection: &'static str,
    critical_reason: Option<&'static str>,
}

impl VehicleStateField {
    const fn optional(name: &'static str, selection: &'static str) -> Self {
        Self {
            name,
            selection,
            critical_reason: None,
        }
    }

    const fn critical(
        name: &'static str,
        selection: &'static str,
        critical_reason: &'static str,
    ) -> Self {
        Self {
            name,
            selection,
            critical_reason: Some(critical_reason),
        }
    }
}

const VEHICLE_STATE_FIELDS: &[VehicleStateField] = &[
    VehicleStateField::critical(
        "cloudConnection",
        "cloudConnection { isOnline lastSync }",
        "online/offline freshness",
    ),
    VehicleStateField::critical(
        "powerState",
        "powerState { timeStamp value }",
        "vehicle state",
    ),
    VehicleStateField::critical(
        "chargerState",
        "chargerState { timeStamp value }",
        "charging state",
    ),
    VehicleStateField::critical(
        "chargerStatus",
        "chargerStatus { timeStamp value }",
        "charging state",
    ),
    VehicleStateField::critical(
        "timeToEndOfCharge",
        "timeToEndOfCharge { timeStamp value }",
        "charging estimates",
    ),
    VehicleStateField::critical(
        "batteryLevel",
        "batteryLevel { timeStamp value }",
        "battery state",
    ),
    VehicleStateField::critical(
        "batteryCapacity",
        "batteryCapacity { timeStamp value }",
        "battery state",
    ),
    VehicleStateField::critical(
        "batteryLimit",
        "batteryLimit { timeStamp value }",
        "battery state",
    ),
    VehicleStateField::critical(
        "distanceToEmpty",
        "distanceToEmpty { timeStamp value }",
        "range state",
    ),
    VehicleStateField::critical(
        "gnssLocation",
        "gnssLocation { timeStamp latitude longitude }",
        "location/trips",
    ),
    VehicleStateField::critical("gnssSpeed", "gnssSpeed { timeStamp value }", "trips"),
    VehicleStateField::optional("gnssAltitude", "gnssAltitude { timeStamp value }"),
    VehicleStateField::optional("gnssBearing", "gnssBearing { timeStamp value }"),
    VehicleStateField::critical("driveMode", "driveMode { timeStamp value }", "trips"),
    VehicleStateField::optional("limitedAccelCold", "limitedAccelCold { timeStamp value }"),
    VehicleStateField::optional("limitedRegenCold", "limitedRegenCold { timeStamp value }"),
    VehicleStateField::critical("gearStatus", "gearStatus { timeStamp value }", "trips"),
    VehicleStateField::critical(
        "vehicleMileage",
        "vehicleMileage { timeStamp value }",
        "odometer/trips",
    ),
    VehicleStateField::optional(
        "tirePressureStatusFrontLeft",
        "tirePressureStatusFrontLeft { timeStamp value }",
    ),
    VehicleStateField::optional(
        "tirePressureStatusValidFrontLeft",
        "tirePressureStatusValidFrontLeft { timeStamp value }",
    ),
    VehicleStateField::optional(
        "tirePressureStatusFrontRight",
        "tirePressureStatusFrontRight { timeStamp value }",
    ),
    VehicleStateField::optional(
        "tirePressureStatusValidFrontRight",
        "tirePressureStatusValidFrontRight { timeStamp value }",
    ),
    VehicleStateField::optional(
        "tirePressureStatusRearLeft",
        "tirePressureStatusRearLeft { timeStamp value }",
    ),
    VehicleStateField::optional(
        "tirePressureStatusValidRearLeft",
        "tirePressureStatusValidRearLeft { timeStamp value }",
    ),
    VehicleStateField::optional(
        "tirePressureStatusRearRight",
        "tirePressureStatusRearRight { timeStamp value }",
    ),
    VehicleStateField::optional(
        "tirePressureStatusValidRearRight",
        "tirePressureStatusValidRearRight { timeStamp value }",
    ),
    VehicleStateField::optional(
        "tirePressureFrontLeft",
        "tirePressureFrontLeft { timeStamp value }",
    ),
    VehicleStateField::optional(
        "tirePressureFrontRight",
        "tirePressureFrontRight { timeStamp value }",
    ),
    VehicleStateField::optional(
        "tirePressureRearLeft",
        "tirePressureRearLeft { timeStamp value }",
    ),
    VehicleStateField::optional(
        "tirePressureRearRight",
        "tirePressureRearRight { timeStamp value }",
    ),
    VehicleStateField::optional(
        "doorFrontLeftLocked",
        "doorFrontLeftLocked { timeStamp value }",
    ),
    VehicleStateField::optional(
        "doorFrontRightLocked",
        "doorFrontRightLocked { timeStamp value }",
    ),
    VehicleStateField::optional(
        "doorRearLeftLocked",
        "doorRearLeftLocked { timeStamp value }",
    ),
    VehicleStateField::optional(
        "doorRearRightLocked",
        "doorRearRightLocked { timeStamp value }",
    ),
    VehicleStateField::optional(
        "doorFrontLeftClosed",
        "doorFrontLeftClosed { timeStamp value }",
    ),
    VehicleStateField::optional(
        "doorFrontRightClosed",
        "doorFrontRightClosed { timeStamp value }",
    ),
    VehicleStateField::optional(
        "doorRearLeftClosed",
        "doorRearLeftClosed { timeStamp value }",
    ),
    VehicleStateField::optional(
        "doorRearRightClosed",
        "doorRearRightClosed { timeStamp value }",
    ),
    VehicleStateField::optional(
        "closureFrunkLocked",
        "closureFrunkLocked { timeStamp value }",
    ),
    VehicleStateField::optional(
        "closureFrunkClosed",
        "closureFrunkClosed { timeStamp value }",
    ),
    VehicleStateField::optional(
        "closureLiftgateLocked",
        "closureLiftgateLocked { timeStamp value }",
    ),
    VehicleStateField::optional(
        "closureLiftgateClosed",
        "closureLiftgateClosed { timeStamp value }",
    ),
    VehicleStateField::optional(
        "closureTailgateLocked",
        "closureTailgateLocked { timeStamp value }",
    ),
    VehicleStateField::optional(
        "closureTailgateClosed",
        "closureTailgateClosed { timeStamp value }",
    ),
    VehicleStateField::optional(
        "otaAvailableVersion",
        "otaAvailableVersion { timeStamp value }",
    ),
    VehicleStateField::optional("batteryCellType", "batteryCellType { timeStamp value }"),
    VehicleStateField::optional("otaCurrentVersion", "otaCurrentVersion { timeStamp value }"),
    VehicleStateField::optional("otaStatus", "otaStatus { timeStamp value }"),
    VehicleStateField::optional("otaCurrentStatus", "otaCurrentStatus { timeStamp value }"),
    // OTA progress and build identity (issue #230). Optional: a schema that
    // rejects one drops only that field.
    VehicleStateField::optional(
        "otaDownloadProgress",
        "otaDownloadProgress { timeStamp value }",
    ),
    VehicleStateField::optional(
        "otaInstallProgress",
        "otaInstallProgress { timeStamp value }",
    ),
    VehicleStateField::optional("otaInstallReady", "otaInstallReady { timeStamp value }"),
    VehicleStateField::optional(
        "otaInstallDuration",
        "otaInstallDuration { timeStamp value }",
    ),
    VehicleStateField::optional("otaInstallType", "otaInstallType { timeStamp value }"),
    VehicleStateField::optional("otaInstallTime", "otaInstallTime { timeStamp value }"),
    VehicleStateField::optional(
        "otaCurrentVersionGitHash",
        "otaCurrentVersionGitHash { timeStamp value }",
    ),
    VehicleStateField::optional(
        "otaAvailableVersionGitHash",
        "otaAvailableVersionGitHash { timeStamp value }",
    ),
    VehicleStateField::optional(
        "cabinClimateInteriorTemperature",
        "cabinClimateInteriorTemperature { timeStamp value }",
    ),
    VehicleStateField::optional(
        "cabinClimateDriverTemperature",
        "cabinClimateDriverTemperature { timeStamp value }",
    ),
    VehicleStateField::critical(
        "cabinClimateExteriorTemperature",
        "cabinClimateExteriorTemperature { timeStamp value }",
        "trip/efficiency temperature context",
    ),
    VehicleStateField::optional(
        "cabinClimateRunning",
        "cabinClimateRunning { timeStamp value }",
    ),
    VehicleStateField::critical(
        "vehiclePowerOutput",
        "vehiclePowerOutput { timeStamp value }",
        "charging and trip energy integration",
    ),
    VehicleStateField::critical(
        "regenerativeBrakingPower",
        "regenerativeBrakingPower { timeStamp value }",
        "trip energy integration",
    ),
    VehicleStateField::optional(
        "batteryHvThermalEvent",
        "batteryHvThermalEvent { timeStamp value }",
    ),
    VehicleStateField::optional(
        "twelveVoltBatteryHealth",
        "twelveVoltBatteryHealth { timeStamp value }",
    ),
    VehicleStateField::critical(
        "chargePortState",
        "chargePortState { timeStamp value }",
        "charging state",
    ),
    VehicleStateField::optional(
        "chargerDerateStatus",
        "chargerDerateStatus { timeStamp value }",
    ),
    VehicleStateField::optional(
        "cabinPreconditioningStatus",
        "cabinPreconditioningStatus { timeStamp value }",
    ),
    VehicleStateField::optional(
        "cabinPreconditioningType",
        "cabinPreconditioningType { timeStamp value }",
    ),
    VehicleStateField::optional("petModeStatus", "petModeStatus { timeStamp value }"),
    VehicleStateField::optional(
        "petModeTemperatureStatus",
        "petModeTemperatureStatus { timeStamp value }",
    ),
    VehicleStateField::optional(
        "defrostDefogStatus",
        "defrostDefogStatus { timeStamp value }",
    ),
    VehicleStateField::optional("steeringWheelHeat", "steeringWheelHeat { timeStamp value }"),
    VehicleStateField::optional("seatFrontLeftHeat", "seatFrontLeftHeat { timeStamp value }"),
    VehicleStateField::optional(
        "seatFrontRightHeat",
        "seatFrontRightHeat { timeStamp value }",
    ),
    VehicleStateField::optional("seatRearLeftHeat", "seatRearLeftHeat { timeStamp value }"),
    VehicleStateField::optional("seatRearRightHeat", "seatRearRightHeat { timeStamp value }"),
    VehicleStateField::optional("seatFrontLeftVent", "seatFrontLeftVent { timeStamp value }"),
    VehicleStateField::optional(
        "seatFrontRightVent",
        "seatFrontRightVent { timeStamp value }",
    ),
    VehicleStateField::optional(
        "closureTonneauLocked",
        "closureTonneauLocked { timeStamp value }",
    ),
    VehicleStateField::optional(
        "closureTonneauClosed",
        "closureTonneauClosed { timeStamp value }",
    ),
    VehicleStateField::optional(
        "closureSideBinLeftLocked",
        "closureSideBinLeftLocked { timeStamp value }",
    ),
    VehicleStateField::optional(
        "closureSideBinLeftClosed",
        "closureSideBinLeftClosed { timeStamp value }",
    ),
    VehicleStateField::optional(
        "closureSideBinRightLocked",
        "closureSideBinRightLocked { timeStamp value }",
    ),
    VehicleStateField::optional(
        "closureSideBinRightClosed",
        "closureSideBinRightClosed { timeStamp value }",
    ),
    VehicleStateField::optional(
        "windowFrontLeftClosed",
        "windowFrontLeftClosed { timeStamp value }",
    ),
    VehicleStateField::optional(
        "windowFrontRightClosed",
        "windowFrontRightClosed { timeStamp value }",
    ),
    VehicleStateField::optional(
        "windowRearLeftClosed",
        "windowRearLeftClosed { timeStamp value }",
    ),
    VehicleStateField::optional(
        "windowRearRightClosed",
        "windowRearRightClosed { timeStamp value }",
    ),
    VehicleStateField::optional("gearGuardLocked", "gearGuardLocked { timeStamp value }"),
    VehicleStateField::optional(
        "gearGuardVideoStatus",
        "gearGuardVideoStatus { timeStamp value }",
    ),
    VehicleStateField::optional("wiperFluidState", "wiperFluidState { timeStamp value }"),
    VehicleStateField::optional("brakeFluidLow", "brakeFluidLow { timeStamp value }"),
    VehicleStateField::optional("alarmSoundStatus", "alarmSoundStatus { timeStamp value }"),
    VehicleStateField::optional("serviceMode", "serviceMode { timeStamp value }"),
];

/// The message is deliberately generic: Rivian's rejection text is response
/// content and must not reach the error chain that callers log.
#[derive(Debug, thiserror::Error)]
#[error("Rivian WS subscription rejected by the VehicleState schema")]
struct RivianSubscriptionRejection {
    invalid_fields: Vec<String>,
}

#[derive(Debug)]
struct VehicleStateSubscriptionHealth {
    failure_counts: HashMap<String, u32>,
    disabled_fields: HashSet<String>,
}

impl Default for VehicleStateSubscriptionHealth {
    fn default() -> Self {
        Self {
            failure_counts: HashMap::new(),
            disabled_fields: KNOWN_UNSUPPORTED_VEHICLE_STATE_FIELDS
                .iter()
                .map(|field| (*field).to_string())
                .collect(),
        }
    }
}

impl VehicleStateSubscriptionHealth {
    fn build_query(&self) -> String {
        build_vehicle_state_subscription(&self.disabled_fields)
    }

    fn disabled_count(&self) -> usize {
        self.disabled_fields.len()
    }

    fn record_rejection(&mut self, vehicle_id: &Uuid, invalid_fields: &[String]) -> bool {
        let mut disabled_any = false;

        for field_name in invalid_fields {
            let count = self.failure_counts.entry(field_name.clone()).or_default();
            *count += 1;

            // The first rejection of a field is the condition; repeats on later
            // reconnects are DEBUG until the field is disabled.
            let descriptor = vehicle_state_field(field_name);
            if descriptor.is_none() {
                if *count == 1 {
                    tracing::warn!(
                        vehicle_id = %vehicle_id,
                        field = %field_name,
                        failures = *count,
                        "rivian ws schema rejected unknown vehicle state field"
                    );
                } else {
                    tracing::debug!(
                        vehicle_id = %vehicle_id,
                        field = %field_name,
                        failures = *count,
                        "rivian ws schema rejected unknown vehicle state field again"
                    );
                }
                continue;
            }

            if *count >= VEHICLE_STATE_FIELD_FAILURE_DISABLE_THRESHOLD
                && self.disabled_fields.insert(field_name.clone())
            {
                disabled_any = true;
                let field = descriptor.expect("checked above");
                if let Some(reason) = field.critical_reason {
                    tracing::error!(
                        vehicle_id = %vehicle_id,
                        field = %field_name,
                        failures = *count,
                        critical_reason = reason,
                        "rivian ws vehicle state field disabled after repeated schema rejection"
                    );
                } else {
                    tracing::warn!(
                        vehicle_id = %vehicle_id,
                        field = %field_name,
                        failures = *count,
                        "rivian ws vehicle state field disabled after repeated schema rejection"
                    );
                }
            } else if *count == 1 {
                tracing::warn!(
                    vehicle_id = %vehicle_id,
                    field = %field_name,
                    failures = *count,
                    disable_threshold = VEHICLE_STATE_FIELD_FAILURE_DISABLE_THRESHOLD,
                    "rivian ws vehicle state field rejected by schema"
                );
            } else {
                tracing::debug!(
                    vehicle_id = %vehicle_id,
                    field = %field_name,
                    failures = *count,
                    disable_threshold = VEHICLE_STATE_FIELD_FAILURE_DISABLE_THRESHOLD,
                    "rivian ws vehicle state field rejected by schema again"
                );
            }
        }

        disabled_any
    }
}

fn vehicle_state_field(field_name: &str) -> Option<&'static VehicleStateField> {
    VEHICLE_STATE_FIELDS
        .iter()
        .find(|field| field.name == field_name)
}

fn build_vehicle_state_subscription(disabled_fields: &HashSet<String>) -> String {
    let mut query = String::from(
        "subscription vehicleState($vehicleID: String!) {\n  vehicleState(id: $vehicleID) {\n",
    );
    for field in VEHICLE_STATE_FIELDS {
        if disabled_fields.contains(field.name) {
            continue;
        }
        query.push_str("    ");
        query.push_str(field.selection);
        query.push('\n');
    }
    query.push_str("  }\n}\n");
    query
}

// Forward-declared for the departure-schedule WS subscription (wired in a follow-up).
#[allow(dead_code)]
pub(crate) const DEPARTURE_SCHEDULE_SUBSCRIPTION: &str = r#"
subscription vehicleDepartureSchedules($vehicleID: String!) {
  vehicleDepartureSchedules(vehicleId: $vehicleID) {
    id
    name
    enabled
    occurrence {
      type
      weekDays
      timeOfDayMinutes
    }
    comfortSettings {
      seatFrontLeftHeat
      seatFrontRightHeat
      cabinClimateSetTemp
      defrost
    }
  }
}
"#;

const CHARGING_SESSION_SUBSCRIPTION: &str = r#"subscription chargingSession($vehicleID: String!) {
  chargingSession(vehicleId: $vehicleID) {
    chartData { soc powerKW startTime endTime timeEstimationValidityStatus vehicleChargerState }
    liveData { powerKW kilometersChargedPerHour rangeAddedThisSession totalChargedEnergy timeElapsed timeRemaining price currency isFreeSession vehicleChargerState startTime }
  }
}"#;

pub async fn run_ws_loop(
    vehicle_id: Uuid,
    rivian_veh_id: String,
    pool: sqlx::PgPool,
    age_key: String,
    tx: mpsc::Sender<WsInboundEvent>,
    mut shutdown: tokio::sync::broadcast::Receiver<()>,
    config: Config,
) {
    let initial_backoff = config.rivian_ws_reconnect_initial_seconds.max(1);
    let max_backoff = config.rivian_ws_reconnect_max_seconds.max(initial_backoff);
    let mut backoff_secs = initial_backoff;
    let mut subscription_health = VehicleStateSubscriptionHealth::default();
    // Failed connection attempts since the last subscription was established.
    // connect_and_subscribe resets it and logs the recovery.
    let failed_attempts = AtomicU32::new(0);
    let mut credential_load_failures: u32 = 0;
    if subscription_health.disabled_count() > 0 {
        tracing::debug!(
            vehicle_id = %vehicle_id,
            disabled_fields = subscription_health.disabled_count(),
            "rivian ws starting with known-unsupported vehicle state fields disabled"
        );
    }

    loop {
        let tokens = match crate::ingestion::rivian_poll::load_vehicle_tokens(
            vehicle_id, &pool, &age_key,
        )
        .await
        {
            Ok((_, tokens)) => {
                if credential_load_failures > 0 {
                    tracing::info!(
                        vehicle_id = %vehicle_id,
                        attempts = credential_load_failures,
                        "rivian ws credentials available again"
                    );
                    credential_load_failures = 0;
                }
                tokens
            }
            Err(error) => {
                credential_load_failures = credential_load_failures.saturating_add(1);
                if credential_load_failures == 1 {
                    tracing::warn!(
                        vehicle_id = %vehicle_id,
                        error = %error,
                        "rivian ws reconnect skipped: credentials unavailable"
                    );
                } else {
                    tracing::debug!(
                        vehicle_id = %vehicle_id,
                        attempt = credential_load_failures,
                        error = %error,
                        "rivian ws reconnect skipped: credentials unavailable"
                    );
                }
                tokio::select! {
                    _ = tokio::time::sleep(tokio::time::Duration::from_secs(jittered_backoff_secs(backoff_secs))) => {}
                    _ = shutdown.recv() => { break; }
                }
                backoff_secs = next_backoff_secs(backoff_secs, max_backoff);
                continue;
            }
        };
        // Rivian rate limits and credential rejections apply to the session,
        // so a hold learned by the Parallax socket also applies here.
        let session_key = rivian_ws_backoff::session_key(&tokens.user_session_token);
        if let Some((remaining, reason)) = rivian_ws_backoff::remaining_hold(session_key) {
            tracing::debug!(
                vehicle_id = %vehicle_id,
                reason = reason.as_str(),
                wait_seconds = remaining.as_secs(),
                "rivian ws waiting out shared session hold"
            );
            if !rivian_ws_backoff::wait_for_hold(session_key, &mut shutdown).await {
                break;
            }
        }
        let subscription_query = subscription_health.build_query();
        match connect_and_subscribe(
            &vehicle_id,
            &rivian_veh_id,
            &tokens,
            &tx,
            &mut shutdown,
            WsSubscription {
                query: &subscription_query,
                disabled_field_count: subscription_health.disabled_count(),
                failed_attempts: &failed_attempts,
            },
        )
        .await
        {
            Ok(WsLoopEnd::Shutdown) => {
                tracing::info!(vehicle_id = %vehicle_id, "rivian ws stopped");
                break;
            }
            Ok(WsLoopEnd::ConnectionTtlExpired) => {
                // Rivian rotates connections on a TTL; this is routine.
                tracing::debug!(
                    vehicle_id = %vehicle_id,
                    "rivian ws connection ttl expired; renewing subscription"
                );
                backoff_secs = initial_backoff;
            }
            Err(e) if e.downcast_ref::<SessionHold>().is_some() => {
                let Some(SessionHold(reason)) = e.downcast_ref::<SessionHold>().copied() else {
                    unreachable!("guarded by downcast_ref");
                };
                failed_attempts.fetch_add(1, Ordering::Relaxed);
                let delay = rivian_ws_backoff::start_hold(session_key, reason);
                tracing::warn!(
                    vehicle_id = %vehicle_id,
                    reason = reason.as_str(),
                    hold_seconds = delay.as_secs(),
                    "rivian ws held off; both subscription sockets wait before reconnecting"
                );
                let _ = tx
                    .send(WsInboundEvent {
                        kind: WsInboundKind::Control,
                        received_at: Utc::now(),
                        raw: json!({
                            "type": "reconnect",
                            "hold_reason": reason.as_str(),
                            "backoff_seconds": delay.as_secs(),
                        })
                        .to_string(),
                        message_type: Some("reconnect".into()),
                        telemetry: None,
                        charging_session: None,
                        battery_cell_type: None,
                    })
                    .await;
                // The shared hold is waited out before the next connect.
                backoff_secs = next_backoff_secs(backoff_secs, max_backoff);
            }
            Err(e) => {
                if let Some(rejection) = e.downcast_ref::<RivianSubscriptionRejection>() {
                    let healed = subscription_health
                        .record_rejection(&vehicle_id, &rejection.invalid_fields);
                    if healed {
                        // The per-field disable line above already reports the change at WARN/ERROR.
                        tracing::debug!(
                            vehicle_id = %vehicle_id,
                            disabled_fields = subscription_health.disabled_count(),
                            "rivian ws subscription query degraded after schema rejection"
                        );
                        let _ = tx
                            .send(WsInboundEvent {
                                kind: WsInboundKind::Control,
                                received_at: Utc::now(),
                                raw: json!({
                                    "type": "ws_schema_degraded",
                                    "disabled_vehicle_state_fields": subscription_health.disabled_count(),
                                    "invalid_fields": rejection.invalid_fields,
                                })
                                .to_string(),
                                message_type: Some("ws_schema_degraded".into()),
                                telemetry: None,
                                charging_session: None,
                                battery_cell_type: None,
                            })
                            .await;
                    }
                }
                // Connection errors are logged here, once, by the caller that
                // handles them. Repeats until the next subscription is
                // established are DEBUG; recovery is logged in connect_and_subscribe.
                // The error is formatted with `%`: its chain can carry transport
                // detail whose Debug output is not safe to log.
                let attempt = failed_attempts.fetch_add(1, Ordering::Relaxed) + 1;
                let delay = jittered_backoff_secs(backoff_secs);
                if attempt == 1 {
                    tracing::warn!(
                        vehicle_id = %vehicle_id,
                        error = %e,
                        retry_seconds = delay,
                        "rivian ws error; reconnecting"
                    );
                } else {
                    tracing::debug!(
                        vehicle_id = %vehicle_id,
                        attempt,
                        error = %e,
                        retry_seconds = delay,
                        "rivian ws error; reconnecting"
                    );
                }
                let _ = tx
                    .send(WsInboundEvent {
                        kind: WsInboundKind::Control,
                        received_at: Utc::now(),
                        raw: json!({"type": "reconnect", "backoff_seconds": delay}).to_string(),
                        message_type: Some("reconnect".into()),
                        telemetry: None,
                        charging_session: None,
                        battery_cell_type: None,
                    })
                    .await;
                tokio::select! {
                    _ = tokio::time::sleep(tokio::time::Duration::from_secs(delay)) => {}
                    _ = shutdown.recv() => { break; }
                }
                backoff_secs = next_backoff_secs(backoff_secs, max_backoff);
            }
        }
    }
}

struct WsSubscription<'a> {
    query: &'a str,
    disabled_field_count: usize,
    failed_attempts: &'a AtomicU32,
}

async fn connect_and_subscribe(
    vehicle_id: &Uuid,
    rivian_veh_id: &str,
    tokens: &RivianTokenBundle,
    tx: &mpsc::Sender<WsInboundEvent>,
    shutdown: &mut tokio::sync::broadcast::Receiver<()>,
    subscription: WsSubscription<'_>,
) -> anyhow::Result<WsLoopEnd> {
    let request = build_rivian_ws_request(tokens)?;

    let (mut ws, _) = match tokio_tungstenite::connect_async(request).await {
        Ok(connection) => connection,
        Err(WsError::Http(response)) => {
            let status = response.status();
            let _ = tx
                .send(WsInboundEvent {
                    kind: WsInboundKind::Control,
                    received_at: Utc::now(),
                    raw: json!({
                        "type": "ws_handshake_rejected",
                        "http_status": status.as_u16(),
                    })
                    .to_string(),
                    message_type: Some("ws_handshake_rejected".into()),
                    telemetry: None,
                    charging_session: None,
                    battery_cell_type: None,
                })
                .await;
            // The caller logs the failure with the status; this is the detail trail.
            tracing::debug!(
                vehicle_id = %vehicle_id,
                http_status = status.as_u16(),
                "rivian ws handshake rejected"
            );
            anyhow::bail!("Rivian WS handshake rejected with HTTP {status}");
        }
        Err(e) => return Err(e.into()),
    };
    let _ = tx
        .send(WsInboundEvent {
            kind: WsInboundKind::Control,
            received_at: Utc::now(),
            raw: json!({"type": "connection_open"}).to_string(),
            message_type: Some("connection_open".into()),
            telemetry: None,
            charging_session: None,
            battery_cell_type: None,
        })
        .await;

    // connection_init
    ws.send(Message::Text(
        json!({
            "type": "connection_init",
            "payload": {
                "client-name": "com.rivian.ios.consumer-apollo-ios",
                "client-version": "1.13.0-1494",
                "dc-cid": format!("m-ios-{}", uuid::Uuid::new_v4()),
                "u-sess": &tokens.user_session_token
            }
        })
        .to_string()
        .into(),
    ))
    .await?;
    let _ = tx
        .send(WsInboundEvent {
            kind: WsInboundKind::Control,
            received_at: Utc::now(),
            raw: json!({"type": "connection_init"}).to_string(),
            message_type: Some("connection_init".into()),
            telemetry: None,
            charging_session: None,
            battery_cell_type: None,
        })
        .await;

    // Wait for connection_ack; handle PING frames that may arrive before ack.
    // A socket that never acknowledges is held off like a rate limit.
    let ack_deadline = tokio::time::Instant::now() + CONNECTION_ACK_TIMEOUT;
    loop {
        let next = match tokio::time::timeout_at(ack_deadline, ws.next()).await {
            Ok(next) => next,
            Err(_) => {
                // The caller logs the hold at WARN with its reason.
                tracing::debug!(vehicle_id = %vehicle_id, "rivian ws did not acknowledge connection_init");
                return Err(SessionHold(HoldReason::NotAcknowledged).into());
            }
        };
        match next {
            Some(Ok(Message::Text(t))) => {
                let v: Value = serde_json::from_str(&t).unwrap_or_default();
                let message_type = message_type(&v);
                let _ = tx
                    .send(WsInboundEvent {
                        kind: WsInboundKind::Control,
                        received_at: Utc::now(),
                        raw: t.to_string(),
                        message_type: message_type.clone(),
                        telemetry: None,
                        charging_session: None,
                        battery_cell_type: None,
                    })
                    .await;
                if v.get("type").and_then(|x| x.as_str()) == Some("connection_ack") {
                    break;
                }
                // Only the type is logged; the frame body is provider content.
                tracing::debug!(
                    vehicle_id = %vehicle_id,
                    message_type = message_type.as_deref().unwrap_or("unknown"),
                    "rivian ws message received before ack"
                );
            }
            Some(Ok(Message::Ping(data))) => {
                ws.send(Message::Pong(data)).await?;
            }
            Some(Ok(Message::Close(frame))) => {
                if let Some(reason) = rivian_ws_backoff::hold_reason_for_close(frame.as_ref()) {
                    record_hold_close(vehicle_id, reason, frame.as_ref());
                    return Err(SessionHold(reason).into());
                }
                anyhow::bail!("connection closed before ack")
            }
            Some(Ok(_)) => {}
            _ => anyhow::bail!("connection closed before ack"),
        }
    }
    let session_key = rivian_ws_backoff::session_key(&tokens.user_session_token);

    // Subscribe
    let sub = json!({
        "id": "1",
        "type": "subscribe",
        "payload": {
            "operationName": "vehicleState",
            "query": subscription.query,
            "variables": { "vehicleID": rivian_veh_id }
        }
    });
    ws.send(Message::Text(sub.to_string().into())).await?;
    let _ = tx
        .send(WsInboundEvent {
            kind: WsInboundKind::Control,
            received_at: Utc::now(),
            raw:
                json!({"type": "subscribe", "disabled_vehicle_state_fields": subscription.disabled_field_count})
                    .to_string(),
            message_type: Some("subscribe".into()),
            telemetry: None,
            charging_session: None,
            battery_cell_type: None,
        })
        .await;

    let charging_sub = json!({
        "id": "2",
        "type": "subscribe",
        "payload": {
            "operationName": "chargingSession",
            "query": CHARGING_SESSION_SUBSCRIPTION,
            "variables": { "vehicleID": rivian_veh_id }
        }
    });
    ws.send(Message::Text(charging_sub.to_string().into()))
        .await?;
    let _ = tx
        .send(WsInboundEvent {
            kind: WsInboundKind::Control,
            received_at: Utc::now(),
            raw:
                json!({"type": "subscribe", "subscription_id": "2", "operation": "chargingSession"})
                    .to_string(),
            message_type: Some("subscribe".into()),
            telemetry: None,
            charging_session: None,
            battery_cell_type: None,
        })
        .await;

    // Subscriptions are sent; this is the point the session counts as established.
    let recovered_after = subscription.failed_attempts.swap(0, Ordering::Relaxed);
    if recovered_after > 0 {
        tracing::info!(
            vehicle_id = %vehicle_id,
            attempts = recovered_after,
            "rivian ws reconnected"
        );
    } else {
        tracing::debug!(vehicle_id = %vehicle_id, "rivian ws subscribed");
    }
    // Frame parse failures are logged at WARN once per connection; later ones
    // are TRACE so a malformed stream cannot flood the log.
    let mut parse_failures: u32 = 0;

    loop {
        tokio::select! {
            _ = shutdown.recv() => { return Ok(WsLoopEnd::Shutdown); }
            msg = ws.next() => {
                match msg {
                    Some(Ok(Message::Text(text))) => {
                        let value: Value = serde_json::from_str(&text).unwrap_or_default();
                        let message_type = message_type(&value);
                        tracing::trace!(
                            vehicle_id = %vehicle_id,
                            message_type = message_type.as_deref().unwrap_or("unknown"),
                            bytes = text.len(),
                            "rivian ws frame received"
                        );
                        if matches!(message_type.as_deref(), Some("error") | Some("complete")) {
                            if value.get("id").and_then(Value::as_str) == Some("2") {
                                let _ = tx.send(WsInboundEvent {
                                    kind: WsInboundKind::Control,
                                    received_at: Utc::now(),
                                    raw: text.to_string(),
                                    message_type,
                                    telemetry: None,
                                    charging_session: None,
                                    battery_cell_type: None,
                                }).await;
                                continue;
                            }
                            // Rivian sometimes rejects a single field by name in the error body.
                            // Surface the full message so we can diagnose which field is at fault
                            // rather than silently downgrading to a degraded subscription.
                            let reason = truncate_ws_message(&text);
                            let invalid_fields = rejected_vehicle_state_fields(&value);
                            // The rejection is reported by the caller and by the
                            // per-field line in record_rejection; the body stays out of logs.
                            tracing::debug!(
                                vehicle_id = %vehicle_id,
                                message_type = message_type.as_deref().unwrap_or("unknown"),
                                invalid_fields = ?invalid_fields,
                                "rivian ws subscription rejected by vehicle state schema"
                            );
                            let _ = tx.send(WsInboundEvent {
                                kind: WsInboundKind::Control,
                                received_at: Utc::now(),
                                raw: json!({
                                    "type": "ws_schema_rejected",
                                    "reason": reason,
                                    "invalid_fields": invalid_fields,
                                }).to_string(),
                                message_type: Some("ws_schema_rejected".into()),
                                telemetry: None,
                                charging_session: None,
                                battery_cell_type: None,
                            }).await;
                            return Err(RivianSubscriptionRejection { invalid_fields }.into());
                        }
                        match classify_text_message(&text, *vehicle_id) {
                            Ok(inbound) => {
                                if matches!(inbound.kind, WsInboundKind::Telemetry | WsInboundKind::ChargingSession) {
                                    rivian_ws_backoff::mark_healthy(session_key);
                                }
                                let _ = tx.send(WsInboundEvent {
                                    received_at: Utc::now(),
                                    raw: text.to_string(),
                                    message_type,
                                    ..inbound
                                }).await;
                            }
                            Err(e) => {
                                parse_failures = parse_failures.saturating_add(1);
                                if parse_failures == 1 {
                                    tracing::warn!(
                                        vehicle_id = %vehicle_id,
                                        error = %e,
                                        "rivian ws frame parse failed"
                                    );
                                } else {
                                    tracing::trace!(
                                        vehicle_id = %vehicle_id,
                                        failures = parse_failures,
                                        error = %e,
                                        "rivian ws frame parse failed"
                                    );
                                }
                                let _ = tx.send(WsInboundEvent {
                                    kind: WsInboundKind::Control,
                                    received_at: Utc::now(),
                                    raw: text.to_string(),
                                    message_type,
                                    telemetry: None,
                                    charging_session: None,
                                    battery_cell_type: None,
                                }).await;
                            }
                        }
                    }
                    Some(Ok(Message::Ping(data))) => {
                        ws.send(Message::Pong(data)).await?;
                    }
                    Some(Ok(Message::Close(frame))) => {
                        if let Some(reason) = rivian_ws_backoff::hold_reason_for_close(frame.as_ref()) {
                            record_hold_close(vehicle_id, reason, frame.as_ref());
                            return Err(SessionHold(reason).into());
                        }
                        let ttl_expired = is_rivian_connection_ttl_expired(frame.as_ref());
                        if ttl_expired {
                            tracing::debug!(
                                vehicle_id = %vehicle_id,
                                close_code = frame.as_ref().map(|f| f.code.to_string()),
                                close_reason = frame.as_ref().map(|f| f.reason.to_string()),
                                "rivian ws close frame received"
                            );
                            crate::services::ingestion_capture::record(
                                *vehicle_id,
                                crate::services::ingestion_capture::Kind::LegacyConnection,
                                // The close reason is provider text; the
                                // message type already classifies it.
                                json!({
                                    "message_type": "connection_ttl_expired",
                                    "close_code": frame.as_ref().map(|f| u16::from(f.code)),
                                }),
                            );
                            return Ok(WsLoopEnd::ConnectionTtlExpired);
                        }
                        if is_rivian_no_active_subscriptions(frame.as_ref()) {
                            let reason = frame
                                .as_ref()
                                .map(|f| f.reason.to_string())
                                .unwrap_or_else(|| "no active subscriptions".into());
                            let _ = tx.send(WsInboundEvent {
                                kind: WsInboundKind::Control,
                                received_at: Utc::now(),
                                raw: json!({
                                    "type": "ws_no_active_subscriptions",
                                    "reason": reason,
                                }).to_string(),
                                message_type: Some("ws_no_active_subscriptions".into()),
                                telemetry: None,
                                charging_session: None,
                                battery_cell_type: None,
                            }).await;
                            // The caller logs the reconnect at WARN; the close
                            // detail stays at DEBUG so it is logged once.
                            tracing::debug!(
                                vehicle_id = %vehicle_id,
                                close_code = frame.as_ref().map(|f| f.code.to_string()),
                                close_reason = %reason,
                                "rivian ws subscription closed: no active subscriptions"
                            );
                            anyhow::bail!("Rivian WS subscription closed: {reason}");
                        }
                        // The caller logs the reconnect at WARN; the close detail stays at DEBUG.
                        tracing::debug!(
                            vehicle_id = %vehicle_id,
                            close_code = frame.as_ref().map(|f| f.code.to_string()),
                            close_reason = frame.as_ref().map(|f| f.reason.to_string()),
                            "rivian ws close frame received"
                        );
                        anyhow::bail!("WS closed");
                    }
                    None => {
                        anyhow::bail!("WS closed");
                    }
                    _ => {}
                }
            }
        }
    }
}

pub(crate) fn is_rivian_connection_ttl_expired(frame: Option<&CloseFrame>) -> bool {
    frame.is_some_and(|f| {
        u16::from(f.code) == RIVIAN_CONNECTION_TTL_EXPIRED_CODE
            && f.reason.as_str() == RIVIAN_CONNECTION_TTL_EXPIRED_REASON
    })
}

fn is_rivian_no_active_subscriptions(frame: Option<&CloseFrame>) -> bool {
    frame.is_some_and(|f| u16::from(f.code) == RIVIAN_NO_ACTIVE_SUBSCRIPTIONS_CODE)
}

fn build_rivian_ws_request(
    tokens: &RivianTokenBundle,
) -> anyhow::Result<tokio_tungstenite::tungstenite::handshake::client::Request> {
    let mut request = WS_URL.into_client_request()?;
    request
        .headers_mut()
        .insert("Sec-WebSocket-Protocol", "graphql-transport-ws".parse()?);
    request.headers_mut().insert(
        "A-Sess",
        tokens
            .app_session_token
            .parse()
            .map_err(|_| anyhow::anyhow!("invalid Rivian app session header"))?,
    );
    request.headers_mut().insert(
        "U-Sess",
        tokens
            .user_session_token
            .parse()
            .map_err(|_| anyhow::anyhow!("invalid Rivian user session header"))?,
    );
    if !tokens.csrf_token.is_empty() {
        request.headers_mut().insert(
            "Csrf-Token",
            tokens
                .csrf_token
                .parse()
                .map_err(|_| anyhow::anyhow!("invalid Rivian CSRF header"))?,
        );
    }
    Ok(request)
}

fn classify_text_message(
    raw: &str,
    vehicle_id: Uuid,
) -> Result<WsInboundEvent, parser::ParseError> {
    let value: Value = serde_json::from_str(raw)?;
    let charging_root = value.pointer("/payload/data/chargingSession").is_some();
    if charging_root {
        return Ok(WsInboundEvent {
            kind: WsInboundKind::ChargingSession,
            received_at: Utc::now(),
            raw: raw.to_string(),
            message_type: None,
            telemetry: None,
            charging_session: parser::parse_charging_session_message(raw)?,
            battery_cell_type: None,
        });
    }
    let telemetry = parser::parse_ws_message(raw, vehicle_id)?;
    let kind = match telemetry.as_ref() {
        Some(event) if event_has_meaningful_payload(event) => WsInboundKind::Telemetry,
        Some(_) => WsInboundKind::Heartbeat,
        None => WsInboundKind::Control,
    };

    Ok(WsInboundEvent {
        kind,
        received_at: Utc::now(),
        raw: raw.to_string(),
        message_type: None,
        telemetry,
        charging_session: None,
        battery_cell_type: parser::parse_battery_cell_type(raw)?,
    })
}

fn message_type(value: &Value) -> Option<String> {
    value
        .get("type")
        .and_then(Value::as_str)
        .map(str::to_string)
}

fn event_has_meaningful_payload(event: &TelemetryEvent) -> bool {
    event.latitude.is_some()
        || event.longitude.is_some()
        || event.altitude_m.is_some()
        || event.speed_mph.is_some()
        || event.battery_level.is_some()
        || event.battery_capacity_wh.is_some()
        || event.distance_to_empty_mi.is_some()
        || event.battery_limit.is_some()
        || event.power_state.is_some()
        || event.charger_state.is_some()
        || event.charger_status.is_some()
        || event.time_to_end_of_charge_min.is_some()
        || event.drive_mode.is_some()
        || event.accel_limited_cold.is_some()
        || event.regen_limited_cold.is_some()
        || event.gear_status.is_some()
        || event.cabin_temp_c.is_some()
        || event.driver_temp_c.is_some()
        || event.outside_temp_c.is_some()
        || event.hvac_active.is_some()
        || event.power_kw.is_some()
        || event.regen_power_kw.is_some()
        || event.heading_deg.is_some()
        || event.odometer_miles.is_some()
        || event.tire_fl_psi.is_some()
        || event.tire_fr_psi.is_some()
        || event.tire_rl_psi.is_some()
        || event.tire_rr_psi.is_some()
        || event.tire_fl_status.is_some()
        || event.tire_fr_status.is_some()
        || event.tire_rl_status.is_some()
        || event.tire_rr_status.is_some()
        || event.tire_fl_valid.is_some()
        || event.tire_fr_valid.is_some()
        || event.tire_rl_valid.is_some()
        || event.tire_rr_valid.is_some()
        || event.door_front_left_locked.is_some()
        || event.door_front_right_locked.is_some()
        || event.door_rear_left_locked.is_some()
        || event.door_rear_right_locked.is_some()
        || event.door_front_left_closed.is_some()
        || event.door_front_right_closed.is_some()
        || event.door_rear_left_closed.is_some()
        || event.door_rear_right_closed.is_some()
        || event.closure_frunk_locked.is_some()
        || event.closure_frunk_closed.is_some()
        || event.closure_liftgate_locked.is_some()
        || event.closure_liftgate_closed.is_some()
        || event.closure_tailgate_locked.is_some()
        || event.closure_tailgate_closed.is_some()
        || event.ota_current_version.is_some()
        || event.ota_available_version.is_some()
        || event.ota_status.is_some()
        || event.ota_current_status.is_some()
        || event.ota_download_progress.is_some()
        || event.ota_install_progress.is_some()
        || event.ota_install_ready.is_some()
        || event.ota_install_duration_min.is_some()
        || event.ota_install_type.is_some()
        || event.ota_install_time.is_some()
        || event.ota_current_version_git_hash.is_some()
        || event.ota_available_version_git_hash.is_some()
        || event.hv_thermal_event.is_some()
        || event.twelve_volt_health.is_some()
        || event.charge_port_open.is_some()
        || event.charger_derate_active.is_some()
        || event.cabin_precon_status.is_some()
        || event.cabin_precon_type.is_some()
        || event.pet_mode_active.is_some()
        || event.pet_mode_temp_ok.is_some()
        || event.defrost_active.is_some()
        || event.steering_wheel_heat.is_some()
        || event.seat_fl_heat.is_some()
        || event.seat_fr_heat.is_some()
        || event.seat_rl_heat.is_some()
        || event.seat_rr_heat.is_some()
        || event.seat_fl_vent.is_some()
        || event.seat_fr_vent.is_some()
        || event.tonneau_locked.is_some()
        || event.tonneau_closed.is_some()
        || event.side_bin_left_locked.is_some()
        || event.side_bin_right_locked.is_some()
        || event.side_bin_left_closed.is_some()
        || event.side_bin_right_closed.is_some()
        || event.window_fl_closed.is_some()
        || event.window_fr_closed.is_some()
        || event.window_rl_closed.is_some()
        || event.window_rr_closed.is_some()
        || event.window_rear_closed.is_some()
        || event.gear_guard_locked.is_some()
        || event.gear_guard_video_status.is_some()
        || event.wiper_fluid_low.is_some()
        || event.brake_fluid_low.is_some()
        || event.alarm_active.is_some()
        || event.service_mode.is_some()
}

pub(crate) fn next_backoff_secs(current: u64, max: u64) -> u64 {
    current.saturating_mul(2).min(max.max(1))
}

pub(crate) fn jittered_backoff_secs(base: u64) -> u64 {
    rivian_ws_backoff::jittered_secs(base)
}

fn record_hold_close(vehicle_id: &Uuid, reason: HoldReason, frame: Option<&CloseFrame>) {
    // The caller logs the hold at WARN with its reason; this is the close detail.
    tracing::debug!(
        vehicle_id = %vehicle_id,
        reason = reason.as_str(),
        close_code = frame.map(|f| f.code.to_string()),
        "rivian ws closed with session hold"
    );
    crate::services::ingestion_capture::record(
        *vehicle_id,
        crate::services::ingestion_capture::Kind::LegacyConnection,
        // The hold reason classifies the close; its provider text stays out
        // of the shareable capture.
        json!({
            "message_type": "session_hold",
            "hold_reason": reason.as_str(),
            "close_code": frame.map(|f| u16::from(f.code)),
        }),
    );
}

fn truncate_ws_message(value: &str) -> String {
    const MAX_LEN: usize = 500;
    if value.len() <= MAX_LEN {
        return value.to_string();
    }
    // Cut on a character boundary; a byte index inside a multibyte character
    // would panic.
    let mut end = MAX_LEN;
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}...", &value[..end])
}

fn rejected_vehicle_state_fields(value: &Value) -> Vec<String> {
    let Some(payload) = value.get("payload").and_then(Value::as_array) else {
        return Vec::new();
    };

    let mut fields = Vec::new();
    let mut seen = HashSet::new();
    for error in payload {
        let Some(message) = error.get("message").and_then(Value::as_str) else {
            continue;
        };
        let Some(field) = rejected_vehicle_state_field(message) else {
            continue;
        };
        if seen.insert(field.clone()) {
            fields.push(field);
        }
    }
    fields
}

fn rejected_vehicle_state_field(message: &str) -> Option<String> {
    let prefix = "Cannot query field \"";
    let suffix = "\" on type \"VehicleState\"";
    let start = message.find(prefix)? + prefix.len();
    let rest = &message[start..];
    let end = rest.find(suffix)?;
    Some(rest[..end].to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;

    #[test]
    fn truncation_never_splits_a_multibyte_character() {
        // 499 ASCII bytes then a 3-byte character straddling the 500 byte limit.
        let text = format!("{}€{}", "a".repeat(499), "b".repeat(50));
        let truncated = truncate_ws_message(&text);
        assert_eq!(truncated, format!("{}...", "a".repeat(499)));
        assert_eq!(truncate_ws_message("short"), "short");
    }

    #[test]
    fn rivian_ws_request_includes_required_handshake_headers() {
        let tokens = RivianTokenBundle {
            access_token: "access-token".into(),
            refresh_token: "refresh-token".into(),
            app_session_token: "app-session-token".into(),
            user_session_token: "user-session-token".into(),
            csrf_token: "csrf-token".into(),
            created_at: Utc::now(),
        };
        let request = build_rivian_ws_request(&tokens).expect("request");
        let headers = request.headers();

        assert_eq!(
            headers
                .get("Sec-WebSocket-Protocol")
                .and_then(|v| v.to_str().ok()),
            Some("graphql-transport-ws")
        );
        assert_eq!(
            headers.get("A-Sess").and_then(|v| v.to_str().ok()),
            Some("app-session-token")
        );
        assert_eq!(
            headers.get("U-Sess").and_then(|v| v.to_str().ok()),
            Some("user-session-token")
        );
        assert_eq!(
            headers.get("Csrf-Token").and_then(|v| v.to_str().ok()),
            Some("csrf-token")
        );
        assert!(headers.contains_key("Host"));
        assert!(headers.contains_key("Connection"));
        assert!(headers.contains_key("Upgrade"));
        assert!(headers.contains_key("Sec-WebSocket-Version"));
        assert!(headers.contains_key("Sec-WebSocket-Key"));
    }

    #[test]
    fn classifies_rivian_ttl_close_as_renewable() {
        let frame = CloseFrame {
            code: CloseCode::Library(RIVIAN_CONNECTION_TTL_EXPIRED_CODE),
            reason: RIVIAN_CONNECTION_TTL_EXPIRED_REASON.into(),
        };

        assert!(is_rivian_connection_ttl_expired(Some(&frame)));
    }

    #[test]
    fn does_not_classify_other_rivian_closes_as_ttl() {
        let no_subscription_frame = CloseFrame {
            code: CloseCode::Library(4410),
            reason: "Socket with no active subscriptions, disconnecting".into(),
        };
        let wrong_reason_frame = CloseFrame {
            code: CloseCode::Library(RIVIAN_CONNECTION_TTL_EXPIRED_CODE),
            reason: "Something else".into(),
        };

        assert!(!is_rivian_connection_ttl_expired(Some(
            &no_subscription_frame
        )));
        assert!(!is_rivian_connection_ttl_expired(Some(&wrong_reason_frame)));
        assert!(!is_rivian_connection_ttl_expired(None));
    }

    #[test]
    fn classifies_no_active_subscription_close() {
        let frame = CloseFrame {
            code: CloseCode::Library(RIVIAN_NO_ACTIVE_SUBSCRIPTIONS_CODE),
            reason: "Socket with no active subscriptions, disconnecting".into(),
        };

        assert!(is_rivian_no_active_subscriptions(Some(&frame)));
        assert!(!is_rivian_no_active_subscriptions(None));
    }

    #[test]
    fn classifies_control_messages() {
        let inbound =
            classify_text_message(r#"{"type":"connection_ack"}"#, Uuid::new_v4()).unwrap();
        assert_eq!(inbound.kind, WsInboundKind::Control);
        assert!(inbound.telemetry.is_none());
    }

    #[test]
    fn classifies_online_only_payload_as_heartbeat() {
        let msg = json!({
            "type": "next",
            "payload": { "data": { "vehicleState": {
                "cloudConnection": { "isOnline": true, "lastSync": "2026-05-04T12:00:00Z" }
            }}}
        })
        .to_string();
        let inbound = classify_text_message(&msg, Uuid::new_v4()).unwrap();
        assert_eq!(inbound.kind, WsInboundKind::Heartbeat);
        assert!(inbound.telemetry.is_some());
    }

    #[test]
    fn classifies_sensor_payload_as_telemetry() {
        let msg = json!({
            "type": "next",
            "payload": { "data": { "vehicleState": {
                "batteryLevel": { "timeStamp": "2026-05-04T12:00:00Z", "value": 72.0 }
            }}}
        })
        .to_string();
        let inbound = classify_text_message(&msg, Uuid::new_v4()).unwrap();
        assert_eq!(inbound.kind, WsInboundKind::Telemetry);
    }

    #[test]
    fn classifies_charging_payload_by_root_field() {
        let msg = json!({
            "id": "2",
            "type": "next",
            "payload": { "data": { "chargingSession": null } }
        })
        .to_string();
        let inbound = classify_text_message(&msg, Uuid::new_v4()).unwrap();
        assert_eq!(inbound.kind, WsInboundKind::ChargingSession);
        assert!(inbound.telemetry.is_none());
        assert_eq!(inbound.charging_session.unwrap().live_data, None);
    }

    #[test]
    fn extracts_rejected_vehicle_state_fields() {
        let msg = json!({
            "id": "1",
            "type": "error",
            "payload": [
                {
                    "message": "Cannot query field \"cabinClimateExteriorTemperature\" on type \"VehicleState\". Did you mean \"cabinClimateInteriorTemperature\"?",
                    "locations": [{ "line": 48, "column": 5 }]
                },
                {
                    "message": "Cannot query field \"vehiclePowerOutput\" on type \"VehicleState\".",
                    "locations": [{ "line": 50, "column": 5 }]
                },
                {
                    "message": "Cannot query field \"vehiclePowerOutput\" on type \"VehicleState\".",
                    "locations": [{ "line": 50, "column": 5 }]
                }
            ]
        });

        assert_eq!(
            rejected_vehicle_state_fields(&msg),
            vec![
                "cabinClimateExteriorTemperature".to_string(),
                "vehiclePowerOutput".to_string()
            ]
        );
    }

    #[test]
    fn vehicle_state_subscription_omits_disabled_fields() {
        let disabled_fields = HashSet::from(["vehiclePowerOutput".to_string()]);
        let query = build_vehicle_state_subscription(&disabled_fields);

        assert!(!query.contains("vehiclePowerOutput { timeStamp value }"));
        assert!(query.contains("batteryLevel { timeStamp value }"));
        assert!(query.contains("subscription vehicleState"));
        assert!(query.contains("batteryCellType { timeStamp value }"));
    }

    #[test]
    fn charging_subscription_matches_reverse_engineered_contract() {
        assert_eq!(
            CHARGING_SESSION_SUBSCRIPTION,
            "subscription chargingSession($vehicleID: String!) {\n  chargingSession(vehicleId: $vehicleID) {\n    chartData { soc powerKW startTime endTime timeEstimationValidityStatus vehicleChargerState }\n    liveData { powerKW kilometersChargedPerHour rangeAddedThisSession totalChargedEnergy timeElapsed timeRemaining price currency isFreeSession vehicleChargerState startTime }\n  }\n}"
        );
    }

    #[test]
    fn default_subscription_omits_known_unsupported_regen_field() {
        let query = VehicleStateSubscriptionHealth::default().build_query();

        assert!(!query.contains("regenerativeBrakingPower { timeStamp value }"));
    }

    #[test]
    fn subscription_health_disables_repeatedly_rejected_known_fields() {
        let vehicle_id = Uuid::new_v4();
        let mut health = VehicleStateSubscriptionHealth::default();
        let rejected = vec!["vehiclePowerOutput".to_string()];
        let baseline_disabled = health.disabled_count();

        assert!(!health.record_rejection(&vehicle_id, &rejected));
        assert_eq!(health.disabled_count(), baseline_disabled);

        assert!(!health.record_rejection(&vehicle_id, &rejected));
        assert_eq!(health.disabled_count(), baseline_disabled);
        assert!(!health.build_query().contains("vehiclePowerOutput"));
    }

    const OTA_PROGRESS_FIELDS: [&str; 8] = [
        "otaDownloadProgress",
        "otaInstallProgress",
        "otaInstallReady",
        "otaInstallDuration",
        "otaInstallType",
        "otaInstallTime",
        "otaCurrentVersionGitHash",
        "otaAvailableVersionGitHash",
    ];

    #[test]
    fn ota_progress_fields_are_requested_and_optional() {
        let query = VehicleStateSubscriptionHealth::default().build_query();
        for name in OTA_PROGRESS_FIELDS {
            assert!(
                query.contains(&format!("{name} {{ timeStamp value }}")),
                "{name} is not requested"
            );
            let field = vehicle_state_field(name).expect("registered field");
            assert!(field.critical_reason.is_none(), "{name} must be optional");
        }
    }

    #[test]
    fn a_rejected_ota_progress_field_is_dropped_and_the_rest_kept() {
        let vehicle_id = Uuid::new_v4();
        let mut health = VehicleStateSubscriptionHealth::default();
        let rejected = vec!["otaInstallTime".to_string()];

        // The first rejection only counts; the second drops the field.
        assert!(!health.record_rejection(&vehicle_id, &rejected));
        assert!(health
            .build_query()
            .contains("otaInstallTime { timeStamp value }"));
        assert!(health.record_rejection(&vehicle_id, &rejected));

        let query = health.build_query();
        assert!(!query.contains("otaInstallTime"));
        for name in OTA_PROGRESS_FIELDS
            .iter()
            .filter(|name| **name != "otaInstallTime")
        {
            assert!(query.contains(&format!("{name} {{ timeStamp value }}")));
        }
        assert!(query.contains("batteryLevel { timeStamp value }"));
    }

    #[test]
    fn ota_progress_alone_is_telemetry() {
        let msg = json!({
            "type": "next",
            "payload": { "data": { "vehicleState": {
                "otaDownloadProgress": { "timeStamp": "2026-05-04T12:00:00Z", "value": 42 }
            }}}
        })
        .to_string();
        let inbound = classify_text_message(&msg, Uuid::new_v4()).unwrap();
        assert_eq!(inbound.kind, WsInboundKind::Telemetry);
    }

    #[test]
    fn backoff_doubles_to_max() {
        assert_eq!(next_backoff_secs(10, 900), 20);
        assert_eq!(next_backoff_secs(800, 900), 900);
        assert_eq!(next_backoff_secs(900, 900), 900);
    }
}
