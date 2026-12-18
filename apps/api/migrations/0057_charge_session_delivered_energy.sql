-- Energy Rivian reports delivered to a charging session, and where it went
-- (issue #234).
--
-- Forward-only: once applied, earlier releases will not start against this
-- database (the migration ledger is ahead of them). To go back, restore the
-- backup taken before the upgrade.
--
-- Rivian reports a charge's delivered energy, split into the battery, battery
-- and cabin heating (thermal), and the rest of the vehicle. Riviamigo kept
-- only a state-of-charge estimate for a completed session. These columns hold
-- the per-session figures; `kwh_added` takes the delivered figure when there
-- is one, and `energy_added_wh` keeps the state-of-charge estimate.
--
-- Rivian's Parallax breakdown is a running total for the whole plug-in, so a
-- session's figures are the increase over that session, not the raw total.
-- `parallax_total_charged_kwh` stays the raw running total the live view
-- shows.
--
-- Every column is nullable with no default, so adding them does not rewrite
-- the table. The worker fills existing sessions in small batches at startup.
ALTER TABLE riviamigo.charge_sessions
    ADD COLUMN IF NOT EXISTS delivered_energy_kwh double precision,
    ADD COLUMN IF NOT EXISTS energy_into_battery_kwh double precision,
    ADD COLUMN IF NOT EXISTS energy_into_thermal_kwh double precision,
    -- 'parallax', 'rivian_history' or 'rivian_live'.
    ADD COLUMN IF NOT EXISTS delivered_energy_source text,
    -- Source time of the newest Rivian reading the figures came from.
    ADD COLUMN IF NOT EXISTS delivered_energy_observed_at timestamptz,
    -- When the session was last checked for Rivian figures.
    ADD COLUMN IF NOT EXISTS delivered_energy_settled_at timestamptz;

CREATE INDEX IF NOT EXISTS charge_sessions_delivered_energy_unsettled_idx
    ON riviamigo.charge_sessions (vehicle_id, started_at)
    WHERE delivered_energy_settled_at IS NULL AND ended_at IS NOT NULL;
