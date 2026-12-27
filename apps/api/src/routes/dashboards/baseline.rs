//! Upgrading built-in dashboards without discarding an administrator's edits.
//!
//! A built-in dashboard that is still exactly the one its revision shipped is
//! replaced by the current bundle. One that was edited keeps everything on it,
//! and only gains a default link that is new since its revision, on a card
//! that has none, where the linked section or table is still there. Revision
//! 10 (2026.12.10) linked cards to their charts and tables; revision 11
//! (2026.12.11) links DC Fast Charging and moves Trip Charts above the Trip Map;
//! revision 12
//! (2026.12.12) adds a Cost per Mile card and chart to Trips; revision 13 takes the
//! card back out, so the cards fit one row, and keeps the chart.

use serde_json::Value;
use uuid::Uuid;

/// The revisions whose edited rows are kept. Older rows are replaced.
const KEPT_REVISIONS: [i32; 4] = [9, 10, 11, 12];

/// The built-in dashboards as `revision` shipped them, by slug.
fn previous_bundle(revision: i32, slug: &str) -> Option<Value> {
    macro_rules! bundles {
        ($dir:literal) => {
            match slug {
                "dashboard" => {
                    include_str!(concat!("../../../dashboards/", $dir, "/dashboard.json"))
                }
                "battery" => include_str!(concat!("../../../dashboards/", $dir, "/battery.json")),
                "efficiency" => {
                    include_str!(concat!("../../../dashboards/", $dir, "/efficiency.json"))
                }
                "charging" => include_str!(concat!("../../../dashboards/", $dir, "/charging.json")),
                "trips" => include_str!(concat!("../../../dashboards/", $dir, "/trips.json")),
                _ => return None,
            }
        };
    }
    let source = match revision {
        9 => bundles!("baseline-9"),
        10 => bundles!("baseline-10"),
        11 => bundles!("baseline-11"),
        12 => bundles!("baseline-12"),
        _ => return None,
    };
    serde_json::from_str(source).ok()
}

/// A card's default link options, and the widget each one points at.
const LINK_OPTIONS: &[(&str, &str)] = &[
    ("linkedChart", "sectionWidgetId"),
    ("linkedTable", "tableWidgetId"),
];

/// The bundle's card that `widget` is: the same card, still showing the same thing.
fn same_card<'a>(bundle: &'a Value, widget: &Value) -> Option<&'a Value> {
    bundle["widgets"]
        .as_array()?
        .iter()
        .find(|card| card["id"] == widget["id"] && card["definitionId"] == widget["definitionId"])
}

fn has_link(widget: &Value) -> bool {
    LINK_OPTIONS
        .iter()
        .any(|(option, _)| !widget["options"][*option].is_null())
}

/// `current` with the default links that are new since `previous` added to
/// unlinked cards. A link `previous` already had is missing because the
/// administrator removed it, so it stays removed.
fn add_default_links(mut current: Value, previous: &Value, bundled: &Value) -> Value {
    let Some(widgets) = current.get_mut("widgets").and_then(Value::as_array_mut) else {
        return current;
    };
    let present: Vec<String> = widgets
        .iter()
        .filter_map(|widget| widget["id"].as_str().map(str::to_owned))
        .collect();
    for widget in widgets.iter_mut() {
        if has_link(widget) || same_card(previous, widget).is_some_and(has_link) {
            continue;
        }
        let Some(default) = same_card(bundled, widget) else {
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

/// Carries an edited dashboard of a kept revision to `revision`. Returns
/// whether it did; otherwise the caller's normal upgrade replaces the dashboard.
pub(super) async fn upgrade_edited_dashboard(
    pool: &sqlx::PgPool,
    id: Uuid,
    slug: &str,
    bundled: &Value,
    revision: i32,
) -> anyhow::Result<bool> {
    let Some((config, name, stored)) = sqlx::query_as::<_, (Value, String, i32)>(
        "SELECT config, name, baseline_revision FROM riviamigo.dashboards
         WHERE id = $1 AND owner_id IS NULL AND is_default = TRUE
           AND baseline_revision = ANY($2)",
    )
    .bind(id)
    .bind(KEPT_REVISIONS.to_vec())
    .fetch_optional(pool)
    .await?
    else {
        return Ok(false);
    };
    let Some(previous) = previous_bundle(stored, slug) else {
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
    .bind(add_default_links(config, &previous, bundled))
    .bind(revision)
    .bind(stored)
    .execute(pool)
    .await?;
    if updated.rows_affected() > 0 {
        tracing::info!(dashboard_id = %id, slug, "edited system dashboard kept; new default links added");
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
        let unlinked = json!({ "widgets": [] });
        let merged = add_default_links(
            json!({ "widgets": [
                { "id": "card-a", "definitionId": "a", "options": { "linkedChart": own_link } },
                { "id": "card-b", "definitionId": "b", "layout": { "x": 7 } },
                { "id": "charts", "definitionId": "catalog" },
                { "id": "table", "definitionId": "trips.table" },
                { "id": "extra", "definitionId": "c" },
            ]}),
            &unlinked,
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
            add_default_links(without_targets.clone(), &unlinked, &bundle()),
            without_targets
        );
    }

    #[test]
    fn a_link_the_previous_revision_had_is_not_added_back() {
        let previous = json!({ "widgets": [
            { "id": "card-a", "definitionId": "a", "options": { "linkedChart": { "sectionWidgetId": "charts", "chartSlug": "old" } } },
            { "id": "card-b", "definitionId": "b", "options": {} },
        ]});
        let merged = add_default_links(
            json!({ "widgets": [
                { "id": "card-a", "definitionId": "a", "options": {} },
                { "id": "card-b", "definitionId": "b", "options": {} },
                { "id": "charts", "definitionId": "catalog" },
                { "id": "table", "definitionId": "trips.table" },
            ]}),
            &previous,
            &bundle(),
        );
        assert_eq!(merged["widgets"][0]["options"], json!({}));
        assert_eq!(
            merged["widgets"][1]["options"]["linkedTable"]["tableWidgetId"],
            "table"
        );
    }

    #[test]
    fn every_kept_revision_is_available_for_comparison() {
        for revision in KEPT_REVISIONS {
            for slug in ["dashboard", "battery", "efficiency", "charging", "trips"] {
                let previous = previous_bundle(revision, slug).expect(slug);
                assert_eq!(previous["slug"], slug);
                assert!(same_content(&previous, &previous.clone()));
            }
        }
    }
}
