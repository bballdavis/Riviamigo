//! Disposable databases for the crate's own database-backed unit tests.
//!
//! The integration tests under `tests/` have a matching guard in
//! `tests/support`; unit tests cannot reach that module, so they use this one.
#![cfg(test)]

use sqlx::{Connection, Executor, PgConnection};
use uuid::Uuid;

const DEFAULT_DATABASE_URL: &str = "postgresql://riviamigo:devpassword@127.0.0.1:5432/riviamigo";

/// A database created for one test and dropped `WITH (FORCE)` when this value
/// is dropped, including while the test unwinds from a panic.
///
/// Bind it to a named variable for the whole test (never `_`, which drops it
/// at once).
pub(crate) struct TestDatabase {
    name: String,
    url: String,
    admin_url: String,
}

impl TestDatabase {
    /// Creates `<prefix>_<uuid>` on the `DATABASE_URL` server (or the local
    /// dev database). Keep `prefix` in the `riviamigo_<words_>test` form, so
    /// `pnpm db:drop-test-databases` recognizes anything left behind.
    pub(crate) async fn create(prefix: &str) -> Self {
        let name = format!("{prefix}_{}", Uuid::new_v4().simple());
        let base_url =
            std::env::var("DATABASE_URL").unwrap_or_else(|_| DEFAULT_DATABASE_URL.into());
        let admin_url = replace_database_name(&base_url, "postgres");

        let mut admin = PgConnection::connect(&admin_url)
            .await
            .expect("connect to the test database administrator");
        admin
            .execute(sqlx::AssertSqlSafe(format!("CREATE DATABASE \"{name}\"")))
            .await
            .expect("create test database");
        // The database exists from here on, so the guard owns it before
        // anything else can fail.
        let database = Self {
            url: replace_database_name(&base_url, &name),
            name,
            admin_url,
        };
        admin
            .close()
            .await
            .expect("close test database administrator");
        database
    }

    pub(crate) fn url(&self) -> &str {
        &self.url
    }
}

impl Drop for TestDatabase {
    fn drop(&mut self) {
        let admin_url = self.admin_url.clone();
        let name = self.name.clone();
        // The test's own Tokio runtime cannot block here, so the drop runs on
        // a thread and runtime of its own. Joining it keeps the test from
        // finishing while its database still exists.
        let outcome = std::thread::spawn(move || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|error| error.to_string())?
                .block_on(drop_database(&admin_url, &name))
        })
        .join()
        .unwrap_or_else(|_| Err("the cleanup thread panicked".into()));

        if let Err(error) = outcome {
            let message = format!(
                "could not drop test database {}: {error}; \
                 run `pnpm db:drop-test-databases` to remove leftovers",
                self.name
            );
            // Panicking again while the test unwinds would abort the whole
            // test binary, so only report it then.
            if std::thread::panicking() {
                eprintln!("{message}");
            } else {
                panic!("{message}");
            }
        }
    }
}

async fn drop_database(admin_url: &str, name: &str) -> Result<(), String> {
    let mut admin = PgConnection::connect(admin_url)
        .await
        .map_err(|error| error.to_string())?;
    admin
        .execute(sqlx::AssertSqlSafe(format!(
            "DROP DATABASE IF EXISTS \"{name}\" WITH (FORCE)"
        )))
        .await
        .map_err(|error| error.to_string())?;
    admin.close().await.map_err(|error| error.to_string())
}

fn replace_database_name(url: &str, name: &str) -> String {
    let (prefix, _) = url
        .rsplit_once('/')
        .expect("database URL should contain a database name");
    format!("{prefix}/{name}")
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn database_exists(admin_url: &str, name: &str) -> bool {
        let mut admin = PgConnection::connect(admin_url).await.unwrap();
        let exists =
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1)")
                .bind(name)
                .fetch_one(&mut admin)
                .await
                .unwrap();
        admin.close().await.unwrap();
        exists
    }

    #[tokio::test]
    #[ignore = "requires a disposable PostgreSQL DATABASE_URL with CREATEDB permission"]
    async fn a_test_that_panics_still_drops_its_database() {
        let (created, receive_created) = tokio::sync::oneshot::channel();
        let failing_test = tokio::spawn(async move {
            let database = TestDatabase::create("riviamigo_guard_test").await;
            created
                .send((database.admin_url.clone(), database.name.clone()))
                .unwrap();
            panic!("the test fails while it holds {}", database.name);
        });

        assert!(failing_test.await.unwrap_err().is_panic());
        let (admin_url, name) = receive_created.await.unwrap();
        assert!(
            !database_exists(&admin_url, &name).await,
            "{name} outlived the test that panicked"
        );
    }
}
