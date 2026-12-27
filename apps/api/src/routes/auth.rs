use axum::{
    extract::State,
    http::{header::SET_COOKIE, StatusCode},
    response::{AppendHeaders, IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use redis::AsyncCommands;
use serde::{Deserialize, Serialize};
use sqlx::{Executor, Postgres, Row};
use uuid::Uuid;

use crate::{
    db::vehicles::{get_default_vehicle_id, require_vehicle_read_access},
    errors::AppError,
    middleware::auth::{issue_session_access_token, AppState, AuthUser},
    routes::users_support::hash_password,
    services::security_audit::SecurityAuditEvent,
    services::{authentication_settings, oidc},
};

mod chart_picks;
mod table_layouts;

const MIN_PASSWORD_LEN: usize = 12;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/auth/setup", get(setup))
        .route("/auth/register", post(register))
        .route(
            "/auth/account-invitations/preview",
            post(preview_account_invitation),
        )
        .route(
            "/auth/account-invitations/accept",
            post(accept_account_invitation),
        )
        .route(
            "/auth/account-invitations/oidc/start",
            post(oidc_invitation_start),
        )
        .route("/auth/login", post(login))
        .route("/auth/bootstrap", post(bootstrap))
        .route("/auth/refresh", post(refresh))
        .route("/auth/logout", post(logout))
        .route("/auth/config", get(auth_config))
        .route("/auth/oidc/start", post(oidc_start))
        .route("/auth/oidc/callback", get(oidc_callback))
}

pub fn metadata_router() -> Router<AppState> {
    Router::new()
        .route("/auth/me", axum::routing::get(me))
        .route(
            "/auth/preferences",
            axum::routing::get(get_preferences).put(update_preferences),
        )
        .route("/auth/identities", axum::routing::get(identities))
        .route(
            "/auth/preferences/map-style",
            axum::routing::put(update_map_style),
        )
        .route(
            "/auth/preferences/ownership",
            axum::routing::put(update_ownership_preference),
        )
        .route(
            "/auth/preferences/overview-view",
            axum::routing::put(update_overview_view),
        )
        .route(
            "/auth/preferences/overview-map-expanded",
            axum::routing::put(update_overview_map_expanded),
        )
        .route(
            "/auth/preferences/trips-view",
            axum::routing::put(update_trips_view),
        )
        .route(
            "/auth/preferences/overview-vehicle-style",
            axum::routing::put(update_overview_vehicle_style),
        )
        .route(
            "/auth/preferences/dismissed-notices",
            axum::routing::put(update_dismissed_notice),
        )
        .route(
            "/auth/preferences/table-layouts",
            axum::routing::put(table_layouts::update_table_layout),
        )
        .route(
            "/auth/preferences/chart-picks",
            axum::routing::put(chart_picks::update_chart_pick),
        )
        .route(
            "/auth/preferences/chart-favorites",
            axum::routing::get(get_chart_favorites).put(update_chart_favorite),
        )
}

pub fn protected_router() -> Router<AppState> {
    Router::new()
        .route("/auth/password", post(change_password))
        .route("/auth/password/oidc/start", post(oidc_password_start))
        .route("/auth/oidc/link/start", post(oidc_link_start))
        .route("/auth/oidc/unlink", post(oidc_unlink))
}

#[derive(Deserialize)]
struct RegisterBody {
    email: String,
    password: String,
    setup_token: Option<String>,
}

#[derive(Deserialize)]
struct LoginBody {
    email: String,
    password: String,
}

#[derive(Deserialize)]
struct InvitationTokenBody {
    token: String,
}

#[derive(Deserialize)]
struct OidcInvitationStartBody {
    token: String,
}

#[derive(Deserialize)]
struct AcceptAccountInvitationBody {
    token: String,
    password: String,
}

#[derive(Deserialize)]
struct ChangePasswordBody {
    current_password: String,
    new_password: String,
}

#[derive(Deserialize)]
struct SetPasswordWithOidcBody {
    new_password: String,
}

#[derive(Serialize)]
struct AccessTokenResponse {
    access_token: String,
    expires_in: u64,
    default_vehicle_id: Option<Uuid>,
}

#[derive(Serialize)]
struct SetupResponse {
    setup_required: bool,
    setup_proof_required: bool,
    setup_proof_available: bool,
    /// True when refresh cookies carry `Secure`. Browsers drop those cookies
    /// on plain-HTTP origins, so the login page uses this to explain why a
    /// session would end when its 15-minute access token expires.
    secure_session_cookies: bool,
}

async fn setup(State(state): State<AppState>) -> Result<Json<SetupResponse>, AppError> {
    let has_users: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM riviamigo.users)")
        .fetch_one(&state.pool)
        .await?;
    let setup_required = !has_users;
    Ok(Json(SetupResponse {
        setup_required,
        setup_proof_required: setup_required && state.config.is_production(),
        setup_proof_available: state.config.setup_proof_available(),
        secure_session_cookies: !state.config.allows_insecure_refresh_cookies(),
    }))
}

#[derive(Deserialize)]
struct OidcStartBody {
    return_to: Option<String>,
}
async fn auth_config(State(state): State<AppState>) -> Result<Json<serde_json::Value>, AppError> {
    let s = authentication_settings::load_effective(&state.pool, &state.age_key).await?;
    let oidc_ready = s.oidc_enabled && oidc::provider_configuration_ready(&s);
    Ok(Json(
        serde_json::json!({"oidc_enabled":oidc_ready,"password_login_enabled":s.password_login_enabled,"oidc_ready":oidc_ready,"oidc_auto_login":s.oidc_auto_login,"button_label":s.button_label}),
    ))
}
async fn oidc_start(
    State(state): State<AppState>,
    Json(body): Json<OidcStartBody>,
) -> Result<Response, AppError> {
    // First-owner setup is deliberately local-only. OIDC auto-provisioning
    // must not create an unreviewed account before an installation owner
    // exists to configure and recover authentication.
    let has_super_user: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM riviamigo.users WHERE role='super_user' AND NOT is_disabled)",
    )
    .fetch_one(&state.pool)
    .await?;
    if !oidc_public_start_available(has_super_user) {
        return Err(AppError::NotFound);
    }
    begin_oidc(
        &state,
        oidc::validate_return_to(body.return_to.as_deref())?,
        None,
        None,
        None,
    )
    .await
}

fn oidc_public_start_available(has_super_user: bool) -> bool {
    has_super_user
}

async fn oidc_invitation_start(
    State(state): State<AppState>,
    Json(body): Json<OidcInvitationStartBody>,
) -> Result<Response, AppError> {
    let settings = authentication_settings::load_effective(&state.pool, &state.age_key).await?;
    if !(settings.oidc_enabled && oidc::provider_configuration_ready(&settings)) {
        return Err(AppError::NotFound);
    }
    let token_hash = sha2_hash(body.token.trim());
    let row = sqlx::query(
        "SELECT id, auth_methods, expires_at, accepted_at, revoked_at
         FROM riviamigo.account_invitations WHERE token_hash=$1",
    )
    .bind(token_hash)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    validate_account_invitation(&row)?;
    let methods: String = row.get("auth_methods");
    if methods == "password" {
        return Err(AppError::Validation("invitation does not allow SSO".into()));
    }
    begin_oidc(&state, "/".into(), None, None, Some(row.get("id"))).await
}
async fn begin_oidc(
    state: &AppState,
    return_to: String,
    link_user: Option<Uuid>,
    pending_password_hash: Option<String>,
    invitation_id: Option<Uuid>,
) -> Result<Response, AppError> {
    tracing::debug!(
        target = "auth.oidc",
        stage = "start",
        link = link_user.is_some(),
        user_id = link_user.as_ref().map(tracing::field::display),
        invitation_id = invitation_id.as_ref().map(tracing::field::display),
        "OIDC flow started"
    );
    let s = authentication_settings::load_effective(&state.pool, &state.age_key).await?;
    if !s.oidc_enabled && link_user.is_none() {
        return Err(AppError::NotFound);
    };
    let mut provider_settings = s.clone();
    // Linking is intentionally available before globally enabling SSO, so an
    // administrator can prove their recovery path first.
    provider_settings.oidc_enabled = true;
    let callback =
        authentication_settings::oidc_callback_url(provider_settings.public_base_url.as_deref())?;
    let metadata = oidc::discover(&provider_settings).await?;
    let browser_cookie = oidc::random_token();
    let tx = oidc::Transaction {
        state: oidc::random_token(),
        browser_binding: oidc::browser_binding(&browser_cookie),
        nonce: oidc::random_token(),
        verifier: oidc::random_token(),
        return_to,
        user_id: link_user,
        link: link_user.is_some(),
        pending_password_hash,
        invitation_id,
    };
    let mut c = state.redis.get_multiplexed_async_connection().await?;
    c.set_ex::<_, _, ()>(
        format!("riviamigo:oidc:tx:{}", tx.state),
        serde_json::to_string(&tx).map_err(|e| AppError::Internal(e.into()))?,
        600,
    )
    .await?;
    let u = oidc::authorization_url(&metadata, &provider_settings, &tx, &callback)?;
    tracing::debug!(
        target = "auth.oidc",
        stage = "authorization_prepared",
        link = tx.link,
        "OIDC authorization prepared"
    );
    Ok((
        [(
            SET_COOKIE,
            oidc_state_cookie(
                &browser_cookie,
                600,
                state.config.allows_insecure_refresh_cookies(),
            ),
        )],
        Json(serde_json::json!({"authorization_url":u.to_string()})),
    )
        .into_response())
}
#[derive(Deserialize)]
struct OidcCallback {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
}
async fn oidc_callback(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    axum::extract::Query(q): axum::extract::Query<OidcCallback>,
) -> Result<Response, AppError> {
    let Some(st) = q.state else {
        tracing::debug!(
            target = "auth.oidc",
            stage = "callback_input",
            reason = "state_missing",
            "OIDC callback rejected"
        );
        return Ok(oidc_callback_error_response(
            false,
            "oidc_expired",
            state.config.allows_insecure_refresh_cookies(),
        ));
    };
    let cs = headers
        .get("cookie")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| {
            v.split(';')
                .find_map(|p| p.trim().strip_prefix("oidc_state="))
                .map(str::to_owned)
        });
    let mut c = state.redis.get_multiplexed_async_connection().await?;
    let raw: Option<String> = c.get_del(format!("riviamigo:oidc:tx:{st}")).await?;
    let Some(raw) = raw else {
        tracing::warn!(
            target = "auth.oidc",
            stage = "transaction_load",
            reason = "transaction_missing",
            "OIDC callback rejected"
        );
        return Ok(oidc_callback_error_response(
            false,
            "oidc_expired",
            state.config.allows_insecure_refresh_cookies(),
        ));
    };
    let tx: oidc::Transaction = match serde_json::from_str(&raw) {
        Ok(tx) => tx,
        Err(_) => {
            tracing::warn!(
                target = "auth.oidc",
                stage = "transaction_load",
                reason = "transaction_invalid",
                "OIDC callback rejected"
            );
            return Ok(oidc_callback_error_response(
                false,
                "oidc_expired",
                state.config.allows_insecure_refresh_cookies(),
            ));
        }
    };
    if cs.as_deref().map(oidc::browser_binding).as_deref() != Some(tx.browser_binding.as_str()) {
        tracing::warn!(
            target = "auth.oidc",
            stage = "callback_binding",
            reason = "browser_binding_mismatch",
            "OIDC callback rejected"
        );
        return Ok(oidc_callback_error_response(
            tx.link,
            "oidc_failed",
            state.config.allows_insecure_refresh_cookies(),
        ));
    }
    if q.error.is_some() {
        tracing::debug!(
            target = "auth.oidc",
            stage = "provider_response",
            reason = "provider_denied",
            "OIDC provider denied callback"
        );
        return Ok(oidc_callback_error_response(
            tx.link,
            "oidc_denied",
            state.config.allows_insecure_refresh_cookies(),
        ));
    }
    let completion: Result<Response, AppError> = async {
        let settings = authentication_settings::load_effective(&state.pool, &state.age_key)
            .await
            .inspect_err(|error| log_callback_failure("settings_load", "load_failed", error))?;
        let code = q.code.ok_or_else(|| {
            tracing::debug!(
                target = "auth.oidc",
                stage = "callback_input",
                reason = "code_missing",
                "OIDC callback rejected"
            );
            AppError::Unauthorized
        })?;
        let mut provider_settings = settings.clone();
        if tx.link {
            provider_settings.oidc_enabled = true;
        }
        let identity = oidc::exchange_and_verify(&provider_settings, &tx, &code)
            .await
            .inspect_err(|error| {
                tracing::warn!(
                    target = "auth.oidc",
                    stage = "exchange_verify",
                    reason = "exchange_or_verify_failed",
                    error = %error,
                    "OIDC callback failed"
                );
            })?;
        tracing::debug!(
            target = "auth.oidc",
            stage = "exchange_verify",
            reason = "verified",
            "OIDC identity verified"
        );
        if !oidc::claim_matches(
            &identity,
            settings.required_claim_name.as_deref(),
            settings.required_claim_value.as_deref(),
        ) {
            tracing::debug!(
                target = "auth.oidc",
                stage = "required_claim",
                reason = "claim_mismatch",
                "OIDC callback rejected"
            );
            return Err(AppError::Forbidden);
        }
        let user_id = if let Some(invitation_id) = tx.invitation_id {
            accept_oidc_invitation(&state.pool, invitation_id, &identity).await
        } else {
            resolve_oidc_identity(&state.pool, &settings, &tx, &identity).await
        }
        .inspect_err(|error| {
            if !matches!(
                error,
                AppError::Forbidden | AppError::Unauthorized | AppError::Conflict(_)
            ) {
                log_callback_failure("identity_resolution", "resolution_failed", error);
            }
        })?;
        tracing::debug!(
            target = "auth.oidc",
            stage = "identity_resolution",
            reason = "resolved",
            "OIDC identity resolved"
        );
        let disabled: bool =
            sqlx::query_scalar("SELECT is_disabled FROM riviamigo.users WHERE id=$1")
                .bind(user_id)
                .fetch_optional(&state.pool)
                .await
                .inspect_err(|error| {
                    tracing::error!(
                        target = "auth.oidc",
                        stage = "account_status",
                        reason = "lookup_failed",
                        error = %error,
                        "OIDC callback failed"
                    );
                })?
                .unwrap_or(true);
        if disabled {
            tracing::debug!(
                target = "auth.oidc",
                stage = "account_status",
                reason = "account_disabled",
                "OIDC callback rejected"
            );
            return Err(AppError::Forbidden);
        }
        if let Some(password_hash) = tx.pending_password_hash.as_deref() {
            set_initial_password_after_oidc(&state.pool, user_id, password_hash, &headers)
                .await
                .inspect_err(|error| {
                    log_callback_failure("password_setup", "setup_failed", error)
                })?;
        }
        let refresh = issue_refresh_token(&state.pool, user_id)
            .await
            .inspect_err(|error| log_callback_failure("refresh_issue", "issue_failed", error))?;
        tracing::debug!(
            target = "auth.oidc",
            stage = "refresh_issue",
            reason = "issued",
            "OIDC refresh session issued"
        );
        if tx.pending_password_hash.is_none() {
            SecurityAuditEvent::success(
                if tx.link {
                    "oidc_identity_linked"
                } else {
                    "oidc_login"
                },
                Some(user_id),
            )
            .target("oidc")
            .record(&state.pool)
            .await
            .inspect_err(|error| log_callback_failure("success_audit", "record_failed", error))?;
        }
        tracing::info!(
            target = "auth.oidc",
            stage = "success",
            reason = "callback_complete",
            user_id = %user_id,
            link = tx.link,
            "OIDC callback completed"
        );
        let destination = if tx.pending_password_hash.is_some() {
            "/settings?section=account&password=set"
        } else if tx.link {
            "/settings?section=account&oidc=linked"
        } else {
            &tx.return_to
        };
        Ok(oidc_callback_success_response(
            &refresh,
            destination,
            state.config.allows_insecure_refresh_cookies(),
        ))
    }
    .await;
    match completion {
        Ok(response) => Ok(response),
        Err(_) => {
            if let Err(error) = SecurityAuditEvent::failure("oidc_callback_failed", tx.user_id)
                .target("oidc")
                .record(&state.pool)
                .await
            {
                tracing::error!(
                    target = "auth.oidc",
                    stage = "failure_audit",
                    reason = "record_failed",
                    error = %error,
                    "OIDC callback audit record failed"
                );
            }
            Ok(oidc_callback_error_response(
                tx.link,
                "oidc_failed",
                state.config.allows_insecure_refresh_cookies(),
            ))
        }
    }
}

/// Logs one failed OIDC callback stage. Server faults are errors because an
/// operator has to act on them; every other stage failure is a user-caused or
/// policy rejection and stays at debug.
fn log_callback_failure(stage: &'static str, reason: &'static str, error: &AppError) {
    match error {
        AppError::Database(_) | AppError::Io(_) | AppError::Redis(_) | AppError::Internal(_) => {
            tracing::error!(
                target = "auth.oidc",
                stage,
                reason,
                error = %error,
                "OIDC callback failed"
            );
        }
        _ => {
            tracing::debug!(
                target = "auth.oidc",
                stage,
                reason,
                error = %error,
                "OIDC callback rejected"
            );
        }
    }
}

fn oidc_callback_success_response(
    refresh: &str,
    destination: &str,
    allow_insecure: bool,
) -> Response {
    (
        StatusCode::SEE_OTHER,
        AppendHeaders([
            (SET_COOKIE, refresh_cookie(refresh, 2592000, allow_insecure)),
            (SET_COOKIE, oidc_state_cookie("", 0, allow_insecure)),
        ]),
        [(axum::http::header::LOCATION, destination)],
    )
        .into_response()
}

fn oidc_callback_error_response(link: bool, code: &str, allow_insecure: bool) -> Response {
    let destination = if link {
        format!("/settings?section=account&error={code}")
    } else {
        format!("/login?error={code}")
    };
    (
        StatusCode::SEE_OTHER,
        [(SET_COOKIE, oidc_state_cookie("", 0, allow_insecure))],
        [(axum::http::header::LOCATION, destination)],
    )
        .into_response()
}
async fn oidc_link_start(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<OidcStartBody>,
) -> Result<Response, AppError> {
    let methods: String = sqlx::query_scalar(
        "SELECT auth_methods FROM riviamigo.users WHERE id=$1 AND NOT is_disabled",
    )
    .bind(auth.user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    if methods == "password" {
        return Err(AppError::Forbidden);
    }
    begin_oidc(
        &state,
        oidc::validate_return_to(body.return_to.as_deref())?,
        Some(auth.user_id),
        None,
        None,
    )
    .await
}

async fn oidc_password_start(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<SetPasswordWithOidcBody>,
) -> Result<Response, AppError> {
    if !password_meets_minimum(&body.new_password) {
        return Err(AppError::Validation("password min 12 chars".into()));
    }
    let status: (bool, String, bool) = sqlx::query_as(
        "SELECT password_hash IS NOT NULL, auth_methods, \
         EXISTS(SELECT 1 FROM riviamigo.user_oidc_identities WHERE user_id=$1) \
         FROM riviamigo.users WHERE id=$1 AND NOT is_disabled",
    )
    .bind(auth.user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    if status.0 || status.1 == "sso" {
        return Err(AppError::Conflict(
            "this account already has a password".into(),
        ));
    }
    if !status.2 {
        return Err(AppError::Conflict(
            "link SSO before setting an initial password".into(),
        ));
    }
    begin_oidc(
        &state,
        "/settings?section=account".into(),
        Some(auth.user_id),
        Some(hash_password(&body.new_password)?),
        None,
    )
    .await
}
async fn identities(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<serde_json::Value>, AppError> {
    let r=sqlx::query("SELECT password_hash IS NOT NULL AS p, auth_methods, EXISTS(SELECT 1 FROM riviamigo.user_oidc_identities WHERE user_id=$1) AS o FROM riviamigo.users WHERE id=$1").bind(auth.user_id).fetch_one(&state.pool).await?;
    let settings = authentication_settings::load_effective(&state.pool, &state.age_key).await?;
    let oidc_link_available = oidc::provider_configuration_ready(&settings);
    Ok(Json(
        serde_json::json!({"password_configured":r.get::<bool,_>("p"),"oidc_linked":r.get::<bool,_>("o"),"password_setup_allowed":r.get::<String,_>("auth_methods") != "sso", "oidc_link_allowed":r.get::<String,_>("auth_methods") != "password", "oidc_link_available":oidc_link_available,"button_label":settings.button_label}),
    ))
}
async fn oidc_unlink(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<UnlinkOidcBody>,
) -> Result<StatusCode, AppError> {
    let mut tx = state.pool.begin().await?;
    let password: Option<String> =
        sqlx::query_scalar("SELECT password_hash FROM riviamigo.users WHERE id=$1 FOR UPDATE")
            .bind(auth.user_id)
            .fetch_optional(&mut *tx)
            .await?
            .flatten();
    let password = password.ok_or_else(|| {
        AppError::Conflict("set a password before unlinking your only OIDC sign-in".into())
    })?;
    verify_password(&body.current_password, &password)
        .map_err(|_| AppError::Validation("current password is incorrect".into()))?;
    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM riviamigo.user_oidc_identities WHERE user_id=$1")
            .bind(auth.user_id)
            .fetch_one(&mut *tx)
            .await?;
    if count == 0 {
        return Err(AppError::NotFound);
    }
    sqlx::query("DELETE FROM riviamigo.user_oidc_identities WHERE user_id=$1")
        .bind(auth.user_id)
        .execute(&mut *tx)
        .await?;
    SecurityAuditEvent::success("oidc_identity_unlinked", Some(auth.user_id))
        .target("oidc")
        .record_tx(&mut tx)
        .await?;
    tx.commit().await?;
    tracing::info!(user_id = %auth.user_id, "SSO identity unlinked");
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct UnlinkOidcBody {
    current_password: String,
}

async fn accept_oidc_invitation(
    pool: &sqlx::PgPool,
    invitation_id: Uuid,
    identity: &oidc::VerifiedIdentity,
) -> Result<Uuid, AppError> {
    let email = identity
        .email
        .as_deref()
        .filter(|_| identity.email_verified)
        .ok_or(AppError::Forbidden)?;
    let mut db = pool.begin().await?;
    let invitation = sqlx::query(
        "SELECT invitee_email, auth_methods, vehicle_id, expires_at, accepted_at, revoked_at
         FROM riviamigo.account_invitations WHERE id=$1 FOR UPDATE",
    )
    .bind(invitation_id)
    .fetch_optional(&mut *db)
    .await?
    .ok_or(AppError::NotFound)?;
    validate_account_invitation(&invitation)?;
    let methods: String = invitation.get("auth_methods");
    if methods == "password"
        || !invitation
            .get::<String, _>("invitee_email")
            .eq_ignore_ascii_case(email)
    {
        tracing::debug!(
            reason = "invitation_method_or_email_mismatch",
            "OIDC invitation rejected"
        );
        return Err(AppError::Forbidden);
    }
    let existing: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM riviamigo.users WHERE lower(email)=lower($1) FOR UPDATE",
    )
    .bind(email)
    .fetch_optional(&mut *db)
    .await?;
    if existing.is_some() {
        tracing::debug!(
            reason = "email_already_registered",
            "OIDC invitation rejected"
        );
        return Err(AppError::Conflict("email already registered".into()));
    }
    let linked_identity: Option<Uuid> = sqlx::query_scalar(
        "SELECT user_id FROM riviamigo.user_oidc_identities
         WHERE issuer=$1 AND subject=$2 FOR UPDATE",
    )
    .bind(&identity.issuer)
    .bind(&identity.subject)
    .fetch_optional(&mut *db)
    .await?;
    if linked_identity.is_some() {
        tracing::debug!(
            reason = "identity_linked_elsewhere",
            "OIDC invitation rejected"
        );
        return Err(AppError::Conflict(
            "this SSO identity is already linked to another account".into(),
        ));
    }
    let user_id: Uuid = sqlx::query_scalar(
        "INSERT INTO riviamigo.users(email, password_hash, auth_methods, role) VALUES($1,NULL,$2,'user') RETURNING id",
    )
    .bind(email)
    .bind(&methods)
    .fetch_one(&mut *db)
    .await?;
    sqlx::query("INSERT INTO riviamigo.user_preferences(user_id) VALUES($1)")
        .bind(user_id)
        .execute(&mut *db)
        .await?;
    let mut vehicle_ids: Vec<Uuid> = sqlx::query_scalar("SELECT vehicle_id FROM riviamigo.account_invitation_vehicles WHERE invitation_id=$1 ORDER BY vehicle_id")
        .bind(invitation_id).fetch_all(&mut *db).await?;
    if vehicle_ids.is_empty() {
        vehicle_ids.extend(invitation.get::<Option<Uuid>, _>("vehicle_id"));
    }
    for vehicle_id in vehicle_ids {
        sqlx::query("INSERT INTO riviamigo.vehicle_memberships(vehicle_id,user_id,role,is_default) VALUES($1,$2,'viewer',FALSE)")
            .bind(vehicle_id).bind(user_id).execute(&mut *db).await?;
        sqlx::query(
            "INSERT INTO riviamigo.vehicle_user_settings(vehicle_id,user_id) VALUES($1,$2)",
        )
        .bind(vehicle_id)
        .bind(user_id)
        .execute(&mut *db)
        .await?;
    }
    sqlx::query("INSERT INTO riviamigo.user_oidc_identities(user_id,issuer,subject,email,last_login_at) VALUES($1,$2,$3,$4,now())")
        .bind(user_id).bind(&identity.issuer).bind(&identity.subject).bind(email).execute(&mut *db).await?;
    sqlx::query("UPDATE riviamigo.account_invitations SET accepted_at=now(),created_user_id=$2,updated_at=now() WHERE id=$1")
        .bind(invitation_id).bind(user_id).execute(&mut *db).await?;
    SecurityAuditEvent::success("account_invitation_accepted", Some(user_id))
        .target(format!("account_invitation:{invitation_id}"))
        .record_tx(&mut db)
        .await?;
    db.commit().await?;
    tracing::info!(
        user_id = %user_id,
        source = "oidc_invitation",
        "user created"
    );
    Ok(user_id)
}

async fn resolve_oidc_identity(
    pool: &sqlx::PgPool,
    settings: &authentication_settings::EffectiveAuthenticationSettings,
    transaction: &oidc::Transaction,
    identity: &oidc::VerifiedIdentity,
) -> Result<Uuid, AppError> {
    let mut db = pool.begin().await?;
    let lock_key = identity.email.as_deref().unwrap_or(&identity.subject);
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended(lower($1), 0))")
        .bind(lock_key)
        .execute(&mut *db)
        .await?;
    let linked: Option<(Uuid, bool, String)> = sqlx::query_as("SELECT i.user_id,u.is_disabled,u.auth_methods FROM riviamigo.user_oidc_identities i JOIN riviamigo.users u ON u.id=i.user_id WHERE i.issuer=$1 AND i.subject=$2 FOR UPDATE OF i,u")
        .bind(&identity.issuer).bind(&identity.subject).fetch_optional(&mut *db).await?;
    let mut auto_provisioned = false;
    let user_id = if let Some((user_id, is_disabled, auth_methods)) = linked {
        if is_disabled {
            tracing::debug!(
                target = "auth.oidc",
                stage = "identity_resolution",
                reason = "linked_account_disabled",
                "OIDC identity rejected"
            );
            return Err(AppError::Forbidden);
        }
        if auth_methods == "password" {
            return Err(AppError::Forbidden);
        }
        if transaction.link && transaction.user_id != Some(user_id) {
            tracing::debug!(
                target = "auth.oidc",
                stage = "identity_resolution",
                reason = "identity_linked_to_other_account",
                "OIDC identity rejected"
            );
            return Err(AppError::Conflict(
                "this SSO identity is already linked to another account".into(),
            ));
        }
        sqlx::query("UPDATE riviamigo.user_oidc_identities SET last_login_at=now(), email=$3 WHERE issuer=$1 AND subject=$2").bind(&identity.issuer).bind(&identity.subject).bind(&identity.email).execute(&mut *db).await?;
        user_id
    } else if transaction.link {
        // An initial-password operation is OIDC reauthentication, not a link
        // operation. It must use the exact identity already attached to this
        // account; a different provider subject cannot be introduced here.
        if transaction.pending_password_hash.is_some() {
            tracing::debug!(
                target = "auth.oidc",
                stage = "identity_resolution",
                reason = "reauthentication_identity_not_linked",
                "OIDC identity rejected"
            );
            return Err(AppError::Forbidden);
        }
        let user_id = transaction.user_id.ok_or_else(|| {
            tracing::warn!(
                target = "auth.oidc",
                stage = "identity_resolution",
                reason = "link_account_missing",
                "OIDC identity rejected"
            );
            AppError::Unauthorized
        })?;
        let account: Option<String> = sqlx::query_scalar(
            "SELECT auth_methods FROM riviamigo.users WHERE id=$1 AND NOT is_disabled",
        )
        .bind(user_id)
        .fetch_optional(&mut *db)
        .await?;
        if account.as_deref() == Some("password") {
            return Err(AppError::Forbidden);
        }
        if account.is_none() {
            tracing::debug!(
                target = "auth.oidc",
                stage = "identity_resolution",
                reason = "link_account_disabled_or_missing",
                "OIDC identity rejected"
            );
            return Err(AppError::Forbidden);
        }
        sqlx::query("INSERT INTO riviamigo.user_oidc_identities(user_id,issuer,subject,email,last_login_at) VALUES($1,$2,$3,$4,now())")
            .bind(user_id).bind(&identity.issuer).bind(&identity.subject).bind(&identity.email).execute(&mut *db).await?;
        user_id
    } else {
        let email = identity
            .email
            .as_deref()
            .filter(|_| identity.email_verified)
            .ok_or_else(|| {
                tracing::debug!(
                    target = "auth.oidc",
                    stage = "identity_resolution",
                    reason = "email_missing_or_unverified",
                    "OIDC identity rejected"
                );
                AppError::Forbidden
            })?;
        if !oidc::domain_allowed(email, &settings.allowed_email_domains) {
            tracing::debug!(
                target = "auth.oidc",
                stage = "identity_resolution",
                reason = "email_domain_denied",
                "OIDC identity rejected"
            );
            return Err(AppError::Forbidden);
        }
        let existing: Option<(Uuid, bool, String)> = sqlx::query_as(
            "SELECT id,is_disabled,auth_methods FROM riviamigo.users WHERE lower(email)=lower($1) FOR UPDATE",
        )
        .bind(email)
        .fetch_optional(&mut *db)
        .await?;
        let user_id = match existing {
            Some((_, true, _)) => {
                tracing::debug!(
                    target = "auth.oidc",
                    stage = "identity_resolution",
                    reason = "existing_account_disabled",
                    "OIDC identity rejected"
                );
                return Err(AppError::Forbidden);
            }
            Some((_, false, ref methods)) if methods == "password" => {
                return Err(AppError::Forbidden)
            }
            Some((user_id, false, _)) if settings.auto_link_verified_email => user_id,
            Some(_) => {
                tracing::debug!(
                    target = "auth.oidc",
                    stage = "identity_resolution",
                    reason = "existing_account_auto_link_disabled",
                    "OIDC identity rejected"
                );
                return Err(AppError::Forbidden);
            }
            None if settings.auto_signup => {
                // A pending invitation must be redeemed through its token-bound
                // activation flow. Lock the invitation row while checking so
                // ordinary OIDC auto-signup cannot consume or strand it.
                let pending_invitation: Option<Uuid> = sqlx::query_scalar(
                    "SELECT id FROM riviamigo.account_invitations
                     WHERE lower(invitee_email)=lower($1)
                       AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>now()
                     ORDER BY created_at DESC LIMIT 1 FOR UPDATE",
                )
                .bind(email)
                .fetch_optional(&mut *db)
                .await?;
                if pending_invitation.is_some() {
                    return Err(AppError::Forbidden);
                }
                // Hold a key-share lock through the passwordless insert so a
                // concurrent disable/delete cannot remove the last owner
                // between this first-owner boundary and provisioning.
                let super_user: Option<Uuid> = sqlx::query_scalar(
                    "SELECT id FROM riviamigo.users WHERE role='super_user' AND NOT is_disabled LIMIT 1 FOR KEY SHARE",
                )
                .fetch_optional(&mut *db)
                .await?;
                if super_user.is_none() {
                    tracing::debug!(
                        target = "auth.oidc",
                        stage = "identity_resolution",
                        reason = "no_active_owner_for_signup",
                        "OIDC identity rejected"
                    );
                    return Err(AppError::Forbidden);
                }
                auto_provisioned = true;
                let user_id: Uuid = sqlx::query_scalar("INSERT INTO riviamigo.users(email,password_hash,role) VALUES($1,NULL,'user') RETURNING id").bind(email).fetch_one(&mut *db).await?;
                sqlx::query("INSERT INTO riviamigo.user_preferences(user_id) VALUES($1)")
                    .bind(user_id)
                    .execute(&mut *db)
                    .await?;
                user_id
            }
            None => {
                tracing::debug!(
                    target = "auth.oidc",
                    stage = "identity_resolution",
                    reason = "account_missing_auto_signup_disabled",
                    "OIDC identity rejected"
                );
                return Err(AppError::Forbidden);
            }
        };
        sqlx::query("INSERT INTO riviamigo.user_oidc_identities(user_id,issuer,subject,email,last_login_at) VALUES($1,$2,$3,$4,now())")
            .bind(user_id).bind(&identity.issuer).bind(&identity.subject).bind(email).execute(&mut *db).await?;
        user_id
    };
    db.commit().await?;
    if auto_provisioned {
        tracing::info!(
            user_id = %user_id,
            source = "oidc_auto_signup",
            "user created"
        );
    }
    Ok(user_id)
}

#[derive(Serialize, Deserialize, Clone)]
struct UnitPreferencesPayload {
    mode: String,
    distance_unit: String,
    speed_unit: String,
    temperature_unit: String,
    pressure_unit: String,
    altitude_unit: String,
    place_radius_unit: String,
    efficiency_display: String,
}

#[derive(Serialize, Deserialize, Clone)]
struct ThemePreferencesPayload {
    mode: String,
    palette: String,
}

#[derive(Serialize)]
struct PreferencesResponse {
    units: UnitPreferencesPayload,
    theme: ThemePreferencesPayload,
    map_style: String,
    /// Whether the user shows the Ownership dashboard; on unless turned off.
    ownership_enabled: bool,
    /// The Vehicle Overview view last chosen: `cluster` (default) or `map`.
    overview_view: String,
    /// Whether the Vehicle Overview's location map is expanded; off by default.
    overview_map_expanded: bool,
    /// The card the Trips page last showed: `map` (default) or `charts`.
    trips_view: String,
    /// How the Overview shows the vehicle's doors and tires: `chips` (default)
    /// or `labels`.
    overview_vehicle_style: String,
    /// Notices hidden for good, keyed `<notice>:<vehicle id>`, each with when
    /// it was hidden.
    dismissed_notices: serde_json::Value,
    /// Saved table layouts by table id; a table without one uses the app
    /// default.
    table_layouts: serde_json::Value,
    /// The view or period last picked on a chart's own switch, keyed
    /// `view:<chart>` or `period:<chart>`.
    chart_picks: serde_json::Value,
}

#[derive(Deserialize)]
struct PreferencesUpdateBody {
    units: Option<UnitPreferencesPayload>,
    theme: Option<ThemePreferencesPayload>,
}

#[derive(Deserialize)]
struct MapStyleUpdateBody {
    map_style: String,
}

#[derive(Serialize)]
struct MapStyleResponse {
    map_style: String,
}

#[derive(Deserialize, Serialize)]
struct OwnershipPreferenceBody {
    ownership_enabled: bool,
}

#[derive(Deserialize, Serialize)]
struct OverviewViewBody {
    overview_view: String,
}

fn is_valid_overview_view(value: &str) -> bool {
    matches!(value, "cluster" | "map")
}

#[derive(Deserialize, Serialize)]
struct TripsViewBody {
    trips_view: String,
}

fn is_valid_trips_view(value: &str) -> bool {
    matches!(value, "charts" | "map")
}

#[derive(Deserialize, Serialize)]
struct OverviewVehicleStyleBody {
    overview_vehicle_style: String,
}

fn is_valid_overview_vehicle_style(value: &str) -> bool {
    matches!(value, "chips" | "labels")
}

#[derive(Deserialize, Serialize)]
struct OverviewMapExpandedBody {
    overview_map_expanded: bool,
}

/// Notices a user can hide for one vehicle. Keep in step with
/// `DismissibleNotice` in `packages/types`.
const DISMISSIBLE_NOTICES: &[&str] = &["rivian-driver-account", "rivian-role-unknown"];

#[derive(Deserialize)]
struct DismissedNoticeBody {
    /// `<notice>:<vehicle id>`, such as `rivian-role-unknown:<uuid>`.
    notice: String,
    /// True hides the notice; false shows it again.
    dismissed: bool,
}

#[derive(Serialize)]
struct DismissedNoticesResponse {
    dismissed_notices: serde_json::Value,
}

/// The stored form of a `<notice>:<vehicle id>` key for a notice that can be
/// hidden, and the vehicle it is about.
fn parse_dismissed_notice(key: &str) -> Option<(String, Uuid)> {
    let (notice, vehicle) = key.split_once(':')?;
    if !DISMISSIBLE_NOTICES.contains(&notice) {
        return None;
    }
    let vehicle_id = Uuid::parse_str(vehicle).ok()?;
    Some((format!("{notice}:{vehicle_id}"), vehicle_id))
}

#[derive(Serialize)]
struct DashboardChartFavoritesResponse {
    chart_favorites: serde_json::Value,
}

#[derive(Deserialize)]
struct DashboardChartFavoriteUpdateBody {
    key: String,
    /// The chart to save as this widget's favorite. Null or absent clears the
    /// favorite, so the widget follows its configured default chart again.
    #[serde(default)]
    chart_id: Option<String>,
}

async fn register(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Json(body): Json<RegisterBody>,
) -> Result<Response, AppError> {
    if body.email.len() > 254 {
        return Err(AppError::Validation("email too long".into()));
    }
    if body.email.is_empty() || !body.email.contains('@') || !password_meets_minimum(&body.password)
    {
        return Err(AppError::Validation(
            "valid email required, password min 12 chars".into(),
        ));
    }

    let hash = argon2_hash(&body.password)?;
    let email = body.email.to_lowercase();
    let mut tx = state.pool.begin().await?;
    sqlx::query("LOCK TABLE riviamigo.users IN SHARE ROW EXCLUSIVE MODE")
        .execute(&mut *tx)
        .await?;

    let user_count: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM riviamigo.users")
        .fetch_one(&mut *tx)
        .await?
        .unwrap_or(0);
    if user_count != 0 {
        return Err(AppError::Forbidden);
    }
    if state.config.is_production() {
        let setup_token = body
            .setup_token
            .as_deref()
            .ok_or(AppError::SetupProofRequired)?;
        if !state.config.verify_setup_token(setup_token)? {
            return Err(AppError::SetupProofInvalid);
        }
    }
    let role = "super_user";

    let user_id: Uuid = sqlx::query_scalar!(
        "INSERT INTO riviamigo.users (email, password_hash, role) VALUES ($1, $2, $3) RETURNING id",
        email.trim(),
        hash,
        role,
    )
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| match e {
        sqlx::Error::Database(ref db) if db.constraint() == Some("users_email_key") => {
            AppError::Validation("email already registered".into())
        }
        other => AppError::Database(other),
    })?;

    // create default preferences row
    if let Err(error) = sqlx::query!(
        "INSERT INTO riviamigo.user_preferences (user_id) VALUES ($1) ON CONFLICT DO NOTHING",
        user_id
    )
    .execute(&mut *tx)
    .await
    {
        tracing::error!(error = %error, user_id = %user_id, "user preferences insert failed");
    }

    SecurityAuditEvent::success("setup_claimed", Some(user_id))
        .target(format!("user:{user_id}"))
        .metadata(serde_json::json!({ "role": role }))
        .request_id_from_headers(&headers)
        .record_tx(&mut tx)
        .await?;

    tx.commit().await?;
    tracing::info!(user_id = %user_id, role, "user created");

    // auto-login: issue tokens so the client is immediately authenticated
    let (refresh, sid) = issue_new_session(&state.pool, user_id).await?;
    let token = issue_session_access_token(user_id, None, Some(sid), &state.jwt_keys)?;
    let cookie = refresh_cookie(
        &refresh,
        2_592_000,
        state.config.allows_insecure_refresh_cookies(),
    );
    Ok((
        StatusCode::CREATED,
        [(SET_COOKIE, cookie)],
        Json(AccessTokenResponse {
            access_token: token,
            expires_in: 900,
            default_vehicle_id: None,
        }),
    )
        .into_response())
}

async fn preview_account_invitation(
    State(state): State<AppState>,
    Json(body): Json<InvitationTokenBody>,
) -> Result<Json<serde_json::Value>, AppError> {
    let token_hash = sha2_hash(body.token.trim());
    let invitation = sqlx::query(
        "SELECT invitee_email, auth_methods, expires_at, accepted_at, revoked_at
         FROM riviamigo.account_invitations WHERE token_hash = $1",
    )
    .bind(token_hash)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    validate_account_invitation(&invitation)?;
    let settings = authentication_settings::load_effective(&state.pool, &state.age_key).await?;
    let methods: String = invitation.get("auth_methods");
    Ok(Json(serde_json::json!({
        "email": invitation.get::<String, _>("invitee_email"),
        "expires_at": invitation.get::<chrono::DateTime<chrono::Utc>, _>("expires_at"),
        "auth_methods": methods,
        "password_available": settings.password_login_enabled,
        "sso_available": settings.oidc_enabled && oidc::provider_configuration_ready(&settings),
        "button_label": settings.button_label,
    })))
}

async fn accept_account_invitation(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Json(body): Json<AcceptAccountInvitationBody>,
) -> Result<Response, AppError> {
    if !password_meets_minimum(&body.password) {
        return Err(AppError::Validation("password min 12 chars".into()));
    }
    let token_hash = sha2_hash(body.token.trim());
    let password_hash = hash_password(&body.password)?;
    let mut tx = state.pool.begin().await?;
    let invitation = sqlx::query(
        "SELECT id, invitee_email, vehicle_id, auth_methods, expires_at, accepted_at, revoked_at
         FROM riviamigo.account_invitations WHERE token_hash = $1 FOR UPDATE",
    )
    .bind(token_hash)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    validate_account_invitation(&invitation)?;
    let settings = authentication_settings::load_effective(&mut *tx, &state.age_key).await?;
    let methods: String = invitation.get("auth_methods");
    if methods == "sso" || !settings.password_login_enabled {
        return Err(AppError::Validation(
            "invitation does not allow password activation".into(),
        ));
    }
    let invitation_id: Uuid = invitation.get("id");
    let email: String = invitation.get("invitee_email");
    let vehicle_id: Option<Uuid> = invitation.get("vehicle_id");
    let mut vehicle_ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT vehicle_id FROM riviamigo.account_invitation_vehicles WHERE invitation_id=$1 ORDER BY vehicle_id",
    )
    .bind(invitation_id)
    .fetch_all(&mut *tx)
    .await?;
    if vehicle_ids.is_empty() {
        vehicle_ids.extend(vehicle_id);
    }
    let user_id: Uuid = sqlx::query_scalar(
        "INSERT INTO riviamigo.users (email, password_hash, auth_methods, role) VALUES ($1, $2, $3, 'user') RETURNING id",
    )
    .bind(&email)
    .bind(password_hash)
    .bind(&methods)
    .fetch_one(&mut *tx)
    .await
    .map_err(|error| match error {
        sqlx::Error::Database(ref db) if db.constraint() == Some("users_email_key") => {
            AppError::Validation("email already registered".into())
        }
        other => AppError::Database(other),
    })?;
    sqlx::query("INSERT INTO riviamigo.user_preferences (user_id) VALUES ($1)")
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    for vehicle_id in vehicle_ids {
        sqlx::query(
            "INSERT INTO riviamigo.vehicle_memberships (vehicle_id, user_id, role, is_default)
             VALUES ($1, $2, 'viewer', FALSE)",
        )
        .bind(vehicle_id)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "INSERT INTO riviamigo.vehicle_user_settings (vehicle_id, user_id)
             VALUES ($1, $2)",
        )
        .bind(vehicle_id)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query(
        "UPDATE riviamigo.account_invitations SET accepted_at = now(), created_user_id = $2, updated_at = now() WHERE id = $1",
    )
    .bind(invitation_id)
    .bind(user_id)
    .execute(&mut *tx)
    .await?;
    SecurityAuditEvent::success("account_invitation_accepted", Some(user_id))
        .target(format!("account_invitation:{invitation_id}"))
        .request_id_from_headers(&headers)
        .record_tx(&mut tx)
        .await?;
    tx.commit().await?;
    tracing::info!(user_id = %user_id, source = "account_invitation", "user created");
    let (refresh, sid) = issue_new_session(&state.pool, user_id).await?;
    let token = issue_session_access_token(user_id, None, Some(sid), &state.jwt_keys)?;
    let cookie = refresh_cookie(
        &refresh,
        2_592_000,
        state.config.allows_insecure_refresh_cookies(),
    );
    Ok((
        StatusCode::CREATED,
        [(SET_COOKIE, cookie)],
        Json(AccessTokenResponse {
            access_token: token,
            expires_in: 900,
            default_vehicle_id: None,
        }),
    )
        .into_response())
}

fn validate_account_invitation(row: &sqlx::postgres::PgRow) -> Result<(), AppError> {
    if row
        .get::<Option<chrono::DateTime<chrono::Utc>>, _>("revoked_at")
        .is_some()
    {
        return Err(AppError::Validation("invitation revoked".into()));
    }
    if row
        .get::<Option<chrono::DateTime<chrono::Utc>>, _>("accepted_at")
        .is_some()
    {
        return Err(AppError::Validation("invitation already accepted".into()));
    }
    if row.get::<chrono::DateTime<chrono::Utc>, _>("expires_at") <= chrono::Utc::now() {
        return Err(AppError::Validation("invitation expired".into()));
    }
    Ok(())
}

fn password_meets_minimum(password: &str) -> bool {
    password.len() >= MIN_PASSWORD_LEN
}

// A well-formed Argon2 hash of a random dummy password. Used to perform a
// constant-time Argon2 verification even when the email doesn't exist, so
// the response time doesn't reveal whether the account exists.
const DUMMY_HASH: &str =
    "$argon2id$v=19$m=19456,t=2,p=1$cm9vdHJvb3Ryb290cm9v$6/Ds/Z5DKq/r+z5xFo0O3sDmN5RBUQ2A6yb7z1WB1Wg";

async fn login(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Json(body): Json<LoginBody>,
) -> Result<Response, AppError> {
    let auth_settings =
        authentication_settings::load_effective(&state.pool, &state.age_key).await?;
    if !auth_settings.password_login_enabled {
        return Err(AppError::Validation("PASSWORD_LOGIN_DISABLED".into()));
    }
    let email = body.email.trim().to_lowercase();
    let row = sqlx::query(
        "SELECT id, password_hash, auth_methods, is_disabled FROM riviamigo.users WHERE email = $1",
    )
    .bind(&email)
    .fetch_optional(&state.pool)
    .await?;

    // Always run the Argon2 verification to avoid timing oracle for user enumeration.
    let password_hash = row
        .as_ref()
        .and_then(|r| r.get::<Option<String>, _>("password_hash"));
    let hash = password_hash.as_deref().unwrap_or(DUMMY_HASH);
    if let Err(e) = verify_password(&body.password, hash) {
        tracing::debug!(
            reason = "invalid_credentials",
            known_account = row.is_some(),
            "login rejected"
        );
        if row.is_some() {
            let audit_result = SecurityAuditEvent::failure("login_failure", None)
                .metadata(serde_json::json!({ "known_account": true }))
                .request_id_from_headers(&headers)
                .record(&state.pool)
                .await;
            if let Err(audit_error) = audit_result {
                tracing::error!(error = %audit_error, "login failure audit record failed");
            }
        }
        return Err(e);
    }

    let row = row.ok_or(AppError::Unauthorized)?;
    if row.get::<String, _>("auth_methods") == "sso" {
        return Err(AppError::Unauthorized);
    }
    if row.get::<bool, _>("is_disabled") {
        tracing::debug!(
            user_id = %row.get::<Uuid, _>("id"),
            reason = "disabled_account",
            "login rejected"
        );
        return Err(AppError::Forbidden);
    }

    let user_id: Uuid = row.get("id");
    let default_vehicle_id = get_default_vehicle_id(&state.pool, user_id).await?;
    let mut tx = state.pool.begin().await?;
    let (refresh, sid) = issue_new_session(&mut *tx, user_id).await?;
    let token =
        issue_session_access_token(user_id, default_vehicle_id, Some(sid), &state.jwt_keys)?;

    SecurityAuditEvent::success("login_success", Some(user_id))
        .target(format!("user:{user_id}"))
        .request_id_from_headers(&headers)
        .record_tx(&mut tx)
        .await?;
    tx.commit().await?;
    tracing::info!(user_id = %user_id, "login succeeded");

    let cookie = refresh_cookie(
        &refresh,
        2_592_000,
        state.config.allows_insecure_refresh_cookies(),
    );
    Ok((
        [(SET_COOKIE, cookie)],
        Json(AccessTokenResponse {
            access_token: token,
            expires_in: 900,
            default_vehicle_id,
        }),
    )
        .into_response())
}

async fn refresh(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
) -> Result<Response, AppError> {
    refresh_from_cookie(&state, &headers)
        .await?
        .ok_or(AppError::Unauthorized)
}

async fn bootstrap(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
) -> Result<Response, AppError> {
    if let Some(response) = refresh_from_cookie(&state, &headers).await? {
        return Ok(response);
    }

    let clear_cookie = refresh_cookie("", 0, state.config.allows_insecure_refresh_cookies());
    Ok(([(SET_COOKIE, clear_cookie)], StatusCode::NO_CONTENT).into_response())
}

async fn refresh_from_cookie(
    state: &AppState,
    headers: &axum::http::HeaderMap,
) -> Result<Option<Response>, AppError> {
    let Some(cookie_str) = headers.get("cookie").and_then(|v| v.to_str().ok()) else {
        return Ok(None);
    };

    let Some(token) = cookie_str.split(';').find_map(|part| {
        let p = part.trim();
        p.strip_prefix("refresh_token=")
    }) else {
        return Ok(None);
    };

    let hash = sha2_hash(token);

    let mut tx = state.pool.begin().await?;
    // Always lock the family first, so a replay cannot race a descendant rotation.
    let Some((sid, user_id, family_revoked)) = sqlx::query_as::<_, (Uuid, Uuid, bool)>(
        "SELECT f.id, f.user_id, f.revoked_at IS NOT NULL
         FROM riviamigo.session_families f
         JOIN riviamigo.refresh_tokens t ON t.family_id=f.id
         WHERE t.token_hash=$1 FOR UPDATE OF f",
    )
    .bind(hash.as_slice())
    .fetch_optional(&mut *tx)
    .await?
    else {
        tracing::debug!(reason = "token_unknown", "refresh rejected");
        return Ok(None);
    };

    let (consumed, revoked, expired) = sqlx::query_as::<_, (bool, bool, bool)>(
        "SELECT consumed_at IS NOT NULL, revoked_at IS NOT NULL, expires_at <= now()
         FROM riviamigo.refresh_tokens WHERE token_hash=$1 FOR UPDATE",
    )
    .bind(hash.as_slice())
    .fetch_one(&mut *tx)
    .await?;
    if consumed {
        crate::services::sessions::revoke_family(&mut tx, sid).await?;
        // Commit revocation before audit I/O: audit failure must never undo it.
        tx.commit().await?;
        tracing::warn!(
            session_id = %sid,
            user_id = %user_id,
            reason = "refresh_token_replayed",
            "refresh token replay rejected; session revoked"
        );
        if let Err(error) = SecurityAuditEvent::failure("refresh_token_replay", Some(user_id))
            .target(format!("session:{sid}"))
            .request_id_from_headers(headers)
            .record(&state.pool)
            .await
        {
            tracing::error!(error = %error, "refresh replay audit record failed");
        }
        return Ok(None);
    }
    if family_revoked || revoked || expired {
        let reason = if expired {
            "token_expired"
        } else {
            "session_revoked"
        };
        tracing::debug!(reason, "refresh rejected");
        return Ok(None);
    }

    let enabled: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM riviamigo.users WHERE id=$1 AND NOT is_disabled)",
    )
    .bind(user_id)
    .fetch_one(&mut *tx)
    .await?;
    if !enabled {
        tracing::debug!(reason = "account_disabled", "refresh rejected");
        return Ok(None);
    }

    let default_vehicle_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT COALESCE((SELECT vehicle_id FROM riviamigo.vehicle_memberships
                         WHERE user_id=$1 AND is_default LIMIT 1), default_vehicle_id)
         FROM riviamigo.users WHERE id=$1",
    )
    .bind(user_id)
    .fetch_one(&mut *tx)
    .await?;

    let new_refresh = random_refresh_token();
    sqlx::query("UPDATE riviamigo.refresh_tokens SET consumed_at=now(), revoked_at=now() WHERE token_hash=$1")
        .bind(hash.as_slice()).execute(&mut *tx).await?;
    sqlx::query(
        "INSERT INTO riviamigo.refresh_tokens(token_hash,user_id,family_id,parent_hash,expires_at)
                 VALUES($1,$2,$3,$4,now()+INTERVAL '30 days')",
    )
    .bind(sha2_hash(&new_refresh).as_slice())
    .bind(user_id)
    .bind(sid)
    .bind(hash.as_slice())
    .execute(&mut *tx)
    .await?;
    let access_token =
        issue_session_access_token(user_id, default_vehicle_id, Some(sid), &state.jwt_keys)?;
    tx.commit().await?;
    tracing::debug!(
        session_id = %sid,
        user_id = %user_id,
        "access token refreshed"
    );

    let max_age = 30 * 24 * 3600;
    let cookie = refresh_cookie(
        &new_refresh,
        max_age,
        state.config.allows_insecure_refresh_cookies(),
    );

    Ok(Some(
        (
            [(axum::http::header::SET_COOKIE, cookie)],
            Json(AccessTokenResponse {
                access_token,
                expires_in: 900,
                default_vehicle_id,
            }),
        )
            .into_response(),
    ))
}

async fn logout(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, AppError> {
    if let Some(cookie_str) = headers.get("cookie").and_then(|v| v.to_str().ok()) {
        if let Some(token) = cookie_str
            .split(';')
            .find_map(|p| p.trim().strip_prefix("refresh_token="))
        {
            let hash = sha2_hash(token);
            let mut tx = state.pool.begin().await?;
            let family = sqlx::query_as::<_, (Uuid, Uuid)>(
                "SELECT f.id, f.user_id FROM riviamigo.session_families f
                 JOIN riviamigo.refresh_tokens t ON t.family_id=f.id
                 WHERE t.token_hash=$1 FOR UPDATE OF f",
            )
            .bind(hash.as_slice())
            .fetch_optional(&mut *tx)
            .await?;
            if let Some((family, _)) = family {
                crate::services::sessions::revoke_family(&mut tx, family).await?;
            }
            tx.commit().await?;
            if let Some((_, user_id)) = family {
                tracing::info!(user_id = %user_id, "logout");
            }
        }
    }
    let clear_cookie = refresh_cookie("", 0, state.config.allows_insecure_refresh_cookies());
    Ok(([("Set-Cookie", clear_cookie)], StatusCode::NO_CONTENT))
}

async fn change_password(
    State(state): State<AppState>,
    auth: AuthUser,
    headers: axum::http::HeaderMap,
    Json(body): Json<ChangePasswordBody>,
) -> Result<Response, AppError> {
    if !password_meets_minimum(&body.new_password) {
        return Err(AppError::Validation("password min 12 chars".into()));
    }

    let mut tx = state.pool.begin().await?;
    let account = sqlx::query(
        "SELECT password_hash, auth_methods FROM riviamigo.users WHERE id = $1 FOR UPDATE",
    )
    .bind(auth.user_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    if account.get::<String, _>("auth_methods") == "sso" {
        return Err(AppError::Forbidden);
    }
    let current_password_hash: Option<String> = account.get("password_hash");

    let current_password_hash = current_password_hash
        .ok_or_else(|| AppError::Validation("set a password before changing it".into()))?;
    verify_password(&body.current_password, &current_password_hash)
        .map_err(|_| AppError::Validation("current password is incorrect".into()))?;

    let new_password_hash = hash_password(&body.new_password)?;
    sqlx::query("UPDATE riviamigo.users SET password_hash = $1 WHERE id = $2")
        .bind(new_password_hash)
        .bind(auth.user_id)
        .execute(&mut *tx)
        .await?;
    crate::services::sessions::revoke_user_sessions(&mut tx, auth.user_id).await?;
    SecurityAuditEvent::success("password_changed", Some(auth.user_id))
        .target(format!("user:{}", auth.user_id))
        .metadata(serde_json::json!({ "refresh_sessions_revoked": true }))
        .request_id_from_headers(&headers)
        .record_tx(&mut tx)
        .await?;
    tx.commit().await?;
    tracing::info!(user_id = %auth.user_id, "password changed");

    let clear_cookie = refresh_cookie("", 0, state.config.allows_insecure_refresh_cookies());
    Ok(([(SET_COOKIE, clear_cookie)], StatusCode::NO_CONTENT).into_response())
}

async fn set_initial_password_after_oidc(
    pool: &sqlx::PgPool,
    user_id: Uuid,
    password_hash: &str,
    headers: &axum::http::HeaderMap,
) -> Result<(), AppError> {
    let mut tx = pool.begin().await?;
    let account = sqlx::query(
        "SELECT password_hash, auth_methods FROM riviamigo.users WHERE id=$1 FOR UPDATE",
    )
    .bind(user_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    if account.get::<String, _>("auth_methods") == "sso" {
        return Err(AppError::Forbidden);
    }
    let current_password_hash: Option<String> = account.get("password_hash");
    if current_password_hash.is_some() {
        return Err(AppError::Conflict(
            "this account already has a password".into(),
        ));
    }
    sqlx::query("UPDATE riviamigo.users SET password_hash=$1 WHERE id=$2")
        .bind(password_hash)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    crate::services::sessions::revoke_user_sessions(&mut tx, user_id).await?;
    SecurityAuditEvent::success("password_set_with_oidc", Some(user_id))
        .target(format!("user:{user_id}"))
        .metadata(serde_json::json!({ "refresh_sessions_revoked": true }))
        .request_id_from_headers(headers)
        .record_tx(&mut tx)
        .await?;
    tx.commit().await?;
    tracing::info!(user_id = %user_id, "password set after SSO sign-in");
    Ok(())
}

async fn me(State(state): State<AppState>, auth: AuthUser) -> Result<impl IntoResponse, AppError> {
    let row = sqlx::query("SELECT email, role, password_hash IS NOT NULL AS password_configured, EXISTS(SELECT 1 FROM riviamigo.user_oidc_identities WHERE user_id=$1) AS oidc_linked FROM riviamigo.users WHERE id = $1")
        .bind(auth.user_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or(AppError::NotFound)?;

    let default_vehicle_id = get_default_vehicle_id(&state.pool, auth.user_id).await?;

    Ok(Json(serde_json::json!({
        "user_id":            auth.user_id,
        "email":              row.get::<String, _>("email"),
        "role":               row.get::<String, _>("role"),
        "default_vehicle_id": default_vehicle_id
        ,"password_configured": row.get::<bool,_>("password_configured"), "oidc_linked": row.get::<bool,_>("oidc_linked")
    })))
}

async fn get_preferences(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<PreferencesResponse>, AppError> {
    let row = sqlx::query(
        "SELECT unit_mode, distance_unit, temperature_unit, \
                custom_distance_unit, custom_speed_unit, custom_temperature_unit, \
                custom_pressure_unit, custom_altitude_unit, custom_place_radius_unit, \
                custom_efficiency_display, theme_mode, theme_palette, map_style, \
                ownership_enabled, overview_view, overview_map_expanded, \
                trips_view, overview_vehicle_style, dismissed_notices, table_layouts, \
                chart_picks \
         FROM riviamigo.user_preferences WHERE user_id = $1",
    )
    .bind(auth.user_id)
    .fetch_optional(&state.pool)
    .await?;

    let map_style = row
        .as_ref()
        .and_then(|row| row.try_get::<String, _>("map_style").ok())
        .filter(|value| is_valid_map_style(value))
        .unwrap_or_else(|| "follow-theme".to_string());
    let ownership_enabled = row
        .as_ref()
        .and_then(|row| row.try_get::<bool, _>("ownership_enabled").ok())
        // Ownership is in preview: off until the user turns it on.
        .unwrap_or(false);
    let overview_view = row
        .as_ref()
        .and_then(|row| row.try_get::<String, _>("overview_view").ok())
        .filter(|value| is_valid_overview_view(value))
        .unwrap_or_else(|| "cluster".to_string());
    let overview_map_expanded = row
        .as_ref()
        .and_then(|row| row.try_get::<bool, _>("overview_map_expanded").ok())
        .unwrap_or(false);
    let trips_view = row
        .as_ref()
        .and_then(|row| row.try_get::<String, _>("trips_view").ok())
        .filter(|value| is_valid_trips_view(value))
        .unwrap_or_else(|| "map".to_string());
    let overview_vehicle_style = row
        .as_ref()
        .and_then(|row| row.try_get::<String, _>("overview_vehicle_style").ok())
        .filter(|value| is_valid_overview_vehicle_style(value))
        .unwrap_or_else(|| "chips".to_string());
    let dismissed_notices = row
        .as_ref()
        .and_then(|row| {
            row.try_get::<serde_json::Value, _>("dismissed_notices")
                .ok()
        })
        .filter(serde_json::Value::is_object)
        .unwrap_or_else(|| serde_json::json!({}));
    let table_layouts = row
        .as_ref()
        .and_then(|row| row.try_get::<serde_json::Value, _>("table_layouts").ok())
        .filter(serde_json::Value::is_object)
        .unwrap_or_else(|| serde_json::json!({}));
    let chart_picks = row
        .as_ref()
        .and_then(|row| row.try_get::<serde_json::Value, _>("chart_picks").ok())
        .filter(serde_json::Value::is_object)
        .unwrap_or_else(|| serde_json::json!({}));

    let theme = row
        .as_ref()
        .map(|row| ThemePreferencesPayload {
            mode: row
                .try_get::<String, _>("theme_mode")
                .unwrap_or_else(|_| "dark".to_string()),
            palette: row
                .try_get::<String, _>("theme_palette")
                .unwrap_or_else(|_| "classic".to_string()),
        })
        .and_then(|theme| normalize_theme_payload(theme).ok())
        .unwrap_or_else(default_theme_preferences);

    let units = if let Some(row) = row {
        let mode = row
            .try_get::<String, _>("unit_mode")
            .unwrap_or_else(|_| "imperial".to_string());
        let legacy_distance = row
            .try_get::<String, _>("distance_unit")
            .unwrap_or_else(|_| "miles".to_string());
        let legacy_temp = row
            .try_get::<String, _>("temperature_unit")
            .unwrap_or_else(|_| "fahrenheit".to_string());
        resolved_units_payload(
            &mode,
            row.try_get::<Option<String>, _>("custom_distance_unit")
                .ok()
                .flatten()
                .as_deref(),
            row.try_get::<Option<String>, _>("custom_speed_unit")
                .ok()
                .flatten()
                .as_deref(),
            row.try_get::<Option<String>, _>("custom_temperature_unit")
                .ok()
                .flatten()
                .as_deref(),
            row.try_get::<Option<String>, _>("custom_pressure_unit")
                .ok()
                .flatten()
                .as_deref(),
            row.try_get::<Option<String>, _>("custom_altitude_unit")
                .ok()
                .flatten()
                .as_deref(),
            row.try_get::<Option<String>, _>("custom_place_radius_unit")
                .ok()
                .flatten()
                .as_deref(),
            row.try_get::<Option<String>, _>("custom_efficiency_display")
                .ok()
                .flatten()
                .as_deref(),
            &legacy_distance,
            &legacy_temp,
        )
    } else {
        resolved_units_payload(
            "imperial",
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            "miles",
            "fahrenheit",
        )
    };

    Ok(Json(PreferencesResponse {
        units,
        theme,
        map_style,
        ownership_enabled,
        overview_view,
        overview_map_expanded,
        trips_view,
        overview_vehicle_style,
        dismissed_notices,
        table_layouts,
        chart_picks,
    }))
}

async fn update_preferences(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<PreferencesUpdateBody>,
) -> Result<Json<PreferencesResponse>, AppError> {
    if body.units.is_none() && body.theme.is_none() {
        return Err(AppError::Validation(
            "at least one preference group is required".to_string(),
        ));
    }

    let units_updated = body.units.is_some();
    let theme_updated = body.theme.is_some();
    let theme = body.theme.map(normalize_theme_payload).transpose()?;

    if let Some(units) = body.units {
        let units = normalize_units_payload(units)?;
        let (distance_unit, temperature_unit) = match units.mode.as_str() {
            "metric" => ("kilometers".to_string(), "celsius".to_string()),
            "custom" => (units.distance_unit.clone(), units.temperature_unit.clone()),
            _ => ("miles".to_string(), "fahrenheit".to_string()),
        };

        sqlx::query(
            "INSERT INTO riviamigo.user_preferences (
                user_id, unit_mode, distance_unit, temperature_unit,
                custom_distance_unit, custom_speed_unit, custom_temperature_unit,
                custom_pressure_unit, custom_altitude_unit, custom_place_radius_unit,
                custom_efficiency_display, updated_at
             ) VALUES (
                $1, $2, $3, $4,
                $5, $6, $7,
                $8, $9, $10,
                $11, now()
             )
             ON CONFLICT (user_id) DO UPDATE SET
                unit_mode = EXCLUDED.unit_mode,
                distance_unit = EXCLUDED.distance_unit,
                temperature_unit = EXCLUDED.temperature_unit,
                custom_distance_unit = EXCLUDED.custom_distance_unit,
                custom_speed_unit = EXCLUDED.custom_speed_unit,
                custom_temperature_unit = EXCLUDED.custom_temperature_unit,
                custom_pressure_unit = EXCLUDED.custom_pressure_unit,
                custom_altitude_unit = EXCLUDED.custom_altitude_unit,
                custom_place_radius_unit = EXCLUDED.custom_place_radius_unit,
                custom_efficiency_display = EXCLUDED.custom_efficiency_display,
                updated_at = now()",
        )
        .bind(auth.user_id)
        .bind(&units.mode)
        .bind(distance_unit)
        .bind(temperature_unit)
        .bind(&units.distance_unit)
        .bind(&units.speed_unit)
        .bind(&units.temperature_unit)
        .bind(&units.pressure_unit)
        .bind(&units.altitude_unit)
        .bind(&units.place_radius_unit)
        .bind(&units.efficiency_display)
        .execute(&state.pool)
        .await?;
    }

    if let Some(theme) = theme.as_ref() {
        sqlx::query(
            "INSERT INTO riviamigo.user_preferences (
                user_id, theme_mode, theme_palette,
                theme_selection_kind, theme_builtin_id,
                theme_custom_id, theme_custom_revision, theme_etag_version, updated_at
             )
             VALUES ($1, $2, $3, 'builtin', $3, NULL, NULL, 1, now())
             ON CONFLICT (user_id) DO UPDATE SET
                theme_mode = EXCLUDED.theme_mode,
                theme_palette = EXCLUDED.theme_palette,
                theme_selection_kind = CASE
                    WHEN riviamigo.user_preferences.theme_palette = EXCLUDED.theme_palette
                    THEN riviamigo.user_preferences.theme_selection_kind
                    ELSE 'builtin'
                END,
                theme_builtin_id = CASE
                    WHEN riviamigo.user_preferences.theme_palette = EXCLUDED.theme_palette
                    THEN riviamigo.user_preferences.theme_builtin_id
                    ELSE EXCLUDED.theme_palette
                END,
                theme_custom_id = CASE
                    WHEN riviamigo.user_preferences.theme_palette = EXCLUDED.theme_palette
                    THEN riviamigo.user_preferences.theme_custom_id
                    ELSE NULL
                END,
                theme_custom_revision = CASE
                    WHEN riviamigo.user_preferences.theme_palette = EXCLUDED.theme_palette
                    THEN riviamigo.user_preferences.theme_custom_revision
                    ELSE NULL
                END,
                theme_etag_version = riviamigo.user_preferences.theme_etag_version + 1,
                updated_at = now()",
        )
        .bind(auth.user_id)
        .bind(&theme.mode)
        .bind(&theme.palette)
        .execute(&state.pool)
        .await?;
    }

    tracing::debug!(
        user_id = %auth.user_id,
        units_updated,
        theme_updated,
        "preferences updated"
    );
    get_preferences(State(state), auth).await
}

async fn update_map_style(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<MapStyleUpdateBody>,
) -> Result<Json<MapStyleResponse>, AppError> {
    if !is_valid_map_style(&body.map_style) {
        return Err(AppError::Validation("invalid map style".into()));
    }
    sqlx::query(
        "INSERT INTO riviamigo.user_preferences (user_id, map_style, updated_at) \
         VALUES ($1, $2, now()) \
         ON CONFLICT (user_id) DO UPDATE SET map_style = EXCLUDED.map_style, updated_at = now()",
    )
    .bind(auth.user_id)
    .bind(&body.map_style)
    .execute(&state.pool)
    .await?;
    tracing::debug!(user_id = %auth.user_id, "map style updated");
    Ok(Json(MapStyleResponse {
        map_style: body.map_style,
    }))
}

async fn update_ownership_preference(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<OwnershipPreferenceBody>,
) -> Result<Json<OwnershipPreferenceBody>, AppError> {
    sqlx::query(
        "INSERT INTO riviamigo.user_preferences (user_id, ownership_enabled, updated_at) \
         VALUES ($1, $2, now()) \
         ON CONFLICT (user_id) DO UPDATE SET ownership_enabled = EXCLUDED.ownership_enabled, updated_at = now()",
    )
    .bind(auth.user_id)
    .bind(body.ownership_enabled)
    .execute(&state.pool)
    .await?;
    tracing::debug!(
        user_id = %auth.user_id,
        ownership_enabled = body.ownership_enabled,
        "ownership preference updated"
    );
    Ok(Json(body))
}

async fn update_overview_view(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<OverviewViewBody>,
) -> Result<Json<OverviewViewBody>, AppError> {
    if !is_valid_overview_view(&body.overview_view) {
        return Err(AppError::Validation("invalid overview view".into()));
    }
    sqlx::query(
        "INSERT INTO riviamigo.user_preferences (user_id, overview_view, updated_at) \
         VALUES ($1, $2, now()) \
         ON CONFLICT (user_id) DO UPDATE SET overview_view = EXCLUDED.overview_view, updated_at = now()",
    )
    .bind(auth.user_id)
    .bind(&body.overview_view)
    .execute(&state.pool)
    .await?;
    tracing::debug!(user_id = %auth.user_id, "overview view updated");
    Ok(Json(body))
}

async fn update_overview_map_expanded(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<OverviewMapExpandedBody>,
) -> Result<Json<OverviewMapExpandedBody>, AppError> {
    sqlx::query(
        "INSERT INTO riviamigo.user_preferences (user_id, overview_map_expanded, updated_at) \
         VALUES ($1, $2, now()) \
         ON CONFLICT (user_id) DO UPDATE SET overview_map_expanded = EXCLUDED.overview_map_expanded, updated_at = now()",
    )
    .bind(auth.user_id)
    .bind(body.overview_map_expanded)
    .execute(&state.pool)
    .await?;
    tracing::debug!(
        user_id = %auth.user_id,
        overview_map_expanded = body.overview_map_expanded,
        "overview map expanded updated"
    );
    Ok(Json(body))
}

async fn update_trips_view(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<TripsViewBody>,
) -> Result<Json<TripsViewBody>, AppError> {
    if !is_valid_trips_view(&body.trips_view) {
        return Err(AppError::Validation("invalid trips view".into()));
    }
    sqlx::query(
        "INSERT INTO riviamigo.user_preferences (user_id, trips_view, updated_at) \
         VALUES ($1, $2, now()) \
         ON CONFLICT (user_id) DO UPDATE SET trips_view = EXCLUDED.trips_view, updated_at = now()",
    )
    .bind(auth.user_id)
    .bind(&body.trips_view)
    .execute(&state.pool)
    .await?;
    tracing::debug!(user_id = %auth.user_id, "trips view updated");
    Ok(Json(body))
}

async fn update_overview_vehicle_style(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<OverviewVehicleStyleBody>,
) -> Result<Json<OverviewVehicleStyleBody>, AppError> {
    if !is_valid_overview_vehicle_style(&body.overview_vehicle_style) {
        return Err(AppError::Validation(
            "invalid overview vehicle style".into(),
        ));
    }
    sqlx::query(
        "INSERT INTO riviamigo.user_preferences (user_id, overview_vehicle_style, updated_at) \
         VALUES ($1, $2, now()) \
         ON CONFLICT (user_id) DO UPDATE SET \
             overview_vehicle_style = EXCLUDED.overview_vehicle_style, updated_at = now()",
    )
    .bind(auth.user_id)
    .bind(&body.overview_vehicle_style)
    .execute(&state.pool)
    .await?;
    tracing::debug!(user_id = %auth.user_id, "overview vehicle style updated");
    Ok(Json(body))
}

/// Hide a notice for good, or show it again, for the signed-in user. Only the
/// notices in [`DISMISSIBLE_NOTICES`], and only for a vehicle the user can
/// see, which also bounds how many one user can store.
async fn update_dismissed_notice(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<DismissedNoticeBody>,
) -> Result<Json<DismissedNoticesResponse>, AppError> {
    let (key, vehicle_id) = parse_dismissed_notice(&body.notice)
        .ok_or_else(|| AppError::Validation("Unknown notice".into()))?;
    require_vehicle_read_access(&state.pool, &auth, vehicle_id).await?;
    let dismissed_notices = if body.dismissed {
        // An earlier hide keeps its time.
        sqlx::query_scalar::<_, serde_json::Value>(
            "INSERT INTO riviamigo.user_preferences (user_id, dismissed_notices, updated_at) \
             VALUES ($1, jsonb_build_object($2::text, to_jsonb(now())), now()) \
             ON CONFLICT (user_id) DO UPDATE \
                 SET dismissed_notices = EXCLUDED.dismissed_notices \
                         || riviamigo.user_preferences.dismissed_notices, \
                     updated_at = now() \
             RETURNING dismissed_notices",
        )
    } else {
        sqlx::query_scalar::<_, serde_json::Value>(
            "INSERT INTO riviamigo.user_preferences (user_id, updated_at) \
             VALUES ($1, now()) \
             ON CONFLICT (user_id) DO UPDATE \
                 SET dismissed_notices = riviamigo.user_preferences.dismissed_notices - $2::text, \
                     updated_at = now() \
             RETURNING dismissed_notices",
        )
    }
    .bind(auth.user_id)
    .bind(&key)
    .fetch_one(&state.pool)
    .await?;
    tracing::debug!(
        user_id = %auth.user_id,
        notice = %key,
        dismissed = body.dismissed,
        "notice visibility updated"
    );
    Ok(Json(DismissedNoticesResponse { dismissed_notices }))
}

async fn get_chart_favorites(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<DashboardChartFavoritesResponse>, AppError> {
    let favorites = sqlx::query_scalar::<_, serde_json::Value>(
        "SELECT COALESCE(dashboard_chart_favorites, '{}'::jsonb) FROM riviamigo.user_preferences WHERE user_id = $1",
    )
    .bind(auth.user_id)
    .fetch_optional(&state.pool)
    .await?
    .unwrap_or_else(|| serde_json::json!({}));

    Ok(Json(DashboardChartFavoritesResponse {
        chart_favorites: favorites,
    }))
}

async fn update_chart_favorite(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<DashboardChartFavoriteUpdateBody>,
) -> Result<Json<DashboardChartFavoritesResponse>, AppError> {
    if body.key.is_empty()
        || body.key.len() > 200
        || body
            .chart_id
            .as_deref()
            .is_some_and(|chart_id| chart_id.is_empty() || chart_id.len() > 120)
    {
        return Err(AppError::Validation(
            "invalid dashboard chart favorite".into(),
        ));
    }

    match body.chart_id.as_deref() {
        Some(chart_id) => {
            sqlx::query(
                "INSERT INTO riviamigo.user_preferences (user_id, dashboard_chart_favorites, updated_at)
                 VALUES ($1, jsonb_build_object($2, $3), now())
                 ON CONFLICT (user_id) DO UPDATE SET
                   dashboard_chart_favorites = COALESCE(riviamigo.user_preferences.dashboard_chart_favorites, '{}'::jsonb) || EXCLUDED.dashboard_chart_favorites,
                   updated_at = now()",
            )
            .bind(auth.user_id)
            .bind(&body.key)
            .bind(chart_id)
            .execute(&state.pool)
            .await?;
            tracing::debug!(user_id = %auth.user_id, "chart favorite updated");
        }
        None => {
            sqlx::query(
                "UPDATE riviamigo.user_preferences
                 SET dashboard_chart_favorites = dashboard_chart_favorites - $2::text,
                     updated_at = now()
                 WHERE user_id = $1 AND dashboard_chart_favorites ? $2::text",
            )
            .bind(auth.user_id)
            .bind(&body.key)
            .execute(&state.pool)
            .await?;
            tracing::debug!(user_id = %auth.user_id, "chart favorite cleared");
        }
    }

    get_chart_favorites(State(state), auth).await
}

fn default_theme_preferences() -> ThemePreferencesPayload {
    ThemePreferencesPayload {
        mode: "dark".to_string(),
        palette: "classic".to_string(),
    }
}

fn normalize_theme_payload(
    input: ThemePreferencesPayload,
) -> Result<ThemePreferencesPayload, AppError> {
    if !matches!(input.mode.as_str(), "light" | "dark" | "system") {
        return Err(AppError::Validation("invalid theme mode".to_string()));
    }
    if !matches!(input.palette.as_str(), "classic" | "rad") {
        return Err(AppError::Validation("invalid theme palette".to_string()));
    }
    Ok(input)
}

#[allow(clippy::too_many_arguments)]
fn resolved_units_payload(
    mode: &str,
    custom_distance: Option<&str>,
    custom_speed: Option<&str>,
    custom_temperature: Option<&str>,
    custom_pressure: Option<&str>,
    custom_altitude: Option<&str>,
    custom_place_radius: Option<&str>,
    custom_efficiency_display: Option<&str>,
    legacy_distance: &str,
    legacy_temperature: &str,
) -> UnitPreferencesPayload {
    match mode {
        "metric" => UnitPreferencesPayload {
            mode: "metric".to_string(),
            distance_unit: "kilometers".to_string(),
            speed_unit: "kmh".to_string(),
            temperature_unit: "celsius".to_string(),
            pressure_unit: "kpa".to_string(),
            altitude_unit: "meters".to_string(),
            place_radius_unit: "meters".to_string(),
            efficiency_display: "distance_per_energy".to_string(),
        },
        "custom" => UnitPreferencesPayload {
            mode: "custom".to_string(),
            distance_unit: custom_distance.unwrap_or("miles").to_string(),
            speed_unit: custom_speed.unwrap_or("mph").to_string(),
            temperature_unit: custom_temperature.unwrap_or("fahrenheit").to_string(),
            pressure_unit: custom_pressure.unwrap_or("psi").to_string(),
            altitude_unit: custom_altitude.unwrap_or("feet").to_string(),
            place_radius_unit: custom_place_radius.unwrap_or("feet").to_string(),
            efficiency_display: custom_efficiency_display
                .unwrap_or("distance_per_energy")
                .to_string(),
        },
        _ => {
            let is_metric = legacy_distance.eq_ignore_ascii_case("kilometers")
                || legacy_temperature.eq_ignore_ascii_case("celsius");
            if is_metric {
                UnitPreferencesPayload {
                    mode: "metric".to_string(),
                    distance_unit: "kilometers".to_string(),
                    speed_unit: "kmh".to_string(),
                    temperature_unit: "celsius".to_string(),
                    pressure_unit: "kpa".to_string(),
                    altitude_unit: "meters".to_string(),
                    place_radius_unit: "meters".to_string(),
                    efficiency_display: "distance_per_energy".to_string(),
                }
            } else {
                UnitPreferencesPayload {
                    mode: "imperial".to_string(),
                    distance_unit: "miles".to_string(),
                    speed_unit: "mph".to_string(),
                    temperature_unit: "fahrenheit".to_string(),
                    pressure_unit: "psi".to_string(),
                    altitude_unit: "feet".to_string(),
                    place_radius_unit: "feet".to_string(),
                    efficiency_display: "distance_per_energy".to_string(),
                }
            }
        }
    }
}

fn normalize_units_payload(
    input: UnitPreferencesPayload,
) -> Result<UnitPreferencesPayload, AppError> {
    let valid_mode = matches!(input.mode.as_str(), "imperial" | "metric" | "custom");
    if !valid_mode {
        return Err(AppError::Validation("invalid unit mode".to_string()));
    }
    let valid_distance = matches!(input.distance_unit.as_str(), "miles" | "kilometers");
    let valid_speed = matches!(input.speed_unit.as_str(), "mph" | "kmh");
    let valid_temp = matches!(input.temperature_unit.as_str(), "fahrenheit" | "celsius");
    let valid_pressure = matches!(input.pressure_unit.as_str(), "psi" | "kpa");
    let valid_altitude = matches!(input.altitude_unit.as_str(), "feet" | "meters");
    let valid_radius = matches!(input.place_radius_unit.as_str(), "feet" | "meters");
    let valid_eff = matches!(
        input.efficiency_display.as_str(),
        "distance_per_energy" | "energy_per_distance"
    );
    if !(valid_distance
        && valid_speed
        && valid_temp
        && valid_pressure
        && valid_altitude
        && valid_radius
        && valid_eff)
    {
        return Err(AppError::Validation(
            "invalid unit preference value".to_string(),
        ));
    }
    Ok(input)
}

fn is_valid_map_style(value: &str) -> bool {
    matches!(
        value,
        "follow-theme" | "positron" | "bright" | "liberty" | "dark" | "fiord" | "3d"
    )
}

// ── helpers ───────────────────────────────────────────────────────────────────

fn argon2_hash(password: &str) -> Result<String, AppError> {
    use argon2::{
        password_hash::{rand_core::OsRng, PasswordHasher, SaltString},
        Argon2,
    };
    let salt = SaltString::generate(&mut OsRng);
    Ok(Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map_err(|e| AppError::Internal(anyhow::anyhow!("hash error: {e}")))?
        .to_string())
}

fn verify_password(password: &str, hash: &str) -> Result<(), AppError> {
    use argon2::{
        password_hash::{PasswordHash, PasswordVerifier},
        Argon2,
    };
    let parsed = PasswordHash::new(hash).map_err(|error| {
        tracing::error!(error = %error, "stored password hash is malformed");
        AppError::Unauthorized
    })?;
    Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .map_err(|_| AppError::Unauthorized)
}

fn sha2_hash(token: &str) -> Vec<u8> {
    use sha2::{Digest, Sha256};
    Sha256::digest(token.as_bytes()).to_vec()
}

fn refresh_cookie(value: &str, max_age: u64, allow_insecure: bool) -> String {
    let secure = if allow_insecure { "" } else { "; Secure" };
    format!(
        "refresh_token={value}; HttpOnly{secure}; SameSite=Lax; Path=/v1/auth; Max-Age={max_age}"
    )
}

fn oidc_state_cookie(value: &str, max_age: u64, allow_insecure: bool) -> String {
    let secure = if allow_insecure { "" } else { "; Secure" };
    format!("oidc_state={value}; HttpOnly{secure}; SameSite=Lax; Path=/v1/auth; Max-Age={max_age}")
}

async fn issue_refresh_token<'e, E>(executor: E, user_id: Uuid) -> Result<String, AppError>
where
    E: Executor<'e, Database = Postgres>,
{
    Ok(issue_new_session(executor, user_id).await?.0)
}

fn random_refresh_token() -> String {
    use rand::Rng;
    (0..48)
        .map(|_| rand::thread_rng().sample(rand::distributions::Alphanumeric) as char)
        .collect()
}

async fn issue_new_session<'e, E>(executor: E, user_id: Uuid) -> Result<(String, Uuid), AppError>
where
    E: Executor<'e, Database = Postgres>,
{
    let raw = random_refresh_token();
    let sid = Uuid::new_v4();
    let hash = sha2_hash(&raw);
    let expires_at = chrono::Utc::now() + chrono::Duration::days(30);
    let issued = sqlx::query(
        "WITH account AS MATERIALIZED (
             SELECT id FROM riviamigo.users WHERE id=$2 AND NOT is_disabled FOR SHARE
         ), family AS (
             INSERT INTO riviamigo.session_families(id,user_id)
               SELECT $4,id FROM account RETURNING id
         ) INSERT INTO riviamigo.refresh_tokens(token_hash,user_id,expires_at,family_id)
           SELECT $1,$2,$3,id FROM family",
    )
    .bind(hash.as_slice())
    .bind(user_id)
    .bind(expires_at)
    .bind(sid)
    .execute(executor)
    .await?;
    if issued.rows_affected() != 1 {
        return Err(AppError::Unauthorized);
    }
    Ok((raw, sid))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_listed_notices_for_a_vehicle_can_be_hidden() {
        let vehicle = Uuid::new_v4();
        assert_eq!(
            parse_dismissed_notice(&format!("rivian-role-unknown:{vehicle}")),
            Some((format!("rivian-role-unknown:{vehicle}"), vehicle))
        );
        // Stored in one form, whatever case the client sent.
        let upper = format!(
            "rivian-driver-account:{}",
            vehicle.to_string().to_uppercase()
        );
        assert_eq!(
            parse_dismissed_notice(&upper),
            Some((format!("rivian-driver-account:{vehicle}"), vehicle))
        );
        assert_eq!(
            parse_dismissed_notice(&format!("app-update:{vehicle}")),
            None
        );
        assert_eq!(
            parse_dismissed_notice("rivian-role-unknown:not-a-vehicle"),
            None
        );
        assert_eq!(parse_dismissed_notice("rivian-role-unknown"), None);
    }

    #[test]
    fn public_oidc_requires_a_first_owner() {
        assert!(!oidc_public_start_available(false));
        assert!(oidc_public_start_available(true));
    }
    use axum::body::Body;
    use http::{Request, StatusCode};
    use tower::ServiceExt; // for `oneshot`

    #[test]
    fn register_body_keeps_setup_token_additive() {
        let legacy: RegisterBody = serde_json::from_value(serde_json::json!({
            "email": "owner@example.test",
            "password": "correct-password"
        }))
        .expect("legacy registration body");
        assert!(legacy.setup_token.is_none());

        let protected: RegisterBody = serde_json::from_value(serde_json::json!({
            "email": "owner@example.test",
            "password": "correct-password",
            "setup_token": "not-an-actual-secret"
        }))
        .expect("protected registration body");
        assert!(protected.setup_token.is_some());
    }

    #[test]
    fn setup_response_serializes_additive_proof_flags() {
        let value = serde_json::to_value(SetupResponse {
            setup_required: true,
            setup_proof_required: true,
            setup_proof_available: false,
            secure_session_cookies: true,
        })
        .expect("setup response serializes");
        assert_eq!(value["setup_required"], true);
        assert_eq!(value["setup_proof_required"], true);
        assert_eq!(value["setup_proof_available"], false);
        assert_eq!(value["secure_session_cookies"], true);
    }

    #[test]
    fn theme_preferences_default_to_classic_dark() {
        let value = serde_json::to_value(default_theme_preferences()).expect("theme defaults");
        assert_eq!(value["mode"], "dark");
        assert_eq!(value["palette"], "classic");
    }

    #[test]
    fn theme_preferences_validate_mode_and_palette_independently() {
        let valid = normalize_theme_payload(ThemePreferencesPayload {
            mode: "system".into(),
            palette: "rad".into(),
        })
        .expect("valid theme preference");
        assert_eq!(valid.mode, "system");
        assert_eq!(valid.palette, "rad");

        assert!(normalize_theme_payload(ThemePreferencesPayload {
            mode: "sepia".into(),
            palette: "classic".into(),
        })
        .is_err());
        assert!(normalize_theme_payload(ThemePreferencesPayload {
            mode: "dark".into(),
            palette: "neon".into(),
        })
        .is_err());
    }

    // ── helpers ──────────────────────────────────────────────────────────────

    /// Build a full router backed by a real database.
    /// Reads DATABASE_URL + REDIS_URL from the environment (set in CI).
    async fn make_app() -> axum::Router {
        use crate::middleware::auth::JwtKeys;
        use std::sync::Arc;
        let database_url =
            std::env::var("DATABASE_URL").expect("DATABASE_URL must be set for integration tests");
        let redis_url = std::env::var("REDIS_URL").unwrap_or_else(|_| "redis://127.0.0.1/".into());

        let pool = crate::db::pool::create_pool(&database_url)
            .await
            .expect("create_pool");
        let redis = redis::Client::open(redis_url).expect("redis client");

        let (private_pem, public_pem) = generate_test_rsa_keys();
        let jwt_keys = Arc::new(JwtKeys::new(&private_pem, &public_pem).expect("jwt keys"));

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
                .join("riviamigo-route-test-vehicle-images")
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

    /// Generate an RSA-2048 key pair in PEM format for testing.
    fn generate_test_rsa_keys() -> (String, String) {
        let keys = crate::keys::generate_keys().expect("generate test keys");
        (keys.jwt_private_pem, keys.jwt_public_pem)
    }

    /// Send a POST request with a JSON body.
    async fn post_json(
        app: axum::Router,
        uri: &str,
        body: serde_json::Value,
    ) -> axum::response::Response {
        let req = Request::builder()
            .method("POST")
            .uri(uri)
            .header("content-type", "application/json")
            .body(Body::from(serde_json::to_vec(&body).unwrap()))
            .unwrap();
        app.oneshot(req).await.unwrap()
    }

    /// Send a GET request.
    async fn get(app: axum::Router, uri: &str) -> axum::response::Response {
        let req = Request::builder()
            .method("GET")
            .uri(uri)
            .body(Body::empty())
            .unwrap();
        app.oneshot(req).await.unwrap()
    }

    async fn seed_oidc_callback_transaction(transaction: &oidc::Transaction) {
        let redis_url = std::env::var("REDIS_URL").unwrap_or_else(|_| "redis://127.0.0.1/".into());
        let client = redis::Client::open(redis_url).expect("redis client");
        let mut connection = client
            .get_multiplexed_async_connection()
            .await
            .expect("redis connection");
        connection
            .set_ex::<_, _, ()>(
                format!("riviamigo:oidc:tx:{}", transaction.state),
                serde_json::to_string(transaction).expect("serialize OIDC transaction"),
                600,
            )
            .await
            .expect("seed OIDC transaction");
    }

    async fn oidc_callback_request(
        app: axum::Router,
        uri: &str,
        cookie: Option<&str>,
    ) -> axum::response::Response {
        let mut request = Request::builder().method("GET").uri(uri);
        if let Some(cookie) = cookie {
            request = request.header("cookie", format!("oidc_state={cookie}"));
        }
        app.oneshot(request.body(Body::empty()).unwrap())
            .await
            .unwrap()
    }

    async fn login_access_token(app: axum::Router, email: &str) -> String {
        let resp = post_json(
            app,
            "/v1/auth/login",
            serde_json::json!({ "email": email, "password": "correctpassword123" }),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let body = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        serde_json::from_slice::<serde_json::Value>(&body).unwrap()["access_token"]
            .as_str()
            .expect("login should return an access token")
            .to_string()
    }

    async fn get_authenticated(
        app: axum::Router,
        uri: &str,
        access_token: &str,
    ) -> serde_json::Value {
        let req = Request::builder()
            .method("GET")
            .uri(uri)
            .header("authorization", format!("Bearer {access_token}"))
            .body(Body::empty())
            .unwrap();
        let resp = app.oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        serde_json::from_slice(&body).unwrap()
    }

    async fn put_authenticated(
        app: axum::Router,
        uri: &str,
        access_token: &str,
        payload: serde_json::Value,
    ) -> serde_json::Value {
        let req = Request::builder()
            .method("PUT")
            .uri(uri)
            .header("authorization", format!("Bearer {access_token}"))
            .header("content-type", "application/json")
            .body(Body::from(serde_json::to_vec(&payload).unwrap()))
            .unwrap();
        let resp = app.oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        serde_json::from_slice(&body).unwrap()
    }

    async fn seed_test_user(email: &str, password: &str) {
        let database_url =
            std::env::var("DATABASE_URL").expect("DATABASE_URL must be set for integration tests");
        let pool = crate::db::pool::create_pool(&database_url)
            .await
            .expect("create_pool");
        let password_hash = argon2_hash(password).expect("hash test password");
        sqlx::query(
            "INSERT INTO riviamigo.users (email, password_hash, role) VALUES ($1, $2, 'user')",
        )
        .bind(email)
        .bind(password_hash)
        .execute(&pool)
        .await
        .expect("seed test user");
    }

    async fn delete_test_user(email: &str) {
        let database_url =
            std::env::var("DATABASE_URL").expect("DATABASE_URL must be set for integration tests");
        let pool = crate::db::pool::create_pool(&database_url)
            .await
            .expect("create_pool");
        sqlx::query("DELETE FROM riviamigo.users WHERE email = $1")
            .bind(email)
            .execute(&pool)
            .await
            .expect("delete test user");
    }

    fn test_oidc_settings(
        auto_signup: bool,
        auto_link_verified_email: bool,
    ) -> authentication_settings::EffectiveAuthenticationSettings {
        authentication_settings::EffectiveAuthenticationSettings {
            oidc_enabled: true,
            password_login_enabled: true,
            issuer_url: Some("https://issuer.example".into()),
            public_base_url: Some("https://riviamigo.example".into()),
            client_id: Some("client".into()),
            client_secret: Some("secret".into()),
            button_label: "Sign in with SSO".into(),
            scopes: "openid email profile".into(),
            token_auth_method: "auto".into(),
            auto_signup,
            auto_link_verified_email,
            oidc_auto_login: false,
            allowed_email_domains: vec!["example.com".into()],
            required_claim_name: None,
            required_claim_value: None,
        }
    }

    fn test_oidc_transaction() -> oidc::Transaction {
        oidc::Transaction {
            state: "state".into(),
            browser_binding: "binding".into(),
            nonce: "nonce".into(),
            verifier: "verifier".into(),
            return_to: "/".into(),
            user_id: None,
            link: false,
            pending_password_hash: None,
            invitation_id: None,
        }
    }

    fn test_oidc_identity(email: &str) -> oidc::VerifiedIdentity {
        oidc::VerifiedIdentity {
            issuer: "https://issuer.example".into(),
            subject: Uuid::new_v4().to_string(),
            email: Some(email.into()),
            email_verified: true,
            claims: serde_json::json!({}),
        }
    }

    // ── pure unit tests (no DB needed) ───────────────────────────────────────

    #[test]
    fn map_style_validation_accepts_only_the_public_preference_union() {
        for style in [
            "follow-theme",
            "positron",
            "bright",
            "liberty",
            "dark",
            "fiord",
            "3d",
        ] {
            assert!(is_valid_map_style(style));
        }
        assert!(!is_valid_map_style("satellite"));
        assert!(!is_valid_map_style(""));
    }

    #[test]
    fn register_validation_rejects_empty_email() {
        let email = "";
        let password = "strongpassword123";
        assert!(
            email.is_empty() || !password_meets_minimum(password),
            "expected validation to fire for empty email"
        );
    }

    #[test]
    fn register_validation_rejects_short_password() {
        let email = "user@example.com";
        let password = "short";
        assert!(
            email.is_empty() || !password_meets_minimum(password),
            "expected validation to fire for short password"
        );
    }

    #[test]
    fn register_validation_passes_for_valid_input() {
        let email = "user@example.com";
        let password = "strongpass123";
        assert!(
            !(email.is_empty() || !password_meets_minimum(password)),
            "valid input should not trigger validation error"
        );
    }

    #[test]
    fn password_minimum_is_twelve_characters() {
        assert!(!password_meets_minimum("elevenchars"));
        assert!(password_meets_minimum("twelve-chars"));
    }

    #[test]
    fn refresh_cookie_format_contains_httponly() {
        let cookie = refresh_cookie("mytoken", 3600, false);
        assert!(cookie.contains("HttpOnly"), "cookie must be HttpOnly");
        assert!(
            cookie.contains("SameSite=Lax"),
            "cookie must have SameSite=Lax"
        );
        assert!(
            cookie.contains("refresh_token=mytoken"),
            "cookie must contain token value"
        );
        assert!(cookie.contains("Max-Age=3600"), "cookie must set Max-Age");
        assert!(cookie.contains("Secure"), "cookies are secure by default");
    }

    #[test]
    fn refresh_cookie_omits_secure_only_for_explicitly_allowed_lan_http_auth() {
        let cookie = refresh_cookie("mytoken", 3600, true);
        assert!(!cookie.contains("Secure"));
        assert!(cookie.contains("HttpOnly"));
        assert!(cookie.contains("SameSite=Lax"));
    }

    #[test]
    fn refresh_cookie_clear_sets_zero_max_age() {
        let cookie = refresh_cookie("", 0, false);
        assert!(
            cookie.contains("Max-Age=0"),
            "clearing cookie must set Max-Age=0"
        );
        assert!(
            cookie.contains("refresh_token="),
            "clearing cookie must have empty value"
        );
    }

    #[test]
    fn oidc_callback_success_response_preserves_both_session_cookies() {
        let response = oidc_callback_success_response("issued-refresh", "/dashboard", false);
        let cookies: Vec<&str> = response
            .headers()
            .get_all(SET_COOKIE)
            .iter()
            .map(|value| value.to_str().expect("Set-Cookie is valid ASCII"))
            .collect();

        assert_eq!(response.status(), StatusCode::SEE_OTHER);
        assert_eq!(response.headers().get("location").unwrap(), "/dashboard");
        assert_eq!(cookies.len(), 2);
        assert_eq!(
            cookies
                .iter()
                .filter(|cookie| cookie.starts_with("refresh_token="))
                .count(),
            1
        );
        assert_eq!(
            cookies
                .iter()
                .filter(|cookie| cookie.starts_with("oidc_state="))
                .count(),
            1
        );
        assert!(cookies.iter().any(|cookie| {
            cookie.starts_with("refresh_token=issued-refresh;")
                && cookie.contains("Max-Age=2592000")
        }));
        assert!(cookies
            .iter()
            .any(|cookie| cookie.starts_with("oidc_state=;") && cookie.contains("Max-Age=0")));
    }

    #[test]
    fn oidc_state_cookie_is_secure_by_default() {
        let cookie = oidc_state_cookie("binding", 600, false);
        assert!(cookie.contains("HttpOnly"));
        assert!(cookie.contains("Secure"));
        assert!(cookie.contains("SameSite=Lax"));
        assert!(cookie.contains("Path=/v1/auth"));
    }

    #[test]
    fn oidc_state_cookie_allows_explicit_http_development() {
        let cookie = oidc_state_cookie("binding", 600, true);
        assert!(!cookie.contains("Secure"));
        assert!(cookie.contains("HttpOnly"));
        assert!(cookie.contains("SameSite=Lax"));
    }

    #[test]
    fn sha2_hash_is_deterministic() {
        let h1 = sha2_hash("hello");
        let h2 = sha2_hash("hello");
        assert_eq!(h1, h2);
    }

    #[test]
    fn sha2_hash_differs_for_different_inputs() {
        let h1 = sha2_hash("hello");
        let h2 = sha2_hash("world");
        assert_ne!(h1, h2);
    }

    #[test]
    fn argon2_hash_and_verify_roundtrip() {
        let password = "supersecretpassword";
        let hash = argon2_hash(password).expect("hash should succeed");
        assert!(verify_password(password, &hash).is_ok());
    }

    #[test]
    fn verify_password_rejects_wrong_password() {
        let hash = argon2_hash("correctpassword").expect("hash");
        assert!(verify_password("wrongpassword", &hash).is_err());
    }

    // ── integration tests (require DATABASE_URL) ─────────────────────────────
    // Run with: cargo test -- --ignored

    #[tokio::test]
    #[ignore = "requires DATABASE_URL and REDIS_URL"]
    async fn oidc_callback_wrong_browser_cookie_consumes_the_one_time_transaction() {
        let mut transaction = test_oidc_transaction();
        transaction.state = format!("wrong-cookie-{}", Uuid::new_v4());
        transaction.browser_binding = oidc::browser_binding("expected-browser");
        seed_oidc_callback_transaction(&transaction).await;
        let app = make_app().await;

        let wrong_cookie = oidc_callback_request(
            app.clone(),
            &format!("/v1/auth/oidc/callback?state={}", transaction.state),
            Some("different-browser"),
        )
        .await;
        assert_eq!(wrong_cookie.status(), StatusCode::SEE_OTHER);
        assert_eq!(
            wrong_cookie.headers().get("location").unwrap(),
            "/login?error=oidc_failed"
        );

        let replay = oidc_callback_request(
            app,
            &format!("/v1/auth/oidc/callback?state={}", transaction.state),
            Some("expected-browser"),
        )
        .await;
        assert_eq!(replay.status(), StatusCode::SEE_OTHER);
        assert_eq!(
            replay.headers().get("location").unwrap(),
            "/login?error=oidc_expired"
        );
    }

    #[tokio::test]
    #[ignore = "requires DATABASE_URL and REDIS_URL"]
    async fn oidc_provider_denial_consumes_the_transaction_without_token_exchange() {
        let browser_cookie = "denied-browser";
        let mut transaction = test_oidc_transaction();
        transaction.state = format!("provider-denial-{}", Uuid::new_v4());
        transaction.browser_binding = oidc::browser_binding(browser_cookie);
        seed_oidc_callback_transaction(&transaction).await;
        let app = make_app().await;

        let denied = oidc_callback_request(
            app.clone(),
            &format!(
                "/v1/auth/oidc/callback?state={}&error=access_denied",
                transaction.state
            ),
            Some(browser_cookie),
        )
        .await;
        assert_eq!(denied.status(), StatusCode::SEE_OTHER);
        assert_eq!(
            denied.headers().get("location").unwrap(),
            "/login?error=oidc_denied"
        );

        let replay = oidc_callback_request(
            app,
            &format!("/v1/auth/oidc/callback?state={}", transaction.state),
            Some(browser_cookie),
        )
        .await;
        assert_eq!(replay.status(), StatusCode::SEE_OTHER);
        assert_eq!(
            replay.headers().get("location").unwrap(),
            "/login?error=oidc_expired"
        );
    }

    #[tokio::test]
    #[ignore = "requires DATABASE_URL"]
    async fn me_requires_auth() {
        let app = make_app().await;
        let resp = get(app, "/v1/auth/me").await;
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    #[ignore = "requires DATABASE_URL"]
    async fn register_fails_empty_email_http() {
        let app = make_app().await;
        let resp = post_json(
            app,
            "/v1/auth/register",
            serde_json::json!({"email": "", "password": "strongpassword123"}),
        )
        .await;
        assert!(
            resp.status() == StatusCode::UNPROCESSABLE_ENTITY
                || resp.status() == StatusCode::BAD_REQUEST,
            "expected 422 or 400, got {}",
            resp.status()
        );
    }

    #[tokio::test]
    #[ignore = "requires DATABASE_URL"]
    async fn register_fails_short_password_http() {
        let app = make_app().await;
        let resp = post_json(
            app,
            "/v1/auth/register",
            serde_json::json!({"email": "test@example.com", "password": "short"}),
        )
        .await;
        assert!(
            resp.status() == StatusCode::UNPROCESSABLE_ENTITY
                || resp.status() == StatusCode::BAD_REQUEST,
            "expected 422 or 400, got {}",
            resp.status()
        );
    }

    #[tokio::test]
    #[ignore = "requires DATABASE_URL"]
    async fn register_succeeds() {
        let app = make_app().await;
        let unique_email = format!("test_{}@example.com", uuid::Uuid::new_v4());
        let resp = post_json(
            app,
            "/v1/auth/register",
            serde_json::json!({
                "email": unique_email,
                "password": "strongpassword123"
            }),
        )
        .await;
        assert_eq!(
            resp.status(),
            StatusCode::CREATED,
            "register should return 201"
        );
        let set_cookie = resp
            .headers()
            .get("set-cookie")
            .expect("should have Set-Cookie header")
            .to_str()
            .unwrap()
            .to_string();
        assert!(
            set_cookie.contains("refresh_token="),
            "Set-Cookie should contain refresh_token"
        );
        let body_bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        let body: serde_json::Value = serde_json::from_slice(&body_bytes).unwrap();
        assert!(
            body.get("access_token").is_some(),
            "body should contain access_token"
        );
        delete_test_user(&unique_email).await;
    }

    #[tokio::test]
    #[ignore = "requires DATABASE_URL"]
    async fn login_wrong_password() {
        let unique_email = format!("test_{}@example.com", uuid::Uuid::new_v4());
        seed_test_user(&unique_email, "correctpassword123").await;
        let app = make_app().await;
        // Try to log in with wrong password
        let resp = post_json(
            app,
            "/v1/auth/login",
            serde_json::json!({
                "email": unique_email,
                "password": "wrongpassword456"
            }),
        )
        .await;
        assert_eq!(
            resp.status(),
            StatusCode::UNAUTHORIZED,
            "wrong password should return 401"
        );
        delete_test_user(&unique_email).await;
    }

    #[tokio::test]
    #[ignore = "requires DATABASE_URL"]
    async fn login_succeeds() {
        let unique_email = format!("test_{}@example.com", uuid::Uuid::new_v4());
        seed_test_user(&unique_email, "correctpassword123").await;
        let app = make_app().await;
        // Login
        let resp = post_json(
            app,
            "/v1/auth/login",
            serde_json::json!({
                "email": unique_email,
                "password": "correctpassword123"
            }),
        )
        .await;
        assert_eq!(
            resp.status(),
            StatusCode::OK,
            "valid login should return 200"
        );
        let body_bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        let body: serde_json::Value = serde_json::from_slice(&body_bytes).unwrap();
        assert!(
            body.get("access_token").is_some(),
            "login response should have access_token"
        );
        delete_test_user(&unique_email).await;
    }

    #[tokio::test]
    #[ignore = "requires DATABASE_URL"]
    async fn logout_clears_cookie() {
        let unique_email = format!("test_{}@example.com", uuid::Uuid::new_v4());
        seed_test_user(&unique_email, "correctpassword123").await;
        let app = make_app().await;

        let login_resp = post_json(
            app.clone(),
            "/v1/auth/login",
            serde_json::json!({
                "email": unique_email,
                "password": "correctpassword123"
            }),
        )
        .await;
        let set_cookie = login_resp
            .headers()
            .get("set-cookie")
            .expect("should have Set-Cookie after login")
            .to_str()
            .unwrap()
            .to_string();

        // Extract the refresh token value from the Set-Cookie header
        let token_value = set_cookie
            .split(';')
            .next()
            .and_then(|s| s.strip_prefix("refresh_token="))
            .expect("should extract refresh_token value")
            .to_string();

        // Logout
        let logout_req = Request::builder()
            .method("POST")
            .uri("/v1/auth/logout")
            .header("cookie", format!("refresh_token={token_value}"))
            .body(Body::empty())
            .unwrap();
        let logout_resp = app.clone().oneshot(logout_req).await.unwrap();
        assert_eq!(
            logout_resp.status(),
            StatusCode::NO_CONTENT,
            "logout should return 204"
        );

        // After logout, refreshing should return 401
        let refresh_req = Request::builder()
            .method("POST")
            .uri("/v1/auth/refresh")
            .header("cookie", format!("refresh_token={token_value}"))
            .body(Body::empty())
            .unwrap();
        let refresh_resp = app.clone().oneshot(refresh_req).await.unwrap();
        assert_eq!(
            refresh_resp.status(),
            StatusCode::UNAUTHORIZED,
            "refresh after logout should return 401"
        );

        let bootstrap_req = Request::builder()
            .method("POST")
            .uri("/v1/auth/bootstrap")
            .header("cookie", format!("refresh_token={token_value}"))
            .body(Body::empty())
            .unwrap();
        let bootstrap_resp = app.oneshot(bootstrap_req).await.unwrap();
        assert_eq!(
            bootstrap_resp.status(),
            StatusCode::NO_CONTENT,
            "bootstrap after logout should quietly return 204"
        );
        delete_test_user(&unique_email).await;
    }

    #[tokio::test]
    #[ignore = "requires DATABASE_URL"]
    async fn theme_preferences_round_trip_preserves_units_and_scopes_to_account() {
        let first_email = format!("theme_first_{}@example.com", uuid::Uuid::new_v4());
        let second_email = format!("theme_second_{}@example.com", uuid::Uuid::new_v4());
        seed_test_user(&first_email, "correctpassword123").await;
        seed_test_user(&second_email, "correctpassword123").await;
        let app = make_app().await;

        let first_token = login_access_token(app.clone(), &first_email).await;
        let defaults = get_authenticated(app.clone(), "/v1/auth/preferences", &first_token).await;
        assert_eq!(
            defaults["theme"],
            serde_json::json!({ "mode": "dark", "palette": "classic" })
        );

        let units = serde_json::json!({
            "units": {
                "mode": "metric",
                "distance_unit": "kilometers",
                "speed_unit": "kmh",
                "temperature_unit": "celsius",
                "pressure_unit": "kpa",
                "altitude_unit": "meters",
                "place_radius_unit": "meters",
                "efficiency_display": "distance_per_energy"
            }
        });
        put_authenticated(app.clone(), "/v1/auth/preferences", &first_token, units).await;
        let theme_only = put_authenticated(
            app.clone(),
            "/v1/auth/preferences",
            &first_token,
            serde_json::json!({ "theme": { "mode": "system", "palette": "rad" } }),
        )
        .await;
        assert_eq!(theme_only["units"]["mode"], "metric");
        assert_eq!(
            theme_only["theme"],
            serde_json::json!({ "mode": "system", "palette": "rad" })
        );

        let second_token = login_access_token(app.clone(), &second_email).await;
        let second_defaults = get_authenticated(app, "/v1/auth/preferences", &second_token).await;
        assert_eq!(
            second_defaults["theme"],
            serde_json::json!({ "mode": "dark", "palette": "classic" })
        );
        assert_eq!(second_defaults["units"]["mode"], "imperial");

        delete_test_user(&first_email).await;
        delete_test_user(&second_email).await;
    }

    #[tokio::test]
    #[ignore = "requires DATABASE_URL"]
    async fn oidc_verified_email_auto_link_requires_an_enabled_existing_user() {
        let database_url =
            std::env::var("DATABASE_URL").expect("DATABASE_URL must be set for integration tests");
        let pool = crate::db::pool::create_pool(&database_url)
            .await
            .expect("create_pool");
        let email = format!("oidc_disabled_{}@example.com", Uuid::new_v4());
        seed_test_user(&email, "correctpassword123").await;
        sqlx::query("UPDATE riviamigo.users SET is_disabled=TRUE WHERE email=$1")
            .bind(&email)
            .execute(&pool)
            .await
            .expect("disable test user");
        let identity = test_oidc_identity(&email);
        let mut broad_settings = test_oidc_settings(false, true);
        broad_settings.allowed_email_domains.clear();

        let result =
            resolve_oidc_identity(&pool, &broad_settings, &test_oidc_transaction(), &identity)
                .await;
        assert!(matches!(result, Err(AppError::Forbidden)));
        let mapping_count: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM riviamigo.user_oidc_identities WHERE issuer=$1 AND subject=$2",
        )
        .bind(&identity.issuer)
        .bind(&identity.subject)
        .fetch_one(&pool)
        .await
        .expect("count identity mappings");
        assert_eq!(mapping_count, 0);

        sqlx::query("UPDATE riviamigo.users SET is_disabled=FALSE WHERE email=$1")
            .bind(&email)
            .execute(&pool)
            .await
            .expect("enable test user");
        let linked_user =
            resolve_oidc_identity(&pool, &broad_settings, &test_oidc_transaction(), &identity)
                .await
                .expect("verified email should link an enabled account");
        let expected_user: Uuid =
            sqlx::query_scalar("SELECT id FROM riviamigo.users WHERE email=$1")
                .bind(&email)
                .fetch_one(&pool)
                .await
                .expect("load test user");
        assert_eq!(linked_user, expected_user);
        delete_test_user(&email).await;
    }

    #[tokio::test]
    #[ignore = "requires DATABASE_URL"]
    async fn oidc_auto_signup_rejects_pending_invitation_without_token() {
        let database_url =
            std::env::var("DATABASE_URL").expect("DATABASE_URL must be set for integration tests");
        let pool = crate::db::pool::create_pool(&database_url)
            .await
            .expect("create_pool");
        let owner_email = format!("oidc_owner_{}@example.com", Uuid::new_v4());
        let user_email = format!("oidc_signup_{}@example.com", Uuid::new_v4());
        let owner_hash = argon2_hash("correctpassword123").expect("hash owner password");
        let owner_id: Uuid = sqlx::query_scalar(
            "INSERT INTO riviamigo.users(email,password_hash,role) VALUES($1,$2,'super_user') RETURNING id",
        )
        .bind(&owner_email)
        .bind(owner_hash)
        .fetch_one(&pool)
        .await
        .expect("seed super user");
        let invitation_id: Uuid = sqlx::query_scalar(
            "INSERT INTO riviamigo.account_invitations(invited_by,invitee_email,token_hash,expires_at) VALUES($1,$2,$3,now()+interval '1 day') RETURNING id",
        )
        .bind(owner_id)
        .bind(&user_email)
        .bind(sha2_hash("oidc-test-invitation").as_slice())
        .fetch_one(&pool)
        .await
        .expect("seed account invitation");
        let identity = test_oidc_identity(&user_email);

        let result = resolve_oidc_identity(
            &pool,
            &test_oidc_settings(true, false),
            &test_oidc_transaction(),
            &identity,
        )
        .await;
        assert!(matches!(result, Err(AppError::Forbidden)));
        let user_count: i64 =
            sqlx::query_scalar("SELECT count(*) FROM riviamigo.users WHERE lower(email)=lower($1)")
                .bind(&user_email)
                .fetch_one(&pool)
                .await
                .expect("count blocked auto-signup account");
        assert_eq!(user_count, 0);
        let invitation: (Option<chrono::DateTime<chrono::Utc>>, Option<Uuid>) = sqlx::query_as(
            "SELECT accepted_at,created_user_id FROM riviamigo.account_invitations WHERE id=$1",
        )
        .bind(invitation_id)
        .fetch_one(&pool)
        .await
        .expect("load pending invitation");
        assert!(invitation.0.is_none());
        assert!(invitation.1.is_none());

        delete_test_user(&user_email).await;
        delete_test_user(&owner_email).await;
    }

    #[tokio::test]
    #[ignore = "requires DATABASE_URL"]
    async fn oidc_invitation_requires_matching_email_and_accepts_once_with_access_and_audit() {
        let database_url =
            std::env::var("DATABASE_URL").expect("DATABASE_URL must be set for integration tests");
        let pool = crate::db::pool::create_pool(&database_url)
            .await
            .expect("create_pool");
        let owner_email = format!("oidc_invite_owner_{}@example.com", Uuid::new_v4());
        let invitee_email = format!("oidc_invitee_{}@example.com", Uuid::new_v4());
        let owner_id: Uuid = sqlx::query_scalar(
            "INSERT INTO riviamigo.users(email,password_hash,role) VALUES($1,$2,'super_user') RETURNING id",
        )
        .bind(&owner_email)
        .bind(argon2_hash("correctpassword123").expect("hash owner password"))
        .fetch_one(&pool)
        .await
        .expect("seed owner");
        let vehicle_id: Uuid = sqlx::query_scalar(
            "INSERT INTO riviamigo.vehicles(user_id,rivian_vehicle_id,model,name) VALUES($1,$2,'R1T','Invited R1T') RETURNING id",
        )
        .bind(owner_id)
        .bind(format!("oidc-invite-{}", Uuid::new_v4()))
        .fetch_one(&pool)
        .await
        .expect("seed vehicle");
        let invitation_id: Uuid = sqlx::query_scalar(
            "INSERT INTO riviamigo.account_invitations(invited_by,invitee_email,vehicle_id,token_hash,expires_at,auth_methods) VALUES($1,$2,$3,$4,now()+interval '1 day','sso') RETURNING id",
        )
        .bind(owner_id)
        .bind(&invitee_email)
        .bind(vehicle_id)
        .bind(sha2_hash(&format!("oidc-invite-{}", Uuid::new_v4())))
        .fetch_one(&pool)
        .await
        .expect("seed SSO invitation");
        let mut wrong_identity = test_oidc_identity("other@example.com");
        assert!(matches!(
            accept_oidc_invitation(&pool, invitation_id, &wrong_identity).await,
            Err(AppError::Forbidden)
        ));
        let still_pending: bool = sqlx::query_scalar(
            "SELECT accepted_at IS NULL FROM riviamigo.account_invitations WHERE id=$1",
        )
        .bind(invitation_id)
        .fetch_one(&pool)
        .await
        .expect("pending invitation");
        assert!(still_pending);

        wrong_identity.email = Some(invitee_email.clone());
        let user_id = accept_oidc_invitation(&pool, invitation_id, &wrong_identity)
            .await
            .expect("accept SSO invitation");
        let account: (Option<String>, String) =
            sqlx::query_as("SELECT password_hash,auth_methods FROM riviamigo.users WHERE id=$1")
                .bind(user_id)
                .fetch_one(&pool)
                .await
                .expect("created account");
        assert!(account.0.is_none());
        assert_eq!(account.1, "sso");
        let linked_user: Uuid = sqlx::query_scalar(
            "SELECT user_id FROM riviamigo.user_oidc_identities WHERE issuer=$1 AND subject=$2",
        )
        .bind(&wrong_identity.issuer)
        .bind(&wrong_identity.subject)
        .fetch_one(&pool)
        .await
        .expect("linked identity");
        assert_eq!(linked_user, user_id);
        let role: String = sqlx::query_scalar(
            "SELECT role FROM riviamigo.vehicle_memberships WHERE vehicle_id=$1 AND user_id=$2",
        )
        .bind(vehicle_id)
        .bind(user_id)
        .fetch_one(&pool)
        .await
        .expect("viewer membership");
        assert_eq!(role, "viewer");
        let vehicle_settings: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM riviamigo.vehicle_user_settings WHERE vehicle_id=$1 AND user_id=$2",
        )
        .bind(vehicle_id)
        .bind(user_id)
        .fetch_one(&pool)
        .await
        .expect("vehicle settings");
        assert_eq!(vehicle_settings, 1);
        let accepted_user: Uuid = sqlx::query_scalar(
            "SELECT created_user_id FROM riviamigo.account_invitations WHERE id=$1 AND accepted_at IS NOT NULL",
        )
        .bind(invitation_id)
        .fetch_one(&pool)
        .await
        .expect("accepted invitation");
        assert_eq!(accepted_user, user_id);
        let audit_count: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM riviamigo.security_events WHERE event_type='account_invitation_accepted' AND user_id=$1",
        )
        .bind(user_id)
        .fetch_one(&pool)
        .await
        .expect("acceptance audit");
        assert_eq!(audit_count, 1);
        assert!(
            accept_oidc_invitation(&pool, invitation_id, &wrong_identity)
                .await
                .is_err()
        );

        delete_test_user(&invitee_email).await;
        delete_test_user(&owner_email).await;
    }

    #[tokio::test]
    #[ignore = "requires DATABASE_URL"]
    async fn oidc_reauthentication_sets_initial_password_and_revokes_refresh_sessions() {
        let database_url =
            std::env::var("DATABASE_URL").expect("DATABASE_URL must be set for integration tests");
        let pool = crate::db::pool::create_pool(&database_url)
            .await
            .expect("create_pool");
        let email = format!("oidc_password_{}@example.com", Uuid::new_v4());
        let user_id: Uuid = sqlx::query_scalar(
            "INSERT INTO riviamigo.users(email,password_hash,role) \
             VALUES($1,NULL,'user') RETURNING id",
        )
        .bind(&email)
        .fetch_one(&pool)
        .await
        .expect("seed passwordless user");
        sqlx::query(
            "INSERT INTO riviamigo.user_oidc_identities(user_id,issuer,subject,email) \
             VALUES($1,'https://issuer.example','linked-subject',$2)",
        )
        .bind(user_id)
        .bind(&email)
        .execute(&pool)
        .await
        .expect("seed linked identity");
        issue_refresh_token(&pool, user_id)
            .await
            .expect("seed refresh session");

        let hash = hash_password("newrecoverypassword123").expect("hash recovery password");
        set_initial_password_after_oidc(&pool, user_id, &hash, &axum::http::HeaderMap::new())
            .await
            .expect("set initial password after OIDC reauthentication");

        let stored_hash: String =
            sqlx::query_scalar("SELECT password_hash FROM riviamigo.users WHERE id=$1")
                .bind(user_id)
                .fetch_one(&pool)
                .await
                .expect("load stored password hash");
        verify_password("newrecoverypassword123", &stored_hash)
            .expect("new recovery password should verify");
        let active_refresh_sessions: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM riviamigo.refresh_tokens \
             WHERE user_id=$1 AND revoked_at IS NULL",
        )
        .bind(user_id)
        .fetch_one(&pool)
        .await
        .expect("count active refresh sessions");
        assert_eq!(active_refresh_sessions, 0);

        let second_attempt =
            set_initial_password_after_oidc(&pool, user_id, &hash, &axum::http::HeaderMap::new())
                .await;
        assert!(matches!(second_attempt, Err(AppError::Conflict(_))));

        let mut password_setup = test_oidc_transaction();
        password_setup.link = true;
        password_setup.user_id = Some(user_id);
        password_setup.pending_password_hash = Some(hash);
        let different_identity = test_oidc_identity(&email);
        let result = resolve_oidc_identity(
            &pool,
            &test_oidc_settings(false, false),
            &password_setup,
            &different_identity,
        )
        .await;
        assert!(matches!(result, Err(AppError::Forbidden)));
        let unexpected_mapping: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM riviamigo.user_oidc_identities WHERE subject=$1",
        )
        .bind(&different_identity.subject)
        .fetch_one(&pool)
        .await
        .expect("count unexpected identity mappings");
        assert_eq!(unexpected_mapping, 0);

        delete_test_user(&email).await;
    }
}
