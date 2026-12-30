//! Upgrading the built-in charts from 2026.12.9 and 2026.12.10, both at
//! baseline revision 5: the Efficiency by Temperature chart gains a view
//! switch without any stored chart being rewritten. Needs the local TimescaleDB.

mod support;

use riviamigo_api::services::{
    chart_registry::seed_defaults, chart_validation::parse_and_validate_for_slug,
};
use serde_json::{json, Value};
use sqlx::{postgres::PgPoolOptions, PgPool};
use support::TestDatabase;

const SLUG: &str = "efficiency-temperature";

async fn charts(pool: &PgPool) -> Vec<(Option<String>, Value, Option<i32>)> {
    sqlx::query_as(
        "SELECT owner_id::text, config, baseline_revision FROM riviamigo.charts
         WHERE slug = $1 ORDER BY owner_id NULLS FIRST",
    )
    .bind(SLUG)
    .fetch_all(pool)
    .await
    .unwrap()
}

#[tokio::test]
async fn stored_temperature_charts_survive_the_upgrade_and_stay_valid() {
    let database = TestDatabase::create("riviamigo_chart_baseline_test").await;
    let pool = PgPoolOptions::new()
        .max_connections(2)
        .connect(database.url())
        .await
        .expect("db connect");
    sqlx::migrate!("./migrations")
        .run(&pool)
        .await
        .expect("migrate schema");
    seed_defaults(&pool).await.unwrap();

    // The released default has no view, and is what a new installation gets too.
    let mut edited = charts(&pool).await[0].1.clone();
    assert_eq!(edited["sources"][0]["params"], json!({}));
    edited["series"][0]["color"] = json!({ "mode": "token", "token": "emerald" });
    sqlx::query("UPDATE riviamigo.charts SET config = $2 WHERE slug = $1 AND owner_id IS NULL")
        .bind(SLUG)
        .bind(&edited)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "WITH owner AS (
             INSERT INTO riviamigo.users (email) VALUES ('chart@example.test') RETURNING id
         )
         INSERT INTO riviamigo.charts
             (owner_id, slug, name, is_default, is_locked, is_enabled, config, baseline_revision)
         SELECT id, $1, 'Mine', FALSE, FALSE, TRUE, $2, 5 FROM owner",
    )
    .bind(SLUG)
    .bind(&edited)
    .execute(&pool)
    .await
    .unwrap();
    let before = charts(&pool).await;
    assert_eq!(before.len(), 2);

    seed_defaults(&pool).await.unwrap();
    assert_eq!(charts(&pool).await, before);
    for (_, config, revision) in before {
        assert_eq!(revision, Some(5));
        assert!(parse_and_validate_for_slug(SLUG, &config).is_ok());
        // Either copy can take the new setting.
        let mut with_view = config;
        with_view["sources"][0]["params"]["view"] = "bar-line".into();
        assert!(parse_and_validate_for_slug(SLUG, &with_view).is_ok());
    }
}

#[tokio::test]
async fn an_existing_installation_gains_cost_per_mile_and_keeps_its_edited_charts() {
    let database = TestDatabase::create("riviamigo_chart_baseline_test").await;
    let pool = PgPoolOptions::new()
        .max_connections(2)
        .connect(database.url())
        .await
        .expect("db connect");
    sqlx::migrate!("./migrations")
        .run(&pool)
        .await
        .expect("migrate schema");
    seed_defaults(&pool).await.unwrap();
    sqlx::query("DELETE FROM riviamigo.charts WHERE slug = 'cost-per-mile'")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE riviamigo.charts SET name = 'My chart' WHERE slug = $1")
        .bind(SLUG)
        .execute(&pool)
        .await
        .unwrap();

    seed_defaults(&pool).await.unwrap();

    let names: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM riviamigo.charts WHERE slug IN ('cost-per-mile', $1) ORDER BY slug",
    )
    .bind(SLUG)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(names, ["Energy Cost per Mile", "My chart"]);
}
