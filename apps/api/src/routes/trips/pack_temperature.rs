//! Battery pack temperature along a trip's samples.

use chrono::{DateTime, Utc};
use uuid::Uuid;

use super::TripDetailSamples;

#[derive(Debug, Clone, sqlx::FromRow)]
pub(super) struct PackTemperatureRow {
    source_at: DateTime<Utc>,
    cell_temp_avg_c: f64,
    cell_temp_min_c: f64,
    cell_temp_max_c: f64,
}

pub(super) async fn load(
    pool: &sqlx::PgPool,
    vehicle_id: Uuid,
    started_at: DateTime<Utc>,
    ended_at: DateTime<Utc>,
) -> Result<Vec<PackTemperatureRow>, sqlx::Error> {
    sqlx::query_as::<_, PackTemperatureRow>(
        "SELECT source_at, cell_temp_avg_c, cell_temp_min_c, cell_temp_max_c
         FROM timeseries.parallax_battery_samples
         WHERE vehicle_id=$1 AND source_at>=$2 AND source_at<=$3 ORDER BY source_at",
    )
    .bind(vehicle_id)
    .bind(started_at - PACK_TEMPERATURE_HOLDS)
    .bind(ended_at)
    .fetch_all(pool)
    .await
}

/// A pack temperature is stored when it moves, and every five minutes while
/// it holds still, so one older than this no longer describes the pack.
const PACK_TEMPERATURE_HOLDS: chrono::Duration = chrono::Duration::minutes(6);

pub(super) fn fill(
    samples: &mut TripDetailSamples,
    rows: &[PackTemperatureRow],
    started_at: DateTime<Utc>,
) {
    let mut next = 0;
    for elapsed in &samples.elapsed_s {
        let at = started_at + chrono::Duration::seconds(i64::from(*elapsed));
        while rows.get(next).is_some_and(|row| row.source_at <= at) {
            next += 1;
        }
        let held = next
            .checked_sub(1)
            .map(|index| &rows[index])
            .filter(|row| at - row.source_at <= PACK_TEMPERATURE_HOLDS);
        samples
            .pack_temp_avg_c
            .push(held.map(|row| row.cell_temp_avg_c));
        samples
            .pack_temp_min_c
            .push(held.map(|row| row.cell_temp_min_c));
        samples
            .pack_temp_max_c
            .push(held.map(|row| row.cell_temp_max_c));
    }
}
