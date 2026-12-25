use axum::{extract::State, http::HeaderMap, routing::get, Json, Router};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    db::users::require_super_user,
    errors::AppError,
    middleware::auth::{AppState, AuthUser},
    services::authentication_settings::{
        self, AuthenticationSettingsResponse, AuthenticationSettingsUpdate,
    },
    services::{app_settings, security_audit::SecurityAuditEvent},
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/settings/timezone", get(get_timezone).put(update_timezone))
        .route(
            "/settings/sidebar-order",
            get(get_sidebar_order)
                .put(update_sidebar_order)
                .delete(reset_sidebar_order),
        )
        .route(
            "/settings/update-check",
            get(get_update_check_settings).put(update_update_check_settings),
        )
        .route(
            "/settings/authentication",
            get(get_authentication).put(update_authentication),
        )
        .route(
            "/settings/authentication/test",
            axum::routing::post(test_authentication),
        )
        .route("/admin/security/status", get(get_security_status))
}

async fn get_authentication(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<AuthenticationSettingsResponse>, AppError> {
    require_super_user(&state.pool, auth.user_id).await?;
    Ok(Json(
        authentication_settings::load(&state.pool, &state.age_key).await?,
    ))
}

async fn update_authentication(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<AuthenticationSettingsUpdate>,
) -> Result<Json<AuthenticationSettingsResponse>, AppError> {
    require_super_user(&state.pool, auth.user_id).await?;
    Ok(Json(
        authentication_settings::update(&state.pool, &state.age_key, auth.user_id, body).await?,
    ))
}

async fn test_authentication(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<serde_json::Value>, AppError> {
    require_super_user(&state.pool, auth.user_id).await?;
    let visible = authentication_settings::load(&state.pool, &state.age_key).await?;
    authentication_settings::validate_effective(&visible)?;
    let effective = authentication_settings::load_effective(&state.pool, &state.age_key).await?;
    let mut provider_settings = effective.clone();
    // Test-before-enable is intentional so the administrator can validate the
    // provider and recovery path without exposing SSO on the login page.
    provider_settings.oidc_enabled = true;
    crate::services::oidc::test_provider(&provider_settings).await?;
    authentication_settings::record_validation(&state.pool, &effective, &state.age_key).await?;
    tracing::debug!(user_id = %auth.user_id, "authentication provider validated");
    Ok(Json(
        serde_json::json!({ "valid": true, "discovery": "validated", "message": "OIDC provider discovery and JWKS retrieval succeeded." }),
    ))
}

#[derive(Debug, Serialize)]
struct TimezoneResponse {
    timezone: String,
}

#[derive(Debug, Deserialize)]
struct UpdateTimezoneBody {
    timezone: String,
}

/// `page_order` is null while the sidebar uses the app default.
#[derive(Debug, Serialize)]
struct SidebarOrderResponse {
    page_order: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdateSidebarOrderBody {
    page_order: Vec<String>,
}

const SIDEBAR_ORDER_MAX_PAGES: usize = 32;
const SIDEBAR_PAGE_KEY_MAX_LEN: usize = 40;

/// Checks the shape of a page order, not the names in it: which pages exist is
/// the web app's knowledge, and it skips the ones it does not know. A dot marks
/// a subpage (`battery.phantom-drain`), which moves with its parent only.
fn validate_page_order(page_order: &[String]) -> Result<(), AppError> {
    let invalid = |message: &str| Err(AppError::Validation(message.into()));
    if page_order.is_empty() || page_order.len() > SIDEBAR_ORDER_MAX_PAGES {
        return invalid("page_order must list between 1 and 32 pages");
    }
    let mut seen = std::collections::HashSet::new();
    for key in page_order {
        let well_formed = !key.is_empty()
            && key.len() <= SIDEBAR_PAGE_KEY_MAX_LEN
            && key
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-');
        if !well_formed {
            return invalid("page_order entries must be page keys; subpages cannot be listed");
        }
        if !seen.insert(key.as_str()) {
            return invalid("page_order must not list a page twice");
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum UpdateCheckFrequency {
    Hourly,
    Daily,
    Weekly,
    Monthly,
}

impl UpdateCheckFrequency {
    fn as_str(self) -> &'static str {
        match self {
            Self::Hourly => "hourly",
            Self::Daily => "daily",
            Self::Weekly => "weekly",
            Self::Monthly => "monthly",
        }
    }

    fn parse(value: &str) -> Result<Self, AppError> {
        match value {
            "hourly" => Ok(Self::Hourly),
            "daily" => Ok(Self::Daily),
            "weekly" => Ok(Self::Weekly),
            "monthly" => Ok(Self::Monthly),
            _ => Err(AppError::Internal(anyhow::anyhow!(
                "unknown update check frequency in database"
            ))),
        }
    }
}

#[derive(Debug, Serialize)]
struct UpdateCheckSettingsResponse {
    enabled: bool,
    frequency: UpdateCheckFrequency,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdateCheckSettingsBody {
    enabled: bool,
    frequency: UpdateCheckFrequency,
}

#[derive(Debug, Serialize)]
struct SecurityStatusResponse {
    cryptographic_key_source: &'static str,
    database_key_shared_fate: bool,
    setup_proof_available: bool,
    security_event_retention_days: i32,
}

async fn get_timezone(
    State(state): State<AppState>,
    _auth: AuthUser,
) -> Result<Json<TimezoneResponse>, AppError> {
    Ok(Json(TimezoneResponse {
        timezone: app_settings::load_app_timezone_name(&state.pool).await?,
    }))
}

/// Every signed-in user reads the order: their sidebar is drawn from it.
async fn get_sidebar_order(
    State(state): State<AppState>,
    _auth: AuthUser,
) -> Result<Json<SidebarOrderResponse>, AppError> {
    let page_order = sqlx::query_scalar::<_, Vec<String>>(
        "SELECT page_order FROM riviamigo.sidebar_settings WHERE id = TRUE",
    )
    .fetch_optional(&state.pool)
    .await?;
    Ok(Json(SidebarOrderResponse { page_order }))
}

async fn update_sidebar_order(
    State(state): State<AppState>,
    auth: AuthUser,
    headers: HeaderMap,
    Json(body): Json<UpdateSidebarOrderBody>,
) -> Result<Json<SidebarOrderResponse>, AppError> {
    require_admin(&state, auth.user_id).await?;
    validate_page_order(&body.page_order)?;
    let mut transaction = state.pool.begin().await?;
    sqlx::query(
        "INSERT INTO riviamigo.sidebar_settings (id, page_order, updated_by) \
         VALUES (TRUE, $1, $2) \
         ON CONFLICT (id) DO UPDATE SET page_order = EXCLUDED.page_order, \
             updated_by = EXCLUDED.updated_by, updated_at = now()",
    )
    .bind(&body.page_order)
    .bind(auth.user_id)
    .execute(&mut *transaction)
    .await?;
    SecurityAuditEvent::success("sidebar_page_order_updated", Some(auth.user_id))
        .target("sidebar_settings:page_order")
        .request_id_from_headers(&headers)
        .record_tx(&mut transaction)
        .await?;
    transaction.commit().await?;
    tracing::info!(
        user_id = %auth.user_id,
        pages = body.page_order.len(),
        "sidebar page order changed"
    );
    Ok(Json(SidebarOrderResponse {
        page_order: Some(body.page_order),
    }))
}

/// Back to the app default, by forgetting the saved order.
async fn reset_sidebar_order(
    State(state): State<AppState>,
    auth: AuthUser,
    headers: HeaderMap,
) -> Result<Json<SidebarOrderResponse>, AppError> {
    require_admin(&state, auth.user_id).await?;
    let mut transaction = state.pool.begin().await?;
    sqlx::query("DELETE FROM riviamigo.sidebar_settings WHERE id = TRUE")
        .execute(&mut *transaction)
        .await?;
    SecurityAuditEvent::success("sidebar_page_order_reset", Some(auth.user_id))
        .target("sidebar_settings:page_order")
        .request_id_from_headers(&headers)
        .record_tx(&mut transaction)
        .await?;
    transaction.commit().await?;
    tracing::info!(user_id = %auth.user_id, "sidebar page order reset to the app default");
    Ok(Json(SidebarOrderResponse { page_order: None }))
}

async fn get_update_check_settings(
    State(state): State<AppState>,
    _auth: AuthUser,
) -> Result<Json<UpdateCheckSettingsResponse>, AppError> {
    let (enabled, frequency): (bool, String) = sqlx::query_as(
        "SELECT enabled, frequency FROM riviamigo.update_check_settings WHERE id = TRUE",
    )
    .fetch_one(&state.pool)
    .await?;
    Ok(Json(UpdateCheckSettingsResponse {
        enabled,
        frequency: UpdateCheckFrequency::parse(&frequency)?,
    }))
}

async fn update_update_check_settings(
    State(state): State<AppState>,
    auth: AuthUser,
    headers: HeaderMap,
    Json(body): Json<UpdateCheckSettingsBody>,
) -> Result<Json<UpdateCheckSettingsResponse>, AppError> {
    require_admin(&state, auth.user_id).await?;
    let mut transaction = state.pool.begin().await?;
    let (enabled, frequency): (bool, String) = sqlx::query_as(
        "INSERT INTO riviamigo.update_check_settings (id, enabled, frequency, updated_by) \
         VALUES (TRUE, $1, $2, $3) \
         ON CONFLICT (id) DO UPDATE SET enabled = EXCLUDED.enabled, \
             frequency = EXCLUDED.frequency, updated_by = EXCLUDED.updated_by, updated_at = now() \
         RETURNING enabled, frequency",
    )
    .bind(body.enabled)
    .bind(body.frequency.as_str())
    .bind(auth.user_id)
    .fetch_one(&mut *transaction)
    .await?;
    SecurityAuditEvent::success("github_release_check_settings_updated", Some(auth.user_id))
        .target("system_config:github_release_check")
        .request_id_from_headers(&headers)
        .record_tx(&mut transaction)
        .await?;
    transaction.commit().await?;
    tracing::info!(
        user_id = %auth.user_id,
        enabled,
        frequency = %frequency,
        "update check settings changed"
    );
    Ok(Json(UpdateCheckSettingsResponse {
        enabled,
        frequency: UpdateCheckFrequency::parse(&frequency)?,
    }))
}

async fn update_timezone(
    State(state): State<AppState>,
    auth: AuthUser,
    headers: HeaderMap,
    Json(body): Json<UpdateTimezoneBody>,
) -> Result<Json<TimezoneResponse>, AppError> {
    require_admin(&state, auth.user_id).await?;
    let timezone = body
        .timezone
        .trim()
        .parse::<Tz>()
        .map_err(|_| AppError::Validation("timezone must be a valid IANA timezone".into()))?;
    let mut transaction = state.pool.begin().await?;
    app_settings::set_app_timezone_tx(&mut transaction, timezone).await?;
    SecurityAuditEvent::success("application_timezone_updated", Some(auth.user_id))
        .target("system_config:app_timezone")
        .request_id_from_headers(&headers)
        .record_tx(&mut transaction)
        .await?;
    transaction.commit().await?;
    tracing::info!(
        user_id = %auth.user_id,
        timezone = timezone.name(),
        "application timezone changed"
    );
    Ok(Json(TimezoneResponse {
        timezone: timezone.name().to_string(),
    }))
}

async fn get_security_status(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<SecurityStatusResponse>, AppError> {
    require_admin(&state, auth.user_id).await?;
    let cryptographic_key_source = state.config.cryptographic_key_source();
    Ok(Json(SecurityStatusResponse {
        cryptographic_key_source,
        database_key_shared_fate: cryptographic_key_source == "database",
        setup_proof_available: state.config.setup_proof_available(),
        security_event_retention_days:
            crate::services::security_audit::SECURITY_EVENT_RETENTION_DAYS,
    }))
}

async fn require_admin(state: &AppState, user_id: Uuid) -> Result<(), AppError> {
    let role = sqlx::query_scalar!("SELECT role FROM riviamigo.users WHERE id = $1", user_id)
        .fetch_optional(&state.pool)
        .await?;

    if role_can_manage_installation(role.as_deref()) {
        Ok(())
    } else {
        Err(AppError::Forbidden)
    }
}

fn role_can_manage_installation(role: Option<&str>) -> bool {
    matches!(role, Some("admin" | "super_user"))
}

#[cfg(test)]
mod sidebar_order_tests {
    use super::validate_page_order;

    fn order(keys: &[&str]) -> Vec<String> {
        keys.iter().map(|key| key.to_string()).collect()
    }

    #[test]
    fn accepts_known_and_not_yet_known_page_keys() {
        assert!(validate_page_order(&order(&["trips", "dashboard", "a-later-page"])).is_ok());
    }

    #[test]
    fn rejects_empty_oversized_repeated_and_malformed_orders() {
        for invalid in [
            order(&[]),
            order(&["trips", "trips"]),
            order(&[""]),
            order(&["Trips"]),
            order(&["battery.phantom-drain"]),
            order(&["/admin"]),
            order(&[&"a".repeat(41)]),
            (0..33).map(|index| format!("page-{index}")).collect(),
        ] {
            assert!(validate_page_order(&invalid).is_err(), "{invalid:?}");
        }
    }
}

#[cfg(test)]
mod update_check_tests {
    use super::{role_can_manage_installation, UpdateCheckFrequency};

    #[test]
    fn only_administrator_roles_can_change_installation_settings() {
        assert!(role_can_manage_installation(Some("admin")));
        assert!(role_can_manage_installation(Some("super_user")));
        assert!(!role_can_manage_installation(Some("user")));
        assert!(!role_can_manage_installation(None));
    }

    #[test]
    fn supports_only_the_persisted_update_check_frequencies() {
        assert_eq!(
            UpdateCheckFrequency::parse("hourly").unwrap(),
            UpdateCheckFrequency::Hourly
        );
        assert_eq!(
            UpdateCheckFrequency::parse("daily").unwrap(),
            UpdateCheckFrequency::Daily
        );
        assert_eq!(
            UpdateCheckFrequency::parse("weekly").unwrap(),
            UpdateCheckFrequency::Weekly
        );
        assert_eq!(
            UpdateCheckFrequency::parse("monthly").unwrap(),
            UpdateCheckFrequency::Monthly
        );
        assert!(UpdateCheckFrequency::parse("fortnightly").is_err());
    }
}
