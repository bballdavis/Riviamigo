//! Migration 0051 clears Rivian's 6.38 bar (92.534 psi) "no reading"
//! placeholder from tire pressures stored before ingestion learned to drop it,
//! and leaves real readings alone. Needs the local TimescaleDB.

mod support;

use sqlx::{postgres::PgPoolOptions, PgPool};
use support::TestDatabase;
use uuid::Uuid;

const REPAIR_SQL: &str = include_str!("../migrations/0051_clear_tire_pressure_placeholder.sql");

async fn test_pool() -> (TestDatabase, PgPool) {
    let database = TestDatabase::create("riviamigo_tire_repair_test").await;
    let pool = PgPoolOptions::new()
        .max_connections(2)
        .connect(database.url())
        .await
        .expect("db connect");
    sqlx::migrate!("./migrations")
        .run(&pool)
        .await
        .expect("migrate schema");
    (database, pool)
}

async fn insert_vehicle(pool: &PgPool) -> Uuid {
    let user_id: Uuid =
        sqlx::query_scalar("INSERT INTO riviamigo.users (email) VALUES ($1) RETURNING id")
            .bind(format!("{}@example.test", Uuid::new_v4().simple()))
            .fetch_one(pool)
            .await
            .expect("insert user");
    sqlx::query_scalar(
        "INSERT INTO riviamigo.vehicles (user_id, rivian_vehicle_id, model, name)
         VALUES ($1, $2, 'R1T', 'Test truck')
         RETURNING id",
    )
    .bind(user_id)
    .bind(Uuid::new_v4().to_string())
    .fetch_one(pool)
    .await
    .expect("insert vehicle")
}

type Tires = (Option<f64>, Option<f64>, Option<f64>, Option<f64>);

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn the_placeholder_is_cleared_and_real_readings_kept() {
    let (_database, pool) = test_pool().await;
    let vehicle_id = insert_vehicle(&pool).await;

    // Placeholder as converted live (92.534) and as imported and rounded
    // (92.5, 93.0), beside real readings, including 50.8 and 80 psi.
    for (minute, tires) in [
        (0, (92.534, 92.534, 92.534, 92.534)),
        (1, (92.5, 48.0, 93.0, 47.5)),
        (2, (48.0, 47.5, 50.8, 80.0)),
    ] {
        sqlx::query(
            "INSERT INTO timeseries.telemetry
                 (ts, vehicle_id, tire_fl_psi, tire_fr_psi, tire_rl_psi, tire_rr_psi)
             VALUES (now() - make_interval(mins => $2), $1, $3, $4, $5, $6)",
        )
        .bind(vehicle_id)
        .bind(minute)
        .bind(tires.0)
        .bind(tires.1)
        .bind(tires.2)
        .bind(tires.3)
        .execute(&pool)
        .await
        .expect("insert telemetry");
    }
    sqlx::query(
        "INSERT INTO riviamigo.vehicle_latest_status
             (vehicle_id, ts, tire_fl_psi, tire_fr_psi, tire_rl_psi, tire_rr_psi)
         VALUES ($1, now(), 92.534, 47.0, 92.534, 46.5)",
    )
    .bind(vehicle_id)
    .execute(&pool)
    .await
    .expect("insert latest status");

    // The migration already ran on the empty schema; running its statements
    // again over the seeded rows is what an upgrade does to stored data.
    sqlx::raw_sql(REPAIR_SQL)
        .execute(&pool)
        .await
        .expect("repair");

    let history: Vec<Tires> = sqlx::query_as(
        "SELECT tire_fl_psi, tire_fr_psi, tire_rl_psi, tire_rr_psi
         FROM timeseries.telemetry WHERE vehicle_id = $1 ORDER BY ts DESC",
    )
    .bind(vehicle_id)
    .fetch_all(&pool)
    .await
    .expect("read telemetry");
    assert_eq!(
        history,
        vec![
            (None, None, None, None),
            (None, Some(48.0), None, Some(47.5)),
            (Some(48.0), Some(47.5), Some(50.8), Some(80.0)),
        ]
    );

    let latest: Tires = sqlx::query_as(
        "SELECT tire_fl_psi, tire_fr_psi, tire_rl_psi, tire_rr_psi
         FROM riviamigo.vehicle_latest_status WHERE vehicle_id = $1",
    )
    .bind(vehicle_id)
    .fetch_one(&pool)
    .await
    .expect("read latest status");
    assert_eq!(latest, (None, Some(47.0), None, Some(46.5)));

    pool.close().await;
}
