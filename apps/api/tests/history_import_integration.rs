//! History import against the migrated schema: imported rows never touch
//! collected telemetry, re-running is idempotent, `fill_gaps` keeps clear of
//! collected rows and stops at the latest one, undo removes only the import's
//! rows (also after a crash), interrupted imports still refresh their
//! rollups (and a retried refresh that raced an undo does not hide stale
//! ones), native collection replaces a row it writes into, and imported rows
//! never become charging sessions. Needs the local TimescaleDB.

mod support;

use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use riviamigo_api::ingestion::worker::write_telemetry;
use riviamigo_api::models::telemetry::TelemetryEvent;
use riviamigo_api::services::charge_session_recovery::recover_missed_charge_sessions;
use riviamigo_api::services::history_import::{
    catalog::resolve_selection,
    file_format::FileFormat,
    job::{self, FileImport},
    normalize::Value,
    rollups,
    rows::{ImportMode, NativeSpan, Row},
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

async fn native_span(pool: &PgPool, vehicle_id: Uuid) -> NativeSpan {
    NativeSpan {
        first: store::native_first_ts(pool, vehicle_id).await.unwrap(),
        last: store::native_last_ts(pool, vehicle_id).await.unwrap(),
    }
}

fn new_import(vehicle_id: Uuid, user_id: Uuid, mode: ImportMode) -> NewImport<'static> {
    NewImport {
        vehicle_id,
        created_by: user_id,
        source: "file",
        source_label: "test.csv",
        mode,
        metrics: vec!["battery_level".into()],
        options: serde_json::json!({}),
    }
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
    let native = native_span(pool, vehicle_id).await;
    let scan =
        job::scan_file(FileFormat::Csv, csv.as_bytes(), &metrics, mode, native).expect("scan csv");
    assert_eq!(scan.summary.rejected, 0, "{:?}", scan.summary.errors);
    let import = store::create(pool, new_import(vehicle_id, user_id, mode))
        .await
        .expect("create import");
    job::run_file(
        pool.clone(),
        import.clone(),
        mode,
        native,
        FileImport {
            format: FileFormat::Csv,
            body: csv.as_bytes().to_vec(),
            selected: metrics,
            scan,
        },
    )
    .await;
    store::get(pool, vehicle_id, import.id).await.unwrap()
}

/// Mark an import as stopped reporting an hour ago, as a crash leaves it.
async fn make_stale(pool: &PgPool, import_id: Uuid) {
    sqlx::query(
        "UPDATE riviamigo.history_imports SET updated_at = now() - interval '1 hour' WHERE id = $1",
    )
    .bind(import_id)
    .execute(pool)
    .await
    .unwrap();
}

fn battery_row(ts: &str, battery: f64, odometer: f64) -> (DateTime<Utc>, Row) {
    let mut row = BTreeMap::new();
    row.insert("battery_level", Value::Number(battery));
    row.insert("odometer_miles", Value::Number(odometer));
    (at(ts), row)
}

async fn odometer_days(pool: &PgPool, vehicle_id: Uuid) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM timeseries.odometer_daily WHERE vehicle_id = $1")
        .bind(vehicle_id)
        .fetch_one(pool)
        .await
        .unwrap()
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
    insert_native(&pool, vehicle_id, at("2024-07-01T10:00:00Z"), 50.0).await;
    let csv = format!("{CSV}2024-08-01T10:00:00Z,battery_level,40,%\n");

    let import = import_csv(&pool, vehicle_id, user_id, ImportMode::FillGaps, &csv).await;
    assert_eq!(import.status, "completed", "{:?}", import.error);
    // May's two rows and June 12:00; June 10:00 and 10:20 are within 30
    // minutes of the collected row, and August is after the latest one.
    assert_eq!(import.rows_written, 3);
    assert_eq!(import.range_start, Some(at("2024-05-01T10:00:00Z")));
    assert_eq!(import.range_end, Some(at("2024-06-01T12:00:00Z")));

    // The rollup sees the imported odometer reading.
    assert!(odometer_days(&pool, vehicle_id).await >= 1);

    let claimed = store::claim_undo(&pool, vehicle_id, import.id)
        .await
        .unwrap();
    assert_eq!(claimed.status, "undoing");
    job::run_undo(pool.clone(), claimed).await;
    let undone = store::get(&pool, vehicle_id, import.id).await.unwrap();
    assert_eq!(undone.status, "undone");
    assert_eq!(count(&pool, vehicle_id, true).await, 0);
    assert_eq!(count(&pool, vehicle_id, false).await, 2);
    assert!(store::claim_undo(&pool, vehicle_id, import.id)
        .await
        .is_err());
}

/// Finding: rows committed before a crash were outside the saved range, so
/// undo missed them; an import with no range stuck in `undoing`; and a job
/// that outlived the stale window overwrote the interrupted status.
#[tokio::test]
async fn undo_covers_rows_committed_before_a_crash() {
    let (_database, pool) = test_pool().await;
    let (vehicle_id, user_id) = insert_vehicle(&pool).await;
    let crashed = store::create(
        &pool,
        new_import(vehicle_id, user_id, ImportMode::BeforeNative),
    )
    .await
    .unwrap();
    let rows = vec![
        battery_row("2023-03-01T10:00:00Z", 80.0, 1_000.0),
        battery_row("2023-04-01T10:00:00Z", 70.0, 1_500.0),
    ];
    let written = store::write_rows(
        &pool,
        vehicle_id,
        crashed.id,
        ImportMode::BeforeNative,
        &rows,
    )
    .await
    .unwrap();
    assert_eq!(written.written, 2);
    // The batch recorded its range before any progress report.
    let (start, end) = store::recorded_range(&pool, crashed.id).await.unwrap();
    assert_eq!(start, Some(at("2023-03-01T10:00:00Z")));
    assert_eq!(end, Some(at("2023-04-01T10:00:00Z")));

    // The process dies; the import is reported interrupted.
    make_stale(&pool, crashed.id).await;
    store::list(&pool, vehicle_id).await.unwrap();
    assert_eq!(
        store::get(&pool, vehicle_id, crashed.id)
            .await
            .unwrap()
            .status,
        "failed"
    );
    // A job that was only slow can no longer write or close it.
    assert!(store::write_rows(
        &pool,
        vehicle_id,
        crashed.id,
        ImportMode::BeforeNative,
        &rows
    )
    .await
    .is_err());
    assert!(
        store::report(&pool, crashed.id, &store::Progress::default())
            .await
            .unwrap()
    );
    assert!(!store::finish(&pool, crashed.id, "completed", None, true)
        .await
        .unwrap());
    assert_eq!(
        store::get(&pool, vehicle_id, crashed.id)
            .await
            .unwrap()
            .status,
        "failed"
    );

    let claimed = store::claim_undo(&pool, vehicle_id, crashed.id)
        .await
        .unwrap();
    job::run_undo(pool.clone(), claimed).await;
    assert_eq!(
        store::get(&pool, vehicle_id, crashed.id)
            .await
            .unwrap()
            .status,
        "undone"
    );
    assert_eq!(count(&pool, vehicle_id, true).await, 0);

    // An import that wrote nothing has no range; undo still finishes.
    let empty = store::create(
        &pool,
        new_import(vehicle_id, user_id, ImportMode::BeforeNative),
    )
    .await
    .unwrap();
    assert!(store::finish(&pool, empty.id, "completed", None, true)
        .await
        .unwrap());
    let claimed = store::claim_undo(&pool, vehicle_id, empty.id)
        .await
        .unwrap();
    job::run_undo(pool.clone(), claimed).await;
    let undone = store::get(&pool, vehicle_id, empty.id).await.unwrap();
    assert_eq!(undone.status, "undone");
    assert!(undone.undone_at.is_some());
}

/// Finding: an interrupted import never refreshed its rollups, and a re-run
/// that wrote nothing new recorded no range to refresh.
#[tokio::test]
async fn interrupted_imports_still_refresh_their_rollups() {
    let (_database, pool) = test_pool().await;
    let (vehicle_id, user_id) = insert_vehicle(&pool).await;
    let crashed = store::create(
        &pool,
        new_import(vehicle_id, user_id, ImportMode::BeforeNative),
    )
    .await
    .unwrap();
    let rows = vec![battery_row("2024-05-01T11:00:00Z", 80.0, 10_000.0)];
    store::write_rows(
        &pool,
        vehicle_id,
        crashed.id,
        ImportMode::BeforeNative,
        &rows,
    )
    .await
    .unwrap();
    make_stale(&pool, crashed.id).await;
    store::list(&pool, vehicle_id).await.unwrap();
    // Older than the rollup policy's 7 days, so nothing refreshed it.
    assert_eq!(odometer_days(&pool, vehicle_id).await, 0);

    // A re-run of the same history writes nothing new (the minute belongs to
    // the interrupted import) but still refreshes the range it covered.
    let rerun = import_csv(
        &pool,
        vehicle_id,
        user_id,
        ImportMode::BeforeNative,
        "timestamp,metric,value,unit\n2024-05-01T11:00:00Z,odometer_miles,10000,mi\n",
    )
    .await;
    assert_eq!(rerun.status, "completed", "{:?}", rerun.error);
    assert_eq!(rerun.rows_written, 0);
    assert_eq!(rerun.range_start, Some(at("2024-05-01T11:00:00Z")));
    assert_eq!(odometer_days(&pool, vehicle_id).await, 1);

    // The interrupted import's own refresh is still owed and is done once.
    assert_eq!(
        rollups::refresh_pending_rollups(&pool, vehicle_id)
            .await
            .unwrap(),
        1
    );
    assert_eq!(
        rollups::refresh_pending_rollups(&pool, vehicle_id)
            .await
            .unwrap(),
        0
    );
}

/// Finding: native collection writing into an imported row kept the imported
/// values (COALESCE), so they became native and could not be undone.
#[tokio::test]
async fn native_collection_replaces_an_imported_row() {
    let (_database, pool) = test_pool().await;
    let (vehicle_id, user_id) = insert_vehicle(&pool).await;
    let import = import_csv(
        &pool,
        vehicle_id,
        user_id,
        ImportMode::BeforeNative,
        "timestamp,metric,value,unit\n\
         2024-05-01T10:00:00Z,battery_level,80,%\n\
         2024-05-01T10:00:00Z,tire_fl_psi,42,psi\n",
    )
    .await;
    assert_eq!(import.rows_written, 1);

    let minute = at("2024-05-01T10:00:00Z");
    let mut event = TelemetryEvent::empty(vehicle_id, minute);
    event.battery_level = Some(70.0);
    write_telemetry(&pool, &event, None, None).await.unwrap();
    let (import_id, battery, psi): (Option<Uuid>, Option<f64>, Option<f64>) = sqlx::query_as(
        "SELECT import_id, battery_level, tire_fl_psi FROM timeseries.telemetry
         WHERE vehicle_id = $1 AND ts = $2",
    )
    .bind(vehicle_id)
    .bind(minute)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(import_id, None);
    assert_eq!(battery, Some(70.0));
    assert_eq!(
        psi, None,
        "the imported tire pressure must not become native"
    );

    // Native onto native still fills in and keeps what it does not send.
    let mut event = TelemetryEvent::empty(vehicle_id, minute);
    event.odometer_miles = Some(12_000.0);
    write_telemetry(&pool, &event, None, None).await.unwrap();
    let (battery, odometer): (Option<f64>, Option<f64>) = sqlx::query_as(
        "SELECT battery_level, odometer_miles FROM timeseries.telemetry
         WHERE vehicle_id = $1 AND ts = $2",
    )
    .bind(vehicle_id)
    .bind(minute)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!((battery, odometer), (Some(70.0), Some(12_000.0)));

    // Undo leaves the now-collected row alone.
    let claimed = store::claim_undo(&pool, vehicle_id, import.id)
        .await
        .unwrap();
    job::run_undo(pool.clone(), claimed).await;
    assert_eq!(count(&pool, vehicle_id, false).await, 1);
}

/// Finding: "Recover missed charging sessions" built sessions from imported
/// rows (time to end of charge is imported by default), which undo left
/// behind.
#[tokio::test]
async fn imported_rows_never_become_charging_sessions() {
    let (_database, pool) = test_pool().await;
    let (vehicle_id, user_id) = insert_vehicle(&pool).await;
    let import = import_csv(
        &pool,
        vehicle_id,
        user_id,
        ImportMode::BeforeNative,
        "timestamp,metric,value,unit\n\
         2024-05-01T10:00:00Z,battery_level,50,%\n\
         2024-05-01T10:00:00Z,time_to_end_of_charge_min,30,min\n\
         2024-05-01T10:10:00Z,battery_level,55,%\n\
         2024-05-01T10:10:00Z,time_to_end_of_charge_min,20,min\n\
         2024-05-01T10:20:00Z,battery_level,60,%\n\
         2024-05-01T10:20:00Z,time_to_end_of_charge_min,10,min\n",
    )
    .await;
    assert_eq!(import.rows_written, 3);
    let summary = recover_missed_charge_sessions(&pool, vehicle_id)
        .await
        .unwrap();
    assert_eq!(summary.windows, 0);
    assert_eq!(summary.inserted, 0);

    // The same evidence collected natively is still recovered.
    for (minute, battery, remaining) in [
        ("10:00", 50.0, 30),
        ("10:10", 55.0, 20),
        ("10:20", 60.0, 10),
    ] {
        sqlx::query(
            "INSERT INTO timeseries.telemetry (ts, vehicle_id, battery_level, time_to_end_of_charge_min)
             VALUES ($1, $2, $3, $4)",
        )
        .bind(at(&format!("2024-07-01T{minute}:00Z")))
        .bind(vehicle_id)
        .bind(battery)
        .bind(remaining)
        .execute(&pool)
        .await
        .unwrap();
    }
    let summary = recover_missed_charge_sessions(&pool, vehicle_id)
        .await
        .unwrap();
    assert_eq!(summary.windows, 1);
    assert_eq!(summary.inserted, 1);
    let imported_linked: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM timeseries.telemetry
         WHERE vehicle_id = $1 AND import_id IS NOT NULL AND charge_session_id IS NOT NULL",
    )
    .bind(vehicle_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(imported_linked, 0);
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

async fn rollups_pending(pool: &PgPool, import_id: Uuid) -> bool {
    sqlx::query_scalar("SELECT rollups_pending FROM riviamigo.history_imports WHERE id = $1")
        .bind(import_id)
        .fetch_one(pool)
        .await
        .unwrap()
}

/// Finding: a retried refresh that started before an undo deleted rows, and
/// finished after the undo failed, cleared the pending mark although the
/// rollups still showed the deleted rows.
#[tokio::test]
async fn a_refresh_that_raced_a_failed_undo_stays_pending() {
    let (_database, pool) = test_pool().await;
    let (vehicle_id, user_id) = insert_vehicle(&pool).await;
    let import = store::create(
        &pool,
        new_import(vehicle_id, user_id, ImportMode::BeforeNative),
    )
    .await
    .unwrap();
    let mut rows = vec![battery_row("2024-05-01T11:00:00Z", 80.0, 10_000.0)];
    store::write_rows(
        &pool,
        vehicle_id,
        import.id,
        ImportMode::BeforeNative,
        &rows,
    )
    .await
    .unwrap();
    // A later write to the same minute wins; its gaps keep the earlier values.
    rows[0].1.insert("battery_level", Value::Number(75.0));
    rows[0].1.remove("odometer_miles");
    store::write_rows(
        &pool,
        vehicle_id,
        import.id,
        ImportMode::BeforeNative,
        &rows,
    )
    .await
    .unwrap();
    let (battery, odometer): (f64, f64) = sqlx::query_as(
        "SELECT battery_level, odometer_miles FROM timeseries.telemetry WHERE vehicle_id = $1",
    )
    .bind(vehicle_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!((battery, odometer), (75.0, 10_000.0));

    // The heartbeat renews a running import and reports when it is not.
    assert!(store::heartbeat(&pool, import.id, "running").await.unwrap());
    make_stale(&pool, import.id).await;
    store::list(&pool, vehicle_id).await.unwrap();
    assert!(!store::heartbeat(&pool, import.id, "running").await.unwrap());
    assert!(rollups_pending(&pool, import.id).await);

    // A retry claims the refresh; nobody else can while it holds the lease.
    let claims = rollups::claim_pending(&pool, vehicle_id).await.unwrap();
    assert_eq!(claims.len(), 1);
    assert!(rollups::claim_pending(&pool, vehicle_id)
        .await
        .unwrap()
        .is_empty());
    store::refresh_rollups(
        &pool,
        at("2024-05-01T11:00:00Z"),
        at("2024-05-01T11:00:00Z"),
    )
    .await
    .unwrap();
    assert_eq!(odometer_days(&pool, vehicle_id).await, 1);

    // Meanwhile an undo deletes the rows and fails before its own refresh.
    store::claim_undo(&pool, vehicle_id, import.id)
        .await
        .unwrap();
    sqlx::query("DELETE FROM timeseries.telemetry WHERE import_id = $1")
        .bind(import.id)
        .execute(&pool)
        .await
        .unwrap();
    store::fail_undo(&pool, import.id, "refresh failed")
        .await
        .unwrap();

    // The retry finishes: its refresh predates the delete, so the mark stays.
    assert!(!rollups::settle(&pool, &claims[0], true).await.unwrap());
    assert!(rollups_pending(&pool, import.id).await);
    assert_eq!(odometer_days(&pool, vehicle_id).await, 1);

    // The next retry refreshes over the deletion and clears it.
    assert_eq!(
        rollups::refresh_pending_rollups(&pool, vehicle_id)
            .await
            .unwrap(),
        1
    );
    assert!(!rollups_pending(&pool, import.id).await);
    assert_eq!(odometer_days(&pool, vehicle_id).await, 0);
}

/// Seconds until an import's rollup claim (lease or backoff) expires.
async fn claim_seconds_left(pool: &PgPool, import_id: Uuid) -> f64 {
    sqlx::query_scalar(
        "SELECT EXTRACT(EPOCH FROM rollups_claimed_until - now())::float8
         FROM riviamigo.history_imports WHERE id = $1",
    )
    .bind(import_id)
    .fetch_one(pool)
    .await
    .unwrap()
}

/// Finding: a failed refresh cleared its lease, so every poll of the import
/// list and every restart retried a refresh over years back to back.
#[tokio::test]
async fn a_failed_refresh_backs_off_before_it_is_retried() {
    let (_database, pool) = test_pool().await;
    let (vehicle_id, user_id) = insert_vehicle(&pool).await;
    let import = store::create(
        &pool,
        new_import(vehicle_id, user_id, ImportMode::BeforeNative),
    )
    .await
    .unwrap();
    let rows = vec![battery_row("2024-05-01T11:00:00Z", 80.0, 10_000.0)];
    store::write_rows(
        &pool,
        vehicle_id,
        import.id,
        ImportMode::BeforeNative,
        &rows,
    )
    .await
    .unwrap();
    make_stale(&pool, import.id).await;
    store::list(&pool, vehicle_id).await.unwrap();

    // The refresh fails just after the import stopped: the claim stays as a
    // 15-minute backoff, and nothing claims or refreshes it meanwhile.
    sqlx::query("UPDATE riviamigo.history_imports SET updated_at = now() WHERE id = $1")
        .bind(import.id)
        .execute(&pool)
        .await
        .unwrap();
    let claims = rollups::claim_pending(&pool, vehicle_id).await.unwrap();
    assert_eq!(claims.len(), 1);
    assert!(!rollups::settle(&pool, &claims[0], false).await.unwrap());
    let left = claim_seconds_left(&pool, import.id).await;
    assert!((14.0 * 60.0..=15.0 * 60.0).contains(&left), "{left}");
    assert!(rollups::claim_pending(&pool, vehicle_id)
        .await
        .unwrap()
        .is_empty());
    assert_eq!(
        rollups::refresh_pending_rollups(&pool, vehicle_id)
            .await
            .unwrap(),
        0
    );
    assert!(rollups_pending(&pool, import.id).await);

    // A refresh that keeps failing waits a quarter of the time since the
    // import stopped, at most four hours.
    for (stopped_hours_ago, expected_minutes) in [(8.0, 120.0), (72.0, 240.0)] {
        sqlx::query(
            "UPDATE riviamigo.history_imports
             SET rollups_claimed_until = now() - interval '1 second',
                 updated_at = now() - ($2::float8 * interval '1 hour')
             WHERE id = $1",
        )
        .bind(import.id)
        .bind(stopped_hours_ago)
        .execute(&pool)
        .await
        .unwrap();
        let claims = rollups::claim_pending(&pool, vehicle_id).await.unwrap();
        assert_eq!(claims.len(), 1);
        rollups::settle(&pool, &claims[0], false).await.unwrap();
        let left = claim_seconds_left(&pool, import.id).await / 60.0;
        assert!(
            (left - expected_minutes).abs() < 1.0,
            "{stopped_hours_ago} h: {left} min"
        );
    }

    // Once the backoff has passed, a retry that succeeds clears the mark.
    sqlx::query(
        "UPDATE riviamigo.history_imports
         SET rollups_claimed_until = now() - interval '1 second' WHERE id = $1",
    )
    .bind(import.id)
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(
        rollups::refresh_pending_rollups(&pool, vehicle_id)
            .await
            .unwrap(),
        1
    );
    assert!(!rollups_pending(&pool, import.id).await);
}
