-- A charging session now runs from when power started flowing to when it
-- stopped, not from the first to the last charger status (issue #137).
--
-- The detector opens a session on a charging status and used to close it on a
-- later status or after 30 quiet minutes, so a session could end long after the
-- battery stopped filling: a stale "1 minute remaining" reading held one open
-- for two hours, and a timeout closed another half an hour late. The API now
-- trims each completed session to its last measured power or battery rise.
--
-- `detected_started_at` and `detected_ended_at` keep the window the detector
-- recorded before the first trim, so a trim can be reviewed or undone.
-- `charging_window_checked_at` marks sessions already checked; the worker
-- checks the rest of each vehicle's history in small batches at startup.

ALTER TABLE riviamigo.charge_sessions
    ADD COLUMN IF NOT EXISTS detected_started_at timestamptz,
    ADD COLUMN IF NOT EXISTS detected_ended_at timestamptz,
    ADD COLUMN IF NOT EXISTS charging_window_checked_at timestamptz;

CREATE INDEX IF NOT EXISTS charge_sessions_window_unchecked_idx
    ON riviamigo.charge_sessions (vehicle_id, started_at)
    WHERE charging_window_checked_at IS NULL AND ended_at IS NOT NULL;

-- Rivian-billed networks were recognised only by an exact vendor name, so a
-- session from "Rivian Adventure Network" or "ELECTRIFY_AMERICA" was priced
-- from the cost profile instead of what Rivian billed. Mark those sessions as
-- network sessions; the worker reprices them at startup.
UPDATE riviamigo.charge_sessions
SET is_rivian_network = true
WHERE is_rivian_network IS DISTINCT FROM true
  AND network_vendor IS NOT NULL
  AND regexp_replace(lower(network_vendor), '[^a-z0-9]', '', 'g')
      ~ '^(rivian|electrifyamerica|electrifycanada|evgo|chargepoint|tesla|ionna)';
