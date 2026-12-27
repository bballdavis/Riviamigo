-- Correct more of the altitude that Home Assistant imports stored in feet
-- (issue #301).
--
-- Migration 0066 converts feet only beside readings taken within 6 hours that
-- are in meters, at 50 m or higher. That misses imports near sea level, and
-- imports followed by a drive or by another import. This one converts an import
-- when all of these hold, and leaves it alone otherwise:
--   The import got detailed history for hours in which altitude changed, but
--   only hourly altitude. Those imports kept detailed altitude in meters and
--   refused every other unit, so Home Assistant's was not in meters.
--   Read as feet, it fits the heights the vehicle keeps going back to: those
--   known in meters up to 60 days before or after. The hourly values still
--   could be in meters, if the sensor was switched to them before the import.
--   No hour of it matches a reading within 6 hours as it is. One that does may
--   be in meters already, as is every import that 0066 converted.
--   Whoever imported it has not chosen metric units.
--
-- An import without detailed history can be undone and run again without
-- losing anything. One that asked for the odometer or range normally came in
-- miles, and is 0066's to judge. Altitude is in no rollup.

DO $$
DECLARE
    import record;
    fit record;
BEGIN
    FOR import IN
        SELECT id, vehicle_id, range_start, range_end
        FROM riviamigo.history_imports
        WHERE source = 'home_assistant' AND 'altitude_m' = ANY (metrics)
          AND NOT metrics && ARRAY['odometer_miles', 'distance_to_empty_mi']
          AND range_start IS NOT NULL AND range_end IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM riviamigo.user_preferences
                          WHERE user_id = created_by
                            AND (unit_mode = 'metric' OR custom_altitude_unit = 'meters'
                                 OR distance_unit = 'kilometers' OR temperature_unit = 'celsius'))
    LOOP
        WITH imported AS (
            SELECT date_trunc('hour', ts, 'UTC') AS hour, altitude_m AS height,
                   extract(minute FROM ts AT TIME ZONE 'UTC') = 30 AS hourly,
                   altitude_m <> lag(altitude_m) OVER (ORDER BY ts) AS changed
            FROM timeseries.telemetry
            WHERE vehicle_id = import.vehicle_id AND import_id = import.id
              AND ts BETWEEN import.range_start AND import.range_end
              AND altitude_m IS NOT NULL
        ), detailed AS (
            -- Hourly statistics sit at minutes 30 and 59. A lone row can be the
            -- state a sensor already had when a request's period began.
            SELECT date_trunc('hour', ts, 'UTC') AS hour
            FROM timeseries.telemetry
            WHERE vehicle_id = import.vehicle_id AND import_id = import.id
              AND ts BETWEEN import.range_start AND import.range_end
              AND extract(minute FROM ts AT TIME ZONE 'UTC') NOT IN (30, 59)
            GROUP BY 1
            HAVING count(*) >= 2
        ), known AS (
            -- In meters, as in 0066: collected by Riviamigo, or detailed.
            SELECT date_trunc('hour', ts, 'UTC') AS hour,
                   percentile_cont(0.5) WITHIN GROUP (ORDER BY altitude_m) AS height
            FROM timeseries.telemetry
            WHERE vehicle_id = import.vehicle_id AND altitude_m IS NOT NULL
              AND ts BETWEEN import.range_start - interval '60 days'
                         AND import.range_end + interval '60 days'
              AND (import_id IS NULL
                   OR (extract(minute FROM ts AT TIME ZONE 'UTC') <> 30
                       AND import_id IN (SELECT id FROM riviamigo.history_imports
                                         WHERE source = 'home_assistant')))
            GROUP BY 1
        ), heights AS (
            SELECT round(height) AS height, count(*) AS hours FROM known GROUP BY 1
        )
        SELECT count(*) AS hours,
               (SELECT count(*) FROM known) AS known_hours,
               bool_and(hourly) AS only_hourly,
               count(*) FILTER (WHERE changed AND hour IN (SELECT hour FROM detailed)) AS refused,
               avg(as_feet) AS as_feet,
               avg(as_meters) AS as_meters,
               EXISTS (SELECT 1
                       FROM imported
                       CROSS JOIN generate_series(-6, 6) AS away
                       JOIN known ON known.hour = imported.hour + away * interval '1 hour'
                       WHERE abs(imported.height - known.height)
                             <= greatest(5, 0.06 * abs(known.height))) AS in_meters
        INTO fit
        FROM imported
        -- The known hours within 5 m, about as far as a parked vehicle's
        -- altitude wanders.
        CROSS JOIN LATERAL (
            SELECT COALESCE(sum(hours) FILTER (WHERE abs(imported.height * 0.3048 - heights.height) <= 5), 0) AS as_feet,
                   COALESCE(sum(hours) FILTER (WHERE abs(imported.height - heights.height) <= 5), 0) AS as_meters
            FROM heights
        ) AS near;

        IF fit.only_hourly AND fit.refused >= 3 AND NOT fit.in_meters
           AND fit.hours >= 24 AND fit.known_hours >= 24
           AND fit.as_feet >= 0.05 * fit.known_hours
           AND fit.as_feet >= 3 * fit.as_meters THEN
            UPDATE timeseries.telemetry
            SET altitude_m = altitude_m * 0.3048
            WHERE vehicle_id = import.vehicle_id AND import_id = import.id
              AND ts BETWEEN import.range_start AND import.range_end
              AND altitude_m IS NOT NULL;
        END IF;
    END LOOP;
END $$;
