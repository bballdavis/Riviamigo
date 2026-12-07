mod support;

use riviamigo_api::db::timescale::{
    compare_versions, update_timescaledb_extension, ExtensionUpdate,
};
use sqlx::{Connection, PgConnection, PgPool};
use std::cmp::Ordering;
use support::TestDatabase;

/// The newest version the server offers below its default, if any.
async fn previous_timescale_version(url: &str) -> Option<(String, String)> {
    let mut connection = PgConnection::connect(url).await.expect("connect");
    let default: String = sqlx::query_scalar(
        "SELECT default_version FROM pg_available_extensions WHERE name = 'timescaledb'",
    )
    .fetch_one(&mut connection)
    .await
    .expect("default timescaledb version");
    let versions: Vec<String> = sqlx::query_scalar(
        "SELECT version FROM pg_available_extension_versions WHERE name = 'timescaledb'",
    )
    .fetch_all(&mut connection)
    .await
    .expect("available timescaledb versions");
    connection.close().await.expect("close");
    versions
        .into_iter()
        .filter(|version| compare_versions(version, &default) == Some(Ordering::Less))
        .max_by(|left, right| compare_versions(left, right).unwrap_or(Ordering::Equal))
        .map(|previous| (previous, default))
}

#[tokio::test]
#[ignore = "requires a TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn an_older_timescale_extension_is_updated_and_keeps_its_data() {
    let database = TestDatabase::create_empty("riviamigo_timescale_update_test").await;
    // Every TimescaleDB image ships older libraries; none means the update
    // path cannot be exercised, which must not pass silently.
    let (previous, default) = previous_timescale_version(database.url())
        .await
        .expect("the server offers a timescaledb version below its default");

    // CREATE EXTENSION must open the session so the older library loads.
    let mut connection = PgConnection::connect(database.url())
        .await
        .expect("connect");
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
        "CREATE EXTENSION timescaledb VERSION '{previous}'; \
         CREATE TABLE readings (time timestamptz NOT NULL, value integer NOT NULL); \
         SELECT create_hypertable('readings', 'time', chunk_time_interval => interval '1 day'); \
         INSERT INTO readings \
           SELECT t, 1 FROM generate_series(now() - interval '5 days', now(), interval '1 hour') AS t;"
    )))
    .execute(&mut connection)
    .await
    .expect("create the older extension with a hypertable");
    connection.close().await.expect("close");

    let first = update_timescaledb_extension(database.url())
        .await
        .expect("update the extension");
    assert_eq!(
        first,
        ExtensionUpdate::Updated {
            from: previous,
            to: default.clone(),
        }
    );
    let second = update_timescaledb_extension(database.url())
        .await
        .expect("check the extension again");
    assert_eq!(
        second,
        ExtensionUpdate::Current {
            version: default.clone()
        }
    );

    let pool = PgPool::connect(database.url())
        .await
        .expect("test db connect");
    let (version, rows, chunks): (String, i64, i64) = sqlx::query_as(
        "SELECT (SELECT extversion FROM pg_extension WHERE extname = 'timescaledb'), \
                (SELECT count(*) FROM readings), \
                (SELECT count(*) FROM timescaledb_information.chunks WHERE hypertable_name = 'readings')",
    )
    .fetch_one(&pool)
    .await
    .expect("read the updated database");
    assert_eq!(version, default);
    assert_eq!(rows, 121);
    assert!(
        chunks >= 5,
        "the hypertable keeps its chunks, found {chunks}"
    );
    pool.close().await;
}

#[tokio::test]
#[ignore = "requires a TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn a_database_without_timescale_is_left_alone() {
    let database = TestDatabase::create_empty("riviamigo_timescale_absent_test").await;
    let outcome = update_timescaledb_extension(database.url())
        .await
        .expect("check the extension");
    assert_eq!(outcome, ExtensionUpdate::NotInstalled);
}
