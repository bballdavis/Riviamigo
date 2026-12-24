//! Upgrading built-in dashboards without discarding an administrator's edits.
//!
//! Revision 10 links cards to their charts and tables. A built-in dashboard
//! that is still exactly the revision 9 one is replaced, as before. One that
//! was edited keeps everything on it, and only gains a default link on a card
//! that has none, where the linked section or table is still there.

use serde_json::Value;
use uuid::Uuid;

const PREVIOUS_REVISION: i32 = 9;

/// The built-in dashboards as revision 9 shipped them, by slug.
fn previous_bundle(slug: &str) -> Option<Value> {
    let source = match slug {
        "dashboard" => include_str!("../../../dashboards/baseline-9/dashboard.json"),
        "battery" => include_str!("../../../dashboards/baseline-9/battery.json"),
        "efficiency" => include_str!("../../../dashboards/baseline-9/efficiency.json"),
        "charging" => include_str!("../../../dashboards/baseline-9/charging.json"),
        "trips" => include_str!("../../../dashboards/baseline-9/trips.json"),
        _ => return None,
    };
    serde_json::from_str(source).ok()
}

/// A card's default link options, and the widget each one points at.
const LINK_OPTIONS: &[(&str, &str)] = &[
    ("linkedChart", "sectionWidgetId"),
    ("linkedTable", "tableWidgetId"),
];

/// `current` with the bundle's default links added to unlinked cards.
pub(super) fn add_default_links(mut current: Value, bundled: &Value) -> Value {
    let Some(widgets) = current.get_mut("widgets").and_then(Value::as_array_mut) else {
        return current;
    };
    let present: Vec<String> = widgets
        .iter()
        .filter_map(|widget| widget["id"].as_str().map(str::to_owned))
        .collect();
    for widget in widgets.iter_mut() {
        let already_linked = LINK_OPTIONS
            .iter()
            .any(|(option, _)| !widget["options"][*option].is_null());
        if already_linked {
            continue;
        }
        // The same card, still showing the same thing.
        let Some(default) = bundled["widgets"].as_array().and_then(|defaults| {
            defaults.iter().find(|default| {
                default["id"] == widget["id"] && default["definitionId"] == widget["definitionId"]
            })
        }) else {
            continue;
        };
        for (option, target) in LINK_OPTIONS {
            let link = &default["options"][*option];
            let target_present = link[*target]
                .as_str()
                .is_some_and(|id| present.iter().any(|other| other == id));
            if !target_present {
                continue;
            }
            if let Some(object) = widget.as_object_mut() {
                let options = object
                    .entry("options")
                    .or_insert_with(|| Value::Object(serde_json::Map::new()));
                if let Some(options) = options.as_object_mut() {
                    options.insert((*option).into(), link.clone());
                }
            }
        }
    }
    current
}

/// Whether two configs hold the same cards in the same places. Only `widgets`
/// and `controls` can be edited; the rest is server metadata.
fn same_content(left: &Value, right: &Value) -> bool {
    left["widgets"] == right["widgets"] && left["controls"] == right["controls"]
}

/// Carries an edited revision 9 dashboard to `revision`. Returns whether it
/// did; otherwise the caller's normal upgrade replaces the dashboard.
pub(super) async fn upgrade_edited_dashboard(
    pool: &sqlx::PgPool,
    id: Uuid,
    slug: &str,
    bundled: &Value,
    revision: i32,
) -> anyhow::Result<bool> {
    let Some(previous) = previous_bundle(slug) else {
        return Ok(false);
    };
    let Some((config, name)) = sqlx::query_as::<_, (Value, String)>(
        "SELECT config, name FROM riviamigo.dashboards
         WHERE id = $1 AND owner_id IS NULL AND is_default = TRUE AND baseline_revision = $2",
    )
    .bind(id)
    .bind(PREVIOUS_REVISION)
    .fetch_optional(pool)
    .await?
    else {
        return Ok(false);
    };
    if same_content(&config, &previous) && Some(name.as_str()) == previous["name"].as_str() {
        return Ok(false);
    }
    let updated = sqlx::query(
        "UPDATE riviamigo.dashboards
         SET config = $2, baseline_revision = $3, updated_at = NOW()
         WHERE id = $1 AND owner_id IS NULL AND baseline_revision = $4",
    )
    .bind(id)
    .bind(add_default_links(config, bundled))
    .bind(revision)
    .bind(PREVIOUS_REVISION)
    .execute(pool)
    .await?;
    if updated.rows_affected() > 0 {
        tracing::info!(dashboard_id = %id, slug, "edited system dashboard kept; default links added");
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn bundle() -> Value {
        json!({ "widgets": [
            { "id": "card-a", "definitionId": "a", "options": { "linkedChart": { "sectionWidgetId": "charts", "chartSlug": "new" } } },
            { "id": "card-b", "definitionId": "b", "options": { "linkedTable": { "tableWidgetId": "table" } } },
            { "id": "charts", "definitionId": "catalog" },
            { "id": "table", "definitionId": "trips.table" },
        ]})
    }

    #[test]
    fn only_unlinked_cards_with_a_target_on_the_dashboard_gain_a_link() {
        let own_link = json!({ "sectionWidgetId": "charts", "chartSlug": "mine" });
        let merged = add_default_links(
            json!({ "widgets": [
                { "id": "card-a", "definitionId": "a", "options": { "linkedChart": own_link } },
                { "id": "card-b", "definitionId": "b", "layout": { "x": 7 } },
                { "id": "charts", "definitionId": "catalog" },
                { "id": "table", "definitionId": "trips.table" },
                { "id": "extra", "definitionId": "c" },
            ]}),
            &bundle(),
        );
        assert_eq!(merged["widgets"][0]["options"]["linkedChart"], own_link);
        assert_eq!(
            merged["widgets"][1],
            json!({ "id": "card-b", "definitionId": "b", "layout": { "x": 7 }, "options": { "linkedTable": { "tableWidgetId": "table" } } })
        );
        assert_eq!(merged["widgets"].as_array().unwrap().len(), 5);

        let without_targets = json!({ "widgets": [
            { "id": "card-a", "definitionId": "a", "options": {} },
            { "id": "card-b", "definitionId": "changed", "options": {} },
        ]});
        assert_eq!(
            add_default_links(without_targets.clone(), &bundle()),
            without_targets
        );
    }

    #[test]
    fn every_revision_nine_dashboard_is_available_for_comparison() {
        for slug in ["dashboard", "battery", "efficiency", "charging", "trips"] {
            let previous = previous_bundle(slug).expect(slug);
            assert_eq!(previous["slug"], slug);
            assert!(same_content(&previous, &previous.clone()));
        }
    }
}
