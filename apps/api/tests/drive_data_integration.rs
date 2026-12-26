//! Drivers, a trip's corrections, and towing trips kept out of the efficiency
//! averages, over HTTP against the migrated schema. Needs the local
//! TimescaleDB.

mod support;

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;

use axum::{
    body::{to_bytes, Body},
    extract::ConnectInfo,
    http::{header::AUTHORIZATION, Request, StatusCode},
    Router,
};
use riviamigo_api::{
    config::Config,
    ingestion::supervisor::SupervisorHandle,
    keys::bootstrap_keys,
    middleware::auth::{issue_access_token, AppState, JwtKeys},
    routes,
};
use serde_json::{json, Value};
use sqlx::{postgres::PgPoolOptions, PgPool};
use tower::ServiceExt;
use uuid::Uuid;

use support::TestDatabase;

fn redis_url() -> String {
    std::env::var("RIVIAMIGO_TEST_REDIS_URL").unwrap_or_else(|_| "redis://127.0.0.1:6379/".into())
}

struct TestApp {
    router: Router,
    pool: PgPool,
    keys: Arc<JwtKeys>,
    _database: TestDatabase,
}

impl TestApp {
    async fn new() -> Self {
        let database = TestDatabase::create("riviamigo_drive_data_http_test").await;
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
            jwt_keys: jwt_keys.clone(),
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
                    .join("riviamigo-drive-data-test-backups")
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
                    .join("riviamigo-drive-data-test-images")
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
            keys: jwt_keys,
            _database: database,
        }
    }

    async fn send(
        &self,
        method: &str,
        path: &str,
        token: &str,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let mut request = Request::builder()
            .method(method)
            .uri(path)
            .header(AUTHORIZATION, format!("Bearer {token}"))
            .header("content-type", "application/json")
            .body(body.map_or_else(Body::empty, |body| Body::from(body.to_string())))
            .expect("request");
        request.extensions_mut().insert(ConnectInfo(SocketAddr::new(
            IpAddr::V4(Ipv4Addr::LOCALHOST),
            12345,
        )));
        let response = self.router.clone().oneshot(request).await.expect("router");
        let status = response.status();
        let bytes = to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("body");
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    async fn ok(&self, path: &str, token: &str) -> Value {
        let (status, body) = self.send("GET", path, token, None).await;
        assert_eq!(status, StatusCode::OK, "{path}: {body}");
        body
    }

    /// An account with one vehicle, and its session token.
    async fn owner(&self) -> (Uuid, Uuid, String) {
        let user: Uuid =
            sqlx::query_scalar("INSERT INTO riviamigo.users (email) VALUES ($1) RETURNING id")
                .bind(format!("{}@example.test", Uuid::new_v4().simple()))
                .fetch_one(&self.pool)
                .await
                .expect("insert user");
        let vehicle: Uuid = sqlx::query_scalar(
            "INSERT INTO riviamigo.vehicles (user_id, rivian_vehicle_id, model, name)
             VALUES ($1, $2, 'R1T', 'Test truck') RETURNING id",
        )
        .bind(user)
        .bind(Uuid::new_v4().to_string())
        .fetch_one(&self.pool)
        .await
        .expect("insert vehicle");
        sqlx::query(
            "INSERT INTO riviamigo.vehicle_memberships (vehicle_id, user_id, role, is_default)
             VALUES ($1, $2, 'owner', TRUE)",
        )
        .bind(vehicle)
        .bind(user)
        .execute(&self.pool)
        .await
        .expect("insert membership");
        let token = issue_access_token(user, None, &self.keys).expect("token");
        (user, vehicle, token)
    }

    async fn trip(
        &self,
        vehicle: Uuid,
        day: i32,
        miles: f64,
        wh: f64,
        mode: &str,
        towing: Option<bool>,
    ) -> Uuid {
        sqlx::query_scalar(
            "INSERT INTO riviamigo.trips
                 (vehicle_id, started_at, ended_at, distance_miles, duration_seconds,
                  efficiency_wh_per_mile, energy_wh, drive_mode, outside_temp_c, trailer_connected, trailer_source)
             VALUES ($1, now() - make_interval(days => $2), now() - make_interval(days => $2) + interval '30 minutes',
                     $3, 1800, $4, $3 * $4, $5, 10, $6, CASE WHEN $6 IS NOT NULL THEN 'vehicle' END)
             RETURNING id",
        )
        .bind(vehicle)
        .bind(day)
        .bind(miles)
        .bind(wh)
        .bind(mode)
        .bind(towing)
        .fetch_one(&self.pool)
        .await
        .expect("insert trip")
    }
}

fn close(value: &Value, expected: f64) {
    let actual = value.as_f64().unwrap_or(f64::NAN);
    assert!(
        (actual - expected).abs() < 1e-6,
        "{actual} is not {expected}"
    );
}

#[tokio::test]
async fn towing_trips_stay_out_of_the_averages_until_the_user_picks_them() {
    let app = TestApp::new().await;
    let (user, vehicle, token) = app.owner().await;
    app.trip(vehicle, 5, 10.0, 400.0, "all_purpose", None).await;
    app.trip(vehicle, 4, 10.0, 500.0, "all_purpose", Some(false))
        .await;
    let hauling = app
        .trip(vehicle, 3, 20.0, 900.0, "all_purpose", Some(true))
        .await;
    app.trip(vehicle, 2, 20.0, 1000.0, "towing", Some(true))
        .await;

    let summary = app
        .ok(
            &format!("/v1/efficiency/summary?vehicle_id={vehicle}"),
            &token,
        )
        .await;
    close(&summary["avg_wh_per_mi"], 450.0);
    close(&summary["total_miles"], 20.0);
    close(&summary["efficiency_miles"], 20.0);
    close(&summary["coverage_percent"], 100.0);
    assert_eq!(summary["towing"]["trip_count"], 2);
    close(&summary["towing"]["miles"], 40.0);
    close(&summary["towing"]["avg_wh_per_mi"], 950.0);

    // Towing mode keeps its own trips; the other mode is the vehicle alone.
    let modes = app
        .ok(
            &format!("/v1/efficiency/by-mode?vehicle_id={vehicle}"),
            &token,
        )
        .await;
    let mode = |name: &str| {
        modes
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["drive_mode"] == name)
            .unwrap()
            .clone()
    };
    close(&mode("all_purpose")["avg_wh_per_mi"], 450.0);
    close(&mode("towing")["avg_wh_per_mi"], 1000.0);

    for path in ["trend", "range-vs-temp"] {
        let points = app
            .ok(
                &format!("/v1/efficiency/{path}?vehicle_id={vehicle}"),
                &token,
            )
            .await;
        assert_eq!(points.as_array().unwrap().len(), 2, "{path}");
    }
    for path in ["vs-temp", "by-speed", "by-trip-length"] {
        let bands = app
            .ok(
                &format!("/v1/efficiency/{path}?vehicle_id={vehicle}"),
                &token,
            )
            .await;
        let trips: i64 = bands
            .as_array()
            .unwrap()
            .iter()
            .map(|band| band["trip_count"].as_i64().unwrap())
            .sum();
        assert_eq!(trips, 2, "{path}");
    }

    // A tag is the user's own pick of trips, so every one of them counts.
    let tag: Uuid = sqlx::query_scalar(
        "INSERT INTO riviamigo.trip_tags (vehicle_id, name, normalized_name, color_token, created_by)
         VALUES ($1, 'Boat', 'boat', 'accent', $2) RETURNING id",
    )
    .bind(vehicle)
    .bind(user)
    .fetch_one(&app.pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO riviamigo.trip_tag_assignments (trip_id, tag_id, assigned_by) VALUES ($1, $2, $3)")
        .bind(hauling)
        .bind(tag)
        .bind(user)
        .execute(&app.pool)
        .await
        .unwrap();
    let tagged = app
        .ok(
            &format!("/v1/efficiency/summary?vehicle_id={vehicle}&tag_ids={tag}"),
            &token,
        )
        .await;
    close(&tagged["avg_wh_per_mi"], 900.0);
    assert_eq!(tagged["towing"], Value::Null);
}

#[tokio::test]
async fn drivers_are_named_and_a_trip_can_be_corrected_and_reset() {
    let app = TestApp::new().await;
    let (_, vehicle, token) = app.owner().await;
    let (_, other_vehicle, stranger) = app.owner().await;
    let trip = app.trip(vehicle, 1, 10.0, 400.0, "all_purpose", None).await;
    let mut drivers = Vec::new();
    for (vehicle, hash) in [(vehicle, "a"), (vehicle, "b"), (other_vehicle, "a")] {
        let id: Uuid = sqlx::query_scalar(
            "INSERT INTO riviamigo.vehicle_drivers (vehicle_id, profile_hash, created_at)
             VALUES ($1, $2::bytea, clock_timestamp()) RETURNING id",
        )
        .bind(vehicle)
        .bind(hash.as_bytes())
        .fetch_one(&app.pool)
        .await
        .unwrap();
        drivers.push(id);
    }
    sqlx::query(
        "INSERT INTO timeseries.vehicle_drive_state_changes
             (vehicle_id, signal, source, source_at, received_at, value)
         VALUES ($1, 'driver', 'parallax', now() - interval '3 days', now(), $2),
                ($1, 'trailer', 'parallax', now() - interval '3 days', now(), 'true')",
    )
    .bind(vehicle)
    .bind(drivers[0].to_string())
    .execute(&app.pool)
    .await
    .unwrap();

    let list = format!("/v1/vehicles/{vehicle}/drivers");
    let labels = app.ok(&list, &token).await;
    assert_eq!(labels[0]["label"], "Driver 1");
    assert_eq!(labels[1]["label"], "Driver 2");
    assert_eq!(labels.as_array().unwrap().len(), 2);

    let rename = format!("{list}/{}", drivers[1]);
    let (status, renamed) = app
        .send(
            "PATCH",
            &rename,
            &token,
            Some(json!({"name": " Sam  Lee "})),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(renamed["label"], "Sam Lee");
    let (status, _) = app
        .send("PATCH", &rename, &stranger, Some(json!({"name": "Mine"})))
        .await;
    assert_ne!(status, StatusCode::OK);

    let correct = format!("/v1/vehicles/{vehicle}/trips/{trip}/drive-data");
    let detail = format!("/v1/trips/{trip}?vehicle_id={vehicle}");
    for (body, driver, trailer, source) in [
        (
            json!({"driver": "vehicle", "trailer": "vehicle"}),
            json!("Driver 1"),
            json!(true),
            "vehicle",
        ),
        (
            json!({"driver": drivers[1], "trailer": "no"}),
            json!("Sam Lee"),
            json!(false),
            "manual",
        ),
        (
            json!({"driver": "none"}),
            Value::Null,
            json!(false),
            "manual",
        ),
        (
            json!({"driver": "vehicle", "trailer": "vehicle"}),
            json!("Driver 1"),
            json!(true),
            "vehicle",
        ),
    ] {
        let (status, response) = app
            .send("PATCH", &correct, &token, Some(body.clone()))
            .await;
        assert_eq!(status, StatusCode::OK, "{body}: {response}");
        let row = app.ok(&detail, &token).await;
        assert_eq!(row["driver_name"], driver, "{body}");
        assert_eq!(row["trailer_connected"], trailer, "{body}");
        assert_eq!(row["driver_source"], source, "{body}");
    }

    for bad in [
        json!({}),
        json!({"driver": "me"}),
        json!({"driver": drivers[2]}),
    ] {
        let (status, _) = app.send("PATCH", &correct, &token, Some(bad.clone())).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{bad}");
    }
    let (status, _) = app
        .send(
            "PATCH",
            &correct,
            &stranger,
            Some(json!({"trailer": "yes"})),
        )
        .await;
    assert_ne!(status, StatusCode::OK);
}

#[tokio::test]
async fn members_read_drivers_and_only_managers_change_anything() {
    let app = TestApp::new().await;
    let (_, vehicle, owner) = app.owner().await;
    let (viewer_id, _, viewer) = app.owner().await;
    sqlx::query(
        "INSERT INTO riviamigo.vehicle_memberships (vehicle_id, user_id, role, is_default)
         VALUES ($1, $2, 'viewer', FALSE)",
    )
    .bind(vehicle)
    .bind(viewer_id)
    .execute(&app.pool)
    .await
    .unwrap();
    let trip = app
        .trip(vehicle, 1, 10.0, 400.0, "all_purpose", Some(false))
        .await;
    let driver: Uuid = sqlx::query_scalar(
        "INSERT INTO riviamigo.vehicle_drivers (vehicle_id, profile_hash, name)
         VALUES ($1, 'a', 'Alex') RETURNING id",
    )
    .bind(vehicle)
    .fetch_one(&app.pool)
    .await
    .unwrap();
    let (status, created) = app
        .send(
            "POST",
            "/v1/api-keys",
            &owner,
            Some(json!({"vehicle_id": vehicle, "name": "Grafana"})),
        )
        .await;
    assert!(status.is_success(), "{created}");
    let key = created["key"].as_str().unwrap().to_owned();

    let list = format!("/v1/vehicles/{vehicle}/drivers");
    assert_eq!(app.ok(&list, &viewer).await[0]["label"], "Alex");
    let (status, _) = app.send("GET", &list, &key, None).await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    for token in [&viewer, &key] {
        for (path, body) in [
            (format!("{list}/{driver}"), json!({"name": "Mine"})),
            (
                format!("/v1/vehicles/{vehicle}/trips/{trip}/drive-data"),
                json!({"trailer": "yes", "driver": driver}),
            ),
        ] {
            let (status, _) = app.send("PATCH", &path, token, Some(body)).await;
            assert_eq!(status, StatusCode::FORBIDDEN, "{path}");
        }
    }
    let unchanged: (Option<String>, Option<bool>, Option<Uuid>) = sqlx::query_as(
        "SELECT d.name, t.trailer_connected, t.driver_id
         FROM riviamigo.vehicle_drivers d, riviamigo.trips t WHERE d.id = $1 AND t.id = $2",
    )
    .bind(driver)
    .bind(trip)
    .fetch_one(&app.pool)
    .await
    .unwrap();
    assert_eq!(unchanged, (Some("Alex".into()), Some(false), None));

    // A trip names its driver to people, not to an API key.
    sqlx::query(
        "UPDATE riviamigo.trips SET driver_id = $1, driver_source = 'vehicle' WHERE id = $2",
    )
    .bind(driver)
    .bind(trip)
    .execute(&app.pool)
    .await
    .unwrap();
    for (token, name) in [(&viewer, json!("Alex")), (&key, Value::Null)] {
        for (path, row) in [
            (
                format!("/v1/trips?vehicle_id={vehicle}&lifetime=true"),
                "/items/0",
            ),
            (format!("/v1/trips/{trip}?vehicle_id={vehicle}"), ""),
            (
                format!("/v1/trips/{trip}/detail?vehicle_id={vehicle}"),
                "/trip",
            ),
        ] {
            let body = app.ok(&path, token).await;
            let row = body.pointer(row).expect("trip");
            assert_eq!(row["trailer_connected"], json!(false), "{path}");
            assert_eq!(row["driver_name"], name, "{path}");
            assert_eq!(row["driver_id"].is_null(), name.is_null(), "{path}");
            assert_eq!(row["driver_source"].is_null(), name.is_null(), "{path}");
        }
    }
}
