-- What the vehicle's Rivian account may do. `rivian_access` is the account's
-- role on the vehicle as Rivian lists it: `owner`, or `driver` for an
-- Authorized Driver account, which Rivian refuses owner-level requests such
-- as charge history, wallboxes and the charging schedule. NULL means unknown.
-- `rivian_unavailable_operations` maps a background poll to when Rivian last
-- refused it for this account; the poll is skipped for a day after that on a
-- driver account, or an hour otherwise.

ALTER TABLE riviamigo.vehicle_runtime_state
    ADD COLUMN rivian_access text
        CONSTRAINT vehicle_runtime_state_rivian_access_check
        CHECK (rivian_access IN ('owner', 'driver')),
    ADD COLUMN rivian_access_checked_at timestamp with time zone,
    ADD COLUMN rivian_unavailable_operations jsonb DEFAULT '{}'::jsonb NOT NULL;
