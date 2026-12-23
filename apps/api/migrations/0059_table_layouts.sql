-- How each user laid out the app's tables in Settings > Tables: the columns
-- shown, their order, and the default sort. Keyed by table id; a table with
-- no entry uses the app default. The API validates each layout before it is
-- stored, and the web app ignores columns it no longer has.

ALTER TABLE riviamigo.user_preferences
    ADD COLUMN table_layouts jsonb DEFAULT '{}'::jsonb NOT NULL
        CONSTRAINT user_preferences_table_layouts_object
        CHECK (jsonb_typeof(table_layouts) = 'object');
