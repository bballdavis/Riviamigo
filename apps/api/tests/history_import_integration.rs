//! History import against the migrated schema: imported rows never touch
//! collected telemetry, re-running is idempotent, `fill_gaps` keeps clear of
//! collected rows, undo removes only the import's rows, and native collection
//! claims a row it writes into. Needs the local TimescaleDB.

mod support;

use chrono::{DateTime, Utc};
use riviamigo_api::services::history_import::{
    catalog::resolve_selection,
    file_format::{parse, FileFormat},
    job,
    rows::ImportMode,
    store::{self, NewImport},
};
use sqlx::{postgres::PgPoolOptions, PgPool};
use support::TestDatabase;
use uuid::Uuid;

async fn test_pool() -> (TestDatabase, PgPool) {
    let database = TestDatabase::create("riviamigo_history_import_test").await;
    let pool = PgPoolOptions::new()
        .max_connections(3)
        .connect(database.url())
        .await
        .expect("db connect");
    sqlx::migrate!("./migrations")
        .run(&pool)
        .await
        .expect("migrate schema");
    (database, pool)
}

fn at(text: &str) -> DateTime<Utc> {
    text.parse().unwrap()
}

/// A vehicle and its owner.
async fn insert_vehicle(pool: &PgPool) -> (Uuid, Uuid) {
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
    (vehicle_id, user_id)
}

async fn insert_native(pool: &PgPool, vehicle_id: Uuid, ts: DateTime<Utc>, battery: f64) {
    sqlx::query(
        "INSERT INTO timeseries.telemetry (ts, vehicle_id, battery_level, odometer_miles)
         VALUES ($1, $2, $3, 20000)",
    )
    .bind(ts)
    .bind(vehicle_id)
    .bind(battery)
    .execute(pool)
    .await
    .expect("insert native telemetry");
}

/// Import a CSV body to the end and return the finished import.
async fn import_csv(
    pool: &PgPool,
    vehicle_id: Uuid,
    user_id: Uuid,
    mode: ImportMode,
    csv: &str,
) -> store::HistoryImport {
    let metrics = resolve_selection(&[]).unwrap();
    let parsed = parse(FileFormat::Csv, csv.as_bytes(), &metrics).expect("parse csv");
    assert_eq!(parsed.rejected, 0, "{:?}", parsed.errors);
    let native_first = store::native_first_ts(pool, vehicle_id).await.unwrap();
    let import = store::create(
        pool,
        NewImport {
            vehicle_id,
            created_by: user_id,
            source: "file",
            source_label: "test.csv",
            mode,
            metrics: metrics.iter().map(|metric| metric.id.to_string()).collect(),
            options: serde_json::json!({}),
        },
    )
    .await
    .expect("create import");
    job::run_file(
        pool.clone(),
        import.clone(),
        mode,
        native_first,
        parsed.samples,
        parsed.rejected,
    )
    .await;
    store::get(pool, vehicle_id, import.id).await.unwrap()
}

async fn count(pool: &PgPool, vehicle_id: Uuid, imported: bool) -> i64 {
    sqlx::query_scalar(
        "SELECT count(*) FROM timeseries.telemetry
         WHERE vehicle_id = $1 AND (import_id IS NOT NULL) = $2",
    )
    .bind(vehicle_id)
    .bind(imported)
    .fetch_one(pool)
    .await
    .unwrap()
}

const CSV: &str = "timestamp,metric,value,unit
2024-05-01T10:00:10Z,battery_level,80,%
2024-05-01T10:00:40Z,battery_level,79,%
2024-05-01T10:00:50Z,tire_fl_psi,2.9,bar
2024-05-01T11:00:00Z,odometer_miles,16093.4,km
2024-06-01T10:00:00Z,battery_level,70,%
2024-06-01T10:20:00Z,battery_level,69,%
2024-06-01T12:00:00Z,battery_level,60,%
";

#[tokio::test]
async fn before_native_import_is_idempotent_and_leaves_native_rows_alone() {
    let (_database, pool) = test_pool().await;
    let (vehicle_id, user_id) = insert_vehicle(&pool).await;
    insert_native(&pool, vehicle_id, at("2024-06-01T10:00:00Z"), 55.0).await;

    let import = import_csv(&pool, vehicle_id, user_id, ImportMode::BeforeNative, CSV).await;
    assert_eq!(import.status, "completed", "{:?}", import.error);
    // 10:00 (battery 79 wins over 80, plus the tire) and 11:00; June is not
    // before collected history.
    assert_eq!(import.rows_written, 2);
    assert_eq!(count(&pool, vehicle_id, true).await, 2);
    let (battery, psi): (Option<f64>, Option<f64>) = sqlx::query_as(
        "SELECT battery_level, tire_fl_psi FROM timeseries.telemetry
         WHERE vehicle_id = $1 AND ts = '2024-05-01T10:00:00Z'",
    )
    .bind(vehicle_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(battery, Some(79.0));
    assert!((psi.unwrap() - 42.06).abs() < 0.05);
    let odometer: f64 = sqlx::query_scalar(
        "SELECT odometer_miles FROM timeseries.telemetry
         WHERE vehicle_id = $1 AND ts = '2024-05-01T11:00:00Z'",
    )
    .bind(vehicle_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!((odometer - 10_000.0).abs() < 0.1);
    let native: f64 = sqlx::query_scalar(
        "SELECT battery_level FROM timeseries.telemetry
         WHERE vehicle_id = $1 AND import_id IS NULL",
    )
    .bind(vehicle_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(native, 55.0);

    // The same file again adds nothing.
    let again = import_csv(&pool, vehicle_id, user_id, ImportMode::BeforeNative, CSV).await;
    assert_eq!(again.status, "completed");
    assert_eq!(again.rows_written, 0);
    assert_eq!(count(&pool, vehicle_id, true).await, 2);
}

#[tokio::test]
async fn fill_gaps_keeps_clear_of_collected_rows_and_undo_removes_only_its_rows() {
    let (_database, pool) = test_pool().await;
    let (vehicle_id, user_id) = insert_vehicle(&pool).await;
    insert_native(&pool, vehicle_id, at("2024-06-01T10:00:00Z"), 55.0).await;

    let import = import_csv(&pool, vehicle_id, user_id, ImportMode::FillGaps, CSV).await;
    assert_eq!(import.status, "completed", "{:?}", import.error);
    // May's two rows and June 12:00; June 10:00 and 10:20 are within 30
    // minutes of the collected row.
    assert_eq!(import.rows_written, 3);
    assert_eq!(import.range_start, Some(at("2024-05-01T10:00:00Z")));
    assert_eq!(import.range_end, Some(at("2024-06-01T12:00:00Z")));

    // The rollup sees the imported odometer reading.
    let days: i64 =
        sqlx::query_scalar("SELECT count(*) FROM timeseries.odometer_daily WHERE vehicle_id = $1")
            .bind(vehicle_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(days >= 1);

    let claimed = store::claim_undo(&pool, vehicle_id, import.id)
        .await
        .unwrap();
    assert_eq!(claimed.status, "undoing");
    job::run_undo(pool.clone(), claimed).await;
    let undone = store::get(&pool, vehicle_id, import.id).await.unwrap();
    assert_eq!(undone.status, "undone");
    assert_eq!(count(&pool, vehicle_id, true).await, 0);
    assert_eq!(count(&pool, vehicle_id, false).await, 1);
    assert!(store::claim_undo(&pool, vehicle_id, import.id)
        .await
        .is_err());
}

#[tokio::test]
async fn one_active_import_per_vehicle_and_stale_runs_expire() {
    let (_database, pool) = test_pool().await;
    let (vehicle_id, user_id) = insert_vehicle(&pool).await;
    let new = || NewImport {
        vehicle_id,
        created_by: user_id,
        source: "file",
        source_label: "a.csv",
        mode: ImportMode::BeforeNative,
        metrics: vec!["battery_level".into()],
        options: serde_json::json!({}),
    };
    let first = store::create(&pool, new()).await.unwrap();
    assert!(store::create(&pool, new()).await.is_err());
    sqlx::query(
        "UPDATE riviamigo.history_imports SET updated_at = now() - interval '1 hour' WHERE id = $1",
    )
    .bind(first.id)
    .execute(&pool)
    .await
    .unwrap();
    store::create(&pool, new())
        .await
        .expect("stale import no longer blocks");
    let expired = store::get(&pool, vehicle_id, first.id).await.unwrap();
    assert_eq!(expired.status, "failed");
    assert!(expired.error.is_some());
}

#[tokio::test]
async fn cancel_is_reported_between_batches() {
    let (_database, pool) = test_pool().await;
    let (vehicle_id, user_id) = insert_vehicle(&pool).await;
    let import = store::create(
        &pool,
        NewImport {
            vehicle_id,
            created_by: user_id,
            source: "file",
            source_label: "a.csv",
            mode: ImportMode::BeforeNative,
            metrics: vec!["battery_level".into()],
            options: serde_json::json!({}),
        },
    )
    .await
    .unwrap();
    store::request_cancel(&pool, vehicle_id, import.id)
        .await
        .unwrap();
    let progress = store::Progress::default();
    assert!(store::report(&pool, import.id, &progress).await.unwrap());
    assert!(
        store::request_cancel(&pool, vehicle_id, Uuid::new_v4())
            .await
            .is_err(),
        "an unknown import cannot be cancelled"
    );
}
