/// What counts as a charge: a session that added more than 0.01 kWh. Battery
/// and Charging count and average these only. Charging's money and energy
/// totals and the sessions table keep every session; Battery's lifetime
/// energy comes from the counted ones.
macro_rules! counts_as_charge {
    () => {
        "COALESCE(kwh_added, energy_added_wh / 1000.0, 0) > 0.01"
    };
}
pub(crate) const COUNTS_AS_CHARGE: &str = counts_as_charge!();

pub(super) const LIST: &str = r#"
                cs.live_current_price, cs.live_current_currency, cs.live_total_charged_kwh,
                cs.live_range_added_km, COALESCE(latest.power_kw, cs.live_power_kw) AS live_power_kw, cs.live_charge_rate_kph,
                CASE WHEN cs.ended_at IS NULL THEN GREATEST(COALESCE(cs.live_time_elapsed_seconds, 0), EXTRACT(EPOCH FROM (now() - COALESCE(cs.live_session_started_at, cs.started_at)))::int) ELSE cs.live_time_elapsed_seconds END AS live_time_elapsed_seconds,
                CASE WHEN cs.ended_at IS NULL THEN COALESCE(latest.time_to_end_of_charge_min, cs.live_time_remaining_minutes) ELSE cs.live_time_remaining_minutes END AS live_time_remaining_min, cs.live_session_started_at AS live_started_at,
                latest.battery_level AS live_soc_pct, latest.charger_state AS live_charger_state, latest.charger_status AS live_charger_status,
                (SELECT COUNT(*)::int8 FROM timeseries.telemetry t WHERE t.vehicle_id=cs.vehicle_id AND t.charge_session_id=cs.id AND t.ts >= cs.started_at AND t.ts <= COALESCE(cs.ended_at, now())) AS telemetry_sample_count"#;

/// The session's cost, and its currency: Rivian's for its billed total, US
/// dollars otherwise (as `services::cost::cost_currency` records it).
pub(super) const COST: &str =
    "CASE WHEN cs.ended_at IS NULL THEN NULL ELSE cs.cost_usd END AS cost_usd, \
     CASE WHEN cs.ended_at IS NULL THEN NULL ELSE cs.session_fee_usd END AS session_fee_usd, \
     CASE WHEN cs.cost_method = 'rivian_paid_total' AND upper(TRIM(cs.currency_code)) ~ '^[A-Z]{3}$' \
          THEN upper(TRIM(cs.currency_code)) ELSE 'USD' END AS cost_currency";

pub(super) const DETAIL: &str = r#"
                cs.live_current_price, cs.live_current_currency, cs.live_total_charged_kwh,
                cs.live_range_added_km, COALESCE(latest.power_kw, cs.live_power_kw) AS live_power_kw, cs.live_charge_rate_kph,
                CASE WHEN cs.ended_at IS NULL THEN GREATEST(COALESCE(cs.live_time_elapsed_seconds, 0), EXTRACT(EPOCH FROM (now() - COALESCE(cs.live_session_started_at, cs.started_at)))::int) ELSE cs.live_time_elapsed_seconds END AS live_time_elapsed_seconds,
                CASE WHEN cs.ended_at IS NULL THEN COALESCE(latest.time_to_end_of_charge_min, cs.live_time_remaining_minutes) ELSE cs.live_time_remaining_minutes END AS live_time_remaining_min, cs.live_session_started_at AS live_started_at,
                latest.battery_level AS live_soc_pct, latest.charger_state AS live_charger_state, latest.charger_status AS live_charger_status,
                COALESCE(telem.sample_count, 0)::int8 AS telemetry_sample_count"#;

pub(super) const LATEST: &str = r#"
         LEFT JOIN LATERAL (SELECT t.battery_level, t.power_kw, t.charger_state, t.charger_status, t.time_to_end_of_charge_min FROM timeseries.telemetry t WHERE t.vehicle_id=cs.vehicle_id AND t.charge_session_id=cs.id AND t.ts >= cs.started_at AND t.ts <= COALESCE(cs.ended_at, now()) ORDER BY t.ts DESC LIMIT 1) latest ON true"#;

pub(super) const TELEM: &str = r#"
         LEFT JOIN LATERAL (
             SELECT t.battery_level, t.power_kw, t.charger_state, t.charger_status, t.time_to_end_of_charge_min
             FROM timeseries.telemetry t
             WHERE t.vehicle_id = cs.vehicle_id
               AND t.charge_session_id = cs.id
               AND t.ts BETWEEN cs.started_at AND COALESCE(cs.ended_at, now())
             ORDER BY t.ts DESC LIMIT 1
         ) latest ON true"#;

/// Rivian-reported energy (migration 0057), the state-of-charge estimate, and
/// where `kwh_added` came from: the settled Rivian source, the live total, a
/// charging-history import, or the state-of-charge estimate.
pub(super) const ENERGY: &str = r#"
                cs.delivered_energy_kwh AS delivered_kwh, cs.energy_into_battery_kwh AS into_battery_kwh,
                cs.energy_into_thermal_kwh AS thermal_kwh, cs.energy_added_wh / 1000.0 AS estimated_battery_kwh,
                CASE WHEN cs.delivered_energy_source IS NOT NULL THEN cs.delivered_energy_source
                     WHEN cs.live_total_charged_kwh IS NOT NULL THEN 'rivian_live'
                     WHEN cs.source = 'rivian_api' AND cs.kwh_added IS NOT NULL THEN 'rivian_history'
                     WHEN cs.energy_added_wh IS NOT NULL THEN 'soc_estimate'
                END AS energy_source"#;

/// The sessions behind the charging summary, as `typed`: one row per session
/// started in the range (`$1` vehicle, `$2` from, `$3` to) with its energy,
/// peak rate, charger type and whether it `counts` as a charge. The summary's
/// cards and the sessions named behind them read the same rows, so they cannot
/// disagree.
pub(super) const SUMMARY_SESSIONS: &str = concat!(
    r#"
        WITH normalized AS (
            SELECT
                id,
                "#,
    counts_as_charge!(),
    r#" AS counts,
                started_at,
                COALESCE(kwh_added, energy_added_wh / 1000.0) AS energy_kwh,
                is_home,
                charger_type,
                network_vendor,
                charge_limit,
                cost_usd,
                energy_used_wh,
                delivered_energy_kwh,
                energy_into_battery_kwh,
                energy_added_wh / 1000.0 AS estimate_kwh,
                is_free_session,
                range_added_km,
                rivian_paid_total,
                COALESCE(max_charge_rate_kw, avg_charge_rate_kw,
                    CASE WHEN duration_minutes > 0 THEN COALESCE(kwh_added, energy_added_wh / 1000.0) / (duration_minutes::float8 / 60.0) END
                ) AS rate_kw
            FROM riviamigo.charge_sessions
            WHERE vehicle_id=$1 AND started_at>=$2 AND started_at<=$3
        ),
        typed AS (
            SELECT *,
                COALESCE(charger_type, CASE
                    WHEN lower(COALESCE(network_vendor, '')) = ANY(ARRAY['tesla','rivian','electrify america','evgo']) THEN 'dc'
                    WHEN rate_kw < 12 THEN 'ac'
                    WHEN rate_kw < 20 THEN 'ac_l2'
                    WHEN rate_kw IS NOT NULL THEN 'dc'
                END) AS derived_type
            FROM normalized
        )"#
);

/// Where a session took place: its saved place (`g`), its address (`a`), or
/// what Rivian recorded about the charger.
pub(super) const LOCATION_NAME: &str = r#"COALESCE(g.name, a.display_name,
    CASE WHEN cs.is_home THEN 'Home' END,
    CASE WHEN cs.location_override_mode IS DISTINCT FROM 'none' THEN NULLIF(CONCAT_WS(' · ', CASE WHEN cs.network_vendor ~ '_' AND cs.network_vendor !~ '[a-z]' THEN initcap(replace(TRIM(cs.network_vendor), '_', ' ')) ELSE NULLIF(TRIM(cs.network_vendor), '') END, NULLIF(TRIM(cs.rivian_city), '')), '') END)"#;
