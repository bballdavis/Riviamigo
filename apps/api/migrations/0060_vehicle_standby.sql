-- Rivian's explicit Standby power report is now its own vehicle state (#290).
-- Existing rows keep their state: an earlier 'unknown' period may have been
-- standby or a value that was not recognized, and nothing recorded which.
ALTER TABLE riviamigo.vehicle_state_periods
    DROP CONSTRAINT vehicle_state_periods_state_check,
    ADD CONSTRAINT vehicle_state_periods_state_check
        CHECK (state IN ('drive', 'charging', 'ready', 'sleep', 'standby', 'offline', 'updating', 'unknown'));
