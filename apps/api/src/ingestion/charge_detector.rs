//! Detects charge session boundaries from charger_state transitions.
//! Extended with energy integration, charger-type classification, and max/avg
//! charge rate tracking.

use crate::models::telemetry::{ChargerState, TelemetryEvent};
use chrono::{DateTime, Utc};
use uuid::Uuid;

use super::location::valid_location_pair;

const CHARGE_TIMEOUT_SECS: i64 = 1800; // 30 min

/// Threshold for classifying charger type by peak power.
pub const AC_L1_MAX_KW: f64 = 12.0;
/// Ceiling for treating a high reading on an AC session as a sensor spike.
pub const AC_L2_MAX_KW: f64 = 50.0;
/// Lowest rate classified as DC when Rivian names no charger type. AC tops
/// out near 19.2 kW (80 A at 240 V; the R1's own charger at 11.5 kW), while a
/// DC session tapering at a high state of charge can average well under 50.
pub const DC_MIN_KW: f64 = 20.0;

/// Hard ceiling on any single power_kw telemetry reading during charging.
/// The Rivian R1T/R1S peaks at ~220 kW DC (large pack). Values above this
/// are sensor glitches and must not corrupt peak_charge_kw or the energy
/// accumulator.  300 kW gives comfortable headroom for future hardware
/// without letting runaway readings through.
const PLAUSIBLE_MAX_CHARGE_KW: f64 = 300.0;

#[derive(Debug, Clone)]
pub struct CompletedChargeSession {
    pub session_id: Uuid,
    pub vehicle_id: Uuid,
    pub started_at: DateTime<Utc>,
    pub ended_at: DateTime<Utc>,
    pub location_lat: Option<f64>,
    pub location_lng: Option<f64>,
    pub soc_start: Option<f64>,
    pub soc_end: Option<f64>,
    pub charge_limit: Option<f64>,
    pub battery_capacity_wh: Option<f64>,

    /// Energy drawn from the grid (integrated from |power_kw| × Δt).
    pub energy_used_wh: Option<f64>,
    /// Energy delivered to the pack: (soc_end - soc_start) × battery_capacity.
    pub energy_added_wh: Option<f64>,
    /// Peak AC/DC power recorded during the session.
    pub peak_charge_kw: Option<f64>,
    /// Average charge rate = energy_used_kwh / duration_hours.
    pub avg_charge_rate_kw: Option<f64>,
    /// Classified charger type: "ac", "ac_l2", or "dc".
    pub charger_type: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ActiveChargeSessionSnapshot {
    pub session_id: Uuid,
    pub started_at: DateTime<Utc>,
    pub location_lat: Option<f64>,
    pub location_lng: Option<f64>,
    pub soc_start: Option<f64>,
    pub last_soc: Option<f64>,
    pub charge_limit: Option<f64>,
    pub battery_capacity_wh: Option<f64>,
    pub last_charge_ts: DateTime<Utc>,
    pub last_power_ts: Option<DateTime<Utc>>,
    pub energy_used_wh: f64,
    pub peak_charge_kw: f64,
}

#[derive(Debug, Default)]
pub struct ChargeDetectorState {
    vehicle_id: Uuid,
    active_session_id: Option<Uuid>,
    is_charging: bool,
    started_at: Option<DateTime<Utc>>,
    start_lat: Option<f64>,
    start_lng: Option<f64>,
    soc_start: Option<f64>,
    last_soc: Option<f64>,
    charge_limit: Option<f64>,
    battery_capacity: Option<f64>,
    last_charge_ts: Option<DateTime<Utc>>,
    /// Battery level at the last actively-charging sample. A timeout close
    /// reports this instead of a later reading taken after the car left.
    last_charge_soc: Option<f64>,
    /// The highest battery level reported since the last actively-charging
    /// sample, if it rose above that sample's level. The battery kept filling
    /// while the charging status went quiet, so a timeout close ends here.
    rise_after_charge: Option<(DateTime<Utc>, f64)>,
    last_power_ts: Option<DateTime<Utc>>,

    // Energy / rate accumulators
    energy_used_wh_acc: f64,
    peak_charge_kw: f64,

    // Whether the open session is being held past an idle charger status.
    held_open: bool,

    // Whether the last gear reported was drive or reverse. Frames often carry
    // the battery level without the gear.
    in_drive: bool,
}

#[derive(Debug)]
#[allow(clippy::large_enum_variant)]
pub enum ChargeEvent {
    SessionStarted,
    SessionEnded(CompletedChargeSession),
    NoChange,
}

impl ChargeDetectorState {
    pub fn new(vehicle_id: Uuid) -> Self {
        Self {
            vehicle_id,
            ..Default::default()
        }
    }

    pub fn from_snapshot(vehicle_id: Uuid, snapshot: ActiveChargeSessionSnapshot) -> Self {
        tracing::debug!(
            vehicle_id = %vehicle_id,
            session_id = %snapshot.session_id,
            reason = "persisted_open_session",
            "charge detector resumed open session"
        );
        Self {
            vehicle_id,
            active_session_id: Some(snapshot.session_id),
            is_charging: true,
            started_at: Some(snapshot.started_at),
            start_lat: snapshot.location_lat,
            start_lng: snapshot.location_lng,
            soc_start: snapshot.soc_start,
            last_soc: snapshot.last_soc,
            charge_limit: snapshot.charge_limit,
            battery_capacity: snapshot.battery_capacity_wh,
            last_charge_ts: Some(snapshot.last_charge_ts),
            last_charge_soc: snapshot.last_soc,
            rise_after_charge: None,
            last_power_ts: snapshot.last_power_ts,
            energy_used_wh_acc: snapshot.energy_used_wh.max(0.0),
            peak_charge_kw: snapshot.peak_charge_kw.max(0.0),
            held_open: false,
            in_drive: false,
        }
    }

    /// Returns the active session_id so the ingestion worker can stamp each
    /// telemetry row while charging is in progress.
    pub fn active_session_id(&self) -> Option<Uuid> {
        self.active_session_id
    }

    pub fn process(&mut self, event: &TelemetryEvent) -> ChargeEvent {
        let ts = event.ts;
        let state = event.charger_state.as_ref();
        if let Some(gear) = event.gear_status.as_deref() {
            self.in_drive =
                gear.eq_ignore_ascii_case("drive") || gear.eq_ignore_ascii_case("reverse");
        }
        let valid_soc = event
            .battery_level
            .filter(|soc| soc.is_finite() && *soc > 0.0 && *soc <= 100.0);
        if let Some(soc) = valid_soc {
            self.last_soc = Some(soc);
            if self.is_charging && self.soc_start.is_none() {
                self.soc_start = Some(soc);
            }
        }
        if let Some(limit) = event.battery_limit {
            self.charge_limit = Some(limit);
        }
        if let Some(cap) = event.battery_capacity_wh {
            self.battery_capacity = Some(cap);
        }
        if self.is_charging && self.start_lat.is_none() && self.start_lng.is_none() {
            if let Some((lat, lng)) = valid_location_pair(event.latitude, event.longitude) {
                self.start_lat = Some(lat);
                self.start_lng = Some(lng);
            }
        }

        // Power integration (|power_kw| for charging — power_kw may be negative
        // for grid intake depending on sign convention; take absolute value).
        //
        // Two-layer glitch rejection:
        //
        //  1. Hard ceiling (PLAUSIBLE_MAX_CHARGE_KW): no real charger delivers
        //     more than ~220 kW to a Rivian.  Anything above 300 kW is hardware
        //     noise and is discarded unconditionally.
        //
        //  2. AC-baseline spike filter: if every reading so far is below
        //     AC_L2_MAX_KW (i.e. the session is clearly on a home/L2 circuit)
        //     and this new sample is more than 5× the established peak, it is
        //     almost certainly a transient sensor glitch — a home charger cannot
        //     physically jump from 8 kW to 250 kW mid-session.  Discard it so a
        //     single bad sample cannot flip the charger-type classification from
        //     AC to DC or corrupt the energy accumulator.
        if self.is_charging {
            if let Some(kw) = event.power_kw {
                let kw_abs = kw.abs();
                let is_dc_spike_on_ac_session = self.peak_charge_kw > 0.0
                    && self.peak_charge_kw < AC_L2_MAX_KW
                    && kw_abs > self.peak_charge_kw * 5.0;

                let accepted =
                    kw_abs > 0.0 && kw_abs <= PLAUSIBLE_MAX_CHARGE_KW && !is_dc_spike_on_ac_session;
                if accepted {
                    if let Some(last_t) = self.last_power_ts {
                        let dt_hours = (ts - last_t).num_milliseconds() as f64 / 3_600_000.0;
                        self.energy_used_wh_acc += kw_abs * 1_000.0 * dt_hours;
                    }
                    if kw_abs > self.peak_charge_kw {
                        self.peak_charge_kw = kw_abs;
                    }
                    self.last_power_ts = Some(ts);
                } else if kw_abs > 0.0 {
                    tracing::trace!(
                        vehicle_id = %self.vehicle_id,
                        reason = if kw_abs > PLAUSIBLE_MAX_CHARGE_KW {
                            "above_ceiling"
                        } else {
                            "ac_spike"
                        },
                        "charge power sample rejected"
                    );
                }
            }
        }

        let status = event.charger_status.as_deref();
        let has_remaining_charge_time = event
            .time_to_end_of_charge_min
            .is_some_and(|minutes| minutes > 0);
        let actively_charging =
            event.is_actively_charging() || (self.is_charging && has_remaining_charge_time);
        // A charging car is parked, even if the frame that said so was missed.
        if actively_charging {
            self.in_drive = false;
        }
        // A battery level reported while driving may include regeneration.
        let driving = self.in_drive || event.speed_mph.is_some_and(|speed| speed > 1.0);
        let session_ended = matches!(state, Some(ChargerState::Done | ChargerState::Disconnected))
            || matches!(status, Some("chrgr_sts_not_connected"))
            || (self.is_charging
                && matches!(status, Some("chrgr_sts_connected_no_chrg"))
                && !has_remaining_charge_time);

        tracing::trace!(
            vehicle_id = %self.vehicle_id,
            is_charging = self.is_charging,
            actively_charging,
            session_ended,
            "charge signals evaluated"
        );

        // Start
        if !self.is_charging && actively_charging {
            let session_id = Uuid::new_v4();
            self.active_session_id = Some(session_id);
            self.is_charging = true;
            self.started_at = Some(ts);
            if let Some((lat, lng)) = valid_location_pair(event.latitude, event.longitude) {
                self.start_lat = Some(lat);
                self.start_lng = Some(lng);
            }
            self.soc_start = valid_soc;
            self.last_charge_ts = Some(ts);
            self.last_charge_soc = self.last_soc;
            self.rise_after_charge = None;
            self.last_power_ts = Some(ts);
            self.energy_used_wh_acc = 0.0;
            self.peak_charge_kw = 0.0;
            tracing::debug!(
                vehicle_id = %self.vehicle_id,
                session_id = %session_id,
                reason = "actively_charging",
                charger_state = ?state,
                "charge detector opened session"
            );
            return ChargeEvent::SessionStarted;
        }

        if self.is_charging {
            if actively_charging {
                self.last_charge_ts = Some(ts);
                self.last_charge_soc = self.last_soc;
                self.rise_after_charge = None;
            } else if let Some(soc) = valid_soc.filter(|_| !driving) {
                let highest = self
                    .rise_after_charge
                    .map(|(_, level)| level)
                    .or(self.last_charge_soc);
                if highest.is_some_and(|highest| soc > highest + 0.05) {
                    self.rise_after_charge = Some((ts, soc));
                }
            }

            // A vehicle shifted into drive/reverse cannot still be charging;
            // close immediately at the last pre-drive charging point instead
            // of holding the session open for 30 minutes. Only the gear closes
            // it: GNSS speed can read above 1 mph on a parked car, and a jump
            // during a charging pause would split one charge into two
            // sessions. A missed shift still closes at the timeout, and the
            // trim moves that end back to the charging evidence.
            let driving_ended = !actively_charging && self.in_drive;

            // Timeout: no charging event in 30 min
            let timed_out = self
                .last_charge_ts
                .is_some_and(|last| (ts - last).num_seconds() > CHARGE_TIMEOUT_SECS);

            if session_ended || driving_ended || timed_out {
                // A timeout or drive-off is noticed after charging already
                // stopped, so the session ends at the last charging sample, not
                // at the sample that revealed it: a later battery level may
                // already include driving. If the battery kept rising while
                // parked after that sample, charging went on, and the session
                // ends at the highest level instead. The trim later moves the
                // end to the charging evidence.
                let ended_at = if session_ended {
                    ts
                } else if let Some((risen_at, level)) = self.rise_after_charge {
                    self.last_soc = Some(level);
                    risen_at
                } else {
                    if let Some(soc) = self.last_charge_soc {
                        self.last_soc = Some(soc);
                    }
                    self.last_charge_ts.unwrap_or(ts)
                };
                if let Some(session_id) = self.active_session_id {
                    tracing::debug!(
                        vehicle_id = %self.vehicle_id,
                        session_id = %session_id,
                        reason = end_reason(state, status, session_ended, driving_ended),
                        duration_ms =
                            (ended_at - self.started_at.unwrap_or(ended_at)).num_milliseconds(),
                        "charge detector closed session"
                    );
                }
                return self.close_session(ended_at);
            }

            // The charger reports idle, but remaining charge time keeps the
            // session open. Log the start and the release of that hold only.
            let held =
                matches!(status, Some("chrgr_sts_connected_no_chrg")) && has_remaining_charge_time;
            if held != self.held_open {
                self.held_open = held;
                if let Some(session_id) = self.active_session_id {
                    if held {
                        tracing::debug!(
                            vehicle_id = %self.vehicle_id,
                            session_id = %session_id,
                            reason = "idle_charger_with_remaining_time",
                            "charge session held open"
                        );
                    } else {
                        tracing::debug!(
                            vehicle_id = %self.vehicle_id,
                            session_id = %session_id,
                            "charge session hold released"
                        );
                    }
                }
            }
        }

        ChargeEvent::NoChange
    }

    fn close_session(&mut self, ended_at: DateTime<Utc>) -> ChargeEvent {
        let started_at = self.started_at.unwrap_or(ended_at);
        let duration_hours = (ended_at - started_at).num_seconds() as f64 / 3_600.0;

        // energy_added_wh from SOC delta × pack capacity
        let energy_added_wh = match (self.soc_start, self.last_soc, self.battery_capacity) {
            (Some(s0), Some(s1), Some(cap)) => {
                let delta = s1 - s0;
                if delta > 0.0 {
                    Some((delta / 100.0) * cap)
                } else {
                    None
                }
            }
            _ => None,
        };

        let energy_used_wh = if self.energy_used_wh_acc > 0.0 {
            Some(self.energy_used_wh_acc)
        } else {
            None
        };

        // Prefer grid-side integrated energy, but fall back to pack-side SOC
        // delta when Rivian omits power telemetry for the session.
        let avg_charge_rate_kw = energy_used_wh.or(energy_added_wh).and_then(|wh| {
            if duration_hours > 0.0 {
                Some(wh / 1_000.0 / duration_hours)
            } else {
                None
            }
        });

        // charger_type classification by peak power
        let charger_type = if self.peak_charge_kw > 0.0 {
            Some(classify_charger(self.peak_charge_kw))
        } else {
            avg_charge_rate_kw.map(classify_charger)
        };
        let peak = if self.peak_charge_kw > 0.0 {
            Some(self.peak_charge_kw)
        } else {
            None
        };

        let session = CompletedChargeSession {
            session_id: self.active_session_id.unwrap_or_else(Uuid::new_v4),
            vehicle_id: self.vehicle_id,
            started_at,
            ended_at,
            location_lat: self.start_lat,
            location_lng: self.start_lng,
            soc_start: self.soc_start,
            soc_end: self.last_soc,
            charge_limit: self.charge_limit,
            battery_capacity_wh: self.battery_capacity,
            energy_used_wh,
            energy_added_wh,
            peak_charge_kw: peak,
            avg_charge_rate_kw,
            charger_type,
        };

        self.active_session_id = None;
        self.is_charging = false;
        self.started_at = None;
        self.start_lat = None;
        self.start_lng = None;
        self.soc_start = None;
        self.last_charge_ts = None;
        self.last_charge_soc = None;
        self.rise_after_charge = None;
        self.last_power_ts = None;
        self.energy_used_wh_acc = 0.0;
        self.peak_charge_kw = 0.0;
        self.held_open = false;

        ChargeEvent::SessionEnded(session)
    }
}

/// Why an open session is closed, for the decision log.
fn end_reason(
    state: Option<&ChargerState>,
    status: Option<&str>,
    session_ended: bool,
    driving_ended: bool,
) -> &'static str {
    match (state, status) {
        (Some(ChargerState::Done), _) => "charger_done",
        (Some(ChargerState::Disconnected), _) => "charger_disconnected",
        (_, Some("chrgr_sts_not_connected")) => "charger_not_connected",
        _ if session_ended => "connected_without_charge",
        _ if driving_ended => "driving",
        _ => "timeout",
    }
}

/// Classify charger type from peak observed power.
fn classify_charger(peak_kw: f64) -> String {
    if peak_kw < AC_L1_MAX_KW {
        "ac".to_string()
    } else if peak_kw < DC_MIN_KW {
        "ac_l2".to_string()
    } else {
        "dc".to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Duration;

    fn event(
        vehicle_id: Uuid,
        ts: DateTime<Utc>,
        charger_state: Option<ChargerState>,
    ) -> TelemetryEvent {
        TelemetryEvent {
            charger_state,
            ..TelemetryEvent::empty(vehicle_id, ts)
        }
    }

    #[test]
    fn classify_ac_l1() {
        assert_eq!(classify_charger(7.2), "ac");
    }

    #[test]
    fn classify_ac_l2() {
        assert_eq!(classify_charger(19.2), "ac_l2");
    }

    #[test]
    fn classify_dc() {
        assert_eq!(classify_charger(150.0), "dc");
    }

    #[test]
    fn classify_tapering_dc_top_up_as_dc() {
        // A Supercharger top-up from 67% to 91% averaged 45 kW.
        assert_eq!(classify_charger(45.2), "dc");
        assert_eq!(classify_charger(DC_MIN_KW), "dc");
    }

    #[test]
    fn fills_start_soc_and_location_from_later_charge_samples() {
        let vehicle_id = Uuid::new_v4();
        let started_at = Utc::now();
        let mut detector = ChargeDetectorState::new(vehicle_id);

        assert!(matches!(
            detector.process(&event(vehicle_id, started_at, Some(ChargerState::Charging))),
            ChargeEvent::SessionStarted
        ));

        let mut follow_up = event(vehicle_id, started_at + Duration::minutes(2), None);
        follow_up.battery_level = Some(42.0);
        follow_up.battery_capacity_wh = Some(111_000.0);
        follow_up.latitude = Some(29.81);
        follow_up.longitude = Some(-95.38);
        assert!(matches!(
            detector.process(&follow_up),
            ChargeEvent::NoChange
        ));

        let mut end = event(
            vehicle_id,
            started_at + Duration::minutes(62),
            Some(ChargerState::Done),
        );
        end.battery_level = Some(52.0);
        let ChargeEvent::SessionEnded(session) = detector.process(&end) else {
            panic!("expected completed charge session");
        };

        assert_eq!(session.soc_start, Some(42.0));
        assert_eq!(session.location_lat, Some(29.81));
        assert_eq!(session.location_lng, Some(-95.38));
        assert!(session.energy_added_wh.is_some());
    }

    #[test]
    fn skips_zero_zero_location_until_a_real_sample_arrives() {
        let vehicle_id = Uuid::new_v4();
        let started_at = Utc::now();
        let mut detector = ChargeDetectorState::new(vehicle_id);

        let mut start = event(vehicle_id, started_at, Some(ChargerState::Charging));
        start.latitude = Some(0.0);
        start.longitude = Some(0.0);
        assert!(matches!(
            detector.process(&start),
            ChargeEvent::SessionStarted
        ));

        let mut follow_up = event(vehicle_id, started_at + Duration::minutes(3), None);
        follow_up.latitude = Some(29.81);
        follow_up.longitude = Some(-95.38);
        follow_up.battery_level = Some(43.0);
        assert!(matches!(
            detector.process(&follow_up),
            ChargeEvent::NoChange
        ));

        let mut end = event(
            vehicle_id,
            started_at + Duration::minutes(63),
            Some(ChargerState::Done),
        );
        end.battery_level = Some(55.0);
        let ChargeEvent::SessionEnded(session) = detector.process(&end) else {
            panic!("expected completed charge session");
        };

        assert_eq!(session.location_lat, Some(29.81));
        assert_eq!(session.location_lng, Some(-95.38));
    }

    #[test]
    fn classifies_from_average_rate_when_peak_power_is_missing() {
        let vehicle_id = Uuid::new_v4();
        let started_at = Utc::now();
        let mut detector = ChargeDetectorState::new(vehicle_id);

        let mut start = event(vehicle_id, started_at, Some(ChargerState::Charging));
        start.battery_level = Some(40.0);
        start.battery_capacity_wh = Some(100_000.0);
        detector.process(&start);

        let mut end = event(
            vehicle_id,
            started_at + Duration::minutes(70),
            Some(ChargerState::Done),
        );
        end.battery_level = Some(50.0);
        let ChargeEvent::SessionEnded(session) = detector.process(&end) else {
            panic!("expected completed charge session");
        };

        assert_eq!(session.charger_type.as_deref(), Some("ac"));
    }

    #[test]
    fn keeps_partial_charging_patches_in_one_session() {
        let vehicle_id = Uuid::new_v4();
        let started_at = Utc::now();
        let mut detector = ChargeDetectorState::new(vehicle_id);

        let mut start = event(vehicle_id, started_at, Some(ChargerState::Charging));
        start.battery_level = Some(33.0);
        start.battery_capacity_wh = Some(111_000.0);
        assert!(matches!(
            detector.process(&start),
            ChargeEvent::SessionStarted
        ));
        let session_id = detector.active_session_id();

        let mut patch = event(vehicle_id, started_at + Duration::minutes(45), None);
        patch.battery_level = Some(38.0);
        patch.time_to_end_of_charge_min = Some(250);
        assert!(matches!(detector.process(&patch), ChargeEvent::NoChange));
        assert_eq!(detector.active_session_id(), session_id);

        let mut end = event(vehicle_id, started_at + Duration::minutes(120), None);
        end.battery_level = Some(75.0);
        end.charger_status = Some("chrgr_sts_connected_no_chrg".to_string());
        let ChargeEvent::SessionEnded(session) = detector.process(&end) else {
            panic!("expected completed charge session");
        };

        assert_eq!(session.session_id, session_id.unwrap());
        assert_eq!(session.soc_start, Some(33.0));
        assert_eq!(session.soc_end, Some(75.0));
    }

    #[test]
    fn timeout_closes_at_the_last_charging_sample() {
        let vehicle_id = Uuid::new_v4();
        let started_at = Utc::now() - Duration::hours(3);
        let mut detector = ChargeDetectorState::new(vehicle_id);

        let mut start = event(vehicle_id, started_at, Some(ChargerState::Charging));
        start.battery_level = Some(20.0);
        start.battery_capacity_wh = Some(111_000.0);
        detector.process(&start);

        let mut last = event(
            vehicle_id,
            started_at + Duration::minutes(28),
            Some(ChargerState::Charging),
        );
        last.battery_level = Some(70.0);
        assert!(matches!(detector.process(&last), ChargeEvent::NoChange));

        // The car drives off without a charger-done update; the first sample
        // after the 30-minute silence shows a lower battery level.
        let mut later = event(vehicle_id, started_at + Duration::minutes(75), None);
        later.battery_level = Some(64.0);
        let ChargeEvent::SessionEnded(session) = detector.process(&later) else {
            panic!("expected the timeout to close the session");
        };

        assert_eq!(session.ended_at, started_at + Duration::minutes(28));
        assert_eq!(session.soc_end, Some(70.0));
    }

    #[test]
    fn timeout_closes_at_the_highest_battery_level_after_the_status_went_quiet() {
        let vehicle_id = Uuid::new_v4();
        let started_at = Utc::now() - Duration::hours(3);

        let open = |detector: &mut ChargeDetectorState| {
            let mut start = event(vehicle_id, started_at, Some(ChargerState::Charging));
            start.battery_level = Some(40.0);
            start.battery_capacity_wh = Some(111_000.0);
            detector.process(&start);
            let mut last = event(
                vehicle_id,
                started_at + Duration::minutes(28),
                Some(ChargerState::Charging),
            );
            last.battery_level = Some(50.0);
            detector.process(&last);
        };
        let level = |minutes: i64, soc: f64| {
            let mut sample = event(vehicle_id, started_at + Duration::minutes(minutes), None);
            sample.battery_level = Some(soc);
            sample
        };

        // The charging status stops arriving, but the battery keeps filling.
        // The sample that reveals the silence is itself the highest level.
        let mut detector = ChargeDetectorState::new(vehicle_id);
        open(&mut detector);
        assert!(matches!(
            detector.process(&level(40, 55.0)),
            ChargeEvent::NoChange
        ));
        let ChargeEvent::SessionEnded(session) = detector.process(&level(60, 62.0)) else {
            panic!("expected the timeout to close the session");
        };
        assert_eq!(session.ended_at, started_at + Duration::minutes(60));
        assert_eq!(session.soc_end, Some(62.0));

        // The battery rose, then the car drove off before the silence ended.
        let mut detector = ChargeDetectorState::new(vehicle_id);
        open(&mut detector);
        detector.process(&level(40, 55.0));
        let ChargeEvent::SessionEnded(session) = detector.process(&level(75, 49.0)) else {
            panic!("expected the timeout to close the session");
        };
        assert_eq!(session.ended_at, started_at + Duration::minutes(40));
        assert_eq!(session.soc_end, Some(55.0));

        // Shifting into drive closes the session immediately at the last
        // charging sample, so regeneration while driving never extends it.
        let mut detector = ChargeDetectorState::new(vehicle_id);
        open(&mut detector);
        let mut gear = event(vehicle_id, started_at + Duration::minutes(39), None);
        gear.gear_status = Some("drive".to_string());
        let ChargeEvent::SessionEnded(session) = detector.process(&gear) else {
            panic!("expected shifting into drive to close the session");
        };
        assert_eq!(session.ended_at, started_at + Duration::minutes(28));
        assert_eq!(session.soc_end, Some(50.0));
        assert!(matches!(
            detector.process(&level(40, 55.0)),
            ChargeEvent::NoChange
        ));

        // GNSS speed jitter on a parked car during a charging pause does not
        // close the session; charging that resumes stays in the same session.
        let mut detector = ChargeDetectorState::new(vehicle_id);
        open(&mut detector);
        let session_id = detector.active_session_id();
        let mut jitter = event(vehicle_id, started_at + Duration::minutes(30), None);
        jitter.speed_mph = Some(3.4);
        assert!(matches!(detector.process(&jitter), ChargeEvent::NoChange));
        let resumed = event(
            vehicle_id,
            started_at + Duration::minutes(32),
            Some(ChargerState::Charging),
        );
        assert!(matches!(detector.process(&resumed), ChargeEvent::NoChange));
        assert_eq!(detector.active_session_id(), session_id);
    }

    #[test]
    fn zero_battery_level_wake_glitch_does_not_corrupt_soc() {
        let vehicle_id = Uuid::new_v4();
        let started_at = Utc::now();
        let mut detector = ChargeDetectorState::new(vehicle_id);

        let mut start = event(vehicle_id, started_at, Some(ChargerState::Charging));
        start.battery_level = Some(0.0);
        assert!(matches!(
            detector.process(&start),
            ChargeEvent::SessionStarted
        ));

        let mut real_start = event(vehicle_id, started_at + Duration::seconds(10), None);
        real_start.battery_level = Some(19.3);
        assert!(matches!(
            detector.process(&real_start),
            ChargeEvent::NoChange
        ));

        let mut peak = event(vehicle_id, started_at + Duration::minutes(29), None);
        peak.battery_level = Some(84.9);
        assert!(matches!(detector.process(&peak), ChargeEvent::NoChange));

        let mut glitch = event(vehicle_id, started_at + Duration::minutes(30), None);
        glitch.battery_level = Some(0.0);
        assert!(matches!(detector.process(&glitch), ChargeEvent::NoChange));

        let end = event(
            vehicle_id,
            started_at + Duration::minutes(31),
            Some(ChargerState::Done),
        );
        let ChargeEvent::SessionEnded(session) = detector.process(&end) else {
            panic!("expected completed charge session");
        };
        assert_eq!(session.soc_start, Some(19.3));
        assert_eq!(session.soc_end, Some(84.9));
    }

    #[test]
    fn rehydrated_session_keeps_existing_session_id_until_completion() {
        let vehicle_id = Uuid::new_v4();
        let session_id = Uuid::new_v4();
        let started_at = Utc::now() - Duration::minutes(45);
        let mut detector = ChargeDetectorState::from_snapshot(
            vehicle_id,
            ActiveChargeSessionSnapshot {
                session_id,
                started_at,
                location_lat: Some(29.81),
                location_lng: Some(-95.38),
                soc_start: Some(40.0),
                last_soc: Some(48.0),
                charge_limit: Some(80.0),
                battery_capacity_wh: Some(111_000.0),
                last_charge_ts: started_at + Duration::minutes(40),
                last_power_ts: Some(started_at + Duration::minutes(40)),
                energy_used_wh: 18_000.0,
                peak_charge_kw: 10.5,
            },
        );

        let mut patch = event(vehicle_id, started_at + Duration::minutes(50), None);
        patch.battery_level = Some(50.0);
        patch.time_to_end_of_charge_min = Some(25);
        assert!(matches!(detector.process(&patch), ChargeEvent::NoChange));
        assert_eq!(detector.active_session_id(), Some(session_id));

        let mut end = event(
            vehicle_id,
            started_at + Duration::minutes(70),
            Some(ChargerState::Done),
        );
        end.battery_level = Some(60.0);
        let ChargeEvent::SessionEnded(session) = detector.process(&end) else {
            panic!("expected completed charge session");
        };

        assert_eq!(session.session_id, session_id);
        assert_eq!(session.soc_start, Some(40.0));
        assert_eq!(session.soc_end, Some(60.0));
        assert!(session.energy_used_wh.unwrap_or_default() >= 18_000.0);
    }
}
