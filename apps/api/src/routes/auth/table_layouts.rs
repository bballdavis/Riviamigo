//! Saves how the signed-in user laid out one of the app's tables
//! (Settings > Tables): its columns, their order, and the default sort.

use std::collections::HashSet;

use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};

use crate::{
    errors::AppError,
    middleware::auth::{AppState, AuthUser},
};

/// Tables a user can lay out. Keep in step with `TABLE_CATALOG` in
/// `packages/ui`, which owns each table's columns.
const TABLE_IDS: &[&str] = &["trips", "charging-sessions", "phantom-drain-periods"];
const MAX_COLUMNS: usize = 64;

#[derive(Deserialize)]
pub(super) struct TableLayoutBody {
    table_id: String,
    /// Null goes back to the app default.
    layout: Option<TableLayout>,
}

/// Column ids are checked for shape only: the web app ignores a column it
/// does not know, so a layout outlives columns being added or removed.
#[derive(Debug, Deserialize, Serialize)]
struct TableLayout {
    /// Every column in the order shown, hidden ones included.
    columns: Vec<TableLayoutColumn>,
    sort: Option<TableLayoutSort>,
}

#[derive(Debug, Deserialize, Serialize)]
struct TableLayoutColumn {
    id: String,
    visible: bool,
}

#[derive(Debug, Deserialize, Serialize)]
struct TableLayoutSort {
    column_id: String,
    desc: bool,
}

#[derive(Serialize)]
pub(super) struct TableLayoutsResponse {
    table_layouts: serde_json::Value,
}

fn is_column_id(value: &str) -> bool {
    (1..=64).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
}

fn validate(layout: &TableLayout) -> Result<(), &'static str> {
    if layout.columns.len() > MAX_COLUMNS {
        return Err("Too many columns");
    }
    let mut seen = HashSet::new();
    for column in &layout.columns {
        if !is_column_id(&column.id) {
            return Err("Unknown column");
        }
        if !seen.insert(column.id.as_str()) {
            return Err("A column can be listed only once");
        }
    }
    if !layout.columns.iter().any(|column| column.visible) {
        return Err("At least one column must stay visible");
    }
    match &layout.sort {
        Some(sort) if !seen.contains(sort.column_id.as_str()) => {
            Err("The default sort must use one of the table's columns")
        }
        _ => Ok(()),
    }
}

pub(super) async fn update_table_layout(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<TableLayoutBody>,
) -> Result<Json<TableLayoutsResponse>, AppError> {
    if !TABLE_IDS.contains(&body.table_id.as_str()) {
        return Err(AppError::Validation("Unknown table".into()));
    }
    let layout = match body.layout {
        Some(layout) => {
            validate(&layout).map_err(|message| AppError::Validation(message.into()))?;
            Some(sqlx::types::Json(layout))
        }
        None => None,
    };
    let table_layouts = sqlx::query_scalar::<_, serde_json::Value>(
        "INSERT INTO riviamigo.user_preferences (user_id, table_layouts, updated_at) \
         VALUES ($1, jsonb_strip_nulls(jsonb_build_object($2::text, $3::jsonb)), now()) \
         ON CONFLICT (user_id) DO UPDATE \
             SET table_layouts = (riviamigo.user_preferences.table_layouts - $2::text) \
                     || EXCLUDED.table_layouts, \
                 updated_at = now() \
         RETURNING table_layouts",
    )
    .bind(auth.user_id)
    .bind(&body.table_id)
    .bind(&layout)
    .fetch_one(&state.pool)
    .await?;
    tracing::debug!(
        user_id = %auth.user_id,
        table_id = %body.table_id,
        customized = layout.is_some(),
        "table layout updated"
    );
    Ok(Json(TableLayoutsResponse { table_layouts }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn layout(value: serde_json::Value) -> TableLayout {
        serde_json::from_value(value).expect("layout")
    }

    #[test]
    fn accepts_a_layout_with_a_visible_column() {
        let valid = layout(serde_json::json!({
            "columns": [{ "id": "distance_mi", "visible": true }, { "id": "started_at", "visible": false }],
            "sort": { "column_id": "started_at", "desc": true },
        }));
        assert_eq!(validate(&valid), Ok(()));
    }

    #[test]
    fn rejects_layouts_the_tables_cannot_show() {
        for value in [
            serde_json::json!({ "columns": [], "sort": null }),
            serde_json::json!({ "columns": [{ "id": "started_at", "visible": false }], "sort": null }),
            serde_json::json!({ "columns": [{ "id": "Bad Id", "visible": true }], "sort": null }),
            serde_json::json!({
                "columns": [{ "id": "a", "visible": true }, { "id": "a", "visible": true }],
                "sort": null,
            }),
            serde_json::json!({
                "columns": [{ "id": "a", "visible": true }],
                "sort": { "column_id": "b", "desc": false },
            }),
        ] {
            assert!(
                validate(&layout(value.clone())).is_err(),
                "accepted {value}"
            );
        }
    }
}
