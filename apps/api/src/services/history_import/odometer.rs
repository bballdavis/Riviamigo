//! Refuse odometer readings that cannot be right: a value converted with the
//! wrong unit (kilometres read as miles, or the reverse) or a glitch such as a
//! zero.
//!
//! A reading is accepted at once when it is an ordinary step from the last
//! accepted one: no more than 1 mile lower, and no higher than the vehicle
//! could drive in between (100 mph on average plus 50 miles) nor more than
//! 100 miles higher. Anything else is held. Held readings that agree with
//! each other form a run, and a run of three readings is adopted as the new
//! reference, so a long drive across a gap in the history, a source whose
//! first reading was wrong, and a lasting change of level are all accepted
//! once the readings after them agree. A held run is refused as soon as a
//! later reading is an ordinary step from the last accepted one again. That
//! is what catches a single wrong-unit reading, even after a gap long enough
//! that the vehicle could have driven the difference.

use chrono::{DateTime, Utc};

use super::normalize::Value;
use super::rows::Sample;

const ODOMETER: &str = "odometer_miles";
/// A reading lower than the one before it by more than this is a decrease.
const DECREASE_TOLERANCE_MI: f64 = 1.0;
/// A rise needing more than this average speed, plus [`RISE_SLACK_MI`], is
/// impossible.
const MAX_AVERAGE_MPH: f64 = 100.0;
const RISE_SLACK_MI: f64 = 50.0;
/// A possible rise larger than this is held until later readings agree.
const HOLD_ABOVE_MI: f64 = 100.0;
/// Agreeing held readings needed to adopt a run.
const CONFIRMING_READINGS: usize = 3;
/// Held runs kept at once; the oldest is refused beyond this.
const MAX_RUNS: usize = 4;

#[derive(Debug, Clone, Copy)]
struct Reading {
    ts: DateTime<Utc>,
    miles: f64,
}

/// Whether the vehicle could get from `from` to `to`.
fn possible(from: Reading, to: Reading) -> bool {
    let hours = (to.ts - from.ts).num_seconds().max(0) as f64 / 3_600.0;
    to.miles >= from.miles - DECREASE_TOLERANCE_MI
        && to.miles - from.miles <= RISE_SLACK_MI + MAX_AVERAGE_MPH * hours
}

/// A possible step that is not a large jump.
fn ordinary(from: Reading, to: Reading) -> bool {
    possible(from, to) && to.miles - from.miles <= HOLD_ABOVE_MI
}

type Run = Vec<(Reading, Sample)>;

/// Feed it one source's samples in time order, then call [`Self::finish`].
/// Other metrics pass straight through; odometer samples come out once they
/// are confirmed, which can be in a later call than the one that read them.
#[derive(Debug, Default)]
pub struct OdometerGuard {
    anchor: Option<Reading>,
    runs: Vec<Run>,
    released: Vec<Sample>,
    refused: u64,
}

impl OdometerGuard {
    /// Pass other metrics, hold or release odometer samples. Returns the
    /// samples to write, in time order, and how many were refused.
    pub fn filter(&mut self, samples: Vec<Sample>) -> (Vec<Sample>, u64) {
        let mut kept = Vec::with_capacity(samples.len());
        for sample in samples {
            match (sample.metric, &sample.value) {
                (ODOMETER, &Value::Number(miles)) => self.admit(
                    Reading {
                        ts: sample.ts,
                        miles,
                    },
                    sample,
                ),
                _ => kept.push(sample),
            }
        }
        self.drain(kept)
    }

    /// The source has no more readings. A held run is still written when it
    /// has the most readings and either nothing was accepted yet or the last
    /// accepted reading allows it and a second reading agrees with it; the
    /// rest is refused.
    pub fn finish(&mut self) -> (Vec<Sample>, u64) {
        let anchor = self.anchor;
        let best = self
            .runs
            .iter()
            .enumerate()
            .filter(|(_, run)| match anchor {
                None => true,
                Some(anchor) => run.len() >= 2 && possible(anchor, run[0].0),
            })
            .max_by_key(|(index, run)| (run.len(), *index))
            .map(|(index, _)| index);
        if let Some(index) = best {
            self.adopt(index);
        }
        self.refuse_runs();
        self.drain(Vec::new())
    }

    fn admit(&mut self, reading: Reading, sample: Sample) {
        if let Some(anchor) = self.anchor {
            if ordinary(anchor, reading) {
                // Back in line with accepted history: whatever was held was
                // an outlier.
                self.refuse_runs();
                self.accept(reading, sample);
                return;
            }
        }
        let index = match self
            .runs
            .iter()
            .rposition(|run| run.last().is_some_and(|(last, _)| possible(*last, reading)))
        {
            Some(index) => {
                self.runs[index].push((reading, sample));
                index
            }
            None => {
                self.runs.push(vec![(reading, sample)]);
                if self.runs.len() > MAX_RUNS {
                    self.refused += self.runs.remove(0).len() as u64;
                }
                self.runs.len() - 1
            }
        };
        if self.runs[index].len() >= CONFIRMING_READINGS {
            self.adopt(index);
            self.refuse_runs();
        }
    }

    fn accept(&mut self, reading: Reading, sample: Sample) {
        // Noise just below the reference does not lower it.
        self.anchor = Some(match self.anchor {
            Some(anchor) if reading.ts < anchor.ts => anchor,
            Some(anchor) => Reading {
                ts: reading.ts,
                miles: anchor.miles.max(reading.miles),
            },
            None => reading,
        });
        self.released.push(sample);
    }

    /// Write a held run and make its last reading the reference.
    fn adopt(&mut self, index: usize) {
        let run = self.runs.remove(index);
        if let Some((last, _)) = run.last() {
            self.anchor = Some(*last);
        }
        self.released
            .extend(run.into_iter().map(|(_, sample)| sample));
    }

    fn refuse_runs(&mut self) {
        self.refused += self.runs.drain(..).map(|run| run.len() as u64).sum::<u64>();
    }

    fn drain(&mut self, mut kept: Vec<Sample>) -> (Vec<Sample>, u64) {
        kept.append(&mut self.released);
        kept.sort_by_key(|sample| sample.ts);
        (kept, std::mem::take(&mut self.refused))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{Duration, TimeZone};

    fn start() -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2025, 3, 1, 0, 0, 0).unwrap()
    }

    fn odometer(minutes: i64, miles: f64) -> Sample {
        Sample {
            ts: start() + Duration::minutes(minutes),
            metric: ODOMETER,
            value: Value::Number(miles),
        }
    }

    /// Run the guard over `samples` in chunks of `chunk`, then finish.
    fn run(samples: Vec<Sample>, chunk: usize) -> (Vec<f64>, u64) {
        let mut guard = OdometerGuard::default();
        let mut kept = Vec::new();
        let mut refused = 0;
        for part in samples.chunks(chunk) {
            let (samples, count) = guard.filter(part.to_vec());
            kept.extend(samples);
            refused += count;
        }
        let (samples, count) = guard.finish();
        kept.extend(samples);
        refused += count;
        let miles = kept
            .iter()
            .filter(|sample| sample.metric == ODOMETER)
            .map(|sample| match sample.value {
                Value::Number(miles) => miles,
                _ => unreachable!(),
            })
            .collect();
        (miles, refused)
    }

    const DAY: i64 = 24 * 60;

    /// Three agreeing readings that become the reference, then `rest`.
    fn settled(rest: Vec<Sample>) -> Vec<Sample> {
        let mut samples = vec![
            odometer(-30, 9_998.0),
            odometer(-20, 9_999.0),
            odometer(-10, 10_000.0),
        ];
        samples.extend(rest);
        samples
    }

    #[test]
    fn a_wrong_unit_reading_after_a_gap_is_refused() {
        for chunk in [1, 2, 100] {
            let (miles, refused) = run(
                settled(vec![
                    // Three days later, kilometres read as miles: possible
                    // at 100 mph over 72 hours, but the next reading
                    // contradicts it.
                    odometer(3 * DAY, 16_100.0),
                    odometer(3 * DAY + 10, 10_010.0),
                    odometer(3 * DAY + 20, 10_012.0),
                ]),
                chunk,
            );
            assert_eq!(refused, 1, "chunk {chunk}");
            assert_eq!(miles, vec![9_998.0, 9_999.0, 10_000.0, 10_010.0, 10_012.0]);
        }
    }

    #[test]
    fn a_first_reading_glitch_does_not_become_the_reference() {
        let (miles, refused) = run(
            vec![
                odometer(0, 0.0),
                odometer(10, 10_000.0),
                odometer(20, 10_001.0),
                odometer(30, 10_002.0),
                odometer(40, 10_003.0),
            ],
            2,
        );
        assert_eq!(refused, 1);
        assert_eq!(miles, vec![10_000.0, 10_001.0, 10_002.0, 10_003.0]);
    }

    #[test]
    fn a_long_drive_across_a_gap_is_kept() {
        let (miles, refused) = run(
            settled(vec![
                // 600 miles in 8 hours with no readings in between.
                odometer(8 * 60, 10_600.0),
                odometer(8 * 60 + 10, 10_605.0),
                odometer(8 * 60 + 20, 10_610.0),
                odometer(8 * 60 + 30, 10_611.0),
            ]),
            1,
        );
        assert_eq!(refused, 0);
        assert_eq!(miles[3..], [10_600.0, 10_605.0, 10_610.0, 10_611.0]);
        // Confirmed by a single reading when the source ends there.
        let (miles, refused) = run(
            settled(vec![
                odometer(8 * 60, 10_600.0),
                odometer(8 * 60 + 10, 10_605.0),
            ]),
            1,
        );
        assert_eq!((miles.len(), refused), (5, 0));
        // A lone jump at the very end is not confirmed.
        let (miles, refused) = run(settled(vec![odometer(8 * 60, 10_600.0)]), 1);
        assert_eq!((miles.len(), refused), (3, 1));
    }

    #[test]
    fn a_lasting_change_of_level_is_adopted() {
        let (miles, refused) = run(
            settled(vec![
                // From here on the source reports a different level, within
                // an hour: impossible as a drive, but every later reading
                // agrees with it.
                odometer(120, 16_100.0),
                odometer(180, 16_101.0),
                odometer(240, 16_102.0),
                odometer(300, 16_103.0),
            ]),
            3,
        );
        assert_eq!(refused, 0);
        assert_eq!(miles[3..], [16_100.0, 16_101.0, 16_102.0, 16_103.0]);
    }

    #[test]
    fn decreases_and_impossible_rises_are_refused() {
        let (miles, refused) = run(
            vec![
                odometer(0, 10_000.0),
                odometer(10, 16_094.0),
                odometer(60, 6_214.0),
                // Rounding noise and a plausible drive are kept.
                odometer(120, 9_999.5),
                odometer(240, 10_090.0),
            ],
            2,
        );
        assert_eq!(refused, 2);
        assert_eq!(miles, vec![10_000.0, 9_999.5, 10_090.0]);
    }

    #[test]
    fn other_metrics_pass_and_output_stays_in_time_order() {
        let mut guard = OdometerGuard::default();
        let battery = Sample {
            ts: start() + Duration::minutes(5),
            metric: "battery_level",
            value: Value::Number(70.0),
        };
        let (kept, _) = guard.filter(vec![odometer(0, 10.0), battery.clone()]);
        assert_eq!(kept, vec![battery]);
        let (kept, refused) = guard.finish();
        assert_eq!((kept, refused), (vec![odometer(0, 10.0)], 0));
    }
}
