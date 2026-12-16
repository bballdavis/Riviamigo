//! Settings > Raw data: the telemetry columns a caller may select, and the
//! queries and JSON built from them.

use crate::errors::AppError;

#[derive(Debug, sqlx::FromRow)]
pub(super) struct RawVehicleSampleRow {
    ts: chrono::DateTime<chrono::Utc>,
    latitude: Option<f64>,
    longitude: Option<f64>,
    altitude_m: Option<f64>,
    speed_mph: Option<f64>,
    battery_level: Option<f64>,
    battery_capacity_wh: Option<f64>,
    distance_to_empty_mi: Option<f64>,
    battery_limit: Option<f64>,
    power_state: Option<String>,
    charger_state: Option<String>,
    charger_status: Option<String>,
    time_to_end_of_charge_min: Option<i32>,
    drive_mode: Option<String>,
    gear_status: Option<String>,
    cabin_temp_c: Option<f64>,
    driver_temp_c: Option<f64>,
    outside_temp_c: Option<f64>,
    hvac_active: Option<bool>,
    power_kw: Option<f64>,
    regen_power_kw: Option<f64>,
    heading_deg: Option<f64>,
    odometer_miles: Option<f64>,
    tire_fl_psi: Option<f64>,
    tire_fr_psi: Option<f64>,
    tire_rl_psi: Option<f64>,
    tire_rr_psi: Option<f64>,
    tire_fl_status: Option<String>,
    tire_fr_status: Option<String>,
    tire_rl_status: Option<String>,
    tire_rr_status: Option<String>,
    tire_fl_valid: Option<bool>,
    tire_fr_valid: Option<bool>,
    tire_rl_valid: Option<bool>,
    tire_rr_valid: Option<bool>,
    door_front_left_locked: Option<bool>,
    door_front_right_locked: Option<bool>,
    door_rear_left_locked: Option<bool>,
    door_rear_right_locked: Option<bool>,
    door_front_left_closed: Option<bool>,
    door_front_right_closed: Option<bool>,
    door_rear_left_closed: Option<bool>,
    door_rear_right_closed: Option<bool>,
    closure_frunk_closed: Option<bool>,
    closure_liftgate_closed: Option<bool>,
    closure_tailgate_closed: Option<bool>,
    ota_current_version: Option<String>,
    ota_available_version: Option<String>,
    ota_status: Option<String>,
    ota_current_status: Option<String>,
    ota_download_progress: Option<i32>,
    ota_install_progress: Option<i32>,
    ota_install_ready: Option<String>,
    ota_install_duration_min: Option<i32>,
    ota_install_type: Option<String>,
    ota_install_time: Option<i64>,
    ota_current_version_git_hash: Option<String>,
    ota_available_version_git_hash: Option<String>,
    hv_thermal_event: Option<String>,
    twelve_volt_health: Option<String>,
    is_online: Option<bool>,
}

pub(super) const RAW_TELEMETRY_FIELDS: &[&str] = &[
    "latitude",
    "longitude",
    "altitude_m",
    "speed_mph",
    "battery_level",
    "battery_capacity_wh",
    "distance_to_empty_mi",
    "battery_limit",
    "power_state",
    "charger_state",
    "charger_status",
    "time_to_end_of_charge_min",
    "drive_mode",
    "gear_status",
    "cabin_temp_c",
    "driver_temp_c",
    "outside_temp_c",
    "hvac_active",
    "power_kw",
    "regen_power_kw",
    "heading_deg",
    "odometer_miles",
    "tire_fl_psi",
    "tire_fr_psi",
    "tire_rl_psi",
    "tire_rr_psi",
    "tire_fl_status",
    "tire_fr_status",
    "tire_rl_status",
    "tire_rr_status",
    "tire_fl_valid",
    "tire_fr_valid",
    "tire_rl_valid",
    "tire_rr_valid",
    "door_front_left_locked",
    "door_front_right_locked",
    "door_rear_left_locked",
    "door_rear_right_locked",
    "door_front_left_closed",
    "door_front_right_closed",
    "door_rear_left_closed",
    "door_rear_right_closed",
    "closure_frunk_closed",
    "closure_liftgate_closed",
    "closure_tailgate_closed",
    "ota_current_version",
    "ota_available_version",
    "ota_status",
    "ota_current_status",
    "ota_download_progress",
    "ota_install_progress",
    "ota_install_ready",
    "ota_install_duration_min",
    "ota_install_type",
    "ota_install_time",
    "ota_current_version_git_hash",
    "ota_available_version_git_hash",
    "hv_thermal_event",
    "twelve_volt_health",
    "is_online",
];

pub(super) fn parse_raw_fields(fields: Option<&str>) -> Result<Vec<&'static str>, AppError> {
    let Some(fields) = fields.map(str::trim).filter(|fields| !fields.is_empty()) else {
        return Ok(Vec::new());
    };
    if fields.len() > 2048 || fields.chars().any(char::is_control) {
        return Err(AppError::Validation(
            "telemetry field selector is invalid".into(),
        ));
    }
    let mut selected = Vec::new();
    for field in fields
        .split(',')
        .map(str::trim)
        .filter(|field| !field.is_empty())
    {
        let Some(&known) = RAW_TELEMETRY_FIELDS.iter().find(|known| **known == field) else {
            return Err(AppError::Validation(format!(
                "unknown telemetry field: {field}"
            )));
        };
        if !selected.contains(&known) {
            selected.push(known);
        }
    }
    Ok(selected)
}

pub(super) fn raw_telemetry_where_clause(selected_fields: &[&str], populated_only: bool) -> String {
    let mut clauses = vec![
        "t.vehicle_id = $1".to_string(),
        "($2::timestamptz IS NULL OR t.ts >= $2)".to_string(),
        "($3::timestamptz IS NULL OR t.ts <= $3)".to_string(),
        "($4::text IS NULL OR to_jsonb(t)::text ILIKE '%' || $4 || '%')".to_string(),
    ];
    let fields = if selected_fields.is_empty() {
        RAW_TELEMETRY_FIELDS
    } else {
        selected_fields
    };
    if populated_only || !selected_fields.is_empty() {
        clauses.push(format!(
            "({})",
            fields
                .iter()
                .map(|field| format!("t.{field} IS NOT NULL"))
                .collect::<Vec<_>>()
                .join(" OR "),
        ));
    }
    clauses.join(" AND ")
}

pub(super) fn raw_field_coverage_query(where_clause: &str) -> String {
    let field_names = RAW_TELEMETRY_FIELDS
        .iter()
        .map(|field| format!("'{field}'"))
        .collect::<Vec<_>>()
        .join(", ");
    let field_counts = RAW_TELEMETRY_FIELDS
        .iter()
        .map(|field| format!("COUNT(t.{field})"))
        .collect::<Vec<_>>()
        .join(", ");

    format!(
        "SELECT unnest(ARRAY[{field_names}]::text[]) AS field, \
                unnest(ARRAY[{field_counts}]::bigint[]) AS sample_count \
         FROM timeseries.telemetry t WHERE {where_clause}"
    )
}

pub(super) fn raw_sample_json(r: RawVehicleSampleRow) -> serde_json::Value {
    serde_json::json!({
        "ts": r.ts,
        "latitude": r.latitude,
        "longitude": r.longitude,
        "altitude_m": r.altitude_m,
        "speed_mph": r.speed_mph,
        "battery_level": r.battery_level,
        "battery_capacity_wh": r.battery_capacity_wh,
        "distance_to_empty_mi": r.distance_to_empty_mi,
        "battery_limit": r.battery_limit,
        "power_state": r.power_state,
        "charger_state": r.charger_state,
        "charger_status": r.charger_status,
        "time_to_end_of_charge_min": r.time_to_end_of_charge_min,
        "drive_mode": r.drive_mode,
        "gear_status": r.gear_status,
        "cabin_temp_c": r.cabin_temp_c,
        "driver_temp_c": r.driver_temp_c,
        "outside_temp_c": r.outside_temp_c,
        "hvac_active": r.hvac_active,
        "power_kw": r.power_kw,
        "regen_power_kw": r.regen_power_kw,
        "heading_deg": r.heading_deg,
        "odometer_miles": r.odometer_miles,
        "tire_fl_psi": r.tire_fl_psi,
        "tire_fr_psi": r.tire_fr_psi,
        "tire_rl_psi": r.tire_rl_psi,
        "tire_rr_psi": r.tire_rr_psi,
        "tire_fl_status": r.tire_fl_status,
        "tire_fr_status": r.tire_fr_status,
        "tire_rl_status": r.tire_rl_status,
        "tire_rr_status": r.tire_rr_status,
        "tire_fl_valid": r.tire_fl_valid,
        "tire_fr_valid": r.tire_fr_valid,
        "tire_rl_valid": r.tire_rl_valid,
        "tire_rr_valid": r.tire_rr_valid,
        "door_front_left_locked": r.door_front_left_locked,
        "door_front_right_locked": r.door_front_right_locked,
        "door_rear_left_locked": r.door_rear_left_locked,
        "door_rear_right_locked": r.door_rear_right_locked,
        "door_front_left_closed": r.door_front_left_closed,
        "door_front_right_closed": r.door_front_right_closed,
        "door_rear_left_closed": r.door_rear_left_closed,
        "door_rear_right_closed": r.door_rear_right_closed,
        "closure_frunk_closed": r.closure_frunk_closed,
        "closure_liftgate_closed": r.closure_liftgate_closed,
        "closure_tailgate_closed": r.closure_tailgate_closed,
        "ota_current_version": r.ota_current_version,
        "ota_available_version": r.ota_available_version,
        "ota_status": r.ota_status,
        "ota_current_status": r.ota_current_status,
        "ota_download_progress": r.ota_download_progress,
        "ota_install_progress": r.ota_install_progress,
        "ota_install_ready": r.ota_install_ready,
        "ota_install_duration_min": r.ota_install_duration_min,
        "ota_install_type": r.ota_install_type,
        "ota_install_time": r.ota_install_time,
        "ota_current_version_git_hash": r.ota_current_version_git_hash,
        "ota_available_version_git_hash": r.ota_available_version_git_hash,
        "hv_thermal_event": r.hv_thermal_event,
        "twelve_volt_health": r.twelve_volt_health,
        "is_online": r.is_online
    })
}
