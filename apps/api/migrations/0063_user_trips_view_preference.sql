-- Remembers which card each user last chose to show on the Trips page: the
-- trip map (the default) or the trip charts.
--
-- Additive; nothing existing changes. Forward-only: earlier releases will not
-- start against this database. To go back, restore the backup taken before the
-- upgrade.

ALTER TABLE riviamigo.user_preferences
    ADD COLUMN trips_view text NOT NULL DEFAULT 'map'
        CONSTRAINT user_preferences_trips_view_check CHECK (trips_view IN ('charts', 'map'));
