//! The work an upgrade runs on every install's charging history at first
//! start: trimming finished sessions to active charging, repricing network
//! sessions from their Rivian-billed totals, and the readings the session chart
//! plots, plus the charging SQL that release changed: the currency kept with a
//! Rivian-billed cost and Ownership's fast-charging share. The pure rules have
//! unit tests; this runs their SQL against the migrated schema. Needs the local
//! TimescaleDB.

use chrono::{DateTime, Duration, Utc};
use riviamigo_api::services::{
    charge_curve::{load_charge_readings, PowerReadingSource, MAX_READINGS},
    charge_window::trim_vehicle_sessions,
    cost::{recompute_charge_session_cost, reprice_unapplied_paid_totals},
    ownership::load_usage,
};
use sqlx::{postgres::PgPoolOptions, Executor, PgPool};
use uuid::Uuid;

async fn test_pool() -> PgPool {
    let base_db_url = std::env::var("DATABASE_URL")
        .unwrap_or_else(|_| "postgresql://riviamigo:devpassword@127.0.0.1:5432/riviamigo".into());
    let (prefix, _) = base_db_url
        .rsplit_once('/')
        .expect("database url with db name");
    let db_name = format!("riviamigo_test_{}", Uuid::new_v4().simple());

    let admin = PgPoolOptions::new()
        .max_connections(1)
        .connect(&format!("{prefix}/postgres"))
        .await
        .expect("admin db connect");
    admin
        .execute(sqlx::AssertSqlSafe(format!(
            "CREATE DATABASE \"{db_name}\""
        )))
        .await
        .expect("create test database");

    let pool = PgPoolOptions::new()
        .max_connections(2)
        .connect(&format!("{prefix}/{db_name}"))
        .await
        .expect("db connect");
    sqlx::migrate!("./migrations")
        .run(&pool)
        .await
        .expect("migrate schema");
    pool
}

fn at(minutes: i64) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339("2026-11-20T08:00:00Z")
        .unwrap()
        .with_timezone(&Utc)
        + Duration::minutes(minutes)
}

async fn insert_vehicle(pool: &PgPool) -> Uuid {
    let user_id: Uuid =
        sqlx::query_scalar("INSERT INTO riviamigo.users (email) VALUES ($1) RETURNING id")
            .bind(format!("{}@example.test", Uuid::new_v4().simple()))
            .fetch_one(pool)
            .await
            .expect("insert user");
    let vehicle_id: Uuid = sqlx::query_scalar(
        "INSERT INTO riviamigo.vehicles (user_id, rivian_vehicle_id, model, name, battery_capacity_wh)
         VALUES ($1, $2, 'R1T', 'Test truck', 135000)
         RETURNING id",
    )
    .bind(user_id)
    .bind(Uuid::new_v4().to_string())
    .fetch_one(pool)
    .await
    .expect("insert vehicle");
    sqlx::query(
        "INSERT INTO riviamigo.vehicle_memberships (vehicle_id, user_id, role, is_default)
         VALUES ($1, $2, 'owner', TRUE)",
    )
    .bind(vehicle_id)
    .bind(user_id)
    .execute(pool)
    .await
    .expect("insert vehicle membership");
    vehicle_id
}

/// A finished telemetry session as the detector records it: from the first to
/// the last charging status, four hours, 24 kWh, typed as AC.
async fn insert_ac_session(pool: &PgPool, vehicle_id: Uuid, offset_minutes: i64) -> Uuid {
    sqlx::query_scalar(
        r#"INSERT INTO riviamigo.charge_sessions
           (vehicle_id, started_at, ended_at, source, kwh_added, energy_added_wh,
            duration_minutes, avg_charge_rate_kw, charger_type)
           VALUES ($1, $2, $3, 'telemetry', 24.0, 24000, 240, 6.0, 'ac')
           RETURNING id"#,
    )
    .bind(vehicle_id)
    .bind(at(offset_minutes))
    .bind(at(offset_minutes + 240))
    .fetch_one(pool)
    .await
    .expect("insert charge session")
}

async fn insert_power(pool: &PgPool, vehicle_id: Uuid, readings: &[(i64, f64)]) {
    for (minutes, kw) in readings {
        sqlx::query(
            "INSERT INTO timeseries.parallax_charge_power_samples (vehicle_id, source_at, power_kw)
             VALUES ($1, $2, $3)",
        )
        .bind(vehicle_id)
        .bind(at(*minutes))
        .bind(*kw)
        .execute(pool)
        .await
        .expect("insert power sample");
    }
}

async fn insert_battery(pool: &PgPool, vehicle_id: Uuid, readings: &[(i64, f64)]) {
    for (minutes, level) in readings {
        sqlx::query(
            "INSERT INTO timeseries.telemetry (ts, vehicle_id, battery_level) VALUES ($1, $2, $3)",
        )
        .bind(at(*minutes))
        .bind(vehicle_id)
        .bind(*level)
        .execute(pool)
        .await
        .expect("insert telemetry");
    }
}

#[derive(Debug, sqlx::FromRow)]
struct SessionWindow {
    started_at: DateTime<Utc>,
    ended_at: Option<DateTime<Utc>>,
    detected_started_at: Option<DateTime<Utc>>,
    detected_ended_at: Option<DateTime<Utc>>,
    charging_window_checked_at: Option<DateTime<Utc>>,
    duration_minutes: Option<i32>,
    avg_charge_rate_kw: Option<f64>,
    charger_type: Option<String>,
    cost_method: Option<String>,
}

async fn session_window(pool: &PgPool, id: Uuid) -> SessionWindow {
    sqlx::query_as(
        r#"SELECT started_at, ended_at, detected_started_at, detected_ended_at,
                  charging_window_checked_at, duration_minutes, avg_charge_rate_kw,
                  charger_type, cost_method
           FROM riviamigo.charge_sessions WHERE id = $1"#,
    )
    .bind(id)
    .fetch_one(pool)
    .await
    .expect("session window")
}

#[tokio::test]
async fn startup_check_trims_only_confirmed_stops_and_is_stable() {
    let pool = test_pool().await;
    let vehicle_id = insert_vehicle(&pool).await;

    // Charged at 12 kW for two hours, then stopped at the charge limit and
    // stayed plugged in: the power fell to zero and the battery held.
    let limit_stop = insert_ac_session(&pool, vehicle_id, 0).await;
    insert_power(
        &pool,
        vehicle_id,
        &[
            (0, 0.0),
            (1, 12.0),
            (30, 12.0),
            (60, 12.0),
            (90, 12.0),
            (120, 12.0),
            (121, 0.0),
        ],
    )
    .await;
    insert_battery(
        &pool,
        vehicle_id,
        &[
            (0, 50.0),
            (30, 52.7),
            (60, 55.3),
            (90, 58.0),
            (119, 60.6),
            (150, 60.6),
            (200, 60.6),
        ],
    )
    .await;

    // A day later the readings simply stop two hours into the charge, so
    // nothing shows charging stopped and the end must stay.
    let day = 24 * 60;
    let readings_stop = insert_ac_session(&pool, vehicle_id, day).await;
    insert_power(
        &pool,
        vehicle_id,
        &[
            (day, 0.0),
            (day + 1, 12.0),
            (day + 60, 12.0),
            (day + 120, 12.0),
        ],
    )
    .await;

    let summary = trim_vehicle_sessions(&pool, Some(vehicle_id), true, Some(50))
        .await
        .expect("startup check");
    assert_eq!(
        (summary.checked, summary.trimmed, summary.failed),
        (2, 1, 0),
        "{summary:?}"
    );

    let trimmed = session_window(&pool, limit_stop).await;
    assert_eq!(trimmed.started_at, at(0), "a one-minute handshake is kept");
    assert_eq!(trimmed.ended_at, Some(at(120)));
    assert_eq!(trimmed.detected_started_at, Some(at(0)));
    assert_eq!(trimmed.detected_ended_at, Some(at(240)));
    assert!(trimmed.charging_window_checked_at.is_some());
    assert_eq!(trimmed.duration_minutes, Some(120));
    let rate = trimmed.avg_charge_rate_kw.expect("average rate");
    assert!((rate - 12.0).abs() < 1e-9, "average rate {rate}");
    assert_eq!(
        trimmed.charger_type.as_deref(),
        Some("ac_l2"),
        "the trimmed average proves a Level 2 charger"
    );
    assert!(
        trimmed.cost_method.is_some(),
        "a trimmed session is repriced"
    );

    let kept = session_window(&pool, readings_stop).await;
    assert_eq!(kept.started_at, at(day));
    assert_eq!(kept.ended_at, Some(at(day + 240)));
    assert_eq!(kept.detected_started_at, None);
    assert_eq!(kept.detected_ended_at, None);
    assert!(kept.charging_window_checked_at.is_some());
    assert_eq!(kept.charger_type.as_deref(), Some("ac"));

    // The next start finds nothing left to check, and checking everything
    // again from the recorded windows moves nothing further.
    let again = trim_vehicle_sessions(&pool, Some(vehicle_id), true, Some(50))
        .await
        .expect("second startup check");
    assert_eq!((again.checked, again.trimmed, again.failed), (0, 0, 0));
    let rerun = trim_vehicle_sessions(&pool, Some(vehicle_id), false, None)
        .await
        .expect("manual job");
    assert_eq!((rerun.checked, rerun.trimmed, rerun.failed), (2, 0, 0));
    let after = session_window(&pool, limit_stop).await;
    assert_eq!(
        (after.started_at, after.ended_at),
        (trimmed.started_at, trimmed.ended_at)
    );

    let readings = load_charge_readings(&pool, vehicle_id, limit_stop, at(0), Some(at(120)))
        .await
        .expect("session readings");
    assert_eq!(
        readings.power_source,
        Some(PowerReadingSource::ParallaxPower)
    );
    assert!(readings.power.iter().any(|point| point.kw == 12.0));
    assert!(!readings.battery.is_empty());
    assert!(!readings.thinned);
}

#[tokio::test]
async fn network_sessions_are_repriced_once_and_user_prices_are_kept() {
    let pool = test_pool().await;
    let vehicle_id = insert_vehicle(&pool).await;

    let insert = |start: i64, mode: &'static str, user_cost: Option<f64>, method: &'static str| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, Uuid>(
                r#"INSERT INTO riviamigo.charge_sessions
                   (vehicle_id, started_at, ended_at, source, kwh_added, energy_added_wh,
                    duration_minutes, network_vendor, is_rivian_network, rivian_paid_total,
                    cost_override_mode, cost_override_usd, cost_usd, cost_method)
                   VALUES ($1, $2, $3, 'rivian_api', 40.0, 40000, 30, 'ELECTRIFY_AMERICA',
                           TRUE, 18.5, $4, $5, COALESCE($5, 5.0), $6)
                   RETURNING id"#,
            )
            .bind(vehicle_id)
            .bind(at(start))
            .bind(at(start + 30))
            .bind(mode)
            .bind(user_cost)
            .bind(method)
            .fetch_one(&pool)
            .await
            .expect("insert network session")
        }
    };
    let profile_priced = insert(0, "automatic", None, "profile").await;
    let user_priced = insert(60, "manual", Some(7.0), "user_manual").await;

    assert_eq!(
        reprice_unapplied_paid_totals(&pool, vehicle_id)
            .await
            .expect("reprice"),
        1
    );
    let cost = |id: Uuid| {
        let pool = pool.clone();
        async move {
            sqlx::query_as::<_, (Option<f64>, Option<String>)>(
                "SELECT cost_usd, cost_method FROM riviamigo.charge_sessions WHERE id = $1",
            )
            .bind(id)
            .fetch_one(&pool)
            .await
            .expect("session cost")
        }
    };
    assert_eq!(
        cost(profile_priced).await,
        (Some(18.5), Some("rivian_paid_total".into()))
    );
    assert_eq!(
        cost(user_priced).await,
        (Some(7.0), Some("user_manual".into()))
    );

    assert_eq!(
        reprice_unapplied_paid_totals(&pool, vehicle_id)
            .await
            .expect("second reprice"),
        0,
        "repricing runs once per session"
    );
}

#[tokio::test]
async fn a_long_series_is_thinned_in_the_database() {
    let pool = test_pool().await;
    let vehicle_id = insert_vehicle(&pool).await;
    let session_id = insert_ac_session(&pool, vehicle_id, 0).await;
    // One power sample a second for 200 minutes: 12,001 readings.
    sqlx::query(
        "INSERT INTO timeseries.parallax_charge_power_samples (vehicle_id, source_at, power_kw)
         SELECT $1, $2 + make_interval(secs => second), 7.0 + (second % 10)
         FROM generate_series(0, 12000) AS second",
    )
    .bind(vehicle_id)
    .bind(at(0))
    .execute(&pool)
    .await
    .expect("insert power samples");

    let readings = load_charge_readings(&pool, vehicle_id, session_id, at(0), Some(at(200)))
        .await
        .expect("session readings");
    assert_eq!(
        readings.power_source,
        Some(PowerReadingSource::ParallaxPower)
    );
    assert!(readings.thinned);
    assert_eq!(readings.power.len(), MAX_READINGS);
    assert_eq!(readings.power.first().map(|point| point.ts), Some(at(0)));
    assert_eq!(readings.power.last().map(|point| point.ts), Some(at(200)));
    assert!(readings
        .power
        .windows(2)
        .all(|pair| pair[0].ts < pair[1].ts));
}

#[tokio::test]
async fn a_rivian_billed_cost_keeps_its_currency() {
    let pool = test_pool().await;
    let vehicle_id = insert_vehicle(&pool).await;
    let session_id: Uuid = sqlx::query_scalar(
        r#"INSERT INTO riviamigo.charge_sessions
           (vehicle_id, started_at, ended_at, source, kwh_added, energy_added_wh,
            duration_minutes, network_vendor, is_rivian_network, rivian_paid_total, currency_code)
           VALUES ($1, $2, $3, 'rivian_api', 40.0, 40000, 30, 'ELECTRIFY_CANADA', TRUE, 18.5, 'CAD')
           RETURNING id"#,
    )
    .bind(vehicle_id)
    .bind(at(0))
    .bind(at(30))
    .fetch_one(&pool)
    .await
    .expect("insert network session");

    recompute_charge_session_cost(&pool, session_id)
        .await
        .expect("price session");
    let (cost, method, currency): (Option<f64>, Option<String>, Option<String>) = sqlx::query_as(
        "SELECT a.cost_usd, a.cost_method, a.currency_code
           FROM riviamigo.charge_session_user_annotations a
          WHERE a.charge_session_id = $1",
    )
    .bind(session_id)
    .fetch_one(&pool)
    .await
    .expect("cost annotation");
    assert_eq!(cost, Some(18.5));
    assert_eq!(method.as_deref(), Some("rivian_paid_total"));
    assert_eq!(currency.as_deref(), Some("CAD"));
}

#[tokio::test]
async fn ownership_counts_only_dc_charging_as_fast() {
    let pool = test_pool().await;
    let vehicle_id = insert_vehicle(&pool).await;
    // (start, vendor, charger type, cost method, kWh)
    let sessions = [
        // Rivian bills its Level 2 Waypoints chargers too.
        (0, Some("Rivian Waypoints"), None, "rivian_paid_total", 10.0),
        (
            60,
            Some("Rivian Adventure Network"),
            None,
            "rivian_paid_total",
            40.0,
        ),
        // A billed session the tracker typed as Level 2 stays Level 2.
        (120, Some("Tesla"), Some("ac_l2"), "rivian_paid_total", 5.0),
        (180, None, Some("dc"), "profile", 30.0),
    ];
    for (start, vendor, charger_type, method, kwh) in sessions {
        sqlx::query(
            r#"INSERT INTO riviamigo.charge_sessions
               (vehicle_id, started_at, ended_at, source, kwh_added, energy_added_wh,
                duration_minutes, network_vendor, charger_type, cost_method, cost_usd)
               VALUES ($1, $2, $3, 'rivian_api', $4, $4 * 1000, 30, $5, $6, $7, 1.0)"#,
        )
        .bind(vehicle_id)
        .bind(at(start))
        .bind(at(start + 30))
        .bind(kwh)
        .bind(vendor)
        .bind(charger_type)
        .bind(method)
        .execute(&pool)
        .await
        .expect("insert session");
    }

    let usage = load_usage(&pool, vehicle_id)
        .await
        .expect("ownership usage");
    let month = usage.months.first().expect("one month");
    assert!((month.charged_kwh - 85.0).abs() < 1e-9, "{month:?}");
    assert!((month.fast_kwh - 70.0).abs() < 1e-9, "{month:?}");
    assert!((month.fast_cost_usd - 2.0).abs() < 1e-9, "{month:?}");
}
