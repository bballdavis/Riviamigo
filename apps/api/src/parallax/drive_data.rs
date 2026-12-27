//! What a drive was like, from Parallax: battery pack temperature, cold
//! limits, a connected trailer, the active driver, and the numbers in the
//! navigation plan. This part decides what is worth storing and stores it;
//! `decode` reads the messages.

use std::collections::BTreeSet;
use std::sync::{Mutex, PoisonError};

use anyhow::Result;
use chrono::{DateTime, Duration, Utc};
use prost::Message as ProstMessage;
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use uuid::Uuid;

use super::SCHEMA_VERSION;
use crate::services::drive_state::{flag, Signal, Source, StateRecorder};
use crate::services::trip_drive_data::PLAN_DISTANCE_JUMP_M;

mod decode;

#[cfg(test)]
pub(super) use decode::HvBatteryState;
pub(super) use decode::{
    decode_battery, decode_drive_mode, decode_plan, decode_trailer, BatteryReading, Plan,
};
use decode::{temperature_gap, ActiveUserProfile, DriveModeState, NoTemperature, PackTemperature};

pub(super) const BATTERY_STATE_TOPIC: &str = "energy.high_voltage.battery_state";
pub(super) const DRIVE_MODE_TOPIC: &str = "dynamics.vehicle.drive_mode";
pub(super) const TRAILER_TOPIC: &str = "body.trailer.state";
pub(super) const ACTIVE_USER_TOPIC: &str = "vehicle.profiles.active_user";
/// Topics with a state that is sent only when it changes.
pub(super) const HELD_STATE_TOPICS: [&str; 4] = [
    BATTERY_STATE_TOPIC,
    DRIVE_MODE_TOPIC,
    TRAILER_TOPIC,
    ACTIVE_USER_TOPIC,
];

/// A stored temperature is repeated only once a reading moves this far...
const TEMPERATURE_STEP_C: f64 = 0.5;
/// ...or this long has passed, so a steady pack still leaves a trace.
const TEMPERATURE_MAX_GAP: Duration = Duration::minutes(5);
/// The plan is recomputed all through a drive; this is often enough, unless
/// the next stop's distance jumps (another destination) or its energy arrives.
const PLAN_MIN_GAP: Duration = Duration::seconds(60);

/// One vehicle's drive data state, kept between frames.
#[derive(Debug)]
pub(super) struct DriveDataMemory {
    states: StateRecorder,
    temperature: Option<(DateTime<Utc>, PackTemperature)>,
    plan: Option<(DateTime<Utc>, Plan)>,
    /// Trips that ended since then may have been settled without something
    /// that is known now.
    unsettled_since: Option<DateTime<Utc>>,
}

impl Default for DriveDataMemory {
    fn default() -> Self {
        Self {
            states: StateRecorder::new(Source::Parallax),
            temperature: None,
            plan: None,
            unsettled_since: None,
        }
    }
}

impl DriveDataMemory {
    /// Something dated `at` is known that was not before.
    pub(super) fn learned(&mut self, at: DateTime<Utc>) {
        self.unsettled_since = Some(self.unsettled_since.map_or(at, |since| since.min(at)));
    }

    pub(super) fn take_unsettled(&mut self) -> Option<DateTime<Utc>> {
        self.unsettled_since.take()
    }

    pub(super) async fn store_battery(
        &mut self,
        pool: &PgPool,
        vehicle_id: Uuid,
        reading: &BatteryReading,
        source_at: DateTime<Utc>,
    ) -> Result<()> {
        if let Some(limited) = reading.power_limited_cold {
            let known_from = self
                .states
                .observe(
                    pool,
                    vehicle_id,
                    Signal::PowerLimitedCold,
                    flag(limited),
                    source_at,
                )
                .await?;
            self.learned_from(known_from);
        }
        let Some(temperature) = reading
            .temperature
            .filter(|temperature| self.wants_temperature(source_at, temperature))
        else {
            return Ok(());
        };
        sqlx::query(
            "INSERT INTO timeseries.parallax_battery_samples
                 (vehicle_id, source_at, received_at, cell_temp_avg_c, cell_temp_min_c,
                  cell_temp_max_c, schema_version)
             VALUES ($1,$2,now(),$3,$4,$5,$6) ON CONFLICT DO NOTHING",
        )
        .bind(vehicle_id)
        .bind(source_at)
        .bind(temperature.average_c)
        .bind(temperature.coldest_c)
        .bind(temperature.hottest_c)
        .bind(SCHEMA_VERSION)
        .execute(pool)
        .await?;
        self.temperature = Some((source_at, temperature));
        self.learned(source_at);
        Ok(())
    }

    fn learned_from(&mut self, at: Option<DateTime<Utc>>) {
        if let Some(at) = at {
            self.learned(at);
        }
    }

    /// The feed was down from `since`: what it held is no longer certain.
    pub(super) async fn feed_was_down(
        &mut self,
        pool: &PgPool,
        vehicle_id: Uuid,
        since: DateTime<Utc>,
    ) -> Result<(), sqlx::Error> {
        self.states.feed_was_down(pool, vehicle_id, since).await?;
        self.learned(since);
        Ok(())
    }

    fn wants_temperature(&self, source_at: DateTime<Utc>, now: &PackTemperature) -> bool {
        let Some((at, stored)) = &self.temperature else {
            return true;
        };
        let moved = |now: f64, stored: f64| (now - stored).abs() >= TEMPERATURE_STEP_C;
        source_at > *at
            && (source_at - *at >= TEMPERATURE_MAX_GAP
                || moved(now.average_c, stored.average_c)
                || moved(now.coldest_c, stored.coldest_c)
                || moved(now.hottest_c, stored.hottest_c))
    }

    /// The cold limits in a drive mode frame.
    pub(super) async fn store_cold_limits(
        &mut self,
        pool: &PgPool,
        vehicle_id: Uuid,
        payload: &[u8],
        source_at: DateTime<Utc>,
    ) -> Result<()> {
        let state = DriveModeState::decode(payload)?;
        for (signal, on) in [
            (Signal::AccelLimitedCold, state.limited_accel_cold),
            (Signal::RegenLimitedCold, state.limited_regen_cold),
        ] {
            let known_from = self
                .states
                .observe_omittable_flag(pool, vehicle_id, signal, on, source_at)
                .await?;
            self.learned_from(known_from);
        }
        Ok(())
    }

    pub(super) async fn store_trailer(
        &mut self,
        pool: &PgPool,
        vehicle_id: Uuid,
        connected: bool,
        source_at: DateTime<Utc>,
    ) -> Result<()> {
        let known_from = self
            .states
            .observe(
                pool,
                vehicle_id,
                Signal::Trailer,
                flag(connected),
                source_at,
            )
            .await?;
        self.learned_from(known_from);
        Ok(())
    }

    /// Store who is driving. The profile id is hashed with the vehicle's own
    /// id: it only has to be recognised again, never read back.
    pub(super) async fn store_driver(
        &mut self,
        pool: &PgPool,
        vehicle_id: Uuid,
        payload: &[u8],
        source_at: DateTime<Utc>,
    ) -> Result<()> {
        let profile = ActiveUserProfile::decode(payload)?
            .profile_id
            .map(|id| id.trim().to_owned())
            .filter(|id| !id.is_empty());
        let driver = match profile {
            None => String::new(),
            Some(profile_id) => {
                let id: Uuid = sqlx::query_scalar(
                    "INSERT INTO riviamigo.vehicle_drivers (vehicle_id, profile_hash, created_at, last_seen_at)
                     VALUES ($1, $2, now(), $3)
                     ON CONFLICT (vehicle_id, profile_hash) DO UPDATE
                     SET last_seen_at = GREATEST(vehicle_drivers.last_seen_at, EXCLUDED.last_seen_at)
                     RETURNING id",
                )
                .bind(vehicle_id)
                .bind(profile_hash(vehicle_id, &profile_id))
                .bind(source_at)
                .fetch_one(pool)
                .await?;
                id.to_string()
            }
        };
        let known_from = self
            .states
            .observe(pool, vehicle_id, Signal::Driver, &driver, source_at)
            .await?;
        self.learned_from(known_from);
        Ok(())
    }

    pub(super) async fn store_plan(
        &mut self,
        pool: &PgPool,
        vehicle_id: Uuid,
        plan: &Plan,
        source_at: DateTime<Utc>,
    ) -> Result<()> {
        if !self.wants_plan(source_at, plan) {
            return Ok(());
        }
        sqlx::query(
            "INSERT INTO timeseries.parallax_trip_plan_samples
                 (vehicle_id, source_at, received_at, active, start_soc, arrival_soc,
                  energy_kwh, distance_m, duration_s, schema_version)
             VALUES ($1,$2,now(),$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING",
        )
        .bind(vehicle_id)
        .bind(source_at)
        .bind(plan.active)
        .bind(plan.start_soc)
        .bind(plan.arrival_soc)
        .bind(plan.energy_kwh)
        .bind(plan.distance_m)
        .bind(plan.duration_s)
        .bind(SCHEMA_VERSION)
        .execute(pool)
        .await?;
        self.plan = Some((source_at, *plan));
        self.learned(source_at);
        Ok(())
    }

    fn wants_plan(&self, source_at: DateTime<Utc>, plan: &Plan) -> bool {
        let Some((at, stored)) = &self.plan else {
            return true;
        };
        let another_stop = match (plan.distance_m, stored.distance_m) {
            (Some(now), Some(before)) => (now - before).abs() > PLAN_DISTANCE_JUMP_M,
            (now, before) => now.is_some() != before.is_some(),
        };
        let energy_arrived = stored.energy_kwh.is_none() && plan.energy_kwh.is_some();
        source_at > *at
            && plan != stored
            && (plan.active != stored.active
                || another_stop
                || energy_arrived
                || source_at - *at >= PLAN_MIN_GAP)
    }
}

/// Say in the log why a battery frame gave no temperature, once per vehicle
/// and reason while the process runs.
pub(super) fn note_missing_temperature(vehicle_id: Uuid, payload: &[u8]) {
    static NOTED: Mutex<BTreeSet<(Uuid, &str)>> = Mutex::new(BTreeSet::new());
    let Some(gap) = temperature_gap(payload) else {
        return;
    };
    let (reason, readings) = match gap {
        NoTemperature::Missing => ("field missing", None),
        NoTemperature::AllZero => ("all zero", None),
        NoTemperature::Implausible(readings) => ("implausible", Some(readings)),
    };
    let first = NOTED
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .insert((vehicle_id, reason));
    if first {
        tracing::info!(vehicle_id = %vehicle_id, reason, average_hottest_coldest_c = ?readings,
            "battery frame gave no cell temperature");
    }
}

fn profile_hash(vehicle_id: Uuid, profile_id: &str) -> Vec<u8> {
    let mut hash = Sha256::new();
    hash.update(vehicle_id.as_bytes());
    hash.update(profile_id.as_bytes());
    hash.finalize().to_vec()
}

#[cfg(test)]
#[path = "drive_data/tests.rs"]
mod tests;
