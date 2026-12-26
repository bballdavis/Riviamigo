-- Correct altitude that Home Assistant imports stored in the wrong unit
-- (issue #301).
--
-- Hourly statistics were read as meters. Home Assistant answered in miles when
-- the same import asked for the odometer or range, and otherwise in the
-- altitude sensor's own unit, which is feet on a US system. Only those hourly
-- rows can be wrong: they sit at half past the hour, before the import's first
-- altitude from detailed history, where any unit but meters was refused.
--
-- The unit was not recorded, so each import is judged on what it left behind,
-- and one that cannot be judged is left alone. Altitude is in no rollup.

DO $$
DECLARE
    import record;
    first_detailed timestamptz;
    has_detailed_rows boolean;
    hourly record;
    collected double precision;
    factor double precision;
BEGIN
    FOR import IN
        SELECT id, vehicle_id, range_start, range_end,
               metrics && ARRAY['odometer_miles', 'distance_to_empty_mi'] AS asked_for_miles
        FROM riviamigo.history_imports
        WHERE source = 'home_assistant' AND 'altitude_m' = ANY (metrics)
          AND range_start IS NOT NULL AND range_end IS NOT NULL
    LOOP
        SELECT min(ts) FILTER (WHERE altitude_m IS NOT NULL
                               AND extract(minute FROM ts AT TIME ZONE 'UTC') <> 30),
               COALESCE(bool_or(extract(minute FROM ts AT TIME ZONE 'UTC') NOT IN (30, 59)), false)
        INTO first_detailed, has_detailed_rows
        FROM timeseries.telemetry
        WHERE vehicle_id = import.vehicle_id AND import_id = import.id
          AND ts BETWEEN import.range_start AND import.range_end;

        SELECT count(*) AS readings,
               bool_and(altitude_m BETWEEN -0.3 AND 5.6) AS fits_miles,
               percentile_cont(0.5) WITHIN GROUP (ORDER BY altitude_m) AS middle
        INTO hourly
        FROM timeseries.telemetry
        WHERE vehicle_id = import.vehicle_id AND import_id = import.id
          AND ts BETWEEN import.range_start AND import.range_end
          AND altitude_m IS NOT NULL
          AND extract(minute FROM ts AT TIME ZONE 'UTC') = 30
          AND ts < COALESCE(first_detailed, 'infinity');
        CONTINUE WHEN hourly.readings = 0;

        -- What Riviamigo collected itself around then, always in meters.
        SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY altitude_m) INTO collected
        FROM (SELECT altitude_m FROM timeseries.telemetry
              WHERE vehicle_id = import.vehicle_id AND import_id IS NULL
                AND altitude_m IS NOT NULL
                AND ts BETWEEN import.range_start - interval '30 days'
                           AND import.range_end + interval '30 days'
              ORDER BY ts DESC LIMIT 2000) nearby;

        factor := CASE
            WHEN import.asked_for_miles AND hourly.fits_miles THEN
                -- Near sea level a reading in meters is as small as one in miles.
                CASE WHEN collected IS NULL
                       OR abs(hourly.middle * 1609.344 - collected) <= abs(hourly.middle - collected)
                     THEN 1609.344 END
            WHEN first_detailed IS NOT NULL THEN NULL
            -- Close to what was collected, so already in meters.
            WHEN collected >= 50 AND hourly.middle / collected BETWEEN 0.7 AND 1.4 THEN NULL
            -- Detailed history was read and every altitude in it was refused.
            WHEN has_detailed_rows THEN 0.3048
            WHEN collected >= 50 AND hourly.middle / collected BETWEEN 2.6 AND 4.1 THEN 0.3048
        END;
        CONTINUE WHEN factor IS NULL;

        UPDATE timeseries.telemetry
        SET altitude_m = altitude_m * factor
        WHERE vehicle_id = import.vehicle_id AND import_id = import.id
          AND ts BETWEEN import.range_start AND import.range_end
          AND altitude_m IS NOT NULL
          AND extract(minute FROM ts AT TIME ZONE 'UTC') = 30
          AND ts < COALESCE(first_detailed, 'infinity');
    END LOOP;
END $$;
