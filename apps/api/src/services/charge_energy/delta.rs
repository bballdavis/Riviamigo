//! Pure rules that turn Rivian's energy readings into one session's figures.
//!
//! Rivian's Parallax `charge_session_breakdown` reports energy delivered,
//! energy into the battery and energy to heating (thermal) as running totals
//! for the whole plug-in. A vehicle left plugged in tops up several times, and
//! Riviamigo records each top-up as its own session, so a session's figures
//! are how much each total rose over that session, not the totals themselves.

use chrono::{DateTime, Duration, Utc};

/// A drop smaller than this is read as rounding, not a new Rivian session.
pub const RESET_EPSILON_KWH: f64 = 0.05;
/// The last reading must be at most this long before the session's end, or
/// the readings stopped early and miss part of the charge.
pub const COVERAGE_GAP: Duration = Duration::minutes(15);

/// One stored Parallax breakdown reading.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BreakdownReading {
    pub source_at: DateTime<Utc>,
    pub total_kwh: f64,
    pub pack_kwh: Option<f64>,
    pub thermal_kwh: Option<f64>,
}

impl BreakdownReading {
    /// Rivian leaves the thermal field out when it is zero, so a reading that
    /// carries the battery share and no thermal share had no heating.
    fn thermal(&self) -> Option<f64> {
        self.thermal_kwh.or_else(|| self.pack_kwh.map(|_| 0.0))
    }
}

/// A session's Rivian-reported energy.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SessionEnergy {
    pub delivered_kwh: f64,
    pub into_battery_kwh: Option<f64>,
    pub into_thermal_kwh: Option<f64>,
    pub source: EnergySource,
    pub observed_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnergySource {
    /// The Parallax breakdown: delivered, battery and thermal.
    Parallax,
    /// The charging-history record's total (delivered only).
    RivianHistory,
    /// The live charging session's `totalChargedEnergy` (delivered only).
    RivianLive,
}

impl EnergySource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Parallax => "parallax",
            Self::RivianHistory => "rivian_history",
            Self::RivianLive => "rivian_live",
        }
    }
}

/// A running total's rise from `previous` to `current`. A drop means Rivian
/// started a new session, whose total counts from zero.
fn step(previous: f64, current: f64, reset: bool) -> f64 {
    if reset {
        current.max(0.0)
    } else {
        (current - previous).max(0.0)
    }
}

/// How much the breakdown's totals rose over `readings`, the session's
/// readings in source order. `baseline` is the newest reading before them,
/// when one exists within the same lookback; without one the plug-in is taken
/// to have started with the session, at zero.
///
/// The battery share is left unknown when a reading that carries it follows
/// one that does not, inside the same Rivian session, because how much of the
/// rise went to the battery then cannot be told.
///
/// Returns `None` without readings, or when the readings stop more than
/// [`COVERAGE_GAP`] before `ended_at`.
pub fn breakdown_increase(
    baseline: Option<BreakdownReading>,
    readings: &[BreakdownReading],
    ended_at: DateTime<Utc>,
) -> Option<SessionEnergy> {
    let last = readings.last()?;
    if last.source_at < ended_at - COVERAGE_GAP {
        return None;
    }
    let mut prev_total = baseline.map_or(0.0, |b| b.total_kwh);
    let mut prev_pack = baseline.map_or(Some(0.0), |b| b.pack_kwh);
    let mut prev_thermal = baseline.map_or(Some(0.0), |b| b.thermal());
    let mut delivered = 0.0;
    let mut pack = Some(0.0);
    let mut thermal = Some(0.0);
    let mut pack_seen = false;
    for reading in readings {
        let reset = reading.total_kwh + RESET_EPSILON_KWH < prev_total;
        delivered += step(prev_total, reading.total_kwh, reset);
        prev_total = reading.total_kwh;
        if reset {
            prev_pack = Some(0.0);
            prev_thermal = Some(0.0);
        }
        if let Some(current) = reading.pack_kwh {
            pack_seen = true;
            pack = match (pack, prev_pack) {
                (Some(sum), Some(previous)) => Some(sum + step(previous, current, false)),
                _ => None,
            };
            prev_pack = Some(current);
        }
        if let Some(current) = reading.thermal() {
            thermal = match (thermal, prev_thermal) {
                (Some(sum), Some(previous)) => Some(sum + step(previous, current, false)),
                _ => None,
            };
            prev_thermal = Some(current);
        }
    }
    let into_battery_kwh = pack.filter(|_| pack_seen).map(round_kwh);
    Some(SessionEnergy {
        delivered_kwh: round_kwh(delivered),
        into_battery_kwh,
        into_thermal_kwh: into_battery_kwh.and(thermal).map(round_kwh),
        source: EnergySource::Parallax,
        observed_at: Some(last.source_at),
    })
}

/// Energy that went neither into the battery nor to heating: what the vehicle
/// itself drew while charging. Unknown without the battery share, and never
/// negative.
pub fn vehicle_kwh(delivered: f64, into_battery: Option<f64>, thermal: Option<f64>) -> Option<f64> {
    let rest = delivered - into_battery? - thermal.unwrap_or(0.0);
    (rest >= -RESET_EPSILON_KWH).then(|| round_kwh(rest.max(0.0)))
}

/// Charge efficiency: the share of delivered energy that went into the
/// battery. Only for Rivian-reported figures; a session with nothing
/// delivered has none, and neither does one whose battery share exceeds what
/// was delivered (beyond rounding), since that pair is inconsistent.
pub fn efficiency_pct(delivered: Option<f64>, into_battery: Option<f64>) -> Option<f64> {
    match (delivered, into_battery) {
        (Some(delivered), Some(battery))
            if delivered > 0.0 && battery <= delivered + RESET_EPSILON_KWH =>
        {
            Some((battery / delivered * 100.0).min(100.0))
        }
        _ => None,
    }
}

/// A first reading at or below this is the start of a plug-in, so counting
/// from zero is safe without an earlier reading.
pub const FRESH_PLUG_IN_KWH: f64 = 1.0;

/// Whether a rise counted from zero, without an earlier reading to start
/// from, is believable. A plug-in that began before the readings (a long
/// plug-in, a collector outage, a stale first frame) would otherwise hand a
/// short top-up the whole running total. With a state-of-charge estimate the
/// rise may exceed it by half or 5 kWh, whichever is more; without one the
/// first reading must look like the start of a plug-in.
pub fn plausible_without_baseline(
    delivered_kwh: f64,
    first_total_kwh: f64,
    estimate_kwh: Option<f64>,
) -> bool {
    match estimate_kwh.filter(|kwh| kwh.is_finite() && *kwh >= 0.0) {
        Some(estimate) => delivered_kwh <= (estimate * 1.5).max(estimate + 5.0),
        None => first_total_kwh <= FRESH_PLUG_IN_KWH,
    }
}

pub fn round_kwh(value: f64) -> f64 {
    (value * 1000.0).round() / 1000.0
}
