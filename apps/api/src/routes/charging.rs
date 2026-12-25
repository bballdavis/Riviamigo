use super::charging_sql as c;
use crate::{
    db::vehicles::{
        require_vehicle_manager_access, require_vehicle_membership, require_vehicle_read_access,
    },
    errors::AppError,
    middleware::auth::{require_vehicle_access, AppState, AuthUser},
    services::charge_curve,
    services::cost::{recompute_charge_session_cost, recompute_charge_session_costs},
    services::table_sort::{ChargeSortColumn, SortDirection, PEAK_KW},
};
use axum::{
    extract::{Path, Query, State},
    routing::{get, patch},
    Json, Router,
};
use chrono::{DateTime, NaiveDate, Utc};
use futures::future::try_join_all;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
pub fn router() -> Router<AppState> {
    Router::new()
        .route("/charging", get(list_sessions))
        .route("/charging/chart-series", get(get_chart_series))
        .route("/charging/summary", get(get_summary))
        .route("/charging/sessions", get(list_sessions))
        .route("/charging/sessions/{id}/curve", get(get_session_curve))
        .route(
            "/charging/sessions/{id}/readings",
            get(get_session_readings),
        )
        .route("/charging/sessions/{id}", get(get_session))
        .route("/charging/{id}/curve", get(get_session_curve))
        .route("/charging/{id}", get(get_session))
        .route("/charging/{id}", patch(update_session_location))
        .route("/charging/curve-analysis", get(get_curve_analysis))
        .route(
            "/vehicles/{vehicle_id}/charging-sessions",
            get(list_sessions_path),
        )
        .route(
            "/vehicles/{vehicle_id}/charging-sessions/{id}/curve",
            get(get_session_curve_path),
        )
        .route(
            "/vehicles/{vehicle_id}/charging-sessions/{id}/readings",
            get(get_session_readings_path),
        )
        .route(
            "/vehicles/{vehicle_id}/charging-sessions/{id}",
            get(get_session_path),
        )
        .route(
            "/vehicles/{vehicle_id}/charging-sessions/{id}",
            patch(update_session_location_path),
        )
        .route(
            "/vehicles/{vehicle_id}/charging-networks",
            get(list_network_preferences),
        )
        .route(
            "/vehicles/{vehicle_id}/charging-networks/{vendor}",
            patch(update_network_preference),
        )
        .route("/vehicles/{vehicle_id}/costs", get(get_summary_path))
}
#[derive(Deserialize)]
struct SessionListParams {
    vehicle_id: Option<Uuid>,
    from: Option<DateTime<Utc>>,
    to: Option<DateTime<Utc>>,
    lifetime: Option<bool>,
    limit: Option<i64>,
    offset: Option<i64>,
    page: Option<i64>,
    per_page: Option<i64>,
    session_day_local: Option<String>,
    sort_by: Option<ChargeSortColumn>,
    sort_dir: Option<SortDirection>,
}
#[derive(Deserialize)]
struct VehicleParam {
    vehicle_id: Option<Uuid>,
}
#[derive(Deserialize)]
struct SessionLocationUpdate {
    /// Legacy field. `null` retains its historical meaning: no location.
    #[serde(default)]
    place_id: PatchField<Uuid>,
    location_mode: Option<LocationOverrideMode>,
    cost_mode: Option<CostOverrideMode>,
    cost_usd: Option<f64>,
}
/// Distinguishes an omitted patch field from JSON `null`; this is required to
/// preserve `{ "place_id": null }` behavior while allowing a cost-only patch.
#[derive(Debug, Clone, Copy, Default)]
enum PatchField<T> {
    #[default]
    Absent,
    Null,
    Value(T),
}

impl<'de, T: Deserialize<'de>> Deserialize<'de> for PatchField<T> {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Ok(match Option::<T>::deserialize(deserializer)? {
            Some(value) => Self::Value(value),
            None => Self::Null,
        })
    }
}

#[derive(Debug, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum LocationOverrideMode {
    Automatic,
    SavedPlace,
    None,
}

#[derive(Debug, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum CostOverrideMode {
    Automatic,
    Free,
    Manual,
}

impl CostOverrideMode {
    fn as_str(self) -> &'static str {
        match self {
            Self::Automatic => "automatic",
            Self::Free => "free",
            Self::Manual => "manual",
        }
    }
}

#[derive(Debug, Deserialize)]
struct NetworkPreferenceUpdate {
    cost_mode: NetworkCostMode,
}

#[derive(Debug, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum NetworkCostMode {
    Automatic,
    Free,
}

impl NetworkCostMode {
    fn as_str(self) -> &'static str {
        match self {
            Self::Automatic => "automatic",
            Self::Free => "free",
        }
    }
}

#[derive(Debug, Serialize, sqlx::FromRow)]
struct ChargingNetworkPreferenceRow {
    network_vendor: String,
    cost_mode: String,
    session_count: i64,
}

#[derive(Debug, sqlx::FromRow)]
struct PlaceLookupRow {
    address_id: Option<Uuid>,
    is_home: bool,
    latitude: Option<f64>,
    longitude: Option<f64>,
    cost_profile_id: Option<Uuid>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
struct SessionRow {
    id: Uuid,
    started_at: DateTime<Utc>,
    #[sqlx(default)]
    session_day_local: Option<String>,
    ended_at: Option<DateTime<Utc>>,
    location_lat: Option<f64>,
    location_lng: Option<f64>,
    #[sqlx(default)]
    source_location_lat: Option<f64>,
    #[sqlx(default)]
    source_location_lng: Option<f64>,
    #[sqlx(default)]
    location_override_mode: Option<String>,
    #[sqlx(default)]
    cost_override_mode: Option<String>,
    #[sqlx(default)]
    cost_override_usd: Option<f64>,
    location_name: Option<String>,
    is_home: Option<bool>,
    charger_type: Option<String>,
    kwh_added: Option<f64>,
    soc_start: Option<f64>,
    soc_end: Option<f64>,
    max_charge_rate_kw: Option<f64>,
    duration_minutes: Option<i32>,
    cost_usd: Option<f64>,
    /// The session fee inside `cost_usd`; null when it is not known.
    #[sqlx(default)]
    session_fee_usd: Option<f64>,
    #[sqlx(default)]
    cost_currency: Option<String>,
    // Enrichment fields (migration 0024)
    network_vendor: Option<String>,
    range_added_km: Option<f64>,
    is_free_session: Option<bool>,
    is_rivian_network: Option<bool>,
    rivian_paid_total: Option<f64>,
    source: Option<String>,
    telemetry_sample_count: i64,
    rivian_charger_type: Option<String>,
    currency_code: Option<String>,
    rivian_city: Option<String>,
    is_public: Option<bool>,
    charger_id: Option<String>,
    live_current_price: Option<f64>,
    live_current_currency: Option<String>,
    live_total_charged_kwh: Option<f64>,
    live_range_added_km: Option<f64>,
    live_power_kw: Option<f64>,
    live_charge_rate_kph: Option<f64>,
    live_time_elapsed_seconds: Option<i32>,
    live_time_remaining_min: Option<i32>,
    live_started_at: Option<DateTime<Utc>>,
    live_soc_pct: Option<f64>,
    live_charger_state: Option<String>,
    live_charger_status: Option<String>,
    // Rivian-reported energy (issue #234); see `charging_sql::ENERGY`.
    delivered_kwh: Option<f64>,
    into_battery_kwh: Option<f64>,
    thermal_kwh: Option<f64>,
    estimated_battery_kwh: Option<f64>,
    energy_source: Option<String>,
    #[sqlx(skip)]
    vehicle_kwh: Option<f64>,
    #[sqlx(skip)]
    charge_efficiency_pct: Option<f64>,
}

impl SessionRow {
    /// Fill the figures derived from the Rivian-reported split.
    fn with_derived_energy(mut self) -> Self {
        use crate::services::charge_energy::{efficiency_pct, vehicle_kwh};
        self.vehicle_kwh = self
            .delivered_kwh
            .and_then(|delivered| vehicle_kwh(delivered, self.into_battery_kwh, self.thermal_kwh));
        self.charge_efficiency_pct = efficiency_pct(self.delivered_kwh, self.into_battery_kwh);
        self
    }

    /// An open session's Rivian-reported energy so far.
    async fn with_open_session_energy(mut self, pool: &sqlx::PgPool) -> Self {
        if self.ended_at.is_some() {
            return self;
        }
        match crate::services::charge_energy::compute_session_energy(pool, self.id).await {
            Ok(Some(energy)) => {
                self.delivered_kwh = Some(energy.delivered_kwh);
                self.into_battery_kwh = energy.into_battery_kwh;
                self.thermal_kwh = energy.into_thermal_kwh;
                self.energy_source = Some(energy.source.as_str().to_string());
            }
            Ok(None) => {}
            Err(error) => {
                tracing::warn!(session_id = %self.id, error = %error, "open charge session energy lookup failed");
            }
        }
        self
    }
}

#[derive(Debug, sqlx::FromRow)]
struct NetworkBreakdownRow {
    network_vendor: Option<String>,
    session_count: i64,
    energy_kwh: Option<f64>,
    cost_usd: Option<f64>,
    free_sessions: i64,
}

#[allow(dead_code)]
#[derive(Debug, sqlx::FromRow)]
struct SessionBoundsRow {
    id: Uuid,
    started_at: DateTime<Utc>,
    ended_at: Option<DateTime<Utc>>,
    charger_type: Option<String>,
    soc_start: Option<f64>,
    soc_end: Option<f64>,
}

#[cfg(test)]
mod timeframe_tests {
    use chrono::{TimeZone, Utc};

    #[test]
    fn lifetime_time_bounds_use_epoch_instead_of_default_window() {
        let to = Utc.with_ymd_and_hms(2026, 7, 2, 12, 0, 0).unwrap();
        let (from, resolved_to) = super::resolve_time_bounds(None, Some(to), true, 365);

        assert_eq!(resolved_to, to);
        assert_eq!(from, chrono::DateTime::<Utc>::from_timestamp(0, 0).unwrap());
    }

    #[test]
    fn session_patch_distinguishes_omitted_and_null_legacy_place_id() {
        let omitted: super::SessionLocationUpdate = serde_json::from_str("{}").unwrap();
        assert!(matches!(omitted.place_id, super::PatchField::Absent));

        let cleared: super::SessionLocationUpdate =
            serde_json::from_str(r#"{"place_id":null}"#).unwrap();
        assert!(matches!(cleared.place_id, super::PatchField::Null));
    }

    #[test]
    fn location_mode_changes_replace_or_clear_the_explicit_cost_profile() {
        let place_profile = uuid::Uuid::new_v4();

        assert_eq!(
            super::cost_profile_for_location(
                super::LocationOverrideMode::SavedPlace,
                Some(place_profile),
            ),
            Some(place_profile),
        );
        assert_eq!(
            super::cost_profile_for_location(super::LocationOverrideMode::Automatic, None),
            None,
        );
        assert_eq!(
            super::cost_profile_for_location(super::LocationOverrideMode::None, None),
            None,
        );
    }
}

fn cost_profile_for_location(
    mode: LocationOverrideMode,
    saved_place_profile_id: Option<Uuid>,
) -> Option<Uuid> {
    match mode {
        LocationOverrideMode::SavedPlace => saved_place_profile_id,
        LocationOverrideMode::Automatic | LocationOverrideMode::None => None,
    }
}

fn resolve_time_bounds(
    from: Option<DateTime<Utc>>,
    to: Option<DateTime<Utc>>,
    lifetime: bool,
    default_days: i64,
) -> (DateTime<Utc>, DateTime<Utc>) {
    let resolved_to = to.unwrap_or_else(Utc::now);
    let resolved_from = if lifetime {
        DateTime::<Utc>::from_timestamp(0, 0).unwrap_or(resolved_to - chrono::Duration::days(3650))
    } else {
        from.unwrap_or_else(|| Utc::now() - chrono::Duration::days(default_days))
    };
    (resolved_from, resolved_to)
}

#[derive(Debug, sqlx::FromRow)]
struct SummaryAggRow {
    total_kwh: Option<f64>,
    session_count: i64,
    home_kwh: Option<f64>,
    away_kwh: Option<f64>,
    unknown_location_kwh: Option<f64>,
    ac_kwh: Option<f64>,
    ac_l2_kwh: Option<f64>,
    dc_kwh: Option<f64>,
    typed_session_count: i64,
    max_charge_limit_pct: Option<f64>,
    max_charge_rate_kw: Option<f64>,
    total_energy_used_kwh: Option<f64>,
    total_delivered_kwh: Option<f64>,
    delivered_session_count: i64,
    total_into_battery_kwh: Option<f64>,
    into_battery_session_count: i64,
    estimated_into_battery_kwh: Option<f64>,
    battery_kwh: Option<f64>,
    efficiency_delivered_kwh: Option<f64>,
    efficiency_into_battery_kwh: Option<f64>,
    total_cost_usd: Option<f64>,
    known_cost_session_count: i64,
    unknown_cost_session_count: i64,
    // Enrichment fields (migration 0024)
    free_session_count: i64,
    total_range_added_km: Option<f64>,
    rivian_paid_total_usd: Option<f64>,
}

#[derive(Debug, sqlx::FromRow)]
struct WeeklySummaryRow {
    week_start: Option<DateTime<Utc>>,
    kwh: Option<f64>,
    cost_usd: Option<f64>,
    sessions: i64,
}

#[derive(Debug, sqlx::FromRow)]
struct CurveAnalysisSessionRow {
    id: Uuid,
    started_at: DateTime<Utc>,
    ended_at: Option<DateTime<Utc>>,
    charger_type: Option<String>,
    soc_start: Option<f64>,
    soc_end: Option<f64>,
}

#[derive(Debug, Serialize, Clone)]
struct CurveSampleRow {
    session_id: Uuid,
    minutes_elapsed: f64,
    charge_rate_kw: f64,
    soc: Option<f64>,
    sample_source: String,
    charger_type: Option<String>,
    power_method: &'static str,
    soc_method: &'static str,
}

#[derive(Debug, sqlx::FromRow)]
struct CapacitySourcesRow {
    vehicle_capacity_wh: Option<f64>,
    telemetry_latest_capacity_wh: Option<f64>,
    telemetry_max_capacity_wh: Option<f64>,
}

#[derive(Debug, sqlx::FromRow)]
struct ChartSeriesSessionSourceRow {
    session_id: Uuid,
    started_at: DateTime<Utc>,
    #[sqlx(default)]
    session_day_local: Option<String>,
    energy_kwh: Option<f64>,
    cost_usd: Option<f64>,
    session_fee_usd: Option<f64>,
    location_name: Option<String>,
    charger_type: Option<String>,
    network_vendor: Option<String>,
    peak_power_kw: Option<f64>,
    #[sqlx(default)]
    is_home: Option<bool>,
    #[sqlx(default)]
    delivered_kwh: Option<f64>,
    #[sqlx(default)]
    into_battery_kwh: Option<f64>,
    #[sqlx(default)]
    thermal_kwh: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
struct ChargeChartSeriesSession {
    session_id: Uuid,
    day_local: String,
    day_start: DateTime<Utc>,
    started_at: DateTime<Utc>,
    energy_added_kwh: Option<f64>,
    cost_usd: Option<f64>,
    session_fee_usd: Option<f64>,
    charger_type: Option<String>,
    location_name: Option<String>,
    is_home: Option<bool>,
    delivered_kwh: Option<f64>,
    into_battery_kwh: Option<f64>,
    thermal_kwh: Option<f64>,
    vehicle_kwh: Option<f64>,
    cost_group: ChargeCostGroup,
}

/// Where a session's cost belongs in the Charging Cost chart. Home comes
/// first: a fast charger at home is still home charging.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum ChargeCostGroup {
    Home,
    AwayAc,
    Dc,
    Unknown,
}

impl ChargeCostGroup {
    fn of(is_home: Option<bool>, charger_type: Option<&str>) -> Self {
        match (is_home, charger_type) {
            (Some(true), _) => Self::Home,
            (_, Some("DC")) => Self::Dc,
            (_, Some(_)) => Self::AwayAc,
            (_, None) => Self::Unknown,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
struct ChargeChartSeriesDay {
    day_local: String,
    day_start: DateTime<Utc>,
    total_energy_kwh: f64,
    session_count: i64,
    /// Known costs only; a session without one adds nothing.
    home_cost_usd: f64,
    away_ac_cost_usd: f64,
    dc_cost_usd: f64,
    unknown_cost_usd: f64,
}

impl ChargeChartSeriesDay {
    fn add(&mut self, session: &ChargeChartSeriesSession) {
        self.total_energy_kwh += session.energy_added_kwh.unwrap_or(0.0).max(0.0);
        self.session_count += 1;
        let cost = session.cost_usd.unwrap_or(0.0);
        match session.cost_group {
            ChargeCostGroup::Home => self.home_cost_usd += cost,
            ChargeCostGroup::AwayAc => self.away_ac_cost_usd += cost,
            ChargeCostGroup::Dc => self.dc_cost_usd += cost,
            ChargeCostGroup::Unknown => self.unknown_cost_usd += cost,
        }
    }
}

pub(super) fn normalize_capacity_kwh(raw: f64) -> Option<f64> {
    if !raw.is_finite() || raw <= 0.0 {
        return None;
    }

    // Some sources report capacity in Wh while others report kWh.
    let kwh = if raw > 1_000.0 { raw / 1000.0 } else { raw };
    if (40.0..=300.0).contains(&kwh) {
        Some(kwh)
    } else {
        None
    }
}

async fn list_sessions(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(p): Query<SessionListParams>,
) -> Result<Json<serde_json::Value>, AppError> {
    let vehicle_id = p
        .vehicle_id
        .ok_or(AppError::Validation("vehicle_id required".into()))?;
    require_vehicle_access(&auth, vehicle_id)?;
    list_sessions_response(&state, auth.user_id, vehicle_id, p).await
}

async fn get_session(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<Uuid>,
    Query(p): Query<VehicleParam>,
) -> Result<Json<serde_json::Value>, AppError> {
    let vehicle_id = p
        .vehicle_id
        .ok_or(AppError::Validation("vehicle_id required".into()))?;
    require_vehicle_access(&auth, vehicle_id)?;
    get_session_response(&state, auth.user_id, vehicle_id, id).await
}

async fn get_session_curve(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<Uuid>,
    Query(p): Query<VehicleParam>,
) -> Result<Json<serde_json::Value>, AppError> {
    let vid = p
        .vehicle_id
        .ok_or(AppError::Validation("vehicle_id required".into()))?;
    require_vehicle_access(&auth, vid)?;
    get_session_curve_response(&state, auth.user_id, vid, id).await
}

async fn get_session_readings(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<Uuid>,
    Query(p): Query<VehicleParam>,
) -> Result<Json<charge_curve::ChargeReadings>, AppError> {
    let vid = p
        .vehicle_id
        .ok_or(AppError::Validation("vehicle_id required".into()))?;
    require_vehicle_access(&auth, vid)?;
    get_session_readings_response(&state, auth.user_id, vid, id).await
}

async fn get_session_readings_path(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((vehicle_id, id)): Path<(Uuid, Uuid)>,
) -> Result<Json<charge_curve::ChargeReadings>, AppError> {
    require_vehicle_access(&auth, vehicle_id)?;
    get_session_readings_response(&state, auth.user_id, vehicle_id, id).await
}

/// The power and battery readings behind a session's curve, for plotting as
/// points under it.
async fn get_session_readings_response(
    state: &AppState,
    user_id: Uuid,
    vehicle_id: Uuid,
    id: Uuid,
) -> Result<Json<charge_curve::ChargeReadings>, AppError> {
    require_vehicle_membership(&state.pool, user_id, vehicle_id).await?;
    let session = sqlx::query_as::<_, SessionBoundsRow>(
        "SELECT id, started_at, ended_at, charger_type, soc_start, soc_end FROM riviamigo.charge_sessions WHERE id=$1 AND vehicle_id=$2",
    )
    .bind(id)
    .bind(vehicle_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    Ok(Json(
        charge_curve::load_charge_readings(
            &state.pool,
            vehicle_id,
            session.id,
            session.started_at,
            session.ended_at,
        )
        .await?,
    ))
}

async fn update_session_location(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<Uuid>,
    Query(p): Query<VehicleParam>,
    Json(payload): Json<SessionLocationUpdate>,
) -> Result<Json<serde_json::Value>, AppError> {
    let vehicle_id = p
        .vehicle_id
        .ok_or(AppError::Validation("vehicle_id required".into()))?;
    update_charge_session(&state.pool, &auth, vehicle_id, id, payload).await?;
    get_session_response(&state, auth.user_id, vehicle_id, id).await
}

async fn update_session_location_path(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((vehicle_id, id)): Path<(Uuid, Uuid)>,
    Json(payload): Json<SessionLocationUpdate>,
) -> Result<Json<serde_json::Value>, AppError> {
    update_charge_session(&state.pool, &auth, vehicle_id, id, payload).await?;
    get_session_response(&state, auth.user_id, vehicle_id, id).await
}

async fn update_charge_session(
    pool: &sqlx::PgPool,
    auth: &AuthUser,
    vehicle_id: Uuid,
    session_id: Uuid,
    payload: SessionLocationUpdate,
) -> Result<(), AppError> {
    require_vehicle_manager_access(pool, auth, vehicle_id).await?;

    let location_mode = payload.location_mode.or(match payload.place_id {
        PatchField::Value(_) => Some(LocationOverrideMode::SavedPlace),
        PatchField::Null => Some(LocationOverrideMode::None),
        PatchField::Absent => None,
    });

    let requested_place_id = match payload.place_id {
        PatchField::Value(id) => Some(id),
        PatchField::Absent | PatchField::Null => None,
    };
    if location_mode == Some(LocationOverrideMode::SavedPlace) && requested_place_id.is_none() {
        return Err(AppError::Validation(
            "place_id required when location_mode is saved_place".into(),
        ));
    }
    if payload.cost_mode == Some(CostOverrideMode::Manual)
        && !payload
            .cost_usd
            .is_some_and(|value| value.is_finite() && value >= 0.0)
    {
        return Err(AppError::Validation(
            "cost_usd must be a non-negative number when cost_mode is manual".into(),
        ));
    }
    if payload.cost_mode != Some(CostOverrideMode::Manual) && payload.cost_usd.is_some() {
        return Err(AppError::Validation(
            "cost_usd is only valid when cost_mode is manual".into(),
        ));
    }

    let updated_session_id = if location_mode == Some(LocationOverrideMode::SavedPlace) {
        let place_id = requested_place_id.expect("validated saved place id");
        let place = sqlx::query_as::<_, PlaceLookupRow>(
            "SELECT address_id, is_home, latitude, longitude, cost_profile_id
               FROM riviamigo.geofences
              WHERE id=$1 AND user_id=$2",
        )
        .bind(place_id)
        .bind(auth.user_id)
        .fetch_optional(pool)
        .await?
        .ok_or(AppError::NotFound)?;

        sqlx::query_scalar::<_, Uuid>(
            "UPDATE riviamigo.charge_sessions
               SET geofence_id=$1,
                   address_id=$2,
                   is_home=$3,
                   location_lat=$4,
                   location_lng=$5,
                   cost_profile_id=$6,
                   location_override_mode='saved_place'
             WHERE id=$7 AND vehicle_id=$8
             RETURNING id",
        )
        .bind(place_id)
        .bind(place.address_id)
        .bind(place.is_home)
        .bind(place.latitude)
        .bind(place.longitude)
        .bind(cost_profile_for_location(
            LocationOverrideMode::SavedPlace,
            place.cost_profile_id,
        ))
        .bind(session_id)
        .bind(vehicle_id)
        .fetch_optional(pool)
        .await?
    } else if location_mode == Some(LocationOverrideMode::None) {
        sqlx::query_scalar::<_, Uuid>(
            "UPDATE riviamigo.charge_sessions
               SET geofence_id=NULL,
                   address_id=NULL,
                   is_home=NULL,
                   location_lat=NULL,
                   location_lng=NULL,
                   cost_profile_id=$1,
                   location_override_mode='none'
             WHERE id=$2 AND vehicle_id=$3
             RETURNING id",
        )
        .bind(cost_profile_for_location(LocationOverrideMode::None, None))
        .bind(session_id)
        .bind(vehicle_id)
        .fetch_optional(pool)
        .await?
    } else if location_mode == Some(LocationOverrideMode::Automatic) {
        sqlx::query_scalar::<_, Uuid>(
            r#"UPDATE riviamigo.charge_sessions cs
                SET geofence_id=(
                      SELECT g.id FROM riviamigo.geofences g
                       WHERE g.user_id=$3 AND cs.source_location_lat IS NOT NULL AND cs.source_location_lng IS NOT NULL
                         AND earth_box(ll_to_earth(g.latitude, g.longitude), g.radius_m)
                             @> ll_to_earth(cs.source_location_lat, cs.source_location_lng)
                         AND earth_distance(ll_to_earth(g.latitude, g.longitude), ll_to_earth(cs.source_location_lat, cs.source_location_lng)) <= g.radius_m
                       ORDER BY earth_distance(ll_to_earth(g.latitude, g.longitude), ll_to_earth(cs.source_location_lat, cs.source_location_lng)) ASC LIMIT 1),
                    address_id=(
                      SELECT g.address_id FROM riviamigo.geofences g
                       WHERE g.user_id=$3 AND cs.source_location_lat IS NOT NULL AND cs.source_location_lng IS NOT NULL
                         AND earth_box(ll_to_earth(g.latitude, g.longitude), g.radius_m) @> ll_to_earth(cs.source_location_lat, cs.source_location_lng)
                         AND earth_distance(ll_to_earth(g.latitude, g.longitude), ll_to_earth(cs.source_location_lat, cs.source_location_lng)) <= g.radius_m
                       ORDER BY earth_distance(ll_to_earth(g.latitude, g.longitude), ll_to_earth(cs.source_location_lat, cs.source_location_lng)) ASC LIMIT 1),
                    is_home=(
                      SELECT g.is_home FROM riviamigo.geofences g
                       WHERE g.user_id=$3 AND cs.source_location_lat IS NOT NULL AND cs.source_location_lng IS NOT NULL
                         AND earth_box(ll_to_earth(g.latitude, g.longitude), g.radius_m) @> ll_to_earth(cs.source_location_lat, cs.source_location_lng)
                         AND earth_distance(ll_to_earth(g.latitude, g.longitude), ll_to_earth(cs.source_location_lat, cs.source_location_lng)) <= g.radius_m
                       ORDER BY earth_distance(ll_to_earth(g.latitude, g.longitude), ll_to_earth(cs.source_location_lat, cs.source_location_lng)) ASC LIMIT 1),
                    location_lat=cs.source_location_lat, location_lng=cs.source_location_lng,
                    cost_profile_id=$4,
                    location_override_mode='automatic'
              WHERE cs.id=$1 AND cs.vehicle_id=$2 RETURNING cs.id"#,
        )
        .bind(session_id)
        .bind(vehicle_id)
        .bind(auth.user_id)
        .bind(cost_profile_for_location(LocationOverrideMode::Automatic, None))
        .fetch_optional(pool)
        .await?
    } else {
        sqlx::query_scalar::<_, Uuid>(
            "SELECT id FROM riviamigo.charge_sessions WHERE id=$1 AND vehicle_id=$2",
        )
        .bind(session_id)
        .bind(vehicle_id)
        .fetch_optional(pool)
        .await?
    };

    if let Some(cost_mode) = payload.cost_mode {
        sqlx::query(
            "UPDATE riviamigo.charge_sessions
                SET cost_override_mode=$1, cost_override_usd=$2
              WHERE id=$3 AND vehicle_id=$4",
        )
        .bind(cost_mode.as_str())
        .bind(if cost_mode == CostOverrideMode::Manual {
            payload.cost_usd
        } else {
            None
        })
        .bind(session_id)
        .bind(vehicle_id)
        .execute(pool)
        .await?;
    }

    match updated_session_id {
        Some(_) => {
            let recomputed = recompute_charge_session_cost(pool, session_id).await?;
            if recomputed.is_none() {
                return Err(AppError::NotFound);
            }
            tracing::debug!(
                user_id = %auth.user_id,
                vehicle_id = %vehicle_id,
                session_id = %session_id,
                "charge session updated"
            );
            Ok(())
        }
        None => Err(AppError::NotFound),
    }
}

async fn list_network_preferences(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(vehicle_id): Path<Uuid>,
) -> Result<Json<Vec<ChargingNetworkPreferenceRow>>, AppError> {
    require_vehicle_read_access(&state.pool, &auth, vehicle_id).await?;
    let rows = sqlx::query_as::<_, ChargingNetworkPreferenceRow>(
        r#"SELECT MIN(trim(cs.network_vendor)) AS network_vendor,
                  COALESCE(pref.cost_mode, 'automatic') AS cost_mode,
                  COUNT(*)::int8 AS session_count
             FROM riviamigo.charge_sessions cs
             LEFT JOIN riviamigo.vehicle_charging_network_preferences pref
               ON pref.vehicle_id=cs.vehicle_id
              AND pref.vendor_normalized=lower(trim(cs.network_vendor))
            WHERE cs.vehicle_id=$1
              AND cs.network_vendor IS NOT NULL AND trim(cs.network_vendor) <> ''
            GROUP BY lower(trim(cs.network_vendor)), pref.cost_mode
            ORDER BY lower(MIN(trim(cs.network_vendor)))"#,
    )
    .bind(vehicle_id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

async fn update_network_preference(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((vehicle_id, vendor)): Path<(Uuid, String)>,
    Json(payload): Json<NetworkPreferenceUpdate>,
) -> Result<Json<serde_json::Value>, AppError> {
    require_vehicle_manager_access(&state.pool, &auth, vehicle_id).await?;
    let normalized = vendor.trim().to_lowercase();
    if normalized.is_empty() {
        return Err(AppError::Validation("network vendor required".into()));
    }
    let observed: Option<String> = sqlx::query_scalar(
        "SELECT MIN(trim(network_vendor)) FROM riviamigo.charge_sessions
          WHERE vehicle_id=$1 AND lower(trim(network_vendor))=$2",
    )
    .bind(vehicle_id)
    .bind(&normalized)
    .fetch_one(&state.pool)
    .await?;
    let Some(observed) = observed else {
        return Err(AppError::NotFound);
    };

    sqlx::query(
        r#"INSERT INTO riviamigo.vehicle_charging_network_preferences
              (vehicle_id, vendor_normalized, network_vendor, cost_mode)
           VALUES ($1,$2,$3,$4)
           ON CONFLICT (vehicle_id, vendor_normalized) DO UPDATE
             SET network_vendor=EXCLUDED.network_vendor, cost_mode=EXCLUDED.cost_mode, updated_at=now()"#,
    )
    .bind(vehicle_id)
    .bind(&normalized)
    .bind(&observed)
    .bind(payload.cost_mode.as_str())
    .execute(&state.pool)
    .await?;

    let sessions = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM riviamigo.charge_sessions
          WHERE vehicle_id=$1 AND lower(trim(COALESCE(network_vendor, '')))=$2
            AND cost_override_mode='automatic'",
    )
    .bind(vehicle_id)
    .bind(&normalized)
    .fetch_all(&state.pool)
    .await?;
    recompute_charge_session_costs(&state.pool, &sessions).await?;
    tracing::debug!(
        user_id = %auth.user_id,
        vehicle_id = %vehicle_id,
        cost_mode = payload.cost_mode.as_str(),
        "charging network preference updated"
    );
    Ok(Json(
        serde_json::json!({ "network_vendor": observed, "cost_mode": payload.cost_mode.as_str() }),
    ))
}

async fn list_sessions_path(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(vehicle_id): Path<Uuid>,
    Query(p): Query<SessionListParams>,
) -> Result<Json<serde_json::Value>, AppError> {
    require_vehicle_access(&auth, vehicle_id)?;
    list_sessions_response(&state, auth.user_id, vehicle_id, p).await
}

async fn get_session_path(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((vehicle_id, id)): Path<(Uuid, Uuid)>,
) -> Result<Json<serde_json::Value>, AppError> {
    require_vehicle_access(&auth, vehicle_id)?;
    get_session_response(&state, auth.user_id, vehicle_id, id).await
}

async fn get_session_curve_path(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((vehicle_id, id)): Path<(Uuid, Uuid)>,
) -> Result<Json<serde_json::Value>, AppError> {
    require_vehicle_access(&auth, vehicle_id)?;
    get_session_curve_response(&state, auth.user_id, vehicle_id, id).await
}

async fn get_summary_path(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(vehicle_id): Path<Uuid>,
    Query(p): Query<SessionListParams>,
) -> Result<Json<serde_json::Value>, AppError> {
    require_vehicle_access(&auth, vehicle_id)?;
    get_summary_response(&state, auth.user_id, vehicle_id, p).await
}

async fn get_summary(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(p): Query<SessionListParams>,
) -> Result<Json<serde_json::Value>, AppError> {
    let vehicle_id = p
        .vehicle_id
        .ok_or(AppError::Validation("vehicle_id required".into()))?;
    require_vehicle_access(&auth, vehicle_id)?;
    get_summary_response(&state, auth.user_id, vehicle_id, p).await
}

async fn get_chart_series(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(p): Query<SessionListParams>,
) -> Result<Json<serde_json::Value>, AppError> {
    let vehicle_id = p
        .vehicle_id
        .ok_or(AppError::Validation("vehicle_id required".into()))?;
    require_vehicle_access(&auth, vehicle_id)?;
    get_chart_series_response(&state, auth.user_id, vehicle_id, p).await
}

async fn get_curve_analysis(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(p): Query<SessionListParams>,
) -> Result<Json<serde_json::Value>, AppError> {
    let vehicle_id = p
        .vehicle_id
        .ok_or(AppError::Validation("vehicle_id required".into()))?;
    require_vehicle_access(&auth, vehicle_id)?;
    require_vehicle_read_access(&state.pool, &auth, vehicle_id).await?;
    let (from, to) = resolve_time_bounds(p.from, p.to, p.lifetime.unwrap_or(false), 365);

    let sessions = sqlx::query_as::<_, CurveAnalysisSessionRow>(
        r#"SELECT
               cs.id,
               cs.started_at,
               cs.ended_at,
               'dc'::text AS charger_type,
               cs.soc_start,
               cs.soc_end
           FROM riviamigo.charge_sessions cs
           WHERE cs.vehicle_id=$1
             AND cs.started_at >= $2
             AND cs.started_at <= $3
             AND cs.ended_at IS NOT NULL
             AND cs.is_home IS DISTINCT FROM true
             AND lower(COALESCE(cs.charger_type, '')) = ANY(ARRAY['dc', 'dcfc'])
           ORDER BY cs.started_at ASC, cs.id ASC"#,
    )
    .bind(vehicle_id)
    .bind(from)
    .bind(to)
    .fetch_all(&state.pool)
    .await?;

    let curve_rows = try_join_all(
        sessions
            .into_iter()
            .filter(|session| session.charger_type.as_deref() == Some("dc"))
            .map(|session| {
                let charger_type = session.charger_type.clone();
                load_curve_analysis_samples(
                    &state.pool,
                    vehicle_id,
                    session.id,
                    session.started_at,
                    session.ended_at,
                    charger_type,
                    session.soc_start,
                    session.soc_end,
                )
            }),
    )
    .await?
    .into_iter()
    .flatten()
    .collect::<Vec<_>>();

    Ok(Json(serde_json::json!(curve_rows
        .iter()
        .map(|row| serde_json::json!({
            "session_id": row.session_id,
            "minutes_elapsed": row.minutes_elapsed,
            "soc_pct": row.soc,
            "charge_rate_kw": row.charge_rate_kw,
            "sample_source": row.sample_source,
            "charger_type": row.charger_type,
            "power_method": row.power_method,
            "soc_method": row.soc_method,
        }))
        .collect::<Vec<_>>())))
}

async fn list_sessions_response(
    state: &AppState,
    user_id: Uuid,
    vehicle_id: Uuid,
    p: SessionListParams,
) -> Result<Json<serde_json::Value>, AppError> {
    require_vehicle_membership(&state.pool, user_id, vehicle_id).await?;
    let from = p
        .from
        .unwrap_or_else(|| Utc::now() - chrono::Duration::days(90));
    let to = p.to.unwrap_or_else(Utc::now);
    let limit = p.per_page.or(p.limit).unwrap_or(50).clamp(1, 200);
    let page = p.page.unwrap_or(1).max(1);
    let offset = p.offset.unwrap_or((page - 1) * limit).max(0);

    let sort_by = p.sort_by.unwrap_or_default();
    // Rivian's running total for a session still charging is worked out here
    // rather than stored, so a sort by it needs those figures up front.
    let (open_ids, open_kwh) = if sort_by == ChargeSortColumn::DeliveredKwh {
        open_delivered_energy(&state.pool, vehicle_id, from, to).await?
    } else {
        Default::default()
    };

    let mut tx = state.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        .execute(&mut *tx)
        .await?;

    let rows = sqlx::query_as::<_, SessionRow>(sqlx::AssertSqlSafe(format!(
        "WITH page AS ( \
            SELECT cs.id, ROW_NUMBER() OVER (ORDER BY {}) AS position \
            FROM riviamigo.charge_sessions cs \
            LEFT JOIN UNNEST($7::uuid[], $8::float8[]) AS open_energy(id, delivered_kwh) ON open_energy.id = cs.id \
            WHERE cs.vehicle_id=$1 AND cs.started_at>=$2 AND cs.started_at<=$3 \
              AND ($6 IS NULL OR TO_CHAR((cs.started_at AT TIME ZONE COALESCE((SELECT value FROM riviamigo.system_config WHERE key = 'app_timezone'), 'UTC'))::date, 'YYYY-MM-DD') = $6) \
            ORDER BY position LIMIT $4 OFFSET $5) \
         SELECT cs.id, cs.started_at, \
            TO_CHAR((cs.started_at AT TIME ZONE COALESCE((SELECT value FROM riviamigo.system_config WHERE key = 'app_timezone'), 'UTC'))::date, 'YYYY-MM-DD') AS session_day_local, \
            cs.ended_at, cs.location_lat, cs.location_lng, \
                cs.source_location_lat, cs.source_location_lng, cs.location_override_mode, \
                cs.cost_override_mode, cs.cost_override_usd, \
                COALESCE(g.name, a.display_name, CASE WHEN cs.is_home THEN 'Home' END, CASE WHEN cs.location_override_mode IS DISTINCT FROM 'none' THEN NULLIF(CONCAT_WS(' · ', CASE WHEN cs.network_vendor ~ '_' AND cs.network_vendor !~ '[a-z]' THEN initcap(replace(TRIM(cs.network_vendor), '_', ' ')) ELSE NULLIF(TRIM(cs.network_vendor), '') END, NULLIF(TRIM(cs.rivian_city), '')), '') END) AS location_name, \
                cs.is_home, COALESCE(cs.charger_type, \
                    CASE \
                        WHEN lower(COALESCE(cs.network_vendor, '')) = ANY(ARRAY['tesla','rivian','electrify america','evgo']) THEN 'dc' \
                        WHEN COALESCE(cs.max_charge_rate_kw, cs.avg_charge_rate_kw, \
                            CASE WHEN cs.duration_minutes > 0 THEN COALESCE(cs.kwh_added, cs.energy_added_wh / 1000.0) / (cs.duration_minutes::float8 / 60.0) END) < 12 THEN 'ac' \
                        WHEN COALESCE(cs.max_charge_rate_kw, cs.avg_charge_rate_kw, \
                            CASE WHEN cs.duration_minutes > 0 THEN COALESCE(cs.kwh_added, cs.energy_added_wh / 1000.0) / (cs.duration_minutes::float8 / 60.0) END) < 20 THEN 'ac_l2' \
                        WHEN COALESCE(cs.max_charge_rate_kw, cs.avg_charge_rate_kw, \
                            CASE WHEN cs.duration_minutes > 0 THEN COALESCE(cs.kwh_added, cs.energy_added_wh / 1000.0) / (cs.duration_minutes::float8 / 60.0) END) IS NOT NULL THEN 'dc' \
                    END \
                ) AS charger_type, \
                COALESCE(cs.kwh_added, cs.energy_added_wh / 1000.0) AS kwh_added, cs.soc_start, cs.soc_end, \
                {} AS max_charge_rate_kw, cs.duration_minutes, \
                {}, cs.network_vendor, cs.range_added_km, cs.is_free_session, \
                cs.is_rivian_network, cs.rivian_paid_total, cs.source, \
                cs.rivian_charger_type, cs.currency_code, cs.rivian_city, cs.is_public, cs.charger_id, \
                {}, {} \
         FROM page JOIN riviamigo.charge_sessions cs ON cs.id = page.id \
         LEFT JOIN riviamigo.geofences g ON g.id = cs.geofence_id \
         LEFT JOIN riviamigo.addresses a ON a.id = cs.address_id \
         {} \
         ORDER BY page.position",
        sort_by.order_by(p.sort_dir.unwrap_or_default()), PEAK_KW,
        c::COST, c::LIST, c::ENERGY, c::LATEST,
    )))
        .bind(vehicle_id)
        .bind(from)
        .bind(to)
        .bind(limit)
        .bind(offset)
        .bind(p.session_day_local.clone())
        .bind(open_ids)
        .bind(open_kwh)
        .fetch_all(&mut *tx)
        .await?;

    let total: i64 = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM riviamigo.charge_sessions cs \
         WHERE cs.vehicle_id=$1 AND cs.started_at>=$2 AND cs.started_at<=$3 \
           AND ($4 IS NULL OR TO_CHAR((cs.started_at AT TIME ZONE COALESCE((SELECT value FROM riviamigo.system_config WHERE key = 'app_timezone'), 'UTC'))::date, 'YYYY-MM-DD') = $4)"
    )
    .bind(vehicle_id)
    .bind(from)
    .bind(to)
    .bind(p.session_day_local)
    .fetch_one(&mut *tx)
    .await?;

    tx.rollback().await?;

    // An open session shows its own share of Rivian's running totals.
    let mut sessions = Vec::with_capacity(rows.len());
    for row in rows {
        sessions.push(
            row.with_open_session_energy(&state.pool)
                .await
                .with_derived_energy(),
        );
    }
    let rows = sessions;

    Ok(Json(serde_json::json!({
        "data": rows,
        "items": rows,
        "total": total,
        "limit": limit,
        "offset": offset,
        "page": (offset / limit) + 1,
        "per_page": limit
    })))
}

/// The energy delivered so far to each session in the range still charging.
async fn open_delivered_energy(
    pool: &sqlx::PgPool,
    vehicle_id: Uuid,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
) -> Result<(Vec<Uuid>, Vec<f64>), AppError> {
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM riviamigo.charge_sessions \
         WHERE vehicle_id=$1 AND started_at>=$2 AND started_at<=$3 AND ended_at IS NULL",
    )
    .bind(vehicle_id)
    .bind(from)
    .bind(to)
    .fetch_all(pool)
    .await?;
    let mut open = (Vec::new(), Vec::new());
    for id in ids {
        match crate::services::charge_energy::compute_session_energy(pool, id).await {
            Ok(Some(energy)) => {
                open.0.push(id);
                open.1.push(energy.delivered_kwh);
            }
            Ok(None) => {}
            Err(error) => {
                tracing::warn!(session_id = %id, error = %error, "open charge session energy lookup failed");
            }
        }
    }
    Ok(open)
}

async fn get_chart_series_response(
    state: &AppState,
    user_id: Uuid,
    vehicle_id: Uuid,
    p: SessionListParams,
) -> Result<Json<serde_json::Value>, AppError> {
    require_vehicle_membership(&state.pool, user_id, vehicle_id).await?;
    let (from, to) = resolve_time_bounds(p.from, p.to, p.lifetime.unwrap_or(false), 90);

    let rows = sqlx::query_as::<_, ChartSeriesSessionSourceRow>(
        "SELECT
            cs.id AS session_id,
            cs.started_at,
            TO_CHAR((cs.started_at AT TIME ZONE COALESCE((SELECT value FROM riviamigo.system_config WHERE key = 'app_timezone'), 'UTC'))::date, 'YYYY-MM-DD') AS session_day_local,
            COALESCE(cs.kwh_added, cs.energy_added_wh / 1000.0) AS energy_kwh,
            cs.cost_usd,
            cs.session_fee_usd,
            COALESCE(g.name, a.display_name, CASE WHEN cs.is_home THEN 'Home' END, CASE WHEN cs.location_override_mode IS DISTINCT FROM 'none' THEN NULLIF(CONCAT_WS(' · ', CASE WHEN cs.network_vendor ~ '_' AND cs.network_vendor !~ '[a-z]' THEN initcap(replace(TRIM(cs.network_vendor), '_', ' ')) ELSE NULLIF(TRIM(cs.network_vendor), '') END, NULLIF(TRIM(cs.rivian_city), '')), '') END) AS location_name,
            cs.charger_type,
            cs.network_vendor,
            cs.is_home,
            cs.delivered_energy_kwh AS delivered_kwh,
            cs.energy_into_battery_kwh AS into_battery_kwh,
            cs.energy_into_thermal_kwh AS thermal_kwh,
            COALESCE(cs.max_charge_rate_kw, cs.avg_charge_rate_kw,
                CASE
                    WHEN cs.duration_minutes > 0
                    THEN COALESCE(cs.kwh_added, cs.energy_added_wh / 1000.0) / (cs.duration_minutes::float8 / 60.0)
                END
            ) AS peak_power_kw
         FROM riviamigo.charge_sessions cs
         LEFT JOIN riviamigo.geofences g ON g.id = cs.geofence_id
         LEFT JOIN riviamigo.addresses a ON a.id = cs.address_id
         WHERE cs.vehicle_id=$1 AND cs.started_at>=$2 AND cs.started_at<=$3
         ORDER BY cs.started_at ASC, cs.id ASC",
    )
    .bind(vehicle_id)
    .bind(from)
    .bind(to)
    .fetch_all(&state.pool)
    .await?;

    let (daily, daily_sessions) = build_charge_chart_series(rows);

    Ok(Json(serde_json::json!({
        "daily": daily.iter().map(|day| serde_json::json!({
            "day_local": day.day_local,
            "day_start": day.day_start,
            "total_energy_kwh": day.total_energy_kwh,
            "session_count": day.session_count,
            "home_cost_usd": day.home_cost_usd,
            "away_ac_cost_usd": day.away_ac_cost_usd,
            "dc_cost_usd": day.dc_cost_usd,
            "unknown_cost_usd": day.unknown_cost_usd,
        })).collect::<Vec<_>>(),
        "daily_sessions": daily_sessions.iter().map(|session| serde_json::json!({
            "session_id": session.session_id,
            "day_local": session.day_local,
            "day_start": session.day_start,
            "started_at": session.started_at,
            "energy_added_kwh": session.energy_added_kwh,
            "cost_usd": session.cost_usd,
            "session_fee_usd": session.session_fee_usd,
            "charger_type": session.charger_type,
            "location_name": session.location_name,
            "is_home": session.is_home,
            "delivered_kwh": session.delivered_kwh,
            "into_battery_kwh": session.into_battery_kwh,
            "thermal_kwh": session.thermal_kwh,
            "vehicle_kwh": session.vehicle_kwh,
            "cost_group": session.cost_group,
        })).collect::<Vec<_>>(),
    })))
}

fn build_charge_chart_series(
    rows: Vec<ChartSeriesSessionSourceRow>,
) -> (Vec<ChargeChartSeriesDay>, Vec<ChargeChartSeriesSession>) {
    let mut sessions = rows
        .into_iter()
        .map(|row| {
            let day_local = row
                .session_day_local
                .unwrap_or_else(|| row.started_at.format("%Y-%m-%d").to_string());
            let charger_type = normalize_chart_charger_type(
                row.charger_type.as_deref(),
                row.network_vendor.as_deref(),
                row.peak_power_kw,
            );
            ChargeChartSeriesSession {
                session_id: row.session_id,
                day_start: day_start_from_label(&day_local),
                day_local,
                started_at: row.started_at,
                energy_added_kwh: row.energy_kwh,
                cost_usd: row.cost_usd,
                session_fee_usd: row.session_fee_usd,
                cost_group: ChargeCostGroup::of(row.is_home, charger_type.as_deref()),
                charger_type,
                location_name: row.location_name,
                is_home: row.is_home,
                vehicle_kwh: row.delivered_kwh.and_then(|delivered| {
                    crate::services::charge_energy::vehicle_kwh(
                        delivered,
                        row.into_battery_kwh,
                        row.thermal_kwh,
                    )
                }),
                delivered_kwh: row.delivered_kwh,
                into_battery_kwh: row.into_battery_kwh,
                thermal_kwh: row.thermal_kwh,
            }
        })
        .collect::<Vec<_>>();

    sessions.sort_by(|left, right| {
        left.day_local
            .cmp(&right.day_local)
            .then(left.started_at.cmp(&right.started_at))
            .then(left.session_id.cmp(&right.session_id))
    });

    let mut daily = Vec::<ChargeChartSeriesDay>::new();
    for session in &sessions {
        if daily
            .last()
            .is_none_or(|day| day.day_local != session.day_local)
        {
            daily.push(ChargeChartSeriesDay {
                day_local: session.day_local.clone(),
                day_start: session.day_start,
                total_energy_kwh: 0.0,
                session_count: 0,
                home_cost_usd: 0.0,
                away_ac_cost_usd: 0.0,
                dc_cost_usd: 0.0,
                unknown_cost_usd: 0.0,
            });
        }
        if let Some(day) = daily.last_mut() {
            day.add(session);
        }
    }

    (daily, sessions)
}

pub(super) fn day_start_from_label(day_local: &str) -> DateTime<Utc> {
    NaiveDate::parse_from_str(day_local, "%Y-%m-%d")
        .ok()
        .and_then(|date| date.and_hms_opt(0, 0, 0))
        .map(|date_time| DateTime::<Utc>::from_naive_utc_and_offset(date_time, Utc))
        .unwrap_or_else(Utc::now)
}

fn normalize_chart_charger_type(
    charger_type: Option<&str>,
    network_vendor: Option<&str>,
    peak_power_kw: Option<f64>,
) -> Option<String> {
    let explicit = charger_type.map(|value| value.trim().to_ascii_lowercase());
    match explicit.as_deref() {
        Some("dc") | Some("dcfc") => return Some("DC".to_string()),
        Some("ac") | Some("ac_l2") => return Some("AC".to_string()),
        _ => {}
    }

    let vendor = network_vendor
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    if ["tesla", "rivian", "electrify america", "evgo"].contains(&vendor.as_str()) {
        return Some("DC".to_string());
    }

    peak_power_kw.and_then(|value| {
        if !value.is_finite() {
            None
        } else if value < 20.0 {
            Some("AC".to_string())
        } else {
            Some("DC".to_string())
        }
    })
}

async fn get_session_response(
    state: &AppState,
    user_id: Uuid,
    vehicle_id: Uuid,
    id: Uuid,
) -> Result<Json<serde_json::Value>, AppError> {
    require_vehicle_membership(&state.pool, user_id, vehicle_id).await?;

    let session = sqlx::query_as::<_, SessionRow>(sqlx::AssertSqlSafe(format!(
        "SELECT cs.id, cs.started_at, \
            TO_CHAR((cs.started_at AT TIME ZONE COALESCE((SELECT value FROM riviamigo.system_config WHERE key = 'app_timezone'), 'UTC'))::date, 'YYYY-MM-DD') AS session_day_local, \
            cs.ended_at, cs.location_lat, cs.location_lng, \
                cs.source_location_lat, cs.source_location_lng, cs.location_override_mode, \
                cs.cost_override_mode, cs.cost_override_usd, \
                COALESCE(g.name, a.display_name, CASE WHEN cs.is_home THEN 'Home' END, CASE WHEN cs.location_override_mode IS DISTINCT FROM 'none' THEN NULLIF(CONCAT_WS(' · ', CASE WHEN cs.network_vendor ~ '_' AND cs.network_vendor !~ '[a-z]' THEN initcap(replace(TRIM(cs.network_vendor), '_', ' ')) ELSE NULLIF(TRIM(cs.network_vendor), '') END, NULLIF(TRIM(cs.rivian_city), '')), '') END) AS location_name, \
                cs.is_home, COALESCE(cs.charger_type, \
                    CASE \
                        WHEN lower(COALESCE(cs.network_vendor, '')) = ANY(ARRAY['tesla','rivian','electrify america','evgo']) THEN 'dc' \
                        WHEN COALESCE(cs.max_charge_rate_kw, cs.avg_charge_rate_kw, \
                            CASE WHEN cs.duration_minutes > 0 THEN COALESCE(cs.kwh_added, cs.energy_added_wh / 1000.0) / (cs.duration_minutes::float8 / 60.0) END) < 12 THEN 'ac' \
                        WHEN COALESCE(cs.max_charge_rate_kw, cs.avg_charge_rate_kw, \
                            CASE WHEN cs.duration_minutes > 0 THEN COALESCE(cs.kwh_added, cs.energy_added_wh / 1000.0) / (cs.duration_minutes::float8 / 60.0) END) < 20 THEN 'ac_l2' \
                        WHEN COALESCE(cs.max_charge_rate_kw, cs.avg_charge_rate_kw, \
                            CASE WHEN cs.duration_minutes > 0 THEN COALESCE(cs.kwh_added, cs.energy_added_wh / 1000.0) / (cs.duration_minutes::float8 / 60.0) END) IS NOT NULL THEN 'dc' \
                    END \
                ) AS charger_type, \
                COALESCE(cs.kwh_added, cs.energy_added_wh / 1000.0) AS kwh_added, cs.soc_start, cs.soc_end, \
                COALESCE(cs.max_charge_rate_kw, cs.avg_charge_rate_kw, CASE WHEN cs.duration_minutes > 0 THEN COALESCE(cs.kwh_added, cs.energy_added_wh / 1000.0) / (cs.duration_minutes::float8 / 60.0) END) AS max_charge_rate_kw, cs.duration_minutes, \
                {}, cs.network_vendor, cs.range_added_km, cs.is_free_session, \
                cs.is_rivian_network, cs.rivian_paid_total, cs.source, \
                cs.rivian_charger_type, cs.currency_code, cs.rivian_city, cs.is_public, cs.charger_id, \
                {}, {} \
         FROM riviamigo.charge_sessions cs \
         LEFT JOIN riviamigo.geofences g ON g.id = cs.geofence_id \
         LEFT JOIN riviamigo.addresses a ON a.id = cs.address_id \
         LEFT JOIN LATERAL ( \
             SELECT COUNT(*)::int8 AS sample_count \
             FROM timeseries.telemetry t \
             WHERE t.vehicle_id = cs.vehicle_id \
               AND t.ts BETWEEN cs.started_at \
                            AND COALESCE(cs.ended_at, now()) \
         ) telem ON true \
         {} \
            WHERE cs.id=$1 AND cs.vehicle_id=$2",
        c::COST, c::DETAIL, c::ENERGY, c::TELEM,
    )))
        .bind(id)
        .bind(vehicle_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?
    .with_open_session_energy(&state.pool)
    .await
    .with_derived_energy();

    let curve = load_curve(
        &state.pool,
        vehicle_id,
        session.id,
        session.started_at,
        session.ended_at,
        session.charger_type.as_deref(),
        session.soc_start.zip(session.soc_end),
    )
    .await?;

    Ok(Json(serde_json::json!({
        "session": session,
        "curve": curve,
    })))
}

async fn get_session_curve_response(
    state: &AppState,
    user_id: Uuid,
    vehicle_id: Uuid,
    id: Uuid,
) -> Result<Json<serde_json::Value>, AppError> {
    require_vehicle_membership(&state.pool, user_id, vehicle_id).await?;

    let session = sqlx::query_as::<_, SessionBoundsRow>(
        "SELECT id, started_at, ended_at, charger_type, soc_start, soc_end FROM riviamigo.charge_sessions WHERE id=$1 AND vehicle_id=$2",
    )
    .bind(id)
    .bind(vehicle_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;

    Ok(Json(serde_json::json!(
        load_curve(
            &state.pool,
            vehicle_id,
            session.id,
            session.started_at,
            session.ended_at,
            session.charger_type.as_deref(),
            session.soc_start.zip(session.soc_end),
        )
        .await?
    )))
}

async fn get_summary_response(
    state: &AppState,
    user_id: Uuid,
    vehicle_id: Uuid,
    p: SessionListParams,
) -> Result<Json<serde_json::Value>, AppError> {
    require_vehicle_membership(&state.pool, user_id, vehicle_id).await?;
    let (from, to) = resolve_time_bounds(p.from, p.to, p.lifetime.unwrap_or(false), 365);

    let agg = sqlx::query_as::<_, SummaryAggRow>(
        "WITH normalized AS (
            SELECT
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
        )
        SELECT COALESCE(SUM(energy_kwh),0) AS total_kwh,
            COUNT(*) AS session_count,
            COALESCE(SUM(CASE WHEN is_home THEN energy_kwh ELSE 0 END),0) AS home_kwh,
            COALESCE(SUM(CASE WHEN is_home = false THEN energy_kwh ELSE 0 END),0) AS away_kwh,
            COALESCE(SUM(CASE WHEN is_home IS NULL THEN energy_kwh ELSE 0 END),0) AS unknown_location_kwh,
            COALESCE(SUM(CASE WHEN derived_type='ac' THEN energy_kwh ELSE 0 END),0) AS ac_kwh,
            COALESCE(SUM(CASE WHEN derived_type='ac_l2' THEN energy_kwh ELSE 0 END),0) AS ac_l2_kwh,
            COALESCE(SUM(CASE WHEN derived_type='dc' THEN energy_kwh ELSE 0 END),0) AS dc_kwh,
            COUNT(derived_type) AS typed_session_count,
            MAX(charge_limit) AS max_charge_limit_pct,
            MAX(rate_kw) AS max_charge_rate_kw,
            SUM(COALESCE(delivered_energy_kwh, GREATEST(energy_kwh, COALESCE(energy_used_wh / 1000.0, 0)))) AS total_energy_used_kwh,
            SUM(delivered_energy_kwh) AS total_delivered_kwh,
            COUNT(delivered_energy_kwh) AS delivered_session_count,
            SUM(COALESCE(energy_into_battery_kwh, estimate_kwh)) AS total_into_battery_kwh,
            NULLIF(SUM(estimate_kwh) FILTER (WHERE energy_into_battery_kwh IS NULL), 0) AS estimated_into_battery_kwh,
            COUNT(energy_into_battery_kwh) AS into_battery_session_count,
            SUM(COALESCE(energy_into_battery_kwh, estimate_kwh, energy_kwh)) AS battery_kwh,
            SUM(delivered_energy_kwh) FILTER (WHERE energy_into_battery_kwh IS NOT NULL AND delivered_energy_kwh > 0) AS efficiency_delivered_kwh,
            SUM(energy_into_battery_kwh) FILTER (WHERE energy_into_battery_kwh IS NOT NULL AND delivered_energy_kwh > 0) AS efficiency_into_battery_kwh,
            SUM(cost_usd) AS total_cost_usd,
            COUNT(cost_usd) AS known_cost_session_count,
            COUNT(*) FILTER (WHERE cost_usd IS NULL) AS unknown_cost_session_count,
            COUNT(*) FILTER (WHERE is_free_session) AS free_session_count,
            SUM(range_added_km) AS total_range_added_km,
            SUM(rivian_paid_total) AS rivian_paid_total_usd
         FROM typed"
    )
    .bind(vehicle_id)
    .bind(from)
    .bind(to)
    .fetch_one(&state.pool)
    .await?;

    let capacity_sources = sqlx::query_as::<_, CapacitySourcesRow>(
        "SELECT
            (SELECT battery_capacity_wh
             FROM riviamigo.vehicles
             WHERE id=$1 AND battery_capacity_wh IS NOT NULL
             LIMIT 1) AS vehicle_capacity_wh,
            (SELECT battery_capacity_wh
             FROM timeseries.telemetry
             WHERE vehicle_id=$1 AND battery_capacity_wh IS NOT NULL
             ORDER BY ts DESC
             LIMIT 1) AS telemetry_latest_capacity_wh,
            (SELECT max(battery_capacity_wh)
             FROM timeseries.telemetry
             WHERE vehicle_id=$1 AND battery_capacity_wh IS NOT NULL) AS telemetry_max_capacity_wh",
    )
    .bind(vehicle_id)
    .fetch_one(&state.pool)
    .await?;
    let capacity_kwh = capacity_sources
        .vehicle_capacity_wh
        .and_then(normalize_capacity_kwh)
        .or_else(|| {
            capacity_sources
                .telemetry_latest_capacity_wh
                .and_then(normalize_capacity_kwh)
        })
        .or_else(|| {
            capacity_sources
                .telemetry_max_capacity_wh
                .and_then(normalize_capacity_kwh)
        });

    let weekly = sqlx::query_as::<_, WeeklySummaryRow>(
        "SELECT date_trunc('week', started_at) AS week_start,
            COALESCE(SUM(COALESCE(kwh_added, energy_added_wh / 1000.0)),0) AS kwh,
            SUM(cost_usd) AS cost_usd,
            COUNT(*) AS sessions
         FROM riviamigo.charge_sessions
         WHERE vehicle_id=$1 AND started_at>=$2 AND started_at<=$3
         GROUP BY 1 ORDER BY 1",
    )
    .bind(vehicle_id)
    .bind(from)
    .bind(to)
    .fetch_all(&state.pool)
    .await?;

    let network_breakdown = sqlx::query_as::<_, NetworkBreakdownRow>(
        "SELECT
                CASE
                    WHEN is_home = true THEN 'Home Charging'
                    WHEN network_vendor IS NOT NULL THEN network_vendor
                    WHEN charger_type IN ('ac', 'ac_l2') THEN 'Other AC'
                    ELSE NULL
                END AS network_vendor,
                COUNT(*) AS session_count,
                SUM(COALESCE(kwh_added, energy_added_wh / 1000.0)) AS energy_kwh,
                SUM(cost_usd) AS cost_usd,
                COUNT(*) FILTER (WHERE is_free_session) AS free_sessions
         FROM riviamigo.charge_sessions
         WHERE vehicle_id=$1 AND started_at>=$2 AND started_at<=$3
           AND (
               is_home = true
               OR network_vendor IS NOT NULL
               OR charger_type IN ('ac', 'ac_l2')
           )
         GROUP BY 1
         ORDER BY energy_kwh DESC NULLS LAST",
    )
    .bind(vehicle_id)
    .bind(from)
    .bind(to)
    .fetch_all(&state.pool)
    .await
    .inspect_err(|error| {
        tracing::error!(vehicle_id = %vehicle_id, error = %error, "charging network breakdown query failed");
    })
    .unwrap_or_default();

    let total_kwh = agg.total_kwh.unwrap_or(0.0);
    let total_energy_used_kwh = agg.total_energy_used_kwh.unwrap_or(0.0);
    // Cycles count energy into the battery, not charging losses.
    let battery_kwh = agg.battery_kwh.unwrap_or(0.0);
    let charging_cycles = capacity_kwh.and_then(|cap| {
        if cap > 0.0 {
            Some((battery_kwh / cap).floor())
        } else {
            None
        }
    });
    if let (Some(cycles), Some(cap)) = (charging_cycles, capacity_kwh) {
        if cycles >= 500.0 {
            // Per summary read, so a data anomaly stays at debug rather than warn.
            tracing::debug!(
                vehicle_id = %vehicle_id,
                battery_kwh,
                capacity_kwh = cap,
                charging_cycles = cycles,
                "charging summary cycles unusually high"
            );
        }
    }
    // Only sessions where Rivian reported both what was delivered and what
    // went into the battery; without any, there is no efficiency to show.
    let charging_efficiency_pct = crate::services::charge_energy::efficiency_pct(
        agg.efficiency_delivered_kwh,
        agg.efficiency_into_battery_kwh,
    );

    Ok(Json(serde_json::json!({
        "total_kwh":       total_kwh,
        "total_energy_kwh": total_kwh,
        "total_cost_usd":  if agg.session_count == 0 { Some(0.0) } else { agg.total_cost_usd },
        "session_count":   agg.session_count,
        "home_kwh":        agg.home_kwh,
        "away_kwh":        agg.away_kwh,
        "unknown_location_kwh": agg.unknown_location_kwh,
        "by_type": {
            "ac_kwh":   agg.ac_kwh,
            "ac_l2_kwh": agg.ac_l2_kwh,
            "dc_kwh":   agg.dc_kwh,
        },
        "charging_cycles": charging_cycles,
        "charging_efficiency_pct": charging_efficiency_pct,
        "total_energy_used_kwh": total_energy_used_kwh,
        "total_delivered_kwh": agg.total_delivered_kwh,
        "delivered_session_count": agg.delivered_session_count,
        "total_into_battery_kwh": agg.total_into_battery_kwh,
        "into_battery_session_count": agg.into_battery_session_count,
        "estimated_into_battery_kwh": agg.estimated_into_battery_kwh,
        "max_charge_limit_pct": agg.max_charge_limit_pct,
        "max_charge_rate_kw": agg.max_charge_rate_kw,
        "typed_session_count": agg.typed_session_count,
        "known_cost_session_count": agg.known_cost_session_count,
        "unknown_cost_session_count": agg.unknown_cost_session_count,
        "free_session_count": agg.free_session_count,
        "total_range_added_km": agg.total_range_added_km,
        "rivian_paid_total_usd": agg.rivian_paid_total_usd,
        "network_breakdown": network_breakdown.iter().map(|r| serde_json::json!({
            "network_vendor": r.network_vendor,
            "session_count":  r.session_count,
            "energy_kwh":     r.energy_kwh,
            "cost_usd":       r.cost_usd,
            "free_sessions":  r.free_sessions,
        })).collect::<Vec<_>>(),
        "weekly": weekly.iter().map(|r| serde_json::json!({
            "week_start": r.week_start,
            "kwh":        r.kwh,
            "energy_kwh": r.kwh,
            "cost_usd":   r.cost_usd,
            "sessions":   r.sessions,
        })).collect::<Vec<_>>(),
    })))
}

#[cfg(test)]
mod tests {
    use super::{build_charge_chart_series, normalize_capacity_kwh, ChartSeriesSessionSourceRow};
    use axum::body::Body;
    use chrono::{TimeZone, Utc};
    use http::{Request, StatusCode};
    use tower::ServiceExt;
    use uuid::Uuid;

    #[test]
    fn normalizes_capacity_values_in_kwh_and_wh() {
        assert_eq!(normalize_capacity_kwh(135.0), Some(135.0));
        assert_eq!(normalize_capacity_kwh(135_000.0), Some(135.0));
    }

    #[test]
    fn rejects_unrealistic_capacity_values() {
        assert_eq!(normalize_capacity_kwh(0.13), None);
        assert_eq!(normalize_capacity_kwh(600.0), None);
        assert_eq!(normalize_capacity_kwh(-50.0), None);
    }

    // ── Integration tests (require DATABASE_URL) ──────────────────────────────
    // Run with: cargo test -- --ignored

    async fn make_app() -> axum::Router {
        use crate::middleware::auth::{AppState, JwtKeys};
        use std::sync::Arc;

        let database_url =
            std::env::var("DATABASE_URL").expect("DATABASE_URL must be set for integration tests");
        let redis_url = std::env::var("REDIS_URL").unwrap_or_else(|_| "redis://127.0.0.1/".into());

        let pool = crate::db::pool::create_pool(&database_url)
            .await
            .expect("create_pool");
        let redis = redis::Client::open(redis_url).expect("redis client");

        let keys = crate::keys::generate_keys().expect("generate test keys");
        let jwt_keys =
            Arc::new(JwtKeys::new(&keys.jwt_private_pem, &keys.jwt_public_pem).expect("jwt keys"));

        let config = crate::config::Config {
            database_url: database_url.clone(),
            redis_url: "redis://127.0.0.1/".into(),
            jwt_secret: None,
            jwt_public_key: None,
            age_encryption_key: None,
            port: 3001,
            allowed_origins: vec!["http://localhost:3000".into()],
            s3_endpoint: None,
            s3_access_key: None,
            s3_secret_key: None,
            backup_artifact_dir: std::env::temp_dir()
                .join("riviamigo-route-test-backups")
                .to_string_lossy()
                .into_owned(),
            vehicle_image_cache_dir: std::env::temp_dir()
                .join("riviamigo-route-test-image-cache")
                .to_string_lossy()
                .into_owned(),
            backup_driver: "pg_dump".into(),
            backup_poll_interval_seconds: 60,
            restore_agent_url: "http://127.0.0.1:3002".into(),
            restore_agent_key_file: "/backups/.restore-agent-key".into(),
            recovery: crate::config::RecoveryConfig::default(),
            origin_bind: crate::config::OriginBindConfig::default(),
            security: Default::default(),
            rivian_ws_reconnect_initial_seconds: 10,
            rivian_ws_reconnect_max_seconds: 900,
            rivian_raw_event_retention_days: 7,
            rivian_persist_raw_events: true,
            rivian_suppress_duplicate_telemetry: true,
            riviamigo_env: None,
            cookie_insecure: None,
            allow_insecure_lan_http_auth: false,
            rate_limit: crate::config::RateLimitConfig::default(),
        };

        let state = AppState {
            pool,
            redis,
            jwt_keys,
            age_key: "AGE-SECRET-KEY-1QQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQ"
                .to_string(),
            config,
            nominatim_cache: std::sync::Arc::new(tokio::sync::RwLock::new(
                std::collections::HashMap::new(),
            )),
            supervisor: crate::ingestion::supervisor::SupervisorHandle::noop(),
            resources: Default::default(),
        };

        crate::routes::build_router(state)
    }

    async fn get_unauthenticated(app: axum::Router, uri: &str) -> http::StatusCode {
        let req = Request::builder()
            .method("GET")
            .uri(uri)
            .body(Body::empty())
            .unwrap();
        app.oneshot(req).await.unwrap().status()
    }

    #[tokio::test]
    #[ignore = "requires DATABASE_URL"]
    async fn list_sessions_requires_auth() {
        let app = make_app().await;
        let status = get_unauthenticated(app, "/v1/charging/sessions").await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    #[ignore = "requires DATABASE_URL"]
    async fn session_detail_requires_auth() {
        let app = make_app().await;
        let status = get_unauthenticated(
            app,
            &format!("/v1/charging/sessions/{}", uuid::Uuid::new_v4()),
        )
        .await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    #[ignore = "requires DATABASE_URL"]
    async fn charging_summary_requires_auth() {
        let app = make_app().await;
        let status = get_unauthenticated(app, "/v1/charging/summary").await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    #[ignore = "requires DATABASE_URL"]
    async fn charging_chart_series_requires_auth() {
        let app = make_app().await;
        let status = get_unauthenticated(app, "/v1/charging/chart-series").await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    #[ignore = "requires DATABASE_URL"]
    async fn session_detail_invalid_uuid() {
        // Without auth header, 401 takes precedence over UUID parse error.
        // This documents the auth-first ordering in the middleware stack.
        let app = make_app().await;
        let status = get_unauthenticated(app, "/v1/charging/sessions/not-a-uuid").await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn chart_series_rolls_up_multiple_sessions_under_one_local_day() {
        let first = Uuid::new_v4();
        let second = Uuid::new_v4();
        let (daily, sessions) = build_charge_chart_series(vec![
            ChartSeriesSessionSourceRow {
                session_id: first,
                started_at: Utc.with_ymd_and_hms(2026, 6, 20, 18, 0, 0).unwrap(),
                session_day_local: Some("2026-06-20".into()),
                energy_kwh: Some(18.5),
                cost_usd: Some(2.25),
                session_fee_usd: None,
                location_name: Some("Home".into()),
                charger_type: Some("ac".into()),
                network_vendor: None,
                peak_power_kw: Some(11.2),
                is_home: None,
                delivered_kwh: None,
                into_battery_kwh: None,
                thermal_kwh: None,
            },
            ChartSeriesSessionSourceRow {
                session_id: second,
                started_at: Utc.with_ymd_and_hms(2026, 6, 20, 22, 30, 0).unwrap(),
                session_day_local: Some("2026-06-20".into()),
                energy_kwh: Some(24.0),
                cost_usd: Some(6.50),
                session_fee_usd: None,
                location_name: Some("Office".into()),
                charger_type: Some("dc".into()),
                network_vendor: None,
                peak_power_kw: Some(105.0),
                is_home: None,
                delivered_kwh: None,
                into_battery_kwh: None,
                thermal_kwh: None,
            },
        ]);

        assert_eq!(daily.len(), 1);
        assert_eq!(daily[0].day_local, "2026-06-20");
        assert!((daily[0].total_energy_kwh - 42.5).abs() < f64::EPSILON);
        assert_eq!(daily[0].session_count, 2);
        assert_eq!(sessions.len(), 2);
        assert_eq!(sessions[0].session_id, first);
        assert_eq!(sessions[1].session_id, second);
        assert_eq!(sessions[0].cost_usd, Some(2.25));
        assert_eq!(sessions[1].cost_usd, Some(6.50));
        // Neither is marked as home, so the first is away AC despite its name.
        assert_eq!(daily[0].home_cost_usd, 0.0);
        assert_eq!(daily[0].away_ac_cost_usd, 2.25);
        assert_eq!(daily[0].dc_cost_usd, 6.50);
        assert_eq!(daily[0].unknown_cost_usd, 0.0);
    }

    #[test]
    fn a_session_belongs_to_one_cost_group() {
        use crate::routes::charging::ChargeCostGroup::{self, *};
        assert_eq!(ChargeCostGroup::of(Some(true), Some("DC")), Home);
        assert_eq!(ChargeCostGroup::of(Some(false), Some("DC")), Dc);
        assert_eq!(ChargeCostGroup::of(None, Some("AC")), AwayAc);
        assert_eq!(ChargeCostGroup::of(None, None), Unknown);
    }

    #[test]
    fn chart_series_uses_local_charge_day_for_day_boundaries() {
        let session = Uuid::new_v4();
        let (daily, sessions) = build_charge_chart_series(vec![ChartSeriesSessionSourceRow {
            session_id: session,
            started_at: Utc.with_ymd_and_hms(2026, 6, 21, 6, 0, 0).unwrap(),
            session_day_local: Some("2026-06-20".into()),
            energy_kwh: Some(12.0),
            cost_usd: None,
            session_fee_usd: None,
            location_name: Some("Road Trip".into()),
            charger_type: None,
            network_vendor: Some("tesla".into()),
            peak_power_kw: Some(148.0),
            is_home: None,
            delivered_kwh: None,
            into_battery_kwh: None,
            thermal_kwh: None,
        }]);

        assert_eq!(daily[0].day_local, "2026-06-20");
        assert_eq!(sessions[0].day_local, "2026-06-20");
        assert_eq!(sessions[0].charger_type.as_deref(), Some("DC"));
    }

    #[test]
    fn chart_series_includes_more_than_two_hundred_sessions_without_pagination() {
        let rows = (0..205)
            .map(|index| ChartSeriesSessionSourceRow {
                session_id: Uuid::new_v4(),
                started_at: Utc
                    .with_ymd_and_hms(2026, 6, 1 + (index / 10) as u32, (index % 24) as u32, 0, 0)
                    .unwrap(),
                session_day_local: Some(format!("2026-06-{:02}", 1 + (index / 10))),
                energy_kwh: Some(1.0),
                cost_usd: None,
                session_fee_usd: None,
                location_name: None,
                charger_type: Some("ac".into()),
                network_vendor: None,
                peak_power_kw: Some(9.6),
                is_home: None,
                delivered_kwh: None,
                into_battery_kwh: None,
                thermal_kwh: None,
            })
            .collect::<Vec<_>>();

        let (daily, sessions) = build_charge_chart_series(rows);

        assert_eq!(sessions.len(), 205);
        assert_eq!(daily.iter().map(|day| day.session_count).sum::<i64>(), 205);
    }
}

fn is_dc_charger(charger_type: Option<&str>) -> bool {
    matches!(
        charger_type.map(str::to_ascii_lowercase).as_deref(),
        Some("dc" | "dcfc")
    )
}

/// One session's charge curve for the session chart: one point a minute.
/// Unknown charger types get the AC power cap, which only removes impossible
/// values; see [`charge_curve`] for how each point's power is chosen.
async fn load_curve(
    pool: &sqlx::PgPool,
    vehicle_id: Uuid,
    session_id: Uuid,
    started_at: DateTime<Utc>,
    ended_at: Option<DateTime<Utc>>,
    charger_type: Option<&str>,
    soc_bounds: Option<(f64, f64)>,
) -> Result<Vec<serde_json::Value>, AppError> {
    let points = charge_curve::load_charge_curve(
        pool,
        vehicle_id,
        session_id,
        started_at,
        ended_at,
        is_dc_charger(charger_type),
        soc_bounds,
        SESSION_CURVE_BUCKET_SECONDS,
    )
    .await?;
    Ok(points
        .iter()
        .map(|point| {
            serde_json::json!({
                "minutes_elapsed": point.minutes_elapsed,
                "charge_rate_kw": point.charge_rate_kw,
                "soc": point.soc,
                "sample_source": point.sample_source,
                "power_method": point.power_method,
                "soc_method": point.soc_method,
            })
        })
        .collect())
}

/// The session chart plots one point a minute.
const SESSION_CURVE_BUCKET_SECONDS: i64 = 60;
/// Curve analysis plots DC power against battery level, where a minute can
/// cover several percent, so it samples every 20 seconds.
const ANALYSIS_CURVE_BUCKET_SECONDS: i64 = 20;

#[allow(clippy::too_many_arguments)]
async fn load_curve_analysis_samples(
    pool: &sqlx::PgPool,
    vehicle_id: Uuid,
    session_id: Uuid,
    started_at: DateTime<Utc>,
    ended_at: Option<DateTime<Utc>>,
    charger_type: Option<String>,
    soc_start: Option<f64>,
    soc_end: Option<f64>,
) -> Result<Vec<CurveSampleRow>, AppError> {
    let Some(ended_at) = ended_at else {
        return Ok(vec![]);
    };
    let points = charge_curve::load_charge_curve(
        pool,
        vehicle_id,
        session_id,
        started_at,
        Some(ended_at),
        is_dc_charger(charger_type.as_deref()),
        soc_start.zip(soc_end),
        ANALYSIS_CURVE_BUCKET_SECONDS,
    )
    .await?;
    Ok(points
        .into_iter()
        .map(|point| CurveSampleRow {
            session_id,
            minutes_elapsed: point.minutes_elapsed,
            charge_rate_kw: point.charge_rate_kw,
            soc: point.soc,
            sample_source: point.sample_source.to_string(),
            charger_type: charger_type.clone(),
            power_method: point.power_method,
            soc_method: point.soc_method,
        })
        .collect())
}
