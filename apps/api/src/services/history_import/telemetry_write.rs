//! Write imported rows into `timeseries.telemetry` and refresh the rollups
//! that read it.

use chrono::{DateTime, Duration, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use crate::errors::AppError;

use super::catalog::{MetricKind, METRICS};
use super::normalize::Value;
use super::rows::{ImportMode, Row, NATIVE_GUARD_MINUTES};

/// Rows per insert statement.
pub const WRITE_BATCH_ROWS: usize = 2_000;
/// Telemetry columns stored as integers; imported as numbers and rounded.
const INTEGER_COLUMNS: &[&str] = &["time_to_end_of_charge_min"];

/// The outcome of writing one batch.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct WriteOutcome {
    /// Rows this import wrote or filled in.
    pub written: u64,
    /// Rows left alone because collected telemetry or another import already
    /// has that minute, or (in `fill_gaps` mode) collected telemetry is near.
    pub skipped: u64,
}

/// Insert rows for one import. Collected rows and other imports' rows are
/// never changed. In a minute this import already wrote, a later write's
/// values replace the earlier ones and its gaps keep them, so a minute split
/// across batches ends with the last sample per metric, as within a batch.
///
/// Each statement runs in a transaction that first widens the import's
/// recorded range over the batch and marks its rollups stale, so the range
/// that undo and the rollup refresh use always covers every committed row,
/// even when the job stops or the process dies right after a batch. The same
/// statement locks the import row and requires it to still be `running`, so an
/// import that was marked interrupted (or is being undone) writes nothing more.
pub async fn write_rows(
    pool: &PgPool,
    vehicle_id: Uuid,
    import_id: Uuid,
    mode: ImportMode,
    rows: &[(DateTime<Utc>, Row)],
) -> Result<WriteOutcome, AppError> {
    let mut outcome = WriteOutcome::default();
    for batch in rows.chunks(WRITE_BATCH_ROWS) {
        let (Some(first), Some(last)) = (
            batch.iter().map(|(ts, _)| *ts).min(),
            batch.iter().map(|(ts, _)| *ts).max(),
        ) else {
            continue;
        };
        let mut tx = pool.begin().await?;
        let claimed = sqlx::query(
            "UPDATE riviamigo.history_imports
             SET range_start = LEAST(COALESCE(range_start, $2), $2),
                 range_end = GREATEST(COALESCE(range_end, $3), $3),
                 rollups_pending = TRUE, rollups_generation = rollups_generation + 1,
                 updated_at = now()
             WHERE id = $1 AND status = 'running'",
        )
        .bind(import_id)
        .bind(first)
        .bind(last)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        if claimed == 0 {
            return Err(AppError::Conflict(
                "The import stopped before it finished. Run it again; rows already written are kept and not duplicated."
                    .into(),
            ));
        }
        let written = write_batch(&mut tx, vehicle_id, import_id, mode, batch).await?;
        tx.commit().await?;
        outcome.written += written;
        outcome.skipped += batch.len() as u64 - written;
    }
    Ok(outcome)
}

fn insert_sql() -> String {
    let mut columns = Vec::new();
    let mut unnest_args = Vec::new();
    let mut aliases = Vec::new();
    let mut selects = Vec::new();
    let mut updates = Vec::new();
    for (index, metric) in METRICS.iter().enumerate() {
        let placeholder = index + 4;
        let array_type = match metric.kind {
            MetricKind::Number => "float8[]",
            MetricKind::Text => "text[]",
            MetricKind::Boolean => "boolean[]",
        };
        let column = metric.id;
        columns.push(column.to_string());
        unnest_args.push(format!("${placeholder}::{array_type}"));
        aliases.push(column.to_string());
        if INTEGER_COLUMNS.contains(&column) {
            selects.push(format!("round(u.{column})::integer"));
        } else {
            selects.push(format!("u.{column}"));
        }
        updates.push(format!(
            "{column} = COALESCE(EXCLUDED.{column}, timeseries.telemetry.{column})"
        ));
    }
    format!(
        "INSERT INTO timeseries.telemetry (ts, vehicle_id, import_id, {columns})
         SELECT u.ts, $1, $2, {selects}
         FROM UNNEST($3::timestamptz[], {unnest_args}) AS u(ts, {aliases})
         WHERE NOT $last::boolean OR NOT EXISTS (
             SELECT 1 FROM timeseries.telemetry n
             WHERE n.vehicle_id = $1 AND n.import_id IS NULL
               AND n.ts >= u.ts - interval '{guard} minutes'
               AND n.ts <= u.ts + interval '{guard} minutes'
         )
         ON CONFLICT (vehicle_id, ts) DO UPDATE SET {updates}
         WHERE timeseries.telemetry.import_id = EXCLUDED.import_id
         RETURNING 1",
        columns = columns.join(", "),
        selects = selects.join(", "),
        unnest_args = unnest_args.join(", "),
        aliases = aliases.join(", "),
        updates = updates.join(", "),
        guard = NATIVE_GUARD_MINUTES,
    )
    .replace("$last", &format!("${}", METRICS.len() + 4))
}

async fn write_batch(
    connection: &mut sqlx::PgConnection,
    vehicle_id: Uuid,
    import_id: Uuid,
    mode: ImportMode,
    rows: &[(DateTime<Utc>, Row)],
) -> Result<u64, AppError> {
    if rows.is_empty() {
        return Ok(0);
    }
    let sql = insert_sql();
    let mut query = sqlx::query(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(vehicle_id)
        .bind(import_id)
        .bind(rows.iter().map(|(ts, _)| *ts).collect::<Vec<_>>());
    for metric in METRICS {
        let values = rows.iter().map(|(_, row)| row.get(metric.id));
        query = match metric.kind {
            MetricKind::Number => query.bind(
                values
                    .map(|value| match value {
                        Some(Value::Number(number)) => Some(*number),
                        _ => None,
                    })
                    .collect::<Vec<Option<f64>>>(),
            ),
            MetricKind::Text => query.bind(
                values
                    .map(|value| match value {
                        Some(Value::Text(text)) => Some(text.clone()),
                        _ => None,
                    })
                    .collect::<Vec<Option<String>>>(),
            ),
            MetricKind::Boolean => query.bind(
                values
                    .map(|value| match value {
                        Some(Value::Bool(flag)) => Some(*flag),
                        _ => None,
                    })
                    .collect::<Vec<Option<bool>>>(),
            ),
        };
    }
    let written = query
        .bind(mode == ImportMode::FillGaps)
        .fetch_all(connection)
        .await?
        .len() as u64;
    Ok(written)
}

/// Rebuild the telemetry rollups over a range. Their policies only refresh the
/// last 7 days, so imported history would otherwise never reach them.
pub async fn refresh_rollups(
    pool: &PgPool,
    start: DateTime<Utc>,
    end: DateTime<Utc>,
) -> Result<(), AppError> {
    // Whole days around the range, so the daily rollup's buckets are complete.
    let start = start.date_naive().and_hms_opt(0, 0, 0).unwrap().and_utc();
    let end = (end + Duration::days(1))
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .unwrap()
        .and_utc();
    let end = end.min(Utc::now());
    if end <= start {
        return Ok(());
    }
    for view in ["timeseries.telemetry_1min", "timeseries.odometer_daily"] {
        let sql = format!(
            "CALL refresh_continuous_aggregate('{view}', $1::timestamptz, $2::timestamptz)"
        );
        sqlx::query(sqlx::AssertSqlSafe(sql.as_str()))
            .bind(start)
            .bind(end)
            .execute(pool)
            .await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn insert_sql_binds_every_catalog_column_once() {
        let sql = insert_sql();
        for metric in METRICS {
            assert_eq!(
                sql.matches(&format!("EXCLUDED.{}", metric.id)).count(),
                1,
                "{}",
                metric.id
            );
            // The later write wins; its gaps keep what the import wrote.
            let later_wins = format!(
                "{id} = COALESCE(EXCLUDED.{id}, timeseries.telemetry.{id})",
                id = metric.id
            );
            assert!(sql.contains(&later_wins), "{}", metric.id);
        }
        let last = format!("${}::boolean", METRICS.len() + 4);
        assert!(sql.contains(&last));
        assert!(sql.contains("round(u.time_to_end_of_charge_min)::integer"));
        assert!(sql.contains("WHERE timeseries.telemetry.import_id = EXCLUDED.import_id"));
    }

    /// Native ingestion must replace, not adopt, every column an import can
    /// write; otherwise an imported value would survive in a native row.
    #[test]
    fn native_upsert_replaces_every_importable_column() {
        let sql = crate::ingestion::worker::WRITE_TELEMETRY_SQL;
        assert!(sql.contains("import_id                 = NULL"));
        for metric in METRICS {
            let kept_only_when_native = format!(
                "CASE WHEN timeseries.telemetry.import_id IS NULL THEN timeseries.telemetry.{} END",
                metric.id
            );
            assert!(
                sql.contains(&kept_only_when_native),
                "native upsert would adopt imported `{}`",
                metric.id
            );
        }
        let conflict = sql.split("DO UPDATE").nth(1).unwrap();
        for line in conflict
            .lines()
            .filter(|line| line.contains("timeseries.telemetry."))
        {
            if line.contains("import_id IS NULL") || line.trim_start().starts_with("--") {
                continue;
            }
            panic!("native upsert keeps an old value without checking import_id: {line}");
        }
    }
}
