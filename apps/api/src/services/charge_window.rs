//! Trims a completed charging session to when power was actually flowing.
//!
//! The detector opens a session on a charging status and closes it on a later
//! status or a timeout, so its window can run long past the moment the battery
//! stopped filling (issue #137). Measured power, battery-level rises and the
//! charger state show when charging really happened. This module moves a
//! session's start to when charging began and its end to its last power
//! reading or battery rise, and only ever shrinks the window. An edge moves
//! only when readings on its far side show the car was not charging there;
//! when they cannot tell, the edge stays. The window the detector recorded is
//! kept in `detected_started_at` / `detected_ended_at`.

use anyhow::Result;
use chrono::{DateTime, Duration, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use super::cost::recompute_charge_session_cost;

/// Power at or above this counts as charging. Level 1 charging is ~1.4 kW, so
/// this is well below any real charge and above idle draw reported as power.
pub const CHARGING_POWER_KW: f64 = 0.5;
/// A window edge moves only when evidence is at least this far inside it, so
/// sampling jitter does not rewrite sessions.
pub const MIN_TRIM_SECONDS: i64 = 120;
/// A stop signal, a zero power reading or a charger state other than
/// charging, dates the end of charging only within this long of the last
/// charging evidence. After a longer silence, charging may have gone on unseen.
const STOP_SIGNAL_SECONDS: i64 = 300;
/// Parallax stamps the stop zero with its status time, so the last power
/// reading can be stamped up to this long after it.
const LATE_READING_SECONDS: i64 = 60;
/// Battery level can trail power by this long: a rise this soon after the stop
/// zero is the battery level catching up, not more charging.
const BATTERY_LAG_SECONDS: i64 = 300;
/// Readings up to this long after the window can show that charging had
/// stopped. They never move an edge.
pub const STOP_LOOKAHEAD_SECONDS: i64 = 1_200;
/// A battery reading up to this long before the window can show the level the
/// session started at.
pub const IDLE_LOOKBACK_SECONDS: i64 = 1_200;
/// A battery rise smaller than this, back to a level already reached, is
/// sensor jitter rather than charging.
const SOC_JITTER_PCT: f64 = 0.5;
/// The step telemetry reports battery level in.
const SOC_STEP_PCT: f64 = 0.1;
/// Allowance for battery levels stored as single-precision floats.
const SOC_TOLERANCE_PCT: f64 = 0.05;
/// Hard ceiling on a single measured power sample when computing peak rate.
/// Matches `charge_detector::PLAUSIBLE_MAX_CHARGE_KW` and `charge_curve::DC_CAP_KW`.
const PLAUSIBLE_MAX_POWER_KW: f64 = 300.0;
/// Upper bound on implied charging power from a multi-step SoC jump. Real DC
/// fast-charging steps peak around 235 kW; jumps above this (such as recovering
/// from a wake-from-sleep 0% dropout) are telemetry glitches, not charging.
const PLAUSIBLE_MAX_SOC_RISE_KW: f64 = 400.0;
/// Used to turn a battery rise into implied power when the pack size is
/// unknown; a smaller pack understates the power, which keeps the test strict.
const FALLBACK_CAPACITY_KWH: f64 = 100.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PowerReading {
    pub ts: DateTime<Utc>,
    pub kw: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SocReading {
    pub ts: DateTime<Utc>,
    pub soc: f64,
}

/// A charger state the vehicle reported: charging, or anything else.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StateReading {
    pub ts: DateTime<Utc>,
    pub charging: bool,
}

/// What the vehicle reported during a session and shortly after it. Readings
/// may be in any order.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ChargingEvidence {
    pub power: Vec<PowerReading>,
    pub soc: Vec<SocReading>,
    pub states: Vec<StateReading>,
    pub capacity_kwh: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChargingWindow {
    pub started_at: DateTime<Utc>,
    pub ended_at: DateTime<Utc>,
}

/// The session window trimmed to charging evidence, or `None` when the
/// evidence does not move either edge.
pub fn active_charging_window(
    started_at: DateTime<Utc>,
    ended_at: DateTime<Utc>,
    evidence: &ChargingEvidence,
) -> Option<ChargingWindow> {
    let window = ChargingWindow {
        started_at,
        ended_at,
    };
    trimmed_window(window, window, evidence)
}

/// Trims `current` using the evidence inside `detected`, the window the
/// detector first recorded. Reading evidence across the detected window keeps
/// a second check from losing a battery rise the first trim cut off; the
/// result never extends past `current`.
fn trimmed_window(
    detected: ChargingWindow,
    current: ChargingWindow,
    evidence: &ChargingEvidence,
) -> Option<ChargingWindow> {
    let ChargingWindow {
        started_at,
        ended_at,
    } = current;
    if ended_at <= started_at {
        return None;
    }
    let from = detected.started_at.min(started_at);
    let to = detected.ended_at.max(ended_at);
    let horizon = to + Duration::seconds(STOP_LOOKAHEAD_SECONDS);
    let near = |ts: DateTime<Utc>| ts >= from && ts <= horizon;

    let mut power: Vec<PowerReading> = evidence
        .power
        .iter()
        .copied()
        .filter(|reading| near(reading.ts) && reading.kw.is_finite())
        .collect();
    power.sort_by_key(|reading| reading.ts);
    let mut soc = sanitize_soc_readings(&evidence.soc);
    soc.retain(|reading| near(reading.ts));
    soc.sort_by_key(|reading| reading.ts);
    let mut states: Vec<StateReading> = evidence
        .states
        .iter()
        .copied()
        .filter(|state| near(state.ts))
        .collect();
    states.sort_by_key(|state| state.ts);

    // Edges come only from readings inside the window. Later readings can
    // only show that charging had stopped.
    let power_inside = &power[..power.partition_point(|reading| reading.ts <= to)];
    let soc_inside = &soc[..soc.partition_point(|reading| reading.ts <= to)];
    let capacity_kwh = evidence
        .capacity_kwh
        .filter(|kwh| kwh.is_finite() && *kwh > 0.0)
        .unwrap_or(FALLBACK_CAPACITY_KWH);
    let step = soc_step(soc_inside);

    let last_power = power_inside
        .iter()
        .rev()
        .find(|reading| reading.kw.abs() >= CHARGING_POWER_KW)
        .map(|reading| reading.ts);
    let rises = charging_rises(soc_inside, capacity_kwh, step);
    if last_power.is_none() && rises.is_none() {
        return None;
    }

    let min_trim = Duration::seconds(MIN_TRIM_SECONDS);
    let stop = StopEvidence {
        last_power,
        rises,
        power: &power,
        soc: &soc,
        states: &states,
        window_end: to,
        capacity_kwh,
        step,
    };
    let next_end = stop
        .confirmed_end()
        .filter(|end| ended_at - *end >= min_trim)
        .unwrap_or(ended_at);

    // Power readings show when charging began only if the stream was already
    // reporting no power before it, and the battery had not risen before it;
    // otherwise the stream may simply have started late. Without them, the
    // battery level can: charging began shortly before the first rise, if the
    // battery was seen holding its level from the start until then. The start
    // never passes measured power, or a charging state for a battery start.
    let first_power = power_inside
        .iter()
        .position(|reading| reading.kw.abs() >= CHARGING_POWER_KW);
    let power_start = match first_power {
        Some(index) if index > 0 => Some(power_inside[index].ts),
        _ => None,
    };
    let first_charging_power = first_power.map(|index| power_inside[index].ts);
    let first_charging_state = states
        .iter()
        .find(|state| state.charging && state.ts <= to)
        .map(|state| state.ts);
    let all_soc = sanitize_soc_readings(&evidence.soc);
    let battery_start = rises
        .filter(|rises| held_level_from(&all_soc, from, rises.from, step))
        .map(|rises| {
            let start = rises.charging_began_by(step);
            first_charging_state.map_or(start, |state| start.min(state))
        });
    let evidence_start = match (power_start, rises) {
        (Some(power), Some(rises)) if power <= rises.first.ts => Some(power),
        (Some(power), None) => Some(power),
        (_, Some(_)) => battery_start,
        (None, None) => None,
    }
    .map(|start| first_charging_power.map_or(start, |power| start.min(power)));
    let next_start = match evidence_start {
        Some(start) if start - started_at >= min_trim && start < next_end => start,
        _ => started_at,
    };
    if next_end - next_start < Duration::minutes(1) {
        return None;
    }
    if next_start == started_at && next_end == ended_at {
        return None;
    }
    Some(ChargingWindow {
        started_at: next_start,
        ended_at: next_end,
    })
}

/// The readings that can show when charging stopped.
struct StopEvidence<'a> {
    last_power: Option<DateTime<Utc>>,
    rises: Option<Rises>,
    power: &'a [PowerReading],
    soc: &'a [SocReading],
    states: &'a [StateReading],
    window_end: DateTime<Utc>,
    capacity_kwh: f64,
    step: f64,
}

impl StopEvidence<'_> {
    /// When charging stopped, if a reading after the last charging evidence
    /// shows that it had. Readings that simply stop say nothing.
    fn confirmed_end(&self) -> Option<DateTime<Utc>> {
        let signal = Duration::seconds(STOP_SIGNAL_SECONDS);
        let last_rise = self.rises.map(|rises| rises.last.ts);

        // A zero power reading soon after the last charging reading. A
        // reading stamped just after the zero belongs to the same stop, and
        // the battery level may keep rising briefly while it catches up.
        if let Some(last_power) = self.last_power {
            let late = Duration::seconds(LATE_READING_SECONDS);
            let zero = self
                .power
                .iter()
                .find(|reading| {
                    reading.kw.abs() < CHARGING_POWER_KW && reading.ts >= last_power - late
                })
                .map(|reading| reading.ts);
            if let Some(zero) = zero {
                let lag = Duration::seconds(BATTERY_LAG_SECONDS);
                if !last_rise.is_some_and(|rise| rise > zero + lag) {
                    // While the battery kept rising after the last reading,
                    // charging went on, up to the zero.
                    // Measured power outranks a later charging status here: a
                    // real resumption shows as power or as the battery rising.
                    let end = last_rise.map_or(last_power, |rise| last_power.max(rise.min(zero)));
                    if zero - end <= signal
                        && !self.resumed_after(zero)
                        && !self.rose_after(zero.max(end) + lag)
                    {
                        return Some(end);
                    }
                }
            }
        }

        let end = match (self.last_power, last_rise) {
            (Some(power), Some(rise)) => power.max(rise),
            (power, rise) => power.or(rise)?,
        };

        // Charging again after a stop later in the window, or a charging
        // status well after the end, means it had not stopped at the end. So
        // does the battery standing higher later in the window.
        let resumed_late = self
            .states
            .iter()
            .any(|state| state.charging && state.ts > end + signal && state.ts <= self.window_end);
        if self.resumed_after(end) || resumed_late || self.rose_after(end) {
            return None;
        }

        // The vehicle reported a charger state other than charging at the end
        // or just after it.
        if self
            .states
            .iter()
            .any(|state| !state.charging && state.ts >= end && state.ts - end <= signal)
        {
            return Some(end);
        }

        // A battery reading long enough after the end that charging at the
        // charging level would have raised it, with no rise of more than one
        // step by then. A rise spread over a long gap averages out to little
        // power but is still charging.
        let level = self
            .soc
            .iter()
            .take_while(|reading| reading.ts <= end)
            .map(|reading| reading.soc)
            .reduce(f64::max)?;
        let gap = confirm_gap(self.rises, self.capacity_kwh, self.step);
        let reading = self.soc.iter().find(|reading| reading.ts - end >= gap)?;
        let highest = self
            .soc
            .iter()
            .filter(|later| later.ts > end && later.ts <= reading.ts)
            .map(|later| later.soc)
            .fold(level, f64::max);
        if highest > level + self.step + SOC_TOLERANCE_PCT {
            return None;
        }
        let hours = (reading.ts - end).num_milliseconds() as f64 / 3_600_000.0;
        let implied_kw = (reading.soc - level).max(0.0) / 100.0 * self.capacity_kwh / hours;
        (implied_kw < CHARGING_POWER_KW).then_some(end)
    }

    /// Whether a battery reading after `settled`, inside the window, stands
    /// more than one step above the highest level reached by then.
    fn rose_after(&self, settled: DateTime<Utc>) -> bool {
        let Some(level) = self
            .soc
            .iter()
            .take_while(|reading| reading.ts <= settled)
            .map(|reading| reading.soc)
            .reduce(f64::max)
        else {
            return false;
        };
        self.soc.iter().any(|reading| {
            reading.ts > settled
                && reading.ts <= self.window_end
                && reading.soc > level + self.step + SOC_TOLERANCE_PCT
        })
    }

    /// Whether the vehicle reported charging again, inside the window, after
    /// a state other than charging at or after `after`. A charging state that
    /// only trails the stop, with nothing in between, is not a resumption.
    fn resumed_after(&self, after: DateTime<Utc>) -> bool {
        self.states
            .iter()
            .find(|state| !state.charging && state.ts >= after)
            .is_some_and(|idle| {
                self.states.iter().any(|state| {
                    state.charging && state.ts > idle.ts && state.ts <= self.window_end
                })
            })
    }
}

/// Whether the battery was seen at the start of the window at the level its
/// first charging rise climbed from, within one step: it had not been charging
/// in between. A reading shortly before the window counts.
fn held_level_from(
    readings: &[SocReading],
    window_start: DateTime<Utc>,
    rise_from: SocReading,
    step: f64,
) -> bool {
    let earliest = window_start - Duration::seconds(IDLE_LOOKBACK_SECONDS);
    let latest = window_start + Duration::seconds(MIN_TRIM_SECONDS);
    readings
        .iter()
        .filter(|reading| {
            reading.soc.is_finite()
                && reading.ts >= earliest
                && reading.ts <= latest
                && reading.ts <= rise_from.ts
        })
        .max_by_key(|reading| reading.ts)
        .is_some_and(|reading| (reading.soc - rise_from.soc).abs() <= step + SOC_TOLERANCE_PCT)
}

/// How long after the last rise a battery reading must come to show that
/// charging stopped: twice the time between the last two rises, at least the
/// minimum trim, and at most the time a charge at the charging level takes to
/// move the battery one step. A slower charge than that is not charging.
fn confirm_gap(rises: Option<Rises>, capacity_kwh: f64, step: f64) -> Duration {
    let floor = Duration::seconds(MIN_TRIM_SECONDS);
    let slowest_hours = step / 100.0 * capacity_kwh / CHARGING_POWER_KW;
    let ceiling = Duration::milliseconds((slowest_hours * 3_600_000.0) as i64).max(floor);
    match rises {
        Some(rises) => {
            let interval = rises.last.ts - rises.previous.unwrap_or(rises.from.ts);
            (interval * 2).clamp(floor, ceiling)
        }
        None => ceiling,
    }
}

/// Telemetry reports battery level in tenths of a percent; Parallax curve
/// points round it to whole percent.
fn soc_step(readings: &[SocReading]) -> f64 {
    let whole = readings.len() >= 2
        && readings
            .iter()
            .all(|reading| (reading.soc - reading.soc.round()).abs() < 1e-6);
    if whole {
        1.0
    } else {
        SOC_STEP_PCT
    }
}

/// The battery rises that came from charging.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Rises {
    /// The reading the first rise climbed from.
    from: SocReading,
    first: SocReading,
    /// When the rise before the last one came, if there was one.
    previous: Option<DateTime<Utc>>,
    last: SocReading,
}

impl Rises {
    /// A start that keeps all of the charging: the first rise, less twice
    /// the time the session's charge rate needs to make it. A charge at even
    /// half that rate cannot have begun earlier.
    fn charging_began_by(&self, step: f64) -> DateTime<Utc> {
        let hours = (self.last.ts - self.from.ts).num_milliseconds() as f64 / 3_600_000.0;
        let gained = self.last.soc - self.from.soc;
        if hours <= 0.0 || gained <= 0.0 {
            return self.from.ts;
        }
        let pct_per_hour = gained / hours;
        let first_gain = self.first.soc - self.from.soc + step;
        let lead_hours = 2.0 * first_gain / pct_per_hour;
        self.first.ts - Duration::milliseconds((lead_hours * 3_600_000.0) as i64)
    }
}

/// Removes non-finite or out-of-range battery readings and Rivian
/// wake-from-sleep `0%` dropouts (which appear whenever a series also carries
/// positive readings).
fn sanitize_soc_readings(readings: &[SocReading]) -> Vec<SocReading> {
    let valid: Vec<SocReading> = readings
        .iter()
        .copied()
        .filter(|reading| reading.soc.is_finite() && (0.0..=100.0).contains(&reading.soc))
        .collect();
    if valid.iter().any(|reading| reading.soc > 0.0) {
        valid
            .into_iter()
            .filter(|reading| reading.soc > 0.0)
            .collect()
    } else {
        valid
    }
}

/// When the battery level rose because of charging: a rise fast enough to
/// imply charging power that reaches a new high, or that is too large to be
/// sensor jitter. A slow creep of one step over hours, a step back to a
/// level already reached, or an implausibly fast multi-step rebound from a
/// telemetry dropout is not charging.
fn charging_rises(readings: &[SocReading], capacity_kwh: f64, step: f64) -> Option<Rises> {
    let mut running_max = readings.first()?.soc;
    let mut rises: Option<Rises> = None;
    for pair in readings.windows(2) {
        let (previous, current) = (pair[0], pair[1]);
        let delta = current.soc - previous.soc;
        let hours = (current.ts - previous.ts).num_milliseconds() as f64 / 3_600_000.0;
        if delta > 0.0 && hours > 0.0 {
            let implied_kw = delta / 100.0 * capacity_kwh / hours;
            let plausible =
                delta <= step * 2.0 + SOC_TOLERANCE_PCT || implied_kw <= PLAUSIBLE_MAX_SOC_RISE_KW;
            let new_high = current.soc > running_max + SOC_TOLERANCE_PCT;
            if plausible && implied_kw >= CHARGING_POWER_KW && (new_high || delta >= SOC_JITTER_PCT)
            {
                rises = Some(match rises {
                    None => Rises {
                        from: previous,
                        first: current,
                        previous: None,
                        last: current,
                    },
                    Some(rises) => Rises {
                        previous: Some(rises.last.ts),
                        last: current,
                        ..rises
                    },
                });
            }
        }
        running_max = running_max.max(current.soc);
    }
    rises
}

/// Battery level at the trimmed start, or at the trimmed end (allowing for
/// brief battery-level lag after power stops).
fn soc_at_window_start(readings: &[SocReading], window: ChargingWindow) -> Option<f64> {
    let mut soc = sanitize_soc_readings(readings);
    soc.sort_by_key(|reading| reading.ts);
    let earliest = window.started_at - Duration::seconds(MIN_TRIM_SECONDS);
    soc.iter()
        .find(|reading| reading.ts >= window.started_at && reading.ts <= window.ended_at)
        .or_else(|| {
            soc.iter()
                .rev()
                .find(|reading| reading.ts >= earliest && reading.ts < window.started_at)
        })
        .map(|reading| reading.soc)
}

fn soc_at_window_end(readings: &[SocReading], window: ChargingWindow) -> Option<f64> {
    let mut soc = sanitize_soc_readings(readings);
    soc.sort_by_key(|reading| reading.ts);
    let latest_inside = soc
        .iter()
        .rev()
        .find(|reading| reading.ts >= window.started_at && reading.ts <= window.ended_at)
        .map(|reading| reading.soc);
    let lag_end = window.ended_at + Duration::seconds(BATTERY_LAG_SECONDS);
    let lag_high = soc
        .iter()
        .filter(|reading| reading.ts > window.ended_at && reading.ts <= lag_end)
        .map(|reading| reading.soc)
        .reduce(f64::max);
    match (latest_inside, lag_high) {
        (Some(inside), Some(lag)) => Some(inside.max(lag)),
        (inside, lag) => inside.or(lag),
    }
}

fn peak_power_in_window(readings: &[PowerReading], window: ChargingWindow) -> Option<f64> {
    readings
        .iter()
        .filter(|reading| {
            reading.ts >= window.started_at
                && reading.ts <= window.ended_at
                && reading.kw.is_finite()
        })
        .map(|reading| reading.kw.abs())
        .filter(|kw| *kw >= CHARGING_POWER_KW && *kw <= PLAUSIBLE_MAX_POWER_KW)
        .reduce(f64::max)
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct TrimSummary {
    pub checked: usize,
    pub trimmed: usize,
    pub failed: usize,
}

#[derive(Debug, sqlx::FromRow)]
struct SessionWindowRow {
    vehicle_id: Uuid,
    started_at: DateTime<Utc>,
    ended_at: Option<DateTime<Utc>>,
    detected_started_at: Option<DateTime<Utc>>,
    detected_ended_at: Option<DateTime<Utc>>,
    charging_window_checked_at: Option<DateTime<Utc>>,
    soc_start: Option<f64>,
    soc_end: Option<f64>,
    rivian_session_id: Option<String>,
}

/// Trim one completed session to its charging evidence, reprice it if the
/// window moved, and mark it checked. Returns whether the window moved.
pub async fn trim_session_to_charging_window(pool: &PgPool, session_id: Uuid) -> Result<bool> {
    let Some(row) = sqlx::query_as::<_, SessionWindowRow>(
        r#"SELECT vehicle_id, started_at, ended_at, detected_started_at, detected_ended_at,
                  charging_window_checked_at, soc_start, soc_end, rivian_session_id
           FROM riviamigo.charge_sessions WHERE id = $1"#,
    )
    .bind(session_id)
    .fetch_optional(pool)
    .await?
    else {
        return Ok(false);
    };
    let Some(ended_at) = row.ended_at else {
        return Ok(false);
    };

    let current = ChargingWindow {
        started_at: row.started_at,
        ended_at,
    };
    let detected = ChargingWindow {
        started_at: row.detected_started_at.unwrap_or(row.started_at),
        ended_at: row.detected_ended_at.unwrap_or(ended_at),
    };
    let evidence = load_evidence(
        pool,
        row.vehicle_id,
        session_id,
        detected.started_at.min(current.started_at) - Duration::seconds(IDLE_LOOKBACK_SECONDS),
        detected.ended_at.max(current.ended_at) + Duration::seconds(STOP_LOOKAHEAD_SECONDS),
    )
    .await?;
    let Some(window) = trimmed_window(detected, current, &evidence) else {
        // A session trimmed before but never marked checked was not repriced
        // after its trim; price it before marking it.
        let trimmed_before = row.detected_started_at.is_some() || row.detected_ended_at.is_some();
        if trimmed_before && row.charging_window_checked_at.is_none() {
            recompute_charge_session_cost(pool, session_id).await?;
        }
        mark_checked(pool, session_id).await?;
        return Ok(false);
    };

    // The guard on the old window keeps a concurrent close or merge from being
    // overwritten; that writer's own trim checks the session again.
    //
    // An average rate is never above the peak, so a charger type the long
    // window understated is raised to what the trimmed average proves; it is
    // never lowered.
    let hours = (window.ended_at - window.started_at).num_milliseconds() as f64 / 3_600_000.0;
    let trimmed_soc_start = (window.started_at > row.started_at)
        .then(|| soc_at_window_start(&evidence.soc, window))
        .flatten();
    let trimmed_soc_end = (window.ended_at < ended_at)
        .then(|| soc_at_window_end(&evidence.soc, window))
        .flatten();
    let peak_power_kw = peak_power_in_window(&evidence.power, window);
    let recomputed_energy_added_wh = if row.rivian_session_id.is_none()
        && (trimmed_soc_start.is_some() || trimmed_soc_end.is_some())
    {
        match (
            trimmed_soc_start.or(row.soc_start),
            trimmed_soc_end.or(row.soc_end),
            evidence
                .capacity_kwh
                .filter(|kwh| kwh.is_finite() && *kwh > 0.0),
        ) {
            (Some(start), Some(end), Some(capacity_kwh)) if end > start => {
                Some((end - start) / 100.0 * capacity_kwh * 1000.0)
            }
            _ => None,
        }
    } else {
        None
    };

    let updated = sqlx::query(concat!(
        r#"UPDATE riviamigo.charge_sessions
           SET detected_started_at = COALESCE(detected_started_at, started_at),
               detected_ended_at = COALESCE(detected_ended_at, ended_at),
               started_at = $2,
               ended_at = $3,
               duration_minutes = EXTRACT(EPOCH FROM ($3::timestamptz - $2::timestamptz))::int / 60,
               soc_start = COALESCE($9, soc_start),
               soc_end = COALESCE($10, soc_end),
               max_charge_rate_kw = CASE
                   WHEN $11::float8 IS NOT NULL
                   THEN GREATEST(COALESCE(max_charge_rate_kw, 0), $11::float8)
                   ELSE max_charge_rate_kw
               END,
               energy_added_wh = COALESCE($12, energy_added_wh),
               kwh_added = CASE
                   WHEN $12::float8 IS NOT NULL AND rivian_session_id IS NULL
                        AND delivered_energy_source IS NULL
                        AND live_total_charged_kwh IS NULL
                   THEN $12::float8 / 1000.0
                   ELSE kwh_added
               END,
               avg_charge_rate_kw = CASE
                   WHEN COALESCE(energy_used_wh, $12, energy_added_wh) IS NOT NULL
                   THEN COALESCE(energy_used_wh, $12, energy_added_wh) / 1000.0 / $6
                   ELSE avg_charge_rate_kw
               END,
               charger_type = CASE
                   WHEN "#,
        crate::evse_charger_type_sql!("parallax_charger_status"),
        r#" IS NOT NULL THEN "#,
        crate::evse_charger_type_sql!("parallax_charger_status"),
        r#"
                   WHEN charger_type IN ('ac', 'ac_l2')
                        AND COALESCE(energy_used_wh, $12, energy_added_wh) / 1000.0 / $6 >= $7 THEN 'dc'
                   WHEN charger_type = 'ac'
                        AND COALESCE(energy_used_wh, $12, energy_added_wh) / 1000.0 / $6 >= $8 THEN 'ac_l2'
                   ELSE charger_type
               END
           WHERE id = $1 AND started_at = $4 AND ended_at = $5"#,
    ))
    .bind(session_id)
    .bind(window.started_at)
    .bind(window.ended_at)
    .bind(row.started_at)
    .bind(ended_at)
    .bind(hours)
    .bind(crate::ingestion::charge_detector::DC_MIN_KW)
    .bind(crate::ingestion::charge_detector::AC_L1_MAX_KW)
    .bind(trimmed_soc_start)
    .bind(trimmed_soc_end)
    .bind(peak_power_kw)
    .bind(recomputed_energy_added_wh)
    .execute(pool)
    .await?
    .rows_affected()
        > 0;
    if !updated {
        return Ok(false);
    }

    tracing::info!(
        session_id = %session_id,
        vehicle_id = %row.vehicle_id,
        trimmed_start_seconds = (window.started_at - row.started_at).num_seconds(),
        trimmed_end_seconds = (ended_at - window.ended_at).num_seconds(),
        "charge session trimmed to active charging"
    );
    // Marked checked only once it is priced, so a failed repricing is retried.
    recompute_charge_session_cost(pool, session_id).await?;
    mark_checked(pool, session_id).await?;
    Ok(true)
}

async fn mark_checked(pool: &PgPool, session_id: Uuid) -> Result<()> {
    sqlx::query(
        "UPDATE riviamigo.charge_sessions SET charging_window_checked_at = now() WHERE id = $1",
    )
    .bind(session_id)
    .execute(pool)
    .await?;
    Ok(())
}

/// Trim a finished session and make sure it is priced. A failed trim is
/// logged rather than returned, so the session is still priced on its
/// detected window; it stays unchecked, and the next startup check retries it.
pub async fn trim_and_price_session(pool: &PgPool, session_id: Uuid) -> Result<()> {
    let trimmed = match trim_session_to_charging_window(pool, session_id).await {
        Ok(trimmed) => trimmed,
        Err(error) => {
            tracing::warn!(session_id = %session_id, error = %error, "charge session trim failed");
            false
        }
    };
    // The Rivian-reported energy is read over the trimmed window, and the
    // session is priced on it.
    let settled = match super::charge_energy::settle_session_energy(pool, session_id).await {
        Ok(changed) => changed,
        Err(error) => {
            tracing::warn!(session_id = %session_id, error = %error, "charge session energy settle failed");
            false
        }
    };
    if !trimmed || settled {
        let _ = recompute_charge_session_cost(pool, session_id).await?;
    }
    Ok(())
}

/// Check a vehicle's completed sessions. With `only_unchecked`, sessions
/// checked before are skipped and at most `limit` are checked.
pub async fn trim_vehicle_sessions(
    pool: &PgPool,
    vehicle_id: Option<Uuid>,
    only_unchecked: bool,
    limit: Option<i64>,
) -> Result<TrimSummary> {
    let ids = sqlx::query_scalar::<_, Uuid>(
        r#"SELECT id FROM riviamigo.charge_sessions
           WHERE ($1::uuid IS NULL OR vehicle_id = $1)
             AND ended_at IS NOT NULL
             AND (NOT $2 OR charging_window_checked_at IS NULL)
           ORDER BY started_at DESC
           LIMIT $3"#,
    )
    .bind(vehicle_id)
    .bind(only_unchecked)
    .bind(limit.unwrap_or(i64::MAX))
    .fetch_all(pool)
    .await?;

    // One session that fails is logged and left unchecked, so it is retried
    // next time without holding back the rest.
    let mut summary = TrimSummary::default();
    for id in ids {
        summary.checked += 1;
        match trim_session_to_charging_window(pool, id).await {
            Ok(true) => summary.trimmed += 1,
            Ok(false) => {}
            Err(error) => {
                summary.failed += 1;
                tracing::warn!(session_id = %id, error = %error, "charge session trim failed");
            }
        }
    }
    Ok(summary)
}

async fn load_evidence(
    pool: &PgPool,
    vehicle_id: Uuid,
    session_id: Uuid,
    started_at: DateTime<Utc>,
    ended_at: DateTime<Utc>,
) -> Result<ChargingEvidence> {
    // Power the vehicle measured: the Parallax power series, the breakdown's
    // power, and legacy telemetry power. Read by window, as the curve does.
    let power = sqlx::query_as::<_, (DateTime<Utc>, f64)>(
        r#"SELECT source_at, power_kw FROM timeseries.parallax_charge_power_samples
           WHERE vehicle_id = $1 AND source_at BETWEEN $2 AND $3
           UNION ALL
           SELECT source_at, power_kw FROM timeseries.parallax_charge_breakdown_samples
           WHERE vehicle_id = $1 AND source_at BETWEEN $2 AND $3 AND power_kw IS NOT NULL
           UNION ALL
           SELECT ts, abs(power_kw) FROM timeseries.telemetry
           WHERE vehicle_id = $1 AND ts BETWEEN $2 AND $3 AND power_kw IS NOT NULL
             AND import_id IS NULL
             AND lower(coalesce(gear_status, '')) NOT IN ('drive', 'reverse')"#,
    )
    .bind(vehicle_id)
    .bind(started_at)
    .bind(ended_at)
    .fetch_all(pool)
    .await?
    .into_iter()
    .map(|(ts, kw)| PowerReading { ts, kw })
    .collect();

    // Battery level from telemetry. Parallax curve points round battery level
    // to whole percent and can run ahead of telemetry, so mixing them in makes
    // a false high; they are used only when telemetry has no battery level.
    // Wake-from-sleep 0% dropouts and readings taken while driving are excluded.
    let mut soc = load_soc(
        pool,
        r#"SELECT ts, battery_level FROM timeseries.telemetry
           WHERE vehicle_id = $1 AND ts BETWEEN $2 AND $3 AND import_id IS NULL
             AND battery_level > 0 AND battery_level <= 100
             AND lower(coalesce(gear_status, '')) NOT IN ('drive', 'reverse')
             AND coalesce(speed_mph, 0) <= 1.0"#,
        vehicle_id,
        started_at,
        ended_at,
        None,
    )
    .await?;
    if soc.len() < 2 {
        soc = load_soc(
            pool,
            r#"SELECT source_at, soc FROM timeseries.parallax_charge_curve_points
               WHERE vehicle_id = $1 AND source_at BETWEEN $2 AND $3
                 AND charge_session_id = $4 AND soc > 0 AND soc <= 100"#,
            vehicle_id,
            started_at,
            ended_at,
            Some(session_id),
        )
        .await?;
    }

    // Charging as the detector reads it, or clearly not charging: unplugged,
    // done, plugged in with no charge time left, or driving away. Other rows,
    // such as an unmapped state or an idle charger still showing time to go,
    // say nothing.
    let states = sqlx::query_as::<_, (DateTime<Utc>, bool)>(
        r#"SELECT ts, charging FROM (
               SELECT ts,
                      CASE
                          WHEN lower(charger_state) = 'charging'
                            OR charger_status = 'chrgr_sts_connected_charging'
                            OR lower(power_state) = 'charging' THEN true
                          WHEN charger_status = 'chrgr_sts_not_connected'
                            OR (charger_status = 'chrgr_sts_connected_no_chrg'
                                AND NOT COALESCE(time_to_end_of_charge_min > 0, false))
                            OR lower(charger_state) IN ('done', 'disconnected')
                            OR lower(gear_status) IN ('drive', 'reverse')
                            OR speed_mph > 1.0 THEN false
                      END AS charging
               FROM timeseries.telemetry
               WHERE vehicle_id = $1 AND ts BETWEEN $2 AND $3 AND import_id IS NULL
           ) states
           WHERE charging IS NOT NULL"#,
    )
    .bind(vehicle_id)
    .bind(started_at)
    .bind(ended_at)
    .fetch_all(pool)
    .await?
    .into_iter()
    .map(|(ts, charging)| StateReading { ts, charging })
    .collect();

    let capacity_wh = sqlx::query_scalar::<_, Option<f64>>(
        r#"SELECT COALESCE(
               (SELECT battery_capacity_wh FROM riviamigo.vehicles
                WHERE id = $1 AND battery_capacity_wh IS NOT NULL LIMIT 1),
               (SELECT max(battery_capacity_wh) FROM timeseries.telemetry
                WHERE vehicle_id = $1 AND ts BETWEEN $2 AND $3 AND import_id IS NULL
                  AND battery_capacity_wh IS NOT NULL))"#,
    )
    .bind(vehicle_id)
    .bind(started_at)
    .bind(ended_at)
    .fetch_one(pool)
    .await?;

    Ok(ChargingEvidence {
        power,
        soc,
        states,
        capacity_kwh: capacity_wh.map(|wh| wh / 1000.0),
    })
}

async fn load_soc(
    pool: &PgPool,
    sql: &'static str,
    vehicle_id: Uuid,
    started_at: DateTime<Utc>,
    ended_at: DateTime<Utc>,
    session_id: Option<Uuid>,
) -> Result<Vec<SocReading>> {
    let mut query = sqlx::query_as::<_, (DateTime<Utc>, f64)>(sql)
        .bind(vehicle_id)
        .bind(started_at)
        .bind(ended_at);
    if let Some(session_id) = session_id {
        query = query.bind(session_id);
    }
    Ok(query
        .fetch_all(pool)
        .await?
        .into_iter()
        .map(|(ts, soc)| SocReading { ts, soc })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(minutes: i64) -> DateTime<Utc> {
        at_seconds(minutes * 60)
    }

    fn at_seconds(seconds: i64) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339("2026-11-20T08:00:00Z")
            .unwrap()
            .with_timezone(&Utc)
            + Duration::seconds(seconds)
    }

    fn soc(minutes: i64, soc: f64) -> SocReading {
        SocReading {
            ts: at(minutes),
            soc,
        }
    }

    fn power(minutes: i64, kw: f64) -> PowerReading {
        PowerReading {
            ts: at(minutes),
            kw,
        }
    }

    fn state(minutes: i64, charging: bool) -> StateReading {
        StateReading {
            ts: at(minutes),
            charging,
        }
    }

    fn evidence(
        power: &[PowerReading],
        soc: &[SocReading],
        capacity_kwh: Option<f64>,
    ) -> ChargingEvidence {
        ChargingEvidence {
            power: power.to_vec(),
            soc: soc.to_vec(),
            states: Vec::new(),
            capacity_kwh,
        }
    }

    fn window(
        started_at: DateTime<Utc>,
        ended_at: DateTime<Utc>,
        power: &[PowerReading],
        soc: &[SocReading],
        capacity_kwh: Option<f64>,
    ) -> Option<ChargingWindow> {
        active_charging_window(started_at, ended_at, &evidence(power, soc, capacity_kwh))
    }

    #[test]
    fn ends_at_the_last_measured_power() {
        // A DC session that stopped at minute 29 but closed on a timeout.
        let readings = [
            power(0, 0.0),
            power(1, 140.0),
            power(29, 40.0),
            power(30, 0.0),
        ];
        let window = window(at(0), at(60), &readings, &[], Some(135.0)).unwrap();
        assert_eq!(window.ended_at, at(29));
        assert_eq!(
            window.started_at,
            at(0),
            "one minute of handshake is not trimmed"
        );
    }

    #[test]
    fn moves_the_start_to_first_power_only_after_observed_idle() {
        let readings = [
            power(0, 0.0),
            power(4, 0.1),
            power(6, 60.0),
            power(40, 20.0),
        ];
        let trimmed = window(at(0), at(40), &readings, &[], Some(135.0)).unwrap();
        assert_eq!(trimmed.started_at, at(6));

        // A stream that starts mid-charge says nothing about the start.
        let late = [power(6, 60.0), power(40, 20.0)];
        assert_eq!(window(at(0), at(40), &late, &[], Some(135.0)), None);
    }

    #[test]
    fn ends_at_the_last_battery_rise_without_power() {
        // Reaches the 75% limit at minute 90, then a stale remaining-time
        // reading holds the session open for two more hours.
        let readings = [
            soc(0, 40.0),
            soc(30, 52.0),
            soc(60, 64.0),
            soc(90, 75.0),
            soc(92, 74.9),
            soc(210, 75.0),
        ];
        let trimmed = window(at(0), at(210), &[], &readings, Some(135.0)).unwrap();
        assert_eq!(trimmed.ended_at, at(90));
        assert_eq!(
            trimmed.started_at,
            at(0),
            "the battery rose from the first reading, so charging began at once"
        );
    }

    #[test]
    fn keeps_a_real_top_up_at_the_end() {
        // Reaches 100%, drifts down, and is topped up again before unplugging.
        let readings = [
            soc(0, 95.0),
            soc(40, 100.0),
            soc(100, 99.4),
            soc(111, 100.0),
        ];
        assert_eq!(window(at(0), at(112), &[], &readings, Some(135.0)), None);
    }

    #[test]
    fn ignores_slow_creep_and_jitter() {
        let readings = [
            soc(0, 60.0),
            soc(20, 70.0),
            soc(22, 69.9),
            soc(24, 70.0),
            soc(200, 70.1),
        ];
        let trimmed = window(at(0), at(200), &[], &readings, Some(135.0)).unwrap();
        assert_eq!(trimmed.ended_at, at(20));
    }

    #[test]
    fn leaves_sessions_without_evidence_or_with_a_tight_window() {
        assert_eq!(window(at(0), at(60), &[], &[], None), None);
        let readings = [power(0, 0.0), power(1, 11.0), power(59, 11.0)];
        assert_eq!(window(at(0), at(60), &readings, &[], None), None);
    }

    #[test]
    fn a_second_check_keeps_a_rise_the_first_trim_cut_off() {
        // Power stops at 30 minutes; the battery keeps rising until 60, and
        // an hour later it has not moved.
        let readings = [power(0, 0.0), power(5, 50.0), power(30, 50.0)];
        let battery = [soc(0, 40.0), soc(55, 73.0), soc(60, 75.0), soc(120, 75.0)];
        let first = window(at(0), at(120), &readings, &battery, None).unwrap();
        assert_eq!((first.started_at, first.ended_at), (at(5), at(60)));
        let detected = ChargingWindow {
            started_at: at(0),
            ended_at: at(120),
        };
        assert_eq!(
            trimmed_window(detected, first, &evidence(&readings, &battery, None)),
            None
        );
    }

    #[test]
    fn the_start_never_moves_past_a_battery_rise() {
        // The power stream idles until 30 minutes, but the battery had already
        // risen 2% by minute 10: charging began right away.
        let readings = [power(0, 0.0), power(30, 7.0), power(90, 7.0)];
        let battery = [soc(0, 40.0), soc(10, 42.0), soc(90, 60.0)];
        assert_eq!(window(at(0), at(120), &readings, &battery, None), None);
    }

    #[test]
    fn moves_a_scheduled_start_to_just_before_the_battery_rose() {
        // Plugged in at minute 0; the schedule starts charging at minute 120.
        let mut battery = vec![soc(0, 40.0), soc(60, 40.0), soc(120, 40.0)];
        battery.extend((1..=120).map(|minute| soc(120 + minute, 40.0 + 0.2 * minute as f64)));
        let trimmed = window(at(0), at(240), &[], &battery, Some(135.0)).unwrap();
        // The first rise is at 121; at half the session's rate, 0.3% takes
        // three minutes.
        assert_eq!(trimmed.started_at, at(118));
        assert_eq!(trimmed.ended_at, at(240));
    }

    #[test]
    fn ignores_evidence_outside_the_window() {
        let readings = [
            power(-5, 50.0),
            power(10, 50.0),
            power(11, 0.0),
            power(70, 50.0),
        ];
        let trimmed = window(at(0), at(60), &readings, &[], None).unwrap();
        assert_eq!(trimmed.ended_at, at(10));
    }

    #[test]
    fn keeps_the_end_when_readings_stop_mid_charge() {
        // Telemetry drops out while the battery is still rising, and Rivian
        // closes the session hours later. Nothing shows when charging stopped.
        let battery = [soc(0, 44.0), soc(174, 44.0), soc(200, 47.0), soc(231, 50.0)];
        let trimmed = window(at(0), at(790), &[], &battery, Some(135.0)).unwrap();
        assert_eq!(trimmed.ended_at, at(790));

        // A power stream that stops while still charging says the same.
        let readings = [power(0, 0.0), power(1, 140.0), power(29, 40.0)];
        assert_eq!(window(at(0), at(60), &readings, &[], Some(135.0)), None);
    }

    #[test]
    fn a_reading_just_after_the_last_rise_does_not_confirm_the_stop() {
        // Rises every ten minutes, so a reading three minutes after the last
        // one could still be mid-charge.
        let battery = [soc(0, 40.0), soc(10, 42.0), soc(20, 44.0), soc(23, 44.0)];
        assert_eq!(window(at(0), at(200), &[], &battery, Some(135.0)), None);

        let confirmed = [
            soc(0, 40.0),
            soc(10, 42.0),
            soc(20, 44.0),
            soc(23, 44.0),
            soc(41, 44.0),
        ];
        let trimmed = window(at(0), at(200), &[], &confirmed, Some(135.0)).unwrap();
        assert_eq!(trimmed.ended_at, at(20));
    }

    #[test]
    fn a_charger_state_other_than_charging_confirms_the_stop() {
        let battery = [soc(0, 40.0), soc(60, 60.0), soc(90, 75.0)];
        let mut stopped = evidence(&[], &battery, Some(135.0));
        stopped.states = vec![state(0, true), state(90, false)];
        let trimmed = active_charging_window(at(0), at(200), &stopped).unwrap();
        assert_eq!(trimmed.ended_at, at(90));

        // Charging again later in the window means it had not stopped.
        let mut resumed = stopped.clone();
        resumed.states.push(state(150, true));
        assert_eq!(active_charging_window(at(0), at(200), &resumed), None);

        // A state reported long after the last rise dates nothing.
        let mut late = evidence(&[], &battery, Some(135.0));
        late.states = vec![state(180, false)];
        assert_eq!(active_charging_window(at(0), at(200), &late), None);
    }

    #[test]
    fn a_zero_long_after_the_last_reading_does_not_confirm_the_stop() {
        // The stream drops out mid-charge; the stop zero comes hours later.
        let readings = [
            power(0, 0.0),
            power(1, 11.0),
            power(60, 11.0),
            power(240, 0.0),
        ];
        assert_eq!(window(at(0), at(300), &readings, &[], Some(135.0)), None);
    }

    #[test]
    fn a_late_stamped_reading_after_the_stop_zero_still_ends_there() {
        let readings = [
            PowerReading { ts: at(0), kw: 0.0 },
            PowerReading {
                ts: at(1),
                kw: 140.0,
            },
            PowerReading {
                ts: at_seconds(29 * 60),
                kw: 0.0,
            },
            PowerReading {
                ts: at_seconds(29 * 60 + 2),
                kw: 38.0,
            },
        ];
        let trimmed = window(at(0), at(60), &readings, &[], Some(135.0)).unwrap();
        assert_eq!(trimmed.ended_at, at_seconds(29 * 60 + 2));
    }

    #[test]
    fn a_battery_rise_just_after_the_stop_zero_is_lag() {
        let readings = [
            power(0, 0.0),
            power(1, 140.0),
            power(29, 40.0),
            power(30, 0.0),
        ];
        let battery = [soc(0, 20.0), soc(20, 60.0), soc(32, 70.0)];
        let trimmed = window(at(0), at(60), &readings, &battery, Some(135.0)).unwrap();
        assert_eq!(trimmed.ended_at, at(30));

        // A rise well after the zero means charging went on.
        let later = [soc(0, 20.0), soc(20, 60.0), soc(45, 70.0)];
        assert_eq!(window(at(0), at(60), &readings, &later, Some(135.0)), None);
    }

    #[test]
    fn a_rise_spread_over_a_long_gap_does_not_confirm_the_stop() {
        // Home charging at about 11 kW, then telemetry goes quiet for six
        // hours. The next reading is 2% higher: under 0.5 kW on average, but
        // still charging.
        let battery = [soc(0, 40.0), soc(60, 48.1), soc(120, 56.2), soc(480, 58.2)];
        assert_eq!(window(at(0), at(480), &[], &battery, Some(135.0)), None);
    }

    #[test]
    fn a_battery_start_needs_the_battery_seen_idle_from_the_start() {
        // Telemetry is quiet for the first 70 minutes; the battery is already
        // 49% when it reappears, so charging may have run all along.
        let mut battery = vec![soc(70, 49.0), soc(80, 50.4), soc(140, 58.6)];
        assert_eq!(window(at(0), at(140), &[], &battery, Some(135.0)), None);

        // A reading just before plug-in at a lower level shows it did.
        battery.push(soc(-5, 40.0));
        assert_eq!(window(at(0), at(140), &[], &battery, Some(135.0)), None);

        // At the same level, the battery sat idle until about minute 58.
        battery.pop();
        battery.push(soc(-5, 49.0));
        let trimmed = window(at(0), at(140), &[], &battery, Some(135.0)).unwrap();
        assert!(trimmed.started_at > at(50) && trimmed.started_at < at(70));

        // Never past the first charging state.
        let mut charging = evidence(&[], &battery, Some(135.0));
        charging.states = vec![state(55, true)];
        let trimmed = active_charging_window(at(0), at(140), &charging).unwrap();
        assert_eq!(trimmed.started_at, at(55));
    }

    #[test]
    fn the_start_never_passes_measured_power() {
        // A DC stream that starts mid-charge, with the battery first reported
        // six minutes in: power proves charging from the first minute.
        let readings = [
            power(1, 140.0),
            power(10, 140.0),
            power(29, 40.0),
            power(30, 0.0),
        ];
        let battery = [soc(6, 35.0), soc(7, 37.5), soc(30, 80.0)];
        let trimmed = window(at(0), at(60), &readings, &battery, Some(135.0)).unwrap();
        assert_eq!((trimmed.started_at, trimmed.ended_at), (at(0), at(30)));

        // Even with the battery seen idle, the start stops at the first power.
        let readings = [power(3, 7.0), power(120, 7.0), power(121, 0.0)];
        let battery = [soc(0, 40.0), soc(60, 40.0), soc(70, 41.5), soc(120, 49.0)];
        let trimmed = window(at(0), at(180), &readings, &battery, Some(135.0)).unwrap();
        assert_eq!((trimmed.started_at, trimmed.ended_at), (at(3), at(120)));
    }

    #[test]
    fn a_top_up_shown_by_the_charger_state_keeps_the_end() {
        // Full at 60; the charger then reports charging again at 400 and
        // tops the battery up in small steps before going idle.
        let mut battery = vec![soc(0, 95.0), soc(60, 100.0), soc(200, 99.5), soc(300, 99.4)];
        battery.extend((0..=5).map(|step| soc(403 + 2 * step, 99.5 + 0.1 * step as f64)));
        let mut topped_up = evidence(&[], &battery, Some(135.0));
        topped_up.states = vec![state(61, false), state(400, true), state(415, false)];
        assert_eq!(active_charging_window(at(0), at(600), &topped_up), None);

        // A charging state that only trails the stop is not a resumption.
        let mut trailing = evidence(&[], &battery[..4], Some(135.0));
        trailing.states = vec![state(61, true), state(62, false)];
        let trimmed = active_charging_window(at(0), at(600), &trailing).unwrap();
        assert_eq!(trimmed.ended_at, at(60));
    }

    #[test]
    fn a_higher_battery_later_in_the_window_keeps_the_end() {
        // Charging pauses at 120, telemetry goes quiet, and charging resumes
        // unseen: the battery is 2% higher by the end of the window.
        let battery = [
            soc(0, 40.0),
            soc(60, 48.1),
            soc(120, 56.2),
            soc(140, 56.2),
            soc(480, 58.2),
        ];
        assert_eq!(window(at(0), at(480), &[], &battery, Some(135.0)), None);

        // The same with a stop status at 121 instead of the flat reading.
        let mut stopped = evidence(
            &[],
            &[battery[0], battery[1], battery[2], battery[4]],
            Some(135.0),
        );
        stopped.states = vec![state(121, false)];
        assert_eq!(active_charging_window(at(0), at(480), &stopped), None);
    }

    #[test]
    fn a_charging_status_well_after_the_end_keeps_it() {
        // The top-up's charging status arrives with no stop status recorded
        // between the end and it.
        let mut battery = vec![soc(0, 95.0), soc(60, 100.0), soc(200, 99.5), soc(300, 99.4)];
        battery.extend((0..=5).map(|step| soc(403 + 2 * step, 99.5 + 0.1 * step as f64)));
        let mut topped_up = evidence(&[], &battery, Some(135.0));
        topped_up.states = vec![state(400, true), state(415, false)];
        assert_eq!(active_charging_window(at(0), at(600), &topped_up), None);
    }

    #[test]
    fn a_battery_start_needs_the_same_level_at_the_start() {
        // Seen at 50% while driving shortly before plug-in; the car arrives
        // lower and charges straight away.
        let battery = [soc(-15, 50.0), soc(15, 48.0), soc(16, 48.2), soc(60, 54.0)];
        assert_eq!(window(at(0), at(60), &[], &battery, Some(135.0)), None);
    }

    #[test]
    fn a_stop_zero_just_past_the_window_confirms_the_stop() {
        let readings = [
            power(0, 0.0),
            power(1, 50.0),
            power(55, 50.0),
            power(59, 0.0),
        ];
        let trimmed = window(at(0), at(58), &readings, &[], Some(135.0)).unwrap();
        assert_eq!(trimmed.ended_at, at(55));
    }

    #[test]
    fn wake_from_sleep_zero_soc_dropout_does_not_override_stop_zero() {
        // Reproduces the Dec 3 Electrify America trace: charging runs 0..29m
        // with a clean 0 kW stop at 29m02s, the vehicle drives away, sleeps,
        // and briefly wakes at 54m with a 0% SoC dropout followed 5s later by
        // 84.2%. That rebound must not look like a charging rise.
        let readings = [
            PowerReading {
                ts: at_seconds(0),
                kw: 0.3,
            },
            PowerReading {
                ts: at_seconds(45),
                kw: 180.0,
            },
            PowerReading {
                ts: at_seconds(29 * 60 + 20),
                kw: 50.8,
            },
            PowerReading {
                ts: at_seconds(29 * 60 + 22),
                kw: 0.0,
            },
        ];
        let battery = [
            SocReading {
                ts: at_seconds(17),
                soc: 19.3,
            },
            SocReading {
                ts: at_seconds(29 * 60 + 10),
                soc: 84.9,
            },
            SocReading {
                ts: at_seconds(40 * 60 + 30),
                soc: 84.4,
            },
            SocReading {
                ts: at_seconds(53 * 60 + 56),
                soc: 0.0,
            },
            SocReading {
                ts: at_seconds(54 * 60 + 1),
                soc: 84.2,
            },
        ];
        let trimmed = window(at(0), at(61), &readings, &battery, Some(91.5)).unwrap();
        assert_eq!(trimmed.started_at, at(0));
        assert_eq!(trimmed.ended_at, at_seconds(29 * 60 + 20));
        assert_eq!(soc_at_window_end(&battery, trimmed), Some(84.9));
        assert_eq!(peak_power_in_window(&readings, trimmed), Some(180.0));
    }

    #[test]
    fn implausible_nonzero_soc_dropout_rebound_is_not_a_charging_rise() {
        let readings = [
            power(0, 0.0),
            power(1, 140.0),
            power(29, 50.0),
            power(30, 0.0),
        ];
        let battery = [
            SocReading {
                ts: at(0),
                soc: 20.0,
            },
            SocReading {
                ts: at(29),
                soc: 84.9,
            },
            SocReading {
                ts: at_seconds(54 * 60),
                soc: 5.0,
            },
            SocReading {
                ts: at_seconds(54 * 60 + 5),
                soc: 84.2,
            },
        ];
        let trimmed = window(at(0), at(60), &readings, &battery, Some(91.5)).unwrap();
        assert_eq!(trimmed.ended_at, at(29));
    }

    #[test]
    fn real_fast_charge_steps_and_tiny_ticks_still_count_as_rises() {
        // Real 234 kW DC fast-charge step (+1.5% in 21s on a 91.5 kWh pack)
        // plus a single 0.1% quantization tick over 1s must remain valid.
        let battery = [
            SocReading {
                ts: at(0),
                soc: 20.0,
            },
            SocReading {
                ts: at(5),
                soc: 32.4,
            },
            SocReading {
                ts: at_seconds(5 * 60 + 21),
                soc: 33.9,
            },
            SocReading {
                ts: at_seconds(5 * 60 + 22),
                soc: 34.0,
            },
            SocReading {
                ts: at(15),
                soc: 34.0,
            },
        ];
        let trimmed = window(at(0), at(20), &[], &battery, Some(91.5)).unwrap();
        assert_eq!(trimmed.ended_at, at_seconds(5 * 60 + 22));
    }
}
