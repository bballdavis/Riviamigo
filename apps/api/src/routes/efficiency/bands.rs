//! Efficiency grouped into average-speed and trip-length bands.
//!
//! Both charts follow the Temperature chart's pattern (`/efficiency/vs-temp`):
//! trips with an efficiency reading are grouped server-side, and each band
//! reports distance-weighted efficiency, trip count, and total distance. The
//! band edges are fixed per unit system so a band's label reads as a round
//! number in the viewer's own unit. Each band includes its lower edge.

use axum::{
    extract::{Query, State},
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use uuid::Uuid;

use super::resolve_time_bounds;
use crate::{
    db::vehicles::require_vehicle_read_access,
    errors::AppError,
    middleware::auth::{require_vehicle_access, AppState, AuthUser},
    routes::trip_tag_filter::{
        parse_tag_filter, require_known_vehicle_tags, sql_predicate, without_towing, TripTagFilter,
        TripTagMatch,
    },
};

const MILES_TO_KM: f64 = 1.609_344;

/// Lower band edges. The last band is open-ended (`80+`).
const SPEED_MPH_EDGES: &[f64] = &[0.0, 10.0, 20.0, 30.0, 40.0, 50.0, 60.0, 70.0, 80.0];
const SPEED_KMH_EDGES: &[f64] = &[0.0, 15.0, 30.0, 45.0, 60.0, 75.0, 90.0, 105.0, 120.0];
const LENGTH_MI_EDGES: &[f64] = &[0.0, 1.0, 3.0, 5.0, 10.0, 25.0, 50.0, 100.0];
const LENGTH_KM_EDGES: &[f64] = &[0.0, 2.0, 5.0, 10.0, 15.0, 40.0, 80.0, 160.0];

/// The unit system the band edges are expressed in.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BandUnits {
    #[default]
    Imperial,
    Metric,
}

/// What a trip is grouped by.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BandDimension {
    /// Average speed: distance divided by trip duration, stops included.
    Speed,
    /// Trip distance.
    TripLength,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BandScale {
    pub unit: &'static str,
    pub lower_edges: &'static [f64],
    /// Multiplies the stored imperial value (mph or miles) into `unit`.
    pub factor: f64,
}

impl BandDimension {
    pub fn scale(self, units: BandUnits) -> BandScale {
        match (self, units) {
            (Self::Speed, BandUnits::Imperial) => BandScale {
                unit: "mph",
                lower_edges: SPEED_MPH_EDGES,
                factor: 1.0,
            },
            (Self::Speed, BandUnits::Metric) => BandScale {
                unit: "km/h",
                lower_edges: SPEED_KMH_EDGES,
                factor: MILES_TO_KM,
            },
            (Self::TripLength, BandUnits::Imperial) => BandScale {
                unit: "mi",
                lower_edges: LENGTH_MI_EDGES,
                factor: 1.0,
            },
            (Self::TripLength, BandUnits::Metric) => BandScale {
                unit: "km",
                lower_edges: LENGTH_KM_EDGES,
                factor: MILES_TO_KM,
            },
        }
    }

    /// The per-trip value in stored units. Fixed SQL, never user input.
    fn value_sql(self) -> &'static str {
        match self {
            Self::Speed => "t.distance_miles / (t.duration_seconds::float8 / 3600.0)",
            Self::TripLength => "t.distance_miles",
        }
    }

    fn extra_predicate(self) -> &'static str {
        match self {
            Self::Speed => " AND t.duration_seconds > 0",
            Self::TripLength => "",
        }
    }
}

/// One band. Every band is returned, in ascending order; a band with no trips
/// has `trip_count` 0 and a null efficiency so charts draw a gap, never zero.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct EfficiencyBand {
    pub band_low: f64,
    /// Upper edge (exclusive); null for the open-ended last band.
    pub band_high: Option<f64>,
    /// Unit of `band_low` and `band_high`: `mph`, `km/h`, `mi`, or `km`.
    pub unit: &'static str,
    pub trip_count: i64,
    pub total_miles: f64,
    pub avg_efficiency_wh_mi: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, sqlx::FromRow)]
pub struct BandRow {
    /// `width_bucket` index: 1 is the first band; 0 is below the first edge.
    pub band_index: i32,
    pub trip_count: i64,
    pub total_miles: f64,
    pub weighted_wh: f64,
}

/// Lays grouped rows onto the full band list.
pub fn assemble_bands(scale: BandScale, rows: &[BandRow]) -> Vec<EfficiencyBand> {
    let edges = scale.lower_edges;
    edges
        .iter()
        .enumerate()
        .map(|(index, &band_low)| {
            let row = rows
                .iter()
                .find(|row| usize::try_from(row.band_index).ok() == Some(index + 1));
            let (trip_count, total_miles, weighted_wh) = row
                .map(|row| (row.trip_count, row.total_miles, row.weighted_wh))
                .unwrap_or((0, 0.0, 0.0));
            EfficiencyBand {
                band_low,
                band_high: edges.get(index + 1).copied(),
                unit: scale.unit,
                trip_count,
                total_miles,
                avg_efficiency_wh_mi: (trip_count > 0 && total_miles > 0.0)
                    .then(|| weighted_wh / total_miles),
            }
        })
        .collect()
}

/// Groups one vehicle's trips with an efficiency reading into bands.
pub async fn load_efficiency_bands(
    pool: &PgPool,
    vehicle_id: Uuid,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
    tag_filter: &TripTagFilter,
    dimension: BandDimension,
    units: BandUnits,
) -> Result<Vec<EfficiencyBand>, sqlx::Error> {
    let scale = dimension.scale(units);
    let sql = format!(
        "SELECT width_bucket(({value}) * $8, $7::float8[])::int4 AS band_index,
                count(*)::bigint AS trip_count,
                sum(t.distance_miles)::float8 AS total_miles,
                sum(t.distance_miles * t.efficiency_wh_per_mile)::float8 AS weighted_wh
         FROM riviamigo.trips t
         WHERE t.vehicle_id=$1 AND t.started_at>=$2 AND t.started_at<=$3
           AND t.efficiency_wh_per_mile IS NOT NULL
           AND t.distance_miles > 0{extra}{towing}
         {tags} GROUP BY 1 ORDER BY 1",
        value = dimension.value_sql(),
        extra = dimension.extra_predicate(),
        towing = without_towing("t", tag_filter),
        tags = sql_predicate("t", 4, 5, 6),
    );
    let rows = sqlx::query_as::<_, BandRow>(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(vehicle_id)
        .bind(from)
        .bind(to)
        .bind(tag_filter.tag_ids.clone())
        .bind(tag_filter.match_all)
        .bind(tag_filter.untagged)
        .bind(scale.lower_edges)
        .bind(scale.factor)
        .fetch_all(pool)
        .await?;
    Ok(assemble_bands(scale, &rows))
}

#[derive(Deserialize)]
pub(super) struct BandParams {
    vehicle_id: Option<Uuid>,
    from: Option<DateTime<Utc>>,
    to: Option<DateTime<Utc>>,
    lifetime: Option<bool>,
    tag_ids: Option<String>,
    tag_match: Option<TripTagMatch>,
    untagged: Option<bool>,
    units: Option<BandUnits>,
}

async fn bands_response(
    state: &AppState,
    auth: &AuthUser,
    p: BandParams,
    dimension: BandDimension,
) -> Result<Json<Vec<EfficiencyBand>>, AppError> {
    let vid = p
        .vehicle_id
        .ok_or(AppError::Validation("vehicle_id required".into()))?;
    require_vehicle_access(auth, vid)?;
    require_vehicle_read_access(&state.pool, auth, vid).await?;
    let tag_filter = parse_tag_filter(p.tag_ids.as_deref(), p.tag_match, p.untagged)?;
    require_known_vehicle_tags(&state.pool, vid, &tag_filter).await?;
    let (from, to) = resolve_time_bounds(p.from, p.to, p.lifetime.unwrap_or(false), 365);
    let bands = load_efficiency_bands(
        &state.pool,
        vid,
        from,
        to,
        &tag_filter,
        dimension,
        p.units.unwrap_or_default(),
    )
    .await?;
    Ok(Json(bands))
}

pub(super) async fn get_by_speed(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(p): Query<BandParams>,
) -> Result<Json<Vec<EfficiencyBand>>, AppError> {
    bands_response(&state, &auth, p, BandDimension::Speed).await
}

pub(super) async fn get_by_trip_length(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(p): Query<BandParams>,
) -> Result<Json<Vec<EfficiencyBand>>, AppError> {
    bands_response(&state, &auth, p, BandDimension::TripLength).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(band_index: i32, trip_count: i64, total_miles: f64, weighted_wh: f64) -> BandRow {
        BandRow {
            band_index,
            trip_count,
            total_miles,
            weighted_wh,
        }
    }

    #[test]
    fn band_edges_match_the_requested_imperial_and_metric_bands() {
        let speed = BandDimension::Speed.scale(BandUnits::Imperial);
        assert_eq!(speed.unit, "mph");
        assert_eq!(speed.lower_edges.len(), 9);
        assert_eq!(speed.lower_edges.last(), Some(&80.0));
        let length = BandDimension::TripLength.scale(BandUnits::Imperial);
        assert_eq!(
            length.lower_edges,
            &[0.0, 1.0, 3.0, 5.0, 10.0, 25.0, 50.0, 100.0]
        );
        let kmh = BandDimension::Speed.scale(BandUnits::Metric);
        assert_eq!((kmh.unit, kmh.lower_edges.last()), ("km/h", Some(&120.0)));
        let km = BandDimension::TripLength.scale(BandUnits::Metric);
        assert_eq!((km.unit, km.lower_edges.last()), ("km", Some(&160.0)));
        for scale in [speed, length, kmh, km] {
            assert!(scale.lower_edges.windows(2).all(|pair| pair[0] < pair[1]));
        }
    }

    #[test]
    fn assembled_bands_keep_empty_bands_as_gaps_and_weight_by_distance() {
        let scale = BandDimension::TripLength.scale(BandUnits::Imperial);
        let bands = assemble_bands(scale, &[row(1, 2, 1.0, 400.0), row(8, 1, 150.0, 45_000.0)]);

        assert_eq!(bands.len(), 8);
        assert_eq!(bands[0].band_low, 0.0);
        assert_eq!(bands[0].band_high, Some(1.0));
        assert_eq!(bands[0].trip_count, 2);
        assert_eq!(bands[0].avg_efficiency_wh_mi, Some(400.0));
        assert_eq!(bands[1].trip_count, 0);
        assert_eq!(bands[1].total_miles, 0.0);
        assert_eq!(bands[1].avg_efficiency_wh_mi, None);
        assert_eq!(bands[7].band_low, 100.0);
        assert_eq!(bands[7].band_high, None);
        assert_eq!(bands[7].avg_efficiency_wh_mi, Some(300.0));
        assert!(bands.iter().all(|band| band.unit == "mi"));
    }

    #[test]
    fn rows_below_the_first_edge_are_ignored() {
        let scale = BandDimension::Speed.scale(BandUnits::Imperial);
        let bands = assemble_bands(scale, &[row(0, 3, 9.0, 2_700.0)]);
        assert!(bands.iter().all(|band| band.trip_count == 0));
    }
}
