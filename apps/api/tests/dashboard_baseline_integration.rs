//! Upgrading the built-in dashboards from revision 9 (2026.12.9), 10
//! (2026.12.10), 11 (2026.12.11), and 12 (2026.12.12): an untouched one is replaced, an edited one keeps its edits
//! and gains only the links new since its revision, and a personal copy is
//! left alone. Needs the local TimescaleDB.

mod support;

use riviamigo_api::routes::dashboards::seed_defaults;
use serde_json::{json, Value};
use sqlx::{postgres::PgPoolOptions, PgPool};
use support::TestDatabase;
use uuid::Uuid;

const PREVIOUS_BATTERY: &str = include_str!("../dashboards/baseline-9/battery.json");
const CURRENT_TRIPS: &str = include_str!("../dashboards/trips.json");
const PREVIOUS_CHARGING: &str = include_str!("../dashboards/baseline-9/charging.json");
const RELEASED_CHARGING: &str = include_str!("../dashboards/baseline-10/charging.json");
const RELEASED_TRIPS: &str = include_str!("../dashboards/baseline-10/trips.json");
const TRIPS_ELEVEN: &str = include_str!("../dashboards/baseline-11/trips.json");
const TRIPS_TWELVE: &str = include_str!("../dashboards/baseline-12/trips.json");
const DC_CARD: &str = "d4000004-0000-0000-0000-000000000010";
const ENERGY_CARD: &str = "d4000004-0000-0000-0000-000000000002";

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

async fn set_revision(pool: &PgPool, revision: i32, slug: &str, config: &Value) {
    sqlx::query(
        "UPDATE riviamigo.dashboards SET config = $2, baseline_revision = $3
         WHERE slug = $1 AND owner_id IS NULL",
    )
    .bind(slug)
    .bind(config)
    .bind(revision)
    .execute(pool)
    .await
    .unwrap();
}

fn widget<'a>(config: &'a Value, id: &str) -> &'a Value {
    config["widgets"]
        .as_array()
        .unwrap()
        .iter()
        .find(|widget| widget["id"] == id)
        .unwrap()
}

/// Widget definitions from the top of the page down.
fn page_order(config: &Value) -> Vec<String> {
    let mut widgets = config["widgets"].as_array().unwrap().clone();
    widgets.sort_by_key(|widget| widget["layout"]["y"].as_i64());
    widgets
        .iter()
        .map(|widget| widget["definitionId"].as_str().unwrap().to_owned())
        .filter(|definition| definition.starts_with("trips.") || definition == "catalog")
        .collect()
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
    assert_eq!(revision, 13);

    // Battery exactly as revision 9 shipped it, Charging with a moved card.
    set_revision(
        &pool,
        9,
        "battery",
        &serde_json::from_str(PREVIOUS_BATTERY).unwrap(),
    )
    .await;
    let mut edited: Value = serde_json::from_str(PREVIOUS_CHARGING).unwrap();
    edited["widgets"][0]["layout"]["x"] = json!(11);
    edited["widgets"][0]["title"] = json!("My sessions");
    set_revision(&pool, 9, "charging", &edited).await;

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
    assert_eq!((&battery, revision), (&fresh_battery, 13));

    let (charging, revision) = system_dashboard(&pool, "charging").await;
    assert_eq!(revision, 13);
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

#[tokio::test]
async fn an_upgrade_from_revision_ten_adds_only_what_is_new() {
    let (_database, pool) = test_pool().await;
    seed_defaults(&pool).await.unwrap();
    let (fresh_charging, _) = system_dashboard(&pool, "charging").await;
    let (fresh_trips, _) = system_dashboard(&pool, "trips").await;
    assert_eq!(
        page_order(&fresh_trips),
        ["catalog", "trips.map", "trips.table"]
    );
    assert_eq!(
        widget(&fresh_charging, DC_CARD)["options"]["linkedChart"]["chartSlug"],
        "charging-curve-analysis"
    );
    let released_charging: Value = serde_json::from_str(RELEASED_CHARGING).unwrap();
    let released_trips: Value = serde_json::from_str(RELEASED_TRIPS).unwrap();

    // Untouched rows take the new default.
    set_revision(&pool, 10, "charging", &released_charging).await;
    set_revision(&pool, 10, "trips", &released_trips).await;
    seed_defaults(&pool).await.unwrap();
    assert_eq!(
        system_dashboard(&pool, "charging").await,
        (fresh_charging.clone(), 13)
    );
    assert_eq!(
        system_dashboard(&pool, "trips").await,
        (fresh_trips.clone(), 13)
    );

    // Edited rows: a removed link stays removed, and Trips keeps its order.
    let mut edited_charging = released_charging.clone();
    for card in edited_charging["widgets"].as_array_mut().unwrap() {
        if card["id"] == ENERGY_CARD {
            card["options"]
                .as_object_mut()
                .unwrap()
                .remove("linkedChart");
        }
    }
    let mut edited_trips = released_trips.clone();
    edited_trips["widgets"][0]["title"] = json!("My miles");
    set_revision(&pool, 10, "charging", &edited_charging).await;
    set_revision(&pool, 10, "trips", &edited_trips).await;
    seed_defaults(&pool).await.unwrap();

    let (charging, revision) = system_dashboard(&pool, "charging").await;
    assert_eq!(revision, 13);
    let mut expected = edited_charging.clone();
    for card in expected["widgets"].as_array_mut().unwrap() {
        if card["id"] == DC_CARD {
            card["options"]["linkedChart"] =
                widget(&fresh_charging, DC_CARD)["options"]["linkedChart"].clone();
        }
    }
    assert_eq!(charging["widgets"], expected["widgets"]);

    let (trips, revision) = system_dashboard(&pool, "trips").await;
    assert_eq!(revision, 13);
    assert_eq!(trips["widgets"], edited_trips["widgets"]);
}

#[tokio::test]
async fn cost_per_mile_leaves_an_untouched_trips_and_stays_on_an_edited_one() {
    let (_database, pool) = test_pool().await;
    seed_defaults(&pool).await.unwrap();
    let (fresh_trips, _) = system_dashboard(&pool, "trips").await;
    let cards = |config: &Value| {
        let widgets = config["widgets"].as_array().unwrap().iter();
        widgets
            .filter(|widget| widget["componentType"] == "sensor")
            .map(|widget| {
                assert_eq!(widget["layout"]["y"], 0, "one row of cards");
                widget["definitionId"].as_str().unwrap().to_owned()
            })
            .collect::<Vec<_>>()
    };
    assert_eq!(
        cards(&fresh_trips),
        [
            "trip_miles",
            "total_trips",
            "avg_efficiency",
            "avg_trip_duration"
        ]
    );
    // The chart is still one of the page's charts.
    assert!(fresh_trips.to_string().contains("\"cost-per-mile\""));

    for (from, source) in [(11, TRIPS_ELEVEN), (12, TRIPS_TWELVE)] {
        let released: Value = serde_json::from_str(source).unwrap();
        set_revision(&pool, from, "trips", &released).await;
        seed_defaults(&pool).await.unwrap();
        assert_eq!(
            system_dashboard(&pool, "trips").await,
            (fresh_trips.clone(), 13)
        );

        let mut edited = released.clone();
        edited["widgets"][0]["title"] = json!("My miles");
        set_revision(&pool, from, "trips", &edited).await;
        seed_defaults(&pool).await.unwrap();
        let (trips, revision) = system_dashboard(&pool, "trips").await;
        assert_eq!(revision, 13);
        assert_eq!(trips["widgets"], edited["widgets"]);
    }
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
