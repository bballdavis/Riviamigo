//! Derived route geometry used by the timeframe trip map.
//!
//! Route previews are intentionally small and immutable once a trip closes.
//! The detailed trip endpoint still reads telemetry at an adaptive resolution.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::ingestion::location::valid_location_pair;

const MAX_PREVIEW_POINTS: usize = 256;
const INITIAL_TOLERANCE_METERS: f64 = 5.0;
const METERS_PER_DEGREE_LAT: f64 = 110_540.0;
const METERS_PER_DEGREE_LNG: f64 = 111_320.0;
/// A stored trip endpoint this close to the nearest drawn fix adds nothing.
const ENDPOINT_ANCHOR_MIN_METERS: f64 = 25.0;

/// The trip's stored start or end point, when a track drawn from the fixes
/// inside the trip window should begin or end there instead.
///
/// The stored start can be where the vehicle was parked (a backdated start),
/// and a drive's first fix can arrive minutes after departure, so a track
/// drawn only from fixes inside the window can start mid-drive while the
/// trip's own start and end, and the route preview, show the whole trip.
/// `nearest_fix` is the first drawn point for a start and the last for an end.
pub fn endpoint_anchor(
    endpoint_lat: Option<f64>,
    endpoint_lng: Option<f64>,
    nearest_fix: Option<(f64, f64)>,
) -> Option<(f64, f64)> {
    let endpoint = valid_location_pair(endpoint_lat, endpoint_lng)
        .filter(|(lat, lng)| (-90.0..=90.0).contains(lat) && (-180.0..=180.0).contains(lng))?;
    match nearest_fix {
        Some(fix) if approx_distance_meters(endpoint, fix) < ENDPOINT_ANCHOR_MIN_METERS => None,
        _ => Some(endpoint),
    }
}

/// One point of a trip's detailed track (`GET /v1/trips/{id}/track`).
#[derive(Debug, Deserialize, Serialize, sqlx::FromRow)]
pub struct TrackPoint {
    pub ts: DateTime<Utc>,
    pub lat: Option<f64>,
    pub lng: Option<f64>,
    pub speed_mph: Option<f64>,
    pub altitude_m: Option<f64>,
}

/// A trip's window and stored start and end points.
#[derive(Debug, sqlx::FromRow)]
pub struct TrackEndpoints {
    pub started_at: DateTime<Utc>,
    pub ended_at: DateTime<Utc>,
    pub start_lat: Option<f64>,
    pub start_lng: Option<f64>,
    pub end_lat: Option<f64>,
    pub end_lng: Option<f64>,
}

/// Begin and end a track at the trip's stored start and end points when the
/// fixes inside the trip window miss them (see `endpoint_anchor`). Anchors carry
/// no speed or altitude: only the position is known. A track with no fixes
/// stays empty rather than becoming a straight line between the endpoints.
pub fn anchor_track_endpoints(points: &mut Vec<TrackPoint>, trip: &TrackEndpoints) {
    if points.is_empty() {
        return;
    }
    let fix = |point: &TrackPoint| point.lat.zip(point.lng);
    let anchor = |ts, (lat, lng)| TrackPoint {
        ts,
        lat: Some(lat),
        lng: Some(lng),
        speed_mph: None,
        altitude_m: None,
    };
    if let Some(start) =
        endpoint_anchor(trip.start_lat, trip.start_lng, points.first().and_then(fix))
    {
        points.insert(0, anchor(trip.started_at, start));
    }
    if let Some(end) = endpoint_anchor(trip.end_lat, trip.end_lng, points.last().and_then(fix)) {
        points.push(anchor(trip.ended_at, end));
    }
}

/// Equirectangular distance; accurate to well under a meter at anchor scale.
fn approx_distance_meters(a: (f64, f64), b: (f64, f64)) -> f64 {
    let mean_lat_rad = ((a.0 + b.0) / 2.0).to_radians();
    let dx = (b.1 - a.1) * METERS_PER_DEGREE_LNG * mean_lat_rad.cos();
    let dy = (b.0 - a.0) * METERS_PER_DEGREE_LAT;
    (dx * dx + dy * dy).sqrt()
}

/// Build a compact `[longitude, latitude]` preview while retaining endpoints
/// and the meaningful bends in the original route.
pub fn build_route_preview(points: &[(f64, f64)]) -> Vec<[f64; 2]> {
    let mut cleaned = Vec::with_capacity(points.len());
    for &(lat, lng) in points {
        if !lat.is_finite() || !lng.is_finite() || (lat == 0.0 && lng == 0.0) {
            continue;
        }
        if cleaned
            .last()
            .is_some_and(|&(last_lat, last_lng)| last_lat == lat && last_lng == lng)
        {
            continue;
        }
        cleaned.push((lat, lng));
    }

    if cleaned.len() <= MAX_PREVIEW_POINTS {
        return cleaned.into_iter().map(|(lat, lng)| [lng, lat]).collect();
    }

    let origin_lat = cleaned.iter().map(|(lat, _)| *lat).sum::<f64>() / cleaned.len() as f64;
    let origin_lat_rad = origin_lat.to_radians();
    let project = |(lat, lng): (f64, f64)| {
        (
            lng * METERS_PER_DEGREE_LNG * origin_lat_rad.cos(),
            lat * METERS_PER_DEGREE_LAT,
        )
    };
    let projected: Vec<(f64, f64)> = cleaned.iter().copied().map(project).collect();

    let mut tolerance = INITIAL_TOLERANCE_METERS;
    while simplify_indices(&projected, tolerance).len() > MAX_PREVIEW_POINTS {
        tolerance *= 2.0;
    }

    let mut low = tolerance / 2.0;
    let mut high = tolerance;
    for _ in 0..12 {
        let mid = (low + high) / 2.0;
        if simplify_indices(&projected, mid).len() <= MAX_PREVIEW_POINTS {
            high = mid;
        } else {
            low = mid;
        }
    }

    simplify_indices(&projected, high)
        .into_iter()
        .map(|index| {
            let (lat, lng) = cleaned[index];
            [lng, lat]
        })
        .collect()
}

fn simplify_indices(points: &[(f64, f64)], tolerance_meters: f64) -> Vec<usize> {
    if points.len() <= 2 {
        return (0..points.len()).collect();
    }

    let mut keep = vec![false; points.len()];
    keep[0] = true;
    keep[points.len() - 1] = true;
    simplify_segment(
        points,
        0,
        points.len() - 1,
        tolerance_meters * tolerance_meters,
        &mut keep,
    );

    keep.into_iter()
        .enumerate()
        .filter_map(|(index, keep)| keep.then_some(index))
        .collect()
}

fn simplify_segment(
    points: &[(f64, f64)],
    start: usize,
    end: usize,
    tolerance_squared: f64,
    keep: &mut [bool],
) {
    if end <= start + 1 {
        return;
    }

    let mut furthest = 0.0;
    let mut furthest_index = None;
    for index in (start + 1)..end {
        let distance = squared_segment_distance(points[index], points[start], points[end]);
        if distance > furthest {
            furthest = distance;
            furthest_index = Some(index);
        }
    }

    if let Some(index) = furthest_index.filter(|_| furthest > tolerance_squared) {
        keep[index] = true;
        simplify_segment(points, start, index, tolerance_squared, keep);
        simplify_segment(points, index, end, tolerance_squared, keep);
    }
}

fn squared_segment_distance(point: (f64, f64), start: (f64, f64), end: (f64, f64)) -> f64 {
    let (dx, dy) = (end.0 - start.0, end.1 - start.1);
    if dx == 0.0 && dy == 0.0 {
        return (point.0 - start.0).powi(2) + (point.1 - start.1).powi(2);
    }

    let projection = ((point.0 - start.0) * dx + (point.1 - start.1) * dy) / (dx * dx + dy * dy);
    let projection = projection.clamp(0.0, 1.0);
    let closest = (start.0 + projection * dx, start.1 + projection * dy);
    (point.0 - closest.0).powi(2) + (point.1 - closest.1).powi(2)
}

#[cfg(test)]
mod tests {
    use chrono::{DateTime, Duration, TimeZone, Utc};

    use super::{
        anchor_track_endpoints, build_route_preview, endpoint_anchor, TrackEndpoints, TrackPoint,
    };

    fn trip_start() -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 12, 12, 22, 16, 0).unwrap()
    }

    fn fix(minutes: i64, lat: f64, lng: f64) -> TrackPoint {
        TrackPoint {
            ts: trip_start() + Duration::minutes(minutes),
            lat: Some(lat),
            lng: Some(lng),
            speed_mph: Some(40.0),
            altitude_m: Some(1_280.0),
        }
    }

    fn endpoints(start: Option<(f64, f64)>, end: Option<(f64, f64)>) -> TrackEndpoints {
        TrackEndpoints {
            started_at: trip_start(),
            ended_at: trip_start() + Duration::minutes(15),
            start_lat: start.map(|point| point.0),
            start_lng: start.map(|point| point.1),
            end_lat: end.map(|point| point.0),
            end_lng: end.map(|point| point.1),
        }
    }

    #[test]
    fn round_trip_track_starts_at_the_trip_start_when_early_fixes_are_missing() {
        // #158: the first stored fix was about a mile into a round trip.
        let trip = endpoints(Some((40.7450, -111.8900)), Some((40.7451, -111.8900)));
        let mut points = vec![
            fix(4, 40.7600, -111.8900),
            fix(8, 40.7600, -111.8700),
            fix(12, 40.7451, -111.8900),
        ];

        anchor_track_endpoints(&mut points, &trip);

        assert_eq!(points.len(), 4);
        let start = &points[0];
        assert_eq!(start.ts, trip.started_at);
        assert_eq!((start.lat, start.lng), (Some(40.7450), Some(-111.8900)));
        assert_eq!((start.speed_mph, start.altitude_m), (None, None));
        // The last fix is already at the stored end, so nothing is appended.
        assert_eq!(points[3].ts, trip_start() + Duration::minutes(12));
    }

    #[test]
    fn track_ends_at_the_trip_end_when_late_fixes_are_missing() {
        let trip = endpoints(None, Some((40.7300, -111.9000)));
        let mut points = vec![fix(4, 40.7600, -111.8900)];

        anchor_track_endpoints(&mut points, &trip);

        assert_eq!(points.len(), 2);
        assert_eq!(points[1].ts, trip.ended_at);
        assert_eq!(
            (points[1].lat, points[1].lng),
            (Some(40.7300), Some(-111.9000))
        );
    }

    #[test]
    fn track_without_stored_endpoints_or_fixes_is_unchanged() {
        let mut points = vec![fix(4, 40.76, -111.89)];
        anchor_track_endpoints(&mut points, &endpoints(None, None));
        assert_eq!(points.len(), 1);

        let mut empty = Vec::new();
        let trip = endpoints(Some((40.7450, -111.8900)), Some((40.7600, -111.8700)));
        anchor_track_endpoints(&mut empty, &trip);
        assert!(empty.is_empty());
    }

    #[test]
    fn anchors_a_start_that_the_first_fix_missed() {
        // The first fix arrived about a mile into the drive (#158).
        let first_fix = Some((40.7600, -111.8900));
        assert_eq!(
            endpoint_anchor(Some(40.7450), Some(-111.8900), first_fix),
            Some((40.7450, -111.8900))
        );
    }

    #[test]
    fn skips_an_endpoint_that_matches_the_nearest_fix() {
        // About 11 m apart: the drawn track already starts there.
        assert_eq!(
            endpoint_anchor(Some(40.7450), Some(-111.8900), Some((40.7451, -111.8900))),
            None
        );
    }

    #[test]
    fn anchors_an_endpoint_when_the_track_has_no_fixes() {
        assert_eq!(
            endpoint_anchor(Some(40.7450), Some(-111.8900), None),
            Some((40.7450, -111.8900))
        );
    }

    #[test]
    fn ignores_missing_or_invalid_endpoints() {
        let fix = Some((40.76, -111.89));
        assert_eq!(endpoint_anchor(None, Some(-111.89), fix), None);
        assert_eq!(endpoint_anchor(Some(0.0), Some(0.0), fix), None);
        assert_eq!(endpoint_anchor(Some(f64::NAN), Some(-111.89), fix), None);
        assert_eq!(endpoint_anchor(Some(95.0), Some(-111.89), fix), None);
    }

    #[test]
    fn keeps_endpoints_and_removes_invalid_points() {
        let preview = build_route_preview(&[
            (0.0, 0.0),
            (40.0, -73.0),
            (40.0, -73.0),
            (40.001, -73.001),
            (f64::NAN, -73.2),
            (40.002, -73.002),
        ]);

        assert_eq!(preview.first(), Some(&[-73.0, 40.0]));
        assert_eq!(preview.last(), Some(&[-73.002, 40.002]));
        assert_eq!(preview.len(), 3);
    }

    #[test]
    fn caps_dense_routes_without_losing_order() {
        let points = (0..2_000)
            .map(|index| {
                (
                    40.0 + index as f64 * 0.00001,
                    -73.0 - index as f64 * 0.00001,
                )
            })
            .collect::<Vec<_>>();
        let preview = build_route_preview(&points);

        assert!(preview.len() <= 256);
        assert_eq!(preview.first(), Some(&[-73.0, 40.0]));
        assert_eq!(preview.last(), Some(&[-73.01999, 40.01999]));
    }
}
