//! Migration 0060 lets the state timeline store Standby and leaves what is
//! already recorded alone. Needs the local TimescaleDB.

mod support;

use riviamigo_api::db::migrations::MIGRATOR;
use sqlx::{
    postgres::{PgConnectOptions, PgPoolOptions},
    PgPool,
};
use support::TestDatabase;
use uuid::Uuid;

const BEFORE: i64 = 59;
const STANDBY: i64 = 60;

type Period = (
    i64,
    String,
    chrono::DateTime<chrono::Utc>,
    Option<chrono::DateTime<chrono::Utc>>,
);

async fn connect(database: &TestDatabase) -> PgPool {
    PgPoolOptions::new()
        .max_connections(2)
        .connect(database.url())
        .await
        .expect("db connect")
}

/// Runs with `search_path` on `public`, where the migration ledger is. By
/// default the `riviamigo` role finds its own schema first once 0001 made it.
async fn migrate_to(database: &TestDatabase, version: i64) {
    let options: PgConnectOptions = database.url().parse().expect("database url");
    let pool = PgPoolOptions::new()
        .max_connections(1)
        .connect_with(options.options([("search_path", "public")]))
        .await
        .expect("db connect");
    MIGRATOR
        .run_to(version, &pool)
        .await
        .unwrap_or_else(|error| panic!("migrate to {version}: {error}"));
    pool.close().await;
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
         VALUES ($1, $2, 'R2', 'Test vehicle')
         RETURNING id",
    )
    .bind(user_id)
    .bind(Uuid::new_v4().to_string())
    .fetch_one(pool)
    .await
    .expect("insert vehicle")
}

/// Adds a period in the given hour; the open one when `open`.
async fn insert_period(
    pool: &PgPool,
    vehicle_id: Uuid,
    state: &str,
    hour: i32,
    open: bool,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO riviamigo.vehicle_state_periods (vehicle_id, state, started_at, ended_at)
         VALUES ($1, $2, '2026-01-01T00:00:00Z'::timestamptz + make_interval(hours => $3),
                 CASE WHEN $4 THEN NULL
                      ELSE '2026-01-01T00:00:00Z'::timestamptz + make_interval(hours => $3 + 1) END)",
    )
    .bind(vehicle_id)
    .bind(state)
    .bind(hour)
    .bind(open)
    .execute(pool)
    .await
    .map(|_| ())
}

fn is_state_check_violation(result: Result<(), sqlx::Error>) -> bool {
    result.is_err_and(|error| {
        error.as_database_error().is_some_and(|error| {
            error.is_check_violation()
                && error.constraint() == Some("vehicle_state_periods_state_check")
        })
    })
}

async fn periods(pool: &PgPool) -> Vec<Period> {
    sqlx::query_as(
        "SELECT id, state, started_at, ended_at FROM riviamigo.vehicle_state_periods ORDER BY id",
    )
    .fetch_all(pool)
    .await
    .expect("read periods")
}

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn standby_is_accepted_after_0060_and_recorded_periods_are_kept() {
    let database = TestDatabase::create("riviamigo_standby_migration_test").await;
    migrate_to(&database, BEFORE).await;
    let pool = connect(&database).await;

    let vehicle_id = insert_vehicle(&pool).await;
    for (hour, state) in [
        "drive", "charging", "ready", "sleep", "offline", "updating", "unknown",
    ]
    .into_iter()
    .enumerate()
    {
        insert_period(&pool, vehicle_id, state, hour as i32, false)
            .await
            .expect("existing state");
    }
    insert_period(&pool, vehicle_id, "unknown", 7, true)
        .await
        .expect("open unknown period");
    assert!(is_state_check_violation(
        insert_period(&pool, vehicle_id, "standby", 8, false).await
    ));
    let before = periods(&pool).await;
    assert_eq!(before.len(), 8);

    migrate_to(&database, STANDBY).await;
    assert_eq!(periods(&pool).await, before, "nothing is relabeled");

    insert_period(&pool, vehicle_id, "standby", 8, false)
        .await
        .expect("standby");
    for invalid in ["Standby", "parked", ""] {
        assert!(
            is_state_check_violation(insert_period(&pool, vehicle_id, invalid, 9, false).await),
            "{invalid:?} must be rejected"
        );
    }
    let validated: bool = sqlx::query_scalar(
        "SELECT convalidated FROM pg_constraint
         WHERE conrelid = 'riviamigo.vehicle_state_periods'::regclass
           AND conname = 'vehicle_state_periods_state_check'",
    )
    .fetch_one(&pool)
    .await
    .expect("constraint");
    assert!(validated);
}
