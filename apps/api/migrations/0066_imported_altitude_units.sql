-- Correct altitude that Home Assistant imports stored in the wrong unit
-- (issue #301).
--
-- Hourly statistics were read as meters. Home Assistant answered in miles when
-- the same import asked for the odometer or range, and otherwise in the
-- altitude sensor's own unit, which is feet on a US system. Only those hourly
-- rows can be wrong: they sit at half past the hour, before the import's first
-- altitude from detailed history, where any unit but meters was refused.
--
-- The unit was not recorded and this cannot be undone, so an import is only
-- converted on clear evidence and otherwise left alone:
--   miles: miles were asked for, and the values are as small as miles are;
--   feet:  readings known to be in meters, taken within hours of the imported
--          ones, are all about 3.28 times lower, and whoever imported them
--          has not chosen metric units.
-- Altitude is in no rollup.

DO $$
DECLARE
    import record;
    first_detailed timestamptz;
    last_hourly record;
    hourly record;
    nearby record;
    miles boolean;
BEGIN
    FOR import IN
        SELECT id, vehicle_id, range_start, range_end,
               metrics && ARRAY['odometer_miles', 'distance_to_empty_mi'] AS asked_for_miles,
               EXISTS (SELECT 1 FROM riviamigo.user_preferences
                       WHERE user_id = created_by
                         AND (unit_mode = 'metric' OR custom_altitude_unit = 'meters'
                              OR distance_unit = 'kilometers' OR temperature_unit = 'celsius')) AS prefers_metric
        FROM riviamigo.history_imports
        WHERE source = 'home_assistant' AND 'altitude_m' = ANY (metrics)
          AND COALESCE(options->>'use_statistics', 'true') <> 'false'
          AND range_start IS NOT NULL AND range_end IS NOT NULL
    LOOP
        SELECT min(ts) INTO first_detailed
        FROM timeseries.telemetry
        WHERE vehicle_id = import.vehicle_id AND import_id = import.id
          AND ts BETWEEN import.range_start AND import.range_end
          AND altitude_m IS NOT NULL
          AND extract(minute FROM ts AT TIME ZONE 'UTC') <> 30;

        -- Detailed history can also start at half past, so the last of these
        -- rows may be one of its readings, in meters.
        SELECT ts, altitude_m INTO last_hourly
        FROM timeseries.telemetry
        WHERE vehicle_id = import.vehicle_id AND import_id = import.id
          AND ts BETWEEN import.range_start AND import.range_end
          AND ts < COALESCE(first_detailed, 'infinity')
          AND altitude_m IS NOT NULL
          AND extract(minute FROM ts AT TIME ZONE 'UTC') = 30
        ORDER BY ts DESC LIMIT 1;
        CONTINUE WHEN last_hourly.ts IS NULL;

        SELECT count(*) AS readings,
               avg((altitude_m BETWEEN -0.3 AND 5.6)::int) AS fit_miles,
               percentile_cont(0.5) WITHIN GROUP (ORDER BY altitude_m) AS middle
        INTO hourly
        FROM timeseries.telemetry
        WHERE vehicle_id = import.vehicle_id AND import_id = import.id
          AND ts BETWEEN import.range_start AND import.range_end
          AND ts < last_hourly.ts
          AND altitude_m IS NOT NULL
          AND extract(minute FROM ts AT TIME ZONE 'UTC') = 30;
        IF hourly.readings = 0 THEN
            hourly.fit_miles := (last_hourly.altitude_m BETWEEN -0.3 AND 5.6)::int;
            hourly.middle := last_hourly.altitude_m;
        END IF;

        -- Each hourly row beside the closest hour, within 6, of readings known
        -- to be in meters: collected by Riviamigo, or from detailed history.
        WITH meters AS (
            SELECT date_trunc('hour', ts, 'UTC') + interval '30 minutes' AS hour,
                   percentile_cont(0.5) WITHIN GROUP (ORDER BY altitude_m) AS altitude
            FROM timeseries.telemetry
            WHERE vehicle_id = import.vehicle_id AND altitude_m IS NOT NULL
              AND ts BETWEEN import.range_start - interval '7 hours'
                         AND import.range_end + interval '7 hours'
              AND (import_id IS NULL
                   OR (extract(minute FROM ts AT TIME ZONE 'UTC') <> 30
                       AND import_id IN (SELECT id FROM riviamigo.history_imports
                                         WHERE source = 'home_assistant')))
            GROUP BY 1
        ), pairs AS (
            SELECT DISTINCT ON (telemetry.ts)
                   telemetry.altitude_m AS imported, meters.altitude AS known
            FROM timeseries.telemetry
            CROSS JOIN generate_series(-6, 6) AS away
            JOIN meters ON meters.hour = date_trunc('hour', telemetry.ts, 'UTC')
                                         + interval '30 minutes' + away * interval '1 hour'
            WHERE telemetry.vehicle_id = import.vehicle_id AND telemetry.import_id = import.id
              AND telemetry.ts BETWEEN import.range_start AND import.range_end
              AND telemetry.ts < COALESCE(first_detailed, 'infinity')
              AND telemetry.altitude_m IS NOT NULL
              AND extract(minute FROM telemetry.ts AT TIME ZONE 'UTC') = 30
            ORDER BY telemetry.ts, abs(away)
        )
        SELECT count(*) AS pairs,
               COALESCE(avg((abs(imported * 1609.344 - known) <= abs(imported - known))::int), 1) AS like_miles,
               COALESCE(avg((known >= 50 AND imported / NULLIF(known, 0) BETWEEN 3.1 AND 3.45)::int), 0) AS like_feet
        INTO nearby
        FROM pairs;

        IF import.asked_for_miles AND hourly.fit_miles >= 0.9 AND nearby.like_miles >= 0.5 THEN
            miles := true;
        ELSIF NOT import.prefers_metric AND first_detailed IS NULL
              AND nearby.pairs >= 3 AND nearby.like_feet >= 0.8 THEN
            miles := false;
        ELSE
            CONTINUE;
        END IF;

        UPDATE timeseries.telemetry
        SET altitude_m = altitude_m * CASE WHEN miles THEN 1609.344 ELSE 0.3048 END
        WHERE vehicle_id = import.vehicle_id AND import_id = import.id
          AND ts BETWEEN import.range_start AND import.range_end
          AND ts < COALESCE(first_detailed, 'infinity')
          AND altitude_m IS NOT NULL
          AND extract(minute FROM ts AT TIME ZONE 'UTC') = 30
          AND (NOT miles
               OR (altitude_m BETWEEN -0.3 AND 5.6
                   AND (ts < last_hourly.ts OR abs(altitude_m - hourly.middle) <= 0.5)));
    END LOOP;
END $$;
