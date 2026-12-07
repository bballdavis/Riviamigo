//! Keeps the database's TimescaleDB extension at the version the server ships.
//!
//! A new TimescaleDB image brings new extension libraries, but an existing
//! database keeps running the version recorded in its catalog until
//! `ALTER EXTENSION timescaledb UPDATE` runs. Images keep only a window of
//! older libraries, so a database left behind eventually stops loading.

use std::str::FromStr;

use sqlx::postgres::PgConnectOptions;
use sqlx::{Connection, PgConnection};

/// How long the update waits for a lock before giving up for this start.
const UPDATE_LOCK_TIMEOUT: &str = "30s";

/// What the startup check found and did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExtensionUpdate {
    /// The database has no TimescaleDB extension; migrations create it.
    NotInstalled,
    /// The installed extension already matches the server's default version.
    Current { version: String },
    /// The installed extension is newer than the server ships. Extensions
    /// cannot be downgraded, so the database needs the newer server image.
    NewerThanServer {
        installed: String,
        available: String,
    },
    /// The extension was updated to the server's default version.
    Updated { from: String, to: String },
}

/// Updates the TimescaleDB extension when the server ships a newer version.
///
/// Call this before any pool opens: sessions that already loaded the old
/// library keep it, and TimescaleDB requires the update to be the first
/// statement of a fresh session.
pub async fn update_timescaledb_extension(database_url: &str) -> anyhow::Result<ExtensionUpdate> {
    let options = PgConnectOptions::from_str(database_url)?;

    // The version check must not load the installed library: once an image
    // stops shipping that version, loading it fails and blocks the update.
    let mut probe = PgConnection::connect_with(
        &options
            .clone()
            .options([("timescaledb.disable_load", "on")]),
    )
    .await?;
    let versions: Option<(String, Option<String>)> = sqlx::query_as(
        "SELECT e.extversion, a.default_version \
         FROM pg_extension e \
         LEFT JOIN pg_available_extensions a ON a.name = e.extname \
         WHERE e.extname = 'timescaledb'",
    )
    .fetch_optional(&mut probe)
    .await?;
    probe.close().await?;

    let Some((installed, available)) = versions else {
        return Ok(ExtensionUpdate::NotInstalled);
    };
    let Some(available) = available else {
        anyhow::bail!("the server does not offer the installed timescaledb extension");
    };
    match compare_versions(&installed, &available) {
        Some(std::cmp::Ordering::Equal) => {
            return Ok(ExtensionUpdate::Current { version: installed });
        }
        Some(std::cmp::Ordering::Greater) => {
            return Ok(ExtensionUpdate::NewerThanServer {
                installed,
                available,
            });
        }
        Some(std::cmp::Ordering::Less) => {}
        None => {
            anyhow::bail!("cannot compare timescaledb versions {installed:?} and {available:?}")
        }
    }

    // Any earlier statement in this session would load the installed
    // version's library, after which the update is refused. The lock timeout
    // stops a busy database from holding startup indefinitely.
    let mut connection =
        PgConnection::connect_with(&options.options([("lock_timeout", UPDATE_LOCK_TIMEOUT)]))
            .await?;
    sqlx::raw_sql("ALTER EXTENSION timescaledb UPDATE")
        .execute(&mut connection)
        .await?;
    let updated: String =
        sqlx::query_scalar("SELECT extversion FROM pg_extension WHERE extname = 'timescaledb'")
            .fetch_one(&mut connection)
            .await?;
    connection.close().await?;
    Ok(ExtensionUpdate::Updated {
        from: installed,
        to: updated,
    })
}

/// Compares `major.minor.patch` versions, ignoring any pre-release suffix.
pub fn compare_versions(left: &str, right: &str) -> Option<std::cmp::Ordering> {
    Some(parse_version(left)?.cmp(&parse_version(right)?))
}

fn parse_version(value: &str) -> Option<(u32, u32, u32)> {
    let mut components = value.split('.');
    let major = components.next()?.parse().ok()?;
    let minor = components.next()?.parse().ok()?;
    let patch = components
        .next()
        .unwrap_or("0")
        .split(|character: char| !character.is_ascii_digit())
        .next()?
        .parse()
        .ok()?;
    Some((major, minor, patch))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cmp::Ordering;

    #[test]
    fn versions_compare_numerically() {
        assert_eq!(compare_versions("2.28.3", "2.32.2"), Some(Ordering::Less));
        assert_eq!(compare_versions("2.32.2", "2.32.2"), Some(Ordering::Equal));
        assert_eq!(
            compare_versions("2.100.0", "2.32.2"),
            Some(Ordering::Greater)
        );
        assert_eq!(
            compare_versions("2.33.0-dev", "2.32.2"),
            Some(Ordering::Greater)
        );
        assert_eq!(compare_versions("2.32", "2.32.0"), Some(Ordering::Equal));
        assert_eq!(compare_versions("next", "2.32.2"), None);
    }
}
