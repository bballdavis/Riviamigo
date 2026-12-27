//! States the vehicle reports only when they change: cold limits, a connected
//! trailer, and who is driving.
//!
//! Each change is one row in `timeseries.vehicle_drive_state_changes`, dated
//! by the vehicle. A value holds until the next row for the same signal and
//! source, so what was true during a trip can be read back at any time. A row
//! without a value marks where the feed went down and the old one stopped
//! being certain.

use std::collections::HashMap;

use chrono::{DateTime, Duration, Utc};
use sqlx::PgPool;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Signal {
    AccelLimitedCold,
    RegenLimitedCold,
    PowerLimitedCold,
    Trailer,
    Driver,
}

impl Signal {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::AccelLimitedCold => "accel_limited_cold",
            Self::RegenLimitedCold => "regen_limited_cold",
            Self::PowerLimitedCold => "power_limited_cold",
            Self::Trailer => "trailer",
            Self::Driver => "driver",
        }
    }

    fn parse(value: &str) -> Option<Self> {
        [
            Self::AccelLimitedCold,
            Self::RegenLimitedCold,
            Self::PowerLimitedCold,
            Self::Trailer,
            Self::Driver,
        ]
        .into_iter()
        .find(|signal| signal.as_str() == value)
    }
}

/// The feed that reported a state. Kept apart in storage: one feed may never
/// report a signal the other does, and its silence is not a "no".
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    Parallax,
    VehicleState,
}

impl Source {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Parallax => "parallax",
            Self::VehicleState => "vehicle_state",
        }
    }
}

/// A value the vehicle reports again after this long is stored again, so the
/// feed that still speaks counts over one that has gone quiet.
const REPEAT_AFTER: Duration = Duration::minutes(10);

#[derive(Debug, Clone)]
struct Held {
    at: DateTime<Utc>,
    /// None once the feed has been down.
    value: Option<String>,
}

/// Writes one vehicle's changes from one feed, skipping values that only
/// repeat the one already stored.
#[derive(Debug)]
pub struct StateRecorder {
    source: Source,
    /// Loaded from the database on first use, so a restart neither repeats
    /// the stored value nor forgets that a limit was on.
    held: Option<HashMap<Signal, Held>>,
}

impl StateRecorder {
    pub fn new(source: Source) -> Self {
        Self { source, held: None }
    }

    /// The feed was down from `since`, so nothing it said before is certain
    /// after that. What it has said since stands. A report dated before the
    /// gap settles it again: see [`Self::observe`].
    pub async fn feed_was_down(
        &mut self,
        pool: &PgPool,
        vehicle_id: Uuid,
        since: DateTime<Utc>,
    ) -> Result<(), sqlx::Error> {
        self.held = None;
        sqlx::query(
            "INSERT INTO timeseries.vehicle_drive_state_changes
                 (vehicle_id, signal, source, source_at, received_at, value)
             SELECT $1, signal, $2, GREATEST($3, source_at + interval '1 millisecond'), now(), NULL
             FROM (SELECT DISTINCT ON (signal) signal, source_at, value
                   FROM timeseries.vehicle_drive_state_changes
                   WHERE vehicle_id = $1 AND source = $2 AND source_at <= $3
                   ORDER BY signal, source_at DESC) held
             WHERE value IS NOT NULL
             ON CONFLICT (vehicle_id, signal, source, source_at) DO NOTHING",
        )
        .bind(vehicle_id)
        .bind(self.source.as_str())
        .bind(since)
        .execute(pool)
        .await?;
        Ok(())
    }

    /// Record a state that was reported outright. Returns the time from which
    /// something is known that was not before, if anything is.
    ///
    /// A feed that comes back repeats every state with the time it last
    /// changed. If that was before the gap, it held all the way through; if it
    /// was during the gap, what came before it is not known.
    pub async fn observe(
        &mut self,
        pool: &PgPool,
        vehicle_id: Uuid,
        signal: Signal,
        value: &str,
        source_at: DateTime<Utc>,
    ) -> Result<Option<DateTime<Utc>>, sqlx::Error> {
        let source = self.source;
        let gap = self
            .held(pool, vehicle_id)
            .await?
            .get(&signal)
            .filter(|held| held.value.is_none() && source_at <= held.at)
            .map(|held| held.at);
        let mut known_from = None;
        if let Some(gap) = gap {
            // Not for a report older than one already stored: that proves nothing.
            let closed = sqlx::query(
                "DELETE FROM timeseries.vehicle_drive_state_changes
                 WHERE vehicle_id = $1 AND signal = $2 AND source = $3
                   AND source_at >= $4 AND value IS NULL
                   AND $4 >= (SELECT max(source_at) FROM timeseries.vehicle_drive_state_changes
                              WHERE vehicle_id = $1 AND signal = $2 AND source = $3
                                AND value IS NOT NULL)",
            )
            .bind(vehicle_id)
            .bind(signal.as_str())
            .bind(source.as_str())
            .bind(source_at)
            .execute(pool)
            .await?;
            if closed.rows_affected() > 0 {
                known_from = Some(gap);
                self.held = None;
            }
        }
        let held = self.held(pool, vehicle_id).await?;
        if held.get(&signal).is_some_and(|held| {
            source_at < held.at
                || (held.value.as_deref() == Some(value) && source_at - held.at < REPEAT_AFTER)
        }) {
            return Ok(known_from);
        }
        store(pool, vehicle_id, signal, source, Some(value), source_at).await?;
        held.insert(
            signal,
            Held {
                at: source_at,
                value: Some(value.to_owned()),
            },
        );
        Ok(Some(source_at))
    }

    /// Record a flag whose "off" is left off the wire. A frame without it
    /// means "off" only once this feed has shown that it sends the flag;
    /// before that it says nothing, and nothing is stored.
    pub async fn observe_omittable_flag(
        &mut self,
        pool: &PgPool,
        vehicle_id: Uuid,
        signal: Signal,
        on: bool,
        source_at: DateTime<Utc>,
    ) -> Result<Option<DateTime<Utc>>, sqlx::Error> {
        if !on && !self.held(pool, vehicle_id).await?.contains_key(&signal) {
            return Ok(None);
        }
        self.observe(pool, vehicle_id, signal, flag(on), source_at)
            .await
    }

    async fn held(
        &mut self,
        pool: &PgPool,
        vehicle_id: Uuid,
    ) -> Result<&mut HashMap<Signal, Held>, sqlx::Error> {
        let loaded = match self.held.take() {
            Some(held) => held,
            None => sqlx::query_as::<_, (String, DateTime<Utc>, Option<String>)>(
                "SELECT DISTINCT ON (signal) signal, source_at, value
                 FROM timeseries.vehicle_drive_state_changes
                 WHERE vehicle_id = $1 AND source = $2
                 ORDER BY signal, source_at DESC",
            )
            .bind(vehicle_id)
            .bind(self.source.as_str())
            .fetch_all(pool)
            .await?
            .into_iter()
            .filter_map(|(signal, at, value)| Some((Signal::parse(&signal)?, Held { at, value })))
            .collect(),
        };
        Ok(self.held.insert(loaded))
    }
}

async fn store(
    pool: &PgPool,
    vehicle_id: Uuid,
    signal: Signal,
    source: Source,
    value: Option<&str>,
    source_at: DateTime<Utc>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO timeseries.vehicle_drive_state_changes
             (vehicle_id, signal, source, source_at, received_at, value)
         VALUES ($1,$2,$3,$4,now(),$5)
         ON CONFLICT (vehicle_id, signal, source, source_at)
         DO UPDATE SET value = EXCLUDED.value, received_at = EXCLUDED.received_at",
    )
    .bind(vehicle_id)
    .bind(signal.as_str())
    .bind(source.as_str())
    .bind(source_at)
    .bind(value)
    .execute(pool)
    .await?;
    Ok(())
}

pub fn flag(on: bool) -> &'static str {
    if on {
        "true"
    } else {
        "false"
    }
}
