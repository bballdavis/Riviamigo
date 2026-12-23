//! Server-side ordering for the paged table endpoints (`GET /v1/trips` and
//! `GET /v1/charging`), so a sort covers every row in the range rather than
//! the page being viewed.
//!
//! `sort_by` deserializes into an enum, so only these columns can reach the
//! SQL and any other value is rejected with 400. Each expression orders by
//! the figure the table shows, rows without one come last in both
//! directions, and ties fall back to the newest row and then the id, which
//! keeps every page boundary stable.

use serde::Deserialize;

/// The session's highest power, or its average when no peak was recorded.
pub(crate) const PEAK_KW: &str = "COALESCE(cs.max_charge_rate_kw, cs.avg_charge_rate_kw, \
     CASE WHEN cs.duration_minutes > 0 THEN COALESCE(cs.kwh_added, cs.energy_added_wh / 1000.0) / (cs.duration_minutes::float8 / 60.0) END)";

#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SortDirection {
    Asc,
    #[default]
    Desc,
}

impl SortDirection {
    fn sql(self) -> &'static str {
        match self {
            Self::Asc => "ASC",
            Self::Desc => "DESC",
        }
    }
}

/// Keep in step with `TripSortColumn` in `packages/types`.
#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum TripSortColumn {
    #[default]
    StartedAt,
    DurationMin,
    DistanceMi,
    /// Energy per distance, as stored.
    EfficiencyWhMi,
    /// Distance per energy. Not simply the reverse of the above: a trip that
    /// gained energy has no such figure, so it sorts last.
    EfficiencyMiKwh,
    AvgSpeedMph,
    MaxSpeedMph,
}

impl TripSortColumn {
    pub(crate) fn order_by(self, direction: SortDirection) -> String {
        let expression = match self {
            Self::StartedAt => return by_start("t", direction),
            // The table shows a trip without a duration or distance as zero.
            Self::DurationMin => "COALESCE(t.duration_seconds, 0)",
            Self::DistanceMi => "COALESCE(t.distance_miles, 0)",
            Self::EfficiencyWhMi => "t.efficiency_wh_per_mile",
            Self::EfficiencyMiKwh => {
                "CASE WHEN t.efficiency_wh_per_mile > 0 THEN 1000.0 / t.efficiency_wh_per_mile END"
            }
            Self::AvgSpeedMph => {
                "CASE WHEN t.distance_miles > 0 AND t.duration_seconds > 0 \
                 THEN t.distance_miles / (t.duration_seconds / 3600.0) END"
            }
            Self::MaxSpeedMph => "CASE WHEN t.max_speed_mph > 0 THEN t.max_speed_mph END",
        };
        by_expression(expression, "t", direction)
    }
}

/// Keep in step with `ChargeSortColumn` in `packages/types`.
#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ChargeSortColumn {
    #[default]
    StartedAt,
    DeliveredKwh,
    PeakPowerKw,
    DurationMin,
    CostUsd,
}

impl ChargeSortColumn {
    /// Expects `cs` to be the session and `open_energy(id, delivered_kwh)`
    /// the running totals of the sessions still charging.
    pub(crate) fn order_by(self, direction: SortDirection) -> String {
        let expression = match self {
            Self::StartedAt => return by_start("cs", direction),
            // Only a Rivian figure is shown as delivered; `deliveredEnergy()`
            // in `packages/ui` and `charging_sql::ENERGY` apply the same rule.
            Self::DeliveredKwh => {
                "CASE WHEN cs.ended_at IS NULL THEN COALESCE(open_energy.delivered_kwh, cs.delivered_energy_kwh) \
                      WHEN cs.delivered_energy_kwh IS NOT NULL THEN cs.delivered_energy_kwh \
                      WHEN cs.delivered_energy_source IS NOT NULL \
                        OR cs.live_total_charged_kwh IS NOT NULL \
                        OR (cs.source = 'rivian_api' AND cs.kwh_added IS NOT NULL) \
                      THEN COALESCE(cs.kwh_added, cs.energy_added_wh / 1000.0) END"
                    .to_string()
            }
            // A session still charging shows its present power.
            Self::PeakPowerKw => format!(
                "CASE WHEN cs.ended_at IS NULL THEN COALESCE( \
                    (SELECT t.power_kw FROM timeseries.telemetry t \
                      WHERE t.vehicle_id = cs.vehicle_id AND t.charge_session_id = cs.id \
                        AND t.ts >= cs.started_at AND t.ts <= now() \
                      ORDER BY t.ts DESC LIMIT 1), \
                    cs.live_power_kw, {PEAK_KW}) ELSE {PEAK_KW} END"
            ),
            Self::DurationMin => {
                "CASE WHEN cs.ended_at IS NULL \
                      THEN GREATEST(COALESCE(cs.live_time_elapsed_seconds, 0), \
                           EXTRACT(EPOCH FROM (now() - COALESCE(cs.live_session_started_at, cs.started_at)))) / 60.0 \
                      ELSE cs.duration_minutes END"
                    .to_string()
            }
            Self::CostUsd => "CASE WHEN cs.ended_at IS NOT NULL THEN cs.cost_usd END".to_string(),
        };
        by_expression(&expression, "cs", direction)
    }
}

/// `started_at` is never null, so this order can use its index.
fn by_start(table: &str, direction: SortDirection) -> String {
    let direction = direction.sql();
    format!("{table}.started_at {direction}, {table}.id {direction}")
}

fn by_expression(expression: &str, table: &str, direction: SortDirection) -> String {
    format!(
        "{expression} {} NULLS LAST, {table}.started_at DESC, {table}.id DESC",
        direction.sql()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_default_order_is_newest_first() {
        assert_eq!(
            TripSortColumn::default().order_by(SortDirection::default()),
            "t.started_at DESC, t.id DESC"
        );
        assert_eq!(
            ChargeSortColumn::default().order_by(SortDirection::default()),
            "cs.started_at DESC, cs.id DESC"
        );
    }

    #[test]
    fn rows_without_a_value_come_last_in_both_directions() {
        for direction in [SortDirection::Asc, SortDirection::Desc] {
            let order = TripSortColumn::MaxSpeedMph.order_by(direction);
            assert!(order.contains(&format!("{} NULLS LAST", direction.sql())));
            assert!(order.ends_with("t.started_at DESC, t.id DESC"));
        }
    }

    #[test]
    fn only_listed_columns_deserialize() {
        assert_eq!(
            serde_json::from_str::<TripSortColumn>("\"distance_mi\"").unwrap(),
            TripSortColumn::DistanceMi
        );
        for value in ["\"id\"", "\"started_at; DROP TABLE trips\"", "\"\""] {
            assert!(serde_json::from_str::<TripSortColumn>(value).is_err());
            assert!(serde_json::from_str::<ChargeSortColumn>(value).is_err());
        }
    }
}
