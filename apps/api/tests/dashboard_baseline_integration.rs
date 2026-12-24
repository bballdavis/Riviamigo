//! Upgrading the built-in dashboards to the revision that links cards: an
//! untouched one is replaced, an edited one keeps its edits and gains links,
//! and a personal copy is left alone. Needs the local TimescaleDB.

mod support;

use riviamigo_api::routes::dashboards::seed_defaults;
use serde_json::{json, Value};
use sqlx::{postgres::PgPoolOptions, PgPool};
use support::TestDatabase;
use uuid::Uuid;

const PREVIOUS_BATTERY: &str = include_str!("../dashboards/baseline-9/battery.json");
const CURRENT_TRIPS: &str = include_str!("../dashboards/trips.json");
const PREVIOUS_CHARGING: &str = include_str!("../dashboards/baseline-9/charging.json");

async fn test_pool() -> (TestDatabase, PgPool) {
    let database = TestDatabase::create("riviamigo_dashboard_baseline_test").await;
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

async fn set_revision_nine(pool: &PgPool, slug: &str, config: &Value) {
    sqlx::query(
        "UPDATE riviamigo.dashboards SET config = $2, baseline_revision = 9
         WHERE slug = $1 AND owner_id IS NULL",
    )
    .bind(slug)
    .bind(config)
    .execute(pool)
    .await
    .unwrap();
}

async fn system_dashboard(pool: &PgPool, slug: &str) -> (Value, i32) {
    sqlx::query_as(
        "SELECT config, baseline_revision FROM riviamigo.dashboards
         WHERE slug = $1 AND owner_id IS NULL",
    )
    .bind(slug)
    .fetch_one(pool)
    .await
    .unwrap()
}

#[tokio::test]
async fn an_edited_built_in_dashboard_keeps_its_edits_and_gains_links() {
    let (_database, pool) = test_pool().await;
    seed_defaults(&pool).await.unwrap();
    let (fresh_battery, revision) = system_dashboard(&pool, "battery").await;
    let (fresh_charging, _) = system_dashboard(&pool, "charging").await;
    assert_eq!(revision, 10);

    // Battery exactly as revision 9 shipped it, Charging with a moved card.
    set_revision_nine(
        &pool,
        "battery",
        &serde_json::from_str(PREVIOUS_BATTERY).unwrap(),
    )
    .await;
    let mut edited: Value = serde_json::from_str(PREVIOUS_CHARGING).unwrap();
    edited["widgets"][0]["layout"]["x"] = json!(11);
    edited["widgets"][0]["title"] = json!("My sessions");
    set_revision_nine(&pool, "charging", &edited).await;

    let owner: Uuid =
        sqlx::query_scalar("INSERT INTO riviamigo.users (email) VALUES ($1) RETURNING id")
            .bind(format!("{}@example.test", Uuid::new_v4().simple()))
            .fetch_one(&pool)
            .await
            .unwrap();
    sqlx::query(
        "INSERT INTO riviamigo.dashboards (id, owner_id, slug, name, is_default, is_locked, config)
         VALUES (gen_random_uuid(), $1, 'charging', 'Charging', FALSE, FALSE, $2)",
    )
    .bind(owner)
    .bind(&edited)
    .execute(&pool)
    .await
    .unwrap();

    seed_defaults(&pool).await.unwrap();

    let (battery, revision) = system_dashboard(&pool, "battery").await;
    assert_eq!((&battery, revision), (&fresh_battery, 10));

    let (charging, revision) = system_dashboard(&pool, "charging").await;
    assert_eq!(revision, 10);
    assert_eq!(charging["widgets"][0]["layout"]["x"], 11);
    assert_eq!(charging["widgets"][0]["title"], "My sessions");
    let links = |config: &Value| {
        config["widgets"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|widget| !widget["options"]["linkedChart"].is_null())
            .count()
    };
    assert!(links(&fresh_charging) > 0);
    assert_eq!(links(&charging), links(&fresh_charging));

    let personal: Value =
        sqlx::query_scalar("SELECT config FROM riviamigo.dashboards WHERE owner_id = $1")
            .bind(owner)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(personal["widgets"], edited["widgets"]);
}

/// Startup removes retired widgets from personal dashboards by id, so a new
/// built-in widget must never reuse one.
#[tokio::test]
async fn a_personal_copy_of_trips_survives_restarts() {
    let (_database, pool) = test_pool().await;
    let owner: Uuid =
        sqlx::query_scalar("INSERT INTO riviamigo.users (email) VALUES ($1) RETURNING id")
            .bind(format!("{}@example.test", Uuid::new_v4().simple()))
            .fetch_one(&pool)
            .await
            .unwrap();
    let mut copy: Value = serde_json::from_str(CURRENT_TRIPS).unwrap();
    copy["widgets"][0]["layout"]["x"] = json!(9);
    sqlx::query(
        "INSERT INTO riviamigo.dashboards (id, owner_id, slug, name, is_default, is_locked, config)
         VALUES (gen_random_uuid(), $1, 'trips', 'Trips', FALSE, FALSE, $2)",
    )
    .bind(owner)
    .bind(&copy)
    .execute(&pool)
    .await
    .unwrap();

    for _ in 0..2 {
        seed_defaults(&pool).await.unwrap();
        let saved: Value =
            sqlx::query_scalar("SELECT config FROM riviamigo.dashboards WHERE owner_id = $1")
                .bind(owner)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(saved["widgets"], copy["widgets"]);
    }
}
