-- A saved chart favorite names a chart by slug. Deleting a personal chart used
-- to leave its favorite behind, so a later chart with the same slug was picked
-- up without being starred. Drop favorites whose chart no longer exists for the
-- account: neither a bundled chart nor one of the account's own charts.
--
-- The charts table is seeded with the bundled charts at every start, so an
-- empty one means it hasn't been seeded yet and nothing is touched.

UPDATE riviamigo.user_preferences AS preferences
SET dashboard_chart_favorites = COALESCE((
        SELECT jsonb_object_agg(favorite.key, favorite.value)
        FROM jsonb_each(preferences.dashboard_chart_favorites) AS favorite
        WHERE jsonb_typeof(favorite.value) <> 'string'
           OR EXISTS (
                SELECT 1
                FROM riviamigo.charts AS chart
                WHERE chart.slug = favorite.value #>> '{}'
                  AND (chart.owner_id IS NULL OR chart.owner_id = preferences.user_id)
           )
    ), '{}'::jsonb),
    updated_at = now()
WHERE EXISTS (SELECT 1 FROM riviamigo.charts WHERE owner_id IS NULL)
  AND EXISTS (
        SELECT 1
        FROM jsonb_each(preferences.dashboard_chart_favorites) AS favorite
        WHERE jsonb_typeof(favorite.value) = 'string'
          AND NOT EXISTS (
                SELECT 1
                FROM riviamigo.charts AS chart
                WHERE chart.slug = favorite.value #>> '{}'
                  AND (chart.owner_id IS NULL OR chart.owner_id = preferences.user_id)
          )
  );
