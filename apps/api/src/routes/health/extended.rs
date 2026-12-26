//! Health's extended telemetry: the newest reading of each kind from the
//! Parallax feed, and how the collector itself is doing.

use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

use super::ota::{fetch_latest_ota, OtaHealth};
use crate::errors::AppError;

#[derive(Serialize)]
pub(super) struct ExtendedTelemetry {
    collector: Option<CollectorHealth>,
    parallax: Option<ParallaxHealth>,
    legacy_charging_session: LegacyChargingHealth,
    session_repair: Option<RepairHealth>,
    network: Option<NetworkHealth>,
    efficiency: Option<EfficiencyHealth>,
    mass: Option<MassHealth>,
    cold_weather: Option<ColdWeatherHealth>,
    pub(super) pack_temperature: Option<PackTemperatureHealth>,
    pub(super) drive_state: DriveStateHealth,
    pub(super) ota: Option<OtaHealth>,
}

#[derive(Serialize, sqlx::FromRow)]
struct ParallaxHealth {
    status: String,
    last_frame_at: Option<DateTime<Utc>>,
    last_meaningful_frame_at: Option<DateTime<Utc>>,
    /// Newest timestamp the vehicle itself reported. Re-sent snapshots keep
    /// `last_frame_at` moving without advancing this.
    last_vehicle_reported_at: Option<DateTime<Utc>>,
    reconnect_count: i64,
    resubscribe_count: i64,
    decode_error_count: i64,
    empty_frame_count: i64,
    ambiguity_count: i64,
    last_error: Option<String>,
}

#[derive(Serialize, sqlx::FromRow)]
struct LegacyChargingHealth {
    classification: String,
    last_frame_at: Option<DateTime<Utc>>,
    last_meaningful_frame_at: Option<DateTime<Utc>>,
    null_count: i64,
    missing_count: i64,
    malformed_count: i64,
    all_null_count: i64,
    meaningful_count: i64,
}

#[derive(Serialize, sqlx::FromRow)]
struct RepairHealth {
    repair_key: String,
    reason: String,
    created_at: DateTime<Utc>,
}

#[derive(Serialize, sqlx::FromRow)]
struct CollectorHealth {
    status: String,
    running: bool,
    connected_at: Option<DateTime<Utc>>,
    last_event_at: Option<DateTime<Utc>>,
    last_error: Option<String>,
    updated_at: DateTime<Utc>,
}

#[derive(Serialize, sqlx::FromRow)]
struct NetworkHealth {
    source_at: DateTime<Utc>,
    wifi_connected: Option<bool>,
    wifi_rssi_dbm: Option<i32>,
    wifi_link_speed_mbps: Option<i32>,
    wifi_frequency_mhz: Option<i32>,
    wifi_channel_width_mhz: Option<i32>,
    cellular_access_technology: Option<String>,
    cellular_signal_dbm: Option<i32>,
}

#[derive(Serialize, sqlx::FromRow)]
struct EfficiencyHealth {
    source_at: DateTime<Utc>,
    reference_wh_per_km: Option<i32>,
    /// The newest learned efficiency the vehicle has sent, which can be older
    /// than `source_at`: some frames carry only the reference value.
    learned_wh_per_km: Option<i32>,
    learned_source_at: Option<DateTime<Utc>>,
    mode_ranges_km: serde_json::Value,
}

#[derive(Serialize, sqlx::FromRow)]
struct MassHealth {
    source_at: DateTime<Utc>,
    estimated_mass_kg: i32,
}

#[derive(Serialize, sqlx::FromRow)]
struct ColdWeatherHealth {
    source_at: DateTime<Utc>,
    available_soc_pct: Option<i32>,
    cold_limited_soc_pct: Option<i32>,
    cold_range_impact_km: Option<f64>,
}

#[derive(Serialize, sqlx::FromRow)]
pub(super) struct PackTemperatureHealth {
    pub(super) source_at: DateTime<Utc>,
    pub(super) average_c: f64,
    pub(super) coldest_c: f64,
    pub(super) hottest_c: f64,
}

/// What each reported state last was; null when the vehicle never said.
/// `source_at` is when one of them last changed.
#[derive(Serialize, sqlx::FromRow)]
pub(super) struct DriveStateHealth {
    pub(super) source_at: Option<DateTime<Utc>>,
    pub(super) accel_limited_cold: Option<bool>,
    pub(super) regen_limited_cold: Option<bool>,
    pub(super) power_limited_cold: Option<bool>,
    pub(super) trailer_connected: Option<bool>,
}

pub(super) async fn fetch_extended_telemetry(
    pool: &sqlx::PgPool,
    vid: Uuid,
) -> Result<ExtendedTelemetry, AppError> {
    let (
        collector,
        parallax,
        legacy,
        repair,
        network,
        efficiency,
        mass,
        cold_weather,
        pack_temperature,
        drive_state,
        ota,
    ) = tokio::try_join!(
        sqlx::query_as::<_, CollectorHealth>(
            // updated_at is the collector heartbeat; two minutes allows for
            // transient scheduling delays while making stale connected rows false.
            r#"SELECT CASE
                        WHEN owner_kind IS NULL AND updated_at >= now()-interval '2 minutes' THEN 'duplicate_owner'
                        WHEN status='connected' AND updated_at < now()-interval '2 minutes' THEN 'stale'
                        ELSE status END AS status,
                      status = 'connected' AND owner_kind='in_process' AND updated_at >= now() - interval '2 minutes' AS running,
                      connected_at, last_event_at, last_error, updated_at
               FROM riviamigo.parallax_collector_state WHERE vehicle_id = $1"#,
        )
        .bind(vid)
        .fetch_optional(pool),
        sqlx::query_as::<_, ParallaxHealth>(r#"SELECT CASE WHEN status='connected' AND updated_at < now()-interval '2 minutes' THEN 'stale' ELSE status END AS status,last_frame_at,last_meaningful_frame_at,last_vehicle_reported_at,reconnect_count,resubscribe_count,decode_error_count,empty_frame_count,ambiguity_count,last_error FROM riviamigo.parallax_collector_state WHERE vehicle_id=$1"#)
            .bind(vid).fetch_optional(pool),
        sqlx::query_as::<_, LegacyChargingHealth>(r#"SELECT
            COALESCE(legacy_last_classification,'not_observed') AS classification,
            legacy_last_frame_at AS last_frame_at,
            legacy_last_meaningful_frame_at AS last_meaningful_frame_at,
            legacy_null_count AS null_count,legacy_missing_count AS missing_count,
            legacy_malformed_count AS malformed_count,legacy_all_null_count AS all_null_count,
            legacy_meaningful_count AS meaningful_count
            FROM riviamigo.parallax_collector_state WHERE vehicle_id=$1"#)
            .bind(vid).fetch_optional(pool),
        sqlx::query_as::<_, RepairHealth>(r#"SELECT repair_key,reason,created_at FROM riviamigo.charge_session_repair_journal WHERE vehicle_id=$1 ORDER BY created_at DESC LIMIT 1"#)
            .bind(vid).fetch_optional(pool),
        sqlx::query_as::<_, NetworkHealth>(
            r#"SELECT source_at, wifi_connected, wifi_rssi_dbm, wifi_link_speed_mbps,
                      wifi_frequency_mhz, wifi_channel_width_mhz,
                      cellular_access_technology, cellular_signal_dbm
               FROM timeseries.parallax_network_samples
               WHERE vehicle_id = $1 ORDER BY source_at DESC LIMIT 1"#,
        )
        .bind(vid)
        .fetch_optional(pool),
        sqlx::query_as::<_, EfficiencyHealth>(
            r#"SELECT latest.source_at, latest.reference_wh_per_km, latest.mode_ranges_km,
                      learned.learned_wh_per_km, learned.source_at AS learned_source_at
               FROM (SELECT source_at, reference_wh_per_km, mode_ranges_km
                     FROM timeseries.parallax_efficiency_samples
                     WHERE vehicle_id = $1 ORDER BY source_at DESC LIMIT 1) latest
               LEFT JOIN LATERAL (
                     SELECT learned_wh_per_km, source_at
                     FROM timeseries.parallax_efficiency_samples
                     WHERE vehicle_id = $1 AND learned_wh_per_km IS NOT NULL
                     ORDER BY source_at DESC LIMIT 1) learned ON true"#,
        )
        .bind(vid)
        .fetch_optional(pool),
        sqlx::query_as::<_, MassHealth>(
            r#"SELECT source_at, estimated_mass_kg
               FROM timeseries.parallax_mass_samples
               WHERE vehicle_id = $1 ORDER BY source_at DESC LIMIT 1"#,
        )
        .bind(vid)
        .fetch_optional(pool),
        sqlx::query_as::<_, ColdWeatherHealth>(
            r#"SELECT source_at, available_soc_pct, cold_limited_soc_pct, cold_range_impact_km
               FROM timeseries.parallax_cold_weather_samples
               WHERE vehicle_id = $1
                 AND (cold_limited_soc_pct IS NOT NULL OR cold_range_impact_km IS NOT NULL)
               ORDER BY source_at DESC LIMIT 1"#,
        )
        .bind(vid)
        .fetch_optional(pool),
        sqlx::query_as::<_, PackTemperatureHealth>(
            r#"SELECT source_at, cell_temp_avg_c AS average_c, cell_temp_min_c AS coldest_c,
                      cell_temp_max_c AS hottest_c
               FROM timeseries.parallax_battery_samples
               WHERE vehicle_id = $1 ORDER BY source_at DESC LIMIT 1"#,
        )
        .bind(vid)
        .fetch_optional(pool),
        // Whichever feed spoke last, as trips count it.
        sqlx::query_as::<_, DriveStateHealth>(
            r#"SELECT max(source_at) AS source_at,
                      bool_or(value = 'true') FILTER (WHERE signal = 'accel_limited_cold') AS accel_limited_cold,
                      bool_or(value = 'true') FILTER (WHERE signal = 'regen_limited_cold') AS regen_limited_cold,
                      bool_or(value = 'true') FILTER (WHERE signal = 'power_limited_cold') AS power_limited_cold,
                      bool_or(value = 'true') FILTER (WHERE signal = 'trailer') AS trailer_connected
               FROM (SELECT DISTINCT ON (signal) signal, source_at, value
                     FROM (SELECT DISTINCT ON (signal, source) signal, source_at, value
                           FROM timeseries.vehicle_drive_state_changes
                           WHERE vehicle_id = $1 AND signal <> 'driver'
                           ORDER BY signal, source, source_at DESC) each_feed
                     WHERE value IS NOT NULL
                     ORDER BY signal, source_at DESC) latest"#,
        )
        .bind(vid)
        .fetch_one(pool),
        fetch_latest_ota(pool, vid),
    )?;
    Ok(ExtendedTelemetry {
        collector,
        parallax,
        legacy_charging_session: legacy.unwrap_or(LegacyChargingHealth {
            classification: "not_observed".into(),
            last_frame_at: None,
            last_meaningful_frame_at: None,
            null_count: 0,
            missing_count: 0,
            malformed_count: 0,
            all_null_count: 0,
            meaningful_count: 0,
        }),
        session_repair: repair,
        network,
        efficiency,
        mass,
        cold_weather,
        pack_temperature,
        drive_state,
        ota,
    })
}
