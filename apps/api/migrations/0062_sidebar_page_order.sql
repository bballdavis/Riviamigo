-- The installation-wide order of the sidebar's pages (issue #286).
--
-- No row means the app default, so a new installation and an upgraded one both
-- start there. Kept out of system_config on purpose: that table holds the
-- installation keys, so backups leave it out and a restore would lose the order.
--
-- Page keys are not constrained to a list: a page added or removed by a later
-- release must not invalidate a saved order.
--
-- Additive; nothing existing changes. Forward-only: earlier releases will not
-- start against this database. To go back, restore the backup taken before the
-- upgrade.
CREATE TABLE IF NOT EXISTS riviamigo.sidebar_settings (
    id boolean PRIMARY KEY DEFAULT TRUE CHECK (id),
    page_order text[] NOT NULL CHECK (cardinality(page_order) BETWEEN 1 AND 32),
    updated_by uuid REFERENCES riviamigo.users(id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
