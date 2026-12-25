//! Migration 0062 adds the saved sidebar page order to an installation that
//! already has data, and changes nothing else. Needs the local TimescaleDB.

mod support;

use riviamigo_api::db::migrations::MIGRATOR;
use sqlx::{
    postgres::{PgConnectOptions, PgPoolOptions},
    PgPool,
};
use support::TestDatabase;
use uuid::Uuid;

const BEFORE: i64 = 61;
const PAGE_ORDER: i64 = 62;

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

async fn users_and_settings(pool: &PgPool) -> (Vec<(Uuid, String)>, Vec<(String, String)>) {
    let users = sqlx::query_as("SELECT id, email FROM riviamigo.users ORDER BY email")
        .fetch_all(pool)
        .await
        .expect("users");
    let settings = sqlx::query_as("SELECT key, value FROM riviamigo.system_config ORDER BY key")
        .fetch_all(pool)
        .await
        .expect("settings");
    (users, settings)
}

async fn save_order(pool: &PgPool, id: bool, pages: &[&str]) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO riviamigo.sidebar_settings (id, page_order) VALUES ($1, $2)")
        .bind(id)
        .bind(pages)
        .execute(pool)
        .await
        .map(|_| ())
}

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn upgrading_to_0062_starts_on_the_app_default_and_keeps_existing_data() {
    let database = TestDatabase::create("riviamigo_page_order_migration_test").await;
    migrate_to(&database, BEFORE).await;
    let pool = PgPoolOptions::new()
        .max_connections(2)
        .connect(database.url())
        .await
        .expect("db connect");
    sqlx::query("INSERT INTO riviamigo.users (email) VALUES ('before@example.test')")
        .execute(&pool)
        .await
        .expect("insert user");
    let before = users_and_settings(&pool).await;

    migrate_to(&database, PAGE_ORDER).await;
    assert_eq!(users_and_settings(&pool).await, before);
    let rows: i64 = sqlx::query_scalar("SELECT count(*) FROM riviamigo.sidebar_settings")
        .fetch_one(&pool)
        .await
        .expect("count");
    assert_eq!(rows, 0, "no saved order means the app default");

    assert!(save_order(&pool, true, &[]).await.is_err(), "empty order");
    assert!(
        save_order(&pool, false, &["trips"]).await.is_err(),
        "only one row"
    );
    save_order(&pool, true, &["trips", "dashboard"])
        .await
        .expect("save order");
}
