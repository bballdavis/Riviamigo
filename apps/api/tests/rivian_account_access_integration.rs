//! Background Rivian polls that the vehicle's account may not make: a refusal
//! is stored and the poll is skipped (for an hour, or on a driver account,
//! until something clears the refusal), a success clears it, and new
//! credentials start over. A declared driver stands in while Rivian has not
//! named the role. Needs the local TimescaleDB.

mod support;

use std::sync::atomic::{AtomicUsize, Ordering};

use riviamigo_api::ingestion::rivian_poll::{
    account_access::{
        forget_refusals, gated, is_role_refusal, is_unavailable, record_role_answered,
        reset_for_new_credentials, store_access, RivianAccess,
    },
    RequestError,
};
use sqlx::{postgres::PgPoolOptions, PgPool};
use support::TestDatabase;
use uuid::Uuid;

async fn test_pool() -> (TestDatabase, PgPool) {
    let database = TestDatabase::create("riviamigo_account_access_test").await;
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
         VALUES ($1, $2, 'R1S', 'Test SUV')
         RETURNING id",
    )
    .bind(user_id)
    .bind(Uuid::new_v4().to_string())
    .fetch_one(pool)
    .await
    .expect("insert vehicle")
}

fn denied() -> anyhow::Error {
    RequestError::Denied {
        operation: "GetChargingSchedule".into(),
        details: "User is unauthenticated [INTERNAL_SERVER_ERROR]".into(),
    }
    .into()
}

fn unexpected() -> anyhow::Error {
    RequestError::Graphql {
        operation: "getRegisteredWallboxes".into(),
        details: "Unexpected error occurred [INTERNAL_SERVER_ERROR]".into(),
    }
    .into()
}

async fn refused(pool: &PgPool, vehicle_id: Uuid) -> serde_json::Value {
    sqlx::query_scalar(
        "SELECT rivian_unavailable_operations FROM riviamigo.vehicle_runtime_state
         WHERE vehicle_id = $1",
    )
    .bind(vehicle_id)
    .fetch_one(pool)
    .await
    .expect("read refused operations")
}

#[tokio::test]
async fn a_refused_poll_is_skipped_until_it_is_allowed_again() {
    let (_database, pool) = test_pool().await;
    let vehicle_id = insert_vehicle(&pool).await;
    let calls = AtomicUsize::new(0);

    let first = gated(&pool, vehicle_id, "charging_schedule", || async {
        calls.fetch_add(1, Ordering::SeqCst);
        Err::<(), _>(denied())
    })
    .await;
    assert!(is_unavailable(&first.unwrap_err()));
    assert!(refused(&pool, vehicle_id).await["charging_schedule"].is_string());

    // Skipped without asking Rivian.
    let second = gated(&pool, vehicle_id, "charging_schedule", || async {
        calls.fetch_add(1, Ordering::SeqCst);
        Ok(())
    })
    .await;
    assert!(is_unavailable(&second.unwrap_err()));
    assert_eq!(calls.load(Ordering::SeqCst), 1);

    // Other polls are not affected.
    gated(&pool, vehicle_id, "wallboxes", || async { Ok(()) })
        .await
        .expect("other poll runs");

    // An hour later it is tried again (the account is not a driver's), and a
    // success clears it.
    sqlx::query(
        "UPDATE riviamigo.vehicle_runtime_state
         SET rivian_unavailable_operations = jsonb_build_object(
             'charging_schedule', (now() - INTERVAL '61 minutes')::text)
         WHERE vehicle_id = $1",
    )
    .bind(vehicle_id)
    .execute(&pool)
    .await
    .expect("age the refusal");
    gated(&pool, vehicle_id, "charging_schedule", || async { Ok(()) })
        .await
        .expect("retried after an hour");
    assert_eq!(refused(&pool, vehicle_id).await, serde_json::json!({}));
}

#[tokio::test]
async fn an_ordinary_error_counts_as_a_refusal_only_on_a_driver_account() {
    let (_database, pool) = test_pool().await;
    let owner = insert_vehicle(&pool).await;
    let driver = insert_vehicle(&pool).await;
    store_access(&pool, owner, Some(RivianAccess::Owner)).await;
    store_access(&pool, driver, Some(RivianAccess::Driver)).await;

    let owner_result = gated(&pool, owner, "wallboxes", || async {
        Err::<(), _>(unexpected())
    })
    .await;
    let error = owner_result.unwrap_err();
    assert!(!is_unavailable(&error));
    assert!(error.downcast_ref::<RequestError>().is_some());

    let driver_result = gated(&pool, driver, "wallboxes", || async {
        Err::<(), _>(unexpected())
    })
    .await;
    assert!(is_unavailable(&driver_result.unwrap_err()));
}

#[tokio::test]
async fn new_credentials_forget_old_refusals() {
    let (_database, pool) = test_pool().await;
    let vehicle_id = insert_vehicle(&pool).await;
    store_access(&pool, vehicle_id, Some(RivianAccess::Driver)).await;
    let _ = gated(&pool, vehicle_id, "charge_history", || async {
        Err::<(), _>(denied())
    })
    .await;

    reset_for_new_credentials(&pool, vehicle_id, Some(RivianAccess::Owner), false).await;

    let access: Option<String> = sqlx::query_scalar(
        "SELECT rivian_access FROM riviamigo.vehicle_runtime_state WHERE vehicle_id = $1",
    )
    .bind(vehicle_id)
    .fetch_one(&pool)
    .await
    .expect("read access");
    assert_eq!(access.as_deref(), Some("owner"));
    assert_eq!(refused(&pool, vehicle_id).await, serde_json::json!({}));
    gated(&pool, vehicle_id, "charge_history", || async { Ok(()) })
        .await
        .expect("runs with the new account");
}

async fn declare_driver(pool: &PgPool, vehicle_id: Uuid) {
    sqlx::query("UPDATE riviamigo.vehicles SET rivian_driver_declared = TRUE WHERE id = $1")
        .bind(vehicle_id)
        .execute(pool)
        .await
        .expect("declare driver");
}

#[tokio::test]
async fn a_declared_driver_is_treated_as_one_while_rivian_has_not_said() {
    let (_database, pool) = test_pool().await;
    let vehicle_id = insert_vehicle(&pool).await;
    declare_driver(&pool, vehicle_id).await;

    // No role stored (Rivian refused the role read, #201): the plain
    // "Unexpected error occurred" from a read Rivian refuses drivers is a
    // refusal, and it is skipped for a day rather than an hour.
    let first = gated(&pool, vehicle_id, "charge_history", || async {
        Err::<(), _>(unexpected())
    })
    .await;
    assert!(is_unavailable(&first.unwrap_err()));
    sqlx::query(
        "UPDATE riviamigo.vehicle_runtime_state
         SET rivian_unavailable_operations = jsonb_build_object(
             'charge_history', (now() - INTERVAL '2 hours')::text)
         WHERE vehicle_id = $1",
    )
    .bind(vehicle_id)
    .execute(&pool)
    .await
    .expect("age the refusal");
    let calls = AtomicUsize::new(0);
    let second = gated(&pool, vehicle_id, "charge_history", || async {
        calls.fetch_add(1, Ordering::SeqCst);
        Ok(())
    })
    .await;
    assert!(is_unavailable(&second.unwrap_err()));
    assert_eq!(calls.load(Ordering::SeqCst), 0);

    // Live-session history is not one of those reads, so a passing fault
    // there still surfaces.
    let live = gated(&pool, vehicle_id, "live_session_history", || async {
        Err::<(), _>(unexpected())
    })
    .await;
    assert!(!is_unavailable(&live.unwrap_err()));
}

async fn declared(pool: &PgPool, vehicle_id: Uuid) -> bool {
    sqlx::query_scalar("SELECT rivian_driver_declared FROM riviamigo.vehicles WHERE id = $1")
        .bind(vehicle_id)
        .fetch_one(pool)
        .await
        .expect("read declaration")
}

#[tokio::test]
async fn a_role_rivian_reports_wins_over_the_declaration() {
    let (_database, pool) = test_pool().await;
    let vehicle_id = insert_vehicle(&pool).await;
    declare_driver(&pool, vehicle_id).await;
    // Rivian naming a driver keeps the declaration; naming the owner
    // withdraws it, so it can't outlive a switch to the owner's account.
    store_access(&pool, vehicle_id, Some(RivianAccess::Driver)).await;
    assert!(declared(&pool, vehicle_id).await);
    store_access(&pool, vehicle_id, Some(RivianAccess::Owner)).await;
    assert!(!declared(&pool, vehicle_id).await);
    declare_driver(&pool, vehicle_id).await;
    reset_for_new_credentials(&pool, vehicle_id, Some(RivianAccess::Owner), false).await;
    assert!(!declared(&pool, vehicle_id).await);
    reset_for_new_credentials(&pool, vehicle_id, None, false).await;
    declare_driver(&pool, vehicle_id).await;
    store_access(&pool, vehicle_id, Some(RivianAccess::Owner)).await;

    let result = gated(&pool, vehicle_id, "wallboxes", || async {
        Err::<(), _>(unexpected())
    })
    .await;
    assert!(!is_unavailable(&result.unwrap_err()));
}

#[tokio::test]
async fn only_a_role_read_refused_at_sign_in_is_noted() {
    let (_database, pool) = test_pool().await;
    let vehicle_id = insert_vehicle(&pool).await;

    // A sign-in Rivian refused the role read: Settings and Charging ask.
    reset_for_new_credentials(&pool, vehicle_id, None, true).await;
    assert!(refused(&pool, vehicle_id).await["account_role"].is_string());

    // The note never skips anything: the role read is not gated.
    gated(&pool, vehicle_id, "wallboxes", || async { Ok(()) })
        .await
        .expect("other polls run");

    // An answer from Rivian later clears it.
    record_role_answered(&pool, vehicle_id).await;
    assert_eq!(refused(&pool, vehicle_id).await, serde_json::json!({}));

    // A sign-in that named the role, or failed some other way, notes nothing.
    reset_for_new_credentials(&pool, vehicle_id, Some(RivianAccess::Owner), true).await;
    assert_eq!(refused(&pool, vehicle_id).await, serde_json::json!({}));
    reset_for_new_credentials(&pool, vehicle_id, None, false).await;
    assert_eq!(refused(&pool, vehicle_id).await, serde_json::json!({}));

    // The worker's own role read only tells a refusal from a passing fault.
    assert!(is_role_refusal(&denied()));
    assert!(!is_role_refusal(&unexpected()));
}

const FORGET_WORKER_ROLE_REFUSALS_SQL: &str =
    include_str!("../migrations/0055_forget_worker_role_refusals.sql");

#[tokio::test]
async fn the_upgrade_forgets_role_refusals_the_worker_noted() {
    let (_database, pool) = test_pool().await;
    let noted = insert_vehicle(&pool).await;
    let untouched = insert_vehicle(&pool).await;
    sqlx::query(
        "INSERT INTO riviamigo.vehicle_runtime_state (vehicle_id, rivian_unavailable_operations)
         VALUES ($1, jsonb_build_object('account_role', now()::text, 'wallboxes', now()::text)),
                ($2, jsonb_build_object('charge_history', now()::text))",
    )
    .bind(noted)
    .bind(untouched)
    .execute(&pool)
    .await
    .expect("seed refusals");
    declare_driver(&pool, noted).await;

    sqlx::raw_sql(FORGET_WORKER_ROLE_REFUSALS_SQL)
        .execute(&pool)
        .await
        .expect("run migration");

    let noted_refusals = refused(&pool, noted).await;
    assert!(noted_refusals.get("account_role").is_none());
    assert!(noted_refusals["wallboxes"].is_string());
    assert!(refused(&pool, untouched).await["charge_history"].is_string());
    // A declaration already made is kept.
    assert!(declared(&pool, noted).await);
}

/// Age every stored refusal to `interval` ago, as the text the poll stores.
async fn age_refusals(pool: &PgPool, vehicle_id: Uuid, operations: &[&str], interval: &str) {
    for operation in operations {
        sqlx::query(
            "UPDATE riviamigo.vehicle_runtime_state
             SET rivian_unavailable_operations =
                 rivian_unavailable_operations || jsonb_build_object($2::text, (now() - $3::interval)::text)
             WHERE vehicle_id = $1",
        )
        .bind(vehicle_id)
        .bind(*operation)
        .bind(interval)
        .execute(pool)
        .await
        .expect("age the refusal");
    }
}

#[tokio::test]
async fn a_driver_account_never_asks_again_for_the_reads_rivian_refuses_drivers() {
    let (_database, pool) = test_pool().await;
    // Rivian named the role here; the declared case below goes through the
    // same effective access.
    let vehicle_id = insert_vehicle(&pool).await;
    store_access(&pool, vehicle_id, Some(RivianAccess::Driver)).await;
    let refused_reads = [
        "vehicle_state",
        "vehicle_enrichment",
        "wallboxes",
        "charge_history",
        "charging_schedule",
    ];
    for operation in refused_reads {
        let first = gated(&pool, vehicle_id, operation, || async {
            Err::<(), _>(unexpected())
        })
        .await;
        assert!(is_unavailable(&first.unwrap_err()));
    }

    // Long after any timer would have ended, none of them reaches Rivian.
    age_refusals(&pool, vehicle_id, &refused_reads, "400 days").await;
    let calls = AtomicUsize::new(0);
    for operation in refused_reads {
        let skipped = gated(&pool, vehicle_id, operation, || async {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(())
        })
        .await;
        assert!(is_unavailable(&skipped.unwrap_err()));
    }
    assert_eq!(calls.load(Ordering::SeqCst), 0);

    // Live-session history is not one of those reads: it is tried again after
    // a day.
    let _ = gated(&pool, vehicle_id, "live_session_history", || async {
        Err::<(), _>(denied())
    })
    .await;
    age_refusals(&pool, vehicle_id, &["live_session_history"], "25 hours").await;
    gated(&pool, vehicle_id, "live_session_history", || async {
        Ok(())
    })
    .await
    .expect("retried after a day");
}

#[tokio::test]
async fn the_reads_run_again_once_rivian_names_an_owner() {
    let (_database, pool) = test_pool().await;
    let vehicle_id = insert_vehicle(&pool).await;
    declare_driver(&pool, vehicle_id).await;
    let _ = gated(&pool, vehicle_id, "charge_history", || async {
        Err::<(), _>(unexpected())
    })
    .await;
    age_refusals(&pool, vehicle_id, &["charge_history"], "2 hours").await;
    let skipped = gated(&pool, vehicle_id, "charge_history", || async { Ok(()) }).await;
    assert!(is_unavailable(&skipped.unwrap_err()));

    // Rivian reports the owner (the two-servers interference ended): the
    // declaration is withdrawn, the account is not a driver's, and the old
    // refusal is only an hour's skip.
    store_access(&pool, vehicle_id, Some(RivianAccess::Owner)).await;
    gated(&pool, vehicle_id, "charge_history", || async { Ok(()) })
        .await
        .expect("runs again for an owner");
}

#[tokio::test]
async fn forgetting_refusals_keeps_the_role_note_and_lets_every_poll_run() {
    let (_database, pool) = test_pool().await;
    let vehicle_id = insert_vehicle(&pool).await;
    // A sign-in Rivian refused the role read notes it.
    reset_for_new_credentials(&pool, vehicle_id, None, true).await;
    declare_driver(&pool, vehicle_id).await;
    for operation in ["charge_history", "wallboxes", "charging_schedule"] {
        let _ = gated(&pool, vehicle_id, operation, || async {
            Err::<(), _>(unexpected())
        })
        .await;
    }
    forget_refusals(&pool, vehicle_id).await;

    let remaining = refused(&pool, vehicle_id).await;
    let keys: Vec<&str> = remaining
        .as_object()
        .expect("object")
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(keys, ["account_role"]);

    // Withdrawn declaration: the account is unknown again, so an ordinary
    // Rivian fault is no longer taken for a refusal, and the poll runs.
    sqlx::query("UPDATE riviamigo.vehicles SET rivian_driver_declared = FALSE WHERE id = $1")
        .bind(vehicle_id)
        .execute(&pool)
        .await
        .expect("withdraw");
    gated(&pool, vehicle_id, "charge_history", || async { Ok(()) })
        .await
        .expect("runs again");
}
