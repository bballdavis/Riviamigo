-- OTA download and install progress (issue #230).
--
-- Forward-only: once applied, 2026.12.7 and earlier will not start against
-- this database (the migration ledger is ahead of them). To go back, restore
-- the backup taken before the upgrade.
--
-- Rivian's vehicleState feed carries OTA progress, install readiness, the
-- install duration and type, an install time, and the git hash of the
-- installed and the available build. Every column is nullable with no
-- default, so adding them does not rewrite the telemetry hypertable and
-- existing rows read as "not reported".
ALTER TABLE timeseries.telemetry
    ADD COLUMN IF NOT EXISTS ota_download_progress integer,
    ADD COLUMN IF NOT EXISTS ota_install_progress integer,
    ADD COLUMN IF NOT EXISTS ota_install_ready text,
    ADD COLUMN IF NOT EXISTS ota_install_duration_min integer,
    ADD COLUMN IF NOT EXISTS ota_install_type text,
    ADD COLUMN IF NOT EXISTS ota_install_time bigint,
    ADD COLUMN IF NOT EXISTS ota_current_version_git_hash text,
    ADD COLUMN IF NOT EXISTS ota_available_version_git_hash text;

ALTER TABLE riviamigo.vehicle_latest_status
    ADD COLUMN IF NOT EXISTS ota_download_progress integer,
    ADD COLUMN IF NOT EXISTS ota_install_progress integer,
    ADD COLUMN IF NOT EXISTS ota_install_ready text,
    ADD COLUMN IF NOT EXISTS ota_install_duration_min integer,
    ADD COLUMN IF NOT EXISTS ota_install_type text,
    ADD COLUMN IF NOT EXISTS ota_install_time bigint,
    ADD COLUMN IF NOT EXISTS ota_current_version_git_hash text,
    ADD COLUMN IF NOT EXISTS ota_available_version_git_hash text,
    -- When a frame last carried any OTA value. `ts` moves with every frame,
    -- so it cannot date the OTA values.
    ADD COLUMN IF NOT EXISTS ota_ts timestamptz;

-- Rivian can re-ship a build under the same version number. The git hash
-- tells the two apart; NULL means the hash was not reported.
ALTER TABLE riviamigo.software_versions
    ADD COLUMN IF NOT EXISTS git_hash text;

-- The Parallax `ota.deployment.state` topic: the firmware deployment's
-- installed and target versions, phase, progress, schedule, and what is
-- blocking an install. One row per distinct payload, like the other
-- Parallax sample tables (migration 0003).
CREATE TABLE IF NOT EXISTS timeseries.parallax_ota_samples (
    vehicle_id uuid NOT NULL REFERENCES riviamigo.vehicles(id) ON DELETE CASCADE,
    source_at timestamptz NOT NULL,
    received_at timestamptz NOT NULL,
    payload_hash bytea NOT NULL,
    status text,
    update_in_progress boolean NOT NULL DEFAULT false,
    download_progress integer,
    install_progress integer,
    time_remaining_s integer,
    install_duration_min integer,
    install_time_of_day_min integer,
    install_ready boolean,
    last_install_result text,
    deployment_intent text,
    pending_reasons text[] NOT NULL DEFAULT '{}'::text[],
    current_version text,
    current_git_hash text,
    available_version text,
    available_git_hash text,
    schema_version integer NOT NULL DEFAULT 1,
    PRIMARY KEY (vehicle_id, payload_hash)
);
CREATE INDEX IF NOT EXISTS parallax_ota_vehicle_source_idx
    ON timeseries.parallax_ota_samples (vehicle_id, source_at DESC);
