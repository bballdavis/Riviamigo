-- A place's session fee is charged once per plug-in instead of once per
-- session, so a vehicle that tops itself up while plugged in is no longer
-- charged the fee for each top-up (issue #271).
--
-- `session_fee_per_plug_in_at` marks sessions priced that way. It is added
-- without a default, so existing sessions stay NULL and nothing is rewritten;
-- the worker reprices those with an automatic cost and a fee once at startup.
-- The default set afterwards marks sessions recorded from now on.
--
-- Forward-only: earlier releases will not start against this database. To go
-- back, restore the backup taken before the upgrade.
ALTER TABLE riviamigo.charge_sessions
    ADD COLUMN IF NOT EXISTS session_fee_per_plug_in_at timestamptz;
ALTER TABLE riviamigo.charge_sessions
    ALTER COLUMN session_fee_per_plug_in_at SET DEFAULT now();
