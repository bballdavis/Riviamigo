//! Low-level GraphQL transport for the Rivian consumer APIs.
//!
//! This module owns request construction and response-envelope handling only.
//! Token refresh and vehicle-specific retry policy remain in the parent module.

use anyhow::{anyhow, Result};
use serde::Deserialize;
use uuid::Uuid;

use crate::ingestion::session_store::RivianTokenBundle;

const APOLLO_CLIENT_NAME: &str = "com.rivian.ios.consumer-apollo-ios";
const USER_AGENT: &str = "RivianApp/707 CFNetwork/1237 Darwin/20.4.0";

#[derive(Debug, Deserialize)]
struct GqlEnvelope<T> {
    data: Option<T>,
    errors: Option<Vec<GqlError>>,
}

#[derive(Debug, Deserialize)]
struct GqlError {
    message: String,
    #[serde(default)]
    extensions: Option<GqlErrorExtensions>,
    /// Field names and list indexes down to the field that failed.
    #[serde(default)]
    path: Option<Vec<serde_json::Value>>,
}

#[derive(Debug, Deserialize)]
struct GqlErrorExtensions {
    code: Option<String>,
}

/// Messages in source order, each followed by its `extensions.code` when
/// Rivian sends one, so a log line shows whether an error was classified, and
/// by the field it failed on. A path holds only field names and list indexes.
fn fmt_errors(errors: &[GqlError]) -> String {
    errors
        .iter()
        .map(|error| {
            let mut text = match error_code(error) {
                Some(code) => format!("{} [{code}]", error.message),
                None => error.message.clone(),
            };
            if let Some(path) = error.path.as_deref().filter(|path| !path.is_empty()) {
                let path = path
                    .iter()
                    .map(|segment| match segment {
                        serde_json::Value::String(name) => name.clone(),
                        other => other.to_string(),
                    })
                    .collect::<Vec<_>>()
                    .join(".");
                text.push_str(&format!(" at {path}"));
            }
            text
        })
        .collect::<Vec<_>>()
        .join("; ")
}

fn error_code(error: &GqlError) -> Option<&str> {
    error
        .extensions
        .as_ref()
        .and_then(|value| value.code.as_deref())
}

/// Typed marker error for an explicit authentication failure from Rivian.
#[derive(Debug, thiserror::Error)]
#[error("Rivian API: authentication required")]
pub struct AuthError;

/// Typed failures of one Rivian GraphQL request, so callers can tell a
/// network failure, an HTTP status, and a GraphQL error apart without parsing
/// messages. The messages are for logs only: GraphQL error text is provider
/// output and may name the vehicle.
#[derive(Debug, thiserror::Error)]
pub enum RequestError {
    #[error("Rivian {operation} request could not be sent")]
    Send {
        operation: String,
        #[source]
        source: reqwest::Error,
    },
    #[error("Rivian {operation} request failed: HTTP {status}")]
    HttpStatus {
        operation: String,
        status: reqwest::StatusCode,
    },
    #[error("Rivian {operation} response could not be read")]
    Read {
        operation: String,
        #[source]
        source: crate::errors::AppError,
    },
    #[error("Rivian {operation} request returned errors: {details}")]
    Graphql { operation: String, details: String },
    /// Rivian answered "User is unauthenticated" without the
    /// `UNAUTHENTICATED` code. It sends this for a request the account may not
    /// make, such as an owner-level request from an Authorized Driver account,
    /// while the session itself works. It is not a sign-in failure: treating
    /// it as one would rotate the session and soon mark the account as needing
    /// to sign in again.
    #[error("Rivian {operation} request was refused for this account: {details}")]
    Denied { operation: String, details: String },
    #[error("Rivian {operation} request returned no data")]
    NoData { operation: String },
}

fn errors_indicate_auth(errors: &[GqlError]) -> bool {
    errors
        .iter()
        .any(|error| error_code(error) == Some("UNAUTHENTICATED"))
}

/// The refusal Rivian sends for a request this account may not make. Only
/// called once [`errors_indicate_auth`] has ruled out a real sign-in failure.
fn errors_indicate_denied(errors: &[GqlError]) -> bool {
    errors.iter().any(|error| {
        error
            .message
            .trim()
            .eq_ignore_ascii_case("user is unauthenticated")
    })
}

/// Send one GraphQL request and deserialize its `data` object.
pub async fn gql_request<T: for<'de> Deserialize<'de>>(
    client: &reqwest::Client,
    url: &str,
    tokens: &RivianTokenBundle,
    operation: &str,
    query: &str,
    variables: serde_json::Value,
) -> Result<T> {
    let body = serde_json::json!({
        "operationName": operation,
        "query": query,
        "variables": variables,
    });

    let mut request = client
        .post(url)
        .header("User-Agent", USER_AGENT)
        .header("Accept", "application/json")
        .header("Content-Type", "application/json")
        .header("Apollographql-Client-Name", APOLLO_CLIENT_NAME)
        .header("dc-cid", format!("m-ios-{}", Uuid::new_v4()))
        .header("A-Sess", &tokens.app_session_token)
        .header("U-Sess", &tokens.user_session_token)
        .json(&body);

    if !tokens.csrf_token.is_empty() {
        request = request.header("Csrf-Token", &tokens.csrf_token);
    }
    if !tokens.access_token.is_empty() {
        request = request.bearer_auth(&tokens.access_token);
    }

    let started = std::time::Instant::now();
    let response = request.send().await.map_err(|source| RequestError::Send {
        operation: operation.to_owned(),
        source,
    })?;
    let status = response.status();
    // Outcome only: the response body and URL are never logged.
    tracing::debug!(
        operation = operation,
        status = status.as_u16(),
        duration_ms = started.elapsed().as_millis() as u64,
        "rivian graphql response received"
    );
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err(anyhow!(AuthError));
    }
    if !status.is_success() {
        return Err(RequestError::HttpStatus {
            operation: operation.to_owned(),
            status,
        }
        .into());
    }

    let envelope: GqlEnvelope<T> = crate::services::outbound::read_json(
        response,
        crate::services::outbound::operator_security()?.rivian_max_response_bytes,
        "Rivian provider",
    )
    .await
    .map_err(|source| RequestError::Read {
        operation: operation.to_owned(),
        source,
    })?;

    if let Some(errors) = &envelope.errors {
        if !errors.is_empty() {
            if errors_indicate_auth(errors) {
                return Err(anyhow!(AuthError));
            }
            if errors_indicate_denied(errors) {
                return Err(RequestError::Denied {
                    operation: operation.to_owned(),
                    details: fmt_errors(errors),
                }
                .into());
            }
            return Err(RequestError::Graphql {
                operation: operation.to_owned(),
                details: fmt_errors(errors),
            }
            .into());
        }
    }

    envelope.data.ok_or_else(|| {
        RequestError::NoData {
            operation: operation.to_owned(),
        }
        .into()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_only_explicit_unauthenticated_graphql_codes() {
        let auth = GqlError {
            message: "session expired".into(),
            extensions: Some(GqlErrorExtensions {
                code: Some("UNAUTHENTICATED".into()),
            }),
            path: None,
        };
        let ordinary = GqlError {
            message: "authentication text in an ordinary error".into(),
            extensions: Some(GqlErrorExtensions {
                code: Some("BAD_USER_INPUT".into()),
            }),
            path: None,
        };

        assert!(errors_indicate_auth(&[auth]));
        assert!(!errors_indicate_auth(&[ordinary]));
    }

    #[test]
    fn formats_multiple_graphql_errors_in_source_order() {
        let errors = vec![
            GqlError {
                message: "first".into(),
                extensions: None,
                path: None,
            },
            GqlError {
                message: "second".into(),
                extensions: None,
                path: None,
            },
        ];

        assert_eq!(fmt_errors(&errors), "first; second");
    }

    #[test]
    fn formats_graphql_error_codes_when_present() {
        let errors = vec![GqlError {
            message: "User is unauthenticated".into(),
            extensions: Some(GqlErrorExtensions {
                code: Some("FORBIDDEN".into()),
            }),
            path: None,
        }];

        assert_eq!(fmt_errors(&errors), "User is unauthenticated [FORBIDDEN]");
    }

    /// What an Authorized Driver account gets for an owner-level request.
    #[test]
    fn a_refusal_without_the_auth_code_is_denied_not_unauthenticated() {
        let body = serde_json::json!({
            "data": null,
            "errors": [{
                "message": "User is unauthenticated",
                "path": ["getRegisteredWallboxes"],
                "extensions": { "code": "INTERNAL_SERVER_ERROR" }
            }]
        });
        let envelope: GqlEnvelope<serde_json::Value> = serde_json::from_value(body).unwrap();
        let errors = envelope.errors.unwrap();
        assert!(!errors_indicate_auth(&errors));
        assert!(errors_indicate_denied(&errors));

        let other = GqlError {
            message: "Unexpected error occurred".into(),
            extensions: Some(GqlErrorExtensions {
                code: Some("INTERNAL_SERVER_ERROR".into()),
            }),
            path: None,
        };
        assert!(!errors_indicate_denied(&[other]));
    }

    #[test]
    fn formats_the_failing_field_path() {
        let body = serde_json::json!([{
            "message": "User is unauthenticated",
            "path": ["currentUser", "vehicles", 0, "vehicle", "mobileConfiguration"],
            "extensions": { "code": "INTERNAL_SERVER_ERROR" }
        }]);
        let errors: Vec<GqlError> = serde_json::from_value(body).unwrap();
        assert_eq!(
            fmt_errors(&errors),
            "User is unauthenticated [INTERNAL_SERVER_ERROR] at currentUser.vehicles.0.vehicle.mobileConfiguration"
        );
    }
}
