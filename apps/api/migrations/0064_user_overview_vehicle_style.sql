-- Remembers how each user wants the vehicle's doors and tires shown on the
-- Overview: one chip per corner (the default), or labels only when something
-- needs attention.
--
-- Additive; nothing existing changes. Forward-only: earlier releases will not
-- start against this database. To go back, restore the backup taken before the
-- upgrade.

ALTER TABLE riviamigo.user_preferences
    ADD COLUMN overview_vehicle_style text NOT NULL DEFAULT 'chips'
        CONSTRAINT user_preferences_overview_vehicle_style_check
            CHECK (overview_vehicle_style IN ('chips', 'labels'));
