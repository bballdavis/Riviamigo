-- The view or period each user last picked on a chart's own switch (issue
-- #304), keyed `view:<chart>` or `period:<chart>`. Each keeps the chart's
-- default it was picked over, so changing that default in the chart editor
-- shows it again. A chart with no entry opens in its default.

ALTER TABLE riviamigo.user_preferences
    ADD COLUMN chart_picks jsonb DEFAULT '{}'::jsonb NOT NULL
        CONSTRAINT user_preferences_chart_picks_object
        CHECK (jsonb_typeof(chart_picks) = 'object');
