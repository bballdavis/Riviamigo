-- How much of a charging session's cost is the session fee (issue #283), so
-- the breakdown stays right when the place's rates change later.
--
-- NULL means the breakdown is not known, or the cost did not come from a rate
-- (set by hand, billed by Rivian, or free). Zero means a rate priced the
-- session without a fee, as for a top-up on the same plug-in.
--
-- Added without a default, so nothing is rewritten and no stored cost changes.
-- The worker fills the fee for existing sessions at startup, only where
-- pricing the session again gives exactly the stored cost.
--
-- Forward-only: earlier releases will not start against this database. To go
-- back, restore the backup taken before the upgrade.
ALTER TABLE riviamigo.charge_sessions
    ADD COLUMN IF NOT EXISTS session_fee_usd double precision;
