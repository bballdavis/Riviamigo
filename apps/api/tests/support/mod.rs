//! Disposable databases for the database-backed integration tests.
//!
//! Every test that needs its own schema creates it through [`TestDatabase`],
//! which drops the database when the test finishes, whether it passes or
//! panics. Each test crate uses only part of this module.
#![allow(dead_code)]

use std::net::IpAddr;

use sqlx::{Connection, Executor, PgConnection};
use url::{Host, Url};
use uuid::Uuid;

const DEFAULT_DATABASE_URL: &str = "postgresql://riviamigo:devpassword@127.0.0.1:5432/riviamigo";

/// The server the tests run against: `DATABASE_URL`, or the local dev database.
pub fn base_database_url() -> String {
    std::env::var("DATABASE_URL").unwrap_or_else(|_| DEFAULT_DATABASE_URL.into())
}

/// `database_url` pointed at another database on the same server.
pub fn replace_database_name(database_url: &str, database_name: &str) -> String {
    let (prefix, _) = database_url
        .rsplit_once('/')
        .expect("database URL should contain a database name");
    format!("{prefix}/{database_name}")
}

/// Whether `name` is a database these tests create: `riviamigo_`, optional
/// lowercase words each followed by `_`, then `test_` and a 32-digit hex UUID.
/// The SQL pattern [`TEST_DATABASE_PATTERN`] matches the same names.
pub fn is_test_database_name(name: &str) -> bool {
    let Some(rest) = name.strip_prefix("riviamigo_") else {
        return false;
    };
    let Some((qualifier, id)) = rest.rsplit_once("test_") else {
        return false;
    };
    let qualifier_ok = qualifier.is_empty()
        || (qualifier.ends_with('_')
            && !qualifier.starts_with('_')
            && !qualifier.contains("__")
            && qualifier
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_'));
    let id_ok = id.len() == 32
        && id
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte));
    qualifier_ok && id_ok
}

/// PostgreSQL regular expression for [`is_test_database_name`].
pub const TEST_DATABASE_PATTERN: &str = "^riviamigo_([a-z0-9]+_)*test_[0-9a-f]{32}$";

/// A database created for one test and dropped `WITH (FORCE)` when this value
/// is dropped, including while the test unwinds from a panic.
///
/// Keep it alive for the whole test: hold it in the test's app struct, or bind
/// it to a named variable such as `_database` (never `_`, which drops it at
/// once).
pub struct TestDatabase {
    name: String,
    url: String,
    admin_url: String,
}

impl TestDatabase {
    /// Creates `<prefix>_<uuid>` from the server's default template. `prefix`
    /// must end in `test` and start with `riviamigo_` so leftovers stay
    /// recognizable to `pnpm db:drop-test-databases`.
    pub async fn create(prefix: &str) -> Self {
        Self::create_from(prefix, None).await
    }

    /// Like [`TestDatabase::create`], from `template0`, so the database starts
    /// without any extension.
    pub async fn create_empty(prefix: &str) -> Self {
        Self::create_from(prefix, Some("template0")).await
    }

    async fn create_from(prefix: &str, template: Option<&str>) -> Self {
        let name = format!("{prefix}_{}", Uuid::new_v4().simple());
        assert!(
            is_test_database_name(&name),
            "test database prefix {prefix:?} must look like riviamigo_<words_>test"
        );
        let base_url = base_database_url();
        let admin_url = replace_database_name(&base_url, "postgres");
        let template = template
            .map(|template| format!(" TEMPLATE {template}"))
            .unwrap_or_default();

        let mut admin = PgConnection::connect(&admin_url)
            .await
            .expect("admin db connect");
        admin
            .execute(sqlx::AssertSqlSafe(format!(
                "CREATE DATABASE \"{name}\"{template}"
            )))
            .await
            .expect("create test database");
        // From here on the database exists, so the guard owns it before
        // anything else can fail.
        let database = Self {
            url: replace_database_name(&base_url, &name),
            name,
            admin_url,
        };
        admin.close().await.expect("close admin connection");
        database
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn url(&self) -> &str {
        &self.url
    }
}

/// Set to any value to leave test databases in place when they go out of scope.
///
/// Dropping a database while other tests are creating theirs can stall for
/// about a minute on a TimescaleDB server, so CI sets this and throws the
/// whole server away afterwards. Use `pnpm db:drop-test-databases` to clear
/// databases a local run left behind.
pub const KEEP_DATABASES_ENV: &str = "RIVIAMIGO_TEST_KEEP_DATABASES";

impl Drop for TestDatabase {
    fn drop(&mut self) {
        if std::env::var_os(KEEP_DATABASES_ENV).is_some() {
            return;
        }
        let admin_url = self.admin_url.clone();
        let name = self.name.clone();
        // This runs inside the test's Tokio runtime, which cannot block on a
        // second runtime on its own thread, so the drop gets a thread and
        // runtime of its own. Joining it means the test does not finish while
        // its database still exists.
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
            // A second panic while the test is already unwinding would abort
            // the whole test binary, so only report it then.
            if std::thread::panicking() {
                eprintln!("{message}");
            } else {
                panic!("{message}");
            }
        }
    }
}

/// Drops `name` on the server behind `admin_url`, ending its sessions first.
pub async fn drop_database(admin_url: &str, name: &str) -> Result<(), String> {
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

/// Accepts only a `postgres://` or `postgresql://` URL whose host is a loopback
/// address and that does not redirect the connection with a `host` or
/// `hostaddr` query parameter.
pub fn ensure_loopback_database_url(database_url: &str) -> Result<(), String> {
    let url =
        Url::parse(database_url).map_err(|_| "DATABASE_URL is not a valid URL".to_string())?;
    if !matches!(url.scheme(), "postgres" | "postgresql") {
        return Err(format!(
            "DATABASE_URL must be a PostgreSQL URL, not {}",
            url.scheme()
        ));
    }
    if let Some((key, _)) = url
        .query_pairs()
        .find(|(key, _)| key == "host" || key == "hostaddr")
    {
        return Err(format!(
            "DATABASE_URL must not set `{key}`; name the loopback host directly"
        ));
    }
    // `postgresql` is not a special scheme to the URL parser, so an IPv4
    // address arrives as an opaque domain and is parsed here (strictly:
    // shorthand such as `127.1` is refused).
    let loopback = match url.host() {
        Some(Host::Domain(domain)) => {
            domain.eq_ignore_ascii_case("localhost")
                || domain
                    .parse::<IpAddr>()
                    .is_ok_and(|address| address.is_loopback())
        }
        Some(Host::Ipv4(address)) => IpAddr::V4(address).is_loopback(),
        Some(Host::Ipv6(address)) => IpAddr::V6(address).is_loopback(),
        None => false,
    };
    if loopback {
        Ok(())
    } else {
        Err(format!(
            "refusing to touch databases on {}: only loopback hosts are allowed",
            url.host_str().unwrap_or("an unnamed host")
        ))
    }
}
