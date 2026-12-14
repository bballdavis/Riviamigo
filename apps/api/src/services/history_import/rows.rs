//! Group normalized samples into the wide telemetry rows an import writes.
//!
//! Rows are keyed by the whole minute of their samples, and within a minute
//! the last sample of each metric wins. Whole-minute keys are deterministic,
//! which is what lets the same import run again without adding rows.

use std::collections::{BTreeMap, HashMap};

use chrono::{DateTime, DurationRound, TimeDelta, Utc};

use super::normalize::Value;

/// One normalized reading of one metric.
#[derive(Debug, Clone, PartialEq)]
pub struct Sample {
    pub ts: DateTime<Utc>,
    pub metric: &'static str,
    pub value: Value,
}

/// The values of one minute, by metric id.
pub type Row = BTreeMap<&'static str, Value>;

pub fn minute_of(ts: DateTime<Utc>) -> DateTime<Utc> {
    ts.duration_trunc(TimeDelta::minutes(1)).unwrap_or(ts)
}

/// Collects samples into minute rows. Samples may arrive in any order.
#[derive(Debug, Default)]
pub struct RowBuilder {
    rows: BTreeMap<DateTime<Utc>, Row>,
    /// Timestamp of the sample currently held per (minute, metric), so the
    /// last sample in a minute wins even when samples arrive out of order.
    held: HashMap<(DateTime<Utc>, &'static str), DateTime<Utc>>,
}

impl RowBuilder {
    pub fn push(&mut self, sample: Sample) {
        let minute = minute_of(sample.ts);
        let key = (minute, sample.metric);
        if let Some(held) = self.held.get(&key) {
            if *held > sample.ts {
                return;
            }
        }
        self.held.insert(key, sample.ts);
        self.rows
            .entry(minute)
            .or_default()
            .insert(sample.metric, sample.value);
    }

    pub fn len(&self) -> usize {
        self.rows.len()
    }

    pub fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }

    pub fn into_rows(self) -> Vec<(DateTime<Utc>, Row)> {
        self.rows.into_iter().collect()
    }
}

/// Drop consecutive repeats of the same value per metric. `samples` must be
/// sorted by time. The first sample of each run is kept, and so is the last
/// sample of the whole series, so a chart still reaches the end of the
/// period the source covered.
pub fn drop_repeats(samples: Vec<Sample>) -> Vec<Sample> {
    let mut last_index: HashMap<&'static str, usize> = HashMap::new();
    for (index, sample) in samples.iter().enumerate() {
        last_index.insert(sample.metric, index);
    }
    let mut previous: HashMap<&'static str, Value> = HashMap::new();
    let mut kept = Vec::with_capacity(samples.len());
    for (index, sample) in samples.into_iter().enumerate() {
        let repeat = previous.get(sample.metric) == Some(&sample.value);
        let is_last = last_index.get(sample.metric) == Some(&index);
        if !repeat || is_last {
            previous.insert(sample.metric, sample.value.clone());
            kept.push(sample);
        }
    }
    kept
}

/// Which samples an import may write, decided against native history.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImportMode {
    /// Only history from before the vehicle's first collected telemetry.
    BeforeNative,
    /// Also gaps in collected telemetry of more than 30 minutes either side.
    FillGaps,
}

impl ImportMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::BeforeNative => "before_native",
            Self::FillGaps => "fill_gaps",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "before_native" => Some(Self::BeforeNative),
            "fill_gaps" => Some(Self::FillGaps),
            _ => None,
        }
    }
}

/// Minutes of collected telemetry either side of an imported row that make it
/// overlap, in `fill_gaps` mode.
pub const NATIVE_GUARD_MINUTES: i64 = 30;

/// The vehicle's collected telemetry span when an import starts.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct NativeSpan {
    pub first: Option<DateTime<Utc>>,
    pub last: Option<DateTime<Utc>>,
}

/// Whether a row's minute may be written before the database check. In
/// `before_native` mode everything at or after the first collected row is
/// out. `fill_gaps` stops at the latest collected row, so an import never
/// writes past what Riviamigo collected and never reads as the newest
/// telemetry; the overlap check inside native history is left to the insert.
pub fn eligible(mode: ImportMode, minute: DateTime<Utc>, native: NativeSpan) -> bool {
    match mode {
        ImportMode::BeforeNative => native.first.is_none_or(|first| minute < minute_of(first)),
        ImportMode::FillGaps => native.last.is_none_or(|last| minute <= last),
    }
}

/// An odometer reading lower than the last accepted one by more than this is
/// refused.
const ODOMETER_DECREASE_TOLERANCE_MI: f64 = 1.0;
/// A rise is refused when it needs more than this average speed over the time
/// since the last accepted reading, plus [`ODOMETER_RISE_SLACK_MI`].
const ODOMETER_MAX_AVERAGE_MPH: f64 = 100.0;
const ODOMETER_RISE_SLACK_MI: f64 = 50.0;

/// Refuses odometer readings that go backwards or rise faster than a vehicle
/// can drive. A reading converted with the wrong unit (kilometres read as
/// miles, or the reverse) fails one of the two against the readings around
/// it, so it is counted as rejected instead of drawn as a spike. Feed it one
/// source's samples in time order; the last accepted reading carries over
/// between calls.
#[derive(Debug, Default)]
pub struct OdometerGuard {
    last: Option<(DateTime<Utc>, f64)>,
}

impl OdometerGuard {
    pub fn admit(&mut self, ts: DateTime<Utc>, miles: f64) -> bool {
        if let Some((last_ts, last_miles)) = self.last {
            if miles < last_miles - ODOMETER_DECREASE_TOLERANCE_MI {
                return false;
            }
            let hours = (ts - last_ts).num_seconds().max(0) as f64 / 3_600.0;
            if miles - last_miles > ODOMETER_RISE_SLACK_MI + ODOMETER_MAX_AVERAGE_MPH * hours {
                return false;
            }
            if ts >= last_ts {
                self.last = Some((ts, miles.max(last_miles)));
            }
        } else {
            self.last = Some((ts, miles));
        }
        true
    }

    /// Drop refused odometer samples; other metrics pass. Returns the kept
    /// samples and how many were refused.
    pub fn filter(&mut self, samples: Vec<Sample>) -> (Vec<Sample>, u64) {
        let mut refused = 0;
        let kept = samples
            .into_iter()
            .filter(|sample| match (&sample.metric, &sample.value) {
                (&"odometer_miles", Value::Number(miles)) => {
                    let admitted = self.admit(sample.ts, *miles);
                    if !admitted {
                        refused += 1;
                    }
                    admitted
                }
                _ => true,
            })
            .collect();
        (kept, refused)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn at(h: u32, m: u32, s: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2025, 3, 1, h, m, s).unwrap()
    }

    fn sample(ts: DateTime<Utc>, metric: &'static str, value: f64) -> Sample {
        Sample {
            ts,
            metric,
            value: Value::Number(value),
        }
    }

    #[test]
    fn groups_by_minute_and_keeps_the_last_sample() {
        let mut builder = RowBuilder::default();
        builder.push(sample(at(10, 0, 50), "battery_level", 81.0));
        builder.push(sample(at(10, 0, 5), "battery_level", 80.0));
        builder.push(sample(at(10, 0, 30), "odometer_miles", 1200.0));
        builder.push(sample(at(10, 1, 0), "battery_level", 82.0));
        let rows = builder.into_rows();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].0, at(10, 0, 0));
        assert_eq!(rows[0].1["battery_level"], Value::Number(81.0));
        assert_eq!(rows[0].1["odometer_miles"], Value::Number(1200.0));
        assert_eq!(rows[1].1["battery_level"], Value::Number(82.0));
    }

    #[test]
    fn drops_repeats_but_keeps_changes_and_the_final_sample() {
        let kept = drop_repeats(vec![
            sample(at(1, 0, 0), "battery_level", 80.0),
            sample(at(2, 0, 0), "battery_level", 80.0),
            sample(at(3, 0, 0), "odometer_miles", 10.0),
            sample(at(4, 0, 0), "battery_level", 79.0),
            sample(at(5, 0, 0), "battery_level", 79.0),
            sample(at(6, 0, 0), "battery_level", 79.0),
        ]);
        let times: Vec<_> = kept.iter().map(|s| (s.ts, s.metric)).collect();
        assert_eq!(
            times,
            vec![
                (at(1, 0, 0), "battery_level"),
                (at(3, 0, 0), "odometer_miles"),
                (at(4, 0, 0), "battery_level"),
                (at(6, 0, 0), "battery_level"),
            ]
        );
    }

    #[test]
    fn before_native_stops_at_the_first_collected_minute() {
        let native = NativeSpan {
            first: Some(at(12, 0, 30)),
            last: Some(at(15, 0, 0)),
        };
        assert!(eligible(ImportMode::BeforeNative, at(11, 59, 0), native));
        assert!(!eligible(ImportMode::BeforeNative, at(12, 0, 0), native));
        assert!(eligible(
            ImportMode::BeforeNative,
            at(12, 0, 0),
            NativeSpan::default()
        ));
        assert!(eligible(ImportMode::FillGaps, at(13, 0, 0), native));
    }

    #[test]
    fn fill_gaps_stops_at_the_latest_collected_row() {
        let native = NativeSpan {
            first: Some(at(1, 0, 0)),
            last: Some(at(15, 0, 0)),
        };
        assert!(eligible(ImportMode::FillGaps, at(15, 0, 0), native));
        assert!(!eligible(ImportMode::FillGaps, at(15, 1, 0), native));
        assert!(eligible(
            ImportMode::FillGaps,
            at(23, 0, 0),
            NativeSpan::default()
        ));
    }

    #[test]
    fn odometer_guard_refuses_decreases_and_impossible_rises() {
        let mut guard = OdometerGuard::default();
        let (kept, refused) = guard.filter(vec![
            sample(at(1, 0, 0), "odometer_miles", 10_000.0),
            // Kilometres read as miles after a unit change: an impossible rise.
            sample(at(1, 10, 0), "odometer_miles", 16_094.0),
            sample(at(1, 20, 0), "battery_level", 70.0),
            // Miles read as kilometres: a decrease.
            sample(at(2, 0, 0), "odometer_miles", 6_214.0),
            // Rounding noise and a plausible drive are kept.
            sample(at(3, 0, 0), "odometer_miles", 9_999.5),
            sample(at(5, 0, 0), "odometer_miles", 10_150.0),
        ]);
        assert_eq!(refused, 2);
        let miles: Vec<_> = kept
            .iter()
            .filter(|s| s.metric == "odometer_miles")
            .map(|s| s.value.clone())
            .collect();
        assert_eq!(
            miles,
            vec![
                Value::Number(10_000.0),
                Value::Number(9_999.5),
                Value::Number(10_150.0)
            ]
        );
        // The guard carries over to the next chunk.
        let (_, refused) = guard.filter(vec![sample(at(6, 0, 0), "odometer_miles", 9_000.0)]);
        assert_eq!(refused, 1);
    }
}
