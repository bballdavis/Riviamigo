//! Import a `riviamigo.history.v1` file: scan it once for the preview, then
//! write it slice by slice through the shared writer.

use std::collections::BTreeMap;

use chrono::{DateTime, Duration, NaiveDate, Utc};
use serde::Serialize;
use sqlx::PgPool;

use super::catalog::MetricDef;
use super::file_format::{self, FileFormat, LineError};
use super::heartbeat::spawn_heartbeat;
use super::rows::{
    drop_repeats, eligible, minute_of, ImportMode, NativeSpan, OdometerGuard, Sample,
};
use super::store::{HistoryImport, Progress};
use super::writer::Writer;
use crate::errors::AppError;

/// A file import's parse summary, returned with the preview and the start.
#[derive(Debug, Clone, Serialize)]
pub struct FileSummary {
    pub read: usize,
    pub accepted: usize,
    pub rejected: usize,
    pub ignored: usize,
    pub errors: Vec<LineError>,
    pub first_ts: Option<DateTime<Utc>>,
    pub last_ts: Option<DateTime<Utc>>,
    /// Accepted samples that `mode` would skip because collected telemetry
    /// already covers their time.
    pub outside_mode: usize,
    pub metric_counts: BTreeMap<&'static str, usize>,
}

/// Samples per insert batch of a file import.
const FILE_SAMPLES_PER_BATCH: usize = 50_000;
/// About this many samples are held in memory at once while a file imports.
const FILE_SAMPLES_PER_PASS: usize = 500_000;

/// A checked import file: its summary, and the time slices it is written in.
/// The samples themselves are not kept; each slice is read from the file
/// again when it is written, so memory holds the file plus one slice.
#[derive(Debug)]
pub struct FileScan {
    pub summary: FileSummary,
    /// `[start, end)` slices of whole UTC days, oldest first, each with about
    /// [`FILE_SAMPLES_PER_PASS`] samples (one day can hold more).
    passes: Vec<(DateTime<Utc>, DateTime<Utc>, usize)>,
}

/// Read a file once without keeping its samples: count what it holds and plan
/// the slices it is written in.
pub fn scan_file(
    format: FileFormat,
    body: &[u8],
    selected: &[&'static MetricDef],
    mode: ImportMode,
    native: NativeSpan,
) -> Result<FileScan, String> {
    let mut metric_counts: BTreeMap<&'static str, usize> = BTreeMap::new();
    let mut outside_mode = 0;
    let mut accepted = 0;
    let mut first_ts: Option<DateTime<Utc>> = None;
    let mut last_ts: Option<DateTime<Utc>> = None;
    let mut days: BTreeMap<NaiveDate, usize> = BTreeMap::new();
    let stats = file_format::parse_each(format, body, selected, &mut |sample| {
        accepted += 1;
        *metric_counts.entry(sample.metric).or_default() += 1;
        if !eligible(mode, minute_of(sample.ts), native) {
            outside_mode += 1;
        }
        first_ts = Some(first_ts.map_or(sample.ts, |first| first.min(sample.ts)));
        last_ts = Some(last_ts.map_or(sample.ts, |last| last.max(sample.ts)));
        *days.entry(sample.ts.date_naive()).or_default() += 1;
    })?;
    let mut passes = Vec::new();
    let mut current: Option<(NaiveDate, usize)> = None;
    let day_start = |day: NaiveDate| day.and_hms_opt(0, 0, 0).unwrap().and_utc();
    let last_day = days.keys().next_back().copied();
    for (day, count) in days {
        let (start, held) = current.get_or_insert((day, 0));
        *held += count;
        if *held >= FILE_SAMPLES_PER_PASS {
            passes.push((day_start(*start), day_start(day) + Duration::days(1), *held));
            current = None;
        }
    }
    if let (Some((start, held)), Some(last_day)) = (current, last_day) {
        passes.push((
            day_start(start),
            day_start(last_day) + Duration::days(1),
            held,
        ));
    }
    Ok(FileScan {
        summary: FileSummary {
            read: stats.read,
            accepted,
            rejected: stats.rejected,
            ignored: stats.ignored,
            errors: stats.errors,
            first_ts,
            last_ts,
            outside_mode,
            metric_counts,
        },
        passes,
    })
}

/// A file import ready to run: the raw file, kept until the job ends.
pub struct FileImport<B> {
    pub format: FileFormat,
    pub body: B,
    pub selected: Vec<&'static MetricDef>,
    pub scan: FileScan,
}

/// Write a scanned file slice by slice, in time order, reporting progress
/// between insert batches.
pub async fn run_file<B>(
    pool: PgPool,
    import: HistoryImport,
    mode: ImportMode,
    native: NativeSpan,
    file: FileImport<B>,
) where
    B: AsRef<[u8]> + Clone + Send + Sync + 'static,
{
    let _heartbeat = spawn_heartbeat(pool.clone(), import.id, "running");
    let summary = &file.scan.summary;
    let mut writer = Writer {
        pool: &pool,
        vehicle_id: import.vehicle_id,
        import_id: import.id,
        mode,
        native,
        progress: Progress {
            phase: "Writing file history".into(),
            samples_read: (summary.accepted + summary.rejected) as i64,
            samples_skipped: summary.rejected as i64,
            total: file
                .scan
                .passes
                .iter()
                .map(|(_, _, count)| count.div_ceil(FILE_SAMPLES_PER_BATCH).max(1))
                .sum::<usize>() as i32,
            ..Progress::default()
        },
    };
    let outcome = write_file(&mut writer, &file).await;
    writer.close(outcome).await;
    tracing::info!(import_id = %import.id, vehicle_id = %import.vehicle_id, "history file import finished");
}

async fn write_file<B>(writer: &mut Writer<'_>, file: &FileImport<B>) -> Result<bool, AppError>
where
    B: AsRef<[u8]> + Clone + Send + Sync + 'static,
{
    let mut odometer = OdometerGuard::default();
    for &(start, end, _) in &file.scan.passes {
        let body = file.body.clone();
        let selected = file.selected.clone();
        let format = file.format;
        let mut samples = tokio::task::spawn_blocking(move || {
            let mut samples = Vec::new();
            file_format::parse_each(format, body.as_ref(), &selected, &mut |sample| {
                if sample.ts >= start && sample.ts < end {
                    samples.push(sample);
                }
            })
            .map(|_| samples)
        })
        .await
        .map_err(|error| AppError::Internal(error.into()))?
        .map_err(AppError::Validation)?;
        samples.sort_by_key(|sample| sample.ts);
        let (samples, refused) = odometer.filter(samples);
        writer.refuse(refused);
        let mut samples = drop_repeats(samples).into_iter().peekable();
        while samples.peek().is_some() {
            let batch: Vec<Sample> = samples.by_ref().take(FILE_SAMPLES_PER_BATCH).collect();
            writer.write(batch).await?;
            writer.progress.done += 1;
            if writer.report().await? {
                return Ok(true);
            }
        }
    }
    // Odometer readings still held for confirmation.
    let (samples, refused) = odometer.finish();
    writer.refuse(refused);
    writer.write(samples).await?;
    writer.report().await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(text: &str) -> DateTime<Utc> {
        text.parse().unwrap()
    }

    #[test]
    fn a_file_is_written_in_day_aligned_passes() {
        let all: Vec<_> = crate::services::history_import::catalog::METRICS
            .iter()
            .collect();
        let csv = "timestamp,metric,value\n\
                   2024-01-01T10:00:00Z,battery_level,80\n\
                   2024-01-03T10:00:00Z,battery_level,79\n\
                   2024-01-03T23:59:00Z,battery_level,78\n\
                   2024-01-02T10:00:00Z,battery_level,81\n";
        let native = NativeSpan {
            first: Some(at("2024-01-03T00:00:00Z")),
            last: None,
        };
        let scan = scan_file(
            FileFormat::Csv,
            csv.as_bytes(),
            &all,
            ImportMode::BeforeNative,
            native,
        )
        .unwrap();
        assert_eq!(scan.summary.accepted, 4);
        assert_eq!(scan.summary.outside_mode, 2);
        assert_eq!(scan.summary.first_ts, Some(at("2024-01-01T10:00:00Z")));
        assert_eq!(
            scan.passes,
            vec![(at("2024-01-01T00:00:00Z"), at("2024-01-04T00:00:00Z"), 4)]
        );
    }
}
