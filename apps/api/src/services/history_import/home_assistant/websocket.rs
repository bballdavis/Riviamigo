//! A minimal Home Assistant WebSocket API client: authenticate with the
//! access token, then send commands one at a time and wait for each result.
//! The connection uses the same pinned addresses as the REST client.

use std::time::Duration;

use futures::{SinkExt, StreamExt};
use serde_json::{json, Map, Value};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::{
    client::IntoClientRequest, protocol::WebSocketConfig, Message,
};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};
use url::Url;

use super::{AccessToken, MAX_RESPONSE_BYTES};
use crate::errors::AppError;
use crate::services::outbound::ResolvedOutbound;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const MESSAGE_TIMEOUT: Duration = Duration::from_secs(120);

pub struct Session {
    stream: WebSocketStream<MaybeTlsStream<TcpStream>>,
    next_id: u64,
}

fn unavailable(message: &str) -> AppError {
    AppError::DependencyUnavailable(format!("Home Assistant {message}"))
}

/// `http://ha:8123/` becomes `ws://ha:8123/api/websocket`.
pub fn websocket_url(base: &Url) -> Result<Url, AppError> {
    let mut url = base.clone();
    let scheme = match base.scheme() {
        "https" => "wss",
        _ => "ws",
    };
    url.set_scheme(scheme)
        .map_err(|_| AppError::Validation("invalid Home Assistant URL".into()))?;
    url.set_path("/api/websocket");
    Ok(url)
}

impl Session {
    pub(super) async fn open(
        base: &Url,
        resolved: &ResolvedOutbound,
        token: &AccessToken,
    ) -> Result<Self, AppError> {
        let url = websocket_url(base)?;
        let mut tcp = None;
        for address in &resolved.addresses {
            if let Ok(Ok(stream)) =
                tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(address)).await
            {
                tcp = Some(stream);
                break;
            }
        }
        let tcp = tcp.ok_or_else(|| unavailable("could not be reached"))?;
        let request = url
            .as_str()
            .into_client_request()
            .map_err(|_| AppError::Validation("invalid Home Assistant URL".into()))?;
        let config = WebSocketConfig::default()
            .max_message_size(Some(MAX_RESPONSE_BYTES))
            .max_frame_size(Some(MAX_RESPONSE_BYTES));
        let (stream, _) = tokio::time::timeout(
            CONNECT_TIMEOUT,
            tokio_tungstenite::client_async_tls_with_config(request, tcp, Some(config), None),
        )
        .await
        .map_err(|_| unavailable("did not answer in time"))?
        .map_err(|_| unavailable("WebSocket API could not be opened"))?;
        let mut session = Self { stream, next_id: 1 };
        session.authenticate(token).await?;
        Ok(session)
    }

    async fn authenticate(&mut self, token: &AccessToken) -> Result<(), AppError> {
        let first = self.receive().await?;
        if first.get("type").and_then(Value::as_str) != Some("auth_required") {
            return Err(unavailable("WebSocket API answered unexpectedly"));
        }
        self.send(json!({ "type": "auth", "access_token": token.expose() }))
            .await?;
        let answer = self.receive().await?;
        match answer.get("type").and_then(Value::as_str) {
            Some("auth_ok") => Ok(()),
            Some("auth_invalid") => Err(AppError::Validation(
                "Home Assistant refused the access token. Create a new long-lived access token and try again."
                    .into(),
            )),
            _ => Err(unavailable("WebSocket API answered unexpectedly")),
        }
    }

    async fn send(&mut self, value: Value) -> Result<(), AppError> {
        self.stream
            .send(Message::text(value.to_string()))
            .await
            .map_err(|_| unavailable("closed the connection"))
    }

    async fn receive(&mut self) -> Result<Value, AppError> {
        loop {
            let message = tokio::time::timeout(MESSAGE_TIMEOUT, self.stream.next())
                .await
                .map_err(|_| unavailable("did not answer in time"))?
                .ok_or_else(|| unavailable("closed the connection"))?
                .map_err(|_| unavailable("closed the connection"))?;
            match message {
                Message::Text(text) => {
                    return serde_json::from_str(text.as_str())
                        .map_err(|_| unavailable("sent invalid JSON"))
                }
                Message::Binary(bytes) => {
                    return serde_json::from_slice(&bytes)
                        .map_err(|_| unavailable("sent invalid JSON"))
                }
                Message::Close(_) => return Err(unavailable("closed the connection")),
                _ => continue,
            }
        }
    }

    /// Send one command and return its `result`.
    pub async fn call(
        &mut self,
        command: &str,
        fields: Map<String, Value>,
    ) -> Result<Value, AppError> {
        let id = self.next_id;
        self.next_id += 1;
        let mut message = fields;
        message.insert("id".into(), json!(id));
        message.insert("type".into(), json!(command));
        self.send(Value::Object(message)).await?;
        loop {
            let answer = self.receive().await?;
            if answer.get("id").and_then(Value::as_u64) != Some(id) {
                continue;
            }
            if answer.get("type").and_then(Value::as_str) != Some("result") {
                continue;
            }
            if answer.get("success").and_then(Value::as_bool) == Some(true) {
                return Ok(answer.get("result").cloned().unwrap_or(Value::Null));
            }
            return Err(command_error(command, &answer));
        }
    }

    pub async fn close(mut self) {
        let _ = self.stream.close(None).await;
    }
}

fn command_error(command: &str, answer: &Value) -> AppError {
    let code = answer
        .pointer("/error/code")
        .and_then(Value::as_str)
        .unwrap_or("unknown_error");
    match code {
        "unauthorized" => AppError::Validation(format!(
            "Home Assistant did not allow {command}. Use a token from an administrator account."
        )),
        "unknown_command" => AppError::Validation(format!(
            "This Home Assistant does not support {command}. Update Home Assistant and try again."
        )),
        _ => AppError::DependencyUnavailable(format!(
            "Home Assistant could not run {command} ({code})"
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn websocket_url_follows_the_base_scheme() {
        let base = Url::parse("http://192.168.1.20:8123/").unwrap();
        assert_eq!(
            websocket_url(&base).unwrap().as_str(),
            "ws://192.168.1.20:8123/api/websocket"
        );
        let base = Url::parse("https://ha.example.com/").unwrap();
        assert_eq!(
            websocket_url(&base).unwrap().as_str(),
            "wss://ha.example.com/api/websocket"
        );
    }

    #[test]
    fn command_errors_explain_admin_and_version_problems() {
        let answer = json!({"success": false, "error": {"code": "unauthorized"}});
        assert!(matches!(
            command_error("x", &answer),
            AppError::Validation(_)
        ));
        let answer = json!({"success": false, "error": {"code": "home_assistant_error"}});
        assert!(matches!(
            command_error("x", &answer),
            AppError::DependencyUnavailable(_)
        ));
    }
}
