//! Rivian authentication flow.

use std::collections::HashMap;

use crate::ingestion::rivian_poll::account_access::RivianAccess;
use crate::ingestion::session_store::RivianTokenBundle;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

const DEFAULT_GATEWAY_URL: &str = "https://rivian.com/api/gql/gateway/graphql";
const APOLLO_CLIENT_NAME: &str = "com.rivian.ios.consumer-apollo-ios";
const USER_AGENT: &str = "RivianApp/707 CFNetwork/1237 Darwin/20.4.0";

#[derive(Debug, thiserror::Error)]
pub enum RivianAuthError {
    #[error("Invalid credentials")]
    InvalidCredentials,
    #[error("Invalid OTP")]
    InvalidOtp,
    #[error("Network error: {0}")]
    Network(#[from] reqwest::Error),
    #[error("Unexpected response: {0}")]
    UnexpectedResponse(String),
}

async fn bounded_json<T: serde::de::DeserializeOwned>(
    response: reqwest::Response,
) -> Result<T, RivianAuthError> {
    let limit = crate::services::outbound::operator_security()
        .map_err(|_| {
            RivianAuthError::UnexpectedResponse("invalid response limit configuration".into())
        })?
        .rivian_max_response_bytes;
    crate::services::outbound::read_json(response, limit, "Rivian provider")
        .await
        .map_err(|error| {
            // The caller reports the generic message; keep the cause here.
            tracing::debug!(error = %error, "rivian response rejected");
            RivianAuthError::UnexpectedResponse(
                "Rivian response invalid or exceeded the byte limit".into(),
            )
        })
}

#[derive(Debug, Clone)]
pub struct RivianOtpChallenge {
    pub email: String,
    pub otp_token: String,
    pub csrf_token: String,
    pub app_session_token: String,
}

pub enum LoginResult {
    Authenticated(RivianTokenBundle),
    OtpRequired(RivianOtpChallenge),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RivianVehicleSummary {
    pub id: String,
    pub name: Option<String>,
    pub vin: Option<String>,
    pub model: Option<String>,
    pub model_year: Option<i32>,
    /// The account's role on the vehicle, when Rivian said.
    #[serde(default)]
    pub access: Option<RivianAccess>,
    /// Rivian listed the vehicle but refused to name the account's role
    /// ("User is unauthenticated" without the `UNAUTHENTICATED` code), in the
    /// session that was just signed in. A keyless Authorized Driver account
    /// looks like this (#201), so the web app points the person to the guide
    /// for declaring it. Never set when Rivian named the role.
    #[serde(default)]
    pub access_refused: bool,
}

/// What Rivian answered to the role request.
#[derive(Debug, PartialEq, Eq)]
pub enum RoleRead {
    /// The roles Rivian listed, by vehicle id.
    Listed(HashMap<String, RivianAccess>),
    /// Rivian refused the request for this account (see
    /// [`RivianVehicleSummary::access_refused`]); the session itself is fine.
    Refused,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RivianVehicleImage {
    pub order_id: Option<String>,
    pub vehicle_id: Option<String>,
    pub url: String,
    pub extension: Option<String>,
    pub resolution: Option<String>,
    pub size: Option<String>,
    pub design: Option<String>,
    pub placement: Option<String>,
    pub overlays: serde_json::Value,
    pub source: String,
    pub vehicle_version: String,
}

#[derive(Debug, Deserialize)]
struct LoginResponse {
    data: Option<LoginData>,
    errors: Option<Vec<GqlError>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoginData {
    login: Option<LoginPayload>,
    #[serde(rename = "loginWithOTP")]
    login_with_otp: Option<LoginPayload>,
    #[serde(rename = "createCsrfToken")]
    create_csrf_token: Option<CreateCsrfTokenPayload>,
}

// ── CSRF session refresh ─────────────────────────────────────────────────────

/// Refresh the CSRF and app-session tokens while keeping the existing access,
/// refresh, and user-session tokens unchanged.
///
/// This mirrors what the Home Assistant Rivian integration does on
/// `RivianExpiredTokenError`: call `createCsrfToken` to obtain a fresh
/// short-lived session, then retry the failing request.  The access token
/// itself is long-lived; only the CSRF/app-session pair needs periodic renewal.
/// If the access token is truly invalid, the retried request will fail with an
/// unauthenticated error and the caller is responsible for marking `needs_reauth`.
pub async fn rivian_refresh_csrf(
    client: &reqwest::Client,
    tokens: &RivianTokenBundle,
) -> Result<RivianTokenBundle, RivianAuthError> {
    let session = create_csrf_session(client).await?;
    Ok(RivianTokenBundle {
        access_token: tokens.access_token.clone(),
        refresh_token: tokens.refresh_token.clone(),
        user_session_token: tokens.user_session_token.clone(),
        app_session_token: session.app_session_token,
        csrf_token: session.csrf_token,
        created_at: tokens.created_at,
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoginPayload {
    #[serde(rename = "__typename")]
    typename: Option<String>,
    access_token: Option<String>,
    refresh_token: Option<String>,
    user_session_token: Option<String>,
    otp_token: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GqlError {
    message: String,
    extensions: Option<GqlErrorExtensions>,
}

#[derive(Debug, Deserialize)]
struct GqlErrorExtensions {
    code: Option<String>,
    reason: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateCsrfTokenPayload {
    csrf_token: String,
    app_session_token: String,
}

#[derive(Debug, Deserialize)]
struct UserInfoResponse {
    data: Option<UserInfoData>,
    errors: Option<Vec<GqlError>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UserInfoData {
    current_user: Option<CurrentUser>,
}

#[derive(Debug, Deserialize)]
struct CurrentUser {
    vehicles: Option<Vec<UserVehicle>>,
}

#[derive(Debug, Deserialize)]
struct UserVehicle {
    id: String,
    vin: Option<String>,
    name: Option<String>,
    vehicle: Option<UserVehicleDetails>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UserVehicleDetails {
    model: Option<String>,
}

#[derive(Debug, Deserialize)]
struct VehicleRolesResponse {
    data: Option<VehicleRolesData>,
    errors: Option<Vec<GqlError>>,
}

/// The `data` of a [`VEHICLE_ROLES_QUERY`] response.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VehicleRolesData {
    current_user: Option<VehicleRolesUser>,
}

impl VehicleRolesData {
    /// The account's access to each vehicle Rivian lists with a known role.
    pub fn access_by_vehicle(self) -> HashMap<String, RivianAccess> {
        self.current_user
            .and_then(|user| user.vehicles)
            .unwrap_or_default()
            .into_iter()
            .filter_map(|vehicle| {
                let access =
                    RivianAccess::from_roles(vehicle.roles.as_deref().unwrap_or_default())?;
                Some((vehicle.id, access))
            })
            .collect()
    }
}

/// Lists the account's roles (`primary-owner`, `driver`) on each vehicle.
pub const VEHICLE_ROLES_QUERY: &str = r#"
      query getUserInfo {
        currentUser {
          vehicles {
            id
            roles
          }
        }
      }
    "#;

#[derive(Debug, Deserialize)]
struct VehicleRolesUser {
    vehicles: Option<Vec<VehicleRoles>>,
}

#[derive(Debug, Deserialize)]
struct VehicleRoles {
    id: String,
    #[serde(default)]
    roles: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VehicleImagesResponse {
    data: Option<VehicleImagesData>,
    errors: Option<Vec<GqlError>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VehicleImagesData {
    get_vehicle_order_mobile_images: Option<Vec<VehicleMobileImage>>,
    get_vehicle_mobile_images: Option<Vec<VehicleMobileImage>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VehicleMobileImage {
    order_id: Option<String>,
    vehicle_id: Option<String>,
    url: String,
    extension: Option<String>,
    resolution: Option<String>,
    size: Option<String>,
    design: Option<String>,
    placement: Option<String>,
    overlays: Option<serde_json::Value>,
}

struct CsrfSession {
    csrf_token: String,
    app_session_token: String,
}

pub async fn rivian_login(
    client: &reqwest::Client,
    email: &str,
    password: &str,
) -> Result<LoginResult, RivianAuthError> {
    let session = create_csrf_session(client).await?;
    let query = r#"
      mutation Login($email: String!, $password: String!) {
        login(email: $email, password: $password) {
          __typename
          ... on MobileLoginResponse {
            accessToken
            refreshToken
            userSessionToken
          }
          ... on MobileMFALoginResponse {
            otpToken
          }
        }
      }
    "#;

    let resp = post_graphql(
        client,
        serde_json::json!({
            "operationName": "Login",
            "query": query,
            "variables": { "email": email, "password": password }
        }),
        Some(&session),
    )
    .await?;

    if let Some(errors) = resp.errors {
        if !errors.is_empty() {
            return Err(map_login_errors(errors));
        }
    }

    let payload = resp
        .data
        .and_then(|d| d.login)
        .ok_or_else(|| RivianAuthError::UnexpectedResponse("empty login payload".into()))?;

    match payload.typename.as_deref() {
        Some("MobileMFALoginResponse") => {
            tracing::debug!("rivian login verification code required");
            Ok(LoginResult::OtpRequired(RivianOtpChallenge {
                email: email.to_string(),
                otp_token: payload.otp_token.filter(|s| !s.is_empty()).ok_or_else(|| {
                    RivianAuthError::UnexpectedResponse("missing otpToken in MFA response".into())
                })?,
                csrf_token: session.csrf_token,
                app_session_token: session.app_session_token,
            }))
        }
        _ => Ok(LoginResult::Authenticated(RivianTokenBundle {
            access_token: payload
                .access_token
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    RivianAuthError::UnexpectedResponse(
                        "missing accessToken in login response".into(),
                    )
                })?,
            refresh_token: payload
                .refresh_token
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    RivianAuthError::UnexpectedResponse(
                        "missing refreshToken in login response".into(),
                    )
                })?,
            app_session_token: session.app_session_token,
            user_session_token: payload
                .user_session_token
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    RivianAuthError::UnexpectedResponse(
                        "missing userSessionToken in login response".into(),
                    )
                })?,
            csrf_token: session.csrf_token,
            created_at: chrono::Utc::now(),
        })),
    }
}

pub async fn rivian_login_otp(
    client: &reqwest::Client,
    challenge: &RivianOtpChallenge,
    otp_code: &str,
) -> Result<RivianTokenBundle, RivianAuthError> {
    let session = CsrfSession {
        csrf_token: challenge.csrf_token.clone(),
        app_session_token: challenge.app_session_token.clone(),
    };

    let query = r#"
      mutation LoginWithOTP($email: String!, $otpCode: String!, $otpToken: String!) {
        loginWithOTP(email: $email, otpCode: $otpCode, otpToken: $otpToken) {
          __typename
          ... on MobileLoginResponse {
            accessToken
            refreshToken
            userSessionToken
          }
        }
      }
    "#;

    let resp = post_graphql(
        client,
        serde_json::json!({
            "operationName": "LoginWithOTP",
            "query": query,
            "variables": {
                "email": challenge.email,
                "otpCode": otp_code,
                "otpToken": challenge.otp_token
            }
        }),
        Some(&session),
    )
    .await?;

    if let Some(errors) = resp.errors {
        if !errors.is_empty() {
            return Err(map_otp_errors(errors));
        }
    }

    let payload = resp
        .data
        .and_then(|d| d.login_with_otp)
        .ok_or_else(|| RivianAuthError::UnexpectedResponse("empty OTP payload".into()))?;

    Ok(RivianTokenBundle {
        access_token: payload
            .access_token
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                RivianAuthError::UnexpectedResponse("missing accessToken in OTP response".into())
            })?,
        refresh_token: payload
            .refresh_token
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                RivianAuthError::UnexpectedResponse("missing refreshToken in OTP response".into())
            })?,
        app_session_token: challenge.app_session_token.clone(),
        user_session_token: payload
            .user_session_token
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                RivianAuthError::UnexpectedResponse(
                    "missing userSessionToken in OTP response".into(),
                )
            })?,
        csrf_token: challenge.csrf_token.clone(),
        created_at: chrono::Utc::now(),
    })
}

pub async fn rivian_user_vehicles(
    client: &reqwest::Client,
    tokens: &RivianTokenBundle,
) -> Result<Vec<RivianVehicleSummary>, RivianAuthError> {
    let query = r#"
      query getUserInfo {
        currentUser {
          vehicles {
            id
            vin
            name
            vehicle {
              model
            }
          }
        }
      }
    "#;

    let body = serde_json::json!({
        "operationName": "getUserInfo",
        "query": query,
        "variables": serde_json::Value::Null
    });

    let mut req = client
        .post(gateway_url())
        .header("User-Agent", USER_AGENT)
        .header("Accept", "application/json")
        .header("Content-Type", "application/json")
        .header("Apollographql-Client-Name", APOLLO_CLIENT_NAME)
        .header("dc-cid", format!("m-ios-{}", Uuid::new_v4()))
        .header("A-Sess", &tokens.app_session_token)
        .header("U-Sess", &tokens.user_session_token)
        .json(&body);

    if !tokens.csrf_token.is_empty() {
        req = req.header("Csrf-Token", &tokens.csrf_token);
    }
    if !tokens.access_token.is_empty() {
        req = req.bearer_auth(&tokens.access_token);
    }

    let response = req.send().await?;
    let status = response.status();
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err(RivianAuthError::InvalidCredentials);
    }

    let parsed = bounded_json::<UserInfoResponse>(response).await?;
    if let Some(errors) = parsed.errors {
        if !errors.is_empty() {
            return Err(RivianAuthError::UnexpectedResponse(format_gql_error(
                &errors,
            )));
        }
    }

    let vehicles = parsed
        .data
        .and_then(|d| d.current_user)
        .and_then(|u| u.vehicles)
        .unwrap_or_default()
        .into_iter()
        .map(|v| {
            let model_year = v
                .vin
                .as_deref()
                .and_then(crate::models::vehicle::model_year_from_vin);
            RivianVehicleSummary {
                id: v.id,
                name: v.name,
                vin: v.vin,
                model: v.vehicle.as_ref().and_then(|details| details.model.clone()),
                model_year,
                access: None,
                access_refused: false,
            }
        })
        .collect::<Vec<_>>();

    // The role comes from a second request so that a failure there never
    // stops anyone connecting. The vehicle list above was just read in this
    // same session, so a refusal here is about the account, not the session.
    let mut vehicles = vehicles;
    match rivian_vehicle_access(client, tokens).await {
        Ok(RoleRead::Listed(access)) => {
            for vehicle in &mut vehicles {
                vehicle.access = access.get(&vehicle.id).copied();
            }
        }
        Ok(RoleRead::Refused) => {
            tracing::debug!("rivian vehicle roles refused for this account");
            for vehicle in &mut vehicles {
                vehicle.access_refused = true;
            }
        }
        Err(error) => {
            tracing::debug!(error = %error, "rivian vehicle roles unavailable");
        }
    }

    Ok(vehicles)
}

/// The account's role on each of its vehicles, by Rivian vehicle id, from the
/// `roles` Rivian lists in `getUserInfo` (`primary-owner`, `driver`). A
/// vehicle without roles is left out. Rivian refuses this request to a keyless
/// Authorized Driver account, answering HTTP 200 with the GraphQL error "User
/// is unauthenticated" and a code other than `UNAUTHENTICATED`: that is
/// [`RoleRead::Refused`], not a failure. Any other error stays one.
pub async fn rivian_vehicle_access(
    client: &reqwest::Client,
    tokens: &RivianTokenBundle,
) -> Result<RoleRead, RivianAuthError> {
    let body = serde_json::json!({
        "operationName": "getUserInfo",
        "query": VEHICLE_ROLES_QUERY,
        "variables": serde_json::Value::Null
    });

    let mut req = client
        .post(gateway_url())
        .header("User-Agent", USER_AGENT)
        .header("Accept", "application/json")
        .header("Content-Type", "application/json")
        .header("Apollographql-Client-Name", APOLLO_CLIENT_NAME)
        .header("dc-cid", format!("m-ios-{}", Uuid::new_v4()))
        .header("A-Sess", &tokens.app_session_token)
        .header("U-Sess", &tokens.user_session_token)
        .json(&body);
    if !tokens.csrf_token.is_empty() {
        req = req.header("Csrf-Token", &tokens.csrf_token);
    }
    if !tokens.access_token.is_empty() {
        req = req.bearer_auth(&tokens.access_token);
    }

    let response = req.send().await?;
    if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(RivianAuthError::InvalidCredentials);
    }
    let parsed = bounded_json::<VehicleRolesResponse>(response).await?;
    if let Some(errors) = parsed.errors {
        if !errors.is_empty() {
            if role_read_refused(&errors) {
                return Ok(RoleRead::Refused);
            }
            return Err(RivianAuthError::UnexpectedResponse(format_gql_error(
                &errors,
            )));
        }
    }

    Ok(RoleRead::Listed(
        parsed
            .data
            .map(VehicleRolesData::access_by_vehicle)
            .unwrap_or_default(),
    ))
}

/// Rivian's refusal of the role request: the message "User is unauthenticated"
/// without the `UNAUTHENTICATED` code. With that code the sign-in itself is
/// rejected, which is a failure, not a refusal. The worker classifies the same
/// answer as `RequestError::Denied`.
fn role_read_refused(errors: &[GqlError]) -> bool {
    let sign_in_rejected = errors.iter().any(|error| {
        error
            .extensions
            .as_ref()
            .and_then(|extensions| extensions.code.as_deref())
            == Some("UNAUTHENTICATED")
    });
    !sign_in_rejected
        && errors.iter().any(|error| {
            error
                .message
                .trim()
                .eq_ignore_ascii_case("user is unauthenticated")
        })
}

pub async fn rivian_vehicle_images(
    client: &reqwest::Client,
    tokens: &RivianTokenBundle,
    rivian_vehicle_id: &str,
) -> Result<Vec<RivianVehicleImage>, RivianAuthError> {
    let query = r#"
      query getVehicleImages($extension: String, $resolution: String, $versionForVehicle: String, $versionForPreOrder: String) {
        getVehicleOrderMobileImages(resolution: $resolution, extension: $extension, version: $versionForPreOrder) {
          ...image
        }
        getVehicleMobileImages(resolution: $resolution, extension: $extension, version: $versionForVehicle) {
          ...image
        }
      }

      fragment image on VehicleMobileImage {
          orderId
          vehicleId
          url
          extension
          resolution
          size
          design
          placement
          overlays {
            url
            overlay
            zIndex
          }
      }
    "#;

    let mut images = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut app_session_token = tokens.app_session_token.clone();
    let mut refreshed_app_session = false;
    // An empty result is only authoritative when Rivian answered at least one
    // style without GraphQL errors; otherwise report the failure so callers do
    // not mistake a rejected session for "no artwork for this vehicle".
    let mut answered_styles = 0usize;
    let mut unauthenticated = false;
    let mut last_error: Option<String> = None;
    // Matches home-assistant-rivian: cel art uses version 3, photo art uses version 2.
    for (style, version) in [("photo", "2"), ("cel", "3")] {
        let mut attempt = 0;
        let status = loop {
            let body = serde_json::json!({
                "operationName": "getVehicleImages",
                "query": query,
                "variables": {
                    "extension": serde_json::Value::Null,
                    "resolution": "@3x",
                    "versionForVehicle": version,
                    "versionForPreOrder": version
                }
            });

            let req = client
                .post(gateway_url())
                .header("User-Agent", USER_AGENT)
                .header("Accept", "application/json")
                .header("Content-Type", "application/json")
                .header("Apollographql-Client-Name", APOLLO_CLIENT_NAME)
                .header("dc-cid", format!("m-android-{}", Uuid::new_v4()))
                .header("A-Sess", &app_session_token)
                .header("U-Sess", &tokens.user_session_token)
                .json(&body);

            let response = req.send().await?.error_for_status().map_err(|e| {
                if e.status() == Some(reqwest::StatusCode::UNAUTHORIZED) {
                    RivianAuthError::InvalidCredentials
                } else {
                    RivianAuthError::Network(e)
                }
            })?;
            let status = bounded_json::<VehicleImagesResponse>(response).await?;

            if status
                .errors
                .as_ref()
                .is_some_and(|errors| has_unauthenticated_error(errors))
                && !refreshed_app_session
                && attempt == 0
            {
                let session = create_csrf_session(client).await?;
                app_session_token = session.app_session_token;
                refreshed_app_session = true;
                attempt += 1;
                continue;
            }

            break status;
        };

        if let Some(errors) = status.errors {
            if !errors.is_empty() {
                tracing::warn!(
                    image_style = style,
                    vehicle_version = version,
                    error = %format_gql_error(&errors),
                    "vehicle images style failed"
                );
                unauthenticated |= has_unauthenticated_error(&errors);
                last_error = Some(format_gql_error(&errors));
                continue;
            }
        }

        if let Some(data) = status.data {
            answered_styles += 1;
            let order = data.get_vehicle_order_mobile_images.unwrap_or_default();
            let vehicle = data.get_vehicle_mobile_images.unwrap_or_default();
            for (source, entries) in [("order", order), ("vehicle", vehicle)] {
                for image in entries {
                    if image.vehicle_id.as_deref() != Some(rivian_vehicle_id) {
                        continue;
                    }
                    if !seen.insert(image.url.clone()) {
                        continue;
                    }
                    images.push(RivianVehicleImage {
                        order_id: image.order_id,
                        vehicle_id: image.vehicle_id,
                        url: image.url,
                        extension: image.extension,
                        resolution: image.resolution,
                        size: image.size,
                        design: image.design,
                        placement: image.placement,
                        overlays: image.overlays.unwrap_or_else(|| serde_json::json!([])),
                        source: format!("{source}:{style}"),
                        vehicle_version: version.to_string(),
                    });
                }
            }
        }
    }

    if answered_styles == 0 {
        if unauthenticated {
            return Err(RivianAuthError::InvalidCredentials);
        }
        return Err(RivianAuthError::UnexpectedResponse(
            last_error.unwrap_or_else(|| "Rivian returned no vehicle image data".to_string()),
        ));
    }

    tracing::debug!(count = images.len(), "vehicle images fetched");
    Ok(images)
}

async fn create_csrf_session(client: &reqwest::Client) -> Result<CsrfSession, RivianAuthError> {
    let query = r#"
      mutation CreateCSRFToken {
        createCsrfToken {
          __typename
          csrfToken
          appSessionToken
        }
      }
    "#;

    let resp = post_graphql(
        client,
        serde_json::json!({
            "operationName": "CreateCSRFToken",
            "query": query,
            "variables": serde_json::Value::Null
        }),
        None,
    )
    .await?;

    if let Some(errors) = resp.errors {
        return Err(RivianAuthError::UnexpectedResponse(format_gql_error(
            &errors,
        )));
    }

    let payload = resp
        .data
        .and_then(|d| d.create_csrf_token)
        .ok_or_else(|| RivianAuthError::UnexpectedResponse("empty CSRF payload".into()))?;

    Ok(CsrfSession {
        csrf_token: payload.csrf_token,
        app_session_token: payload.app_session_token,
    })
}

async fn post_graphql(
    client: &reqwest::Client,
    body: serde_json::Value,
    session: Option<&CsrfSession>,
) -> Result<LoginResponse, RivianAuthError> {
    let mut req = client
        .post(gateway_url())
        .header("User-Agent", USER_AGENT)
        .header("Accept", "application/json")
        .header("Content-Type", "application/json")
        .header("Apollographql-Client-Name", APOLLO_CLIENT_NAME)
        .header("dc-cid", format!("m-ios-{}", Uuid::new_v4()))
        .json(&body);

    if let Some(session) = session {
        req = req
            .header("Csrf-Token", &session.csrf_token)
            .header("A-Sess", &session.app_session_token);
    }

    let response = req.send().await?;
    let status = response.status();
    tracing::debug!(status = status.as_u16(), "rivian auth request completed");
    let parsed = bounded_json::<LoginResponse>(response).await?;

    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err(RivianAuthError::InvalidCredentials);
    }

    Ok(parsed)
}

fn map_login_errors(errors: Vec<GqlError>) -> RivianAuthError {
    let msg = format_gql_error(&errors);
    for error in &errors {
        let low_msg = error.message.to_lowercase();
        if low_msg.contains("invalid credentials")
            || low_msg.contains("invalid email or password")
            || low_msg.contains("incorrect email or password")
            || low_msg.contains("invalid password")
            || low_msg.contains("incorrect password")
        {
            return RivianAuthError::InvalidCredentials;
        }
        if let Some(ext) = &error.extensions {
            if ext.reason.as_deref() == Some("BAD_CURRENT_PASSWORD") {
                return RivianAuthError::InvalidCredentials;
            }
        }
    }
    RivianAuthError::UnexpectedResponse(msg)
}

fn map_otp_errors(errors: Vec<GqlError>) -> RivianAuthError {
    for error in &errors {
        if let Some(ext) = &error.extensions {
            if matches!(
                (ext.code.as_deref(), ext.reason.as_deref()),
                (Some("BAD_USER_INPUT"), Some("INVALID_OTP"))
                    | (Some("UNAUTHENTICATED"), Some("OTP_TOKEN_EXPIRED"))
            ) {
                return RivianAuthError::InvalidOtp;
            }
        }
    }
    RivianAuthError::UnexpectedResponse(format_gql_error(&errors))
}

fn has_unauthenticated_error(errors: &[GqlError]) -> bool {
    errors.iter().any(|error| {
        error
            .extensions
            .as_ref()
            .and_then(|extensions| extensions.code.as_deref())
            == Some("UNAUTHENTICATED")
    })
}

fn format_gql_error(errors: &[GqlError]) -> String {
    errors
        .first()
        .map(|e| {
            let mut msg = e.message.clone();
            if let Some(ext) = &e.extensions {
                if let Some(code) = &ext.code {
                    msg.push_str(&format!(" ({code}"));
                    if let Some(reason) = &ext.reason {
                        msg.push_str(&format!(": {reason}"));
                    }
                    msg.push(')');
                }
            }
            msg
        })
        .unwrap_or_else(|| "unknown Rivian GraphQL error".into())
}

fn gateway_url() -> String {
    std::env::var("RIVIAN_GRAPHQL_GATEWAY_URL").unwrap_or_else(|_| DEFAULT_GATEWAY_URL.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        extract::State,
        http::{HeaderMap, StatusCode},
        routing::post,
        Json, Router,
    };
    use serde_json::{json, Value};
    use std::sync::{Arc, Mutex};

    #[test]
    fn classifies_only_explicit_login_credential_errors_as_invalid_credentials() {
        let error = map_login_errors(vec![GqlError {
            message: "Invalid email or password".into(),
            extensions: None,
        }]);

        assert!(matches!(error, RivianAuthError::InvalidCredentials));
    }

    #[test]
    fn does_not_misclassify_csrf_errors_as_bad_passwords() {
        let error = map_login_errors(vec![GqlError {
            message: "Invalid CSRF token".into(),
            extensions: Some(GqlErrorExtensions {
                code: Some("UNAUTHENTICATED".into()),
                reason: None,
            }),
        }]);

        assert!(matches!(error, RivianAuthError::UnexpectedResponse(_)));
    }

    #[derive(Debug, Clone)]
    struct RecordedRequest {
        operation_name: String,
        headers: HeaderMap,
        body: Value,
    }

    #[tokio::test]
    async fn login_and_otp_follow_current_rivian_graphql_shape() {
        let recorded = Arc::new(Mutex::new(Vec::<RecordedRequest>::new()));
        let app = Router::new()
            .route("/api/gql/gateway/graphql", post(mock_rivian_gateway))
            .with_state(recorded.clone());

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let _server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });

        std::env::set_var(
            "RIVIAN_GRAPHQL_GATEWAY_URL",
            format!("http://{addr}/api/gql/gateway/graphql"),
        );

        let client = reqwest::Client::new();
        let challenge = match rivian_login(&client, "driver@example.com", "secret")
            .await
            .unwrap()
        {
            LoginResult::OtpRequired(challenge) => challenge,
            LoginResult::Authenticated(_) => panic!("expected MFA challenge"),
        };

        assert_eq!(challenge.email, "driver@example.com");
        assert_eq!(challenge.otp_token, "otp-token");

        let tokens = rivian_login_otp(&client, &challenge, "123456")
            .await
            .unwrap();
        assert_eq!(tokens.access_token, "access-token");
        assert_eq!(tokens.refresh_token, "refresh-token");
        assert_eq!(tokens.user_session_token, "user-session-token");
        assert_eq!(tokens.app_session_token, "app-session-token");
        assert_eq!(tokens.csrf_token, "csrf-token");

        let vehicles = rivian_user_vehicles(&client, &tokens).await.unwrap();
        assert_eq!(
            vehicles,
            vec![RivianVehicleSummary {
                id: "vehicle-123".into(),
                name: Some("Compass Yellow".into()),
                vin: Some("7FCTGAAL0NN000001".into()),
                model: Some("R1T".into()),
                model_year: Some(2022),
                access: Some(RivianAccess::Driver),
                access_refused: false,
            }]
        );

        let original_created_at = tokens.created_at;
        let refreshed = rivian_refresh_csrf(&client, &tokens).await.unwrap();
        assert_eq!(refreshed.created_at, original_created_at);
        assert_eq!(refreshed.access_token, tokens.access_token);
        assert_eq!(refreshed.refresh_token, tokens.refresh_token);
        assert_eq!(refreshed.user_session_token, tokens.user_session_token);

        {
            let requests = recorded.lock().unwrap();
            assert_eq!(requests.len(), 6);
            assert_eq!(requests[0].operation_name, "CreateCSRFToken");
            assert!(requests[0].headers.get("csrf-token").is_none());
            assert!(requests[0].headers.get("a-sess").is_none());

            assert_eq!(requests[1].operation_name, "Login");
            assert_eq!(requests[1].headers["csrf-token"], "csrf-token");
            assert_eq!(requests[1].headers["a-sess"], "app-session-token");
            assert_eq!(
                requests[1].headers["apollographql-client-name"],
                APOLLO_CLIENT_NAME
            );
            assert_eq!(requests[1].body["variables"]["email"], "driver@example.com");
            assert_eq!(requests[1].body["variables"]["password"], "secret");

            assert_eq!(requests[2].operation_name, "LoginWithOTP");
            assert_eq!(requests[2].headers["csrf-token"], "csrf-token");
            assert_eq!(requests[2].headers["a-sess"], "app-session-token");
            assert_eq!(requests[2].body["variables"]["email"], "driver@example.com");
            assert_eq!(requests[2].body["variables"]["otpCode"], "123456");
            assert_eq!(requests[2].body["variables"]["otpToken"], "otp-token");

            assert_eq!(requests[3].operation_name, "getUserInfo");
            let query = requests[3].body["query"].as_str().unwrap();
            assert!(query.contains("vin"));
            assert_eq!(requests[3].headers["csrf-token"], "csrf-token");
            assert_eq!(requests[3].headers["a-sess"], "app-session-token");
            assert_eq!(requests[3].headers["u-sess"], "user-session-token");
            assert_eq!(requests[3].headers["authorization"], "Bearer access-token");
            assert_eq!(requests[4].operation_name, "getUserInfo");
            let query = requests[4].body["query"].as_str().unwrap();
            assert!(query.contains("roles"));
            assert_eq!(requests[5].operation_name, "CreateCSRFToken");
        }

        for (vehicle_id, paint) in [
            ("vehicle-123", "compass-yellow"),
            ("vehicle-456", "forest-green"),
            ("vehicle-789", "glacier-white"),
        ] {
            let images = rivian_vehicle_images(&client, &tokens, vehicle_id)
                .await
                .unwrap();
            assert_eq!(images.len(), 6);
            assert!(images.iter().all(|image| {
                image.vehicle_id.as_deref() == Some(vehicle_id) && image.url.contains(paint)
            }));
            for placement in ["side", "overhead", "three-quarter"] {
                for version in ["2", "3"] {
                    assert!(images.iter().any(|image| {
                        image.placement.as_deref() == Some(placement)
                            && image.vehicle_version == version
                    }));
                }
            }
        }
        assert!(rivian_vehicle_images(&client, &tokens, "vehicle-missing")
            .await
            .unwrap()
            .is_empty());

        // GraphQL errors on every style are a failure, never "no artwork".
        let broken = RivianTokenBundle {
            user_session_token: "broken-user-session".into(),
            ..tokens.clone()
        };
        assert!(matches!(
            rivian_vehicle_images(&client, &broken, "vehicle-123").await,
            Err(RivianAuthError::UnexpectedResponse(_))
        ));
        let expired = RivianTokenBundle {
            user_session_token: "expired-user-session".into(),
            ..tokens.clone()
        };
        assert!(matches!(
            rivian_vehicle_images(&client, &expired, "vehicle-123").await,
            Err(RivianAuthError::InvalidCredentials)
        ));

        // Rivian refuses the roles request to a keyless Authorized Driver
        // account: the connect still works, and the vehicle is flagged.
        let driver = RivianTokenBundle {
            user_session_token: "driver-user-session".into(),
            ..tokens.clone()
        };
        let refused = rivian_user_vehicles(&client, &driver).await.unwrap();
        assert_eq!(refused.len(), 1);
        assert_eq!(refused[0].access, None);
        assert!(refused[0].access_refused);

        // A rejected sign-in is not a refusal: the role stays unknown and
        // nothing is flagged.
        let rejected = RivianTokenBundle {
            user_session_token: "rejected-user-session".into(),
            ..tokens.clone()
        };
        let unflagged = rivian_user_vehicles(&client, &rejected).await.unwrap();
        assert_eq!(unflagged[0].access, None);
        assert!(!unflagged[0].access_refused);

        std::env::remove_var("RIVIAN_GRAPHQL_GATEWAY_URL");
    }

    #[test]
    fn refusal_needs_the_message_and_no_sign_in_rejection_code() {
        let error = |message: &str, code: Option<&str>| GqlError {
            message: message.into(),
            extensions: code.map(|code| GqlErrorExtensions {
                code: Some(code.into()),
                reason: None,
            }),
        };
        assert!(role_read_refused(&[error(
            "User is unauthenticated",
            Some("INTERNAL_SERVER_ERROR")
        )]));
        assert!(role_read_refused(&[error(
            " user is UNAUTHENTICATED ",
            None
        )]));
        // A rejected sign-in is a failure, not a refusal.
        assert!(!role_read_refused(&[error(
            "User is unauthenticated",
            Some("UNAUTHENTICATED")
        )]));
        // Any other error stays an error.
        assert!(!role_read_refused(&[error(
            "Unexpected error occurred",
            None
        )]));
        assert!(!role_read_refused(&[]));
    }

    async fn mock_rivian_gateway(
        State(recorded): State<Arc<Mutex<Vec<RecordedRequest>>>>,
        headers: HeaderMap,
        Json(body): Json<Value>,
    ) -> (StatusCode, Json<Value>) {
        let operation_name = body["operationName"].as_str().unwrap_or("").to_string();
        let image_version = body["variables"]["versionForVehicle"]
            .as_str()
            .unwrap_or("")
            .to_string();
        let user_session = headers
            .get("u-sess")
            .and_then(|value| value.to_str().ok())
            .unwrap_or("")
            .to_string();
        let asks_for_roles = body["query"]
            .as_str()
            .is_some_and(|query| query.contains("roles"));
        recorded.lock().unwrap().push(RecordedRequest {
            operation_name: operation_name.clone(),
            headers,
            body,
        });
        // The roles request, answered as Rivian answers a keyless Authorized
        // Driver account, and as it answers a rejected sign-in.
        if operation_name == "getUserInfo"
            && asks_for_roles
            && user_session == "driver-user-session"
        {
            return (
                StatusCode::OK,
                Json(json!({
                    "errors": [{
                        "message": "User is unauthenticated",
                        "extensions": { "code": "INTERNAL_SERVER_ERROR" }
                    }]
                })),
            );
        }
        if operation_name == "getUserInfo"
            && asks_for_roles
            && user_session == "rejected-user-session"
        {
            return (
                StatusCode::OK,
                Json(json!({
                    "errors": [{
                        "message": "User is unauthenticated",
                        "extensions": { "code": "UNAUTHENTICATED" }
                    }]
                })),
            );
        }
        if operation_name == "getVehicleImages" && user_session == "broken-user-session" {
            return (
                StatusCode::OK,
                Json(json!({ "errors": [{ "message": "internal error" }] })),
            );
        }
        if operation_name == "getVehicleImages" && user_session == "expired-user-session" {
            return (
                StatusCode::OK,
                Json(json!({ "errors": [{
                    "message": "Unauthenticated",
                    "extensions": { "code": "UNAUTHENTICATED" }
                }] })),
            );
        }

        let response = match operation_name.as_str() {
            "CreateCSRFToken" => json!({
                "data": {
                    "createCsrfToken": {
                        "__typename": "CreateCSRFTokenResponse",
                        "csrfToken": "csrf-token",
                        "appSessionToken": "app-session-token"
                    }
                }
            }),
            "Login" => json!({
                "data": {
                    "login": {
                        "__typename": "MobileMFALoginResponse",
                        "otpToken": "otp-token"
                    }
                }
            }),
            "LoginWithOTP" => json!({
                "data": {
                    "loginWithOTP": {
                        "__typename": "MobileLoginResponse",
                        "accessToken": "access-token",
                        "refreshToken": "refresh-token",
                        "userSessionToken": "user-session-token"
                    }
                }
            }),
            "getUserInfo" => json!({
                "data": {
                    "currentUser": {
                        "vehicles": [{
                            "id": "vehicle-123",
                            "vin": "7FCTGAAL0NN000001",
                            "name": "Compass Yellow",
                            "roles": ["driver"],
                            "vehicle": {
                                "model": "R1T"
                            }
                        }]
                    }
                }
            }),
            "getVehicleImages" => {
                let mut images = Vec::new();
                for (vehicle_id, paint) in [
                    ("vehicle-123", "compass-yellow"),
                    ("vehicle-456", "forest-green"),
                    ("vehicle-789", "glacier-white"),
                ] {
                    for placement in ["side", "overhead", "three-quarter"] {
                        images.push(json!({
                            "vehicleId": vehicle_id,
                            "url": format!("https://rivian.com/{paint}/{placement}-{image_version}.webp"),
                            "placement": placement,
                            "design": "light",
                            "size": "large"
                        }));
                    }
                }
                json!({
                    "data": {
                        "getVehicleOrderMobileImages": [
                            {
                                "orderId": "unassigned-order",
                                "url": format!("https://rivian.com/compass-yellow/side-{image_version}.webp"),
                                "placement": "side"
                            },
                            {
                                "vehicleId": "vehicle-123-other",
                                "url": "https://rivian.com/other-vehicle.webp",
                                "placement": "side"
                            }
                        ],
                        "getVehicleMobileImages": images
                    }
                })
            }
            _ => json!({
                "errors": [{
                    "message": "unexpected operation",
                    "extensions": { "code": "BAD_REQUEST" }
                }]
            }),
        };

        (StatusCode::OK, Json(response))
    }
}
