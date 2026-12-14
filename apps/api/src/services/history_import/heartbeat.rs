//! Keep an import, undo or rollup refresh looking alive while one long step
//! runs. The task stops when its guard drops or when the row it renews has
//! moved on.

use std::future::Future;
use std::time::Duration;

use sqlx::PgPool;
use uuid::Uuid;

use super::store;
use crate::errors::AppError;

/// How often a running job marks itself alive, well inside
/// [`store::STALE_AFTER_MINUTES`].
pub(crate) const HEARTBEAT: Duration = Duration::from_secs(60);

/// Owns a background renewal task and aborts it when dropped, so a job that
/// returns early, fails or panics never leaves it running.
#[must_use = "the heartbeat stops as soon as its guard drops"]
pub(crate) struct Heartbeat(tokio::task::JoinHandle<()>);

impl Heartbeat {
    #[cfg(test)]
    fn is_finished(&self) -> bool {
        self.0.is_finished()
    }
}

impl Drop for Heartbeat {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// Call `beat` every `period` (first after one period) until it reports that
/// the row is no longer the caller's (`Ok(false)`) or the guard drops. Errors
/// are logged and retried on the next tick.
pub(crate) fn keep_alive<F, Fut>(label: Uuid, period: Duration, mut beat: F) -> Heartbeat
where
    F: FnMut() -> Fut + Send + 'static,
    Fut: Future<Output = Result<bool, AppError>> + Send,
{
    Heartbeat(tokio::spawn(async move {
        let mut interval = tokio::time::interval(period);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        interval.tick().await;
        loop {
            interval.tick().await;
            match beat().await {
                Ok(true) => {}
                Ok(false) => break,
                Err(error) => {
                    tracing::warn!(import_id = %label, error = %error, "history import heartbeat failed");
                }
            }
        }
    }))
}

/// Keep `import_id` from looking interrupted while it is in `status`: long
/// steps such as a rollup refresh over years of history report nothing for
/// many minutes. Stops once the row leaves `status`. Hold the guard for the
/// whole job.
pub(crate) fn spawn_heartbeat(pool: PgPool, import_id: Uuid, status: &'static str) -> Heartbeat {
    keep_alive(import_id, HEARTBEAT, move || {
        let pool = pool.clone();
        async move { store::heartbeat(&pool, import_id, status).await }
    })
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    use super::*;

    const PERIOD: Duration = Duration::from_secs(60);

    fn counting(alive_for: usize) -> (Arc<AtomicUsize>, Heartbeat) {
        let beats = Arc::new(AtomicUsize::new(0));
        let counter = beats.clone();
        let guard = keep_alive(Uuid::nil(), PERIOD, move || {
            let counter = counter.clone();
            async move { Ok(counter.fetch_add(1, Ordering::SeqCst) + 1 < alive_for) }
        });
        (beats, guard)
    }

    async fn advance(periods: u32) {
        for _ in 0..periods {
            tokio::time::advance(PERIOD).await;
            tokio::task::yield_now().await;
        }
    }

    #[tokio::test(start_paused = true)]
    async fn heartbeat_stops_when_its_guard_drops() {
        let (beats, guard) = counting(usize::MAX);
        advance(3).await;
        let before = beats.load(Ordering::SeqCst);
        assert!(before >= 2, "beat {before} times");
        drop(guard);
        advance(5).await;
        assert_eq!(beats.load(Ordering::SeqCst), before);
    }

    #[tokio::test(start_paused = true)]
    async fn heartbeat_stops_when_the_row_leaves_its_status() {
        let (beats, guard) = counting(2);
        advance(6).await;
        assert_eq!(beats.load(Ordering::SeqCst), 2);
        assert!(guard.is_finished());
    }
}
