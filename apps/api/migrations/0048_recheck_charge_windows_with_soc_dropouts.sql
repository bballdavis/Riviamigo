-- Re-check completed charging sessions whose detected (or current) window
-- includes a wake-from-sleep 0% battery_level dropout or driving telemetry.
--
-- Previously, a transient `battery_level = 0` frame followed seconds later by
-- the real SoC was treated as a charging rise, which caused
-- `services::charge_window` to reject an earlier confirmed 0 kW stop and leave
-- the session extended through post-charge driving (issue #137 follow-up).
-- Clearing `charging_window_checked_at` lets the startup trim worker re-trim
-- only affected sessions automatically.

UPDATE riviamigo.charge_sessions cs
SET charging_window_checked_at = NULL
WHERE cs.ended_at IS NOT NULL
  AND cs.charging_window_checked_at IS NOT NULL
  AND EXISTS (
      SELECT 1
      FROM timeseries.telemetry t
      WHERE t.vehicle_id = cs.vehicle_id
        AND t.ts BETWEEN LEAST(COALESCE(cs.detected_started_at, cs.started_at), cs.started_at)
                     AND GREATEST(COALESCE(cs.detected_ended_at, cs.ended_at), cs.ended_at)
        AND (
            (t.battery_level IS NOT NULL AND (t.battery_level <= 0 OR t.battery_level > 100))
            OR lower(COALESCE(t.gear_status, '')) IN ('drive', 'reverse')
            OR t.speed_mph > 1.0
        )
  );
