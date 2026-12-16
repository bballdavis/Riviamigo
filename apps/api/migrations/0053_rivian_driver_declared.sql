-- The vehicle's manager has said Riviamigo signs in to Rivian with an
-- Authorized Driver account. Rivian refuses a keyless driver account even the
-- read that lists its role (#201), so `vehicle_runtime_state.rivian_access`
-- stays NULL there. When Rivian has not named the role, this declaration
-- stands in for it: refused background reads are then skipped for a day and
-- the Charging page explains what driver accounts cannot sync. A role Rivian
-- does report always wins. Kept across login refreshes.

ALTER TABLE riviamigo.vehicles
    ADD COLUMN rivian_driver_declared boolean DEFAULT false NOT NULL;
