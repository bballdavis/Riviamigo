//! Drops databases that integration tests left on a local server: a test
//! binary killed before its cleanup ran, or a run from before tests dropped
//! their own databases. Run it with `pnpm db:drop-test-databases`.
//!
//! It refuses any `DATABASE_URL` whose host is not loopback, matches only
//! names the tests generate (`riviamigo_[<words>_]test_<32 hex digits>`), and
//! skips a database that still has a client session, since that is most
//! likely a test running in another checkout.

mod support;

use sqlx::{Connection, PgConnection};
use support::{
    base_database_url, drop_database, ensure_loopback_database_url, is_test_database_name,
    replace_database_name, TEST_DATABASE_PATTERN,
};

const ACKNOWLEDGEMENT: &str = "RIVIAMIGO_DROP_TEST_DATABASES";

#[tokio::test]
#[ignore = "drops leftover test databases; run `pnpm db:drop-test-databases`"]
async fn drop_leftover_test_databases() {
    if std::env::var(ACKNOWLEDGEMENT).as_deref() != Ok("local-development") {
        eprintln!(
            "skipped: set {ACKNOWLEDGEMENT}=local-development, or run `pnpm db:drop-test-databases`"
        );
        return;
    }
    let base_url = base_database_url();
    if let Err(error) = ensure_loopback_database_url(&base_url) {
        panic!("{error}");
    }
    let admin_url = replace_database_name(&base_url, "postgres");

    let mut admin = PgConnection::connect(&admin_url)
        .await
        .expect("admin db connect");
    let databases: Vec<(String, i64)> = sqlx::query_as(
        "SELECT d.datname, \
                (SELECT count(*) FROM pg_stat_activity a \
                  WHERE a.datid = d.oid AND a.backend_type = 'client backend') \
           FROM pg_database d \
          WHERE d.datname ~ $1 \
          ORDER BY d.datname",
    )
    .bind(TEST_DATABASE_PATTERN)
    .fetch_all(&mut admin)
    .await
    .expect("list test databases");
    admin.close().await.expect("close admin connection");

    let mut dropped = 0;
    let mut in_use = Vec::new();
    for (name, sessions) in databases {
        if !is_test_database_name(&name) {
            continue;
        }
        if sessions > 0 {
            in_use.push(name);
            continue;
        }
        drop_database(&admin_url, &name)
            .await
            .unwrap_or_else(|error| panic!("drop {name}: {error}"));
        dropped += 1;
    }

    println!("dropped {dropped} leftover test database(s)");
    if !in_use.is_empty() {
        println!(
            "kept {} test database(s) with open sessions, probably tests still running: {}",
            in_use.len(),
            in_use.join(", ")
        );
    }
}

#[test]
fn only_generated_test_database_names_match() {
    let id = "0123456789abcdef0123456789abcdef";
    for name in [
        format!("riviamigo_test_{id}"),
        format!("riviamigo_backup_test_{id}"),
        format!("riviamigo_cagg_policy_test_{id}"),
        format!("riviamigo_timescale_update_test_{id}"),
    ] {
        assert!(is_test_database_name(&name), "{name} should match");
    }
    for name in [
        "riviamigo".to_string(),
        "riviamigo_smoke".to_string(),
        "riviamigo_upgrade_amd64".to_string(),
        "postgres".to_string(),
        format!("riviamigo_test_{}", &id[..31]),
        format!("riviamigo_test_{id}0"),
        format!("riviamigo_test_{}", id.to_uppercase()),
        format!("riviamigo_footest_{id}"),
        format!("riviamigo__test_{id}"),
        format!("other_test_{id}"),
        format!("riviamigo_restore_baseline_{id}"),
    ] {
        assert!(!is_test_database_name(&name), "{name} should not match");
    }
}

#[test]
fn only_loopback_database_urls_are_accepted() {
    for url in [
        "postgresql://riviamigo:devpassword@127.0.0.1:5432/riviamigo",
        "postgres://riviamigo@localhost/riviamigo",
        "postgresql://riviamigo@127.0.0.2:55432/riviamigo",
        "postgresql://riviamigo@[::1]:5432/riviamigo",
    ] {
        assert_eq!(ensure_loopback_database_url(url), Ok(()), "{url}");
    }
    for url in [
        "postgresql://riviamigo@timescaledb:5432/riviamigo",
        "postgresql://riviamigo@192.168.1.7:5432/riviamigo",
        "postgresql://riviamigo@10.0.0.1:5432/riviamigo",
        "postgresql://riviamigo@127.1:5432/riviamigo",
        "postgresql://riviamigo@[2001:db8::1]:5432/riviamigo",
        "postgresql://riviamigo@localhost.example.com/riviamigo",
        "postgresql://riviamigo@db.example.com/riviamigo",
        "postgresql://riviamigo@127.0.0.1/riviamigo?host=db.example.com",
        "postgresql://riviamigo@localhost/riviamigo?hostaddr=10.0.0.5",
        "postgresql:///riviamigo",
        "mysql://riviamigo@127.0.0.1/riviamigo",
        "not a url",
    ] {
        assert!(ensure_loopback_database_url(url).is_err(), "{url}");
    }
}
