//! The demo vehicle's drive data.

use chrono::{DateTime, Utc};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use crate::errors::AppError;

/// What each trip was like: two drivers, a couple of towing trips, a battery
/// that warms up as it is driven, regen held back on the colder ones, and
/// navigation plans that came out close.
pub(super) async fn seed(
    tx: &mut Transaction<'_, Postgres>,
    vehicle_id: Uuid,
    anchor: DateTime<Utc>,
) -> Result<(), AppError> {
    for statement in [
        // The second driver has no name yet, as every driver starts out.
        "INSERT INTO riviamigo.vehicle_drivers
             (vehicle_id, profile_hash, name, created_at, last_seen_at)
         VALUES ($1, 'demo-driver-1', 'Alex', $2::timestamptz - interval '20 days', $2),
                ($1, 'demo-driver-2', NULL, $2::timestamptz - interval '19 days', $2)",
        "WITH numbered AS (
             SELECT id, row_number() OVER (ORDER BY started_at, id) AS n
             FROM riviamigo.trips WHERE vehicle_id = $1 AND started_at < $2::timestamptz
         )
         UPDATE riviamigo.trips t
         SET drive_mode = CASE WHEN n % 11 = 0 THEN 'towing' ELSE t.drive_mode END,
             efficiency_wh_per_mile = t.efficiency_wh_per_mile * CASE WHEN n % 11 = 0 THEN 1.9 ELSE 1 END,
             energy_wh = t.energy_wh * CASE WHEN n % 11 = 0 THEN 1.9 ELSE 1 END,
             trailer_connected = n % 11 = 0,
             trailer_source = 'vehicle',
             driver_id = (SELECT d.id FROM riviamigo.vehicle_drivers d
                          WHERE d.vehicle_id = t.vehicle_id
                          ORDER BY d.created_at OFFSET (n % 3 = 0)::int LIMIT 1),
             driver_source = 'vehicle',
             pack_temp_avg_c = t.outside_temp_c * 0.5 + 12,
             pack_temp_min_c = t.outside_temp_c * 0.5 + 8,
             pack_temp_max_c = t.outside_temp_c * 0.5 + 16,
             accel_limited_cold_seconds = 0,
             regen_limited_cold_seconds = CASE WHEN t.outside_temp_c < 11 THEN 540 ELSE 0 END,
             power_limited_cold_seconds = 0
         FROM numbered WHERE numbered.id = t.id",
        "UPDATE riviamigo.trips t
         SET plan_at = t.started_at,
             plan_start_soc = t.soc_start,
             plan_arrival_soc = t.soc_end + CASE WHEN extract(day FROM t.started_at)::int % 2 = 0 THEN 1 ELSE -2 END,
             plan_energy_kwh = t.energy_wh / 1000
                 * CASE WHEN extract(day FROM t.started_at)::int % 2 = 0 THEN 0.94 ELSE 1.07 END,
             plan_distance_mi = t.distance_miles,
             plan_driven_mi = t.distance_miles,
             plan_used_kwh = t.energy_wh / 1000
         WHERE t.vehicle_id = $1 AND t.started_at < $2::timestamptz AND t.distance_miles > 10",
        "INSERT INTO timeseries.parallax_battery_samples
             (vehicle_id, source_at, received_at, cell_temp_avg_c, cell_temp_min_c, cell_temp_max_c)
         SELECT t.vehicle_id, at, at, warmth, warmth - 2, warmth + 2
         FROM riviamigo.trips t
         CROSS JOIN LATERAL generate_series(t.started_at, t.ended_at, interval '5 minutes') AS at
         CROSS JOIN LATERAL (
             SELECT t.outside_temp_c * 0.5 + 10
                 + 4 * extract(epoch FROM at - t.started_at) / nullif(t.duration_seconds, 0) AS warmth
         ) AS battery
         WHERE t.vehicle_id = $1 AND t.started_at < $2::timestamptz
         ON CONFLICT DO NOTHING",
        // The reports behind the figures above, so settling a trip again (after
        // a user takes back a correction) gives the same answer.
        "INSERT INTO timeseries.vehicle_drive_state_changes
             (vehicle_id, signal, source, source_at, received_at, value)
         SELECT t.vehicle_id, state.signal, 'parallax', state.at, state.at, state.value
         FROM riviamigo.trips t
         CROSS JOIN LATERAL (VALUES
             ('trailer', t.started_at, t.trailer_connected::text),
             ('driver', t.started_at, t.driver_id::text),
             ('accel_limited_cold', t.started_at, 'false'),
             ('power_limited_cold', t.started_at, 'false'),
             ('regen_limited_cold', t.started_at, (t.regen_limited_cold_seconds > 0)::text),
             ('regen_limited_cold',
              t.started_at + make_interval(secs => nullif(t.regen_limited_cold_seconds, 0)), 'false')
         ) AS state(signal, at, value)
         WHERE t.vehicle_id = $1 AND t.started_at < $2::timestamptz AND state.at IS NOT NULL",
        "INSERT INTO timeseries.parallax_trip_plan_samples
             (vehicle_id, source_at, received_at, active, start_soc, arrival_soc, energy_kwh, distance_m)
         SELECT vehicle_id, plan_at, plan_at, true, plan_start_soc, plan_arrival_soc,
                plan_energy_kwh, plan_distance_mi * 1609.344
         FROM riviamigo.trips
         WHERE vehicle_id = $1 AND plan_at < $2::timestamptz
         UNION ALL
         SELECT vehicle_id, ended_at, ended_at, false, NULL, NULL, NULL, NULL
         FROM riviamigo.trips
         WHERE vehicle_id = $1 AND plan_at < $2::timestamptz",
    ] {
        sqlx::query(statement)
            .bind(vehicle_id)
            .bind(anchor)
            .execute(&mut **tx)
            .await?;
    }
    Ok(())
}
