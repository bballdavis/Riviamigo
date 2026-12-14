//! Read the Home Assistant Rivian integration's history with a long-lived
//! access token.
//!
//! Riviamigo never uses the integration's Rivian login (Home Assistant does
//! not expose it). It reads what the integration already recorded: entity
//! registry and current states for discovery, recorder history over REST, and
//! long-term statistics over the WebSocket API.

pub mod discovery;
pub mod history;
pub mod import;
pub mod statistics;
pub mod websocket;

use std::collections::HashMap;
use std::time::Duration;

use chrono::{DateTime, SecondsFormat, Utc};
use url::Url;

use crate::errors::AppError;
use crate::services::outbound::{self, ResolvedOutbound};
use history::HistoryState;

/// Recorder history and registry responses are capped at this size.
pub const MAX_RESPONSE_BYTES: usize = 64 * 1024 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(120);
/// One answer for every address that responds, but not like Home Assistant
/// (a redirect, a 404 or other client error, or not HTTP at all), so probing
/// ports inside the allowlist tells little about what listens there.
const NOT_HOME_ASSISTANT: &str = "That address did not answer like Home Assistant. \
     Check the scheme (http or https), host and port, and enter the address \
     Home Assistant itself uses rather than one that redirects.";

/// A long-lived access token. Never printed, logged or stored.
#[derive(Clone)]
pub struct AccessToken(String);

impl AccessToken {
    pub fn new(token: &str) -> Result<Self, AppError> {
        let token = token.trim();
        if token.is_empty() || token.len() > 4_096 || token.chars().any(char::is_whitespace) {
            return Err(AppError::Validation(
                "Paste the long-lived access token from your Home Assistant profile".into(),
            ));
        }
        Ok(Self(token.to_string()))
    }

    pub(crate) fn expose(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for AccessToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("AccessToken(***)")
    }
}

/// A checked Home Assistant base URL with its pinned addresses.
#[derive(Debug, Clone)]
pub struct HomeAssistant {
    base: Url,
    resolved: ResolvedOutbound,
    client: reqwest::Client,
    token: AccessToken,
}

/// Normalize what a person pastes (`homeassistant.local:8123/`,
/// `http://ha:8123/lovelace/0`) to the instance's base URL.
pub fn parse_base_url(raw: &str) -> Result<Url, AppError> {
    let raw = raw.trim();
    let with_scheme = if raw.contains("://") {
        raw.to_string()
    } else {
        format!("http://{raw}")
    };
    let mut url = Url::parse(&with_scheme).map_err(|_| {
        AppError::Validation(
            "Enter your Home Assistant URL, such as http://192.168.1.20:8123".into(),
        )
    })?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(AppError::Validation(
            "The Home Assistant URL must start with http:// or https://".into(),
        ));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(AppError::Validation(
            "Leave the user name and password out of the Home Assistant URL".into(),
        ));
    }
    url.set_path("/");
    url.set_query(None);
    url.set_fragment(None);
    Ok(url)
}

/// A short, non-secret label for the import list: the host and port.
pub fn source_label(base: &Url) -> String {
    match (base.host_str(), base.port()) {
        (Some(host), Some(port)) => format!("{host}:{port}"),
        (Some(host), None) => host.to_string(),
        _ => "Home Assistant".into(),
    }
}

fn allowlist() -> Result<Vec<ipnet::IpNet>, AppError> {
    let security = outbound::operator_security()?;
    outbound::operator_allowlist(&security.home_assistant_private_network_allowlist)
}

/// The error for a REST answer that is not `200 OK`. A refused token and a
/// server error keep their own messages because people can act on them;
/// everything else reads as [`NOT_HOME_ASSISTANT`].
fn status_error(status: u16) -> Option<AppError> {
    match status {
        200 => None,
        401 | 403 => Some(AppError::Validation(
            "Home Assistant refused the access token. Create a new long-lived access token and try again."
                .into(),
        )),
        500..=599 => Some(AppError::DependencyUnavailable(format!(
            "Home Assistant answered with a server error (HTTP {status}). Try again later."
        ))),
        _ => Some(AppError::Validation(NOT_HOME_ASSISTANT.into())),
    }
}

/// Explain a refused destination in terms of the setting that allows it.
fn explain_network_error(error: AppError) -> AppError {
    match error {
        AppError::Validation(message) if message.contains("private CIDR allowlist") => AppError::Validation(
            "Home Assistant is on a private address that this server is not allowed to reach. \
             Ask your administrator to add its network to HOME_ASSISTANT_PRIVATE_NETWORK_ALLOWLIST, \
             for example 192.168.1.0/24."
                .into(),
        ),
        AppError::Validation(message) if message.contains("forbidden address") => AppError::Validation(
            "That address cannot be used. Loopback addresses such as localhost are refused; \
             use Home Assistant's LAN address instead."
                .into(),
        ),
        AppError::Validation(message) if message.starts_with("HTTP is permitted only") => AppError::Validation(
            "Use https:// for a Home Assistant that is reachable over the internet.".into(),
        ),
        other => other,
    }
}

impl HomeAssistant {
    pub async fn connect(base_url: &str, token: AccessToken) -> Result<Self, AppError> {
        let base = parse_base_url(base_url)?;
        Self::connect_with_allowlist(base, token, &allowlist()?).await
    }

    pub(crate) async fn connect_with_allowlist(
        base: Url,
        token: AccessToken,
        allowlist: &[ipnet::IpNet],
    ) -> Result<Self, AppError> {
        let resolved = outbound::resolve_outbound(&base, allowlist)
            .await
            .map_err(explain_network_error)?;
        let client = reqwest::Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_secs(10))
            .timeout(REQUEST_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .resolve_to_addrs(&resolved.host, &resolved.addresses)
            .build()
            .map_err(|error| AppError::Internal(error.into()))?;
        Ok(Self {
            base,
            resolved,
            client,
            token,
        })
    }

    pub fn base(&self) -> &Url {
        &self.base
    }

    async fn get_json<T: serde::de::DeserializeOwned>(
        &self,
        path_and_query: &str,
    ) -> Result<T, AppError> {
        let url = self
            .base
            .join(path_and_query)
            .map_err(|_| AppError::Validation("invalid Home Assistant request".into()))?;
        let response = self
            .client
            .get(url)
            .bearer_auth(self.token.expose())
            .header(reqwest::header::ACCEPT, "application/json")
            .send()
            .await
            .map_err(|error| {
                if error.is_timeout() {
                    AppError::DependencyUnavailable("Home Assistant did not answer in time".into())
                } else if error.is_connect() {
                    AppError::DependencyUnavailable("Home Assistant could not be reached".into())
                } else {
                    AppError::Validation(NOT_HOME_ASSISTANT.into())
                }
            })?;
        if let Some(error) = status_error(response.status().as_u16()) {
            return Err(error);
        }
        outbound::read_json(response, MAX_RESPONSE_BYTES, "Home Assistant").await
    }

    /// `GET /api/config`: version, unit system and location name.
    pub async fn config(&self) -> Result<serde_json::Value, AppError> {
        self.get_json("api/config").await
    }

    /// Recorder history for some entities, as Home Assistant returns it: one
    /// list of states per entity, starting with the state at `start`.
    ///
    /// Sensors use `minimal_response`: only each entity's first state carries
    /// `entity_id` and attributes (and so its unit), the rest are just `state`
    /// and `last_changed`. `full_states` returns every state with attributes,
    /// which the location tracker needs for its coordinates.
    ///
    /// An answer over [`MAX_RESPONSE_BYTES`] fails with an error that
    /// [`outbound::is_response_too_large`] recognizes.
    pub async fn history(
        &self,
        entity_ids: &[String],
        start: DateTime<Utc>,
        end: DateTime<Utc>,
        full_states: bool,
    ) -> Result<Vec<Vec<HistoryState>>, AppError> {
        if entity_ids.is_empty() {
            return Ok(Vec::new());
        }
        let mut path = format!(
            "api/history/period/{}?end_time={}&filter_entity_id={}&significant_changes_only=0",
            start.to_rfc3339_opts(SecondsFormat::Secs, true),
            end.to_rfc3339_opts(SecondsFormat::Secs, true),
            entity_ids.join(","),
        );
        if !full_states {
            path.push_str("&minimal_response");
        }
        self.get_json(&path).await
    }

    /// Each entity's `unit_of_measurement` at `at`, read from the state Home
    /// Assistant had then (the first state of a one-second history window).
    /// An entity with no state at that time, or no unit, maps to `None`.
    pub async fn units_at(
        &self,
        entity_ids: &[String],
        at: DateTime<Utc>,
    ) -> Result<HashMap<String, Option<String>>, AppError> {
        let lists = self
            .history(entity_ids, at, at + chrono::Duration::seconds(1), false)
            .await?;
        Ok(lists
            .iter()
            .filter_map(|list| {
                let first = list.first()?;
                Some((first.entity_id.clone()?, first.unit().map(str::to_string)))
            })
            .collect())
    }

    /// Open an authenticated WebSocket session on the same pinned address.
    pub async fn websocket(&self) -> Result<websocket::Session, AppError> {
        websocket::Session::open(&self.base, &self.resolved, &self.token).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base_url_is_normalized_from_what_people_paste() {
        assert_eq!(
            parse_base_url("homeassistant.local:8123/lovelace/0?x=1")
                .unwrap()
                .as_str(),
            "http://homeassistant.local:8123/"
        );
        assert_eq!(
            parse_base_url(" https://ha.example.com ").unwrap().as_str(),
            "https://ha.example.com/"
        );
        assert!(parse_base_url("ftp://ha").is_err());
        assert!(parse_base_url("http://user:pw@ha:8123").is_err());
    }

    #[test]
    fn label_has_no_scheme_or_path() {
        let url = parse_base_url("http://192.168.1.20:8123/x").unwrap();
        assert_eq!(source_label(&url), "192.168.1.20:8123");
    }

    #[test]
    fn answers_that_are_not_home_assistant_read_the_same() {
        assert!(status_error(200).is_none());
        let message = |status| status_error(status).map(|error| error.to_string());
        for status in [301, 302, 307, 308, 400, 404, 405, 418] {
            assert_eq!(
                message(status),
                Some(AppError::Validation(NOT_HOME_ASSISTANT.into()).to_string()),
                "HTTP {status}"
            );
        }
        assert!(message(401).unwrap().contains("access token"));
        assert!(matches!(
            status_error(503),
            Some(AppError::DependencyUnavailable(_))
        ));
    }

    #[test]
    fn token_is_never_printed() {
        let token = AccessToken::new("abc.def.ghi").unwrap();
        assert_eq!(format!("{token:?}"), "AccessToken(***)");
        assert!(AccessToken::new("  ").is_err());
        assert!(AccessToken::new("has space").is_err());
    }
}
