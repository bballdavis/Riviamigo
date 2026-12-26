-- Drive data from Parallax, and two corrections to what was read before.
--
-- Forward-only: once applied, earlier releases will not start against this
-- database (the migration ledger is ahead of them). To go back, restore the
-- backup taken before the upgrade.

-- 1. Parked energy: climate and vehicle systems were read from each other's
-- field, so every stored row has them the wrong way round. Each column's
-- values are right for the other name, so the names swap and no row is
-- rewritten.
ALTER TABLE timeseries.parallax_parked_energy_samples
    RENAME COLUMN vehicle_systems_kwh TO swap_kwh;
ALTER TABLE timeseries.parallax_parked_energy_samples
    RENAME COLUMN climate_kwh TO vehicle_systems_kwh;
ALTER TABLE timeseries.parallax_parked_energy_samples
    RENAME COLUMN swap_kwh TO climate_kwh;
ALTER TABLE timeseries.parallax_parked_energy_samples
    RENAME COLUMN vehicle_systems_range_impact_km TO swap_km;
ALTER TABLE timeseries.parallax_parked_energy_samples
    RENAME COLUMN climate_range_impact_km TO vehicle_systems_range_impact_km;
ALTER TABLE timeseries.parallax_parked_energy_samples
    RENAME COLUMN swap_km TO climate_range_impact_km;

-- 2. Charge sessions: the stored "pack energy" is the pack's capacity (about
-- the same on every session, whatever was added). It keeps its values under
-- the right name; energy into the pack gets its own columns, filled from the
-- charge breakdown.
ALTER TABLE riviamigo.charge_sessions
    RENAME COLUMN parallax_pack_energy_kwh TO parallax_pack_capacity_kwh;
ALTER TABLE riviamigo.charge_sessions
    RENAME COLUMN parallax_pack_energy_observed_at TO parallax_pack_capacity_observed_at;
ALTER TABLE riviamigo.charge_sessions
    ADD COLUMN parallax_pack_energy_kwh double precision,
    ADD COLUMN parallax_pack_energy_observed_at timestamptz;

-- 3. Battery pack temperature, stored when it moves and every few minutes
-- while the vehicle is awake.
CREATE TABLE timeseries.parallax_battery_samples (
    vehicle_id uuid NOT NULL REFERENCES riviamigo.vehicles(id) ON DELETE CASCADE,
    source_at timestamptz NOT NULL,
    received_at timestamptz NOT NULL,
    cell_temp_avg_c double precision NOT NULL,
    cell_temp_min_c double precision NOT NULL,
    cell_temp_max_c double precision NOT NULL,
    schema_version integer NOT NULL DEFAULT 1,
    PRIMARY KEY (vehicle_id, source_at)
);

-- 4. States the vehicle reports only when they change. A value holds until
-- the next row for the same signal and source.
CREATE TABLE timeseries.vehicle_drive_state_changes (
    vehicle_id uuid NOT NULL REFERENCES riviamigo.vehicles(id) ON DELETE CASCADE,
    signal text NOT NULL,
    -- Which feed said so. They are kept apart because either may be silent.
    source text NOT NULL,
    source_at timestamptz NOT NULL,
    received_at timestamptz NOT NULL,
    -- 'true'/'false', or a vehicle_drivers id ('' when nobody is active). Null
    -- from the moment a feed went down: it could no longer tell of a change.
    value text,
    PRIMARY KEY (vehicle_id, signal, source, source_at),
    CONSTRAINT vehicle_drive_state_signal_check CHECK (signal IN
        ('accel_limited_cold', 'regen_limited_cold', 'power_limited_cold', 'trailer', 'driver')),
    CONSTRAINT vehicle_drive_state_source_check CHECK (source IN ('parallax', 'vehicle_state'))
);

-- 5. The numbers in the vehicle's own navigation plan. Never a place, an
-- address, a coordinate or a route.
CREATE TABLE timeseries.parallax_trip_plan_samples (
    vehicle_id uuid NOT NULL REFERENCES riviamigo.vehicles(id) ON DELETE CASCADE,
    source_at timestamptz NOT NULL,
    received_at timestamptz NOT NULL,
    -- False when navigation ended; every figure is then null.
    active boolean NOT NULL,
    start_soc double precision,
    -- To the next stop, where a Riviamigo trip ends.
    arrival_soc double precision,
    energy_kwh double precision,
    distance_m double precision,
    duration_s double precision,
    schema_version integer NOT NULL DEFAULT 1,
    PRIMARY KEY (vehicle_id, source_at)
);

-- 6. The people who drive a vehicle. Rivian sends an opaque profile id and no
-- name; only a hash of the id is kept, and the name is the user's own.
CREATE TABLE riviamigo.vehicle_drivers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    vehicle_id uuid NOT NULL REFERENCES riviamigo.vehicles(id) ON DELETE CASCADE,
    profile_hash bytea NOT NULL,
    name text,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (vehicle_id, profile_hash)
);

-- 7. What each trip was like, worked out from the tables above when it ends.
-- Every column is nullable with no default, so adding them rewrites nothing.
ALTER TABLE riviamigo.trips
    ADD COLUMN pack_temp_avg_c double precision,
    ADD COLUMN pack_temp_min_c double precision,
    ADD COLUMN pack_temp_max_c double precision,
    -- Seconds of the trip each limit was on; null when never reported.
    ADD COLUMN accel_limited_cold_seconds integer,
    ADD COLUMN regen_limited_cold_seconds integer,
    ADD COLUMN power_limited_cold_seconds integer,
    ADD COLUMN trailer_connected boolean,
    -- 'vehicle', or 'manual' once a user has corrected it.
    ADD COLUMN trailer_source text,
    ADD COLUMN driver_id uuid REFERENCES riviamigo.vehicle_drivers(id) ON DELETE SET NULL,
    ADD COLUMN driver_source text,
    -- The plan in effect as the trip began, or the first one made during it.
    ADD COLUMN plan_at timestamptz,
    ADD COLUMN plan_start_soc double precision,
    ADD COLUMN plan_arrival_soc double precision,
    ADD COLUMN plan_energy_kwh double precision,
    ADD COLUMN plan_distance_mi double precision,
    -- Driven and used from the plan to the end of the trip.
    ADD COLUMN plan_driven_mi double precision,
    ADD COLUMN plan_used_kwh double precision;

CREATE INDEX trips_driver_idx ON riviamigo.trips (driver_id) WHERE driver_id IS NOT NULL;

-- When the socket last carried anything, a re-sent snapshot included. A gap
-- in it means the feed was down; a sleeping vehicle leaves none.
ALTER TABLE riviamigo.parallax_collector_state ADD COLUMN last_heard_at timestamptz;
