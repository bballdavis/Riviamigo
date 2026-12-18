use anyhow::Result;
use chrono::{DateTime, Utc};
use riviamigo_api::ingestion::worker::{
    software_version_action, OpenSoftwareVersion, SoftwareVersionAction,
};
use sqlx::{postgres::PgPoolOptions, PgPool};
use tracing::info;
use uuid::Uuid;

#[tokio::main]
async fn main() -> std::process::ExitCode {
    riviamigo_api::logging::run(run()).await
}

async fn run() -> Result<()> {
    let database_url = std::env::var("DATABASE_URL").expect("DATABASE_URL must be set");
    let pool = PgPoolOptions::new()
        .max_connections(5)
        .connect(&database_url)
        .await?;

    backfill_software_versions(&pool).await
}

async fn backfill_software_versions(pool: &PgPool) -> Result<()> {
    let vehicles = sqlx::query_scalar!("SELECT id FROM riviamigo.vehicles")
        .fetch_all(pool)
        .await?;

    for vehicle_id in vehicles {
        rebuild_vehicle_versions(pool, vehicle_id).await?;
    }

    Ok(())
}

async fn rebuild_vehicle_versions(pool: &PgPool, vehicle_id: Uuid) -> Result<()> {
    info!(%vehicle_id, "rebuilding software version history");

    sqlx::query!(
        "DELETE FROM riviamigo.software_versions WHERE vehicle_id = $1",
        vehicle_id
    )
    .execute(pool)
    .await?;

    let rows = sqlx::query!(
        r#"SELECT ts, ota_current_version, ota_current_version_git_hash
           FROM timeseries.telemetry
           WHERE vehicle_id = $1 AND ota_current_version IS NOT NULL
           ORDER BY ts ASC"#,
        vehicle_id
    )
    .fetch_all(pool)
    .await?;

    // The same rule the worker applies: a new entry on a version change, or
    // on a different known git hash for the same version. A hash counts only
    // on a row that also carries the version.
    let mut open: Option<(OpenSoftwareVersion, DateTime<Utc>)> = None;

    for row in rows {
        let ts = row.ts;
        match software_version_action(
            open.as_ref().map(|(entry, _)| entry),
            row.ota_current_version.as_deref(),
            row.ota_current_version_git_hash.as_deref(),
        ) {
            SoftwareVersionAction::Keep => {}
            SoftwareVersionAction::FillHash(hash) => {
                if let Some((entry, _)) = open.as_mut() {
                    entry.git_hash = Some(hash);
                }
            }
            SoftwareVersionAction::Open(next) => {
                if let Some((previous, installed_at)) = open.take() {
                    insert_version(pool, vehicle_id, &previous, installed_at, Some(ts)).await?;
                }
                open = Some((next, ts));
            }
        }
    }

    if let Some((entry, installed_at)) = open {
        insert_version(pool, vehicle_id, &entry, installed_at, None).await?;
    }

    Ok(())
}

async fn insert_version(
    pool: &PgPool,
    vehicle_id: Uuid,
    entry: &OpenSoftwareVersion,
    installed_at: DateTime<Utc>,
    observed_until: Option<DateTime<Utc>>,
) -> Result<()> {
    sqlx::query!(
        r#"INSERT INTO riviamigo.software_versions
           (vehicle_id, version, git_hash, installed_at, observed_until)
           VALUES ($1, $2, $3, $4, $5)"#,
        vehicle_id,
        entry.version,
        entry.git_hash,
        installed_at,
        observed_until,
    )
    .execute(pool)
    .await?;
    Ok(())
}
