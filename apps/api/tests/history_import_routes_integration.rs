//! History import routes over HTTP: only a session with the vehicle `owner`
//! or `manager` role may use them (viewers and API keys get 403), an import
//! id only resolves under its own vehicle (404 otherwise), and a file whose
//! every sample would be skipped does not start. Needs the local TimescaleDB
//! and Redis (`RIVIAMIGO_TEST_REDIS_URL`).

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
        header::{AUTHORIZATION, CONTENT_TYPE},
        Method, Request, StatusCode,
    },
    Router,
};
use riviamigo_api::{
    config::Config,
    ingestion::supervisor::SupervisorHandle,
    keys::bootstrap_keys,
    middleware::auth::{AppState, JwtKeys},
    routes::{self, api_keys::hash_api_key},
};
use serde_json::{json, Value};
use sqlx::{postgres::PgPoolOptions, PgPool};
use tower::ServiceExt;
use uuid::Uuid;

use support::TestDatabase;

struct TestResponse {
    status: StatusCode,
    body: Value,
}

struct TestApp {
    router: Router,
    pool: PgPool,
    _database: TestDatabase,
}

fn redis_url() -> String {
    std::env::var("RIVIAMIGO_TEST_REDIS_URL").unwrap_or_else(|_| "redis://127.0.0.1:6379/".into())
}

impl TestApp {
    async fn new() -> Self {
        let database = TestDatabase::create("riviamigo_history_routes_test").await;
        let db_url = database.url().to_string();
        let pool = PgPoolOptions::new()
            .max_connections(2)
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
            redis: redis::Client::open(redis_url()).expect("redis client"),
            jwt_keys,
            age_key: keys.age_key,
            config: Config {
                database_url: db_url,
                redis_url: redis_url(),
                jwt_secret: None,
                jwt_public_key: None,
                age_encryption_key: None,
                port: 0,
                allowed_origins: vec![],
                s3_endpoint: None,
                s3_access_key: None,
                s3_secret_key: None,
                backup_artifact_dir: std::env::temp_dir()
                    .join("riviamigo-history-routes-test-backups")
                    .to_string_lossy()
                    .into_owned(),
                backup_driver: "pg_dump".into(),
                backup_poll_interval_seconds: 60,
                restore_agent_url: "http://127.0.0.1:3002".into(),
                restore_agent_key_file: "/backups/.restore-agent-key".into(),
                recovery: riviamigo_api::config::RecoveryConfig::default(),
                origin_bind: riviamigo_api::config::OriginBindConfig::default(),
                security: Default::default(),
                rivian_ws_reconnect_initial_seconds: 10,
                rivian_ws_reconnect_max_seconds: 900,
                rivian_raw_event_retention_days: 7,
                rivian_persist_raw_events: true,
                rivian_suppress_duplicate_telemetry: true,
                riviamigo_env: None,
                cookie_insecure: None,
                allow_insecure_lan_http_auth: false,
                rate_limit: Default::default(),
                vehicle_image_cache_dir: std::env::temp_dir()
                    .join("riviamigo-history-routes-test-images")
                    .to_string_lossy()
                    .into_owned(),
            },
            nominatim_cache: Arc::new(tokio::sync::RwLock::new(std::collections::HashMap::new())),
            supervisor: SupervisorHandle::noop(),
            resources: Default::default(),
        };

        Self {
            router: routes::build_router(state),
            pool,
            _database: database,
        }
    }

    /// Send `body` as JSON, or as a raw CSV upload with `csv`.
    async fn send(
        &self,
        method: Method,
        path: &str,
        token: Option<&str>,
        body: Option<Value>,
        csv: Option<&str>,
    ) -> TestResponse {
        let mut req = Request::builder().method(method).uri(path);
        if let Some(token) = token {
            req = req.header(AUTHORIZATION, format!("Bearer {token}"));
        }
        let mut request = match (body, csv) {
            (Some(json_body), _) => req
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(json_body.to_string())),
            (None, Some(csv)) => req
                .header(CONTENT_TYPE, "text/csv")
                .body(Body::from(csv.to_string())),
            (None, None) => req.body(Body::empty()),
        }
        .expect("request");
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
        let bytes = to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("body bytes");
        let body = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes)
                .unwrap_or_else(|_| json!({ "raw": String::from_utf8_lossy(&bytes).to_string() }))
        };
        TestResponse { status, body }
    }

    async fn login(&self, email: &str, password: &str) -> String {
        let response = self
            .send(
                Method::POST,
                "/v1/auth/login",
                None,
                Some(json!({"email": email, "password": password})),
                None,
            )
            .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        response.body["access_token"]
            .as_str()
            .expect("access token")
            .to_string()
    }

    /// The first account (registered through the API), and its session token.
    async fn register_owner(&self, email: &str) -> (Uuid, String) {
        let response = self
            .send(
                Method::POST,
                "/v1/auth/register",
                None,
                Some(json!({"email": email, "password": "hunter2hunter2"})),
                None,
            )
            .await;
        assert!(
            response.status == StatusCode::OK || response.status == StatusCode::CREATED,
            "register failed: {} {}",
            response.status,
            response.body
        );
        let token = response.body["access_token"]
            .as_str()
            .expect("access token")
            .to_string();
        (self.user_id(email).await, token)
    }

    /// Another account, inserted directly, and its session token.
    async fn insert_user(&self, email: &str) -> (Uuid, String) {
        let password = "correctpassword123";
        let salt = SaltString::generate(&mut OsRng);
        let hash = Argon2::default()
            .hash_password(password.as_bytes(), &salt)
            .expect("hash password")
            .to_string();
        sqlx::query("INSERT INTO riviamigo.users (email, password_hash) VALUES ($1, $2)")
            .bind(email)
            .bind(hash)
            .execute(&self.pool)
            .await
            .expect("insert user");
        let token = self.login(email, password).await;
        (self.user_id(email).await, token)
    }

    async fn user_id(&self, email: &str) -> Uuid {
        sqlx::query_scalar("SELECT id FROM riviamigo.users WHERE email = $1")
            .bind(email)
            .fetch_one(&self.pool)
            .await
            .expect("user id")
    }

    async fn insert_vehicle(&self, owner_id: Uuid) -> Uuid {
        let vehicle_id: Uuid = sqlx::query_scalar(
            "INSERT INTO riviamigo.vehicles (user_id, rivian_vehicle_id, model, name)
             VALUES ($1, $2, 'R1T', 'Test truck')
             RETURNING id",
        )
        .bind(owner_id)
        .bind(Uuid::new_v4().to_string())
        .fetch_one(&self.pool)
        .await
        .expect("insert vehicle");
        self.add_member(vehicle_id, owner_id, "owner").await;
        vehicle_id
    }

    async fn add_member(&self, vehicle_id: Uuid, user_id: Uuid, role: &str) {
        sqlx::query(
            "INSERT INTO riviamigo.vehicle_memberships (vehicle_id, user_id, role, is_default)
             VALUES ($1, $2, $3, FALSE)",
        )
        .bind(vehicle_id)
        .bind(user_id)
        .bind(role)
        .execute(&self.pool)
        .await
        .expect("insert membership");
    }

    /// An API key for `vehicle_id` with `access_level`; returns its secret.
    async fn insert_api_key(&self, user_id: Uuid, vehicle_id: Uuid, access_level: &str) -> String {
        let secret = format!("rmigo_{}", Uuid::new_v4().simple());
        sqlx::query(
            "INSERT INTO riviamigo.api_keys (user_id, vehicle_id, key_hash, name, access_level)
             VALUES ($1, $2, $3, 'test', $4)",
        )
        .bind(user_id)
        .bind(vehicle_id)
        .bind(hash_api_key(&secret))
        .bind(access_level)
        .execute(&self.pool)
        .await
        .expect("insert api key");
        secret
    }

    /// A finished import ledger row for `vehicle_id`.
    async fn insert_import(&self, vehicle_id: Uuid, status: &str) -> Uuid {
        sqlx::query_scalar(
            "INSERT INTO riviamigo.history_imports
                 (vehicle_id, source, source_label, mode, metrics, status, finished_at)
             VALUES ($1, 'file', 'test.csv', 'before_native', ARRAY['battery_level'], $2, now())
             RETURNING id",
        )
        .bind(vehicle_id)
        .bind(status)
        .fetch_one(&self.pool)
        .await
        .expect("insert import")
    }
}

const CSV: &str = "timestamp,metric,value\n2024-05-01T10:00:00Z,battery_level,80\n";

fn home_assistant_start() -> Value {
    json!({"base_url": "http://192.168.1.20:8123", "access_token": "abc.def.ghi"})
}

#[tokio::test]
async fn only_a_manager_session_may_use_history_imports() {
    let app = TestApp::new().await;
    let (owner_id, owner) = app.register_owner("history-owner@example.com").await;
    let vehicle_id = app.insert_vehicle(owner_id).await;
    let import_id = app.insert_import(vehicle_id, "completed").await;
    let (viewer_id, viewer) = app.insert_user("history-viewer@example.com").await;
    app.add_member(vehicle_id, viewer_id, "viewer").await;
    let (manager_id, manager) = app.insert_user("history-manager@example.com").await;
    app.add_member(vehicle_id, manager_id, "manager").await;

    let list = format!("/v1/vehicles/{vehicle_id}/history-imports");
    let file = format!("{list}/file");
    let home_assistant = format!("{list}/home-assistant");
    let cancel = format!("{list}/{import_id}/cancel");
    let undo = format!("{list}/{import_id}");

    // Owners and managers list the vehicle's imports.
    for token in [&owner, &manager] {
        let listed = app.send(Method::GET, &list, Some(token), None, None).await;
        assert_eq!(listed.status, StatusCode::OK, "{}", listed.body);
        assert_eq!(listed.body["imports"][0]["id"], json!(import_id));
    }

    // A viewer, and API keys of every access level, are refused everywhere.
    let read_key = app.insert_api_key(owner_id, vehicle_id, "read").await;
    let admin_key = app.insert_api_key(owner_id, vehicle_id, "admin").await;
    for token in [&viewer, &read_key, &admin_key] {
        let requests = [
            (Method::GET, &list, None, None),
            (Method::POST, &file, None, Some(CSV)),
            (
                Method::POST,
                &home_assistant,
                Some(home_assistant_start()),
                None,
            ),
            (Method::POST, &cancel, None, None),
            (Method::DELETE, &undo, None, None),
        ];
        for (method, path, body, csv) in requests {
            let response = app.send(method.clone(), path, Some(token), body, csv).await;
            assert_eq!(
                response.status,
                StatusCode::FORBIDDEN,
                "{method} {path}: {}",
                response.body
            );
        }
    }

    // Nothing the refused callers sent changed the import.
    let status: String =
        sqlx::query_scalar("SELECT status FROM riviamigo.history_imports WHERE id = $1")
            .bind(import_id)
            .fetch_one(&app.pool)
            .await
            .unwrap();
    assert_eq!(status, "completed");
    let imports: i64 = sqlx::query_scalar("SELECT count(*) FROM riviamigo.history_imports")
        .fetch_one(&app.pool)
        .await
        .unwrap();
    assert_eq!(imports, 1);
}

#[tokio::test]
async fn an_import_id_only_resolves_under_its_own_vehicle() {
    let app = TestApp::new().await;
    let (owner_id, owner) = app.register_owner("history-two@example.com").await;
    let mine = app.insert_vehicle(owner_id).await;
    let other = app.insert_vehicle(owner_id).await;
    let other_import = app.insert_import(other, "completed").await;

    let under_mine = format!("/v1/vehicles/{mine}/history-imports/{other_import}");
    let cancel = app
        .send(
            Method::POST,
            &format!("{under_mine}/cancel"),
            Some(&owner),
            None,
            None,
        )
        .await;
    assert_eq!(cancel.status, StatusCode::NOT_FOUND, "{}", cancel.body);
    let undo = app
        .send(Method::DELETE, &under_mine, Some(&owner), None, None)
        .await;
    assert_eq!(undo.status, StatusCode::NOT_FOUND, "{}", undo.body);

    // Under its own vehicle the same id resolves (a finished import cannot
    // be cancelled, which is a conflict rather than a missing import).
    let own_cancel = app
        .send(
            Method::POST,
            &format!("/v1/vehicles/{other}/history-imports/{other_import}/cancel"),
            Some(&owner),
            None,
            None,
        )
        .await;
    assert_eq!(
        own_cancel.status,
        StatusCode::CONFLICT,
        "{}",
        own_cancel.body
    );
    let status: String =
        sqlx::query_scalar("SELECT status FROM riviamigo.history_imports WHERE id = $1")
            .bind(other_import)
            .fetch_one(&app.pool)
            .await
            .unwrap();
    assert_eq!(status, "completed");
}

#[tokio::test]
async fn a_file_whose_every_sample_would_be_skipped_does_not_start() {
    let app = TestApp::new().await;
    let (owner_id, owner) = app.register_owner("history-file@example.com").await;
    let vehicle_id = app.insert_vehicle(owner_id).await;
    // Collected history starts before the file's only sample.
    sqlx::query(
        "INSERT INTO timeseries.telemetry (ts, vehicle_id, battery_level)
         VALUES ('2024-01-01T00:00:00Z', $1, 50)",
    )
    .bind(vehicle_id)
    .execute(&app.pool)
    .await
    .unwrap();
    let file = format!("/v1/vehicles/{vehicle_id}/history-imports/file");

    let preview = app
        .send(
            Method::POST,
            &format!("{file}?dry_run=true"),
            Some(&owner),
            None,
            Some(CSV),
        )
        .await;
    assert_eq!(preview.status, StatusCode::OK, "{}", preview.body);
    assert_eq!(preview.body["summary"]["accepted"], json!(1));
    assert_eq!(preview.body["summary"]["outside_mode"], json!(1));
    assert_eq!(preview.body["import"], Value::Null);

    let start = app
        .send(Method::POST, &file, Some(&owner), None, Some(CSV))
        .await;
    assert_eq!(
        start.status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "{}",
        start.body
    );
    assert_eq!(start.body["error"]["code"], json!("VALIDATION"));
    assert!(start.body["error"]["message"]
        .as_str()
        .unwrap()
        .contains("fill gaps"));
    let imports: i64 = sqlx::query_scalar("SELECT count(*) FROM riviamigo.history_imports")
        .fetch_one(&app.pool)
        .await
        .unwrap();
    assert_eq!(imports, 0);
}
