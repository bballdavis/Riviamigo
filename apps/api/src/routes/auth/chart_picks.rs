//! Saves the view or period the signed-in user last picked on a chart's own
//! switch.

use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};

use crate::{
    errors::AppError,
    middleware::auth::{AppState, AuthUser},
};

const MAX_PICKS: i32 = 200;

#[derive(Deserialize)]
pub(super) struct ChartPickBody {
    /// `view:<chart>` or `period:<chart>`.
    key: String,
    /// The chart's default the pick was made over.
    authored: String,
    value: String,
}

#[derive(Serialize)]
pub(super) struct ChartPicksResponse {
    chart_picks: serde_json::Value,
}

/// The choices a switch offers. Keep in step with `CHART_VIEWS` in
/// `packages/dashboards` and `ChartPeriod` in `packages/ui`.
fn choices(key: &str) -> Option<&'static [&'static str]> {
    let (kind, chart) = key.split_once(':')?;
    let known_shape = (1..=100).contains(&chart.len())
        && chart
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'));
    match kind {
        _ if !known_shape => None,
        "view" => Some(&["bar", "bar-line"]),
        "period" => Some(&["day", "week", "month"]),
        _ => None,
    }
}

pub(super) async fn update_chart_pick(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<ChartPickBody>,
) -> Result<Json<ChartPicksResponse>, AppError> {
    let choices =
        choices(&body.key).ok_or_else(|| AppError::Validation("Unknown chart switch".into()))?;
    if !choices.contains(&body.value.as_str()) || !choices.contains(&body.authored.as_str()) {
        return Err(AppError::Validation("Unknown chart choice".into()));
    }
    let chart_picks = sqlx::query_scalar::<_, serde_json::Value>(
        "INSERT INTO riviamigo.user_preferences (user_id, chart_picks, updated_at) \
         VALUES ($1, jsonb_build_object($2::text, \
                     jsonb_build_object('authored', $3::text, 'value', $4::text)), now()) \
         ON CONFLICT (user_id) DO UPDATE \
             SET chart_picks = riviamigo.user_preferences.chart_picks || EXCLUDED.chart_picks, \
                 updated_at = now() \
             WHERE riviamigo.user_preferences.chart_picks ? $2::text \
                OR (SELECT count(*) FROM jsonb_object_keys( \
                        riviamigo.user_preferences.chart_picks)) < $5 \
         RETURNING chart_picks",
    )
    .bind(auth.user_id)
    .bind(&body.key)
    .bind(&body.authored)
    .bind(&body.value)
    .bind(MAX_PICKS)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::Validation("Too many saved chart choices".into()))?;
    Ok(Json(ChartPicksResponse { chart_picks }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_switches_have_choices() {
        assert!(choices("view:efficiency-temperature")
            .unwrap()
            .contains(&"bar-line"));
        assert!(choices("period:daily-driving").unwrap().contains(&"month"));
        for key in ["view", "view:", "color:trips", "view:a b", "period:a\"b"] {
            assert!(choices(key).is_none(), "{key}");
        }
    }
}
