//! Detects trip boundaries from a stream of TelemetryEvents.
//! Extended with odometer, range, power envelope, elevation, inside temp,
//! regen energy tracking, and an energy-strategy ensemble.

use std::collections::HashMap;

use crate::models::telemetry::{DriveMode, PowerState, TelemetryEvent};
use chrono::{DateTime, Utc};
use uuid::Uuid;

use super::location::valid_location_pair;

const STOPPED_SPEED_MPH: f64 = 2.0;
const STOPPED_DURATION_SECS: i64 = 300; // 5 min
/// How long the vehicle must sit in park before the trip ends. Long enough to
/// absorb a drive -> park -> reverse parking manoeuvre or a quick drop-off
/// (shifting through park takes seconds), short enough that a real stop, such
/// as an errand that is parked and locked, splits the trip well before the
/// 5-minute stopped rule or sleep would. The trip ends at the shift into
/// park, not when the hold elapses.
const PARK_END_HOLD_SECS: i64 = 120;
#[allow(dead_code)]
const MIN_TRIP_DISTANCE_MI: f64 = 0.1;

#[derive(Debug, Clone, PartialEq)]
#[allow(clippy::large_enum_variant)]
pub enum TripEvent {
    TripStarted {
        trip_id: Uuid,
        started_at: DateTime<Utc>,
    },
    TripEnded {
        trip: CompletedTripData,
    },
    NoChange,
}

impl TripEvent {
    /// Safe for diagnostic logs: completed trips contain coordinates and IDs.
    pub fn transition_name(&self) -> &'static str {
        match self {
            Self::TripStarted { .. } => "started",
            Self::TripEnded { .. } => "ended",
            Self::NoChange => "no_change",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct CompletedTripData {
    pub trip_id: Uuid,
    pub vehicle_id: Uuid,
    pub started_at: DateTime<Utc>,
    pub ended_at: DateTime<Utc>,
    pub points: Vec<TrackPoint>,

    // SOC / energy
    pub soc_start: Option<f64>,
    pub soc_end: Option<f64>,
    pub battery_capacity_wh: Option<f64>,

    // Odometer at trip boundaries
    pub start_odometer_mi: Option<f64>,
    pub end_odometer_mi: Option<f64>,

    // Range (distance-to-empty) at trip boundaries
    pub range_start_mi: Option<f64>,
    pub range_end_mi: Option<f64>,

    // Power envelope (positive = traction, negative = regen)
    pub power_max_kw: Option<f64>,
    pub power_min_kw: Option<f64>,

    // Cumulative elevation change
    pub elevation_gain_m: Option<f64>,
    pub elevation_loss_m: Option<f64>,

    // Average cabin temperature
    pub inside_temp_avg_c: Option<f64>,

    // Average outside (ambient) temperature
    pub outside_temp_avg_c: Option<f64>,

    // Regenerative braking energy (Wh)
    pub regen_wh: Option<f64>,

    pub dominant_drive_mode: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TrackPoint {
    pub ts: DateTime<Utc>,
    pub lat: f64,
    pub lng: f64,
    pub speed_mph: f64,
    pub altitude_m: Option<f64>,
}

#[derive(Debug, Default)]
pub struct TripDetectorState {
    vehicle_id: Uuid,
    active_trip_id: Option<Uuid>,
    trip_started_at: Option<DateTime<Utc>>,
    track_points: Vec<TrackPoint>,

    soc_at_start: Option<f64>,
    last_soc: Option<f64>,
    battery_capacity: Option<f64>,

    start_odometer: Option<f64>,
    last_odometer: Option<f64>,

    range_at_start: Option<f64>,
    last_range: Option<f64>,

    power_max: Option<f64>,
    power_min: Option<f64>,

    last_altitude: Option<f64>,
    elevation_gain_acc: f64,
    elevation_loss_acc: f64,

    inside_temp_sum: f64,
    inside_temp_count: u32,

    outside_temp_sum: f64,
    outside_temp_count: u32,

    regen_wh_acc: f64,
    last_regen_ts: Option<DateTime<Utc>>,

    // The vehicle reports its mode only when it changes, so the last one
    // holds, across trips too, and each mode is weighed by how long it held.
    drive_mode: Option<&'static str>,
    drive_mode_since: Option<DateTime<Utc>>,
    drive_mode_secs: HashMap<&'static str, f64>,
    last_moving_at: Option<DateTime<Utc>>,
    // When the active trip's vehicle shifted into park and has stayed there
    // (not moving). The trip ends at this time once the hold elapses.
    parked_since: Option<DateTime<Utc>>,

    // Odometer when the vehicle last shifted into gear (or ended a trip while
    // still in gear). Sparse vehicles report motion only after the first
    // odometer steps, so this marks where the upcoming trip really began.
    in_gear: bool,
    gear_odometer: Option<f64>,
    // When that shift happened, and the last location seen while parked, so
    // a backdated start also gets the matching start time and place.
    gear_at: Option<DateTime<Utc>>,
    last_parked_fix: Option<TrackPoint>,
    // Last start decision seen, so a deferred start is logged once per change.
    last_start_decision: &'static str,
}

/// A park reading more than this long before the last movement predates it:
/// the vehicle moved after that shift, so the reading is latched or carried.
const PARK_STALE_AFTER_MOTION_SECS: i64 = 30;

/// Outcome of the pending-park check for one event.
#[derive(Debug, PartialEq)]
enum ParkCheck {
    /// No park is pending.
    Idle,
    /// Parked, but not yet for the hold.
    Held,
    /// The vehicle left park before the hold elapsed.
    Cancelled,
    /// Parked for the hold: the trip ended at this shift into park.
    Closes(DateTime<Utc>),
}

/// A gear shift older than this no longer describes the trip that starts
/// now (a missed drive must not be attributed to a much later one).
const GEAR_ANCHOR_MAX_AGE_SECS: i64 = 15 * 60;

/// Drive or reverse: the vehicle is being driven whatever power says.
fn gear_engaged(gear: Option<&str>) -> Option<bool> {
    let gear = gear?;
    Some(gear.eq_ignore_ascii_case("drive") || gear.eq_ignore_ascii_case("reverse"))
}

/// Whether the gear reading is at least as recent as the power reading, so
/// it describes the vehicle now. Late or missing power then cannot hide a
/// shift into drive, and an old "park" cannot hide a newer "go".
fn gear_is_current(event: &TelemetryEvent) -> bool {
    match (event.gear_status.as_ref(), event.power_state.as_ref()) {
        (None, _) => false,
        (Some(_), None) => true,
        (Some(_), Some(_)) => {
            let gear_at = event.gear_status_ts.unwrap_or(event.ts);
            let power_at = event.power_state_ts.unwrap_or(event.ts);
            gear_at >= power_at
        }
    }
}

/// When the vehicle shifted into park, if the event shows it parked now.
/// Unlike `gear_is_current`, a newer idle power reading (legacy telemetry
/// repeats "ready" while parked) does not hide the park; only a newer drive or
/// go power state contradicts it.
fn parked_gear_observed_at(event: &TelemetryEvent) -> Option<DateTime<Utc>> {
    if !event.gear_status.as_deref()?.eq_ignore_ascii_case("park") {
        return None;
    }
    let gear_at = event.gear_status_ts.unwrap_or(event.ts);
    let power_at = event.power_state_ts.unwrap_or(event.ts);
    if matches!(event.power_state, Some(PowerState::Drive | PowerState::Go)) && power_at > gear_at {
        return None;
    }
    Some(gear_at)
}

/// When this event shows the vehicle left park after `parked_at`: a newer
/// drive or reverse gear, else a newer drive or go power state, else movement.
fn park_left_at(event: &TelemetryEvent, parked_at: DateTime<Utc>) -> Option<DateTime<Utc>> {
    let gear_at = event.gear_status_ts.unwrap_or(event.ts);
    if gear_engaged(event.gear_status.as_deref()) == Some(true) && gear_at > parked_at {
        return Some(gear_at);
    }
    let power_at = event.power_state_ts.unwrap_or(event.ts);
    if matches!(event.power_state, Some(PowerState::Drive | PowerState::Go)) && power_at > parked_at
    {
        return Some(power_at);
    }
    // A late speed reading from before the park does not end it.
    let speed_at = event.speed_mph_ts.unwrap_or(event.ts);
    event
        .speed_mph
        .filter(|speed| *speed > STOPPED_SPEED_MPH && speed_at > parked_at)
        .map(|_| speed_at)
}

/// In drive or reverse according to the newest of power and gear.
fn in_gear_now(event: &TelemetryEvent) -> Option<bool> {
    if gear_is_current(event) {
        return gear_engaged(event.gear_status.as_deref());
    }
    event
        .power_state
        .as_ref()
        .map(|power| matches!(power, PowerState::Drive | PowerState::Go))
}

/// When the signal that decides `in_gear_now` was observed.
fn in_gear_observed_at(event: &TelemetryEvent) -> DateTime<Utc> {
    if gear_is_current(event) {
        event.gear_status_ts.unwrap_or(event.ts)
    } else {
        event.power_state_ts.unwrap_or(event.ts)
    }
    .min(event.ts)
}

impl TripDetectorState {
    pub fn new(vehicle_id: Uuid) -> Self {
        Self {
            vehicle_id,
            ..Default::default()
        }
    }

    /// Returns the active trip_id so the ingestion worker can stamp each
    /// telemetry row with the in-progress trip while driving.
    pub fn active_trip_id(&self) -> Option<Uuid> {
        self.active_trip_id
    }

    /// The same start predicate used by process, exposed without trip contents.
    pub fn start_decision(&self, event: &TelemetryEvent) -> &'static str {
        // A current drive or reverse gear wakes the vehicle for trip start
        // even when power is missing or older.
        let gear_wakes =
            gear_is_current(event) && gear_engaged(event.gear_status.as_deref()).unwrap_or(false);
        if self.active_trip_id.is_some() {
            "already_active"
        } else if event.power_state.is_none() && !gear_wakes {
            "power_missing"
        } else if !gear_wakes
            && !matches!(
                event.power_state,
                Some(PowerState::Drive | PowerState::Go | PowerState::Ready)
            )
        {
            "power_not_awake"
        } else if event.speed_mph.is_none() {
            "speed_missing"
        } else if !event
            .speed_mph
            .is_some_and(|speed| speed > STOPPED_SPEED_MPH)
        {
            "speed_below_threshold"
        } else {
            "eligible"
        }
    }

    /// The trip id to stamp on a row about to be processed: `None` when this
    /// event closes the active trip by the park rule (a wake long after the
    /// park belongs to no trip yet). Pure; `process` makes the same decision.
    pub fn trip_id_for(&self, event: &TelemetryEvent) -> Option<Uuid> {
        match self.check_park(event) {
            ParkCheck::Closes(_) => None,
            _ => self.active_trip_id,
        }
    }

    /// Decides the pending park end on the readings' own times. If the vehicle
    /// left park (a newer drive or reverse gear, a newer drive or go power, or
    /// movement), the park counts only if it had lasted the hold by then;
    /// otherwise it counts once this frame is the hold past the shift.
    fn check_park(&self, event: &TelemetryEvent) -> ParkCheck {
        let (Some(parked_at), Some(_)) = (self.parked_since, self.active_trip_id) else {
            return ParkCheck::Idle;
        };
        let until = match park_left_at(event, parked_at) {
            Some(left_at) if (left_at - parked_at).num_seconds() < PARK_END_HOLD_SECS => {
                return ParkCheck::Cancelled;
            }
            Some(left_at) => left_at,
            None => event.ts,
        };
        if (until - parked_at).num_seconds() >= PARK_END_HOLD_SECS {
            ParkCheck::Closes(parked_at)
        } else {
            ParkCheck::Held
        }
    }

    /// Tracks the shift into park while a trip is active; moving or leaving
    /// park cancels the pending end. An event with no gear reading changes
    /// nothing, so legacy gear that has aged out does not cancel it. A park
    /// reading from before the trip, or more than 30 s before the last
    /// movement, is a latched or carried-forward leftover and is ignored.
    fn track_park(&mut self, event: &TelemetryEvent, is_moving: bool) {
        if is_moving {
            let speed_at = event.speed_mph_ts.unwrap_or(event.ts);
            if self
                .parked_since
                .is_none_or(|parked_at| speed_at > parked_at)
            {
                self.parked_since = None;
            }
            return;
        }
        match parked_gear_observed_at(event) {
            Some(shifted_at) => {
                let fresh = self
                    .trip_started_at
                    .is_some_and(|start| shifted_at >= start)
                    && self.last_moving_at.is_none_or(|moved| {
                        (moved - shifted_at).num_seconds() <= PARK_STALE_AFTER_MOTION_SECS
                    });
                // Periodic legacy gear re-stamps every poll; the first fresh park
                // reading is the shift, and leaving park clears it.
                if fresh && self.parked_since.is_none() {
                    self.parked_since = Some(shifted_at);
                }
            }
            None if event.gear_status.is_some() => self.parked_since = None,
            None => {}
        }
    }

    pub fn process(&mut self, event: &TelemetryEvent) -> TripEvent {
        let closed_on_arrival = match self.check_park(event) {
            ParkCheck::Closes(parked_at) => {
                tracing::debug!(
                    vehicle_id = %self.vehicle_id,
                    reason = "parked",
                    "trip detector left driving"
                );
                Some(self.close_trip(parked_at))
            }
            ParkCheck::Cancelled => {
                self.parked_since = None;
                None
            }
            ParkCheck::Held | ParkCheck::Idle => None,
        };
        let start_decision = self.start_decision(event);
        if start_decision != self.last_start_decision {
            if !matches!(start_decision, "eligible" | "already_active") {
                tracing::debug!(
                    vehicle_id = %self.vehicle_id,
                    reason = start_decision,
                    "trip start deferred"
                );
            }
            self.last_start_decision = start_decision;
        }
        let power = event.power_state.as_ref();
        let speed = event.speed_mph.unwrap_or(0.0);
        let ts = event.ts;

        if let Some(soc) = event.battery_level {
            self.last_soc = Some(soc);
        }
        if let Some(cap) = event.battery_capacity_wh {
            self.battery_capacity = Some(cap);
        }
        let prior_odometer = self.last_odometer;
        if let Some(odo) = event.odometer_miles {
            self.last_odometer = Some(odo);
        }
        if let Some(r) = event.distance_to_empty_mi {
            self.last_range = Some(r);
        }

        self.track_drive_mode(event);

        let is_moving = speed > STOPPED_SPEED_MPH;
        // Sleep ends a trip unless a newer drive or reverse gear says the
        // vehicle is still being driven.
        let is_asleep = matches!(power, Some(PowerState::Sleep))
            && !(gear_is_current(event)
                && gear_engaged(event.gear_status.as_deref()).unwrap_or(false));

        if let Some(in_gear) = in_gear_now(event) {
            if in_gear != self.in_gear {
                tracing::debug!(
                    vehicle_id = %self.vehicle_id,
                    in_gear,
                    "trip detector gear state changed"
                );
            }
            if in_gear && !self.in_gear {
                self.gear_odometer = prior_odometer.or(event.odometer_miles);
                // The shift happened when the deciding signal was observed,
                // which can be well before a late frame is processed.
                self.gear_at = Some(in_gear_observed_at(event));
            } else if !in_gear {
                self.gear_odometer = None;
                self.gear_at = None;
            }
            self.in_gear = in_gear;
        }

        tracing::trace!(
            vehicle_id = %self.vehicle_id,
            start_decision,
            is_moving,
            is_asleep,
            in_gear = self.in_gear,
            active = self.active_trip_id.is_some(),
            "trip signals evaluated"
        );

        if self.active_trip_id.is_some() {
            if let Some((lat, lng)) = valid_location_pair(event.latitude, event.longitude) {
                self.track_points.push(TrackPoint {
                    ts,
                    lat,
                    lng,
                    speed_mph: speed,
                    altitude_m: event.altitude_m,
                });
            }

            // Power envelope
            if let Some(kw) = event.power_kw {
                self.power_max = Some(self.power_max.map_or(kw, |m: f64| m.max(kw)));
                self.power_min = Some(self.power_min.map_or(kw, |m: f64| m.min(kw)));
            }

            // Elevation gain/loss from consecutive altitude samples
            if let Some(alt) = event.altitude_m {
                if let Some(prev) = self.last_altitude {
                    let delta = alt - prev;
                    if delta > 0.0 {
                        self.elevation_gain_acc += delta;
                    } else {
                        self.elevation_loss_acc += -delta;
                    }
                }
                self.last_altitude = Some(alt);
            }

            // Inside (cabin) temperature running average
            if let Some(t) = event.cabin_temp_c {
                self.inside_temp_sum += t;
                self.inside_temp_count += 1;
            }

            // Outside (ambient) temperature running average
            if let Some(t) = event.outside_temp_c {
                self.outside_temp_sum += t;
                self.outside_temp_count += 1;
            }

            // Regen energy: negative regen_power_kw × Δt
            if let (Some(last_t), Some(kw)) = (self.last_regen_ts, event.regen_power_kw) {
                // Clamp dt to 0 so out-of-order events don't corrupt the accumulator.
                let dt_hours = ((ts - last_t).num_milliseconds() as f64 / 3_600_000.0).max(0.0);
                if kw.is_finite() && kw < 0.0 {
                    self.regen_wh_acc += kw.abs() * 1000.0 * dt_hours;
                }
            }
        }

        // Partial state frames must not shorten the energy sample interval.
        // Keep the boundary monotonic when a regen sample arrives late.
        if event.regen_power_kw.is_some_and(f64::is_finite)
            && self.last_regen_ts.is_none_or(|prior| ts >= prior)
        {
            self.last_regen_ts = Some(ts);
        }

        // Where the vehicle sat before shifting: the start of the next trip.
        // Fixes after the shift may already be on the road, unseen.
        if self.active_trip_id.is_none() && !self.in_gear && !is_moving {
            if let Some((lat, lng)) = valid_location_pair(event.latitude, event.longitude) {
                self.last_parked_fix = Some(TrackPoint {
                    ts,
                    lat,
                    lng,
                    speed_mph: 0.0,
                    altitude_m: event.altitude_m,
                });
            }
        }

        // ── Trip START ──────────────────────────────────────────────────────
        if start_decision == "eligible" {
            let trip_id = Uuid::new_v4();
            self.active_trip_id = Some(trip_id);
            self.soc_at_start = self.last_soc;
            let fresh =
                |at: DateTime<Utc>| at <= ts && (ts - at).num_seconds() <= GEAR_ANCHOR_MAX_AGE_SECS;
            let gear_at = self.gear_at.take().filter(|at| fresh(*at));
            let gear_odometer = self.gear_odometer.take().filter(|_| gear_at.is_some());
            // Motion may first be seen after the odometer has already
            // advanced, or on a sample carrying no odometer at all; the
            // reading before that motion is the trip's true starting point.
            let current_odometer = event.odometer_miles.or(prior_odometer);
            self.start_odometer = match (gear_odometer, prior_odometer) {
                (Some(gear), _) if current_odometer.is_none_or(|now| gear <= now) => Some(gear),
                (_, Some(prior)) if event.odometer_miles.is_some_and(|now| now > prior) => {
                    Some(prior)
                }
                _ => current_odometer,
            };
            // Sparse vehicles see motion only after the first odometer steps.
            // When the start odometer is backdated, backdate the start time to
            // the shift and the start place to where the vehicle was parked,
            // so duration, average speed, and start geofences agree with it.
            let backdated = matches!(
                (self.start_odometer, current_odometer),
                (Some(start), Some(now)) if start < now
            );
            let started_at = if backdated { gear_at.unwrap_or(ts) } else { ts };
            self.trip_started_at = Some(started_at);
            self.drive_mode_secs.clear();
            self.drive_mode_since = Some(started_at);
            let parked_fix = self.last_parked_fix.take();
            if backdated {
                if let Some(fix) = parked_fix.filter(|fix| fresh(fix.ts)) {
                    self.track_points.push(fix);
                }
            }
            self.range_at_start = self.last_range;
            self.last_moving_at = Some(ts);
            self.parked_since = None;
            self.last_altitude = event.altitude_m;
            self.elevation_gain_acc = 0.0;
            self.elevation_loss_acc = 0.0;
            self.inside_temp_sum = 0.0;
            self.inside_temp_count = 0;
            self.outside_temp_sum = 0.0;
            self.outside_temp_count = 0;
            self.regen_wh_acc = 0.0;
            self.last_regen_ts = Some(ts);
            self.power_max = event.power_kw;
            self.power_min = event.power_kw;

            if let Some((lat, lng)) = valid_location_pair(event.latitude, event.longitude) {
                self.track_points.push(TrackPoint {
                    ts,
                    lat,
                    lng,
                    speed_mph: speed,
                    altitude_m: event.altitude_m,
                });
            }
            tracing::debug!(
                vehicle_id = %self.vehicle_id,
                trip_id = %trip_id,
                reason = start_decision,
                power_state = ?event.power_state,
                in_gear = self.in_gear,
                speed_mph = speed,
                backdated,
                closed_previous = closed_on_arrival.is_some(),
                "trip detector moved to driving"
            );
            // The worker and replay act on TripEnded alone; when this event
            // also closed the previous trip, that close is what is reported
            // and the new trip is already active.
            return closed_on_arrival.unwrap_or(TripEvent::TripStarted {
                trip_id,
                started_at,
            });
        }

        // ── Trip END ────────────────────────────────────────────────────────
        if self.active_trip_id.is_some() {
            if is_moving {
                self.last_moving_at = Some(ts);
            }
            self.track_park(event, is_moving);

            let stopped_long_enough = self
                .last_moving_at
                .is_some_and(|last| (ts - last).num_seconds() > STOPPED_DURATION_SECS);

            if is_asleep || stopped_long_enough {
                if let Some(trip_id) = self.active_trip_id {
                    tracing::debug!(
                        vehicle_id = %self.vehicle_id,
                        trip_id = %trip_id,
                        reason = if is_asleep { "asleep" } else { "stopped" },
                        duration_ms = (ts - self.trip_started_at.unwrap_or(ts)).num_milliseconds(),
                        "trip detector left driving"
                    );
                }
                // A trip that parked ended when it parked.
                return self.close_trip(self.parked_since.unwrap_or(ts));
            }
        }

        closed_on_arrival.unwrap_or(TripEvent::NoChange)
    }

    /// Credit the held mode with the time since it was last looked at, then
    /// take on the event's own. An unrecognised mode does not replace a known one.
    fn track_drive_mode(&mut self, event: &TelemetryEvent) {
        if self.active_trip_id.is_some() {
            self.hold_drive_mode_until(event.ts);
        }
        if let Some(mode) = event
            .drive_mode
            .as_ref()
            .filter(|mode| **mode != DriveMode::Unknown || self.drive_mode.is_none())
        {
            self.drive_mode = Some(mode.as_str());
        }
    }

    fn hold_drive_mode_until(&mut self, at: DateTime<Utc>) {
        let since = *self.drive_mode_since.get_or_insert(at);
        if at <= since {
            return;
        }
        self.drive_mode_since = Some(at);
        if let Some(mode) = self.drive_mode {
            *self.drive_mode_secs.entry(mode).or_default() +=
                (at - since).num_milliseconds() as f64 / 1_000.0;
        }
    }

    /// The mode the trip was driven in longest.
    fn dominant_drive_mode(&self) -> Option<String> {
        self.drive_mode_secs
            .iter()
            .max_by(|a, b| a.1.total_cmp(b.1).then_with(|| b.0.cmp(a.0)))
            .map(|(mode, _)| *mode)
            .or(self.drive_mode)
            .map(str::to_string)
    }

    fn close_trip(&mut self, ended_at: DateTime<Utc>) -> TripEvent {
        let trip_id = self.active_trip_id.unwrap_or_else(Uuid::new_v4);
        self.hold_drive_mode_until(ended_at);

        let inside_temp_avg = if self.inside_temp_count > 0 {
            Some(self.inside_temp_sum / self.inside_temp_count as f64)
        } else {
            None
        };
        let outside_temp_avg = if self.outside_temp_count > 0 {
            Some(self.outside_temp_sum / self.outside_temp_count as f64)
        } else {
            None
        };
        let elevation_gain = if self.elevation_gain_acc > 0.0 {
            Some(self.elevation_gain_acc)
        } else {
            None
        };
        let elevation_loss = if self.elevation_loss_acc > 0.0 {
            Some(self.elevation_loss_acc)
        } else {
            None
        };
        let regen_wh = if self.regen_wh_acc > 0.0 {
            Some(self.regen_wh_acc)
        } else {
            None
        };

        let data = CompletedTripData {
            trip_id,
            vehicle_id: self.vehicle_id,
            started_at: self.trip_started_at.unwrap_or(ended_at),
            ended_at,
            points: std::mem::take(&mut self.track_points),
            soc_start: self.soc_at_start,
            soc_end: self.last_soc,
            battery_capacity_wh: self.battery_capacity,
            start_odometer_mi: self.start_odometer,
            end_odometer_mi: self.last_odometer,
            range_start_mi: self.range_at_start,
            range_end_mi: self.last_range,
            power_max_kw: self.power_max,
            power_min_kw: self.power_min,
            elevation_gain_m: elevation_gain,
            elevation_loss_m: elevation_loss,
            inside_temp_avg_c: inside_temp_avg,
            outside_temp_avg_c: outside_temp_avg,
            regen_wh,
            dominant_drive_mode: self.dominant_drive_mode(),
        };

        self.active_trip_id = None;
        self.trip_started_at = None;
        self.soc_at_start = None;
        self.last_moving_at = None;
        self.parked_since = None;
        self.start_odometer = None;
        self.range_at_start = None;
        self.power_max = None;
        self.power_min = None;
        self.last_altitude = None;
        self.elevation_gain_acc = 0.0;
        self.elevation_loss_acc = 0.0;
        self.inside_temp_sum = 0.0;
        self.inside_temp_count = 0;
        self.outside_temp_sum = 0.0;
        self.outside_temp_count = 0;
        self.regen_wh_acc = 0.0;
        self.last_regen_ts = None;
        self.drive_mode_since = None;
        if self.in_gear {
            self.gear_odometer = self.last_odometer;
            self.gear_at = Some(ended_at);
        }

        TripEvent::TripEnded { trip: data }
    }
}

/// Compute distance from odometer delta if both endpoints are available.
/// Falls back to GPS haversine if odometer is missing or the delta is zero.
pub fn compute_distance_odometer_or_gps(
    start_odo: Option<f64>,
    end_odo: Option<f64>,
    points: &[TrackPoint],
) -> f64 {
    if let (Some(s), Some(e)) = (start_odo, end_odo) {
        let delta = e - s;
        if delta > 0.0 {
            return delta;
        }
    }
    compute_distance_miles(points)
}

/// Estimate trip energy using a ranked ensemble strategy.
/// Returns `(energy_wh, strategy_name)` or `None` if no strategy applies.
pub fn compute_trip_energy(
    soc_start: Option<f64>,
    soc_end: Option<f64>,
    battery_capacity_wh: Option<f64>,
    range_start_mi: Option<f64>,
    range_end_mi: Option<f64>,
    distance_miles: f64,
    historical_wh_per_mi: Option<f64>,
) -> Option<(f64, &'static str)> {
    // Strategy 1: SOC delta × pack capacity (most accurate)
    if let (Some(s0), Some(s1), Some(cap)) = (soc_start, soc_end, battery_capacity_wh) {
        let delta_pct = s0 - s1;
        if delta_pct >= 1.0 {
            return Some(((delta_pct / 100.0) * cap, "soc_delta"));
        }
    }
    // Strategy 2: Range delta × historical efficiency coefficient
    if let (Some(r0), Some(r1)) = (range_start_mi, range_end_mi) {
        let range_delta = r0 - r1;
        if range_delta >= 1.0 {
            if let Some(eff) = historical_wh_per_mi {
                return Some((range_delta * eff, "range_delta"));
            }
        }
    }
    // Strategy 3: Distance × historical efficiency (final fallback)
    if let Some(eff) = historical_wh_per_mi {
        if distance_miles > 0.0 {
            return Some((distance_miles * eff, "historical"));
        }
    }
    None
}

pub fn compute_distance_miles(points: &[TrackPoint]) -> f64 {
    points
        .windows(2)
        .map(|w| haversine_miles(w[0].lat, w[0].lng, w[1].lat, w[1].lng))
        .sum()
}

pub fn haversine_miles(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    const R: f64 = 3_958.8;
    let dlat = (lat2 - lat1).to_radians();
    let dlon = (lon2 - lon1).to_radians();
    let a = (dlat / 2.0).sin().powi(2)
        + lat1.to_radians().cos() * lat2.to_radians().cos() * (dlon / 2.0).sin().powi(2);
    2.0 * R * a.sqrt().asin()
}

#[cfg(test)]
mod tests {
    mod drive_modes {
        use super::super::*;
        use chrono::Duration;

        /// Drives for `minutes`, reporting each mode once at its minute, and
        /// returns the mode the trip is filed under.
        fn drive(
            detector: &mut TripDetectorState,
            start: DateTime<Utc>,
            modes: &[(i64, DriveMode)],
            minutes: i64,
        ) -> Option<String> {
            for minute in 0..=minutes {
                let ts = start + Duration::minutes(minute);
                let mut event = TelemetryEvent::empty(Uuid::nil(), ts);
                event.power_state = Some(PowerState::Go);
                event.power_state_ts = Some(ts);
                event.speed_mph = Some(40.0);
                event.drive_mode = modes
                    .iter()
                    .find(|(at, _)| *at == minute)
                    .map(|(_, mode)| mode.clone());
                detector.process(&event);
            }
            let ts = start + Duration::minutes(minutes) + Duration::seconds(10);
            let mut asleep = TelemetryEvent::empty(Uuid::nil(), ts);
            asleep.power_state = Some(PowerState::Sleep);
            asleep.power_state_ts = Some(ts);
            match detector.process(&asleep) {
                TripEvent::TripEnded { trip } => trip.dominant_drive_mode,
                other => panic!("trip did not end: {other:?}"),
            }
        }

        #[test]
        fn a_mode_counts_for_as_long_as_it_held() {
            let mut detector = TripDetectorState::new(Uuid::nil());
            let start = Utc::now();
            // Three reports of Sport, but Conserve for most of the drive.
            let modes = [
                (0, DriveMode::Sport),
                (1, DriveMode::Sport),
                (2, DriveMode::Sport),
                (3, DriveMode::Conserve),
            ];
            assert_eq!(
                drive(&mut detector, start, &modes, 20).as_deref(),
                Some("conserve")
            );
        }

        #[test]
        fn a_mode_reported_once_carries_into_the_next_trip() {
            let mut detector = TripDetectorState::new(Uuid::nil());
            let start = Utc::now();
            drive(&mut detector, start, &[(0, DriveMode::Snow)], 5);
            let next = start + Duration::hours(3);
            assert_eq!(drive(&mut detector, next, &[], 5).as_deref(), Some("snow"));
            // An unrecognised mode does not hide the one it was in.
            let last = next + Duration::hours(3);
            assert_eq!(
                drive(&mut detector, last, &[(1, DriveMode::Unknown)], 5).as_deref(),
                Some("snow")
            );
        }

        #[test]
        fn a_trip_with_no_mode_has_none() {
            let mut detector = TripDetectorState::new(Uuid::nil());
            assert_eq!(drive(&mut detector, Utc::now(), &[], 5), None);
        }
    }

    mod gear_signals {
        use super::super::*;
        use chrono::Duration;

        fn sample(ts: DateTime<Utc>) -> TelemetryEvent {
            TelemetryEvent::empty(Uuid::nil(), ts)
        }

        #[test]
        fn a_current_drive_gear_wakes_a_vehicle_with_stale_sleep_power() {
            let at = Utc::now();
            let mut detector = TripDetectorState::new(Uuid::nil());
            let mut event = sample(at);
            event.power_state = Some(PowerState::Sleep);
            event.power_state_ts = Some(at - Duration::hours(8));
            event.gear_status = Some("drive".into());
            event.gear_status_ts = Some(at - Duration::seconds(20));
            event.speed_mph = Some(25.0);
            assert_eq!(detector.start_decision(&event), "eligible");
            assert!(matches!(
                detector.process(&event),
                TripEvent::TripStarted { .. }
            ));
            // The stale sleep does not end the trip on the next frame.
            event.ts = at + Duration::seconds(30);
            assert_eq!(detector.process(&event), TripEvent::NoChange);
        }

        #[test]
        fn newer_sleep_or_park_still_wins() {
            let at = Utc::now();
            let detector = TripDetectorState::new(Uuid::nil());
            let mut event = sample(at);
            event.power_state = Some(PowerState::Sleep);
            event.power_state_ts = Some(at);
            event.gear_status = Some("drive".into());
            event.gear_status_ts = Some(at - Duration::minutes(10));
            event.speed_mph = Some(25.0);
            assert_eq!(detector.start_decision(&event), "power_not_awake");
            event.power_state = None;
            event.gear_status = Some("park".into());
            assert_eq!(detector.start_decision(&event), "power_missing");
        }

        #[test]
        fn gear_alone_backdates_the_start_when_power_is_late() {
            let at = Utc::now();
            let mut detector = TripDetectorState::new(Uuid::nil());
            let mut parked = sample(at);
            parked.odometer_miles = Some(100.0);
            parked.latitude = Some(30.0);
            parked.longitude = Some(-97.0);
            detector.process(&parked);
            let mut shift = sample(at + Duration::seconds(30));
            shift.gear_status = Some("drive".into());
            shift.gear_status_ts = Some(shift.ts);
            detector.process(&shift);
            // Motion is first seen after the odometer has already stepped.
            let mut moving = sample(at + Duration::seconds(120));
            moving.gear_status = Some("drive".into());
            moving.gear_status_ts = Some(shift.ts);
            moving.odometer_miles = Some(101.24);
            moving.speed_mph = Some(30.0);
            let TripEvent::TripStarted { started_at, .. } = detector.process(&moving) else {
                panic!("expected a trip start");
            };
            assert_eq!(started_at, shift.ts, "start is the shift into drive");
            let mut parked_again = sample(at + Duration::seconds(600));
            parked_again.gear_status = Some("park".into());
            parked_again.gear_status_ts = Some(parked_again.ts);
            parked_again.power_state = Some(PowerState::Sleep);
            parked_again.power_state_ts = Some(parked_again.ts);
            let TripEvent::TripEnded { trip } = detector.process(&parked_again) else {
                panic!("expected the trip to end");
            };
            assert_eq!(trip.start_odometer_mi, Some(100.0));
        }
    }

    mod park_end {
        use super::super::*;
        use chrono::Duration;

        fn at() -> DateTime<Utc> {
            "2024-01-15T18:00:00Z".parse().unwrap()
        }

        /// A fused-style sample: gear and power both stamped with the event
        /// time, as legacy periodic telemetry reports them.
        fn frame(secs: i64, gear: Option<&str>, speed: f64, odo: f64) -> TelemetryEvent {
            let ts = at() + Duration::seconds(secs);
            let mut event = TelemetryEvent::empty(Uuid::nil(), ts);
            event.power_state = Some(if gear == Some("park") || speed == 0.0 && gear.is_none() {
                PowerState::Ready
            } else {
                PowerState::Drive
            });
            event.power_state_ts = Some(ts);
            event.gear_status = gear.map(str::to_string);
            event.gear_status_ts = gear.map(|_| ts);
            event.speed_mph = Some(speed);
            event.odometer_miles = Some(odo);
            event.latitude = Some(30.0);
            event.longitude = Some(-97.0);
            event
        }

        fn ended(
            detector: &mut TripDetectorState,
            event: &TelemetryEvent,
        ) -> Option<CompletedTripData> {
            match detector.process(event) {
                TripEvent::TripEnded { trip } => Some(trip),
                _ => None,
            }
        }

        #[test]
        fn two_errands_split_at_the_park_after_a_short_stop() {
            let mut d = TripDetectorState::new(Uuid::nil());
            for (secs, odo) in [(0, 100.0), (30, 100.5), (60, 101.0)] {
                d.process(&frame(secs, Some("drive"), 30.0, odo));
            }
            let first_id = d.active_trip_id().expect("first trip active");
            // Shift into park at +90 s, then 3 min 45 s of parked frames.
            let mut first = None;
            for secs in (90..=90 + 225).step_by(10) {
                if let Some(trip) = ended(&mut d, &frame(secs, Some("park"), 0.0, 101.2)) {
                    first = Some((secs, trip));
                    break;
                }
            }
            let (closed_at, first) = first.expect("park ends the first trip");
            assert_eq!(first.trip_id, first_id);
            assert_eq!(first.ended_at, at() + Duration::seconds(90));
            assert_eq!(
                closed_at,
                90 + PARK_END_HOLD_SECS,
                "closed once the hold elapsed"
            );
            assert_eq!(first.end_odometer_mi, Some(101.2));
            assert!(d.active_trip_id().is_none());

            // Second errand: reverse, then drive.
            d.process(&frame(90 + 225, Some("reverse"), 0.0, 101.2));
            d.process(&frame(90 + 240, Some("drive"), 20.0, 101.4));
            let second_id = d.active_trip_id().expect("second trip active");
            assert_ne!(second_id, first_id);
            let sleep = {
                let mut event = frame(90 + 400, Some("park"), 0.0, 102.0);
                event.power_state = Some(PowerState::Sleep);
                event
            };
            let second = ended(&mut d, &sleep).expect("sleep ends the second trip");
            assert_eq!(second.trip_id, second_id);
            // Anchored to the shift out of park, and the odometer before it.
            assert_eq!(second.started_at, at() + Duration::seconds(90 + 225));
            assert_eq!(second.start_odometer_mi, Some(101.2));
        }

        #[test]
        fn drive_park_reverse_manoeuvre_under_the_hold_stays_one_trip() {
            let mut d = TripDetectorState::new(Uuid::nil());
            d.process(&frame(0, Some("drive"), 30.0, 100.0));
            for (secs, gear, speed) in [
                (60, "park", 0.0),
                (70, "park", 0.0),
                (75, "reverse", 0.0),
                (80, "reverse", 3.0),
                (95, "drive", 5.0),
                (150, "drive", 25.0),
                (300, "park", 0.0),
                (310, "park", 0.0),
            ] {
                assert_eq!(
                    d.process(&frame(secs, Some(gear), speed, 100.5)),
                    TripEvent::NoChange,
                    "{gear} at {secs}"
                );
            }
            assert!(d.active_trip_id().is_some());
            let trip = ended(
                &mut d,
                &frame(300 + PARK_END_HOLD_SECS, Some("park"), 0.0, 100.5),
            )
            .expect("a real park ends the trip");
            assert_eq!(trip.ended_at, at() + Duration::seconds(300));
        }

        #[test]
        fn a_wake_hours_after_park_ends_at_the_park_and_starts_the_next_trip() {
            let mut d = TripDetectorState::new(Uuid::nil());
            d.process(&frame(0, Some("drive"), 30.0, 100.0));
            let first_id = d.active_trip_id().unwrap();
            d.process(&frame(60, Some("park"), 0.0, 101.0));
            // Nothing for five hours, then the vehicle is driven away.
            let wake = frame(60 + 5 * 3600, Some("drive"), 25.0, 101.0);
            assert_eq!(
                d.trip_id_for(&wake),
                None,
                "the wake row belongs to no old trip"
            );
            assert_eq!(
                d.trip_id_for(&frame(90, Some("park"), 0.0, 101.0)),
                Some(first_id)
            );
            let trip = ended(&mut d, &wake).expect("the wake closes the old trip first");
            assert_eq!(trip.trip_id, first_id);
            assert_eq!(trip.ended_at, at() + Duration::seconds(60));
            assert!(
                trip.points.iter().all(|p| p.ts <= trip.ended_at),
                "the wake frame is not part of the old trip"
            );
            let second_id = d
                .active_trip_id()
                .expect("the same frame starts a new trip");
            assert_ne!(second_id, first_id);
            let sleep = {
                let mut event = frame(60 + 5 * 3600 + 60, Some("park"), 0.0, 102.0);
                event.power_state = Some(PowerState::Sleep);
                event
            };
            let second = ended(&mut d, &sleep).expect("second trip ends");
            assert_eq!(second.start_odometer_mi, Some(101.0));
            assert_eq!(second.started_at, wake.ts);
        }

        #[test]
        fn sleep_after_park_ends_at_the_park() {
            let mut d = TripDetectorState::new(Uuid::nil());
            d.process(&frame(0, Some("drive"), 30.0, 100.0));
            d.process(&frame(60, Some("park"), 0.0, 101.0));
            let mut sleep = frame(90, Some("park"), 0.0, 101.0);
            sleep.power_state = Some(PowerState::Sleep);
            let trip = ended(&mut d, &sleep).expect("sleep ends the trip");
            assert_eq!(trip.ended_at, at() + Duration::seconds(60));
        }

        #[test]
        fn a_stale_park_reading_does_not_end_a_trip_mid_drive() {
            let mut d = TripDetectorState::new(Uuid::nil());
            let mut start = frame(0, Some("park"), 30.0, 100.0);
            start.power_state = Some(PowerState::Go);
            d.process(&start);
            // Stopped at a light with the same old park reading carried.
            for secs in [100, 150, 200, 250] {
                let mut stopped = frame(secs, Some("park"), 0.0, 100.5);
                stopped.gear_status_ts = Some(at());
                stopped.power_state = Some(PowerState::Go);
                stopped.power_state_ts = Some(at() + Duration::seconds(secs));
                assert_eq!(d.process(&stopped), TripEvent::NoChange, "{secs}");
            }
        }

        /// Parallax frames are partial: gear and power are latched until they
        /// change, and a frame often carries only speed.
        mod latched {
            use super::super::super::*;
            use crate::ingestion::trip_signals::TripSignalFusion;
            use chrono::Duration;

            fn base() -> DateTime<Utc> {
                "2024-01-15T18:00:00Z".parse().unwrap()
            }

            fn partial(secs: i64) -> TelemetryEvent {
                TelemetryEvent::empty(Uuid::nil(), base() + Duration::seconds(secs))
            }

            fn state(secs: i64, gear: &str, power: PowerState) -> TelemetryEvent {
                let mut event = partial(secs);
                event.gear_status = Some(gear.into());
                event.gear_status_ts = Some(event.ts);
                event.power_state = Some(power);
                event.power_state_ts = Some(event.ts);
                event
            }

            fn speed(secs: i64, mph: f64) -> TelemetryEvent {
                let mut event = partial(secs);
                event.speed_mph = Some(mph);
                event.odometer_miles = Some(100.0 + secs as f64 / 100.0);
                event
            }

            fn run(
                d: &mut TripDetectorState,
                fusion: &mut TripSignalFusion,
                event: &TelemetryEvent,
            ) -> TripEvent {
                d.process(&fusion.fuse(event))
            }

            /// Drive, then park at +100 s (latched), ready for the gap cases.
            fn parked_at_100() -> (TripDetectorState, TripSignalFusion, Uuid) {
                let mut d = TripDetectorState::new(Uuid::nil());
                let mut fusion = TripSignalFusion::new(true);
                run(&mut d, &mut fusion, &state(0, "drive", PowerState::Go));
                run(&mut d, &mut fusion, &speed(10, 30.0));
                run(&mut d, &mut fusion, &speed(90, 20.0));
                run(&mut d, &mut fusion, &state(100, "park", PowerState::Ready));
                run(&mut d, &mut fusion, &speed(101, 0.0));
                let id = d.active_trip_id().expect("trip active");
                assert_eq!(d.parked_since, Some(base() + Duration::seconds(100)));
                (d, fusion, id)
            }

            #[test]
            fn a_stale_latched_park_does_not_end_a_trip_mid_drive() {
                let mut d = TripDetectorState::new(Uuid::nil());
                let mut fusion = TripSignalFusion::new(true);
                // Parked and ready long before the drive; the trip then starts
                // on speed alone while that park is still latched.
                run(&mut d, &mut fusion, &state(-300, "park", PowerState::Ready));
                assert!(matches!(
                    run(&mut d, &mut fusion, &speed(0, 30.0)),
                    TripEvent::TripStarted { .. }
                ));
                for secs in [60, 120, 180, 250] {
                    assert_eq!(
                        run(&mut d, &mut fusion, &speed(secs, 0.0)),
                        TripEvent::NoChange,
                        "stopped at {secs}"
                    );
                    assert_eq!(d.parked_since, None);
                }
                // A park that predates the last movement is stale too.
                run(&mut d, &mut fusion, &speed(260, 30.0));
                run(&mut d, &mut fusion, &state(200, "park", PowerState::Ready));
                assert_eq!(d.parked_since, None);
            }

            #[test]
            fn a_moving_frame_after_a_gap_stays_one_trip_when_park_was_short() {
                let (mut d, mut fusion, id) = parked_at_100();
                // The next frame arrives 4 minutes on, but its own readings
                // say the car shifted into drive 60 s after parking.
                let mut moving = speed(340, 40.0);
                moving.gear_status = Some("drive".into());
                moving.gear_status_ts = Some(base() + Duration::seconds(160));
                assert_eq!(run(&mut d, &mut fusion, &moving), TripEvent::NoChange);
                assert_eq!(d.active_trip_id(), Some(id));
                assert_eq!(d.parked_since, None);
            }

            #[test]
            fn a_moving_frame_after_a_long_park_closes_at_the_park_and_starts_a_trip() {
                let (mut d, mut fusion, id) = parked_at_100();
                let mut moving = speed(340, 40.0);
                moving.gear_status = Some("drive".into());
                moving.gear_status_ts = Some(base() + Duration::seconds(230));
                assert_eq!(d.trip_id_for(&moving), None);
                let TripEvent::TripEnded { trip } = run(&mut d, &mut fusion, &moving) else {
                    panic!("the old trip closes first");
                };
                assert_eq!(trip.trip_id, id);
                assert_eq!(trip.ended_at, base() + Duration::seconds(100));
                let next = d
                    .active_trip_id()
                    .expect("the same frame starts the next trip");
                assert_ne!(next, id);
                assert_eq!(d.trip_id_for(&fusion.fuse(&speed(345, 40.0))), Some(next));
            }

            #[test]
            fn a_late_speed_reading_from_before_the_park_does_not_cancel_it() {
                let (mut d, mut fusion, id) = parked_at_100();
                let mut late = speed(130, 40.0);
                late.speed_mph_ts = Some(base() + Duration::seconds(95));
                assert_eq!(d.process(&late), TripEvent::NoChange);
                assert_eq!(d.parked_since, Some(base() + Duration::seconds(100)));
                let TripEvent::TripEnded { trip } = run(&mut d, &mut fusion, &speed(225, 0.0))
                else {
                    panic!("the park still ends the trip");
                };
                assert_eq!(trip.trip_id, id);
                assert_eq!(trip.ended_at, base() + Duration::seconds(100));
            }

            #[test]
            fn a_frame_from_before_the_trip_never_sets_parked_since() {
                let mut d = TripDetectorState::new(Uuid::nil());
                let mut fusion = TripSignalFusion::new(true);
                run(&mut d, &mut fusion, &state(100, "drive", PowerState::Go));
                run(&mut d, &mut fusion, &speed(110, 30.0));
                let started = d.trip_started_at.expect("started");
                let mut early = state(120, "park", PowerState::Ready);
                early.gear_status_ts = Some(started - Duration::seconds(1));
                early.speed_mph = Some(0.0);
                d.process(&early);
                assert_eq!(d.parked_since, None);
            }
        }

        #[test]
        fn replay_rows_without_gear_or_power_times_keep_the_old_rules() {
            use crate::ingestion::trip_signals::TripSignalFusion;
            // Stored rows carry no *_ts fields; fusion stamps them with the
            // row time, so a parked row ends the trip 120 s after the shift.
            let mut fusion = TripSignalFusion::default();
            let mut d = TripDetectorState::new(Uuid::nil());
            let row = |secs: i64, gear: &str, speed: f64| {
                let mut event = frame(secs, Some(gear), speed, 100.0);
                event.gear_status_ts = None;
                event.power_state_ts = None;
                event
            };
            let mut ended_at = None;
            for event in [
                row(0, "drive", 30.0),
                row(60, "park", 0.0),
                row(120, "park", 0.0),
                row(180, "park", 0.0),
            ] {
                if let TripEvent::TripEnded { trip } = d.process(&fusion.fuse_from(&event, false).0)
                {
                    ended_at = Some((event.ts, trip.ended_at));
                }
            }
            let (closed_on, trip_end) = ended_at.expect("park ends the replayed trip");
            assert_eq!(trip_end, at() + Duration::seconds(60));
            assert_eq!(closed_on, at() + Duration::seconds(180));
        }

        #[test]
        fn without_gear_the_sleep_and_five_minute_rules_are_unchanged() {
            let mut d = TripDetectorState::new(Uuid::nil());
            d.process(&frame(0, None, 30.0, 100.0));
            // A 3 min 45 s stop does not end a trip that never reports gear.
            for secs in [60, 120, 285] {
                assert_eq!(
                    d.process(&frame(secs, None, 0.0, 100.8)),
                    TripEvent::NoChange
                );
            }
            let trip = ended(&mut d, &frame(60 + 301, None, 0.0, 100.8)).expect("5 min rule");
            assert_eq!(trip.ended_at, at() + Duration::seconds(361));
        }
    }

    use super::*;
    use crate::models::telemetry::PowerState;
    use chrono::Duration;

    fn mk_event_base(power: PowerState, speed: f64, offset_secs: i64) -> TelemetryEvent {
        let base: DateTime<Utc> = "2024-01-15T08:00:00Z".parse().unwrap();
        let ts = base + chrono::Duration::seconds(offset_secs);
        TelemetryEvent {
            latitude: Some(30.267),
            longitude: Some(-97.743),
            speed_mph: Some(speed),
            battery_level: Some(80.0),
            battery_capacity_wh: Some(135_000.0),
            power_state: Some(power),
            ..TelemetryEvent::empty(Uuid::nil(), ts)
        }
    }

    fn mk_event(power: PowerState, speed: f64, offset_secs: i64) -> TelemetryEvent {
        mk_event_base(power, speed, offset_secs)
    }

    /// Standby used to be read as Unknown; naming it must not move a trip.
    #[test]
    fn standby_neither_starts_nor_ends_a_trip_just_like_unknown() {
        for power in [PowerState::Standby, PowerState::Unknown] {
            let mut parked = TripDetectorState::new(Uuid::new_v4());
            let sample = mk_event(power.clone(), 35.0, 0);
            assert_eq!(parked.start_decision(&sample), "power_not_awake");
            assert!(matches!(parked.process(&sample), TripEvent::NoChange));

            let mut driving = TripDetectorState::new(Uuid::new_v4());
            driving.process(&mk_event(PowerState::Drive, 35.0, 0));
            assert!(matches!(
                driving.process(&mk_event(power, 0.0, 10)),
                TripEvent::NoChange
            ));
            assert!(driving.active_trip_id().is_some());
        }
    }

    #[test]
    fn start_diagnostics_match_actual_detector_decisions() {
        let mut detector = TripDetectorState::new(Uuid::nil());
        let mut sample = TelemetryEvent::empty(Uuid::nil(), Utc::now());
        assert_eq!(detector.start_decision(&sample), "power_missing");
        sample.power_state = Some(PowerState::Sleep);
        assert_eq!(detector.start_decision(&sample), "power_not_awake");
        sample.power_state = Some(PowerState::Go);
        assert_eq!(detector.start_decision(&sample), "speed_missing");
        for speed in [0.0, 2.0, f64::NAN] {
            sample.speed_mph = Some(speed);
            assert_eq!(detector.start_decision(&sample), "speed_below_threshold");
            assert_eq!(detector.process(&sample).transition_name(), "no_change");
        }
        sample.speed_mph = Some(3.0);
        assert_eq!(detector.start_decision(&sample), "eligible");
        assert_eq!(detector.process(&sample).transition_name(), "started");
        assert_eq!(detector.start_decision(&sample), "already_active");
        sample.power_state = Some(PowerState::Sleep);
        assert_eq!(detector.process(&sample).transition_name(), "ended");
    }

    #[test]
    fn partial_state_frames_do_not_shorten_regen_intervals() {
        let at = Utc::now();
        let mut detector = TripDetectorState::new(Uuid::nil());
        let mut sample = TelemetryEvent::empty(Uuid::nil(), at);
        sample.power_state = Some(PowerState::Drive);
        sample.speed_mph = Some(30.0);
        sample.regen_power_kw = Some(0.0);
        assert_eq!(detector.process(&sample).transition_name(), "started");
        detector.process(&TelemetryEvent::empty(
            Uuid::nil(),
            at + Duration::seconds(4),
        ));
        sample.ts = at + Duration::seconds(5);
        sample.regen_power_kw = Some(-36.0);
        detector.process(&sample);
        sample.ts = at + Duration::seconds(3);
        detector.process(&sample); // Late sample cannot move the boundary back.
        sample.ts = at + Duration::seconds(10);
        sample.regen_power_kw = Some(-36.0);
        detector.process(&sample);
        sample.ts = at + Duration::seconds(11);
        sample.power_state = Some(PowerState::Sleep);
        sample.regen_power_kw = None;
        let TripEvent::TripEnded { trip } = detector.process(&sample) else {
            panic!("expected completed trip");
        };
        assert_eq!(trip.regen_wh, Some(100.0));
    }

    #[test]
    fn partial_trip_start_keeps_available_battery_and_range() {
        let at = Utc::now();
        let mut detector = TripDetectorState::new(Uuid::nil());
        let mut baseline = TelemetryEvent::empty(Uuid::nil(), at);
        baseline.battery_level = Some(80.0);
        baseline.distance_to_empty_mi = Some(240.0);
        detector.process(&baseline);
        let mut motion = TelemetryEvent::empty(Uuid::nil(), at + Duration::seconds(30));
        motion.power_state = Some(PowerState::Go);
        motion.speed_mph = Some(30.0);
        assert_eq!(detector.process(&motion).transition_name(), "started");
        motion.ts += Duration::seconds(30);
        motion.power_state = Some(PowerState::Sleep);
        motion.battery_level = Some(79.0);
        motion.distance_to_empty_mi = Some(237.0);
        let TripEvent::TripEnded { trip } = detector.process(&motion) else {
            panic!("expected completed trip");
        };
        assert_eq!(trip.soc_start, Some(80.0));
        assert_eq!(trip.soc_end, Some(79.0));
        assert_eq!(trip.range_start_mi, Some(240.0));
        assert_eq!(trip.range_end_mi, Some(237.0));
    }

    #[test]
    fn trip_starts_moving_awake() {
        let mut d = TripDetectorState::new(Uuid::nil());
        assert!(matches!(
            d.process(&mk_event(PowerState::Drive, 35.0, 0)),
            TripEvent::TripStarted { .. }
        ));
    }

    #[test]
    fn active_trip_id_exposed() {
        let mut d = TripDetectorState::new(Uuid::nil());
        assert!(d.active_trip_id().is_none());
        d.process(&mk_event(PowerState::Drive, 35.0, 0));
        assert!(d.active_trip_id().is_some());
    }

    #[test]
    fn no_trip_when_stationary() {
        let mut d = TripDetectorState::new(Uuid::nil());
        assert_eq!(
            d.process(&mk_event(PowerState::Ready, 0.0, 0)),
            TripEvent::NoChange
        );
    }

    #[test]
    fn trip_ends_on_sleep() {
        let mut d = TripDetectorState::new(Uuid::nil());
        d.process(&mk_event(PowerState::Drive, 35.0, 0));
        assert!(matches!(
            d.process(&mk_event(PowerState::Sleep, 0.0, 10)),
            TripEvent::TripEnded { .. }
        ));
    }

    #[test]
    fn trip_ends_after_5min_stopped() {
        let mut d = TripDetectorState::new(Uuid::nil());
        d.process(&mk_event(PowerState::Drive, 35.0, 0));
        d.process(&mk_event(PowerState::Ready, 1.5, 60));
        assert!(matches!(
            d.process(&mk_event(PowerState::Ready, 0.0, 400)),
            TripEvent::TripEnded { .. }
        ));
    }

    #[test]
    fn trip_start_odometer_is_the_reading_before_motion() {
        let mut d = TripDetectorState::new(Uuid::nil());
        let mut parked = mk_event(PowerState::Ready, 0.0, 0);
        parked.odometer_miles = Some(100.0);
        d.process(&parked);
        let mut moved = mk_event(PowerState::Go, 30.0, 60);
        moved.odometer_miles = Some(100.62);
        d.process(&moved);
        let TripEvent::TripEnded { trip } = d.process(&mk_event(PowerState::Sleep, 0.0, 120))
        else {
            panic!("expected TripEnded");
        };
        assert_eq!(trip.start_odometer_mi, Some(100.0));
    }

    #[test]
    fn trip_start_without_odometer_uses_last_known_reading() {
        let mut d = TripDetectorState::new(Uuid::nil());
        let mut parked = mk_event(PowerState::Ready, 0.0, 0);
        parked.odometer_miles = Some(100.0);
        d.process(&parked);
        d.process(&mk_event(PowerState::Go, 30.0, 60));
        let TripEvent::TripEnded { trip } = d.process(&mk_event(PowerState::Sleep, 0.0, 120))
        else {
            panic!("expected TripEnded");
        };
        assert_eq!(trip.start_odometer_mi, Some(100.0));
    }

    #[test]
    fn trip_resumed_in_gear_starts_at_previous_trip_end() {
        let mut d = TripDetectorState::new(Uuid::nil());
        let mut parked = mk_event(PowerState::Ready, 0.0, 0);
        parked.odometer_miles = Some(100.0);
        d.process(&parked);
        let mut first = mk_event(PowerState::Drive, 30.0, 60);
        first.odometer_miles = Some(101.0);
        d.process(&first);
        let mut stopped = mk_event(PowerState::Drive, 0.0, 400);
        stopped.odometer_miles = Some(101.0);
        let TripEvent::TripEnded { trip } = d.process(&stopped) else {
            panic!("expected TripEnded");
        };
        assert_eq!(trip.start_odometer_mi, Some(100.0));

        let mut resumed = mk_event(PowerState::Drive, 30.0, 500);
        resumed.odometer_miles = Some(101.6);
        d.process(&resumed);
        let TripEvent::TripEnded { trip } = d.process(&mk_event(PowerState::Sleep, 0.0, 600))
        else {
            panic!("expected TripEnded");
        };
        assert_eq!(trip.start_odometer_mi, Some(101.0));
    }

    /// Dense (R1) telemetry reports speed and odometer on every sample, so the
    /// gear-shift start odometer must not change the measured distance.
    #[test]
    fn dense_r1_trip_distance_is_unchanged_by_gear_start_odometer() {
        use crate::ingestion::trip_signals::TripSignalFusion;

        let mut fusion = TripSignalFusion::new(false);
        let mut d = TripDetectorState::new(Uuid::nil());
        let mut samples = Vec::new();
        let mut parked = mk_event(PowerState::Ready, 0.0, 0);
        parked.odometer_miles = Some(200.0);
        samples.push(parked);
        let mut shifted = mk_event(PowerState::Drive, 0.0, 10);
        shifted.odometer_miles = Some(200.0);
        samples.push(shifted);
        for step in 1..=20 {
            let mut moving = mk_event(PowerState::Drive, 30.0, 10 + step * 30);
            moving.odometer_miles = Some(200.0 + 0.25 * step as f64);
            samples.push(moving);
        }
        let mut sleep = mk_event(PowerState::Sleep, 0.0, 700);
        sleep.odometer_miles = Some(205.0);
        samples.push(sleep);

        let mut ended = None;
        for sample in &samples {
            if let TripEvent::TripEnded { trip } = d.process(&fusion.fuse(sample)) {
                ended = Some(trip);
            }
        }
        let trip = ended.expect("trip ended");
        // The start odometer is the shift reading, so the start time is the
        // shift too, 30 seconds before the first moving sample.
        assert_eq!(trip.started_at, samples[1].ts);
        assert_eq!(trip.start_odometer_mi, Some(200.0));
        assert_eq!(trip.end_odometer_mi, Some(205.0));
        let distance = compute_distance_odometer_or_gps(
            trip.start_odometer_mi,
            trip.end_odometer_mi,
            &trip.points,
        );
        assert!((distance - 5.0).abs() < 1e-9, "{distance}");
    }

    #[test]
    fn trip_data_carries_trip_id() {
        let mut d = TripDetectorState::new(Uuid::nil());
        let ev = d.process(&mk_event(PowerState::Drive, 35.0, 0));
        let trip_id = match ev {
            TripEvent::TripStarted { trip_id, .. } => trip_id,
            _ => panic!("expected TripStarted"),
        };
        match d.process(&mk_event(PowerState::Sleep, 0.0, 10)) {
            TripEvent::TripEnded { trip } => assert_eq!(trip.trip_id, trip_id),
            _ => panic!("expected TripEnded"),
        }
    }

    #[test]
    fn ignores_zero_zero_location_samples_until_valid_coordinates_arrive() {
        let mut d = TripDetectorState::new(Uuid::nil());

        let mut start = mk_event(PowerState::Drive, 35.0, 0);
        start.latitude = Some(0.0);
        start.longitude = Some(0.0);
        assert!(matches!(d.process(&start), TripEvent::TripStarted { .. }));

        let mut mid = mk_event(PowerState::Drive, 36.0, 60);
        mid.latitude = Some(30.267);
        mid.longitude = Some(-97.743);
        assert!(matches!(d.process(&mid), TripEvent::NoChange));

        let mut end = mk_event(PowerState::Sleep, 0.0, 600);
        end.latitude = Some(30.268);
        end.longitude = Some(-97.742);
        let TripEvent::TripEnded { trip } = d.process(&end) else {
            panic!("expected TripEnded");
        };

        assert_eq!(
            trip.points.first().map(|p| (p.lat, p.lng)),
            Some((30.267, -97.743))
        );
        assert_eq!(
            trip.points.last().map(|p| (p.lat, p.lng)),
            Some((30.268, -97.742))
        );
    }

    #[test]
    fn energy_strategy_soc_delta() {
        let (wh, strategy) = compute_trip_energy(
            Some(90.0),
            Some(70.0),
            Some(135_000.0),
            None,
            None,
            50.0,
            None,
        )
        .unwrap();
        assert_eq!(strategy, "soc_delta");
        assert!((wh - 27_000.0).abs() < 1.0);
    }

    #[test]
    fn energy_strategy_range_delta_fallback() {
        let (wh, strategy) = compute_trip_energy(
            Some(80.0),
            Some(79.5),
            None, // SOC delta < 1 %
            Some(250.0),
            Some(230.0),
            20.0,
            Some(400.0),
        )
        .unwrap();
        assert_eq!(strategy, "range_delta");
        assert!((wh - 8_000.0).abs() < 10.0);
    }

    #[test]
    fn energy_strategy_historical_fallback() {
        let (wh, strategy) =
            compute_trip_energy(None, None, None, None, None, 10.0, Some(350.0)).unwrap();
        assert_eq!(strategy, "historical");
        assert!((wh - 3_500.0).abs() < 1.0);
    }

    #[test]
    fn haversine_austin_san_antonio() {
        let d = haversine_miles(30.267_153, -97.743_061, 29.424_122, -98.493_629);
        assert!(
            (d - 73.6).abs() < 1.0,
            "Expected ~73.6 straight-line miles, got {d}"
        );
    }
}
