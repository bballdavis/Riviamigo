//! What every running import shares: the batch writer, progress reports, the
//! heartbeat, and closing with a rollup refresh.

use sqlx::PgPool;
use uuid::Uuid;

use super::job::failure_message;
use super::rows::{eligible, minute_of, ImportMode, NativeSpan, RowBuilder, Sample};
use super::store::{self, Progress};
use crate::errors::AppError;

/// How often a running job marks itself alive, well inside
/// [`store::STALE_AFTER_MINUTES`].
const HEARTBEAT: std::time::Duration = std::time::Duration::from_secs(60);

/// Keep `import_id` from looking interrupted while the job runs: long steps
/// such as a rollup refresh over years of history report nothing for many
/// minutes. Stops by itself once the row leaves `status`; abort it when the job
/// ends.
pub(crate) fn spawn_heartbeat(
    pool: PgPool,
    import_id: Uuid,
    status: &'static str,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(HEARTBEAT);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        interval.tick().await;
        loop {
            interval.tick().await;
            if let Err(error) = store::heartbeat(&pool, import_id, status).await {
                tracing::warn!(import_id = %import_id, error = %error, "history import heartbeat failed");
            }
        }
    })
}

/// Normalize, filter and write one batch of samples.
pub(crate) struct Writer<'a> {
    pub(crate) pool: &'a PgPool,
    pub(crate) vehicle_id: Uuid,
    pub(crate) import_id: Uuid,
    pub(crate) mode: ImportMode,
    pub(crate) native: NativeSpan,
    pub(crate) progress: Progress,
}

impl Writer<'_> {
    pub(crate) async fn write(&mut self, samples: Vec<Sample>) -> Result<(), AppError> {
        let mut builder = RowBuilder::default();
        for sample in samples {
            if !eligible(self.mode, minute_of(sample.ts), self.native) {
                self.progress.samples_skipped += 1;
                continue;
            }
            *self
                .progress
                .metric_counts
                .entry(sample.metric.to_string())
                .or_default() += 1;
            builder.push(sample);
        }
        let rows = builder.into_rows();
        if rows.is_empty() {
            return Ok(());
        }
        let outcome =
            store::write_rows(self.pool, self.vehicle_id, self.import_id, self.mode, &rows).await?;
        self.progress.rows_written += outcome.written as i64;
        Ok(())
    }

    /// Count samples the odometer guard refused.
    pub(crate) fn refuse(&mut self, refused: u64) {
        self.progress.samples_skipped += refused as i64;
    }

    /// Save progress; `true` when the caller asked to cancel, or the import was
    /// marked interrupted and must stop.
    pub(crate) async fn report(&self) -> Result<bool, AppError> {
        store::report(self.pool, self.import_id, &self.progress).await
    }

    /// Refresh the rollups over everything this import recorded, whatever the
    /// outcome (a re-run that wrote nothing new still refreshes what an
    /// interrupted run left), and close the import.
    pub(crate) async fn close(self, outcome: Result<bool, AppError>) {
        let refresh = match store::recorded_range(self.pool, self.import_id).await {
            Ok((Some(start), Some(end))) => store::refresh_rollups(self.pool, start, end).await,
            Ok(_) => Ok(()),
            Err(error) => Err(error),
        };
        if let Err(error) = &refresh {
            tracing::warn!(import_id = %self.import_id, error = %error, "history import rollup refresh failed; it stays pending");
        }
        let refreshed = refresh.is_ok();
        let result = match (outcome, refresh) {
            (Ok(true), _) => {
                store::finish(self.pool, self.import_id, "cancelled", None, refreshed).await
            }
            (Ok(false), Ok(())) => {
                store::finish(self.pool, self.import_id, "completed", None, refreshed).await
            }
            (Err(error), _) | (Ok(false), Err(error)) => {
                tracing::warn!(import_id = %self.import_id, error = %error, "history import failed");
                store::finish(
                    self.pool,
                    self.import_id,
                    "failed",
                    Some(&failure_message(&error)),
                    refreshed,
                )
                .await
            }
        };
        store::forget_native_first(self.vehicle_id);
        match result {
            Ok(true) => {}
            Ok(false) => {
                tracing::warn!(import_id = %self.import_id, "history import was marked interrupted before it finished")
            }
            Err(error) => {
                tracing::error!(import_id = %self.import_id, error = %error, "history import status could not be saved")
            }
        }
    }
}
