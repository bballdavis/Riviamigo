mod support;

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;

use argon2::{
    password_hash::{rand_core::OsRng, PasswordHasher, SaltString},
    Argon2,
};
use axum::{
    body::{to_bytes, Body},
    extract::ConnectInfo,
    http::{
        header::{
            ACCESS_CONTROL_ALLOW_HEADERS, ACCESS_CONTROL_REQUEST_HEADERS,
            ACCESS_CONTROL_REQUEST_METHOD, AUTHORIZATION, CACHE_CONTROL, CONTENT_TYPE, COOKIE,
            ETAG, IF_MATCH, ORIGIN, SET_COOKIE, VARY,
        },
        HeaderMap, Method, Request, StatusCode,
    },
    Router,
};
use serde_json::{json, Value};
use sqlx::{postgres::PgPoolOptions, Connection, PgPool};
use tower::ServiceExt;
use uuid::Uuid;

use support::TestDatabase;

use riviamigo_api::{
    config::{Config, OriginBindConfig, RateLimitConfig, RecoveryConfig, SecurityConfig},
    ingestion::supervisor::SupervisorHandle,
    keys::bootstrap_keys,
    middleware::auth::{AppState, JwtKeys},
    models::cost_profile::compute_cost,
    routes,
    services::cost::resolve_profile,
    services::geofences::match_geofence,
};

struct TestResponse {
    status: StatusCode,
    headers: HeaderMap,
    body: Value,
}

struct TestApp {
    router: Router,
    pool: PgPool,
    state: AppState,
    _database: TestDatabase,
}

impl TestApp {
    async fn new() -> Self {
        Self::new_with_rate_limit(RateLimitConfig::default()).await
    }

    async fn new_with_rate_limit(rate_limit: RateLimitConfig) -> Self {
        Self::new_with_rate_limit_and_pool_size(rate_limit, 1).await
    }

    async fn new_with_rate_limit_and_pool_size(
        rate_limit: RateLimitConfig,
        max_connections: u32,
    ) -> Self {
        Self::new_with_security(rate_limit, max_connections, SecurityConfig::default()).await
    }

    async fn new_with_security(
        rate_limit: RateLimitConfig,
        max_connections: u32,
        security: SecurityConfig,
    ) -> Self {
        let database = TestDatabase::create("riviamigo_test").await;
        let db_url = database.url().to_string();
        let pool = PgPoolOptions::new()
            .max_connections(max_connections)
            .connect(&db_url)
            .await
            .expect("db connect");
        sqlx::migrate!("./migrations")
            .run(&pool)
            .await
            .expect("migrate schema");

        let keys = bootstrap_keys(&pool, None, None, None)
            .await
            .expect("bootstrap keys");
        let jwt_keys =
            Arc::new(JwtKeys::new(&keys.jwt_private_pem, &keys.jwt_public_pem).expect("jwt keys"));

        let state = AppState {
            pool: pool.clone(),
            redis: redis::Client::open(
                std::env::var("RIVIAMIGO_TEST_REDIS_URL")
                    .unwrap_or_else(|_| "redis://127.0.0.1:6379/".into()),
            )
            .expect("redis client"),
            jwt_keys,
            age_key: keys.age_key,
            config: Config {
                database_url: db_url,
                redis_url: "redis://127.0.0.1:6379/".into(),
                jwt_secret: None,
                jwt_public_key: None,
                age_encryption_key: None,
                port: 0,
                allowed_origins: vec!["http://localhost:3000".into()],
                s3_endpoint: None,
                s3_access_key: None,
                s3_secret_key: None,
                backup_artifact_dir: std::env::temp_dir()
                    .join("riviamigo-auth-test-backups")
                    .to_string_lossy()
                    .into_owned(),
                backup_driver: "pg_dump".into(),
                backup_poll_interval_seconds: 60,
                restore_agent_url: "http://127.0.0.1:3002".into(),
                restore_agent_key_file: "/backups/.restore-agent-key".into(),
                recovery: RecoveryConfig::default(),
                origin_bind: OriginBindConfig::default(),
                security,
                rivian_ws_reconnect_initial_seconds: 10,
                rivian_ws_reconnect_max_seconds: 900,
                rivian_raw_event_retention_days: 7,
                rivian_persist_raw_events: true,
                rivian_suppress_duplicate_telemetry: true,
                riviamigo_env: None,
                cookie_insecure: None,
                allow_insecure_lan_http_auth: false,
                rate_limit,
                vehicle_image_cache_dir: std::env::temp_dir()
                    .join("riviamigo-auth-test-images")
                    .to_string_lossy()
                    .into_owned(),
            },
            nominatim_cache: Arc::new(tokio::sync::RwLock::new(std::collections::HashMap::new())),
            supervisor: SupervisorHandle::noop(),
            resources: Default::default(),
        };

        Self {
            router: routes::build_router(state.clone()),
            pool,
            state,
            _database: database,
        }
    }

    async fn request(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
        bearer_token: Option<&str>,
        cookie: Option<&str>,
    ) -> TestResponse {
        let mut req = Request::builder().method(method).uri(path);
        if let Some(token) = bearer_token {
            req = req.header(AUTHORIZATION, format!("Bearer {token}"));
        }
        if let Some(cookie_value) = cookie {
            req = req.header(COOKIE, cookie_value);
        }

        let mut request = if let Some(json_body) = body {
            req.header(CONTENT_TYPE, "application/json")
                .body(Body::from(json_body.to_string()))
                .expect("request body")
        } else {
            req.body(Body::empty()).expect("empty request")
        };
        request.extensions_mut().insert(ConnectInfo(SocketAddr::new(
            IpAddr::V4(Ipv4Addr::LOCALHOST),
            12345,
        )));

        let response = self
            .router
            .clone()
            .oneshot(request)
            .await
            .expect("router response");

        let status = response.status();
        let headers = response.headers().clone();
        let bytes = to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("body bytes");
        let body = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes)
                .unwrap_or_else(|_| json!({ "raw": String::from_utf8_lossy(&bytes).to_string() }))
        };

        TestResponse {
            status,
            headers,
            body,
        }
    }

    async fn request_with_forwarded_ip(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
        bearer_token: Option<&str>,
        cookie: Option<&str>,
        forwarded_ip: Option<&str>,
    ) -> TestResponse {
        let mut req = Request::builder().method(method).uri(path);
        if let Some(token) = bearer_token {
            req = req.header(AUTHORIZATION, format!("Bearer {token}"));
        }
        if let Some(cookie_value) = cookie {
            req = req.header(COOKIE, cookie_value);
        }
        if let Some(ip) = forwarded_ip {
            req = req.header("x-forwarded-for", ip);
        }

        let mut request = if let Some(json_body) = body {
            req.header(CONTENT_TYPE, "application/json")
                .body(Body::from(json_body.to_string()))
                .expect("request body")
        } else {
            req.body(Body::empty()).expect("empty request")
        };
        request.extensions_mut().insert(ConnectInfo(SocketAddr::new(
            IpAddr::V4(Ipv4Addr::LOCALHOST),
            12345,
        )));

        let response = self
            .router
            .clone()
            .oneshot(request)
            .await
            .expect("router response");

        let status = response.status();
        let headers = response.headers().clone();
        let bytes = to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("body bytes");
        let body = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes)
                .unwrap_or_else(|_| json!({ "raw": String::from_utf8_lossy(&bytes).to_string() }))
        };

        TestResponse {
            status,
            headers,
            body,
        }
    }

    async fn request_with_if_match(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
        bearer_token: &str,
        if_match: &str,
    ) -> TestResponse {
        self.request_with_resource_etags(method, path, body, bearer_token, if_match, None)
            .await
    }

    async fn request_with_resource_etags(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
        bearer_token: &str,
        if_match: &str,
        preference_if_match: Option<&str>,
    ) -> TestResponse {
        let mut req = Request::builder()
            .method(method)
            .uri(path)
            .header(AUTHORIZATION, format!("Bearer {bearer_token}"))
            .header(IF_MATCH, if_match);
        if let Some(preference_etag) = preference_if_match {
            req = req.header("x-theme-preferences-if-match", preference_etag);
        }
        let mut request = if let Some(json_body) = body {
            req = req.header(CONTENT_TYPE, "application/json");
            req.body(Body::from(json_body.to_string()))
                .expect("request body")
        } else {
            req.body(Body::empty()).expect("empty request")
        };
        request.extensions_mut().insert(ConnectInfo(SocketAddr::new(
            IpAddr::V4(Ipv4Addr::LOCALHOST),
            12345,
        )));
        let response = self
            .router
            .clone()
            .oneshot(request)
            .await
            .expect("router response");
        let status = response.status();
        let headers = response.headers().clone();
        let bytes = to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("body bytes");
        let body = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes)
                .unwrap_or_else(|_| json!({ "raw": String::from_utf8_lossy(&bytes).to_string() }))
        };
        TestResponse {
            status,
            headers,
            body,
        }
    }
}

fn deterministic_rate_limit_config() -> RateLimitConfig {
    RateLimitConfig {
        auth_public_per_minute: 1,
        auth_public_burst: 2,
        auth_metadata_per_minute: 1,
        auth_metadata_burst: 1,
        heavy_read_per_minute: 1,
        heavy_read_burst: 1,
        ..RateLimitConfig::default()
    }
}

async fn register_and_login(app: &TestApp, email: &str) -> String {
    let response = app
        .request(
            Method::POST,
            "/v1/auth/register",
            Some(json!({"email": email, "password": "hunter2hunter2"})),
            None,
            None,
        )
        .await;

    if response.status != StatusCode::OK && response.status != StatusCode::CREATED {
        panic!(
            "register failed: status={} body={}",
            response.status, response.body
        );
    }

    response.body["access_token"]
        .as_str()
        .unwrap_or_else(|| panic!("missing access token: body={}", response.body))
        .to_string()
}

async fn insert_user_and_login(app: &TestApp, email: &str, password: &str) -> String {
    let salt = SaltString::generate(&mut OsRng);
    let password_hash = Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .expect("hash password")
        .to_string();
    sqlx::query("INSERT INTO riviamigo.users (email, password_hash) VALUES ($1, $2)")
        .bind(email)
        .bind(password_hash)
        .execute(&app.pool)
        .await
        .expect("insert user");

    let response = app
        .request(
            Method::POST,
            "/v1/auth/login",
            Some(json!({"email": email, "password": password})),
            None,
            None,
        )
        .await;
    assert_eq!(
        response.status,
        StatusCode::OK,
        "login failed: {}",
        response.body
    );
    response.body["access_token"]
        .as_str()
        .expect("access token")
        .to_string()
}

async fn insert_vehicle(pool: &PgPool, user_id: Uuid, rivian_vehicle_id: &str, name: &str) -> Uuid {
    let vehicle_id = sqlx::query_scalar!(
        "INSERT INTO riviamigo.vehicles (user_id, rivian_vehicle_id, model, name) VALUES ($1, $2, $3, $4) RETURNING id",
        user_id,
        rivian_vehicle_id,
        "R1T",
        name,
    )
    .fetch_one(pool)
    .await
    .expect("insert vehicle");
    sqlx::query(
        "INSERT INTO riviamigo.vehicle_memberships (vehicle_id, user_id, role, is_default)
         VALUES ($1, $2, 'owner', FALSE)",
    )
    .bind(vehicle_id)
    .bind(user_id)
    .execute(pool)
    .await
    .expect("insert vehicle membership");
    vehicle_id
}

async fn set_default_vehicle(pool: &PgPool, user_id: Uuid, vehicle_id: Uuid) {
    sqlx::query!(
        "UPDATE riviamigo.users SET default_vehicle_id = $1 WHERE id = $2",
        vehicle_id,
        user_id,
    )
    .execute(pool)
    .await
    .expect("set default vehicle");
}

async fn insert_trip(
    pool: &PgPool,
    vehicle_id: Uuid,
    started_at: chrono::DateTime<chrono::Utc>,
    ended_at: chrono::DateTime<chrono::Utc>,
) -> Uuid {
    sqlx::query_scalar!(
        "INSERT INTO riviamigo.trips (vehicle_id, started_at, ended_at) VALUES ($1, $2, $3) RETURNING id",
        vehicle_id,
        started_at,
        ended_at,
    )
    .fetch_one(pool)
    .await
    .expect("insert trip")
}

// ── Register ──────────────────────────────────────────────────────────────────

#[tokio::test]
async fn register_success_returns_access_token() {
    let app = TestApp::new().await;
    let res = app
        .request(
            Method::POST,
            "/v1/auth/register",
            Some(json!({"email": "alice@example.com", "password": "hunter2hunter2"})),
            None,
            None,
        )
        .await;

    assert_eq!(res.status, StatusCode::CREATED);
    assert!(res.body["access_token"].is_string());
    assert!(res.body["expires_in"].is_number());
}

#[tokio::test]
async fn register_auto_login_sets_refresh_cookie() {
    let app = TestApp::new().await;
    let res = app
        .request(
            Method::POST,
            "/v1/auth/register",
            Some(json!({"email": "bob@example.com", "password": "hunter2hunter2"})),
            None,
            None,
        )
        .await;

    assert_eq!(res.status, StatusCode::CREATED);
    let cookie_header = res
        .headers
        .get(SET_COOKIE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    assert!(cookie_header.contains("refresh_token="));
}

#[tokio::test]
async fn register_duplicate_email_returns_validation_error() {
    let app = TestApp::new().await;
    let payload = json!({"email": "carol@example.com", "password": "hunter2hunter2"});

    let first = app
        .request(
            Method::POST,
            "/v1/auth/register",
            Some(payload.clone()),
            None,
            None,
        )
        .await;
    assert_eq!(first.status, StatusCode::CREATED);

    let second = app
        .request(Method::POST, "/v1/auth/register", Some(payload), None, None)
        .await;
    assert_eq!(second.status, StatusCode::FORBIDDEN);
    assert_eq!(second.body["error"]["message"], "Forbidden");
}

#[tokio::test]
async fn register_short_password_returns_validation_error() {
    let app = TestApp::new().await;
    let res = app
        .request(
            Method::POST,
            "/v1/auth/register",
            Some(json!({"email": "dave@example.com", "password": "short"})),
            None,
            None,
        )
        .await;

    assert_eq!(res.status, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(res.body["error"]["message"].is_string());
}

#[tokio::test]
async fn register_empty_email_returns_validation_error() {
    let app = TestApp::new().await;
    let res = app
        .request(
            Method::POST,
            "/v1/auth/register",
            Some(json!({"email": "", "password": "hunter2hunter2"})),
            None,
            None,
        )
        .await;

    assert_eq!(res.status, StatusCode::UNPROCESSABLE_ENTITY);
}

// ── Login ─────────────────────────────────────────────────────────────────────

#[tokio::test]
async fn login_success_returns_access_token() {
    let app = TestApp::new().await;
    let creds = json!({"email": "eve@example.com", "password": "securepassword"});

    let reg = app
        .request(
            Method::POST,
            "/v1/auth/register",
            Some(creds.clone()),
            None,
            None,
        )
        .await;
    assert_eq!(reg.status, StatusCode::CREATED);

    let login = app
        .request(Method::POST, "/v1/auth/login", Some(creds), None, None)
        .await;
    assert_eq!(login.status, StatusCode::OK);
    assert!(login.body["access_token"].is_string());
    assert!(login.body["expires_in"].is_number());
}

#[tokio::test]
async fn login_wrong_password_returns_401() {
    let app = TestApp::new().await;
    app.request(
        Method::POST,
        "/v1/auth/register",
        Some(json!({"email": "frank@example.com", "password": "correctpassword"})),
        None,
        None,
    )
    .await;

    let res = app
        .request(
            Method::POST,
            "/v1/auth/login",
            Some(json!({"email": "frank@example.com", "password": "wrongpassword"})),
            None,
            None,
        )
        .await;

    assert_eq!(res.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn login_unknown_email_returns_401() {
    let app = TestApp::new().await;
    let res = app
        .request(
            Method::POST,
            "/v1/auth/login",
            Some(json!({"email": "ghost@example.com", "password": "doesnotmatter"})),
            None,
            None,
        )
        .await;

    assert_eq!(res.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn login_email_is_case_insensitive() {
    let app = TestApp::new().await;
    app.request(
        Method::POST,
        "/v1/auth/register",
        Some(json!({"email": "Grace@Example.COM", "password": "mypassword123"})),
        None,
        None,
    )
    .await;

    let res = app
        .request(
            Method::POST,
            "/v1/auth/login",
            Some(json!({"email": "grace@example.com", "password": "mypassword123"})),
            None,
            None,
        )
        .await;

    assert_eq!(res.status, StatusCode::OK);
}

// ── /auth/me ──────────────────────────────────────────────────────────────────

#[tokio::test]
async fn me_returns_user_info_with_valid_token() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "henry@example.com").await;

    let res = app
        .request(Method::GET, "/v1/auth/me", None, Some(&token), None)
        .await;

    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(res.body["email"], "henry@example.com");
}

#[tokio::test]
async fn me_returns_401_without_token() {
    let app = TestApp::new().await;
    let res = app
        .request(Method::GET, "/v1/auth/me", None, None, None)
        .await;
    assert_eq!(res.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn v2_themes_are_account_scoped_revision_pinned_and_v1_compatible() {
    let app = TestApp::new().await;
    let mut preflight = Request::builder()
        .method(Method::OPTIONS)
        .uri("/v2/themes/example/rollback")
        .header(ORIGIN, "http://localhost:3000")
        .header(ACCESS_CONTROL_REQUEST_METHOD, "POST")
        .header(
            ACCESS_CONTROL_REQUEST_HEADERS,
            "content-type,if-match,x-theme-preferences-if-match",
        )
        .body(Body::empty())
        .expect("preflight request");
    preflight
        .extensions_mut()
        .insert(ConnectInfo(SocketAddr::new(
            IpAddr::V4(Ipv4Addr::LOCALHOST),
            12345,
        )));
    let preflight_response = app
        .router
        .clone()
        .oneshot(preflight)
        .await
        .expect("preflight response");
    assert!(preflight_response.status().is_success());
    let allowed_headers = preflight_response
        .headers()
        .get(ACCESS_CONTROL_ALLOW_HEADERS)
        .and_then(|value| value.to_str().ok())
        .expect("allowed CORS headers");
    assert!(allowed_headers.split(',').any(|value| value
        .trim()
        .eq_ignore_ascii_case("x-theme-preferences-if-match")));
    let owner_token = register_and_login(&app, "theme-owner@example.com").await;
    let other_token =
        insert_user_and_login(&app, "theme-other@example.com", "correctpassword123").await;

    let defaults = app
        .request(
            Method::GET,
            "/v2/auth/preferences/theme",
            None,
            Some(&owner_token),
            None,
        )
        .await;
    assert_eq!(defaults.status, StatusCode::OK);
    assert_eq!(defaults.body["mode"], "dark");
    assert_eq!(defaults.body["selection"]["themeId"], "classic");
    assert!(defaults.headers.get(ETAG).is_some());
    assert_eq!(
        defaults
            .headers
            .get(CACHE_CONTROL)
            .and_then(|v| v.to_str().ok()),
        Some("private, no-store")
    );
    let vary = defaults
        .headers
        .get(VARY)
        .and_then(|v| v.to_str().ok())
        .expect("identity Vary");
    assert!(vary
        .split(',')
        .any(|v| v.trim().eq_ignore_ascii_case("authorization")));
    assert!(vary
        .split(',')
        .any(|v| v.trim().eq_ignore_ascii_case("cookie")));
    let default_preference_etag = defaults
        .headers
        .get(ETAG)
        .and_then(|value| value.to_str().ok())
        .expect("default preference ETag")
        .to_owned();

    let created = app
        .request(
            Method::POST,
            "/v2/themes",
            Some(json!({ "name": "My telemetry theme", "baseThemeId": "classic" })),
            Some(&owner_token),
            None,
        )
        .await;
    assert_eq!(created.status, StatusCode::OK, "{}", created.body);
    let theme_id = created.body["themeId"].as_str().expect("theme id");
    let create_etag = created
        .headers
        .get(ETAG)
        .and_then(|value| value.to_str().ok())
        .expect("create ETag");

    let saved = app
        .request_with_if_match(
            Method::POST,
            &format!("/v2/themes/{theme_id}/revisions"),
            Some(json!({
                "definition": {
                    "theme": "classic",
                    "tokens": { "accent": { "light": "#123456", "dark": "#abcdef" } },
                    "series": { "series-16": { "light": "#224466", "dark": "#6688aa" } }
                }
            })),
            &owner_token,
            create_etag,
        )
        .await;
    assert_eq!(saved.status, StatusCode::OK, "{}", saved.body);
    assert_eq!(saved.body["revision"], 1);
    let saved_etag = saved
        .headers
        .get(ETAG)
        .and_then(|value| value.to_str().ok())
        .expect("revision ETag");

    let stale_write = app
        .request_with_if_match(
            Method::POST,
            &format!("/v2/themes/{theme_id}/revisions"),
            Some(json!({ "definition": { "theme": "classic" } })),
            &owner_token,
            create_etag,
        )
        .await;
    assert_eq!(stale_write.status, StatusCode::CONFLICT);

    let published = app
        .request_with_resource_etags(
            Method::POST,
            &format!("/v2/themes/{theme_id}/revisions/1/publish"),
            Some(json!({ "apply": true })),
            &owner_token,
            saved_etag,
            Some(&default_preference_etag),
        )
        .await;
    assert_eq!(published.status, StatusCode::OK, "{}", published.body);
    assert_eq!(published.body["applied"], true);

    let selected = app
        .request(
            Method::GET,
            "/v2/auth/preferences/theme",
            None,
            Some(&owner_token),
            None,
        )
        .await;
    assert_eq!(selected.body["selection"]["kind"], "custom");
    assert_eq!(selected.body["selection"]["revision"], 1);
    assert_eq!(
        selected.body["selection"]["definition"]["tokens"]["accent"]["dark"],
        "#abcdef"
    );

    let published_etag = published
        .headers
        .get(ETAG)
        .and_then(|value| value.to_str().ok())
        .expect("published theme ETag");
    let saved_second = app
        .request_with_if_match(
            Method::POST,
            &format!("/v2/themes/{theme_id}/revisions"),
            Some(json!({
                "definition": {
                    "theme": "classic",
                    "tokens": { "accent": { "light": "#654321", "dark": "#fedcba" } }
                }
            })),
            &owner_token,
            published_etag,
        )
        .await;
    assert_eq!(saved_second.status, StatusCode::OK, "{}", saved_second.body);
    let saved_second_etag = saved_second
        .headers
        .get(ETAG)
        .and_then(|value| value.to_str().ok())
        .expect("second revision ETag");
    let published_second = app
        .request_with_if_match(
            Method::POST,
            &format!("/v2/themes/{theme_id}/revisions/2/publish"),
            Some(json!({ "apply": false })),
            &owner_token,
            saved_second_etag,
        )
        .await;
    assert_eq!(
        published_second.status,
        StatusCode::OK,
        "{}",
        published_second.body
    );
    let still_pinned = app
        .request(
            Method::GET,
            "/v2/auth/preferences/theme",
            None,
            Some(&owner_token),
            None,
        )
        .await;
    assert_eq!(still_pinned.body["selection"]["revision"], 1);

    let published_second_etag = published_second
        .headers
        .get(ETAG)
        .and_then(|value| value.to_str().ok())
        .expect("second publication ETag");
    let current_preference_etag = still_pinned
        .headers
        .get(ETAG)
        .and_then(|value| value.to_str().ok())
        .expect("current preference ETag");
    let stale_rollback = app
        .request_with_resource_etags(
            Method::POST,
            &format!("/v2/themes/{theme_id}/rollback"),
            Some(json!({ "revision": 2 })),
            &owner_token,
            published_second_etag,
            Some(&default_preference_etag),
        )
        .await;
    assert_eq!(stale_rollback.status, StatusCode::CONFLICT);
    let rolled_back = app
        .request_with_resource_etags(
            Method::POST,
            &format!("/v2/themes/{theme_id}/rollback"),
            Some(json!({ "revision": 2 })),
            &owner_token,
            published_second_etag,
            Some(current_preference_etag),
        )
        .await;
    assert_eq!(rolled_back.status, StatusCode::OK, "{}", rolled_back.body);
    assert_eq!(rolled_back.body["mode"], "dark");
    assert_eq!(rolled_back.body["selection"]["revision"], 2);
    assert_eq!(
        rolled_back.body["selection"]["definition"]["tokens"]["accent"]["dark"],
        "#fedcba"
    );

    let catalog = app
        .request(
            Method::GET,
            "/v2/themes/catalog",
            None,
            Some(&owner_token),
            None,
        )
        .await;
    assert_eq!(catalog.status, StatusCode::OK);
    assert_eq!(
        catalog.body["customThemes"][0]["publishedDefinition"]["tokens"]["accent"]["dark"],
        "#fedcba"
    );

    let legacy_mode_only = app
        .request(
            Method::PUT,
            "/v1/auth/preferences",
            Some(json!({ "theme": { "mode": "system", "palette": "classic" } })),
            Some(&owner_token),
            None,
        )
        .await;
    assert_eq!(legacy_mode_only.status, StatusCode::OK);
    let preserved = app
        .request(
            Method::GET,
            "/v2/auth/preferences/theme",
            None,
            Some(&owner_token),
            None,
        )
        .await;
    assert_eq!(preserved.body["mode"], "system");
    assert_eq!(preserved.body["selection"]["kind"], "custom");

    let forbidden = app
        .request(
            Method::GET,
            &format!("/v2/themes/{theme_id}"),
            None,
            Some(&other_token),
            None,
        )
        .await;
    assert_eq!(forbidden.status, StatusCode::NOT_FOUND);

    let switched = app
        .request(
            Method::PUT,
            "/v1/auth/preferences",
            Some(json!({ "theme": { "mode": "dark", "palette": "rad" } })),
            Some(&owner_token),
            None,
        )
        .await;
    assert_eq!(switched.status, StatusCode::OK);
    let builtin = app
        .request(
            Method::GET,
            "/v2/auth/preferences/theme",
            None,
            Some(&owner_token),
            None,
        )
        .await;
    assert_eq!(builtin.body["selection"]["kind"], "builtin");
    assert_eq!(builtin.body["selection"]["themeId"], "rad");
}

#[tokio::test]
async fn concurrent_theme_creation_enforces_the_per_account_limit() {
    let app = TestApp::new_with_rate_limit_and_pool_size(RateLimitConfig::default(), 4).await;
    let owner_token = register_and_login(&app, "theme-limit-owner@example.com").await;
    let owner_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM riviamigo.users WHERE email = 'theme-limit-owner@example.com'",
    )
    .fetch_one(&app.pool)
    .await
    .expect("owner id");

    for index in 0..19 {
        sqlx::query(
            "INSERT INTO riviamigo.user_themes (owner_id, name, base_theme_id)
             VALUES ($1, $2, 'classic')",
        )
        .bind(owner_id)
        .bind(format!("Seed theme {index}"))
        .execute(&app.pool)
        .await
        .expect("seed theme");
    }

    let (first, second) = tokio::join!(
        app.request(
            Method::POST,
            "/v2/themes",
            Some(json!({ "name": "Concurrent theme A", "baseThemeId": "classic" })),
            Some(&owner_token),
            None,
        ),
        app.request(
            Method::POST,
            "/v2/themes",
            Some(json!({ "name": "Concurrent theme B", "baseThemeId": "classic" })),
            Some(&owner_token),
            None,
        ),
    );

    let statuses = [first.status, second.status];
    assert!(statuses.contains(&StatusCode::OK), "statuses: {statuses:?}");
    assert!(
        statuses.contains(&StatusCode::UNPROCESSABLE_ENTITY),
        "statuses: {statuses:?}"
    );
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM riviamigo.user_themes WHERE owner_id = $1 AND retired_at IS NULL",
    )
    .bind(owner_id)
    .fetch_one(&app.pool)
    .await
    .expect("theme count");
    assert_eq!(count, 20);
}

#[tokio::test]
async fn deleting_theme_owner_cleans_history_but_direct_revision_mutation_is_rejected() {
    let app = TestApp::new().await;
    let admin_token = register_and_login(&app, "theme-delete-admin@example.com").await;
    let owner_token =
        insert_user_and_login(&app, "theme-delete-owner@example.com", "correctpassword123").await;
    let owner_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM riviamigo.users WHERE email = 'theme-delete-owner@example.com'",
    )
    .fetch_one(&app.pool)
    .await
    .expect("owner id");
    let created = app
        .request(
            Method::POST,
            "/v2/themes",
            Some(json!({"name":"Delete me","baseThemeId":"classic"})),
            Some(&owner_token),
            None,
        )
        .await;
    assert_eq!(created.status, StatusCode::OK, "{}", created.body);
    let theme_id: Uuid = created.body["themeId"]
        .as_str()
        .expect("theme id")
        .parse()
        .expect("uuid");
    let create_etag = created
        .headers
        .get(ETAG)
        .and_then(|v| v.to_str().ok())
        .expect("create ETag");
    let saved = app.request_with_if_match(Method::POST, &format!("/v2/themes/{theme_id}/revisions"), Some(json!({"definition":{"theme":"classic","tokens":{"accent":{"light":"#123456","dark":"#abcdef"}}}})), &owner_token, create_etag).await;
    assert_eq!(saved.status, StatusCode::OK, "{}", saved.body);
    let direct_update = sqlx::query(
        "UPDATE riviamigo.user_theme_revisions SET definition = definition WHERE theme_id = $1",
    )
    .bind(theme_id)
    .execute(&app.pool)
    .await;
    assert!(direct_update
        .expect_err("revision update must be rejected")
        .to_string()
        .contains("append-only"));
    let direct_delete = sqlx::query(
        "DELETE FROM riviamigo.user_theme_revisions WHERE theme_id = $1 AND revision = 1",
    )
    .bind(theme_id)
    .execute(&app.pool)
    .await;
    assert!(direct_delete
        .expect_err("revision delete must be rejected")
        .to_string()
        .contains("append-only"));
    let revision_etag = saved
        .headers
        .get(ETAG)
        .and_then(|v| v.to_str().ok())
        .expect("revision ETag");
    let preferences = app
        .request(
            Method::GET,
            "/v2/auth/preferences/theme",
            None,
            Some(&owner_token),
            None,
        )
        .await;
    let preference_etag = preferences
        .headers
        .get(ETAG)
        .and_then(|v| v.to_str().ok())
        .expect("preference ETag");
    let published = app
        .request_with_resource_etags(
            Method::POST,
            &format!("/v2/themes/{theme_id}/revisions/1/publish"),
            Some(json!({"apply":true})),
            &owner_token,
            revision_etag,
            Some(preference_etag),
        )
        .await;
    assert_eq!(published.status, StatusCode::OK, "{}", published.body);
    let deleted = app
        .request(
            Method::DELETE,
            &format!("/v1/admin/users/{owner_id}"),
            None,
            Some(&admin_token),
            None,
        )
        .await;
    assert_eq!(deleted.status, StatusCode::OK, "{}", deleted.body);
    let remaining: (i64, i64, i64, i64, i64) = sqlx::query_as("SELECT (SELECT count(*) FROM riviamigo.users WHERE id = $1), (SELECT count(*) FROM riviamigo.user_preferences WHERE user_id = $1), (SELECT count(*) FROM riviamigo.user_themes WHERE id = $2), (SELECT count(*) FROM riviamigo.user_theme_revisions WHERE theme_id = $2), (SELECT count(*) FROM riviamigo.user_theme_publications WHERE theme_id = $2)").bind(owner_id).bind(theme_id).fetch_one(&app.pool).await.expect("cleanup counts");
    assert_eq!(remaining, (0, 0, 0, 0, 0));
}

// ── Logout + Refresh ──────────────────────────────────────────────────────────

#[tokio::test]
async fn refresh_returns_access_token_when_refresh_cookie_is_present() {
    let app = TestApp::new().await;
    let register = app
        .request(
            Method::POST,
            "/v1/auth/register",
            Some(json!({"email": "jane@example.com", "password": "hunter2hunter2"})),
            None,
            None,
        )
        .await;
    let refresh_cookie = register
        .headers
        .get(SET_COOKIE)
        .and_then(|value| value.to_str().ok())
        .expect("refresh cookie")
        .split(';')
        .next()
        .expect("cookie pair")
        .to_string();

    let refresh = app
        .request(
            Method::POST,
            "/v1/auth/refresh",
            None,
            None,
            Some(&refresh_cookie),
        )
        .await;

    assert_eq!(refresh.status, StatusCode::OK);
    assert!(refresh.body["access_token"].is_string());
}

fn response_cookie(response: &TestResponse) -> String {
    response
        .headers
        .get(SET_COOKIE)
        .unwrap()
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_owned()
}

#[tokio::test]
async fn full_metric_stream_preserves_points_across_cursor_chunks_and_compact_samples() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "metrics-stream@example.com").await;
    let user: Uuid = sqlx::query_scalar(
        "SELECT id FROM riviamigo.users WHERE email='metrics-stream@example.com'",
    )
    .fetch_one(&app.pool)
    .await
    .unwrap();
    let vehicle = insert_vehicle(&app.pool, user, "metrics-fixture", "Metrics").await;
    sqlx::query("INSERT INTO timeseries.telemetry (vehicle_id, ts, battery_level) SELECT $1, '2026-01-01T00:00:00Z'::timestamptz + n * interval '1 second', (n % 100)::float8 FROM generate_series(0, 25004) n")
        .bind(vehicle).execute(&app.pool).await.unwrap();
    let path = format!("/v1/metrics/series?vehicle_id={vehicle}&metric=battery_level&bucket=raw&from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z");
    let full = app
        .request(Method::GET, &path, None, Some(&token), None)
        .await;
    assert_eq!(full.status, StatusCode::OK, "{}", full.body);
    let points = full.body.as_array().expect("complete JSON array");
    assert_eq!(points.len(), 25005);
    assert_eq!(points[0]["value"], 0.0);
    assert_eq!(points[25004]["value"], 4.0);
    let batch = app.request(Method::POST, "/v1/metrics/batch", Some(json!({"vehicle_id":vehicle,"metrics":[{"metric":"battery_level","include_series":true,"include_latest":false}],"bucket":"raw","density":"compact","max_points":200,"from":"2026-01-01T00:00:00Z","to":"2026-01-02T00:00:00Z"})), Some(&token), None).await;
    assert_eq!(batch.status, StatusCode::OK, "{}", batch.body);
    let sampled = batch.body["series"][0]["points"]
        .as_array()
        .expect("series points");
    assert_eq!(sampled.len(), 96);
    for (index, point) in sampled.iter().enumerate() {
        assert_eq!(point, &points[index * 25004 / 95]);
    }
    let full_batch = app.request(Method::POST, "/v1/metrics/batch", Some(json!({"vehicle_id":vehicle,"metrics":[{"metric":"battery_level","include_series":true,"include_latest":false}],"density":"full","from":"2026-01-01T00:00:00Z","to":"2026-01-02T00:00:00Z"})), Some(&token), None).await;
    assert_eq!(full_batch.body["series"][0]["points"], full.body);
    // A slow/disconnected client must release both the snapshot connection and
    // heavy-read admission; it cannot pin a pool slot indefinitely.
    use futures::StreamExt;
    let request = Request::builder()
        .uri(&path)
        .header(AUTHORIZATION, format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();
    let response = app.router.clone().oneshot(request).await.unwrap();
    let mut body = response.into_body().into_data_stream();
    assert!(body.next().await.unwrap().is_ok());
    drop(body);
    let connection = tokio::time::timeout(std::time::Duration::from_secs(3), app.pool.acquire())
        .await
        .unwrap()
        .unwrap();
    drop(connection);
    let mut permits = Vec::new();
    for _ in 0..app.state.config.security.metrics_max_per_user {
        permits.push(
            app.state
                .resources
                .heavy(user, &app.state.config.security)
                .unwrap(),
        );
    }
    assert!(app
        .state
        .resources
        .heavy(user, &app.state.config.security)
        .is_err());
}

#[tokio::test]
async fn cancelled_metric_and_grafana_reads_cancel_active_database_work_before_releasing_quota() {
    let app = TestApp::new_with_security(
        RateLimitConfig::default(),
        4,
        SecurityConfig {
            metrics_timeout_seconds: 2,
            ..Default::default()
        },
    )
    .await;
    let token = register_and_login(&app, "active-query-cancel@example.com").await;
    let user: Uuid = sqlx::query_scalar(
        "SELECT id FROM riviamigo.users WHERE email='active-query-cancel@example.com'",
    )
    .fetch_one(&app.pool)
    .await
    .unwrap();
    let vehicle = insert_vehicle(&app.pool, user, "active-query-cancel", "Cancellation").await;
    for route in ["series", "value", "grafana"] {
        let mut blocker = app.pool.begin().await.unwrap();
        sqlx::query("LOCK TABLE timeseries.telemetry IN ACCESS EXCLUSIVE MODE")
            .execute(&mut *blocker)
            .await
            .unwrap();
        let request = if route == "grafana" {
            Request::builder().method(Method::POST).uri("/v1/grafana/query")
                .header(CONTENT_TYPE, "application/json").header(AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::from(json!({"range":{"from":"2026-01-01T00:00:00Z","to":"2026-01-02T00:00:00Z"},"targets":[{"target":"battery_level","vehicleId":vehicle}]}).to_string())).unwrap()
        } else {
            Request::builder().uri(format!("/v1/metrics/{route}?vehicle_id={vehicle}&metric=battery_level&bucket=raw&from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z"))
                .header(AUTHORIZATION, format!("Bearer {token}")).body(Body::empty()).unwrap()
        };
        let router = app.router.clone();
        let waiter = tokio::spawn(async move {
            let response = router.oneshot(request).await.unwrap();
            // For a stream, leave body consumption pending on the blocked SQL.
            to_bytes(response.into_body(), usize::MAX).await
        });
        let pid = tokio::time::timeout(std::time::Duration::from_secs(3), async {
            loop {
                let pid: Option<i32> = sqlx::query_scalar("SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND state='active' AND wait_event_type='Lock' AND query LIKE '%timeseries.telemetry%' LIMIT 1")
                    .fetch_optional(&app.pool).await.unwrap();
                if let Some(pid) = pid { break pid; }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        }).await.expect("actual database statement reached the lock");
        let held: Vec<_> = (1..app.state.config.security.metrics_max_per_user)
            .map(|_| {
                app.state
                    .resources
                    .heavy(user, &app.state.config.security)
                    .unwrap()
            })
            .collect();
        waiter.abort();
        assert!(waiter.await.unwrap_err().is_cancelled());
        tokio::task::yield_now().await;
        // Cleanup owns the last permit while cancellation/drain is pending.
        assert!(
            app.state
                .resources
                .heavy(user, &app.state.config.security)
                .is_err(),
            "{route}"
        );
        // Observe from a dedicated connection: a pooled one could be the
        // request's own backend, just returned to the pool, which would then
        // report itself as active.
        let mut observer = sqlx::PgConnection::connect_with(&app.pool.connect_options())
            .await
            .unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(3), async {
            loop {
                // Sample admission before the backend. A permit obtained here
                // was released earlier, so a backend still active afterwards
                // is a genuine early release. Sampling the backend first races
                // with a release that lands between the two reads.
                let permit = app.state.resources.heavy(user, &app.state.config.security);
                let active: bool = sqlx::query_scalar(
                    "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND state='active')",
                )
                .bind(pid)
                .fetch_one(&mut observer)
                .await
                .unwrap();
                if permit.is_ok() {
                    assert!(!active, "active {route} backend must retain admission");
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("cancelled backend drained and quota released");
        // The table lock remains held: completion proves cancellation, rather
        // than the blocked query simply becoming able to run.
        blocker.rollback().await.unwrap();
        drop(held);
    }
    // The database deadline must also end an actively blocked Grafana query
    // when its client keeps waiting, rather than only timing out its future.
    let mut blocker = app.pool.begin().await.unwrap();
    sqlx::query("LOCK TABLE timeseries.telemetry IN ACCESS EXCLUSIVE MODE")
        .execute(&mut *blocker)
        .await
        .unwrap();
    let timed = tokio::time::timeout(std::time::Duration::from_secs(4), app.request(
        Method::POST, "/v1/grafana/query",
        Some(json!({"range":{"from":"2026-01-01T00:00:00Z","to":"2026-01-02T00:00:00Z"},"targets":[{"target":"battery_level","vehicleId":vehicle}]})),
        Some(&token), None,
    )).await.expect("database deadline returns while table is still locked");
    assert!(!timed.status.is_success());
    // The response can return on the request's own deadline while cleanup is
    // still cancelling the statement, so wait briefly for it to end. The table
    // stays locked throughout, so ending proves cancellation, not completion.
    tokio::time::timeout(std::time::Duration::from_secs(3), async {
        loop {
            let pending: i64 = sqlx::query_scalar("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND state='active' AND wait_event_type='Lock' AND query LIKE '%timeseries.telemetry%'")
                .fetch_one(&app.pool).await.unwrap();
            if pending == 0 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("Grafana server statement ended at its deadline");
    blocker.rollback().await.unwrap();
}

#[tokio::test]
async fn replay_revokes_the_rotated_descendant_and_its_access_token() {
    let app = TestApp::new().await;
    let register = app
        .request(
            Method::POST,
            "/v1/auth/register",
            Some(json!({"email":"replay@example.com","password":"hunter2hunter2"})),
            None,
            None,
        )
        .await;
    let original = response_cookie(&register);
    let rotation = app
        .request(
            Method::POST,
            "/v1/auth/refresh",
            None,
            None,
            Some(&original),
        )
        .await;
    assert_eq!(rotation.status, StatusCode::OK);
    let descendant = response_cookie(&rotation);
    let token = rotation.body["access_token"].as_str().unwrap();
    assert_eq!(
        app.request(Method::GET, "/v1/auth/me", None, Some(token), None)
            .await
            .status,
        StatusCode::OK
    );
    assert_eq!(
        app.request(
            Method::POST,
            "/v1/auth/refresh",
            None,
            None,
            Some(&original)
        )
        .await
        .status,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        app.request(
            Method::POST,
            "/v1/auth/refresh",
            None,
            None,
            Some(&descendant)
        )
        .await
        .status,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        app.request(Method::GET, "/v1/auth/me", None, Some(token), None)
            .await
            .status,
        StatusCode::UNAUTHORIZED
    );
    let active: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM riviamigo.refresh_tokens WHERE revoked_at IS NULL",
    )
    .fetch_one(&app.pool)
    .await
    .unwrap();
    assert_eq!(active, 0);
}

#[tokio::test]
async fn disabled_and_deleted_accounts_fail_closed_for_existing_access_tokens() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "missing@example.com").await;
    sqlx::query(
        "UPDATE riviamigo.users SET is_disabled = TRUE WHERE email = 'missing@example.com'",
    )
    .execute(&app.pool)
    .await
    .unwrap();
    assert_eq!(
        app.request(Method::GET, "/v1/auth/me", None, Some(&token), None)
            .await
            .status,
        StatusCode::FORBIDDEN
    );
    sqlx::query("DELETE FROM riviamigo.users WHERE email = 'missing@example.com'")
        .execute(&app.pool)
        .await
        .unwrap();
    assert_eq!(
        app.request(Method::GET, "/v1/auth/me", None, Some(&token), None)
            .await
            .status,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn administrative_disablement_revokes_sessions_after_reenable() {
    let app = TestApp::new().await;
    let administrator = register_and_login(&app, "disable-admin@example.com").await;
    let existing =
        insert_user_and_login(&app, "disable-target@example.com", "hunter2hunter2").await;
    let login = app
        .request(
            Method::POST,
            "/v1/auth/login",
            Some(json!({
                "email":"disable-target@example.com", "password":"hunter2hunter2"
            })),
            None,
            None,
        )
        .await;
    assert_eq!(login.status, StatusCode::OK);
    let cookie = response_cookie(&login);
    let target: Uuid = sqlx::query_scalar("SELECT id FROM riviamigo.users WHERE email=$1")
        .bind("disable-target@example.com")
        .fetch_one(&app.pool)
        .await
        .unwrap();
    let path = format!("/v1/admin/users/{target}");
    for disabled in [true, false] {
        assert_eq!(
            app.request(
                Method::PATCH,
                &path,
                Some(json!({"is_disabled":disabled})),
                Some(&administrator),
                None
            )
            .await
            .status,
            StatusCode::OK
        );
    }
    assert_eq!(
        app.request(Method::GET, "/v1/auth/me", None, Some(&existing), None)
            .await
            .status,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        app.request(Method::POST, "/v1/auth/refresh", None, None, Some(&cookie))
            .await
            .status,
        StatusCode::UNAUTHORIZED
    );
    let active: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM riviamigo.session_families WHERE user_id=$1 AND revoked_at IS NULL",
    )
    .bind(target)
    .fetch_one(&app.pool)
    .await
    .unwrap();
    assert_eq!(active, 0);
    let fresh = app
        .request(
            Method::POST,
            "/v1/auth/login",
            Some(json!({
                "email":"disable-target@example.com", "password":"hunter2hunter2"
            })),
            None,
            None,
        )
        .await;
    assert_eq!(fresh.status, StatusCode::OK);
    assert_eq!(
        app.request(
            Method::GET,
            "/v1/auth/me",
            None,
            fresh.body["access_token"].as_str(),
            None
        )
        .await
        .status,
        StatusCode::OK
    );
}

#[tokio::test]
async fn logout_clears_cookie() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "iris@example.com").await;

    let res = app
        .request(Method::POST, "/v1/auth/logout", None, Some(&token), None)
        .await;

    assert_eq!(res.status, StatusCode::NO_CONTENT);
    let cookie = res
        .headers
        .get(SET_COOKIE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    assert!(cookie.contains("Max-Age=0"));
}

// ── Error body shape ──────────────────────────────────────────────────────────

#[tokio::test]
async fn error_responses_have_nested_error_field() {
    let app = TestApp::new().await;
    let res = app
        .request(
            Method::POST,
            "/v1/auth/login",
            Some(json!({"email": "nobody@example.com", "password": "whatever"})),
            None,
            None,
        )
        .await;

    assert!(res.body["error"].is_object());
    assert!(res.body["error"]["code"].is_string());
    assert!(res.body["error"]["message"].is_string());
}

#[tokio::test]
async fn vehicles_returns_empty_list_for_new_user() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "vehicles-empty@example.com").await;

    let res = app
        .request(Method::GET, "/v1/vehicles", None, Some(&token), None)
        .await;

    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(res.body["vehicles"], json!([]));
}

#[tokio::test]
async fn external_connections_loads_without_rivian_credentials() {
    let app = TestApp::new().await;
    riviamigo_api::services::external_connections::ensure_defaults(&app.pool)
        .await
        .expect("seed external connection defaults");
    let token = register_and_login(&app, "external-connections-empty@example.com").await;

    let credential_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM riviamigo.vehicle_credentials")
            .fetch_one(&app.pool)
            .await
            .expect("credential count");
    assert_eq!(credential_count, 0, "test requires a fresh Rivian account");

    let response = app
        .request(
            Method::GET,
            "/v1/settings/external-connections",
            None,
            Some(&token),
            None,
        )
        .await;

    assert_eq!(
        response.status,
        StatusCode::OK,
        "response: {}",
        response.body
    );
    let connections = response.body["connections"]
        .as_array()
        .expect("connections array");
    let ids: Vec<&str> = connections
        .iter()
        .map(|connection| connection["id"].as_str().expect("connection id"))
        .collect();
    assert_eq!(
        ids,
        vec![
            "rivian_account",
            "open_meteo",
            "nominatim",
            "basemap",
            "iconify",
            "fuel_prices",
            "vehicle_lookup",
            "s3_backup",
        ]
    );

    let rivian = connections
        .iter()
        .find(|connection| connection["id"] == "rivian_account")
        .expect("Rivian account connection");
    assert!(rivian["credential_issued_at"].is_null());
    assert!(rivian["expected_renewal_at"].is_null());
    assert!(rivian["renewal_state"].is_null());
}

#[tokio::test]
async fn external_connections_rivian_status_covers_only_the_callers_active_vehicles() {
    let app = TestApp::new().await;
    riviamigo_api::services::external_connections::ensure_defaults(&app.pool)
        .await
        .expect("seed external connection defaults");
    let viewer_email = "rivian-status-viewer@example.com";
    let other_email = "rivian-status-other@example.com";
    let viewer_token = register_and_login(&app, viewer_email).await;
    // Registration closes after the first account, so seed the second directly.
    insert_user_and_login(&app, other_email, "hunter2hunter2").await;
    let user_id = |email: &'static str| {
        let pool = app.pool.clone();
        async move {
            sqlx::query_scalar::<_, Uuid>("SELECT id FROM riviamigo.users WHERE email = $1")
                .bind(email)
                .fetch_one(&pool)
                .await
                .expect("user id")
        }
    };
    let viewer_id = user_id(viewer_email).await;
    let other_id = user_id(other_email).await;

    let own = insert_vehicle(&app.pool, viewer_id, "rivian-status-own", "Own").await;
    let paused = insert_vehicle(&app.pool, viewer_id, "rivian-status-paused", "Paused").await;
    let foreign = insert_vehicle(&app.pool, other_id, "rivian-status-foreign", "Foreign").await;
    sqlx::query("UPDATE riviamigo.vehicles SET collection_paused = TRUE WHERE id = $1")
        .bind(paused)
        .execute(&app.pool)
        .await
        .expect("pause vehicle");

    let own_issued = chrono::Utc::now() - chrono::Duration::days(10);
    for (vehicle_id, issued_at, health, message, auth_state) in [
        (own, own_issued, "connected", "own vehicle connected", None),
        (
            paused,
            chrono::Utc::now() - chrono::Duration::days(170),
            "error",
            "paused vehicle detail",
            Some("needs_reauth"),
        ),
        (
            foreign,
            chrono::Utc::now() - chrono::Duration::days(175),
            "error",
            "foreign vehicle detail",
            Some("needs_reauth"),
        ),
    ] {
        sqlx::query(
            "INSERT INTO riviamigo.vehicle_credentials (vehicle_id, encrypted_tokens, token_created_at)
             VALUES ($1, '\\x00', $2)",
        )
        .bind(vehicle_id)
        .bind(issued_at)
        .execute(&app.pool)
        .await
        .expect("seed credentials");
        sqlx::query(
            "INSERT INTO riviamigo.vehicle_runtime_state
                 (vehicle_id, worker_health, worker_health_msg, auth_state)
             VALUES ($1, $2, $3, $4)",
        )
        .bind(vehicle_id)
        .bind(health)
        .bind(message)
        .bind(auth_state)
        .execute(&app.pool)
        .await
        .expect("seed runtime state");
    }

    let response = app
        .request(
            Method::GET,
            "/v1/settings/external-connections",
            None,
            Some(&viewer_token),
            None,
        )
        .await;
    assert_eq!(
        response.status,
        StatusCode::OK,
        "response: {}",
        response.body
    );
    let rivian = response.body["connections"]
        .as_array()
        .expect("connections array")
        .iter()
        .find(|connection| connection["id"] == "rivian_account")
        .expect("Rivian account connection")
        .clone();
    assert_eq!(rivian["renewal_state"], json!("healthy"), "{rivian}");
    assert_eq!(rivian["observed_health"], json!("connected"), "{rivian}");
    assert_eq!(
        rivian["observed_error"],
        json!("own vehicle connected"),
        "{rivian}"
    );
    let issued_at: chrono::DateTime<chrono::Utc> =
        serde_json::from_value(rivian["credential_issued_at"].clone()).expect("issued at");
    assert!((issued_at - own_issued).num_seconds().abs() < 1, "{rivian}");
    let text = rivian.to_string();
    assert!(!text.contains("foreign vehicle detail"), "{text}");
    assert!(!text.contains("paused vehicle detail"), "{text}");
}

#[tokio::test]
async fn vehicles_only_returns_current_users_vehicles() {
    let app = TestApp::new().await;
    let owner_token = register_and_login(&app, "owner@example.com").await;
    let owner_id: uuid::Uuid = sqlx::query_scalar!(
        "SELECT id FROM riviamigo.users WHERE email = $1",
        "owner@example.com"
    )
    .fetch_one(&app.pool)
    .await
    .expect("owner id");
    let other_id: uuid::Uuid = sqlx::query_scalar!(
        "INSERT INTO riviamigo.users (email, password_hash) VALUES ($1, $2) RETURNING id",
        "other@example.com",
        "hash"
    )
    .fetch_one(&app.pool)
    .await
    .expect("other user");

    insert_vehicle(&app.pool, owner_id, "owner-vehicle", "Owner Truck").await;
    insert_vehicle(&app.pool, other_id, "other-vehicle", "Other Truck").await;

    let res = app
        .request(Method::GET, "/v1/vehicles", None, Some(&owner_token), None)
        .await;

    assert_eq!(res.status, StatusCode::OK);
    let vehicles = res.body["vehicles"].as_array().expect("vehicles array");
    assert_eq!(vehicles.len(), 1);
    assert_eq!(vehicles[0]["rivian_vehicle_id"], "owner-vehicle");
    assert_eq!(vehicles[0]["display_name"], "Owner Truck");
}

#[tokio::test]
async fn withdrawing_the_driver_declaration_lets_the_refused_reads_run_again() {
    let app = TestApp::new().await;
    let email = "withdrawn-driver@example.com";
    let token = register_and_login(&app, email).await;
    let user_id: Uuid = sqlx::query_scalar("SELECT id FROM riviamigo.users WHERE email = $1")
        .bind(email)
        .fetch_one(&app.pool)
        .await
        .expect("user id");
    let vehicle_id = insert_vehicle(&app.pool, user_id, "withdrawn-driver", "Keyless").await;
    sqlx::query(
        "INSERT INTO riviamigo.vehicle_runtime_state (vehicle_id, rivian_unavailable_operations)
         VALUES ($1, jsonb_build_object(
             'account_role', now()::text,
             'charge_history', now()::text,
             'wallboxes', now()::text))",
    )
    .bind(vehicle_id)
    .execute(&app.pool)
    .await
    .expect("seed runtime state");
    let path = format!("/v1/vehicles/{vehicle_id}/rivian-access");
    let refused_keys = || async {
        let value: serde_json::Value = sqlx::query_scalar(
            "SELECT rivian_unavailable_operations FROM riviamigo.vehicle_runtime_state
             WHERE vehicle_id = $1",
        )
        .bind(vehicle_id)
        .fetch_one(&app.pool)
        .await
        .expect("refusals");
        let mut keys: Vec<String> = value.as_object().expect("object").keys().cloned().collect();
        keys.sort();
        keys
    };

    // Declaring keeps what Rivian already refused: those reads stay skipped.
    let declared = app
        .request(
            Method::PUT,
            &path,
            Some(json!({ "driver_declared": true })),
            Some(&token),
            None,
        )
        .await;
    assert_eq!(declared.status, StatusCode::OK);
    assert_eq!(
        refused_keys().await,
        ["account_role", "charge_history", "wallboxes"]
    );

    // Withdrawing it forgets the refused reads, so they run at their next
    // turn, but keeps the role note that lets Settings offer the switch.
    let withdrawn = app
        .request(
            Method::PUT,
            &path,
            Some(json!({ "driver_declared": false })),
            Some(&token),
            None,
        )
        .await;
    assert_eq!(withdrawn.status, StatusCode::OK);
    assert!(withdrawn.body["rivian_access"].is_null());
    assert_eq!(refused_keys().await, ["account_role"]);

    // When Rivian itself reports a driver, withdrawing the declaration changes
    // nothing: the account is still a driver's, so its refusals stand.
    sqlx::query(
        "UPDATE riviamigo.vehicle_runtime_state
         SET rivian_access = 'driver',
             rivian_unavailable_operations = rivian_unavailable_operations
                 || jsonb_build_object('charge_history', now()::text)
         WHERE vehicle_id = $1",
    )
    .bind(vehicle_id)
    .execute(&app.pool)
    .await
    .expect("report driver");
    let again = app
        .request(
            Method::PUT,
            &path,
            Some(json!({ "driver_declared": false })),
            Some(&token),
            None,
        )
        .await;
    assert_eq!(again.status, StatusCode::OK);
    assert_eq!(again.body["rivian_access"], "driver");
    assert_eq!(refused_keys().await, ["account_role", "charge_history"]);
}

#[tokio::test]
async fn a_vehicle_manager_can_declare_a_driver_account_rivian_will_not_name() {
    let app = TestApp::new().await;
    let email = "declared-driver@example.com";
    let token = register_and_login(&app, email).await;
    let user_id: Uuid = sqlx::query_scalar("SELECT id FROM riviamigo.users WHERE email = $1")
        .bind(email)
        .fetch_one(&app.pool)
        .await
        .expect("user id");
    let vehicle_id = insert_vehicle(&app.pool, user_id, "declared-driver", "Keyless").await;
    // Rivian refused the role read (#201): no role, and the refusal noted.
    sqlx::query(
        "INSERT INTO riviamigo.vehicle_runtime_state (vehicle_id, rivian_unavailable_operations)
         VALUES ($1, jsonb_build_object('account_role', now()::text))",
    )
    .bind(vehicle_id)
    .execute(&app.pool)
    .await
    .expect("seed runtime state");

    let listed = |token: String| {
        let app = &app;
        async move {
            let res = app
                .request(Method::GET, "/v1/vehicles", None, Some(&token), None)
                .await;
            assert_eq!(res.status, StatusCode::OK);
            res.body["vehicles"][0].clone()
        }
    };
    let before = listed(token.clone()).await;
    assert!(before["rivian_access"].is_null());
    assert!(before["rivian_access_reported"].is_null());
    assert_eq!(before["rivian_driver_declared"], false);
    assert_eq!(before["rivian_access_refused"], true);

    let path = format!("/v1/vehicles/{vehicle_id}/rivian-access");
    let declared = app
        .request(
            Method::PUT,
            &path,
            Some(json!({ "driver_declared": true })),
            Some(&token),
            None,
        )
        .await;
    assert_eq!(declared.status, StatusCode::OK);
    assert_eq!(declared.body["rivian_access"], "driver");
    let after = listed(token.clone()).await;
    assert_eq!(after["rivian_access"], "driver");
    assert!(after["rivian_access_reported"].is_null());
    assert_eq!(after["rivian_driver_declared"], true);

    // A role Rivian reports wins over the declaration.
    sqlx::query(
        "UPDATE riviamigo.vehicle_runtime_state SET rivian_access = 'owner' WHERE vehicle_id = $1",
    )
    .bind(vehicle_id)
    .execute(&app.pool)
    .await
    .expect("report owner");
    let reported = listed(token.clone()).await;
    assert_eq!(reported["rivian_access"], "owner");
    assert_eq!(reported["rivian_driver_declared"], true);

    // A viewer may not change it.
    sqlx::query("UPDATE riviamigo.vehicle_memberships SET role = 'viewer' WHERE vehicle_id = $1")
        .bind(vehicle_id)
        .execute(&app.pool)
        .await
        .expect("demote to viewer");
    let forbidden = app
        .request(
            Method::PUT,
            &path,
            Some(json!({ "driver_declared": false })),
            Some(&token),
            None,
        )
        .await;
    assert_eq!(forbidden.status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn admin_vehicle_options_require_an_admin_role_and_return_picker_safe_fields() {
    let app = TestApp::new().await;
    let user_token = register_and_login(&app, "vehicle-picker@example.com").await;
    let user_id: Uuid = sqlx::query_scalar!(
        "SELECT id FROM riviamigo.users WHERE email = $1",
        "vehicle-picker@example.com"
    )
    .fetch_one(&app.pool)
    .await
    .expect("user id");
    let vehicle_id = insert_vehicle(&app.pool, user_id, "picker-vehicle", "Family R1S").await;

    sqlx::query!(
        "UPDATE riviamigo.users SET role = 'user' WHERE id = $1",
        user_id
    )
    .execute(&app.pool)
    .await
    .expect("demote to regular user");

    let denied = app
        .request(
            Method::GET,
            "/v1/admin/vehicles",
            None,
            Some(&user_token),
            None,
        )
        .await;
    assert_eq!(denied.status, StatusCode::FORBIDDEN);

    sqlx::query!(
        "UPDATE riviamigo.users SET role = 'admin' WHERE id = $1",
        user_id
    )
    .execute(&app.pool)
    .await
    .expect("promote to admin");

    let allowed = app
        .request(
            Method::GET,
            "/v1/admin/vehicles",
            None,
            Some(&user_token),
            None,
        )
        .await;
    assert_eq!(allowed.status, StatusCode::OK);
    let vehicles = allowed.body["vehicles"]
        .as_array()
        .expect("vehicle options");
    let option = vehicles
        .iter()
        .find(|option| option["id"] == serde_json::json!(vehicle_id))
        .expect("created vehicle option");
    assert_eq!(option["display_name"], "Family R1S");
    assert_eq!(option["model"], "R1T");
    assert_eq!(option.as_object().expect("option object").len(), 3);
}

#[tokio::test]
async fn account_invitation_can_assign_viewer_vehicle_access_on_acceptance() {
    let app = TestApp::new().await;
    let admin_token = register_and_login(&app, "account-inviter@example.com").await;
    let admin_id: Uuid = sqlx::query_scalar!(
        "SELECT id FROM riviamigo.users WHERE email = $1",
        "account-inviter@example.com"
    )
    .fetch_one(&app.pool)
    .await
    .expect("admin id");
    let vehicle_id = insert_vehicle(&app.pool, admin_id, "invite-vehicle", "Family R1S").await;

    let invalid = app
        .request(
            Method::POST,
            "/v1/admin/account-invitations",
            Some(json!({ "email": "invalid-vehicle@example.com", "vehicle_id": Uuid::new_v4() })),
            Some(&admin_token),
            None,
        )
        .await;
    assert_eq!(invalid.status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        invalid.body["error"]["message"],
        "one or more vehicles not found"
    );

    let created = app
        .request(
            Method::POST,
            "/v1/admin/account-invitations",
            Some(json!({ "email": "viewer-invitee@example.com", "vehicle_id": vehicle_id })),
            Some(&admin_token),
            None,
        )
        .await;
    assert_eq!(created.status, StatusCode::OK);
    assert_eq!(created.body["auth_methods"], "password");
    let activation_token = created.body["activation_token"]
        .as_str()
        .expect("activation token");

    let listed = app
        .request(
            Method::GET,
            "/v1/admin/account-invitations",
            None,
            Some(&admin_token),
            None,
        )
        .await;
    assert_eq!(listed.status, StatusCode::OK);
    let listed_invitation = listed.body["invitations"]
        .as_array()
        .expect("invitations")
        .iter()
        .find(|invitation| invitation["invitee_email"] == "viewer-invitee@example.com")
        .expect("listed invitation");
    assert_eq!(listed_invitation["vehicle_id"], json!(vehicle_id));
    assert_eq!(listed_invitation["vehicle_name"], "Family R1S");
    assert_eq!(listed_invitation["auth_methods"], "password");

    let accepted = app
        .request(
            Method::POST,
            "/v1/auth/account-invitations/accept",
            Some(json!({ "token": activation_token, "password": "invitepassword" })),
            None,
            None,
        )
        .await;
    assert_eq!(accepted.status, StatusCode::CREATED);
    let invitee_id: Uuid = sqlx::query_scalar!(
        "SELECT id FROM riviamigo.users WHERE email = $1",
        "viewer-invitee@example.com"
    )
    .fetch_one(&app.pool)
    .await
    .expect("invitee id");
    let auth_methods: String =
        sqlx::query_scalar("SELECT auth_methods FROM riviamigo.users WHERE id=$1")
            .bind(invitee_id)
            .fetch_one(&app.pool)
            .await
            .expect("invited account policy");
    assert_eq!(auth_methods, "password");
    let membership: (String, bool) = sqlx::query_as(
        "SELECT role, is_default FROM riviamigo.vehicle_memberships WHERE vehicle_id = $1 AND user_id = $2",
    )
    .bind(vehicle_id)
    .bind(invitee_id)
    .fetch_one(&app.pool)
    .await
    .expect("viewer membership");
    assert_eq!(membership.0, "viewer");
    assert!(!membership.1);
    let settings_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM riviamigo.vehicle_user_settings WHERE vehicle_id = $1 AND user_id = $2",
    )
    .bind(vehicle_id)
    .bind(invitee_id)
    .fetch_one(&app.pool)
    .await
    .expect("vehicle settings count");
    assert_eq!(settings_count, 1);

    let viewer_token = accepted.body["access_token"]
        .as_str()
        .expect("viewer access token");
    let viewer_read = app
        .request(
            Method::GET,
            &format!("/v1/vehicles/{vehicle_id}/charging-schedule"),
            None,
            Some(viewer_token),
            None,
        )
        .await;
    assert_eq!(viewer_read.status, StatusCode::OK);

    for (method, path, body) in [
        (
            Method::PUT,
            format!("/v1/vehicles/{vehicle_id}/charging-schedule"),
            Some(json!({"enabled": false})),
        ),
        (
            Method::POST,
            format!("/v1/vehicles/{vehicle_id}/departure-schedules"),
            Some(json!({"enabled": false})),
        ),
        (
            Method::POST,
            format!("/v1/vehicles/{vehicle_id}/backfill"),
            None,
        ),
    ] {
        let response = app
            .request(method, &path, body, Some(viewer_token), None)
            .await;
        assert_eq!(
            response.status,
            StatusCode::FORBIDDEN,
            "viewer must not mutate {path}"
        );
    }

    sqlx::query("UPDATE riviamigo.vehicle_memberships SET role = 'manager' WHERE vehicle_id = $1 AND user_id = $2")
        .bind(vehicle_id)
        .bind(invitee_id)
        .execute(&app.pool)
        .await
        .expect("promote viewer to manager");
    let manager_write = app
        .request(
            Method::PUT,
            &format!("/v1/vehicles/{vehicle_id}/name"),
            Some(json!({"name": "Manager-approved name"})),
            Some(viewer_token),
            None,
        )
        .await;
    assert_eq!(manager_write.status, StatusCode::OK);

    let no_vehicle_created = app
        .request(
            Method::POST,
            "/v1/admin/account-invitations",
            Some(json!({ "email": "no-vehicle-invitee@example.com", "vehicle_id": null })),
            Some(&admin_token),
            None,
        )
        .await;
    assert_eq!(no_vehicle_created.status, StatusCode::OK);
    let no_vehicle_token = no_vehicle_created.body["activation_token"]
        .as_str()
        .expect("no-vehicle activation token");
    let no_vehicle_accepted = app
        .request(
            Method::POST,
            "/v1/auth/account-invitations/accept",
            Some(json!({ "token": no_vehicle_token, "password": "invitepassword" })),
            None,
            None,
        )
        .await;
    assert_eq!(no_vehicle_accepted.status, StatusCode::CREATED);
    let no_vehicle_id: Uuid = sqlx::query_scalar!(
        "SELECT id FROM riviamigo.users WHERE email = $1",
        "no-vehicle-invitee@example.com"
    )
    .fetch_one(&app.pool)
    .await
    .expect("no-vehicle invitee id");
    let no_membership_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM riviamigo.vehicle_memberships WHERE user_id = $1")
            .bind(no_vehicle_id)
            .fetch_one(&app.pool)
            .await
            .expect("no membership count");
    assert_eq!(no_membership_count, 0);
}

#[tokio::test]
async fn login_audit_failure_rolls_back_refresh_token_insert() {
    let app = TestApp::new().await;
    let email = "audit-login-failure@example.com";
    let _ = register_and_login(&app, email).await;
    let before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM riviamigo.refresh_tokens")
        .fetch_one(&app.pool)
        .await
        .expect("refresh token count before login");

    sqlx::query(
        r#"
        CREATE FUNCTION public.reject_login_success_audit() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
            IF NEW.event_type = 'login_success' THEN
                RAISE EXCEPTION 'intentional login audit failure';
            END IF;
            RETURN NEW;
        END;
        $$;
        "#,
    )
    .execute(&app.pool)
    .await
    .expect("install login audit failure function");
    sqlx::query(
        "CREATE TRIGGER reject_login_success_audit BEFORE INSERT ON riviamigo.security_events FOR EACH ROW EXECUTE FUNCTION public.reject_login_success_audit()",
    )
    .execute(&app.pool)
    .await
    .expect("install login audit failure trigger");

    let response = app
        .request(
            Method::POST,
            "/v1/auth/login",
            Some(json!({ "email": email, "password": "hunter2hunter2" })),
            None,
            None,
        )
        .await;
    assert_eq!(response.status, StatusCode::INTERNAL_SERVER_ERROR);

    let after: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM riviamigo.refresh_tokens")
        .fetch_one(&app.pool)
        .await
        .expect("refresh token count after login");
    assert_eq!(after, before);
    let successful_logins: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM riviamigo.security_events WHERE event_type = 'login_success'",
    )
    .fetch_one(&app.pool)
    .await
    .expect("successful login audit count");
    assert_eq!(successful_logins, 0);
}

#[tokio::test]
async fn invitation_audit_failure_rolls_back_account_acceptance() {
    let app = TestApp::new().await;
    let admin_token = register_and_login(&app, "audit-inviter@example.com").await;
    let created = app
        .request(
            Method::POST,
            "/v1/admin/account-invitations",
            Some(json!({ "email": "audit-invitee@example.com", "vehicle_id": null })),
            Some(&admin_token),
            None,
        )
        .await;
    assert_eq!(created.status, StatusCode::OK);
    let activation_token = created.body["activation_token"]
        .as_str()
        .expect("activation token");

    sqlx::query(
        r#"
        CREATE FUNCTION public.reject_invitation_acceptance_audit() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
            IF NEW.event_type = 'account_invitation_accepted' THEN
                RAISE EXCEPTION 'intentional invitation audit failure';
            END IF;
            RETURN NEW;
        END;
        $$;
        "#,
    )
    .execute(&app.pool)
    .await
    .expect("install invitation audit failure function");
    sqlx::query(
        "CREATE TRIGGER reject_invitation_acceptance_audit BEFORE INSERT ON riviamigo.security_events FOR EACH ROW EXECUTE FUNCTION public.reject_invitation_acceptance_audit()",
    )
    .execute(&app.pool)
    .await
    .expect("install invitation audit failure trigger");

    let response = app
        .request(
            Method::POST,
            "/v1/auth/account-invitations/accept",
            Some(json!({ "token": activation_token, "password": "invitepassword" })),
            None,
            None,
        )
        .await;
    assert_eq!(response.status, StatusCode::INTERNAL_SERVER_ERROR);

    let user_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM riviamigo.users WHERE email = 'audit-invitee@example.com'",
    )
    .fetch_one(&app.pool)
    .await
    .expect("invitee count");
    assert_eq!(user_count, 0);
    let invitation_state: (Option<chrono::DateTime<chrono::Utc>>, Option<Uuid>) = sqlx::query_as(
        "SELECT accepted_at, created_user_id FROM riviamigo.account_invitations WHERE invitee_email = 'audit-invitee@example.com'",
    )
    .fetch_one(&app.pool)
    .await
    .expect("invitation state");
    assert!(invitation_state.0.is_none());
    assert!(invitation_state.1.is_none());
}

#[tokio::test]
async fn stats_summary_requires_vehicle_id() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "stats-missing@example.com").await;

    let res = app
        .request(
            Method::GET,
            "/v1/charging/summary",
            None,
            Some(&token),
            None,
        )
        .await;

    assert_eq!(res.status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(res.body["error"]["message"], "vehicle_id required");
}

#[tokio::test]
async fn stats_summary_rejects_unowned_vehicle() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "stats-owner@example.com").await;
    let outsider_id: uuid::Uuid = sqlx::query_scalar!(
        "INSERT INTO riviamigo.users (email, password_hash) VALUES ($1, $2) RETURNING id",
        "outsider@example.com",
        "hash"
    )
    .fetch_one(&app.pool)
    .await
    .expect("outsider id");
    let vehicle_id =
        insert_vehicle(&app.pool, outsider_id, "outsider-vehicle", "Outsider Truck").await;

    let res = app
        .request(
            Method::GET,
            &format!("/v1/charging/summary?vehicle_id={vehicle_id}"),
            None,
            Some(&token),
            None,
        )
        .await;

    assert_eq!(res.status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn stats_summary_returns_aggregated_trip_and_charge_values() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "stats-happy@example.com").await;
    let user_id: uuid::Uuid = sqlx::query_scalar!(
        "SELECT id FROM riviamigo.users WHERE email = $1",
        "stats-happy@example.com"
    )
    .fetch_one(&app.pool)
    .await
    .expect("user id");
    let vehicle_id = insert_vehicle(&app.pool, user_id, "happy-vehicle", "Happy Truck").await;
    set_default_vehicle(&app.pool, user_id, vehicle_id).await;

    sqlx::query!(
        "INSERT INTO riviamigo.trips (vehicle_id, started_at, ended_at, distance_miles, duration_seconds, efficiency_wh_per_mile) VALUES ($1, now() - interval '2 day', now() - interval '2 day' + interval '1 hour', $2, $3, $4)",
        vehicle_id,
        10.0_f64,
        3600_i32,
        300.0_f64,
    )
    .execute(&app.pool)
    .await
    .expect("trip one");
    sqlx::query!(
        "INSERT INTO riviamigo.trips (vehicle_id, started_at, ended_at, distance_miles, duration_seconds, efficiency_wh_per_mile) VALUES ($1, now() - interval '1 day', now() - interval '1 day' + interval '30 minutes', $2, $3, $4)",
        vehicle_id,
        20.0_f64,
        1800_i32,
        450.0_f64,
    )
    .execute(&app.pool)
    .await
    .expect("trip two");
    sqlx::query!(
        "INSERT INTO riviamigo.charge_sessions (vehicle_id, started_at, ended_at, kwh_added, duration_minutes, cost_usd) VALUES ($1, now() - interval '1 day', now(), $2, $3, $4)",
        vehicle_id,
        40.0_f64,
        45_i32,
        5.2_f64,
    )
    .execute(&app.pool)
    .await
    .expect("charge session");

    let res = app
        .request(
            Method::GET,
            &format!("/v1/charging/summary?vehicle_id={vehicle_id}"),
            None,
            Some(&token),
            None,
        )
        .await;

    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(res.body["total_kwh"], json!(40.0));
    assert_eq!(res.body["session_count"], json!(1));
    assert_eq!(res.body["total_cost_usd"], json!(5.2));
}

#[tokio::test]
async fn charging_cycles_come_rounded_down_and_exact() {
    let app = TestApp::new().await;
    let email = "cycles@example.com";
    let token = register_and_login(&app, email).await;
    let user_id: Uuid = sqlx::query_scalar("SELECT id FROM riviamigo.users WHERE email = $1")
        .bind(email)
        .fetch_one(&app.pool)
        .await
        .expect("user id");
    let vehicle_id = insert_vehicle(&app.pool, user_id, "cycles-vehicle", "Cycles Truck").await;
    sqlx::query("UPDATE riviamigo.vehicles SET battery_capacity_wh = 100000 WHERE id = $1")
        .bind(vehicle_id)
        .execute(&app.pool)
        .await
        .expect("capacity");
    let paths = [
        format!("/v1/battery/health?vehicle_id={vehicle_id}"),
        format!("/v1/charging/summary?vehicle_id={vehicle_id}&lifetime=true"),
    ];

    let health = app
        .request(Method::GET, &paths[0], None, Some(&token), None)
        .await;
    assert_eq!(health.status, StatusCode::OK);
    assert_eq!(health.body["charging_cycles"], json!(null));
    assert_eq!(health.body["charging_cycles_exact"], json!(null));

    sqlx::query(
        "INSERT INTO riviamigo.charge_sessions (vehicle_id, started_at, ended_at, kwh_added, duration_minutes)
         VALUES ($1, now() - interval '1 day', now() - interval '23 hours', 170, 60)",
    )
    .bind(vehicle_id)
    .execute(&app.pool)
    .await
    .expect("charge session");

    for path in &paths {
        let res = app
            .request(Method::GET, path, None, Some(&token), None)
            .await;
        assert_eq!(res.status, StatusCode::OK);
        assert_eq!(res.body["charging_cycles"], json!(1.0), "{path}");
        assert_eq!(res.body["charging_cycles_exact"], json!(1.7), "{path}");
    }
}

#[tokio::test]
async fn a_saved_dashboard_keeps_a_cards_decimals() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "card-decimals@example.com").await;
    let body = json!({
        "slug": "card-decimals",
        "name": "Card decimals",
        "config": { "widgets": [{ "options": { "decimals": 0 } }] },
    });

    let created = app
        .request(
            Method::POST,
            "/v1/dashboards",
            Some(body),
            Some(&token),
            None,
        )
        .await;

    assert_eq!(created.status, StatusCode::CREATED);
    assert_eq!(
        created.body["config"]["widgets"][0]["options"]["decimals"],
        json!(0)
    );
}

#[tokio::test]
async fn vehicle_status_reports_facing_corrected_after_backing_in() {
    let app = TestApp::new().await;
    let email = "vehicle-facing@example.com";
    let token = register_and_login(&app, email).await;
    let user_id: Uuid = sqlx::query_scalar("SELECT id FROM riviamigo.users WHERE email = $1")
        .bind(email)
        .fetch_one(&app.pool)
        .await
        .expect("user id");
    let vehicle_id = insert_vehicle(&app.pool, user_id, "vehicle-facing", "Facing Truck").await;
    sqlx::query(
        "INSERT INTO riviamigo.vehicle_memberships (vehicle_id, user_id, role, is_default)
         VALUES ($1, $2, 'owner', TRUE)
         ON CONFLICT (vehicle_id, user_id) DO UPDATE SET role = EXCLUDED.role",
    )
    .bind(vehicle_id)
    .bind(user_id)
    .execute(&app.pool)
    .await
    .expect("seed vehicle membership");

    // Recorded shape: east-bound in drive, reverse engaged, and the parked
    // course later reads west because the vehicle backed into its space.
    let arrived = chrono::Utc::now() - chrono::Duration::hours(20);
    let insert_sample = |offset_seconds: i64, heading: f64, gear: &'static str, speed: f64| {
        sqlx::query(
            "INSERT INTO timeseries.telemetry (ts, vehicle_id, heading_deg, gear_status, speed_mph)
             VALUES ($1, $2, $3, $4, $5)",
        )
        .bind(arrived + chrono::Duration::seconds(offset_seconds))
        .bind(vehicle_id)
        .bind(heading)
        .bind(gear)
        .bind(speed)
        .execute(&app.pool)
    };
    insert_sample(0, 103.6, "drive", 12.0)
        .await
        .expect("drive sample");
    insert_sample(180, 103.6, "reverse", 0.0)
        .await
        .expect("reverse sample");
    insert_sample(19 * 3600, -88.6, "park", 0.0)
        .await
        .expect("parked sample");
    sqlx::query(
        "INSERT INTO riviamigo.vehicle_latest_status (vehicle_id, ts, heading_deg, gear_status, speed_mph)
         VALUES ($1, $2, -88.6, 'park', 0)",
    )
    .bind(vehicle_id)
    .bind(arrived + chrono::Duration::hours(19))
    .execute(&app.pool)
    .await
    .expect("seed latest status");

    let facing = |body: &Value| body["facing_deg"].as_f64().expect("facing_deg");
    let status_path = format!("/v1/vehicles/{vehicle_id}/status");
    let response = app
        .request(Method::GET, &status_path, None, Some(&token), None)
        .await;
    assert_eq!(
        response.status,
        StatusCode::OK,
        "response: {}",
        response.body
    );
    assert_eq!(response.body["heading_deg"].as_f64(), Some(-88.6));
    assert!(
        (facing(&response.body) - 91.4).abs() < 1e-6,
        "{}",
        response.body["facing_deg"]
    );

    // Pulling forward again: the course is the facing direction.
    insert_sample(19 * 3600 + 60, -88.6, "drive", 6.0)
        .await
        .expect("drive away");
    // The first read saved the back-in. Ingestion marks it stale after
    // storing a moving drive row; this test writes telemetry directly.
    riviamigo_api::services::vehicle_facing::mark_stale(&app.pool, vehicle_id)
        .await
        .expect("mark facing stale");
    let response = app
        .request(Method::GET, &status_path, None, Some(&token), None)
        .await;
    assert_eq!(
        response.status,
        StatusCode::OK,
        "response: {}",
        response.body
    );
    assert!(
        (facing(&response.body) - 271.4).abs() < 1e-6,
        "{}",
        response.body["facing_deg"]
    );
}

#[tokio::test]
async fn vehicle_facing_survives_a_drive_shift_without_moving() {
    let app = TestApp::new().await;
    let email = "vehicle-facing-still@example.com";
    let token = register_and_login(&app, email).await;
    let user_id: Uuid = sqlx::query_scalar("SELECT id FROM riviamigo.users WHERE email = $1")
        .bind(email)
        .fetch_one(&app.pool)
        .await
        .expect("user id");
    let vehicle_id =
        insert_vehicle(&app.pool, user_id, "vehicle-facing-still", "Facing Truck").await;
    sqlx::query(
        "INSERT INTO riviamigo.vehicle_memberships (vehicle_id, user_id, role, is_default)
         VALUES ($1, $2, 'owner', TRUE)
         ON CONFLICT (vehicle_id, user_id) DO UPDATE SET role = EXCLUDED.role",
    )
    .bind(vehicle_id)
    .bind(user_id)
    .execute(&app.pool)
    .await
    .expect("seed vehicle membership");

    // Back in (reverse reported in another casing), then shift to drive and
    // park again without moving: the course still points out of the space.
    let arrived = chrono::Utc::now() - chrono::Duration::hours(20);
    for (offset_seconds, heading, gear, speed) in [
        (0_i64, 103.6, "drive", 12.0),
        (180, 103.6, "Reverse", 0.0),
        (600, -88.6, "park", 0.0),
        (19 * 3600, -88.6, "drive", 0.0),
        (19 * 3600 + 60, -88.6, "park", 0.0),
    ] {
        sqlx::query(
            "INSERT INTO timeseries.telemetry (ts, vehicle_id, heading_deg, gear_status, speed_mph)
             VALUES ($1, $2, $3, $4, $5)",
        )
        .bind(arrived + chrono::Duration::seconds(offset_seconds))
        .bind(vehicle_id)
        .bind(heading)
        .bind(gear)
        .bind(speed)
        .execute(&app.pool)
        .await
        .expect("telemetry sample");
    }
    sqlx::query(
        "INSERT INTO riviamigo.vehicle_latest_status (vehicle_id, ts, heading_deg, gear_status, speed_mph)
         VALUES ($1, $2, -88.6, 'park', 0)",
    )
    .bind(vehicle_id)
    .bind(arrived + chrono::Duration::hours(19))
    .execute(&app.pool)
    .await
    .expect("seed latest status");

    let response = app
        .request(
            Method::GET,
            &format!("/v1/vehicles/{vehicle_id}/status"),
            None,
            Some(&token),
            None,
        )
        .await;
    assert_eq!(
        response.status,
        StatusCode::OK,
        "response: {}",
        response.body
    );
    let facing = response.body["facing_deg"].as_f64().expect("facing_deg");
    assert!((facing - 91.4).abs() < 1e-6, "{facing}");
}

#[tokio::test]
async fn vehicle_facing_evidence_wraps_bearings_and_honours_a_pull_away() {
    use riviamigo_api::services::vehicle_facing::{facing_deg, load_facing_evidence};

    let app = TestApp::new().await;
    let email = "vehicle-facing-sql@example.com";
    register_and_login(&app, email).await;
    let user_id: Uuid = sqlx::query_scalar("SELECT id FROM riviamigo.users WHERE email = $1")
        .bind(email)
        .fetch_one(&app.pool)
        .await
        .expect("user id");
    let insert = |vehicle_id: Uuid, rows: Vec<(i64, f64, &'static str, f64)>| {
        let pool = app.pool.clone();
        async move {
            let start = chrono::Utc::now() - chrono::Duration::hours(2);
            for (offset_seconds, heading, gear, speed) in rows {
                sqlx::query(
                    "INSERT INTO timeseries.telemetry (ts, vehicle_id, heading_deg, gear_status, speed_mph)
                     VALUES ($1, $2, $3, $4, $5)",
                )
                .bind(start + chrono::Duration::seconds(offset_seconds))
                .bind(vehicle_id)
                .bind(heading)
                .bind(gear)
                .bind(speed)
                .execute(&pool)
                .await
                .expect("telemetry sample");
            }
        }
    };

    // Reverse while creeping across north (350 to 20 degrees) is a 30 degree
    // turn, not 330: the reverse shift does not count, so the earlier moving
    // drive anchors the course and the bearing is not flipped.
    let wrap = insert_vehicle(&app.pool, user_id, "vehicle-facing-wrap", "Wrap").await;
    insert(
        wrap,
        vec![
            (0, 350.0, "DRIVE", 20.0),
            (60, 350.0, "Reverse", 0.0),
            (120, 20.0, "reverse", 1.0),
            (180, 20.0, "park", 0.0),
        ],
    )
    .await;
    let evidence = load_facing_evidence(&app.pool, wrap)
        .await
        .expect("evidence");
    assert_eq!(evidence.shifts.len(), 2, "{evidence:?}");
    assert_eq!(evidence.shifts[0].gear, "reverse");
    assert!(!evidence.shifts[0].course_turned, "{evidence:?}");
    assert!(evidence.shifts[1].moved, "{evidence:?}");
    assert_eq!(facing_deg(Some(20.0), &evidence), Some(20.0));

    // Back into a space with a real turn, then pull away in drive: the moving
    // drive shift is newest, so the bearing is the facing again.
    let pull_away = insert_vehicle(&app.pool, user_id, "vehicle-facing-pull", "Pull").await;
    insert(
        pull_away,
        vec![
            (0, 100.0, "drive", 15.0),
            (60, 100.0, "reverse", 0.0),
            (90, 190.0, "reverse", 3.0),
            (120, 190.0, "park", 0.0),
            (3600, 190.0, "drive", 0.0),
            (3660, 10.0, "drive", 6.0),
        ],
    )
    .await;
    let evidence = load_facing_evidence(&app.pool, pull_away)
        .await
        .expect("evidence");
    assert_eq!(evidence.shifts[0].gear, "drive");
    assert!(evidence.shifts[0].moved, "{evidence:?}");
    assert_eq!(evidence.shifts[1].gear, "reverse");
    assert!(evidence.shifts[1].course_turned, "{evidence:?}");
    assert_eq!(facing_deg(Some(10.0), &evidence), Some(10.0));
    // Before pulling away, the back-in would flip the same bearing.
    let parked = riviamigo_api::services::vehicle_facing::FacingEvidence {
        shifts: evidence.shifts[1..].to_vec(),
    };
    assert_eq!(facing_deg(Some(190.0), &parked), Some(10.0));

    // Real telemetry repeats the engaged gear on every row: a back-in is a run
    // of reverse rows whose bearing turns gradually, then park rows. The run
    // as a whole turned, so the parked bearing is flipped.
    let realistic = insert_vehicle(&app.pool, user_id, "vehicle-facing-rows", "Rows").await;
    insert(
        realistic,
        vec![
            (0, 95.0, "drive", 18.0),
            (5, 98.0, "drive", 12.0),
            (10, 100.0, "drive", 4.0),
            (15, 100.0, "reverse", 0.0),
            (20, 112.0, "reverse", 2.0),
            (25, 131.0, "reverse", 3.0),
            (30, 160.0, "reverse", 3.0),
            (35, 187.0, "reverse", 2.0),
            (40, 190.0, "reverse", 0.0),
            (45, 190.0, "park", 0.0),
            (600, 190.0, "park", 0.0),
        ],
    )
    .await;
    let evidence = load_facing_evidence(&app.pool, realistic)
        .await
        .expect("evidence");
    assert_eq!(evidence.shifts.len(), 2, "{evidence:?}");
    assert_eq!(evidence.shifts[0].gear, "reverse");
    assert!(evidence.shifts[0].course_turned, "{evidence:?}");
    assert_eq!(facing_deg(Some(190.0), &evidence), Some(10.0));

    // Sparse samples: the first reverse row already reports the turned
    // course. The bearing before the shift is the reference, so the turn shows.
    let sparse = insert_vehicle(&app.pool, user_id, "vehicle-facing-sparse", "Sparse").await;
    insert(
        sparse,
        vec![
            (0, 100.0, "drive", 10.0),
            (60, 280.0, "reverse", 2.0),
            (120, 280.0, "park", 0.0),
        ],
    )
    .await;
    let evidence = load_facing_evidence(&app.pool, sparse)
        .await
        .expect("evidence");
    assert_eq!(
        evidence.shifts[0].bearing_at_shift,
        Some(100.0),
        "{evidence:?}"
    );
    assert!(evidence.shifts[0].course_turned, "{evidence:?}");
    assert_eq!(facing_deg(Some(280.0), &evidence), Some(100.0));
}

#[tokio::test]
async fn vehicle_facing_is_saved_until_telemetry_can_change_it() {
    use riviamigo_api::services::vehicle_facing::{mark_stale, resolve_facing_deg, save_facing};

    let app = TestApp::new().await;
    let email = "vehicle-facing-saved@example.com";
    register_and_login(&app, email).await;
    let user_id: Uuid = sqlx::query_scalar("SELECT id FROM riviamigo.users WHERE email = $1")
        .bind(email)
        .fetch_one(&app.pool)
        .await
        .expect("user id");
    let vehicle = insert_vehicle(&app.pool, user_id, "vehicle-facing-saved", "Saved").await;
    let start = chrono::Utc::now() - chrono::Duration::hours(2);
    let insert = |rows: Vec<(i64, f64, &'static str, f64)>| {
        let pool = app.pool.clone();
        async move {
            for (offset_seconds, heading, gear, speed) in rows {
                sqlx::query(
                    "INSERT INTO timeseries.telemetry (ts, vehicle_id, heading_deg, gear_status, speed_mph)
                     VALUES ($1, $2, $3, $4, $5)",
                )
                .bind(start + chrono::Duration::seconds(offset_seconds))
                .bind(vehicle)
                .bind(heading)
                .bind(gear)
                .bind(speed)
                .execute(&pool)
                .await
                .expect("telemetry sample");
            }
        }
    };
    let saved = || {
        let pool = app.pool.clone();
        async move {
            sqlx::query_as::<_, (Option<bool>, i64)>(
                "SELECT facing_reversed, facing_epoch
                 FROM riviamigo.vehicle_latest_status WHERE vehicle_id = $1",
            )
            .bind(vehicle)
            .fetch_one(&pool)
            .await
            .expect("saved facing")
        }
    };

    // Without a latest-status row the facing is still worked out, just not saved.
    insert(vec![
        (0, 100.0, "drive", 10.0),
        (60, 280.0, "reverse", 2.0),
        (120, 280.0, "park", 0.0),
    ])
    .await;
    assert_eq!(
        resolve_facing_deg(&app.pool, vehicle, Some(280.0)).await,
        Some(100.0)
    );
    assert_eq!(resolve_facing_deg(&app.pool, vehicle, None).await, None);

    sqlx::query(
        "INSERT INTO riviamigo.vehicle_latest_status (vehicle_id, ts, heading_deg, gear_status)
         VALUES ($1, now(), 280, 'park')",
    )
    .bind(vehicle)
    .execute(&app.pool)
    .await
    .expect("latest status");
    assert_eq!(saved().await, (None, 0));

    // The first read works out the back-in and saves it.
    assert_eq!(
        resolve_facing_deg(&app.pool, vehicle, Some(280.0)).await,
        Some(100.0)
    );
    assert_eq!(saved().await, (Some(true), 0));

    // Later reads use the saved answer and do not read telemetry again: rows
    // added without marking the facing stale do not change it.
    insert(vec![
        (3600, 280.0, "drive", 0.0),
        (3660, 10.0, "drive", 6.0),
    ])
    .await;
    assert_eq!(
        resolve_facing_deg(&app.pool, vehicle, Some(10.0)).await,
        Some(190.0)
    );

    // Ingestion marks it stale after storing such rows; the next read works
    // out the pull-away and saves that.
    mark_stale(&app.pool, vehicle).await.expect("mark stale");
    assert_eq!(saved().await, (None, 1));
    assert_eq!(
        resolve_facing_deg(&app.pool, vehicle, Some(10.0)).await,
        Some(10.0)
    );
    assert_eq!(saved().await, (Some(false), 1));

    // A read that began before telemetry was stored cannot save its answer:
    // the epoch it read is no longer current.
    mark_stale(&app.pool, vehicle).await.expect("mark stale");
    mark_stale(&app.pool, vehicle).await.expect("mark stale");
    assert!(!save_facing(&app.pool, vehicle, 2, true)
        .await
        .expect("save"));
    assert_eq!(saved().await, (None, 3));
    assert!(save_facing(&app.pool, vehicle, 3, false)
        .await
        .expect("save"));
    assert!(!save_facing(&app.pool, vehicle, 3, true)
        .await
        .expect("save"));
    assert_eq!(saved().await, (Some(false), 3));
}

#[tokio::test]
async fn overview_view_preference_is_saved_per_user() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "overview-view@example.com").await;
    // Registration closes after the first account; add the second directly.
    let other = insert_user_and_login(
        &app,
        "overview-view-other@example.com",
        "correctpassword123",
    )
    .await;
    let view = |body: &Value| body["overview_view"].as_str().map(str::to_owned);

    let defaults = app
        .request(
            Method::GET,
            "/v1/auth/preferences",
            None,
            Some(&token),
            None,
        )
        .await;
    assert_eq!(
        defaults.status,
        StatusCode::OK,
        "response: {}",
        defaults.body
    );
    assert_eq!(view(&defaults.body).as_deref(), Some("cluster"));

    let saved = app
        .request(
            Method::PUT,
            "/v1/auth/preferences/overview-view",
            Some(json!({ "overview_view": "map" })),
            Some(&token),
            None,
        )
        .await;
    assert_eq!(saved.status, StatusCode::OK, "response: {}", saved.body);
    assert_eq!(view(&saved.body).as_deref(), Some("map"));

    let reread = app
        .request(
            Method::GET,
            "/v1/auth/preferences",
            None,
            Some(&token),
            None,
        )
        .await;
    assert_eq!(view(&reread.body).as_deref(), Some("map"));

    // Another user's choice is untouched.
    let others = app
        .request(
            Method::GET,
            "/v1/auth/preferences",
            None,
            Some(&other),
            None,
        )
        .await;
    assert_eq!(view(&others.body).as_deref(), Some("cluster"));

    let invalid = app
        .request(
            Method::PUT,
            "/v1/auth/preferences/overview-view",
            Some(json!({ "overview_view": "satellite" })),
            Some(&token),
            None,
        )
        .await;
    assert_eq!(
        invalid.status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "response: {}",
        invalid.body
    );
    let unchanged = app
        .request(
            Method::GET,
            "/v1/auth/preferences",
            None,
            Some(&token),
            None,
        )
        .await;
    assert_eq!(view(&unchanged.body).as_deref(), Some("map"));
}

#[tokio::test]
async fn trips_view_preference_is_saved_per_user() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "trips-view@example.com").await;
    // Registration closes after the first account; add the second directly.
    let other =
        insert_user_and_login(&app, "trips-view-other@example.com", "correctpassword123").await;
    let view = |body: &Value| body["trips_view"].as_str().map(str::to_owned);

    let defaults = app
        .request(
            Method::GET,
            "/v1/auth/preferences",
            None,
            Some(&token),
            None,
        )
        .await;
    assert_eq!(
        defaults.status,
        StatusCode::OK,
        "response: {}",
        defaults.body
    );
    assert_eq!(view(&defaults.body).as_deref(), Some("map"));

    let saved = app
        .request(
            Method::PUT,
            "/v1/auth/preferences/trips-view",
            Some(json!({ "trips_view": "charts" })),
            Some(&token),
            None,
        )
        .await;
    assert_eq!(saved.status, StatusCode::OK, "response: {}", saved.body);
    assert_eq!(view(&saved.body).as_deref(), Some("charts"));

    let reread = app
        .request(
            Method::GET,
            "/v1/auth/preferences",
            None,
            Some(&token),
            None,
        )
        .await;
    assert_eq!(view(&reread.body).as_deref(), Some("charts"));

    // Another user's choice is untouched.
    let others = app
        .request(
            Method::GET,
            "/v1/auth/preferences",
            None,
            Some(&other),
            None,
        )
        .await;
    assert_eq!(view(&others.body).as_deref(), Some("map"));

    let invalid = app
        .request(
            Method::PUT,
            "/v1/auth/preferences/trips-view",
            Some(json!({ "trips_view": "satellite" })),
            Some(&token),
            None,
        )
        .await;
    assert_eq!(
        invalid.status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "response: {}",
        invalid.body
    );
    let unchanged = app
        .request(
            Method::GET,
            "/v1/auth/preferences",
            None,
            Some(&token),
            None,
        )
        .await;
    assert_eq!(view(&unchanged.body).as_deref(), Some("charts"));
}

#[tokio::test]
async fn trips_view_needs_a_session_and_outlives_other_preference_saves() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "trips-view-kept@example.com").await;
    let save_view = |token: Option<String>| {
        let app = &app;
        async move {
            app.request(
                Method::PUT,
                "/v1/auth/preferences/trips-view",
                Some(json!({ "trips_view": "charts" })),
                token.as_deref(),
                None,
            )
            .await
        }
    };

    let anonymous = save_view(None).await;
    assert_eq!(
        anonymous.status,
        StatusCode::UNAUTHORIZED,
        "response: {}",
        anonymous.body
    );
    let saved = save_view(Some(token.clone())).await;
    assert_eq!(saved.status, StatusCode::OK, "response: {}", saved.body);

    for other in [
        json!({ "units": {
            "mode": "metric",
            "distance_unit": "kilometers",
            "speed_unit": "kmh",
            "temperature_unit": "celsius",
            "pressure_unit": "kpa",
            "altitude_unit": "meters",
            "place_radius_unit": "meters",
            "efficiency_display": "energy_per_distance",
        } }),
        json!({ "theme": { "mode": "dark", "palette": "rad" } }),
    ] {
        let updated = app
            .request(
                Method::PUT,
                "/v1/auth/preferences",
                Some(other.clone()),
                Some(&token),
                None,
            )
            .await;
        assert_eq!(updated.status, StatusCode::OK, "response: {}", updated.body);
        let reread = app
            .request(
                Method::GET,
                "/v1/auth/preferences",
                None,
                Some(&token),
                None,
            )
            .await;
        assert_eq!(reread.body["trips_view"], "charts", "after saving {other}");
    }
}

#[tokio::test]
async fn overview_vehicle_style_is_saved_per_user() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "overview-vehicle-style@example.com").await;
    // Registration closes after the first account; add the second directly.
    let other = insert_user_and_login(
        &app,
        "overview-vehicle-style-other@example.com",
        "correctpassword123",
    )
    .await;
    let style = |body: &Value| body["overview_vehicle_style"].as_str().map(str::to_owned);

    let defaults = app
        .request(
            Method::GET,
            "/v1/auth/preferences",
            None,
            Some(&token),
            None,
        )
        .await;
    assert_eq!(
        defaults.status,
        StatusCode::OK,
        "response: {}",
        defaults.body
    );
    assert_eq!(style(&defaults.body).as_deref(), Some("chips"));

    let saved = app
        .request(
            Method::PUT,
            "/v1/auth/preferences/overview-vehicle-style",
            Some(json!({ "overview_vehicle_style": "labels" })),
            Some(&token),
            None,
        )
        .await;
    assert_eq!(saved.status, StatusCode::OK, "response: {}", saved.body);
    assert_eq!(style(&saved.body).as_deref(), Some("labels"));

    let reread = app
        .request(
            Method::GET,
            "/v1/auth/preferences",
            None,
            Some(&token),
            None,
        )
        .await;
    assert_eq!(style(&reread.body).as_deref(), Some("labels"));

    // Another user's choice is untouched.
    let others = app
        .request(
            Method::GET,
            "/v1/auth/preferences",
            None,
            Some(&other),
            None,
        )
        .await;
    assert_eq!(style(&others.body).as_deref(), Some("chips"));

    let invalid = app
        .request(
            Method::PUT,
            "/v1/auth/preferences/overview-vehicle-style",
            Some(json!({ "overview_vehicle_style": "pills" })),
            Some(&token),
            None,
        )
        .await;
    assert_eq!(
        invalid.status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "response: {}",
        invalid.body
    );
    let unchanged = app
        .request(
            Method::GET,
            "/v1/auth/preferences",
            None,
            Some(&token),
            None,
        )
        .await;
    assert_eq!(style(&unchanged.body).as_deref(), Some("labels"));
}

#[tokio::test]
async fn overview_vehicle_style_needs_a_session_and_outlives_other_preference_saves() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "overview-vehicle-style-kept@example.com").await;
    let save_style = |token: Option<String>| {
        let app = &app;
        async move {
            app.request(
                Method::PUT,
                "/v1/auth/preferences/overview-vehicle-style",
                Some(json!({ "overview_vehicle_style": "labels" })),
                token.as_deref(),
                None,
            )
            .await
        }
    };

    let anonymous = save_style(None).await;
    assert_eq!(
        anonymous.status,
        StatusCode::UNAUTHORIZED,
        "response: {}",
        anonymous.body
    );
    let saved = save_style(Some(token.clone())).await;
    assert_eq!(saved.status, StatusCode::OK, "response: {}", saved.body);

    for other in [
        json!({ "units": {
            "mode": "metric",
            "distance_unit": "kilometers",
            "speed_unit": "kmh",
            "temperature_unit": "celsius",
            "pressure_unit": "kpa",
            "altitude_unit": "meters",
            "place_radius_unit": "meters",
            "efficiency_display": "energy_per_distance",
        } }),
        json!({ "theme": { "mode": "dark", "palette": "rad" } }),
    ] {
        let updated = app
            .request(
                Method::PUT,
                "/v1/auth/preferences",
                Some(other.clone()),
                Some(&token),
                None,
            )
            .await;
        assert_eq!(updated.status, StatusCode::OK, "response: {}", updated.body);
        let reread = app
            .request(
                Method::GET,
                "/v1/auth/preferences",
                None,
                Some(&token),
                None,
            )
            .await;
        assert_eq!(
            reread.body["overview_vehicle_style"], "labels",
            "after saving {other}"
        );
    }
}

#[tokio::test]
async fn a_hidden_notice_stays_hidden_for_that_user_and_vehicle_only() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "hidden-notice@example.com").await;
    // Registration closes after the first account; add the second directly.
    let other = insert_user_and_login(
        &app,
        "hidden-notice-other@example.com",
        "correctpassword123",
    )
    .await;
    let user_id: Uuid = sqlx::query_scalar("SELECT id FROM riviamigo.users WHERE email = $1")
        .bind("hidden-notice@example.com")
        .fetch_one(&app.pool)
        .await
        .expect("user id");
    let other_id: Uuid = sqlx::query_scalar("SELECT id FROM riviamigo.users WHERE email = $1")
        .bind("hidden-notice-other@example.com")
        .fetch_one(&app.pool)
        .await
        .expect("other user id");
    let vehicle = insert_vehicle(&app.pool, user_id, "hidden-notice-r1s", "Forest R1S").await;
    let others_vehicle =
        insert_vehicle(&app.pool, other_id, "hidden-notice-other-r1t", "Other R1T").await;
    let key = format!("rivian-role-unknown:{vehicle}");
    let notices = |body: &Value| body["dismissed_notices"].clone();
    let preferences = |token: String| {
        let app = &app;
        async move {
            app.request(
                Method::GET,
                "/v1/auth/preferences",
                None,
                Some(&token),
                None,
            )
            .await
        }
    };

    let defaults = preferences(token.clone()).await;
    assert_eq!(
        defaults.status,
        StatusCode::OK,
        "response: {}",
        defaults.body
    );
    assert_eq!(notices(&defaults.body), json!({}));

    let hidden = app
        .request(
            Method::PUT,
            "/v1/auth/preferences/dismissed-notices",
            Some(json!({ "notice": key, "dismissed": true })),
            Some(&token),
            None,
        )
        .await;
    assert_eq!(hidden.status, StatusCode::OK, "response: {}", hidden.body);
    let hidden_at = notices(&hidden.body)[&key].clone();
    assert!(hidden_at.is_string(), "response: {}", hidden.body);
    assert_eq!(
        notices(&preferences(token.clone()).await.body)[&key],
        hidden_at
    );

    // Hiding it again keeps the first time; the other notice is separate.
    let again = app
        .request(
            Method::PUT,
            "/v1/auth/preferences/dismissed-notices",
            Some(json!({ "notice": key, "dismissed": true })),
            Some(&token),
            None,
        )
        .await;
    assert_eq!(notices(&again.body)[&key], hidden_at);
    assert!(notices(&again.body)
        .get(format!("rivian-driver-account:{vehicle}"))
        .is_none());

    // Another user's preferences are untouched.
    assert_eq!(notices(&preferences(other.clone()).await.body), json!({}));

    for (body, status) in [
        (
            json!({ "notice": format!("app-update:{vehicle}"), "dismissed": true }),
            StatusCode::UNPROCESSABLE_ENTITY,
        ),
        (
            json!({ "notice": "rivian-role-unknown:not-a-vehicle", "dismissed": true }),
            StatusCode::UNPROCESSABLE_ENTITY,
        ),
        // A vehicle the user cannot see.
        (
            json!({ "notice": format!("rivian-role-unknown:{others_vehicle}"), "dismissed": true }),
            StatusCode::FORBIDDEN,
        ),
    ] {
        let refused = app
            .request(
                Method::PUT,
                "/v1/auth/preferences/dismissed-notices",
                Some(body.clone()),
                Some(&token),
                None,
            )
            .await;
        assert_eq!(refused.status, status, "{body}: {}", refused.body);
    }
    let mut only_hidden = serde_json::Map::new();
    only_hidden.insert(key.clone(), hidden_at.clone());
    assert_eq!(
        notices(&preferences(token.clone()).await.body),
        Value::Object(only_hidden)
    );

    let shown = app
        .request(
            Method::PUT,
            "/v1/auth/preferences/dismissed-notices",
            Some(json!({ "notice": key, "dismissed": false })),
            Some(&token),
            None,
        )
        .await;
    assert_eq!(shown.status, StatusCode::OK, "response: {}", shown.body);
    assert_eq!(notices(&shown.body), json!({}));
    assert_eq!(notices(&preferences(token).await.body), json!({}));
}

#[tokio::test]
async fn overview_map_expansion_is_saved_per_user() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "overview-expanded@example.com").await;
    // Registration closes after the first account; add the second directly.
    let other = insert_user_and_login(
        &app,
        "overview-expanded-other@example.com",
        "correctpassword123",
    )
    .await;
    let expanded = |body: &Value| body["overview_map_expanded"].as_bool();
    let preferences = |token: String| {
        let app = &app;
        async move {
            app.request(
                Method::GET,
                "/v1/auth/preferences",
                None,
                Some(&token),
                None,
            )
            .await
        }
    };

    let defaults = preferences(token.clone()).await;
    assert_eq!(
        defaults.status,
        StatusCode::OK,
        "response: {}",
        defaults.body
    );
    assert_eq!(expanded(&defaults.body), Some(false));

    // Saving the view first proves the two overview choices are independent.
    let view = app
        .request(
            Method::PUT,
            "/v1/auth/preferences/overview-view",
            Some(json!({ "overview_view": "map" })),
            Some(&token),
            None,
        )
        .await;
    assert_eq!(view.status, StatusCode::OK, "response: {}", view.body);

    let saved = app
        .request(
            Method::PUT,
            "/v1/auth/preferences/overview-map-expanded",
            Some(json!({ "overview_map_expanded": true })),
            Some(&token),
            None,
        )
        .await;
    assert_eq!(saved.status, StatusCode::OK, "response: {}", saved.body);
    assert_eq!(expanded(&saved.body), Some(true));

    let reread = preferences(token.clone()).await;
    assert_eq!(expanded(&reread.body), Some(true));
    assert_eq!(reread.body["overview_view"].as_str(), Some("map"));

    // Another user's choice is untouched.
    let others = preferences(other).await;
    assert_eq!(expanded(&others.body), Some(false));

    let invalid = app
        .request(
            Method::PUT,
            "/v1/auth/preferences/overview-map-expanded",
            Some(json!({ "overview_map_expanded": "yes" })),
            Some(&token),
            None,
        )
        .await;
    assert_eq!(
        invalid.status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "response: {}",
        invalid.body
    );
    assert_eq!(expanded(&preferences(token.clone()).await.body), Some(true));

    let collapsed = app
        .request(
            Method::PUT,
            "/v1/auth/preferences/overview-map-expanded",
            Some(json!({ "overview_map_expanded": false })),
            Some(&token),
            None,
        )
        .await;
    assert_eq!(
        collapsed.status,
        StatusCode::OK,
        "response: {}",
        collapsed.body
    );
    assert_eq!(expanded(&preferences(token).await.body), Some(false));
}

#[tokio::test]
async fn trip_track_omits_zero_zero_coordinates() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "trip-track-zero@example.com").await;
    let user_id: uuid::Uuid = sqlx::query_scalar!(
        "SELECT id FROM riviamigo.users WHERE email = $1",
        "trip-track-zero@example.com"
    )
    .fetch_one(&app.pool)
    .await
    .expect("user id");
    let vehicle_id =
        insert_vehicle(&app.pool, user_id, "trip-track-zero-vehicle", "Track Truck").await;
    sqlx::query!(
        "INSERT INTO riviamigo.vehicle_memberships (vehicle_id, user_id, role, is_default)
         VALUES ($1, $2, 'owner', TRUE)
         ON CONFLICT (vehicle_id, user_id) DO UPDATE
         SET role = EXCLUDED.role,
             is_default = EXCLUDED.is_default,
             updated_at = now()",
        vehicle_id,
        user_id,
    )
    .execute(&app.pool)
    .await
    .expect("seed vehicle membership");

    let started_at = chrono::Utc::now() - chrono::Duration::minutes(20);
    let ended_at = started_at + chrono::Duration::minutes(10);
    let trip_id = insert_trip(&app.pool, vehicle_id, started_at, ended_at).await;

    for (offset, lat, lng) in [
        (0_i64, 0.0_f64, 0.0_f64),
        (120_i64, 30.267_f64, -97.743_f64),
        (240_i64, 0.0_f64, 0.0_f64),
        (360_i64, 30.268_f64, -97.742_f64),
    ] {
        sqlx::query!(
            "INSERT INTO timeseries.telemetry (ts, vehicle_id, latitude, longitude) VALUES ($1, $2, $3, $4)",
            started_at + chrono::Duration::seconds(offset),
            vehicle_id,
            lat,
            lng,
        )
        .execute(&app.pool)
        .await
        .expect("insert telemetry");
    }

    let res = app
        .request(
            Method::GET,
            &format!("/v1/trips/{trip_id}/track?vehicle_id={vehicle_id}"),
            None,
            Some(&token),
            None,
        )
        .await;

    assert_eq!(res.status, StatusCode::OK);
    let points = res.body.as_array().expect("track array");
    assert_eq!(points.len(), 2);
    assert!(points
        .iter()
        .all(|point| point["lat"] != json!(0.0) && point["lng"] != json!(0.0)));
}

#[tokio::test]
async fn trip_track_starts_at_the_stored_trip_start_when_early_fixes_are_missing() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "trip-track-anchor@example.com").await;
    let user_id: uuid::Uuid = sqlx::query_scalar!(
        "SELECT id FROM riviamigo.users WHERE email = $1",
        "trip-track-anchor@example.com"
    )
    .fetch_one(&app.pool)
    .await
    .expect("user id");
    let vehicle_id = insert_vehicle(
        &app.pool,
        user_id,
        "trip-track-anchor-vehicle",
        "Anchor Truck",
    )
    .await;
    sqlx::query(
        "INSERT INTO riviamigo.vehicle_memberships (vehicle_id, user_id, role, is_default)
         VALUES ($1, $2, 'owner', TRUE)
         ON CONFLICT (vehicle_id, user_id) DO UPDATE SET role = EXCLUDED.role",
    )
    .bind(vehicle_id)
    .bind(user_id)
    .execute(&app.pool)
    .await
    .expect("seed vehicle membership");

    // #158: a round trip whose first stored fix is about a mile from the
    // parked start; the stored end matches the last fix.
    let started_at = chrono::Utc::now() - chrono::Duration::minutes(20);
    let ended_at = started_at + chrono::Duration::minutes(15);
    let trip_id = insert_trip(&app.pool, vehicle_id, started_at, ended_at).await;
    sqlx::query(
        "UPDATE riviamigo.trips
         SET start_lat = 40.7450, start_lng = -111.8900, end_lat = 40.7451, end_lng = -111.8900
         WHERE id = $1",
    )
    .bind(trip_id)
    .execute(&app.pool)
    .await
    .expect("set trip endpoints");
    for (minutes, lat, lng) in [
        (4_i64, 40.7600_f64, -111.8900_f64),
        (8, 40.7600, -111.8700),
        (12, 40.7451, -111.8900),
    ] {
        sqlx::query(
            "INSERT INTO timeseries.telemetry (ts, vehicle_id, latitude, longitude, speed_mph)
             VALUES ($1, $2, $3, $4, 40)",
        )
        .bind(started_at + chrono::Duration::minutes(minutes))
        .bind(vehicle_id)
        .bind(lat)
        .bind(lng)
        .execute(&app.pool)
        .await
        .expect("insert telemetry");
    }

    let res = app
        .request(
            Method::GET,
            &format!("/v1/trips/{trip_id}/track?vehicle_id={vehicle_id}"),
            None,
            Some(&token),
            None,
        )
        .await;

    assert_eq!(res.status, StatusCode::OK, "response: {}", res.body);
    let points = res.body.as_array().expect("track array");
    assert_eq!(points.len(), 4, "response: {}", res.body);
    assert_eq!(points[0]["lat"], json!(40.745));
    assert_eq!(points[0]["lng"], json!(-111.89));
    assert_eq!(points[0]["speed_mph"], Value::Null);
    let first_ts: chrono::DateTime<chrono::Utc> =
        serde_json::from_value(points[0]["ts"].clone()).expect("anchor ts");
    assert_eq!(first_ts.timestamp_micros(), started_at.timestamp_micros());
    assert_eq!(points[3]["lat"], json!(40.7451));
}

#[tokio::test]
async fn charging_sessions_surface_home_geofence_location() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "charging-home@example.com").await;
    let user_id: uuid::Uuid = sqlx::query_scalar!(
        "SELECT id FROM riviamigo.users WHERE email = $1",
        "charging-home@example.com"
    )
    .fetch_one(&app.pool)
    .await
    .expect("user id");
    let vehicle_id =
        insert_vehicle(&app.pool, user_id, "charging-home-vehicle", "Home Truck").await;

    let address_id = sqlx::query_scalar!(
        r#"INSERT INTO riviamigo.addresses
           (display_name, latitude, longitude)
           VALUES ($1, $2, $3)
           RETURNING id"#,
        "123 Home Garage",
        29.8182846_f64,
        -95.3881685_f64,
    )
    .fetch_one(&app.pool)
    .await
    .expect("address");

    let cost_profile_id = sqlx::query_scalar!(
        r#"INSERT INTO riviamigo.cost_profiles
           (user_id, name, billing_type, rate, session_fee, currency, timezone, tou_periods)
           VALUES ($1, $2, 'per_kwh', $3, $4, 'USD', 'UTC', '[]'::jsonb)
           RETURNING id"#,
        user_id,
        "Home - Test Charging",
        0.20_f64,
        0.0_f64,
    )
    .fetch_one(&app.pool)
    .await
    .expect("cost profile");

    let geofence_id = sqlx::query_scalar!(
        r#"INSERT INTO riviamigo.geofences
           (user_id, name, latitude, longitude, radius_m, address_id, is_home, is_work, cost_profile_id)
           VALUES ($1, $2, $3, $4, $5, $6, true, false, $7)
           RETURNING id"#,
        user_id,
        "Home - Test",
        29.8182846_f64,
        -95.3881685_f64,
        80.0_f64,
        address_id,
        cost_profile_id,
    )
    .fetch_one(&app.pool)
    .await
    .expect("geofence");

    let matched = match_geofence(&app.pool, user_id, 29.8185291_f64, -95.3882141_f64)
        .await
        .expect("geofence match")
        .expect("home geofence should match");
    assert_eq!(matched.id, geofence_id);
    assert!(matched.is_home);

    let resolved_profile = resolve_profile(
        &app.pool,
        None,
        Some(geofence_id),
        vehicle_id,
        chrono::Utc::now(),
    )
    .await
    .expect("resolve cost profile")
    .expect("home geofence cost profile should resolve");
    assert_eq!(resolved_profile.id, cost_profile_id);

    let resolved_cost = compute_cost(
        &resolved_profile,
        Some(24.5_f64),
        None,
        120_i32,
        chrono::Utc::now() - chrono::Duration::days(1),
        Some(chrono::Utc::now() - chrono::Duration::days(1) + chrono::Duration::hours(2)),
    )
    .expect("profile cost");
    assert!((resolved_cost - 4.9_f64).abs() < 0.001);

    sqlx::query!(
        r#"INSERT INTO riviamigo.charge_sessions
           (vehicle_id, started_at, ended_at, location_lat, location_lng,
            geofence_id, address_id, is_home, kwh_added, duration_minutes,
            cost_profile_id, cost_method, cost_usd)
           VALUES ($1, now() - interval '1 day', now() - interval '1 day' + interval '2 hours',
                   $2, $3, $4, $5, true, $6, $7, $8, 'profile', $9)"#,
        vehicle_id,
        29.8185291_f64,
        -95.3882141_f64,
        geofence_id,
        address_id,
        24.5_f64,
        120_i32,
        cost_profile_id,
        resolved_cost,
    )
    .execute(&app.pool)
    .await
    .expect("charge session");

    let res = app
        .request(
            Method::GET,
            &format!("/v1/vehicles/{vehicle_id}/charging-sessions"),
            None,
            Some(&token),
            None,
        )
        .await;

    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(res.body["data"][0]["location_name"], json!("Home - Test"));
    assert_eq!(res.body["data"][0]["is_home"], json!(true));
    assert_eq!(res.body["data"][0]["cost_usd"], json!(4.9));
    assert_eq!(res.body["data"][0]["cost_currency"], json!("USD"));

    let cost_res = app
        .request(
            Method::GET,
            &format!("/v1/vehicles/{vehicle_id}/costs"),
            None,
            Some(&token),
            None,
        )
        .await;

    assert_eq!(cost_res.status, StatusCode::OK);
    assert_eq!(cost_res.body["total_cost_usd"], json!(4.9));
}

#[tokio::test]
async fn charging_sessions_use_the_local_start_date() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "charging-daykey@example.com").await;
    let user_id: uuid::Uuid = sqlx::query_scalar!(
        "SELECT id FROM riviamigo.users WHERE email = $1",
        "charging-daykey@example.com"
    )
    .fetch_one(&app.pool)
    .await
    .expect("user id");

    let vehicle_id = insert_vehicle(
        &app.pool,
        user_id,
        "charging-daykey-vehicle",
        "DayKey Truck",
    )
    .await;

    sqlx::query(
        "INSERT INTO riviamigo.system_config (key, value) VALUES ($1, $2)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    )
    .bind("app_timezone")
    .bind("America/Chicago")
    .execute(&app.pool)
    .await
    .expect("update timezone");

    // 2026-05-24 00:30 in America/Chicago => the session date should be 2026-05-24.
    let started_at = chrono::DateTime::parse_from_rfc3339("2026-05-24T05:30:00Z")
        .expect("parse started_at")
        .with_timezone(&chrono::Utc);
    let ended_at = chrono::DateTime::parse_from_rfc3339("2026-05-24T07:00:00Z")
        .expect("parse ended_at")
        .with_timezone(&chrono::Utc);

    sqlx::query!(
        r#"INSERT INTO riviamigo.charge_sessions
           (vehicle_id, started_at, ended_at, kwh_added, duration_minutes)
           VALUES ($1, $2, $3, $4, $5)"#,
        vehicle_id,
        started_at,
        ended_at,
        18.0_f64,
        90_i32,
    )
    .execute(&app.pool)
    .await
    .expect("insert charge session");

    let res = app
        .request(
            Method::GET,
            &format!(
                "/v1/vehicles/{vehicle_id}/charging-sessions?from=2026-05-24T00:00:00Z&to=2026-05-25T00:00:00Z"
            ),
            None,
            Some(&token),
            None,
        )
        .await;

    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(
        res.body["data"][0]["session_day_local"],
        json!("2026-05-24")
    );
}

#[tokio::test]
async fn charging_curve_analysis_uses_fallback_history_for_longer_windows() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "charging-curve-fallback@example.com").await;
    let user_id: uuid::Uuid = sqlx::query_scalar!(
        "SELECT id FROM riviamigo.users WHERE email = $1",
        "charging-curve-fallback@example.com"
    )
    .fetch_one(&app.pool)
    .await
    .expect("user id");

    let vehicle_id = insert_vehicle(
        &app.pool,
        user_id,
        "charging-curve-fallback-vehicle",
        "Fallback Truck",
    )
    .await;

    sqlx::query!(
        r#"INSERT INTO riviamigo.vehicle_memberships
           (vehicle_id, user_id, role, is_default)
           VALUES ($1, $2, 'owner', TRUE)
           ON CONFLICT (vehicle_id, user_id) DO UPDATE
           SET role = EXCLUDED.role,
               is_default = EXCLUDED.is_default"#,
        vehicle_id,
        user_id,
    )
    .execute(&app.pool)
    .await
    .expect("vehicle membership");

    let started_at = chrono::Utc::now() - chrono::Duration::days(60);
    let ended_at = started_at + chrono::Duration::minutes(24);
    let session_id = sqlx::query_scalar!(
        r#"INSERT INTO riviamigo.charge_sessions
           (vehicle_id, started_at, ended_at, charger_type, soc_start, soc_end, duration_minutes, kwh_added)
           VALUES ($1, $2, $3, 'dc', $4, $5, 24, 44.0)
           RETURNING id"#,
        vehicle_id,
        started_at,
        ended_at,
        18.0_f64,
        78.0_f64,
    )
    .fetch_one(&app.pool)
    .await
    .expect("charge session");

    let query_time = |value: chrono::DateTime<chrono::Utc>| value.to_rfc3339().replace('+', "%2B");

    sqlx::query!(
        r#"INSERT INTO riviamigo.rivian_charge_curve_points
           (vehicle_id, charge_session_id, ts, power_kw)
           VALUES ($1, $2, $3, $4), ($1, $2, $5, $6)"#,
        vehicle_id,
        session_id,
        started_at + chrono::Duration::minutes(4),
        176.0_f64,
        started_at + chrono::Duration::minutes(14),
        118.0_f64,
    )
    .execute(&app.pool)
    .await
    .expect("insert fallback curve points");

    let thirty_day_res = app
        .request(
            Method::GET,
            &format!(
                "/v1/charging/curve-analysis?vehicle_id={vehicle_id}&from={}&to={}",
                query_time(chrono::Utc::now() - chrono::Duration::days(30)),
                query_time(chrono::Utc::now())
            ),
            None,
            Some(&token),
            None,
        )
        .await;

    assert_eq!(thirty_day_res.status, StatusCode::OK);
    assert!(thirty_day_res
        .body
        .as_array()
        .expect("30-day array")
        .is_empty());

    let ninety_day_res = app
        .request(
            Method::GET,
            &format!(
                "/v1/charging/curve-analysis?vehicle_id={vehicle_id}&from={}&to={}",
                query_time(chrono::Utc::now() - chrono::Duration::days(90)),
                query_time(chrono::Utc::now())
            ),
            None,
            Some(&token),
            None,
        )
        .await;

    assert_eq!(ninety_day_res.status, StatusCode::OK);
    let rows = ninety_day_res.body.as_array().expect("90-day array");
    assert!(!rows.is_empty(), "expected fallback-backed curve rows");
    assert!(rows
        .iter()
        .all(|row| row["session_id"] == json!(session_id)));
    assert!(rows
        .iter()
        .all(|row| row["sample_source"] == json!("rivian_charge_curve_points")));
    assert!(rows
        .iter()
        .all(|row| row["power_method"] == json!("recorded")));
    assert!(rows
        .iter()
        .all(|row| row["soc_method"] == json!("session_bounds")));
}

#[tokio::test]
async fn charging_curve_analysis_uses_elapsed_time_and_strict_dc_sessions() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "charging-curve-interval@example.com").await;
    let user_id: uuid::Uuid = sqlx::query_scalar!(
        "SELECT id FROM riviamigo.users WHERE email = $1",
        "charging-curve-interval@example.com"
    )
    .fetch_one(&app.pool)
    .await
    .expect("user id");
    let vehicle_id = insert_vehicle(
        &app.pool,
        user_id,
        "charging-curve-interval-vehicle",
        "Interval Truck",
    )
    .await;

    let started_at = chrono::Utc::now() - chrono::Duration::days(2);
    let ended_at = started_at + chrono::Duration::minutes(20);
    let dc_session_id: uuid::Uuid = sqlx::query_scalar(
        r#"INSERT INTO riviamigo.charge_sessions
           (vehicle_id, started_at, ended_at, charger_type, is_home, soc_start, soc_end)
           VALUES ($1, $2, $3, 'dc', FALSE, 10.0, 30.0)
           RETURNING id"#,
    )
    .bind(vehicle_id)
    .bind(started_at)
    .bind(ended_at)
    .fetch_one(&app.pool)
    .await
    .expect("dc session");

    let home_session_id: uuid::Uuid = sqlx::query_scalar(
        r#"INSERT INTO riviamigo.charge_sessions
           (vehicle_id, started_at, ended_at, charger_type, is_home, soc_start, soc_end)
           VALUES ($1, $2, $3, 'dc', TRUE, 10.0, 30.0)
           RETURNING id"#,
    )
    .bind(vehicle_id)
    .bind(started_at + chrono::Duration::minutes(30))
    .bind(ended_at + chrono::Duration::minutes(30))
    .fetch_one(&app.pool)
    .await
    .expect("home session");

    let vendor_only_session_id: uuid::Uuid = sqlx::query_scalar(
        r#"INSERT INTO riviamigo.charge_sessions
           (vehicle_id, started_at, ended_at, charger_type, network_vendor, is_home, soc_start, soc_end)
           VALUES ($1, $2, $3, NULL, 'Tesla', FALSE, 10.0, 30.0)
           RETURNING id"#,
    )
    .bind(vehicle_id)
    .bind(started_at + chrono::Duration::minutes(60))
    .bind(ended_at + chrono::Duration::minutes(60))
    .fetch_one(&app.pool)
    .await
    .expect("vendor-only session");

    for (offset_seconds, battery_level, power_kw) in [
        (0_i64, 10.0_f64, None),
        (15, 10.5, None),
        (30, 10.5, Some(100.0_f64)),
        (45, 10.5, Some(120.0_f64)),
        (60, 11.0, None),
    ] {
        sqlx::query(
            r#"INSERT INTO timeseries.telemetry
               (ts, vehicle_id, charge_session_id, battery_level, battery_capacity_wh, power_kw)
               VALUES ($1, $2, $3, $4, $5, $6)"#,
        )
        .bind(started_at + chrono::Duration::seconds(offset_seconds))
        .bind(vehicle_id)
        .bind(dc_session_id)
        .bind(battery_level)
        .bind(110_000.0_f64)
        .bind(power_kw)
        .execute(&app.pool)
        .await
        .expect("curve telemetry");
    }

    let query_time = |value: chrono::DateTime<chrono::Utc>| value.to_rfc3339().replace('+', "%2B");
    let res = app
        .request(
            Method::GET,
            &format!(
                "/v1/charging/curve-analysis?vehicle_id={vehicle_id}&from={}&to={}",
                query_time(chrono::Utc::now() - chrono::Duration::days(7)),
                query_time(chrono::Utc::now())
            ),
            None,
            Some(&token),
            None,
        )
        .await;

    assert_eq!(res.status, StatusCode::OK);
    let rows = res.body.as_array().expect("curve rows");
    assert!(rows
        .iter()
        .all(|row| row["session_id"] == json!(dc_session_id)));
    // 20-second points: recorded power where telemetry carried it, and a
    // least-squares battery-level estimate around it (1% over 60 s of a
    // 110 kWh pack, fitted across all five readings: 52.8 kW).
    let recorded: Vec<f64> = rows
        .iter()
        .filter(|row| row["power_method"] == json!("recorded"))
        .map(|row| row["charge_rate_kw"].as_f64().unwrap_or_default())
        .collect();
    assert_eq!(recorded, vec![100.0, 120.0]);
    let derived: Vec<&serde_json::Value> = rows
        .iter()
        .filter(|row| row["power_method"] == json!("soc_delta"))
        .collect();
    assert!(!derived.is_empty());
    assert!(derived
        .iter()
        .all(|row| (row["charge_rate_kw"].as_f64().unwrap_or_default() - 52.8).abs() < 0.01));
    assert!(rows
        .iter()
        .take(4)
        .all(|row| row["soc_method"] == json!("measured")));
    assert!(!rows
        .iter()
        .any(|row| row["session_id"] == json!(home_session_id)));
    assert!(!rows
        .iter()
        .any(|row| row["session_id"] == json!(vendor_only_session_id)));
}

#[tokio::test]
async fn auth_public_limit_uses_forwarded_ip_and_sets_api_source_header() {
    let app = TestApp::new_with_rate_limit(deterministic_rate_limit_config()).await;

    let mut first_ip_limited = false;
    for i in 0..20 {
        let res = app
            .request_with_forwarded_ip(
                Method::POST,
                "/v1/auth/login",
                Some(json!({"email": "nobody@example.com", "password": "bad-password"})),
                None,
                None,
                Some("203.0.113.10"),
            )
            .await;

        if res.status == StatusCode::TOO_MANY_REQUESTS {
            first_ip_limited = true;
            let source = res
                .headers
                .get("x-riviamigo-ratelimit-source")
                .and_then(|value| value.to_str().ok())
                .unwrap_or_default();
            assert_eq!(source, "api");
            break;
        }
        assert!(
            matches!(
                res.status,
                StatusCode::UNAUTHORIZED | StatusCode::TOO_MANY_REQUESTS
            ),
            "unexpected status on attempt {i}: {}",
            res.status
        );
    }
    assert!(
        first_ip_limited,
        "expected first forwarded IP to be rate limited"
    );

    let other_ip = app
        .request_with_forwarded_ip(
            Method::POST,
            "/v1/auth/login",
            Some(json!({"email": "nobody@example.com", "password": "bad-password"})),
            None,
            None,
            Some("203.0.113.11"),
        )
        .await;
    assert_eq!(
        other_ip.status,
        StatusCode::UNAUTHORIZED,
        "different forwarded IP should not share auth-public bucket"
    );
}

#[tokio::test]
async fn authenticated_limits_are_isolated_by_user_identity() {
    let app = TestApp::new_with_rate_limit(deterministic_rate_limit_config()).await;
    let token_one = register_and_login(&app, "rl-user-one@example.com").await;
    let token_two = insert_user_and_login(&app, "rl-user-two@example.com", "hunter2hunter2").await;

    let mut limited = false;
    for _ in 0..300 {
        let res = app
            .request(Method::GET, "/v1/auth/me", None, Some(&token_one), None)
            .await;
        if res.status == StatusCode::TOO_MANY_REQUESTS {
            limited = true;
            break;
        }
    }
    assert!(limited, "expected user one to eventually hit read limiter");

    let user_two = app
        .request(Method::GET, "/v1/auth/me", None, Some(&token_two), None)
        .await;
    assert_eq!(
        user_two.status,
        StatusCode::OK,
        "second user should not share the first user's limiter bucket"
    );
}

#[tokio::test]
async fn metadata_limits_do_not_block_regular_authenticated_reads() {
    let app = TestApp::new_with_rate_limit(deterministic_rate_limit_config()).await;
    let token = register_and_login(&app, "rl-metadata@example.com").await;

    let mut limited = false;
    for _ in 0..300 {
        let res = app
            .request(Method::GET, "/v1/auth/me", None, Some(&token), None)
            .await;
        if res.status == StatusCode::TOO_MANY_REQUESTS {
            limited = true;
            break;
        }
    }
    assert!(limited, "expected metadata limiter to activate");

    let regular_read = app
        .request(Method::GET, "/v1/vehicles", None, Some(&token), None)
        .await;
    assert_eq!(
        regular_read.status,
        StatusCode::OK,
        "exhausting metadata traffic should not block ordinary authenticated reads"
    );
}

#[tokio::test]
async fn heavy_read_exhaustion_does_not_block_regular_authenticated_reads() {
    let app = TestApp::new_with_rate_limit(deterministic_rate_limit_config()).await;
    let token = register_and_login(&app, "rl-heavy@example.com").await;

    let user_id: uuid::Uuid = sqlx::query_scalar!(
        "SELECT id FROM riviamigo.users WHERE email = $1",
        "rl-heavy@example.com"
    )
    .fetch_one(&app.pool)
    .await
    .expect("user id");
    let vehicle_id = insert_vehicle(&app.pool, user_id, "heavy-rate-vehicle", "Heavy Truck").await;

    let mut heavy_limited = false;
    for _ in 0..120 {
        let res = app
            .request(
                Method::GET,
                &format!("/v1/vehicles/{vehicle_id}/live-session"),
                None,
                Some(&token),
                None,
            )
            .await;
        if res.status == StatusCode::TOO_MANY_REQUESTS {
            heavy_limited = true;
            break;
        }
    }
    assert!(heavy_limited, "expected heavy read limiter to activate");

    let regular_read = app
        .request(Method::GET, "/v1/auth/me", None, Some(&token), None)
        .await;
    assert_eq!(
        regular_read.status,
        StatusCode::OK,
        "exhausting heavy-read traffic should not block normal auth reads"
    );
}

#[tokio::test]
async fn verified_enrollment_rejects_unlisted_ids_and_preserves_existing_authority() {
    use redis::AsyncCommands;
    use riviamigo_api::ingestion::session_store::{encrypt_tokens, RivianTokenBundle};
    let app = TestApp::new_with_rate_limit_and_pool_size(RateLimitConfig::default(), 4).await;
    let owner_token = register_and_login(&app, "proof-owner@example.com").await;
    let join_token =
        insert_user_and_login(&app, "proof-joiner@example.com", "hunter2hunter2").await;
    let owner: Uuid =
        sqlx::query_scalar("SELECT id FROM riviamigo.users WHERE email='proof-owner@example.com'")
            .fetch_one(&app.pool)
            .await
            .unwrap();
    let joiner: Uuid =
        sqlx::query_scalar("SELECT id FROM riviamigo.users WHERE email='proof-joiner@example.com'")
            .fetch_one(&app.pool)
            .await
            .unwrap();
    let vehicle = insert_vehicle(&app.pool, owner, "verified-existing", "Existing").await;
    let original_credentials = vec![4_u8, 2, 0, 7];
    sqlx::query(
        "INSERT INTO riviamigo.vehicle_credentials(vehicle_id,encrypted_tokens,token_created_at) VALUES ($1,$2,now())",
    )
    .bind(vehicle)
    .bind(&original_credentials)
    .execute(&app.pool)
    .await
    .unwrap();
    let gateway = Router::new().route("/graphql", axum::routing::post(|| async {
        axum::Json(json!({"data":{"currentUser":{"vehicles":[{"id":"verified-existing","vin":"provider-vin","vehicle":{"model":"R1S"}},{"id":"verified-new","vin":"new-provider-vin","vehicle":{"model":"R1S"}}]}}}))
    }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(listener, gateway).await.unwrap();
    });
    std::env::set_var(
        "RIVIAN_GRAPHQL_GATEWAY_URL",
        format!("http://{address}/graphql"),
    );
    let bundle = RivianTokenBundle {
        access_token: "proof-access".into(),
        refresh_token: "proof-refresh".into(),
        app_session_token: "proof-app".into(),
        user_session_token: "proof-user".into(),
        csrf_token: "proof-csrf".into(),
        created_at: chrono::Utc::now(),
    };
    let encrypted = encrypt_tokens(&bundle, &app.state.age_key.parse().unwrap()).unwrap();
    let mut redis = app
        .state
        .redis
        .get_multiplexed_async_connection()
        .await
        .unwrap();
    let _: () = redis
        .set_ex(format!("rivian:connect:{joiner}"), &encrypted, 60)
        .await
        .unwrap();
    let denied = app
        .request(
            Method::POST,
            "/v1/vehicles",
            Some(json!({"rivian_vehicle_id":"unlisted-id","model":"R1T","vin":"browser-vin"})),
            Some(&join_token),
            None,
        )
        .await;
    assert_eq!(
        denied.status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "{}",
        denied.body
    );
    let (a, b) = tokio::join!(
        app.request(
            Method::POST,
            "/v1/vehicles",
            Some(json!({"rivian_vehicle_id":"verified-existing"})),
            Some(&join_token),
            None
        ),
        app.request(
            Method::POST,
            "/v1/vehicles",
            Some(json!({"rivian_vehicle_id":"verified-existing"})),
            Some(&join_token),
            None
        )
    );
    assert!(a.status == StatusCode::OK || b.status == StatusCode::OK);
    for response in [&a, &b] {
        assert!(
            matches!(response.status, StatusCode::OK | StatusCode::CONFLICT),
            "{}",
            response.body
        );
        if response.status == StatusCode::OK {
            assert_eq!(response.body["telemetry_status"], "unchanged");
        }
    }
    let role: String = sqlx::query_scalar(
        "SELECT role FROM riviamigo.vehicle_memberships WHERE vehicle_id=$1 AND user_id=$2",
    )
    .bind(vehicle)
    .bind(joiner)
    .fetch_one(&app.pool)
    .await
    .unwrap();
    assert_eq!(role, "viewer");
    let credentials: Vec<u8> = sqlx::query_scalar(
        "SELECT encrypted_tokens FROM riviamigo.vehicle_credentials WHERE vehicle_id=$1",
    )
    .bind(vehicle)
    .fetch_one(&app.pool)
    .await
    .unwrap();
    assert_eq!(credentials, original_credentials);
    let owner_role: String = sqlx::query_scalar(
        "SELECT role FROM riviamigo.vehicle_memberships WHERE vehicle_id=$1 AND user_id=$2",
    )
    .bind(vehicle)
    .bind(owner)
    .fetch_one(&app.pool)
    .await
    .unwrap();
    assert_eq!(owner_role, "owner");
    // Two independently verified accounts race to enroll one unseen vehicle.
    // Exactly the creator becomes owner; the second verified account is Viewer.
    for account in [owner, joiner] {
        let _: () = redis
            .set_ex(format!("rivian:connect:{account}"), &encrypted, 60)
            .await
            .unwrap();
    }
    let (first, second) = tokio::join!(
        app.request(
            Method::POST,
            "/v1/vehicles",
            Some(json!({"rivian_vehicle_id":"verified-new","vin":"forged-vin","model":"R1T"})),
            Some(&owner_token),
            None
        ),
        app.request(
            Method::POST,
            "/v1/vehicles",
            Some(json!({"rivian_vehicle_id":"verified-new"})),
            Some(&join_token),
            None
        )
    );
    assert_eq!(first.status, StatusCode::OK, "{}", first.body);
    assert_eq!(second.status, StatusCode::OK, "{}", second.body);
    let created: (Uuid, String, String) = sqlx::query_as(
        "SELECT id,model,vin FROM riviamigo.vehicles WHERE rivian_vehicle_id='verified-new'",
    )
    .fetch_one(&app.pool)
    .await
    .unwrap();
    assert_eq!(created.1, "R1S");
    assert_eq!(created.2, "new-provider-vin");
    let roles: Vec<String> = sqlx::query_scalar(
        "SELECT role FROM riviamigo.vehicle_memberships WHERE vehicle_id=$1 ORDER BY role",
    )
    .bind(created.0)
    .fetch_all(&app.pool)
    .await
    .unwrap();
    assert_eq!(roles, vec!["owner", "viewer"]);
    assert_eq!(
        app.request(Method::GET, "/v1/auth/me", None, Some(&owner_token), None)
            .await
            .status,
        StatusCode::OK
    );
    std::env::remove_var("RIVIAN_GRAPHQL_GATEWAY_URL");
    server.abort();
}

type LiveSocket =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

/// The next JSON text frame of the given `type` on a live socket.
async fn next_live_frame(socket: &mut LiveSocket, kind: &str) -> Value {
    use futures::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message;
    tokio::time::timeout(std::time::Duration::from_secs(10), async {
        loop {
            match socket.next().await {
                Some(Ok(Message::Text(text))) => {
                    let frame: Value = serde_json::from_str(text.as_str()).unwrap();
                    if frame["type"] == kind {
                        break frame;
                    }
                }
                Some(Ok(Message::Ping(bytes))) => {
                    let _ = socket.send(Message::Pong(bytes)).await;
                }
                Some(Ok(_)) => {}
                other => panic!("unexpected stream end: {other:?}"),
            }
        }
    })
    .await
    .unwrap_or_else(|_| panic!("no {kind} frame arrived"))
}

#[tokio::test]
async fn live_socket_relays_navigation_held_in_memory_for_its_own_vehicle() {
    use riviamigo_api::services::live_navigation::{
        self, LiveNavigation, NavigationRoute, NavigationStop, NavigationStopKind,
    };
    use tokio_tungstenite::{connect_async, tungstenite::client::IntoClientRequest};
    let app = TestApp::new().await;
    let token = register_and_login(&app, "live-navigation@example.com").await;
    let user: Uuid = sqlx::query_scalar(
        "SELECT id FROM riviamigo.users WHERE email='live-navigation@example.com'",
    )
    .fetch_one(&app.pool)
    .await
    .unwrap();
    let vehicle = insert_vehicle(&app.pool, user, "navigation-fixture", "Navigating").await;
    let state = app.state.clone();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(
            listener,
            routes::build_router(state).into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await
        .unwrap();
    });
    let navigation = |route_id: &str, eta_minute: i64| LiveNavigation {
        route: Arc::new(NavigationRoute {
            id: route_id.into(),
            polylines: vec!["_p~iF~ps|U_ulLnnqC".into()],
            polyline_precision: 5,
            stops: vec![NavigationStop {
                kind: NavigationStopKind::Place,
                name: Some("Trailhead".into()),
                latitude: 40.7,
                longitude: -120.95,
                arrival_at: None,
            }],
        }),
        destination_eta: Some(chrono::Utc::now() + chrono::Duration::minutes(eta_minute)),
        alive_at: chrono::Utc::now(),
    };

    // A route already under way is sent to a socket that connects mid-drive.
    live_navigation::publish(vehicle, Some(navigation("route-a", 20)));
    let mut request = format!("ws://{address}/v1/vehicles/live?vehicle_id={vehicle}")
        .into_client_request()
        .unwrap();
    request.headers_mut().insert(
        "sec-websocket-protocol",
        format!("bearer, bearer.{token}").parse().unwrap(),
    );
    let (mut socket, _) = connect_async(request).await.unwrap();
    let first = next_live_frame(&mut socket, "navigation").await;
    assert!(first.get("data").is_none());
    assert_eq!(first["navigation"]["active"], true);
    assert_eq!(first["navigation"]["route"]["id"], "route-a");
    assert_eq!(
        first["navigation"]["route"]["stops"][0]["name"],
        "Trailhead"
    );

    // Another vehicle's route is never sent on this socket: the next frame is
    // this vehicle's new arrival time, without the route it already has.
    live_navigation::publish(Uuid::new_v4(), Some(navigation("route-other", 5)));
    live_navigation::publish(vehicle, Some(navigation("route-a", 25)));
    let moved = next_live_frame(&mut socket, "navigation").await;
    assert_eq!(moved["navigation"]["route_id"], "route-a");
    assert!(moved["navigation"].get("route").is_none());

    // The end of navigation clears it.
    live_navigation::publish(vehicle, None);
    let ended = next_live_frame(&mut socket, "navigation").await;
    assert_eq!(ended["navigation"], json!({ "active": false }));
    drop(socket);
    server.abort();
}

#[tokio::test]
async fn live_sockets_enforce_quota_expiry_and_membership_revocation() {
    use futures::{SinkExt, StreamExt};
    use riviamigo_api::middleware::auth::Claims;
    use tokio_tungstenite::{
        connect_async,
        tungstenite::{client::IntoClientRequest, Message},
    };
    // Revocation is noticed on the keepalive tick, so a short interval keeps
    // this test from waiting out the 30 second default.
    let app = TestApp::new_with_security(
        RateLimitConfig::default(),
        1,
        SecurityConfig {
            ws_keepalive_seconds: 1,
            ..Default::default()
        },
    )
    .await;
    let token = register_and_login(&app, "live-security@example.com").await;
    let user: Uuid = sqlx::query_scalar(
        "SELECT id FROM riviamigo.users WHERE email='live-security@example.com'",
    )
    .fetch_one(&app.pool)
    .await
    .unwrap();
    let vehicle = insert_vehicle(&app.pool, user, "live-fixture", "Live").await;
    let mut state = app.state.clone();
    state.config.security.ws_max_per_user = 1;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(
            listener,
            routes::build_router(state).into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await
        .unwrap();
    });
    let request = |jwt: &str| {
        let mut req = format!("ws://{address}/v1/vehicles/live?vehicle_id={vehicle}")
            .into_client_request()
            .unwrap();
        req.headers_mut().insert(
            "sec-websocket-protocol",
            format!("bearer, bearer.{jwt}").parse().unwrap(),
        );
        req
    };
    let (mut socket, _) = connect_async(request(&token)).await.unwrap();
    let denied = connect_async(request(&token)).await.unwrap_err();
    match denied {
        tokio_tungstenite::tungstenite::Error::Http(response) => {
            assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
            assert_eq!(response.headers()["retry-after"], "5");
        }
        other => panic!("unexpected error: {other}"),
    }
    // A new socket is first told the vehicle is not navigating. The keepalive
    // after it means the initial authorization check has completed; then
    // remove membership.
    let first = next_live_frame(&mut socket, "navigation").await;
    assert_eq!(first["navigation"], json!({ "active": false }));
    next_live_frame(&mut socket, "keepalive").await;
    sqlx::query("DELETE FROM riviamigo.vehicle_memberships WHERE vehicle_id=$1 AND user_id=$2")
        .bind(vehicle)
        .bind(user)
        .execute(&app.pool)
        .await
        .unwrap();
    let closed = tokio::time::timeout(std::time::Duration::from_secs(10), async {
        loop {
            match socket.next().await {
                Some(Ok(Message::Close(Some(frame)))) => break frame.code,
                Some(Ok(Message::Ping(bytes))) => {
                    let _ = socket.send(Message::Pong(bytes)).await;
                }
                Some(Ok(_)) => {}
                other => panic!("unexpected stream end: {other:?}"),
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(u16::from(closed), 4403);
    drop(socket);
    sqlx::query(
        "INSERT INTO riviamigo.vehicle_memberships(vehicle_id,user_id,role) VALUES ($1,$2,'owner')",
    )
    .bind(vehicle)
    .bind(user)
    .execute(&app.pool)
    .await
    .unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    let now = chrono::Utc::now().timestamp();
    let short = jsonwebtoken::encode(
        &jsonwebtoken::Header::new(jsonwebtoken::Algorithm::RS256),
        &Claims {
            sub: user,
            iss: "riviamigo.app".into(),
            exp: now + 3,
            iat: now,
            default_vehicle_id: Some(vehicle),
            sid: None,
        },
        &app.state.jwt_keys.encoding,
    )
    .unwrap();
    let (mut socket, _) = connect_async(request(&short)).await.unwrap();
    let closed = tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            match socket.next().await {
                Some(Ok(Message::Close(Some(frame)))) => break frame.code,
                Some(Ok(Message::Ping(bytes))) => {
                    let _ = socket.send(Message::Pong(bytes)).await;
                }
                Some(Ok(_)) => {}
                other => panic!("unexpected expiry stream end: {other:?}"),
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(u16::from(closed), 4401);
    server.abort();
}

#[tokio::test]
async fn history_import_is_bounded_inert_and_target_catalog_wins_locator_conflicts() {
    use riviamigo_api::services::{
        restore_history,
        restore_jobs::{merge_catalog_snapshot, BackupArtifactSnapshot, BackupCatalogSnapshot},
    };
    let app = TestApp::new().await;
    let source_id = Uuid::new_v4();
    let target_id = Uuid::new_v4();
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("history.json");
    let source = BackupArtifactSnapshot {
        id: source_id,
        run_id: None,
        storage_type: "s3".into(),
        file_name: "fixture.rma.tar.gz".into(),
        storage_path: "s3://fixture/riviamigo/fixture.rma.tar.gz".into(),
        size_bytes: 1,
        checksum_sha256: "unverified".into(),
        manifest: json!({"restore_availability":"available"}),
        created_at: chrono::Utc::now(),
    };
    // Historical field order is deliberately different from FK dependency order.
    std::fs::write(
        &path,
        json!({"restore_requests":[],"artifacts":[source],"runs":[]}).to_string(),
    )
    .unwrap();
    assert!(restore_history::merge(&app.pool, &path, 8).await.is_err());
    restore_history::merge(&app.pool, &path, 4096)
        .await
        .unwrap();
    let available: String = sqlx::query_scalar(
        "SELECT manifest->>'restore_availability' FROM riviamigo.backup_artifacts WHERE id=$1",
    )
    .bind(source_id)
    .fetch_one(&app.pool)
    .await
    .unwrap();
    assert_eq!(available, "unavailable");
    let mut target = source.clone();
    target.id = target_id;
    target.checksum_sha256 = "target-verified".into();
    target.manifest = json!({"restore_availability":"available"});
    merge_catalog_snapshot(
        &app.pool,
        &BackupCatalogSnapshot {
            runs: vec![],
            artifacts: vec![target],
            restore_requests: vec![],
        },
    )
    .await
    .unwrap();
    let old:(String,String)=sqlx::query_as("SELECT storage_path,manifest->>'restore_availability' FROM riviamigo.backup_artifacts WHERE id=$1").bind(source_id).fetch_one(&app.pool).await.unwrap();
    assert!(old.0.starts_with("unavailable:"));
    assert_eq!(old.1, "unavailable");
    let checksum: String =
        sqlx::query_scalar("SELECT checksum_sha256 FROM riviamigo.backup_artifacts WHERE id=$1")
            .bind(target_id)
            .fetch_one(&app.pool)
            .await
            .unwrap();
    assert_eq!(checksum, "target-verified");
}

// ── Chart favorites ───────────────────────────────────────────────────────────

async fn chart_favorites(app: &TestApp, token: &str) -> Value {
    let response = app
        .request(
            Method::GET,
            "/v1/auth/preferences/chart-favorites",
            None,
            Some(token),
            None,
        )
        .await;
    assert_eq!(response.status, StatusCode::OK);
    response.body["chart_favorites"].clone()
}

async fn put_chart_favorite(app: &TestApp, token: &str, body: Value) -> TestResponse {
    app.request(
        Method::PUT,
        "/v1/auth/preferences/chart-favorites",
        Some(body),
        Some(token),
        None,
    )
    .await
}

async fn insert_personal_chart(app: &TestApp, email: &str, slug: &str) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO riviamigo.charts (owner_id, slug, name, config)
         SELECT id, $2, 'Personal copy', '{}'::jsonb FROM riviamigo.users WHERE email = $1
         RETURNING id",
    )
    .bind(email)
    .bind(slug)
    .fetch_one(&app.pool)
    .await
    .expect("insert personal chart")
}

#[tokio::test]
async fn a_null_chart_clears_one_widgets_favorite_and_leaves_the_rest() {
    let app = TestApp::new().await;
    let token = insert_user_and_login(&app, "favorites@example.com", "securepassword").await;

    for (key, chart_id) in [
        ("overview:a:one", "soc-history"),
        ("battery:b:two", "projected-range-mileage"),
    ] {
        let saved =
            put_chart_favorite(&app, &token, json!({"key": key, "chart_id": chart_id})).await;
        assert_eq!(saved.status, StatusCode::OK);
    }

    let cleared = put_chart_favorite(
        &app,
        &token,
        json!({"key": "overview:a:one", "chart_id": null}),
    )
    .await;
    assert_eq!(cleared.status, StatusCode::OK);
    assert_eq!(
        cleared.body["chart_favorites"],
        json!({"battery:b:two": "projected-range-mileage"})
    );

    // Leaving the chart out clears too, and clearing what isn't there is fine.
    let omitted = put_chart_favorite(&app, &token, json!({"key": "battery:b:two"})).await;
    assert_eq!(omitted.status, StatusCode::OK);
    let again = put_chart_favorite(&app, &token, json!({"key": "battery:b:two"})).await;
    assert_eq!(again.status, StatusCode::OK);
    assert_eq!(chart_favorites(&app, &token).await, json!({}));

    let empty_chart = put_chart_favorite(&app, &token, json!({"key": "x", "chart_id": ""})).await;
    assert_eq!(empty_chart.status, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn clearing_a_favorite_before_any_preferences_exist_changes_nothing() {
    let app = TestApp::new().await;
    let token = insert_user_and_login(&app, "nopref@example.com", "securepassword").await;

    let cleared = put_chart_favorite(
        &app,
        &token,
        json!({"key": "overview:a:one", "chart_id": null}),
    )
    .await;

    assert_eq!(cleared.status, StatusCode::OK);
    assert_eq!(cleared.body["chart_favorites"], json!({}));
}

#[tokio::test]
async fn deleting_a_personal_chart_removes_the_favorites_that_name_it() {
    let app = TestApp::new().await;
    let token = insert_user_and_login(&app, "delete@example.com", "securepassword").await;
    let other_token = insert_user_and_login(&app, "other@example.com", "securepassword").await;
    let chart_id = insert_personal_chart(&app, "delete@example.com", "battery-health-copy").await;
    insert_personal_chart(&app, "other@example.com", "battery-health-copy").await;

    for (key, slug) in [
        ("overview:a:one", "battery-health-copy"),
        ("battery:b:two", "battery-health-copy"),
        ("trips:c:three", "soc-history"),
    ] {
        put_chart_favorite(&app, &token, json!({"key": key, "chart_id": slug})).await;
    }
    put_chart_favorite(
        &app,
        &other_token,
        json!({"key": "overview:a:one", "chart_id": "battery-health-copy"}),
    )
    .await;

    let deleted = app
        .request(
            Method::DELETE,
            &format!("/v1/charts/{chart_id}"),
            None,
            Some(&token),
            None,
        )
        .await;
    assert_eq!(deleted.status, StatusCode::NO_CONTENT);

    assert_eq!(
        chart_favorites(&app, &token).await,
        json!({"trips:c:three": "soc-history"})
    );
    // Another account's own chart with that slug keeps its favorite.
    assert_eq!(
        chart_favorites(&app, &other_token).await,
        json!({"overview:a:one": "battery-health-copy"})
    );
}

#[tokio::test]
async fn deleting_a_personal_override_keeps_favorites_the_bundled_chart_still_answers() {
    let app = TestApp::new().await;
    let token = insert_user_and_login(&app, "override@example.com", "securepassword").await;
    sqlx::query(
        "INSERT INTO riviamigo.charts (owner_id, slug, name, is_default, config)
         VALUES (NULL, 'soc-history', 'State of Charge', TRUE, '{}'::jsonb)",
    )
    .execute(&app.pool)
    .await
    .expect("insert bundled chart");
    let chart_id = insert_personal_chart(&app, "override@example.com", "soc-history").await;
    put_chart_favorite(
        &app,
        &token,
        json!({"key": "overview:a:one", "chart_id": "soc-history"}),
    )
    .await;

    let deleted = app
        .request(
            Method::DELETE,
            &format!("/v1/charts/{chart_id}"),
            None,
            Some(&token),
            None,
        )
        .await;

    assert_eq!(deleted.status, StatusCode::NO_CONTENT);
    assert_eq!(
        chart_favorites(&app, &token).await,
        json!({"overview:a:one": "soc-history"})
    );
}

#[tokio::test]
async fn migration_0052_prunes_favorites_whose_chart_no_longer_exists() {
    const PRUNE_SQL: &str = include_str!("../migrations/0052_prune_stale_chart_favorites.sql");
    let app = TestApp::new().await;
    insert_user_and_login(&app, "prune@example.com", "securepassword").await;
    insert_user_and_login(&app, "prune-other@example.com", "securepassword").await;
    sqlx::query(
        "INSERT INTO riviamigo.charts (owner_id, slug, name, is_default, config)
         VALUES (NULL, 'soc-history', 'State of Charge', TRUE, '{}'::jsonb)",
    )
    .execute(&app.pool)
    .await
    .expect("insert bundled chart");
    insert_personal_chart(&app, "prune@example.com", "my-chart").await;
    let seed = |email: &'static str, favorites: Value| {
        let pool = app.pool.clone();
        async move {
            sqlx::query(
                "INSERT INTO riviamigo.user_preferences (user_id, dashboard_chart_favorites)
                 SELECT id, $2 FROM riviamigo.users WHERE email = $1
                 ON CONFLICT (user_id) DO UPDATE SET dashboard_chart_favorites = EXCLUDED.dashboard_chart_favorites",
            )
            .bind(email)
            .bind(favorites)
            .execute(&pool)
            .await
            .expect("seed favorites");
        }
    };
    seed(
        "prune@example.com",
        json!({"a": "soc-history", "b": "my-chart", "c": "deleted-copy"}),
    )
    .await;
    // Someone else's personal chart doesn't keep this account's favorite alive.
    seed(
        "prune-other@example.com",
        json!({"a": "my-chart", "b": "soc-history"}),
    )
    .await;

    sqlx::raw_sql(PRUNE_SQL)
        .execute(&app.pool)
        .await
        .expect("prune");

    let read = |email: &'static str| {
        let pool = app.pool.clone();
        async move {
            sqlx::query_scalar::<_, Value>(
                "SELECT dashboard_chart_favorites FROM riviamigo.user_preferences p
                 JOIN riviamigo.users u ON u.id = p.user_id WHERE u.email = $1",
            )
            .bind(email)
            .fetch_one(&pool)
            .await
            .expect("read favorites")
        }
    };
    assert_eq!(
        read("prune@example.com").await,
        json!({"a": "soc-history", "b": "my-chart"})
    );
    assert_eq!(
        read("prune-other@example.com").await,
        json!({"b": "soc-history"})
    );
}

/// Reads every page of a list endpoint and returns the rows in order.
async fn read_all_pages(app: &TestApp, token: &str, uri: &str, per_page: usize) -> Vec<Value> {
    let mut rows = Vec::new();
    for page in 1.. {
        let response = app
            .request(
                Method::GET,
                &format!("{uri}&per_page={per_page}&page={page}"),
                None,
                Some(token),
                None,
            )
            .await;
        assert_eq!(
            response.status,
            StatusCode::OK,
            "response: {}",
            response.body
        );
        rows.extend(response.body["items"].as_array().expect("items").clone());
        if rows.len() as i64 >= response.body["total"].as_i64().expect("total") {
            return rows;
        }
        assert!(page < 20, "paging never reached the total");
    }
    unreachable!()
}

/// Asserts the rows are ordered by `value`, with the rows it is missing from last.
fn assert_ordered(rows: &[Value], desc: bool, label: &str, value: impl Fn(&Value) -> Option<f64>) {
    let values: Vec<Option<f64>> = rows.iter().map(value).collect();
    let present = values.iter().take_while(|value| value.is_some()).count();
    assert!(
        values[present..].iter().all(Option::is_none),
        "{label}: rows without a value must come last: {values:?}"
    );
    for pair in values[..present].windows(2) {
        let ordered = if desc {
            pair[0] >= pair[1]
        } else {
            pair[0] <= pair[1]
        };
        assert!(ordered, "{label}: out of order: {values:?}");
    }
    let ids: std::collections::HashSet<_> = rows.iter().map(|row| row["id"].to_string()).collect();
    assert_eq!(ids.len(), rows.len(), "{label}: a row appeared twice");
}

#[tokio::test]
async fn sorting_trips_covers_every_page() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "trip-sort@example.com").await;
    let user_id: Uuid = sqlx::query_scalar("SELECT id FROM riviamigo.users WHERE email = $1")
        .bind("trip-sort@example.com")
        .fetch_one(&app.pool)
        .await
        .expect("user id");
    let vehicle = insert_vehicle(&app.pool, user_id, "trip-sort-r1s", "Sort R1S").await;
    // Distance (mi), duration (s), Wh/mi, top speed. Ties, zeros and gaps on purpose.
    type TripFigures = (Option<f64>, Option<i32>, Option<f64>, Option<f64>);
    let trips: [TripFigures; 8] = [
        (Some(5.0), Some(600), Some(400.0), Some(45.0)),
        (Some(60.0), Some(3600), Some(350.0), Some(78.0)),
        (Some(5.0), Some(1200), Some(-20.0), Some(0.0)),
        (None, None, None, None),
        (Some(12.0), Some(900), Some(500.0), Some(66.0)),
        (Some(5.0), Some(600), Some(400.0), Some(45.0)),
        (Some(0.0), Some(60), None, Some(3.0)),
        (Some(100.0), Some(5400), Some(300.0), None),
    ];
    for (index, (distance, duration, efficiency, top_speed)) in trips.into_iter().enumerate() {
        sqlx::query(
            "INSERT INTO riviamigo.trips (vehicle_id, started_at, ended_at, distance_miles, duration_seconds, efficiency_wh_per_mile, max_speed_mph) \
             VALUES ($1, now() - make_interval(hours => $2), now() - make_interval(hours => $2) + interval '30 minutes', $3, $4, $5, $6)",
        )
        .bind(vehicle)
        .bind(index as i32 + 1)
        .bind(distance)
        .bind(duration)
        .bind(efficiency)
        .bind(top_speed)
        .execute(&app.pool)
        .await
        .expect("insert trip");
    }

    let base = format!("/v1/trips?vehicle_id={vehicle}");
    let default_order = read_all_pages(&app, &token, &base, 3).await;
    let started: Vec<&str> = default_order
        .iter()
        .map(|row| row["started_at"].as_str().expect("started_at"))
        .collect();
    assert_eq!(started.len(), 8);
    assert!(
        started.windows(2).all(|pair| pair[0] > pair[1]),
        "newest first"
    );

    let number = |row: &Value, key: &str| row[key].as_f64();
    type Shown = Box<dyn Fn(&Value) -> Option<f64>>;
    let columns: Vec<(&str, Shown)> = vec![
        (
            "distance_mi",
            Box::new(move |row| Some(number(row, "distance_miles").unwrap_or(0.0))),
        ),
        (
            "duration_min",
            Box::new(move |row| Some(number(row, "duration_seconds").unwrap_or(0.0))),
        ),
        (
            "efficiency_wh_mi",
            Box::new(move |row| number(row, "efficiency_wh_per_mile")),
        ),
        (
            "efficiency_mi_kwh",
            Box::new(move |row| {
                number(row, "efficiency_wh_per_mile")
                    .filter(|value| *value > 0.0)
                    .map(|value| 1000.0 / value)
            }),
        ),
        (
            "avg_speed_mph",
            Box::new(move |row| {
                let distance = number(row, "distance_miles").filter(|value| *value > 0.0)?;
                Some(distance / (number(row, "duration_seconds")? / 3600.0))
            }),
        ),
        (
            "max_speed_mph",
            Box::new(move |row| number(row, "max_speed_mph").filter(|value| *value > 0.0)),
        ),
    ];
    for (column, shown) in &columns {
        for desc in [true, false] {
            let direction = if desc { "desc" } else { "asc" };
            let label = format!("{column} {direction}");
            let uri = format!("{base}&sort_by={column}&sort_dir={direction}");
            let rows = read_all_pages(&app, &token, &uri, 3).await;
            assert_eq!(rows.len(), 8, "{label}");
            assert_ordered(&rows, desc, &label, shown);
            // The same rows in the same order whatever the page size.
            assert_eq!(
                rows,
                read_all_pages(&app, &token, &uri, 50).await,
                "{label}"
            );
        }
    }

    // The longest trip leads page 1 and page 2 continues below it.
    let longest = read_all_pages(
        &app,
        &token,
        &format!("{base}&sort_by=distance_mi&sort_dir=desc"),
        3,
    )
    .await;
    let distances: Vec<f64> = longest
        .iter()
        .map(|row| row["distance_miles"].as_f64().unwrap_or(0.0))
        .collect();
    assert_eq!(distances, [100.0, 60.0, 12.0, 5.0, 5.0, 5.0, 0.0, 0.0]);

    for query in [
        "sort_by=vehicle_id",
        "sort_by=distance_mi%20DESC",
        "sort_by=distance_mi&sort_dir=sideways",
    ] {
        let response = app
            .request(
                Method::GET,
                &format!("{base}&{query}"),
                None,
                Some(&token),
                None,
            )
            .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST, "{query}");
    }
}

#[tokio::test]
async fn sorting_charging_sessions_uses_the_values_shown() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "charge-sort@example.com").await;
    let user_id: Uuid = sqlx::query_scalar("SELECT id FROM riviamigo.users WHERE email = $1")
        .bind("charge-sort@example.com")
        .fetch_one(&app.pool)
        .await
        .expect("user id");
    let vehicle = insert_vehicle(&app.pool, user_id, "charge-sort-r1s", "Sort R1S").await;
    // kwh_added, delivered, peak kW, minutes, cost. A session with no Rivian
    // figure shows no delivered energy, however large its estimate is.
    type SessionFigures = (f64, Option<f64>, Option<f64>, i32, Option<f64>);
    let sessions: [SessionFigures; 6] = [
        (10.0, Some(10.0), Some(11.0), 60, Some(1.5)),
        (90.0, None, Some(7.0), 600, Some(9.0)),
        (40.0, Some(40.0), Some(180.0), 25, None),
        (55.0, Some(55.0), None, 30, Some(22.0)),
        (40.0, Some(40.0), Some(11.0), 200, Some(0.0)),
        (5.0, None, Some(3.0), 100, None),
    ];
    for (index, (added, delivered, peak, minutes, cost)) in sessions.into_iter().enumerate() {
        sqlx::query(
            "INSERT INTO riviamigo.charge_sessions \
                (vehicle_id, started_at, ended_at, kwh_added, energy_added_wh, delivered_energy_kwh, delivered_energy_source, max_charge_rate_kw, duration_minutes, cost_usd) \
             VALUES ($1, now() - make_interval(days => $2), now() - make_interval(days => $2) + interval '1 hour', $3, $3 * 1000, $4, \
                     CASE WHEN $4::float8 IS NULL THEN NULL ELSE 'rivian_history' END, $5, $6, $7)",
        )
        .bind(vehicle)
        .bind(index as i32 + 2)
        .bind(added)
        .bind(delivered)
        .bind(peak)
        .bind(minutes)
        .bind(cost)
        .execute(&app.pool)
        .await
        .expect("insert session");
    }
    // Still charging: 20 kWh and 48 kW so far, for about 90 minutes.
    let open: Uuid = sqlx::query_scalar(
        "INSERT INTO riviamigo.charge_sessions \
            (vehicle_id, started_at, live_session_started_at, live_total_charged_kwh, live_power_kw, cost_usd) \
         VALUES ($1, now() - interval '90 minutes', now() - interval '90 minutes', 20, 48, 99) RETURNING id",
    )
    .bind(vehicle)
    .fetch_one(&app.pool)
    .await
    .expect("insert open session");

    let base = format!("/v1/charging?vehicle_id={vehicle}");
    let is_open = move |row: &Value| row["id"] == json!(open);
    type Shown = Box<dyn Fn(&Value) -> Option<f64>>;
    let columns: Vec<(&str, Shown)> = vec![
        (
            "delivered_kwh",
            Box::new(|row| row["delivered_kwh"].as_f64()),
        ),
        (
            "peak_power_kw",
            Box::new(move |row| {
                row["live_power_kw"]
                    .as_f64()
                    .filter(|_| is_open(row))
                    .or(row["max_charge_rate_kw"].as_f64())
            }),
        ),
        (
            "duration_min",
            Box::new(move |row| {
                if is_open(row) {
                    row["live_time_elapsed_seconds"]
                        .as_f64()
                        .map(|seconds| seconds / 60.0)
                } else {
                    row["duration_minutes"].as_f64()
                }
            }),
        ),
        ("cost_usd", Box::new(|row| row["cost_usd"].as_f64())),
    ];
    for (column, shown) in &columns {
        for desc in [true, false] {
            let direction = if desc { "desc" } else { "asc" };
            let label = format!("{column} {direction}");
            let uri = format!("{base}&sort_by={column}&sort_dir={direction}");
            let rows = read_all_pages(&app, &token, &uri, 2).await;
            assert_eq!(rows.len(), 7, "{label}");
            assert_ordered(&rows, desc, &label, shown);
        }
    }

    // The open session takes its place by its running total.
    let delivered = read_all_pages(
        &app,
        &token,
        &format!("{base}&sort_by=delivered_kwh&sort_dir=desc"),
        2,
    )
    .await;
    assert_eq!(
        delivered[3]["id"],
        json!(open),
        "delivered order: {delivered:?}"
    );

    let default_order = read_all_pages(&app, &token, &base, 2).await;
    assert_eq!(default_order[0]["id"], json!(open));

    let invalid = app
        .request(
            Method::GET,
            &format!("{base}&sort_by=location_name"),
            None,
            Some(&token),
            None,
        )
        .await;
    assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn chart_picks_are_saved_per_user() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "chart-picks@example.com").await;
    let other =
        insert_user_and_login(&app, "chart-picks-other@example.com", "correctpassword123").await;
    let picks = |token: String| {
        let app = &app;
        async move {
            app.request(
                Method::GET,
                "/v1/auth/preferences",
                None,
                Some(&token),
                None,
            )
            .await
            .body["chart_picks"]
                .clone()
        }
    };
    let save = |body: Value| {
        let (app, token) = (&app, token.clone());
        async move {
            app.request(
                Method::PUT,
                "/v1/auth/preferences/chart-picks",
                Some(body),
                Some(&token),
                None,
            )
            .await
        }
    };
    assert_eq!(picks(token.clone()).await, json!({}));

    let temperature = "view:efficiency-temperature";
    save(json!({ "key": temperature, "authored": "bar", "value": "bar-line" })).await;
    save(json!({ "key": "period:daily-driving", "authored": "day", "value": "week" })).await;
    let saved =
        save(json!({ "key": "period:daily-driving", "authored": "day", "value": "month" })).await;
    assert_eq!(saved.status, StatusCode::OK, "response: {}", saved.body);
    let expected = json!({
        temperature: { "authored": "bar", "value": "bar-line" },
        "period:daily-driving": { "authored": "day", "value": "month" },
    });
    assert_eq!(saved.body["chart_picks"], expected);
    assert_eq!(picks(token.clone()).await, expected);
    assert_eq!(picks(other).await, json!({}), "another user is untouched");

    for body in [
        json!({ "key": temperature, "authored": "bar", "value": "week" }),
        json!({ "key": temperature, "authored": "pie", "value": "bar" }),
        json!({ "key": "color:trips", "authored": "bar", "value": "bar" }),
    ] {
        let response = save(body.clone()).await;
        assert_eq!(response.status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    }

    // A full list takes no new chart, and still changes one it has.
    sqlx::query(
        "UPDATE riviamigo.user_preferences SET chart_picks = chart_picks || (
             SELECT jsonb_object_agg('view:chart-' || n, '{}'::jsonb)
             FROM generate_series(1, 198) n)
         WHERE chart_picks <> '{}'::jsonb",
    )
    .execute(&app.pool)
    .await
    .unwrap();
    let full = save(json!({ "key": "view:one-more", "authored": "bar", "value": "bar" })).await;
    assert_eq!(full.status, StatusCode::UNPROCESSABLE_ENTITY);
    let changed = save(json!({ "key": temperature, "authored": "bar", "value": "bar" })).await;
    assert_eq!(changed.status, StatusCode::OK, "response: {}", changed.body);
}

#[tokio::test]
async fn table_layouts_are_saved_per_user_and_reset() {
    let app = TestApp::new().await;
    let token = register_and_login(&app, "table-layout@example.com").await;
    let other =
        insert_user_and_login(&app, "table-layout-other@example.com", "correctpassword123").await;
    let layouts = |token: String| {
        let app = &app;
        async move {
            let response = app
                .request(
                    Method::GET,
                    "/v1/auth/preferences",
                    None,
                    Some(&token),
                    None,
                )
                .await;
            assert_eq!(
                response.status,
                StatusCode::OK,
                "response: {}",
                response.body
            );
            response.body["table_layouts"].clone()
        }
    };
    let save = |body: Value| {
        let (app, token) = (&app, token.clone());
        async move {
            app.request(
                Method::PUT,
                "/v1/auth/preferences/table-layouts",
                Some(body),
                Some(&token),
                None,
            )
            .await
        }
    };
    assert_eq!(layouts(token.clone()).await, json!({}));

    let trips = json!({
        "columns": [{ "id": "distance_mi", "visible": true }, { "id": "started_at", "visible": false }],
        "sort": { "column_id": "distance_mi", "desc": true },
    });
    let charging = json!({
        "columns": [{ "id": "started_at", "visible": true }],
        "sort": { "column_id": "started_at", "desc": false },
    });
    let saved = save(json!({ "table_id": "trips", "layout": trips })).await;
    assert_eq!(saved.status, StatusCode::OK, "response: {}", saved.body);
    save(json!({ "table_id": "charging-sessions", "layout": charging })).await;
    assert_eq!(
        layouts(token.clone()).await,
        json!({ "trips": trips, "charging-sessions": charging })
    );
    assert_eq!(layouts(other).await, json!({}), "another user is untouched");

    for body in [
        json!({ "table_id": "users", "layout": trips }),
        json!({ "table_id": "trips", "layout": { "columns": [{ "id": "started_at", "visible": false }], "sort": null } }),
        json!({ "table_id": "trips", "layout": { "columns": "all" } }),
    ] {
        let response = save(body.clone()).await;
        assert_eq!(response.status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    }

    let reset = save(json!({ "table_id": "trips", "layout": null })).await;
    assert_eq!(
        reset.body["table_layouts"],
        json!({ "charging-sessions": charging })
    );
    assert_eq!(
        layouts(token.clone()).await,
        json!({ "charging-sessions": charging })
    );
}
