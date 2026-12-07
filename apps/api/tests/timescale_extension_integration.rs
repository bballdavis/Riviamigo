use riviamigo_api::db::timescale::{
    compare_versions, update_timescaledb_extension, ExtensionUpdate,
};
use sqlx::{Connection, Executor, PgConnection, PgPool};
use std::cmp::Ordering;
use uuid::Uuid;

fn replace_database_name(url: &str, database_name: &str) -> String {
    let (prefix, _) = url
        .rsplit_once('/')
        .expect("database URL should contain a database name");
    format!("{prefix}/{database_name}")
}

struct TestDatabase {
    admin: PgPool,
    name: String,
    url: String,
}

impl TestDatabase {
    async fn create(prefix: &str) -> Self {
        let base_db_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
            "postgresql://riviamigo:devpassword@127.0.0.1:5432/riviamigo".into()
        });
        let admin = PgPool::connect(&replace_database_name(&base_db_url, "postgres"))
            .await
            .expect("admin db connect");
        let name = format!("{prefix}_{}", Uuid::new_v4().simple());
        // template0 has no extensions, so the test chooses the starting version.
        admin
            .execute(sqlx::AssertSqlSafe(format!(
                "CREATE DATABASE \"{name}\" TEMPLATE template0"
            )))
            .await
            .expect("create test database");
        let url = replace_database_name(&base_db_url, &name);
        Self { admin, name, url }
    }

    async fn drop(self) {
        self.admin
            .execute(sqlx::AssertSqlSafe(format!(
                "DROP DATABASE \"{}\" WITH (FORCE)",
                self.name
            )))
            .await
            .expect("drop test database");
        self.admin.close().await;
    }
}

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
    let database = TestDatabase::create("riviamigo_timescale_update_test").await;
    // Every TimescaleDB image ships older libraries; none means the update
    // path cannot be exercised, which must not pass silently.
    let (previous, default) = previous_timescale_version(&database.url)
        .await
        .expect("the server offers a timescaledb version below its default");

    // CREATE EXTENSION must open the session so the older library loads.
    let mut connection = PgConnection::connect(&database.url).await.expect("connect");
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

    let first = update_timescaledb_extension(&database.url)
        .await
        .expect("update the extension");
    assert_eq!(
        first,
        ExtensionUpdate::Updated {
            from: previous,
            to: default.clone(),
        }
    );
    let second = update_timescaledb_extension(&database.url)
        .await
        .expect("check the extension again");
    assert_eq!(
        second,
        ExtensionUpdate::Current {
            version: default.clone()
        }
    );

    let pool = PgPool::connect(&database.url)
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
    database.drop().await;
}

#[tokio::test]
#[ignore = "requires a TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn a_database_without_timescale_is_left_alone() {
    let database = TestDatabase::create("riviamigo_timescale_absent_test").await;
    let outcome = update_timescaledb_extension(&database.url)
        .await
        .expect("check the extension");
    assert_eq!(outcome, ExtensionUpdate::NotInstalled);
    database.drop().await;
}
