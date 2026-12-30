//! The Overview range summary and the charging summary details (issue #285)
//! over HTTP, against the migrated schema: every value, an empty range, local
//! day edges, imported history, and who may read them. Also the trip averages
//! that must agree with them or with each other: average speed with Overview,
//! gross consumption with net. Needs the local TimescaleDB.

mod support;

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;

use axum::{
    body::{to_bytes, Body},
    extract::ConnectInfo,
    http::{header::AUTHORIZATION, Request, StatusCode},
    Router,
};
use chrono::{DateTime, Duration, Utc};
use riviamigo_api::{
    config::Config,
    ingestion::supervisor::SupervisorHandle,
    keys::bootstrap_keys,
    middleware::auth::{issue_access_token, AppState, JwtKeys},
    routes::{self, api_keys::hash_api_key},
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
        let database = TestDatabase::create("riviamigo_range_summary_test").await;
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
                    .join("riviamigo-range-summary-test-backups")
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
                    .join("riviamigo-range-summary-test-images")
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

    async fn get(&self, path: &str, token: Option<&str>) -> (StatusCode, Value) {
        let mut request = Request::builder().uri(path);
        if let Some(token) = token {
            request = request.header(AUTHORIZATION, format!("Bearer {token}"));
        }
        self.send(request.body(Body::empty()).expect("request"))
            .await
    }

    async fn send(&self, mut request: Request<Body>) -> (StatusCode, Value) {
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
        let (status, body) = self.get(path, Some(token)).await;
        assert_eq!(status, StatusCode::OK, "{path}: {body}");
        body
    }

    async fn batch(&self, token: &str, body: &Value) -> Value {
        let request = Request::builder()
            .method("POST")
            .uri("/v1/metrics/batch")
            .header(AUTHORIZATION, format!("Bearer {token}"))
            .header("content-type", "application/json")
            .body(Body::from(body.to_string()))
            .expect("request");
        let (status, body) = self.send(request).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body
    }

    /// A trip metric over days 0 to 30: its value, and its points by hour.
    async fn metric(
        &self,
        token: &str,
        vehicle: Uuid,
        metric: &str,
        density: Value,
        tag: Option<Uuid>,
    ) -> (Option<f64>, Vec<(i64, f64)>) {
        let mut body = json!({
            "vehicle_id": vehicle, "metrics": [{ "metric": metric }],
            "from": at(0), "to": at(30 * DAY), "tag_ids": tag,
        });
        for (key, value) in density.as_object().expect("density") {
            body[key] = value.clone();
        }
        let body = self.batch(token, &body).await;
        let points = body["series"][0]["points"]
            .as_array()
            .expect("points")
            .iter()
            .map(|point| {
                let ts: DateTime<Utc> = point["ts"].as_str().unwrap().parse().unwrap();
                (
                    (ts - at(0)).num_hours(),
                    point["value"].as_f64().expect("a point has a value"),
                )
            })
            .collect();
        (body["values"][0]["value"].as_f64(), points)
    }

    /// Tags `trips`, and returns the tag.
    async fn tag(&self, user: Uuid, vehicle: Uuid, name: &str, trips: &[Uuid]) -> Uuid {
        let tag: Uuid = sqlx::query_scalar(
            "INSERT INTO riviamigo.trip_tags (vehicle_id, name, normalized_name, created_by)
             VALUES ($1, $2, $2, $3) RETURNING id",
        )
        .bind(vehicle)
        .bind(name)
        .bind(user)
        .fetch_one(&self.pool)
        .await
        .expect("insert tag");
        for trip in trips {
            sqlx::query(
                "INSERT INTO riviamigo.trip_tag_assignments (trip_id, tag_id, assigned_by) VALUES ($1, $2, $3)",
            )
            .bind(trip)
            .bind(tag)
            .bind(user)
            .execute(&self.pool)
            .await
            .expect("tag trip");
        }
        tag
    }

    async fn drive(&self, vehicle: Uuid, start: i64, drive: Drive) -> Uuid {
        sqlx::query_scalar(
            "INSERT INTO riviamigo.trips
                 (vehicle_id, started_at, ended_at, distance_miles, duration_seconds,
                  efficiency_wh_per_mile, energy_wh, regen_wh, trailer_connected)
             VALUES ($1, $2, $2 + make_interval(mins => $3), $4, $5, $6, $7, $8, $9) RETURNING id",
        )
        .bind(vehicle)
        .bind(at(start))
        .bind(drive.minutes)
        .bind(drive.miles)
        .bind((!drive.untimed).then_some(drive.minutes * 60))
        .bind(drive.net)
        .bind(drive.energy)
        .bind(drive.regen)
        .bind(drive.trailer)
        .fetch_one(&self.pool)
        .await
        .expect("insert drive")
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

    async fn trip(&self, vehicle: Uuid, start: i64, mode: Option<&str>, miles: f64, top: f64) {
        sqlx::query(
            "INSERT INTO riviamigo.trips
                 (vehicle_id, started_at, ended_at, distance_miles, duration_seconds, max_speed_mph, drive_mode)
             VALUES ($1, $2, $2 + interval '30 minutes', $3, 1800, $4, $5)",
        )
        .bind(vehicle)
        .bind(at(start))
        .bind(miles)
        .bind(top)
        .bind(mode)
        .execute(&self.pool)
        .await
        .expect("insert trip");
    }

    async fn reading(&self, vehicle: Uuid, second: i64, cabin: Option<f64>, altitude: Option<f64>) {
        self.imported_reading(vehicle, second, cabin, altitude, None)
            .await;
    }

    async fn imported_reading(
        &self,
        vehicle: Uuid,
        second: i64,
        cabin: Option<f64>,
        altitude: Option<f64>,
        import: Option<Uuid>,
    ) {
        sqlx::query(
            "INSERT INTO timeseries.telemetry (vehicle_id, ts, cabin_temp_c, altitude_m, import_id)
             VALUES ($1, $2, $3, $4, $5)",
        )
        .bind(vehicle)
        .bind(at(0) + Duration::seconds(second))
        .bind(cabin)
        .bind(altitude)
        .bind(import)
        .execute(&self.pool)
        .await
        .expect("insert telemetry");
    }

    async fn version(&self, vehicle: Uuid, version: &str, from: i64, until: Option<i64>) {
        sqlx::query(
            "INSERT INTO riviamigo.software_versions (vehicle_id, version, installed_at, observed_until)
             VALUES ($1, $2, $3, $4)",
        )
        .bind(vehicle)
        .bind(version)
        .bind(at(from))
        .bind(until.map(at))
        .execute(&self.pool)
        .await
        .expect("insert version");
    }

    async fn charge(&self, vehicle: Uuid, start: i64, charge: Charge) -> Uuid {
        sqlx::query_scalar(
            "INSERT INTO riviamigo.charge_sessions
                 (vehicle_id, started_at, ended_at, kwh_added, charge_limit, max_charge_rate_kw,
                  charger_type, network_vendor, delivered_energy_kwh, energy_into_battery_kwh, is_home)
             VALUES ($1, $2, $2 + interval '1 hour', $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id",
        )
        .bind(vehicle)
        .bind(at(start))
        .bind(charge.kwh)
        .bind(charge.limit)
        .bind(charge.rate)
        .bind(charge.kind)
        .bind(charge.vendor)
        .bind(charge.energy.map(|(delivered, _)| delivered))
        .bind(charge.energy.map(|(_, battery)| battery))
        .bind(charge.home)
        .fetch_one(&self.pool)
        .await
        .expect("insert charge")
    }
}

#[derive(Default, Clone, Copy)]
struct Charge {
    kwh: Option<f64>,
    limit: Option<f64>,
    rate: Option<f64>,
    kind: Option<&'static str>,
    vendor: Option<&'static str>,
    /// Rivian's delivered and into-battery figures.
    energy: Option<(f64, f64)>,
    home: Option<bool>,
}

#[derive(Default, Clone, Copy)]
struct Drive {
    miles: f64,
    minutes: i32,
    /// Saved without a duration; its start and end still say how long it took.
    untimed: bool,
    net: Option<f64>,
    /// Empty on a trip that used less than 1% of the battery.
    energy: Option<f64>,
    regen: Option<f64>,
    trailer: Option<bool>,
}

/// Minutes after 2026-06-01T00:00:00Z.
fn at(minutes: i64) -> DateTime<Utc> {
    "2026-06-01T00:00:00Z".parse::<DateTime<Utc>>().unwrap() + Duration::minutes(minutes)
}

const HOUR: i64 = 60;
const DAY: i64 = 24 * HOUR;

fn range(from: i64, to: i64) -> String {
    let format = "%Y-%m-%dT%H:%M:%SZ";
    format!(
        "from={}&to={}",
        at(from).format(format),
        at(to).format(format)
    )
}

fn overview(vehicle: Uuid, query: &str) -> String {
    format!("/v1/dashboard/overview/{vehicle}/range-summary?{query}")
}

fn cost_per_mile(vehicle: Uuid, query: &str) -> String {
    format!("/v1/trips/cost-per-mile?vehicle_id={vehicle}&{query}")
}

fn details(vehicle: Uuid, query: &str) -> String {
    format!("/v1/charging/summary/details?vehicle_id={vehicle}&{query}")
}

fn close(value: &Value, expected: f64) {
    let actual = value
        .as_f64()
        .unwrap_or_else(|| panic!("not a number: {value}"));
    assert!(
        (actual - expected).abs() < 1e-6,
        "{actual} is not {expected}"
    );
}

#[tokio::test]
async fn overview_sums_the_range_by_its_own_rows() {
    let app = TestApp::new().await;
    let (_, vehicle, token) = app.owner().await;
    let (_, other, _) = app.owner().await;

    // `everyday` is All-Purpose under Rivian's older name.
    app.trip(vehicle, DAY, Some("all_purpose"), 30.0, 70.0)
        .await;
    app.trip(vehicle, 2 * DAY, Some("everyday"), 20.0, 65.0)
        .await;
    app.trip(vehicle, 3 * DAY, Some("sport"), 10.0, 88.0).await;
    app.trip(vehicle, 4 * DAY, None, 25.0, 0.0).await;
    app.trip(vehicle, 5 * DAY, Some("unknown"), 15.0, 0.0).await;
    // Outside the range, and someone else's.
    app.trip(vehicle, 40 * DAY, Some("sport"), 500.0, 120.0)
        .await;
    app.trip(other, DAY, Some("rally"), 500.0, 130.0).await;

    app.reading(vehicle, 0, None, Some(-12.0)).await;
    app.reading(vehicle, 5, None, Some(1450.5)).await;
    app.reading(vehicle, 10, None, Some(65_535.0)).await;
    app.reading(other, 0, Some(60.0), Some(4000.0)).await;
    // One reading at 10, then a burst of 100 in one minute at 40 degrees.
    app.reading(vehicle, 3600, Some(10.0), None).await;
    for second in 0..100 {
        app.reading(vehicle, 7200 + second, Some(40.0), None).await;
    }
    app.reading(vehicle, 40 * 86_400, Some(-30.0), Some(8000.0))
        .await;

    app.version(vehicle, "2026.10", -90 * DAY, Some(-10 * DAY))
        .await;
    app.version(vehicle, "2026.14", -10 * DAY, Some(10 * DAY))
        .await;
    app.version(vehicle, "2026.18", 10 * DAY, Some(20 * DAY))
        .await;
    app.version(vehicle, "2026.22", 20 * DAY, Some(35 * DAY))
        .await;
    app.version(vehicle, "2026.26", 35 * DAY, None).await;
    app.version(other, "9999.1", 5 * DAY, None).await;

    let body = app
        .ok(&overview(vehicle, &range(0, 30 * DAY)), &token)
        .await;

    let modes = body["drive_modes"].as_array().unwrap();
    let names: Vec<_> = modes
        .iter()
        .map(|m| m["drive_mode"].as_str().unwrap())
        .collect();
    assert_eq!(
        names,
        ["all_purpose", "sport", "unknown"],
        "unknown is last"
    );
    for (mode, (trips, miles, seconds)) in
        modes
            .iter()
            .zip([(2, 50.0, 3600), (1, 10.0, 1800), (2, 40.0, 3600)])
    {
        assert_eq!(mode["trip_count"], json!(trips));
        assert_eq!(mode["duration_seconds"], json!(seconds));
        close(&mode["distance_miles"], miles);
        close(&mode["distance_pct"], miles);
    }

    close(&body["speed"]["top_mph"], 88.0);
    // 100 miles in 2.5 hours.
    close(&body["speed"]["average_mph"], 40.0);

    close(&body["altitude"]["lowest_m"], -12.0);
    close(&body["altitude"]["highest_m"], 1450.5);

    close(&body["cabin"]["lowest_c"], 10.0);
    close(&body["cabin"]["highest_c"], 40.0);
    close(&body["cabin"]["average_c"], 25.0);
    assert_eq!(body["cabin"]["covered_minutes"], json!(10));

    let software = &body["software"];
    assert_eq!(software["current"]["version"], "2026.26");
    assert_eq!(software["current"]["installed_at"], json!(at(35 * DAY)));
    assert_eq!(software["current"]["first_recorded"], json!(false));
    let others: Vec<_> = software["others"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["version"].as_str().unwrap())
        .collect();
    assert_eq!(
        others,
        ["2026.22", "2026.18"],
        "newest first, installed in range"
    );

    // Driving agrees with the figures the page already shows for the range.
    let days = app
        .ok(
            &format!(
                "/v1/trips/daily?vehicle_id={vehicle}&{}",
                range(0, 30 * DAY)
            ),
            &token,
        )
        .await;
    let days = days.as_array().unwrap();
    let sum =
        |rows: &[Value], key: &str| rows.iter().map(|r| r[key].as_f64().unwrap()).sum::<f64>();
    assert_eq!(sum(days, "distance_miles"), sum(modes, "distance_miles"));
    assert_eq!(
        sum(days, "duration_seconds"),
        sum(modes, "duration_seconds")
    );

    let lifetime = app.ok(&overview(vehicle, "lifetime=true"), &token).await;
    close(&lifetime["speed"]["top_mph"], 120.0);
    close(&lifetime["altitude"]["highest_m"], 8000.0);
    assert_eq!(lifetime["software"]["others"][3]["version"], "2026.10");
    assert_eq!(
        lifetime["software"]["others"][3]["first_recorded"],
        json!(true)
    );
}

#[tokio::test]
async fn an_empty_range_has_no_values() {
    let app = TestApp::new().await;
    let (_, vehicle, token) = app.owner().await;
    let empty = app.ok(&overview(vehicle, &range(0, DAY)), &token).await;
    assert_eq!(
        empty,
        json!({"drive_modes": [], "altitude": null, "cabin": null, "speed": null,
               "software": {"current": null, "others": []}})
    );
    let empty = app.ok(&details(vehicle, &range(0, DAY)), &token).await;
    assert_eq!(
        empty,
        json!({"max_charge_limit": null, "current_charge_limit": null, "charge_efficiency": null,
               "max_charge_rate": null,
               "sessions": {"session_count": 0, "energy_session_count": 0, "empty_session_count": 0,
                            "total_energy_kwh": 0.0,
                            "average_kwh": null, "smallest": null, "largest": null}})
    );

    // The current version and limit do not depend on the range.
    sqlx::query(
        "INSERT INTO riviamigo.vehicle_latest_status
             (vehicle_id, ts, battery_limit, battery_limit_ts, ota_current_version)
         VALUES ($1, $2, 70, $2, '2026.30')",
    )
    .bind(vehicle)
    .bind(at(90 * DAY))
    .execute(&app.pool)
    .await
    .unwrap();
    let body = app.ok(&overview(vehicle, &range(0, DAY)), &token).await;
    assert_eq!(
        body["software"]["current"],
        json!({"version": "2026.30", "git_hash": null, "installed_at": null, "first_recorded": false})
    );
    let body = app.ok(&details(vehicle, &range(0, DAY)), &token).await;
    assert_eq!(
        body["current_charge_limit"],
        json!({"limit_pct": 70.0, "reported_at": at(90 * DAY)})
    );
    assert_eq!(body["max_charge_limit"], Value::Null);
}

#[tokio::test]
async fn charging_details_equal_the_summary_cards() {
    let app = TestApp::new().await;
    let (_, vehicle, token) = app.owner().await;
    let (_, other, _) = app.owner().await;
    let base = Charge::default();
    app.charge(
        vehicle,
        DAY,
        Charge {
            kwh: Some(40.0),
            limit: Some(85.0),
            rate: Some(11.0),
            kind: Some("ac_l2"),
            energy: Some((40.0, 35.0)),
            home: Some(true),
            ..base
        },
    )
    .await;
    let newest_at_limit = app
        .charge(
            vehicle,
            2 * DAY,
            Charge {
                kwh: Some(12.5),
                limit: Some(85.0),
                rate: Some(9.0),
                kind: Some("ac"),
                energy: Some((12.5, 11.5)),
                home: Some(true),
                ..base
            },
        )
        .await;
    // The charger type is not recorded; the network says it is DC.
    let fastest = app
        .charge(
            vehicle,
            3 * DAY,
            Charge {
                kwh: Some(62.0),
                limit: Some(80.0),
                rate: Some(187.4),
                vendor: Some("Electrify America"),
                ..base
            },
        )
        .await;
    let smallest = app
        .charge(
            vehicle,
            4 * DAY,
            Charge {
                kwh: Some(1.2),
                limit: Some(70.0),
                rate: Some(7.0),
                kind: Some("ac"),
                ..base
            },
        )
        .await;
    // No energy known: it is not counted, averaged or the smallest.
    app.charge(vehicle, 5 * DAY, base).await;
    app.charge(
        vehicle,
        40 * DAY,
        Charge {
            kwh: Some(120.0),
            limit: Some(100.0),
            rate: Some(220.0),
            kind: Some("dc"),
            ..base
        },
    )
    .await;
    app.charge(
        other,
        DAY,
        Charge {
            kwh: Some(130.0),
            limit: Some(100.0),
            rate: Some(300.0),
            kind: Some("dc"),
            energy: Some((130.0, 1.0)),
            ..base
        },
    )
    .await;

    for query in [
        range(0, 30 * DAY),
        "lifetime=true".to_string(),
        range(DAY, DAY),
    ] {
        let body = app.ok(&details(vehicle, &query), &token).await;
        let card = app
            .ok(
                &format!("/v1/charging/summary?vehicle_id={vehicle}&{query}"),
                &token,
            )
            .await;
        assert_eq!(
            body["max_charge_limit"]["limit_pct"],
            card["max_charge_limit_pct"]
        );
        assert_eq!(
            body["max_charge_rate"]["rate_kw"],
            card["max_charge_rate_kw"]
        );
        assert_eq!(
            body["charge_efficiency"]["efficiency_pct"],
            card["charging_efficiency_pct"]
        );
        assert_eq!(body["sessions"]["session_count"], card["session_count"]);
        assert_eq!(
            body["sessions"]["total_energy_kwh"],
            card["total_energy_kwh"]
        );
        close(
            &body["sessions"]["average_kwh"],
            card["total_energy_kwh"].as_f64().unwrap() / card["session_count"].as_f64().unwrap(),
        );
    }

    let body = app.ok(&details(vehicle, &range(0, 30 * DAY)), &token).await;
    let limit = &body["max_charge_limit"];
    close(&limit["limit_pct"], 85.0);
    assert_eq!(
        limit["session"],
        json!({"session_id": newest_at_limit, "started_at": at(2 * DAY),
               "ended_at": at(2 * DAY + HOUR), "location_name": "Home"})
    );
    let efficiency = &body["charge_efficiency"];
    close(&efficiency["delivered_kwh"], 52.5);
    close(&efficiency["into_battery_kwh"], 46.5);
    close(&efficiency["difference_kwh"], 6.0);
    assert_eq!(efficiency["session_count"], json!(2));
    let rate = &body["max_charge_rate"];
    assert_eq!(rate["current_type"], "dc");
    assert_eq!(rate["session"]["session_id"], json!(fastest));
    assert_eq!(rate["session"]["location_name"], "Electrify America");
    let sessions = &body["sessions"];
    assert_eq!(
        (
            &sessions["session_count"],
            &sessions["energy_session_count"],
            &sessions["empty_session_count"]
        ),
        (&json!(4), &json!(4), &json!(1))
    );
    close(&sessions["average_kwh"], 115.7 / 4.0);
    assert_eq!(
        sessions["smallest"]["session"]["session_id"],
        json!(smallest)
    );
    close(&sessions["smallest"]["energy_kwh"], 1.2);
    assert_eq!(sessions["largest"]["session"]["session_id"], json!(fastest));
    close(&sessions["largest"]["energy_kwh"], 62.0);

    // More in the battery than delivered is inconsistent: the card is empty
    // and so is this.
    let (_, odd, odd_token) = app.owner().await;
    app.charge(
        odd,
        DAY,
        Charge {
            energy: Some((10.0, 12.0)),
            ..base
        },
    )
    .await;
    let body = app.ok(&details(odd, &range(0, 30 * DAY)), &odd_token).await;
    assert_eq!(body["charge_efficiency"], Value::Null);
    assert_eq!(body["max_charge_rate"], Value::Null);
}

#[tokio::test]
async fn a_local_day_is_cut_at_its_own_midnights() {
    let app = TestApp::new().await;
    let (_, vehicle, token) = app.owner().await;
    // June 1 in Los Angeles runs from 07:00 UTC on June 1 to 07:00 on June 2.
    let query = "from=2026-06-01T00:00:00-07:00&to=2026-06-01T23:59:59.999-07:00";
    let charge = |limit: f64| Charge {
        kwh: Some(limit),
        limit: Some(limit),
        ..Charge::default()
    };
    for (minutes, value) in [
        (7 * HOUR - 1, 1.0),
        (7 * HOUR, 50.0),
        (DAY + 7 * HOUR - 1, 60.0),
        (DAY + 7 * HOUR, 99.0),
    ] {
        app.trip(vehicle, minutes, Some("sport"), value, value)
            .await;
        app.reading(vehicle, minutes * 60, Some(value / 2.0), Some(value))
            .await;
        app.charge(vehicle, minutes, charge(value)).await;
        app.version(vehicle, &format!("v{value}"), minutes, Some(minutes + 1))
            .await;
    }
    let body = app.ok(&overview(vehicle, query), &token).await;
    close(&body["drive_modes"][0]["distance_miles"], 110.0);
    close(&body["speed"]["top_mph"], 60.0);
    assert_eq!(
        body["altitude"],
        json!({"lowest_m": 50.0, "highest_m": 60.0})
    );
    close(&body["cabin"]["average_c"], 27.5);
    assert_eq!(body["software"]["others"].as_array().unwrap().len(), 2);

    let body = app.ok(&details(vehicle, query), &token).await;
    assert_eq!(body["sessions"]["session_count"], json!(2));
    close(&body["max_charge_limit"]["limit_pct"], 60.0);
    close(&body["sessions"]["smallest"]["energy_kwh"], 50.0);
}

#[tokio::test]
async fn imported_history_counts_where_it_has_readings() {
    let app = TestApp::new().await;
    let (_, vehicle, token) = app.owner().await;
    let import: Uuid = sqlx::query_scalar(
        "INSERT INTO riviamigo.history_imports
             (vehicle_id, source, source_label, mode, metrics, status, range_start, range_end)
         VALUES ($1, 'file', 'test.csv', 'before_native', ARRAY['cabin_temp_c'], 'completed', $2, $3)
         RETURNING id",
    )
    .bind(vehicle)
    .bind(at(0))
    .bind(at(DAY))
    .fetch_one(&app.pool)
    .await
    .unwrap();
    // Hourly means, as Home Assistant's statistics give.
    for (hour, cabin) in [(0, 10.0), (1, 20.0), (2, 30.0)] {
        app.imported_reading(
            vehicle,
            hour * 3600,
            Some(cabin),
            Some(100.0 + cabin),
            Some(import),
        )
        .await;
    }
    let body = app.ok(&overview(vehicle, &range(0, DAY)), &token).await;
    close(&body["cabin"]["average_c"], 20.0);
    assert_eq!(body["cabin"]["covered_minutes"], json!(15));
    assert_eq!(
        body["altitude"],
        json!({"lowest_m": 110.0, "highest_m": 130.0})
    );
    // Imports make no trips.
    assert_eq!(body["drive_modes"], json!([]));
    assert_eq!(body["speed"], Value::Null);
}

#[tokio::test]
async fn only_members_read_a_vehicle() {
    let app = TestApp::new().await;
    let (owner_id, vehicle, owner) = app.owner().await;
    let (viewer_id, other, viewer) = app.owner().await;
    let key = |vehicle_id: Uuid| {
        let pool = app.pool.clone();
        async move {
            let secret = format!("rmigo_{}", Uuid::new_v4().simple());
            sqlx::query(
                "INSERT INTO riviamigo.api_keys (user_id, vehicle_id, key_hash, name, access_level)
                 VALUES ($1, $2, $3, 'test', 'read')",
            )
            .bind(owner_id)
            .bind(vehicle_id)
            .bind(hash_api_key(&secret))
            .execute(&pool)
            .await
            .expect("insert api key");
            secret
        }
    };
    let own_key = key(vehicle).await;
    // Scoped to a vehicle its owner is not a member of.
    let foreign_key = key(other).await;

    for path in [
        overview(vehicle, &range(0, DAY)),
        details(vehicle, &range(0, DAY)),
        cost_per_mile(vehicle, &range(0, DAY)),
    ] {
        assert_eq!(app.get(&path, None).await.0, StatusCode::UNAUTHORIZED);
        for token in [&owner, &own_key] {
            assert_eq!(
                app.get(&path, Some(token)).await.0,
                StatusCode::OK,
                "{path}"
            );
        }
        for token in [&viewer, &foreign_key] {
            assert_eq!(
                app.get(&path, Some(token)).await.0,
                StatusCode::FORBIDDEN,
                "{path}"
            );
        }
    }
    for path in [
        overview(other, &range(0, DAY)),
        details(other, &range(0, DAY)),
        cost_per_mile(other, &range(0, DAY)),
    ] {
        for token in [&owner, &own_key, &foreign_key] {
            assert_eq!(
                app.get(&path, Some(token)).await.0,
                StatusCode::FORBIDDEN,
                "{path}"
            );
        }
    }

    sqlx::query(
        "INSERT INTO riviamigo.vehicle_memberships (vehicle_id, user_id, role, is_default)
         VALUES ($1, $2, 'viewer', FALSE)",
    )
    .bind(vehicle)
    .bind(viewer_id)
    .execute(&app.pool)
    .await
    .unwrap();
    for path in [
        overview(vehicle, &range(0, DAY)),
        details(vehicle, &range(0, DAY)),
        cost_per_mile(vehicle, &range(0, DAY)),
    ] {
        assert_eq!(
            app.get(&path, Some(&viewer)).await.0,
            StatusCode::OK,
            "{path}"
        );
    }
}

fn near(actual: Option<f64>, expected: f64) {
    let actual = actual.expect("a value");
    assert!(
        (actual - expected).abs() < 1e-6,
        "{actual} is not {expected}"
    );
}

fn raw() -> Value {
    json!({ "density": "full" })
}

fn daily() -> Value {
    json!({ "bucket": "day" })
}

#[tokio::test]
async fn gross_consumption_is_net_plus_regen_over_the_same_trips() {
    let app = TestApp::new().await;
    let (user, vehicle, token) = app.owner().await;
    let drive = |miles, net| Drive {
        miles,
        minutes: 30,
        net: Some(net),
        ..Default::default()
    };

    // A short trip has an efficiency but no energy of its own.
    let short = app.drive(vehicle, DAY, drive(2.0, 900.0)).await;
    let long = Drive {
        energy: Some(12_345.0),
        ..drive(38.0, 400.0)
    };
    let long = app.drive(vehicle, DAY + 2 * HOUR, long).await;
    // Neither counts in net: no estimate, and no distance.
    let no_estimate = Drive {
        net: None,
        regen: Some(9_000.0),
        ..drive(50.0, 0.0)
    };
    app.drive(vehicle, 2 * DAY, no_estimate).await;
    app.drive(
        vehicle,
        2 * DAY + HOUR,
        Drive {
            regen: Some(9_000.0),
            ..drive(0.0, 500.0)
        },
    )
    .await;
    let towing = Drive {
        trailer: Some(true),
        regen: Some(1_000.0),
        ..drive(10.0, 1000.0)
    };
    let towing = app.drive(vehicle, 3 * DAY, towing).await;
    let plain = app.tag(user, vehicle, "plain", &[short, long]).await;
    let all = app.tag(user, vehicle, "all", &[short, long, towing]).await;

    let net = (2.0 * 900.0 + 38.0 * 400.0) / 40.0;
    let summary = app
        .ok(
            &format!(
                "/v1/efficiency/summary?vehicle_id={vehicle}&{}",
                range(0, 30 * DAY)
            ),
            &token,
        )
        .await;
    close(&summary["avg_wh_per_mi"], net);

    // Net has a figure, and without regen gross has neither figure nor points.
    for tag in [None, Some(plain)] {
        for density in [raw(), daily()] {
            let (value, points) = app
                .metric(&token, vehicle, "avg_efficiency", density.clone(), tag)
                .await;
            near(value, net);
            assert!(!points.is_empty());
            assert_eq!(
                app.metric(&token, vehicle, "avg_gross_efficiency", density, tag)
                    .await,
                (None, vec![])
            );
        }
    }

    // One reading is enough. The short trip still counts, with nothing added.
    sqlx::query("UPDATE riviamigo.trips SET regen_wh = 1200 WHERE id = $1")
        .bind(long)
        .execute(&app.pool)
        .await
        .unwrap();
    let long_gross = 400.0 + 1200.0 / 38.0;
    for tag in [None, Some(plain)] {
        let (value, points) = app
            .metric(&token, vehicle, "avg_gross_efficiency", raw(), tag)
            .await;
        near(value, net + 1200.0 / 40.0);
        assert_eq!(points.len(), 1, "the short trip reported no regen");
        assert_eq!(points[0].0, 26);
        near(Some(points[0].1), long_gross);
        let (_, days) = app
            .metric(&token, vehicle, "avg_gross_efficiency", daily(), tag)
            .await;
        assert_eq!(days.len(), 1);
        near(Some(days[0].1), net + 1200.0 / 40.0);
    }

    // The Efficiency page asks for all its cards at once, tag filter or not.
    for tag in [None, Some(plain)] {
        for density in [raw(), daily()] {
            let mut body = json!({
                "vehicle_id": vehicle, "from": at(0), "to": at(30 * DAY), "tag_ids": tag,
                "metrics": [
                    { "metric": "trip_miles" }, { "metric": "avg_efficiency" },
                    { "metric": "avg_gross_efficiency" }, { "metric": "avg_trip_speed_mph" },
                ],
            });
            for (key, value) in density.as_object().unwrap() {
                body[key] = value.clone();
            }
            let body = app.batch(&token, &body).await;
            let series = body["series"].as_array().unwrap();
            assert_eq!(series.len(), 4);
            assert!(series
                .iter()
                .all(|entry| !entry["points"].as_array().unwrap().is_empty()));
        }
    }

    // A tag filter keeps the trailer trip, in net and gross alike.
    let net = (2.0 * 900.0 + 38.0 * 400.0 + 10.0 * 1000.0) / 50.0;
    let (value, _) = app
        .metric(&token, vehicle, "avg_efficiency", raw(), Some(all))
        .await;
    near(value, net);
    let (value, points) = app
        .metric(&token, vehicle, "avg_gross_efficiency", raw(), Some(all))
        .await;
    near(value, net + 2200.0 / 50.0);
    assert_eq!(points.len(), 2);
}

#[tokio::test]
async fn average_trip_speed_matches_the_overview_popup() {
    let app = TestApp::new().await;
    let (user, vehicle, token) = app.owner().await;
    let metric = "avg_trip_speed_mph";
    assert_eq!(
        app.metric(&token, vehicle, metric, raw(), None).await,
        (None, vec![])
    );

    let drive = |miles, minutes| Drive {
        miles,
        minutes,
        ..Default::default()
    };
    // An errand at 10 mph and a highway drive at 60: time counts, not trips.
    let errand = app.drive(vehicle, DAY, drive(1.0, 6)).await;
    app.drive(vehicle, DAY + 2 * HOUR, drive(120.0, 120)).await;
    let towing = Drive {
        trailer: Some(true),
        ..drive(40.0, 60)
    };
    app.drive(vehicle, 2 * DAY, towing).await;
    let untimed = Drive {
        untimed: true,
        ..drive(15.0, 30)
    };
    app.drive(vehicle, 3 * DAY, untimed).await;
    // No distance, and outside the range.
    app.drive(vehicle, 4 * DAY, drive(0.0, 300)).await;
    app.drive(vehicle, 40 * DAY, drive(500.0, 60)).await;

    let expected = 176.0 / 3.6;
    let popup = app
        .ok(&overview(vehicle, &range(0, 30 * DAY)), &token)
        .await;
    close(&popup["speed"]["average_mph"], expected);

    let (value, points) = app.metric(&token, vehicle, metric, raw(), None).await;
    near(value, expected);
    let hours: Vec<_> = points.iter().map(|(hour, _)| *hour).collect();
    assert_eq!(hours, [24, 26, 48, 72]);
    for ((_, speed), expected) in points.iter().zip([10.0, 60.0, 40.0, 30.0]) {
        near(Some(*speed), expected);
    }
    let (value, days) = app.metric(&token, vehicle, metric, daily(), None).await;
    near(value, expected);
    assert_eq!(days.len(), 3);
    near(Some(days[0].1), 121.0 / 2.1);

    let tag = app.tag(user, vehicle, "errands", &[errand]).await;
    for density in [raw(), daily()] {
        let (value, points) = app
            .metric(&token, vehicle, metric, density, Some(tag))
            .await;
        near(value, 10.0);
        assert_eq!(points.len(), 1);
        near(Some(points[0].1), 10.0);
    }
    let unused = app.tag(user, vehicle, "unused", &[]).await;
    assert_eq!(
        app.metric(&token, vehicle, metric, raw(), Some(unused))
            .await,
        (None, vec![])
    );

    let catalog = app.ok("/v1/metrics/catalog", &token).await;
    let entry = catalog["metrics"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["id"] == metric)
        .expect("catalog entry");
    assert_eq!(entry["unit"], "mph");
}

/// A range holding only sessions that added nothing has no charges, and still
/// shows what they cost (issue #351).
#[tokio::test]
async fn sessions_that_added_nothing_keep_their_cost() {
    let app = TestApp::new().await;
    let (_, vehicle, token) = app.owner().await;
    for start in [0, DAY] {
        app.charge(vehicle, start, Charge::default()).await;
    }
    let query = format!("vehicle_id={vehicle}&{}", range(0, 30 * DAY));
    let summary = format!("/v1/charging/summary?{query}");

    let body = app.ok(&summary, &token).await;
    assert_eq!(body["session_count"], 0, "{body}");
    assert_eq!(body["total_cost_usd"], Value::Null, "{body}");

    sqlx::query("UPDATE riviamigo.charge_sessions SET cost_usd = 1.25 WHERE vehicle_id = $1")
        .bind(vehicle)
        .execute(&app.pool)
        .await
        .expect("price the sessions");
    let body = app.ok(&summary, &token).await;
    assert_eq!(body["session_count"], 0, "{body}");
    assert_eq!(body["known_cost_session_count"], 0, "{body}");
    close(&body["total_cost_usd"], 2.5);

    let body = app.ok(&details(vehicle, &range(0, 30 * DAY)), &token).await;
    let sizes = &body["sessions"];
    assert_eq!(sizes["session_count"], 0, "{body}");
    assert_eq!(sizes["empty_session_count"], 2, "{body}");
    assert_eq!(sizes["average_kwh"], Value::Null, "{body}");
    assert_eq!(sizes["smallest"], Value::Null, "{body}");
    assert_eq!(sizes["largest"], Value::Null, "{body}");
}

/// Battery and Charging count the same sessions: those that added more than
/// 0.01 kWh. Money, energy and the sessions table keep all of them.
#[tokio::test]
async fn a_session_that_added_nothing_is_not_counted() {
    let app = TestApp::new().await;
    let (_, vehicle, token) = app.owner().await;
    let base = Charge {
        vendor: Some("Example Network"),
        ..Charge::default()
    };
    for index in 0..10 {
        let id = app
            .charge(
                vehicle,
                index * DAY,
                Charge {
                    kwh: Some(20.0),
                    ..base
                },
            )
            .await;
        // One real session is known only from the battery level.
        if index == 0 {
            sqlx::query(
                "UPDATE riviamigo.charge_sessions SET kwh_added = NULL, energy_added_wh = 20000
                 WHERE id = $1",
            )
            .bind(id)
            .execute(&app.pool)
            .await
            .expect("estimate");
        }
    }
    let empty = app
        .charge(
            vehicle,
            10 * DAY,
            Charge {
                kwh: Some(0.0),
                ..base
            },
        )
        .await;
    sqlx::query(
        "UPDATE riviamigo.charge_sessions SET cost_usd = 3.5, is_free_session = TRUE,
             delivered_energy_kwh = 0, energy_into_battery_kwh = 0 WHERE id = $1",
    )
    .bind(empty)
    .execute(&app.pool)
    .await
    .expect("price the empty session");

    let window = range(0, 30 * DAY);
    let query = format!("vehicle_id={vehicle}&{window}");
    let health = format!("/v1/battery/health?vehicle_id={vehicle}");
    let summary = format!("/v1/charging/summary?{query}");

    assert_eq!(app.ok(&health, &token).await["charge_count"], 10);
    let body = app.ok(&summary, &token).await;
    assert_eq!(body["session_count"], 10, "{body}");
    assert_eq!(body["typed_session_count"], 0, "{body}");
    assert_eq!(body["known_cost_session_count"], 0, "{body}");
    assert_eq!(body["unknown_cost_session_count"], 10, "{body}");
    assert_eq!(body["free_session_count"], 0, "{body}");
    assert_eq!(body["delivered_session_count"], 0, "{body}");
    assert_eq!(body["into_battery_session_count"], 0, "{body}");
    close(&body["total_cost_usd"], 3.5);
    close(&body["total_energy_kwh"], 200.0);
    assert_eq!(body["network_breakdown"][0]["session_count"], 10, "{body}");
    assert_eq!(body["network_breakdown"][0]["free_sessions"], 0, "{body}");
    close(&body["network_breakdown"][0]["cost_usd"], 3.5);
    let weekly = body["weekly"].as_array().expect("weekly");
    let counted: i64 = weekly
        .iter()
        .map(|week| week["sessions"].as_i64().expect("count"))
        .sum();
    assert_eq!(counted, 10, "{body}");

    let body = app.ok(&details(vehicle, &window), &token).await;
    let sizes = &body["sessions"];
    assert_eq!(sizes["session_count"], 10, "{body}");
    assert_eq!(sizes["energy_session_count"], 10, "{body}");
    assert_eq!(sizes["empty_session_count"], 1, "{body}");
    close(&sizes["average_kwh"], 20.0);
    close(&sizes["smallest"]["energy_kwh"], 20.0);

    let series = app
        .ok(&format!("/v1/charging/chart-series?{query}"), &token)
        .await;
    let days = series["daily"].as_array().expect("daily");
    let counted: i64 = days
        .iter()
        .map(|day| day["session_count"].as_i64().expect("count"))
        .sum();
    assert_eq!((days.len(), counted), (11, 10), "{series}");
    let sessions = series["daily_sessions"].as_array().expect("sessions");
    assert_eq!(sessions.len(), 11);
    assert_eq!(sessions[10]["counts_as_charge"], false, "{series}");

    let (count, points) = app
        .metric(&token, vehicle, "charging_sessions", json!({}), None)
        .await;
    assert_eq!((count, points.len()), (Some(10.0), 10));
    let (average, points) = app
        .metric(&token, vehicle, "avg_session_energy", json!({}), None)
        .await;
    assert_eq!((average, points.len()), (Some(20.0), 10));
    for metric in ["charging_sessions", "avg_session_energy"] {
        let (_, points) = app
            .metric(&token, vehicle, metric, json!({ "bucket": "raw" }), None)
            .await;
        assert_eq!(points.len(), 10, "{metric}");
    }

    // The sessions table keeps the empty one.
    let table = app
        .ok(&format!("/v1/charging/sessions?{query}"), &token)
        .await;
    assert_eq!(table["total"], 11);

    // Just over 0.01 kWh counts; exactly 0.01 does not.
    for (start, kwh, expected) in [(11 * DAY, 0.01, 10), (12 * DAY, 0.011, 11)] {
        app.charge(
            vehicle,
            start,
            Charge {
                kwh: Some(kwh),
                ..base
            },
        )
        .await;
        assert_eq!(app.ok(&summary, &token).await["session_count"], expected);
        assert_eq!(app.ok(&health, &token).await["charge_count"], expected);
    }
}
