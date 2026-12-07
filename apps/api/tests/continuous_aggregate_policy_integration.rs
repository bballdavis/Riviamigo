mod support;

use sqlx::PgPool;
use support::TestDatabase;

#[tokio::test]
#[ignore = "requires a TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn telemetry_minute_refresh_policy_is_hourly_and_real_time() {
    let database = TestDatabase::create("riviamigo_cagg_policy_test").await;
    let pool = PgPool::connect(database.url())
        .await
        .expect("test db connect");
    sqlx::migrate!("./migrations")
        .run(&pool)
        .await
        .expect("apply migrations");

    let policy: (i64, bool) = sqlx::query_as(
        "SELECT EXTRACT(EPOCH FROM j.schedule_interval)::int8, c.materialized_only \
         FROM timescaledb_information.jobs j \
         JOIN timescaledb_information.continuous_aggregates c \
           ON c.view_schema = j.hypertable_schema \
          AND c.view_name = j.hypertable_name \
         WHERE j.proc_name = 'policy_refresh_continuous_aggregate' \
           AND j.hypertable_schema = 'timeseries' \
           AND j.hypertable_name = 'telemetry_1min'",
    )
    .fetch_one(&pool)
    .await
    .expect("telemetry policy query");

    assert_eq!(policy.0, 60 * 60);
    assert!(!policy.1, "telemetry_1min must preserve its real-time tail");

    pool.close().await;
}
