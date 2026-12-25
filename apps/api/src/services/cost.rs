//! Cost profile resolution service.
//!
//! Resolution priority is explicit session correction, configured network,
//! upstream Rivian amount/free status, then the normal profile resolution.
//!
//! A profile's session fee is charged once per plug-in ([`plug_in`]): to its
//! first session, at that profile, with energy and a profile cost. Pricing a
//! session therefore prices every session on its plug-in, oldest first, in one
//! transaction.

mod plug_in;

use std::collections::{HashMap, HashSet};

use anyhow::Result;
use chrono::{DateTime, Utc};
use sqlx::{Connection, PgConnection, PgExecutor, PgPool};
use uuid::Uuid;

use crate::{
    db::vehicles::get_vehicle_owner_id,
    models::cost_profile::{
        compute_cost, compute_tou_cost_from_readings, CostProfile, TimedEnergyPoint,
    },
};

#[derive(Debug, Clone, PartialEq)]
pub struct ChargeCostComputation {
    pub cost_profile_id: Option<Uuid>,
    pub cost_method: String,
    pub cost_usd: Option<f64>,
    /// How much of `cost_usd` is the session fee: zero for a profile cost
    /// without one, `None` when the cost did not come from a profile.
    pub session_fee_usd: Option<f64>,
}

#[derive(Debug, sqlx::FromRow)]
struct ChargeSessionCostRow {
    id: Uuid,
    vehicle_id: Uuid,
    geofence_id: Option<Uuid>,
    cost_profile_id: Option<Uuid>,
    started_at: DateTime<Utc>,
    ended_at: Option<DateTime<Utc>>,
    detected_started_at: Option<DateTime<Utc>>,
    duration_minutes: Option<i32>,
    kwh_added: Option<f64>,
    energy_added_wh: Option<f64>,
    energy_used_wh: Option<f64>,
    delivered_energy_kwh: Option<f64>,
    rivian_paid_total: Option<f64>,
    is_rivian_network: Option<bool>,
    is_home: Option<bool>,
    is_free_session: Option<bool>,
    network_cost_mode: Option<String>,
    cost_override_mode: String,
    cost_override_usd: Option<f64>,
    currency_code: Option<String>,
    cost_method: Option<String>,
}

/// The columns of [`ChargeSessionCostRow`], up to the `WHERE`.
macro_rules! charge_session_cost_select {
    () => {
        r#"SELECT cs.id, cs.vehicle_id, cs.geofence_id, cs.cost_profile_id, cs.started_at, cs.ended_at,
                  cs.detected_started_at, cs.duration_minutes, cs.kwh_added, cs.energy_added_wh,
                  cs.energy_used_wh, cs.delivered_energy_kwh, cs.rivian_paid_total,
                  cs.is_rivian_network, cs.is_home, cs.is_free_session,
                  COALESCE(pref.cost_mode, 'automatic') AS network_cost_mode,
                  cs.cost_override_mode, cs.cost_override_usd, cs.currency_code, cs.cost_method
           FROM riviamigo.charge_sessions cs
           LEFT JOIN riviamigo.vehicle_charging_network_preferences pref
             ON pref.vehicle_id = cs.vehicle_id
            AND pref.vendor_normalized = lower(trim(COALESCE(cs.network_vendor, '')))"#
    };
}
use charge_session_cost_select;

/// The currency a session's cost is in. Rivian bills in the charger's local
/// currency, so its billed total keeps the currency Rivian reported; every
/// other cost is in US dollars, as Riviamigo shows it.
pub fn cost_currency(cost_method: &str, rivian_currency: Option<&str>) -> String {
    rivian_currency
        .map(str::trim)
        .filter(|code| cost_method == "rivian_paid_total" && code.len() == 3)
        .filter(|code| code.chars().all(|c| c.is_ascii_alphabetic()))
        .map_or_else(|| String::from("USD"), str::to_ascii_uppercase)
}

/// Inputs for a pure cost computation — no DB required.
/// Used by both `recompute_charge_session_cost` and unit tests.
pub struct CostInputs {
    pub is_rivian_network: Option<bool>,
    pub is_home: Option<bool>,
    pub is_free_session: Option<bool>,
    pub network_cost_mode: Option<String>,
    pub cost_override_mode: String,
    pub cost_override_usd: Option<f64>,
    pub rivian_paid_total: Option<f64>,
    pub energy_added_kwh: Option<f64>,
    pub energy_used_kwh: Option<f64>,
    pub duration_minutes: i32,
    pub started_at: DateTime<Utc>,
    pub ended_at: Option<DateTime<Utc>>,
    /// Per-interval telemetry readings used for accurate TOU attribution.
    /// When non-empty and billing_type is "tou", cost is computed by summing
    /// `kwh × rate` for each actual measured interval rather than
    /// time-weighting the session window. An empty vec falls back to
    /// the time-weighted method (used when telemetry is unavailable).
    pub timed_kwh_readings: Vec<TimedEnergyPoint>,
    /// Whether this session carries its plug-in's session fee.
    pub charges_session_fee: bool,
}

impl CostInputs {
    fn has_energy(&self) -> bool {
        self.energy_added_kwh.is_some_and(|kwh| kwh > 0.0)
            || self.energy_used_kwh.is_some_and(|kwh| kwh > 0.0)
            || self.timed_kwh_readings.iter().any(|r| r.kwh > 0.0)
    }
}

/// Pure computation: given session inputs and an optional cost profile, return
/// the cost method, resolved profile id, and computed cost_usd.
///
/// `rivian_paid_total` is only treated as authoritative when **both**:
///   - `is_rivian_network == Some(true)` (the inference upstream is now
///     strict: only true when the API gives an explicit known vendor name).
///   - `is_home != Some(true)` (defensive belt-and-suspenders: even if a
///     future upstream change misidentifies a home session as a network
///     session, we will never silently overwrite a profile-computed cost
///     with whatever `paidTotal` Rivian's API returns for that row).
///
/// `is_public` is intentionally excluded from this decision: Rivian returns
/// `isPublic=true` for home sessions too (it means "visible to account
/// owner," not "you paid for it").
pub fn apply_cost_inputs(
    inputs: &CostInputs,
    profile: Option<&CostProfile>,
) -> ChargeCostComputation {
    if inputs.cost_override_mode == "free" {
        return ChargeCostComputation {
            cost_profile_id: None,
            cost_method: String::from("user_free"),
            cost_usd: Some(0.0),
            session_fee_usd: None,
        };
    }
    if inputs.cost_override_mode == "manual" {
        return ChargeCostComputation {
            cost_profile_id: None,
            cost_method: String::from("user_manual"),
            cost_usd: inputs.cost_override_usd,
            session_fee_usd: None,
        };
    }
    if inputs.network_cost_mode.as_deref() == Some("free") {
        return ChargeCostComputation {
            cost_profile_id: None,
            cost_method: String::from("network_free"),
            cost_usd: Some(0.0),
            session_fee_usd: None,
        };
    }
    if inputs.is_free_session == Some(true) {
        return ChargeCostComputation {
            cost_profile_id: None,
            cost_method: String::from("rivian_free_session"),
            cost_usd: Some(0.0),
            session_fee_usd: None,
        };
    }
    let is_paid_network_session =
        inputs.is_rivian_network == Some(true) && inputs.is_home != Some(true);
    let authoritative_paid_total = is_paid_network_session
        .then_some(inputs.rivian_paid_total)
        .flatten();

    let without_fee = profile
        .filter(|_| !inputs.charges_session_fee)
        .map(|p| CostProfile {
            session_fee: 0.0,
            ..p.clone()
        });
    let profile = without_fee.as_ref().or(profile);

    let cost_usd = authoritative_paid_total.or_else(|| {
        profile.and_then(|p| {
            // For TOU billing, prefer actual measured readings over time-weighting.
            // Time-weighting spreads energy uniformly across the session window
            // (including idle time before/after charging), which attributes cost
            // to periods when the car wasn't actually drawing power.
            if p.billing_type == "tou" && !inputs.timed_kwh_readings.is_empty() {
                compute_tou_cost_from_readings(p, &inputs.timed_kwh_readings)
            } else {
                compute_cost(
                    p,
                    inputs.energy_added_kwh,
                    inputs.energy_used_kwh,
                    inputs.duration_minutes,
                    inputs.started_at,
                    inputs.ended_at,
                )
            }
        })
    });

    let resolved_profile_id = profile.map(|p| p.id);
    let cost_method = if authoritative_paid_total.is_some() {
        String::from("rivian_paid_total")
    } else if resolved_profile_id.is_some() && cost_usd.is_some() {
        String::from("profile")
    } else if resolved_profile_id.is_some() {
        String::from("profile_pending")
    } else {
        String::from("unknown")
    };

    let session_fee_usd = profile
        .filter(|_| cost_method == "profile")
        .map(CostProfile::fee_in_cost);

    ChargeCostComputation {
        cost_profile_id: resolved_profile_id,
        cost_method,
        cost_usd,
        session_fee_usd,
    }
}

/// Resolve the applicable cost profile for a charging session.
///
/// `explicit_id`  — if the session already has a profile pinned, use it.
/// `geofence_id`  — geofence matched at session location (may carry a profile).
/// `vehicle_id`   — fallback: the vehicle's default profile.
///
/// Returns `None` if no profile is found at any tier.
pub async fn resolve_profile(
    pool: &PgPool,
    explicit_id: Option<Uuid>,
    geofence_id: Option<Uuid>,
    vehicle_id: Uuid,
    started_at: DateTime<Utc>,
) -> Result<Option<CostProfile>> {
    let mut conn = pool.acquire().await?;
    resolve_profile_on(&mut conn, explicit_id, geofence_id, vehicle_id, started_at).await
}

async fn resolve_profile_on(
    conn: &mut PgConnection,
    explicit_id: Option<Uuid>,
    geofence_id: Option<Uuid>,
    vehicle_id: Uuid,
    started_at: DateTime<Utc>,
) -> Result<Option<CostProfile>> {
    // Tier 1: explicit override
    if let Some(id) = explicit_id {
        if let Some(p) = fetch_profile(&mut *conn, id).await? {
            if p.is_effective_at(started_at) {
                return Ok(Some(p));
            }
        }
    }

    // Tier 2: geofence-linked profile
    if let Some(gf_id) = geofence_id {
        let profile_id: Option<Uuid> =
            sqlx::query_scalar("SELECT cost_profile_id FROM riviamigo.geofences WHERE id = $1")
                .bind(gf_id)
                .fetch_optional(&mut *conn)
                .await?
                .flatten();

        if let Some(id) = profile_id {
            if let Some(p) = fetch_profile(&mut *conn, id).await? {
                if p.is_effective_at(started_at) {
                    return Ok(Some(p));
                }
            }
        }
    }

    // Tier 3: vehicle default
    let owner_id = get_vehicle_owner_id(&mut *conn, vehicle_id).await?;
    let profile_id: Option<Uuid> = if let Some(owner_id) = owner_id {
        sqlx::query_scalar(
            "SELECT default_cost_profile_id
             FROM riviamigo.vehicle_user_settings
             WHERE vehicle_id = $1 AND user_id = $2",
        )
        .bind(vehicle_id)
        .bind(owner_id)
        .fetch_optional(&mut *conn)
        .await?
        .flatten()
    } else {
        None
    };

    if let Some(id) = profile_id {
        if let Some(p) = fetch_profile(&mut *conn, id).await? {
            if p.is_effective_at(started_at) {
                return Ok(Some(p));
            }
        }
    }

    Ok(None)
}

#[derive(Debug, sqlx::FromRow)]
struct TelemetryEnergyRow {
    ts: DateTime<Utc>,
    energy_kwh: f64,
}

/// One state-of-charge observation from the 1-minute telemetry rollup.
#[derive(Debug, Clone, sqlx::FromRow)]
struct SocSample {
    ts: DateTime<Utc>,
    soc: f64,
    /// Battery capacity for the whole window (max observed), in Wh.
    cap_wh: Option<f64>,
}

/// Convert successive SOC samples into timed energy deliveries.
///
/// Consecutive 1-minute buckets attribute the SOC rise to the later bucket.
/// When samples are further apart, the rise is attributed from the start of
/// the gap at no more than the session's fastest observed per-minute rate,
/// and any time left in the gap is treated as idle.
///
/// Telemetry stops arriving once the car stops charging, so the final rise to
/// the target SOC is often reported only when the session closes. Without
/// this, a session that finished at 5:55 AM on a free overnight tariff had
/// its last kWh billed at 6:09 AM, after the free window ended.
fn soc_samples_to_energy_readings(samples: &[SocSample]) -> Vec<TimedEnergyPoint> {
    struct Rise {
        from: DateTime<Utc>,
        to: DateTime<Utc>,
        minutes: i64,
        kwh: f64,
    }

    let rises: Vec<Rise> = samples
        .windows(2)
        .filter_map(|pair| {
            let (prev, cur) = (&pair[0], &pair[1]);
            let cap_wh = cur.cap_wh.or(prev.cap_wh)?;
            let kwh = (cur.soc - prev.soc) / 100.0 * cap_wh / 1000.0;
            if !(kwh.is_finite() && kwh > 0.0) || cur.ts <= prev.ts {
                return None;
            }
            let minutes = ((cur.ts - prev.ts).num_seconds() as f64 / 60.0)
                .round()
                .max(1.0) as i64;
            Some(Rise {
                from: prev.ts,
                to: cur.ts,
                minutes,
                kwh,
            })
        })
        .collect();

    let peak_kwh_per_minute = rises
        .iter()
        .map(|rise| rise.kwh / rise.minutes as f64)
        .fold(0.0_f64, f64::max);

    let mut readings = Vec::with_capacity(rises.len());
    for rise in rises {
        let mut remaining = rise.kwh;
        for minute in 1..=rise.minutes {
            if remaining <= f64::EPSILON {
                break;
            }
            // The peak rate covers every rise by construction; the last
            // minute takes any floating-point remainder.
            let (ts, kwh) = if minute == rise.minutes {
                (rise.to, remaining)
            } else {
                (
                    rise.from + chrono::Duration::minutes(minute),
                    remaining.min(peak_kwh_per_minute),
                )
            };
            readings.push(TimedEnergyPoint { ts, kwh });
            remaining -= kwh;
        }
    }
    readings
}

/// Fetch per-interval energy readings for a charging session.
///
/// Primary source: `timeseries.telemetry_1min` — SOC rises between buckets,
///   attributed by [`soc_samples_to_energy_readings`].
/// Fallback: `riviamigo.rivian_charge_curve_points` — Rivian API backfill
///   power samples, converted from kW to kWh (÷ 60 for one minute).
///
/// Returns an empty vec when no useful data is found; callers fall back to
/// the time-weighted TOU method in that case.
async fn fetch_session_energy_readings(
    conn: &mut PgConnection,
    vehicle_id: Uuid,
    started_at: DateTime<Utc>,
    ended_at: DateTime<Utc>,
    session_id: Uuid,
) -> Result<Vec<TimedEnergyPoint>> {
    let samples = sqlx::query_as::<_, SocSample>(
        r#"SELECT bucket AS ts,
                  avg_soc AS soc,
                  MAX(battery_capacity_wh) OVER () AS cap_wh
           FROM timeseries.telemetry_1min
           WHERE vehicle_id = $1
             AND bucket >= $2
             AND bucket <= $3
             AND avg_soc IS NOT NULL
           ORDER BY bucket"#,
    )
    .bind(vehicle_id)
    .bind(started_at)
    .bind(ended_at)
    .fetch_all(&mut *conn)
    .await?;

    let readings = soc_samples_to_energy_readings(&samples);
    if !readings.is_empty() {
        return Ok(readings);
    }

    // Fallback: Rivian API backfill curve points stored during polling.
    // power_kw is instantaneous power; dividing by 60 gives kWh for that
    // 1-minute sample interval.
    let fallback = sqlx::query_as::<_, TelemetryEnergyRow>(
        r#"SELECT ts,
                  GREATEST(0.0, power_kw) / 60.0 AS energy_kwh
           FROM riviamigo.rivian_charge_curve_points
           WHERE charge_session_id = $1
             AND power_kw IS NOT NULL
             AND power_kw > 0
           ORDER BY ts"#,
    )
    .bind(session_id)
    .fetch_all(&mut *conn)
    .await?;

    Ok(fallback
        .into_iter()
        .map(|r| TimedEnergyPoint {
            ts: r.ts,
            kwh: r.energy_kwh,
        })
        .collect())
}

/// Scale time-of-use readings so they sum to `total_kwh`, keeping when the
/// energy flowed. Readings that sum to nothing, or no total, are kept as they are.
fn scale_readings_to_total(
    readings: Vec<TimedEnergyPoint>,
    total_kwh: Option<f64>,
) -> Vec<TimedEnergyPoint> {
    let sum: f64 = readings.iter().map(|r| r.kwh).sum();
    match total_kwh.filter(|total| total.is_finite() && *total >= 0.0) {
        Some(total) if sum > 0.0 => readings
            .into_iter()
            .map(|r| TimedEnergyPoint {
                kwh: r.kwh * total / sum,
                ..r
            })
            .collect(),
        _ => readings,
    }
}

/// Re-price a session, and with it every other session on its plug-in, since
/// which of them carries the session fee depends on them all. Returns the
/// session's own cost, or `None` when it no longer exists.
pub async fn recompute_charge_session_cost(
    pool: &PgPool,
    session_id: Uuid,
) -> Result<Option<ChargeCostComputation>> {
    Ok(reprice_plug_in(pool, session_id).await?.remove(&session_id))
}

/// Re-price a set of sessions, each plug-in once.
pub async fn recompute_charge_session_costs(pool: &PgPool, session_ids: &[Uuid]) -> Result<()> {
    let mut priced = HashSet::new();
    for session_id in session_ids {
        if !priced.contains(session_id) {
            priced.extend(reprice_plug_in(pool, *session_id).await?.into_keys());
        }
    }
    Ok(())
}

/// Re-price the plug-in of the vehicle's first session after `started_at`.
/// Call it when a session starting then was deleted or left the vehicle: a
/// later top-up may now carry the session fee. Earlier ones never change.
pub async fn recompute_after_session_removed(
    pool: &PgPool,
    vehicle_id: Uuid,
    started_at: DateTime<Utc>,
) -> Result<()> {
    let next = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM riviamigo.charge_sessions
         WHERE vehicle_id = $1 AND started_at > $2
         ORDER BY started_at, id LIMIT 1",
    )
    .bind(vehicle_id)
    .bind(started_at)
    .fetch_optional(pool)
    .await?;
    if let Some(next) = next {
        reprice_plug_in(pool, next).await?;
    }
    Ok(())
}

/// Wait for running repricings of the vehicles `user_id` owns, and hold off new
/// ones until `tx` ends. A transaction that updates many of their sessions
/// takes this first: repricing updates several too, in another order, and the
/// two could deadlock.
pub async fn lock_owned_vehicle_costs(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    user_id: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "SELECT pg_advisory_xact_lock(hashtextextended('charge-session-cost:' || vehicle_id::text, 0))
           FROM (SELECT vehicle_id FROM riviamigo.vehicle_memberships
                  WHERE user_id = $1 AND role = 'owner'
                  ORDER BY vehicle_id) owned",
    )
    .bind(user_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Price every session on `session_id`'s plug-in, oldest first, and return the
/// cost of each session priced.
///
/// One transaction holds a per-vehicle lock, so two repricings cannot each
/// see the other's session as the one carrying the fee. Everything runs on
/// that one connection; taking a second from the pool while holding the lock
/// could deadlock a small pool.
///
/// Other sessions on the plug-in are left out when the user set their cost,
/// or when they were never priced: the path that records a session prices it
/// once its place is known, and that reprices the plug-in again.
async fn reprice_plug_in(
    pool: &PgPool,
    session_id: Uuid,
) -> Result<HashMap<Uuid, ChargeCostComputation>> {
    let mut priced = HashMap::new();
    let mut tx = pool.begin().await?;
    let vehicle_id = sqlx::query_scalar::<_, Uuid>(
        "SELECT vehicle_id FROM riviamigo.charge_sessions WHERE id = $1",
    )
    .bind(session_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(vehicle_id) = vehicle_id else {
        return Ok(priced);
    };
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("charge-session-cost:{vehicle_id}"))
        .execute(&mut *tx)
        .await?;
    // Read after the lock, so it sees what the previous holder wrote.
    let session = sqlx::query_as::<_, ChargeSessionCostRow>(concat!(
        charge_session_cost_select!(),
        " WHERE cs.id = $1"
    ))
    .bind(session_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(session) = session else {
        return Ok(priced);
    };

    let any_fee: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM riviamigo.cost_profiles WHERE session_fee <> 0)",
    )
    .fetch_one(&mut *tx)
    .await?;
    let sessions = if any_fee {
        plug_in::sessions_on_plug_in(&mut tx, session).await?
    } else {
        vec![session]
    };

    let mut fee_charged = HashSet::new();
    for session in sessions {
        if session.id != session_id
            && (session.cost_override_mode != "automatic" || session.cost_method.is_none())
        {
            continue;
        }
        let (profile, mut inputs) = load_cost_inputs(&mut tx, &session).await?;
        inputs.charges_session_fee = inputs.has_energy()
            && profile
                .as_ref()
                .is_some_and(|profile| !fee_charged.contains(&profile.id));
        let result = apply_cost_inputs(&inputs, profile.as_ref());
        if inputs.charges_session_fee && result.cost_method == "profile" {
            fee_charged.extend(result.cost_profile_id);
        }
        store_session_cost(&mut tx, &session, &result).await?;
        priced.insert(session.id, result);
    }
    tx.commit().await?;
    Ok(priced)
}

/// The profile and figures a session is priced on. The caller decides whether
/// it carries the session fee.
async fn load_cost_inputs(
    conn: &mut PgConnection,
    session: &ChargeSessionCostRow,
) -> Result<(Option<CostProfile>, CostInputs)> {
    let profile = resolve_profile_on(
        &mut *conn,
        session.cost_profile_id,
        session.geofence_id,
        session.vehicle_id,
        session.started_at,
    )
    .await?;

    let duration_minutes = session.duration_minutes.unwrap_or_else(|| {
        session
            .ended_at
            .map(|ended_at| ((ended_at - session.started_at).num_seconds() / 60) as i32)
            .unwrap_or(0)
            .max(0)
    });

    // Fetch per-interval telemetry readings so TOU cost reflects actual
    // charging activity rather than the session window as a whole.
    let timed_kwh_readings = if let Some(ended_at) = session.ended_at {
        // A savepoint, so a failed read leaves the transaction usable.
        let mut savepoint = conn.begin().await?;
        let readings = fetch_session_energy_readings(
            &mut savepoint,
            session.vehicle_id,
            session.started_at,
            ended_at,
            session.id,
        )
        .await;
        match readings {
            Ok(readings) => {
                savepoint.commit().await?;
                readings
            }
            Err(error) => {
                savepoint.rollback().await?;
                tracing::warn!(
                    error = ?error,
                    session_id = %session.id,
                    vehicle_id = %session.vehicle_id,
                    "energy readings fetch failed, using time-weighted pricing"
                );
                vec![]
            }
        }
    } else {
        vec![]
    };
    // The readings fix when energy flowed. When Rivian reported the delivered
    // energy, they are scaled so they add up to it.
    let timed_kwh_readings =
        scale_readings_to_total(timed_kwh_readings, session.delivered_energy_kwh);

    let inputs = CostInputs {
        is_rivian_network: session.is_rivian_network,
        is_home: session.is_home,
        is_free_session: session.is_free_session,
        network_cost_mode: session.network_cost_mode.clone(),
        cost_override_mode: session.cost_override_mode.clone(),
        cost_override_usd: session.cost_override_usd,
        rivian_paid_total: session.rivian_paid_total,
        // Priced on what Rivian reports was delivered, the energy a meter
        // bills; otherwise on the state-of-charge estimate.
        energy_added_kwh: session.delivered_energy_kwh.or_else(|| {
            session
                .energy_added_wh
                .map(|wh| wh / 1000.0)
                .or(session.kwh_added)
        }),
        energy_used_kwh: session.energy_used_wh.map(|wh| wh / 1000.0),
        duration_minutes,
        started_at: session.started_at,
        ended_at: session.ended_at,
        timed_kwh_readings,
        charges_session_fee: true,
    };
    Ok((profile, inputs))
}

async fn store_session_cost(
    conn: &mut PgConnection,
    session: &ChargeSessionCostRow,
    result: &ChargeCostComputation,
) -> Result<()> {
    sqlx::query(
        r#"UPDATE riviamigo.charge_sessions
           SET cost_profile_id = $2,
               cost_method = $3,
               cost_usd = $4,
               session_fee_usd = $5
           WHERE id = $1
             AND (cost_profile_id IS DISTINCT FROM $2
                  OR cost_method IS DISTINCT FROM $3
                  OR cost_usd IS DISTINCT FROM $4
                  OR session_fee_usd IS DISTINCT FROM $5)"#,
    )
    .bind(session.id)
    .bind(result.cost_profile_id)
    .bind(&result.cost_method)
    .bind(result.cost_usd)
    .bind(result.session_fee_usd)
    .execute(&mut *conn)
    .await?;

    if let Some(owner_id) = get_vehicle_owner_id(&mut *conn, session.vehicle_id).await? {
        sqlx::query(
            r#"INSERT INTO riviamigo.charge_session_user_annotations
               (charge_session_id, user_id, geofence_id, is_home, cost_profile_id, cost_method, cost_usd, currency_code, computed_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
               ON CONFLICT (charge_session_id, user_id) DO UPDATE
               SET geofence_id = COALESCE(EXCLUDED.geofence_id, riviamigo.charge_session_user_annotations.geofence_id),
                   is_home = COALESCE(EXCLUDED.is_home, riviamigo.charge_session_user_annotations.is_home),
                   cost_profile_id = EXCLUDED.cost_profile_id,
                   cost_method = EXCLUDED.cost_method,
                   cost_usd = EXCLUDED.cost_usd,
                   currency_code = EXCLUDED.currency_code,
                   computed_at = now(),
                   updated_at = now()
               WHERE (riviamigo.charge_session_user_annotations.cost_profile_id IS DISTINCT FROM EXCLUDED.cost_profile_id
                      OR riviamigo.charge_session_user_annotations.cost_method IS DISTINCT FROM EXCLUDED.cost_method
                      OR riviamigo.charge_session_user_annotations.cost_usd IS DISTINCT FROM EXCLUDED.cost_usd
                      OR riviamigo.charge_session_user_annotations.currency_code IS DISTINCT FROM EXCLUDED.currency_code
                      OR (EXCLUDED.geofence_id IS NOT NULL
                          AND riviamigo.charge_session_user_annotations.geofence_id IS DISTINCT FROM EXCLUDED.geofence_id)
                      OR (EXCLUDED.is_home IS NOT NULL
                          AND riviamigo.charge_session_user_annotations.is_home IS DISTINCT FROM EXCLUDED.is_home))"#,
        )
        .bind(session.id)
        .bind(owner_id)
        .bind(session.geofence_id)
        .bind(session.is_home)
        .bind(result.cost_profile_id)
        .bind(&result.cost_method)
        .bind(result.cost_usd)
        .bind(cost_currency(
            &result.cost_method,
            session.currency_code.as_deref(),
        ))
        .execute(&mut *conn)
        .await?;
    }

    Ok(())
}

/// Reprice network sessions whose Rivian-billed total is not yet their cost,
/// such as sessions whose network was recognised only after a fix. Sessions
/// priced free or by the user are left alone. Returns how many were repriced.
pub async fn reprice_unapplied_paid_totals(pool: &PgPool, vehicle_id: Uuid) -> Result<usize> {
    let ids = sqlx::query_scalar::<_, Uuid>(
        r#"SELECT id FROM riviamigo.charge_sessions
           WHERE vehicle_id = $1
             AND is_rivian_network IS TRUE
             AND is_home IS NOT TRUE
             AND rivian_paid_total IS NOT NULL
             AND cost_override_mode = 'automatic'
             AND COALESCE(cost_method, 'unknown') IN ('profile', 'profile_pending', 'unknown')"#,
    )
    .bind(vehicle_id)
    .fetch_all(pool)
    .await?;
    recompute_charge_session_costs(pool, &ids).await?;
    Ok(ids.len())
}

/// Reprice, once, the vehicle's sessions priced before the session fee was
/// charged per plug-in (migration 0058), so top-ups lose the fee they each
/// got. Only automatic profile costs with a fee are picked up. A session that
/// fails stays unmarked and is retried next time. Returns how many costs
/// changed.
pub async fn reprice_session_fees_per_plug_in(pool: &PgPool, vehicle_id: Uuid) -> Result<usize> {
    let sessions = sqlx::query_as::<_, (Uuid, Option<f64>)>(
        r#"SELECT cs.id, cs.cost_usd FROM riviamigo.charge_sessions cs
           JOIN riviamigo.cost_profiles profile ON profile.id = cs.cost_profile_id
           WHERE cs.vehicle_id = $1
             AND cs.session_fee_per_plug_in_at IS NULL
             AND cs.cost_override_mode = 'automatic'
             AND cs.cost_method = 'profile'
             AND profile.session_fee <> 0
           ORDER BY cs.started_at, cs.id"#,
    )
    .bind(vehicle_id)
    .fetch_all(pool)
    .await?;
    let mut priced = HashMap::new();
    let mut changed = 0;
    for (id, cost_usd) in sessions {
        if !priced.contains_key(&id) {
            match reprice_plug_in(pool, id).await {
                Ok(costs) => {
                    let ids: Vec<Uuid> = costs.keys().copied().collect();
                    sqlx::query(
                        "UPDATE riviamigo.charge_sessions SET session_fee_per_plug_in_at = now()
                         WHERE id = ANY($1) AND session_fee_per_plug_in_at IS NULL",
                    )
                    .bind(&ids)
                    .execute(pool)
                    .await?;
                    priced.extend(costs);
                }
                Err(error) => {
                    tracing::warn!(session_id = %id, error = %error, "charge session fee repricing failed");
                    continue;
                }
            }
        }
        if priced
            .get(&id)
            .is_some_and(|cost| cost.cost_usd != cost_usd)
        {
            changed += 1;
        }
    }
    Ok(changed)
}

/// Record the session fee inside costs stored before it was kept separately
/// (migration 0061), without changing any cost. Each session is priced again
/// in memory with and without the fee; the fee is recorded only when one of
/// the two is exactly the stored cost. Any other session keeps no breakdown.
/// Returns how many sessions were given one.
pub async fn fill_stored_session_fees(pool: &PgPool, vehicle_id: Uuid) -> Result<usize> {
    let sessions = sqlx::query_scalar::<_, Uuid>(
        r#"SELECT cs.id FROM riviamigo.charge_sessions cs
           JOIN riviamigo.cost_profiles profile ON profile.id = cs.cost_profile_id
           WHERE cs.vehicle_id = $1
             AND cs.session_fee_usd IS NULL
             AND cs.cost_usd IS NOT NULL
             AND cs.cost_override_mode = 'automatic'
             AND cs.cost_method = 'profile'
             AND profile.session_fee <> 0
           ORDER BY cs.started_at, cs.id"#,
    )
    .bind(vehicle_id)
    .fetch_all(pool)
    .await?;
    let mut filled = 0;
    for id in sessions {
        match fill_stored_session_fee(pool, id).await {
            Ok(true) => filled += 1,
            Ok(false) => {}
            Err(error) => {
                tracing::warn!(session_id = %id, error = %error, "stored session fee lookup failed");
            }
        }
    }
    Ok(filled)
}

async fn fill_stored_session_fee(pool: &PgPool, session_id: Uuid) -> Result<bool> {
    /// The same prices give the same cost to the last few digits; this only
    /// allows for energy added up in another order.
    const SAME_COST_USD: f64 = 1e-6;

    let mut tx = pool.begin().await?;
    let session = sqlx::query_as::<_, ChargeSessionCostRow>(concat!(
        charge_session_cost_select!(),
        " WHERE cs.id = $1"
    ))
    .bind(session_id)
    .fetch_optional(&mut *tx)
    .await?;
    let stored_cost = sqlx::query_scalar::<_, Option<f64>>(
        "SELECT cost_usd FROM riviamigo.charge_sessions WHERE id = $1",
    )
    .bind(session_id)
    .fetch_optional(&mut *tx)
    .await?
    .flatten();
    let (Some(session), Some(stored_cost)) = (session, stored_cost) else {
        return Ok(false);
    };
    let (profile, mut inputs) = load_cost_inputs(&mut tx, &session).await?;
    let mut fee = None;
    for charges_session_fee in [true, false] {
        inputs.charges_session_fee = charges_session_fee;
        let result = apply_cost_inputs(&inputs, profile.as_ref());
        if result.cost_profile_id == session.cost_profile_id
            && result
                .cost_usd
                .is_some_and(|cost| (cost - stored_cost).abs() < SAME_COST_USD)
        {
            fee = result.session_fee_usd;
            break;
        }
    }
    let Some(fee) = fee else {
        return Ok(false);
    };
    // A repricing since the read has recorded its own fee.
    let updated = sqlx::query(
        "UPDATE riviamigo.charge_sessions SET session_fee_usd = $2
         WHERE id = $1 AND session_fee_usd IS NULL AND cost_method = 'profile'
           AND cost_usd = $3",
    )
    .bind(session_id)
    .bind(fee)
    .bind(stored_cost)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    tx.commit().await?;
    Ok(updated > 0)
}

/// Totals from re-pricing a set of charging sessions.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ChargeCostRecomputeSummary {
    /// Sessions that were re-priced.
    pub processed: usize,
    /// Sessions whose cost, cost method, or profile changed.
    pub changed: usize,
}

/// Re-price every charging session for `vehicle_id`, or for every vehicle
/// when `None`. Sessions are processed oldest first so a partial run leaves a
/// contiguous, already-corrected history behind it.
pub async fn recompute_charging_costs(
    pool: &PgPool,
    vehicle_id: Option<Uuid>,
) -> Result<ChargeCostRecomputeSummary> {
    #[derive(sqlx::FromRow)]
    struct PricedSession {
        id: Uuid,
        cost_profile_id: Option<Uuid>,
        cost_method: Option<String>,
        cost_usd: Option<f64>,
    }

    let sessions = sqlx::query_as::<_, PricedSession>(
        r#"SELECT id, cost_profile_id, cost_method, cost_usd
           FROM riviamigo.charge_sessions
           WHERE $1::uuid IS NULL OR vehicle_id = $1
           ORDER BY started_at, id"#,
    )
    .bind(vehicle_id)
    .fetch_all(pool)
    .await?;

    let mut summary = ChargeCostRecomputeSummary::default();
    let mut priced = HashMap::new();
    for session in sessions {
        if !priced.contains_key(&session.id) {
            priced.extend(reprice_plug_in(pool, session.id).await?);
        }
        let Some(result) = priced.get(&session.id) else {
            // Deleted between the listing and the re-price.
            continue;
        };
        summary.processed += 1;
        if result.cost_profile_id != session.cost_profile_id
            || Some(result.cost_method.as_str()) != session.cost_method.as_deref()
            || result.cost_usd != session.cost_usd
        {
            summary.changed += 1;
        }
    }
    tracing::debug!(
        vehicle_id = vehicle_id.map(|id| id.to_string()),
        processed = summary.processed,
        changed = summary.changed,
        "charge session costs recomputed"
    );
    Ok(summary)
}

async fn fetch_profile(executor: impl PgExecutor<'_>, id: Uuid) -> Result<Option<CostProfile>> {
    let row = sqlx::query_as!(
        CostProfile,
        r#"SELECT id, user_id, name, billing_type, rate, session_fee, currency,
                  timezone, tou_periods,
                  effective_from, effective_to, created_at
           FROM riviamigo.cost_profiles WHERE id = $1"#,
        id
    )
    .fetch_optional(executor)
    .await?;
    Ok(row)
}

#[cfg(test)]
mod tests {
    #[test]
    fn time_of_use_readings_are_scaled_to_the_delivered_total() {
        use super::{scale_readings_to_total, TimedEnergyPoint};
        let at = chrono::Utc::now();
        let readings = vec![
            TimedEnergyPoint { ts: at, kwh: 3.0 },
            TimedEnergyPoint { ts: at, kwh: 1.0 },
        ];
        let scaled = scale_readings_to_total(readings.clone(), Some(9.0));
        assert_eq!(
            scaled.iter().map(|r| r.kwh).collect::<Vec<_>>(),
            vec![6.75, 2.25]
        );
        assert_eq!(scale_readings_to_total(readings.clone(), None)[0].kwh, 3.0);
        assert!(scale_readings_to_total(Vec::new(), Some(9.0)).is_empty());
    }

    #[test]
    fn a_rivian_billed_cost_keeps_rivians_currency() {
        use super::cost_currency;
        assert_eq!(cost_currency("rivian_paid_total", Some("CAD")), "CAD");
        assert_eq!(cost_currency("rivian_paid_total", Some(" cad ")), "CAD");
        assert_eq!(cost_currency("rivian_paid_total", None), "USD");
        assert_eq!(cost_currency("rivian_paid_total", Some("")), "USD");
        assert_eq!(cost_currency("rivian_paid_total", Some("C$")), "USD");
        assert_eq!(cost_currency("profile", Some("CAD")), "USD");
        assert_eq!(cost_currency("user_manual", Some("CAD")), "USD");
    }

    use super::*;
    use crate::models::cost_profile::CostProfile;
    use chrono::TimeZone;
    use serde_json::json;

    fn make_profile(billing_type: &str, rate: f64, session_fee: f64) -> CostProfile {
        CostProfile {
            id: Uuid::new_v4(),
            user_id: Uuid::new_v4(),
            name: "Test".into(),
            billing_type: billing_type.into(),
            rate,
            session_fee,
            currency: "USD".into(),
            timezone: Some("UTC".into()),
            tou_periods: json!([]),
            effective_from: None,
            effective_to: None,
            created_at: Utc::now(),
        }
    }

    fn home_inputs(kwh: f64, duration_min: i32) -> CostInputs {
        CostInputs {
            is_rivian_network: Some(false),
            is_home: Some(true),
            is_free_session: None,
            network_cost_mode: None,
            cost_override_mode: "automatic".into(),
            cost_override_usd: None,
            rivian_paid_total: Some(999.99), // should be ignored for home sessions
            energy_added_kwh: Some(kwh),
            energy_used_kwh: None,
            duration_minutes: duration_min,
            started_at: Utc::now(),
            ended_at: None,
            timed_kwh_readings: vec![],
            charges_session_fee: true,
        }
    }

    // ── Regression: home session with is_public=true and a large rivian_paid_total ──
    // Before the fix, is_public=true caused rivian_paid_total to be used even for
    // home AC charging, producing wildly inflated costs.
    // is_public is no longer read by apply_cost_inputs at all.
    #[test]
    fn home_session_ignores_rivian_paid_total() {
        let profile = make_profile("per_kwh", 0.12, 0.0);
        let inputs = home_inputs(50.0, 600);
        let result = apply_cost_inputs(&inputs, Some(&profile));
        // Must use profile cost, NOT rivian_paid_total (999.99)
        assert_eq!(result.cost_method, "profile");
        let cost = result.cost_usd.expect("cost should be computed");
        assert!((cost - 6.0).abs() < 0.001, "expected ~$6.00, got {cost}");
    }

    #[test]
    fn rivian_network_uses_paid_total() {
        let profile = make_profile("per_kwh", 0.12, 0.0);
        let inputs = CostInputs {
            is_rivian_network: Some(true),
            is_home: Some(false),
            is_free_session: None,
            network_cost_mode: None,
            cost_override_mode: "automatic".into(),
            cost_override_usd: None,
            rivian_paid_total: Some(12.50),
            energy_added_kwh: Some(50.0),
            energy_used_kwh: None,
            duration_minutes: 30,
            started_at: Utc::now(),
            ended_at: None,
            timed_kwh_readings: vec![],
            charges_session_fee: true,
        };
        let result = apply_cost_inputs(&inputs, Some(&profile));
        assert_eq!(result.cost_method, "rivian_paid_total");
        assert_eq!(result.cost_usd, Some(12.50));
    }

    #[test]
    fn no_profile_gives_unknown_method() {
        let inputs = home_inputs(30.0, 300);
        let result = apply_cost_inputs(&inputs, None);
        assert_eq!(result.cost_method, "unknown");
        assert!(result.cost_usd.is_none());
        assert!(result.cost_profile_id.is_none());
    }

    #[test]
    fn explicit_cost_overrides_take_precedence_over_every_automatic_source() {
        let profile = make_profile("per_kwh", 1.0, 0.0);
        let mut inputs = home_inputs(10.0, 30);
        inputs.is_rivian_network = Some(true);
        inputs.is_home = Some(false);
        inputs.is_free_session = Some(true);
        inputs.network_cost_mode = Some("free".into());
        inputs.rivian_paid_total = Some(99.0);
        inputs.cost_override_mode = "manual".into();
        inputs.cost_override_usd = Some(4.25);
        let result = apply_cost_inputs(&inputs, Some(&profile));
        assert_eq!(result.cost_method, "user_manual");
        assert_eq!(result.cost_usd, Some(4.25));

        inputs.cost_override_mode = "free".into();
        inputs.cost_override_usd = None;
        let result = apply_cost_inputs(&inputs, Some(&profile));
        assert_eq!(result.cost_method, "user_free");
        assert_eq!(result.cost_usd, Some(0.0));
    }

    #[test]
    fn network_free_precedes_upstream_and_profile_but_not_session_override() {
        let profile = make_profile("per_kwh", 1.0, 0.0);
        let mut inputs = home_inputs(10.0, 30);
        inputs.network_cost_mode = Some("free".into());
        let result = apply_cost_inputs(&inputs, Some(&profile));
        assert_eq!(result.cost_method, "network_free");
        assert_eq!(result.cost_usd, Some(0.0));

        inputs.network_cost_mode = None;
        inputs.is_free_session = Some(true);
        let result = apply_cost_inputs(&inputs, Some(&profile));
        assert_eq!(result.cost_method, "rivian_free_session");
        assert_eq!(result.cost_usd, Some(0.0));
    }

    #[test]
    fn profile_pending_when_energy_missing() {
        let profile = make_profile("per_kwh", 0.12, 0.0);
        let inputs = CostInputs {
            is_rivian_network: Some(false),
            is_home: Some(true),
            is_free_session: None,
            network_cost_mode: None,
            cost_override_mode: "automatic".into(),
            cost_override_usd: None,
            rivian_paid_total: None,
            energy_added_kwh: None, // no energy data → cannot compute per_kwh cost
            energy_used_kwh: None,
            duration_minutes: 60,
            started_at: Utc::now(),
            ended_at: None,
            timed_kwh_readings: vec![],
            charges_session_fee: true,
        };
        let result = apply_cost_inputs(&inputs, Some(&profile));
        assert_eq!(result.cost_method, "profile_pending");
        assert!(result.cost_usd.is_none());
    }

    #[test]
    fn null_is_rivian_network_does_not_use_paid_total() {
        let profile = make_profile("per_kwh", 0.10, 0.0);
        let inputs = CostInputs {
            is_rivian_network: None,
            is_home: None,
            is_free_session: None,
            network_cost_mode: None,
            cost_override_mode: "automatic".into(),
            cost_override_usd: None,
            rivian_paid_total: Some(500.00),
            energy_added_kwh: Some(20.0),
            energy_used_kwh: None,
            duration_minutes: 120,
            started_at: Utc::now(),
            ended_at: None,
            timed_kwh_readings: vec![],
            charges_session_fee: true,
        };
        let result = apply_cost_inputs(&inputs, Some(&profile));
        assert_eq!(result.cost_method, "profile");
        let cost = result.cost_usd.unwrap();
        assert!((cost - 2.0).abs() < 0.001);
    }

    // ── Integrated regression: the exact home-session shape that caused the
    // ── bug in the wild.  Even if a future code change re-introduces the
    // ── faulty inference (is_rivian_network=Some(true) for a home row), the
    // ── is_home defensive guard in apply_cost_inputs must still ignore
    // ── rivian_paid_total and fall through to the cost profile.
    #[test]
    fn home_session_misflagged_as_rivian_network_still_uses_profile() {
        let profile = make_profile("per_kwh", 0.12, 0.0);
        let inputs = CostInputs {
            // Simulate the bug: upstream incorrectly set is_rivian_network=true
            // for a home session.
            is_rivian_network: Some(true),
            is_home: Some(true),
            is_free_session: None,
            network_cost_mode: None,
            cost_override_mode: "automatic".into(),
            cost_override_usd: None,
            rivian_paid_total: Some(508.88), // the kind of garbage we saw in prod
            energy_added_kwh: Some(50.4),
            energy_used_kwh: None,
            duration_minutes: 873,
            started_at: Utc::now(),
            ended_at: None,
            timed_kwh_readings: vec![],
            charges_session_fee: true,
        };
        let result = apply_cost_inputs(&inputs, Some(&profile));
        // Must use profile (50.4 × 0.12 = $6.048), NOT $508.88.
        assert_eq!(result.cost_method, "profile");
        let cost = result.cost_usd.expect("cost should be computed");
        assert!((cost - 6.048).abs() < 0.001, "expected ~$6.05, got {cost}");
    }

    #[test]
    fn tou_home_charging_overnight_is_zero() {
        let mut profile = make_profile("tou", 0.0, 0.0);
        profile.timezone = Some("America/Chicago".into());
        profile.tou_periods = json!([
            { "label": "Overnight", "start_minute": 0, "end_minute": 360, "rate": 0.0 },
            { "label": "Daytime", "start_minute": 360, "end_minute": 1200, "rate": 0.322499 },
            { "label": "Evening", "start_minute": 1200, "end_minute": 1440, "rate": 0.0 }
        ]);
        // Charge 11 pm – 5 am Chicago time (fully overnight)
        let start = Utc.with_ymd_and_hms(2026, 5, 12, 4, 0, 0).single().unwrap(); // 11pm CDT
        let end = Utc
            .with_ymd_and_hms(2026, 5, 12, 10, 0, 0)
            .single()
            .unwrap(); // 5am CDT
        let inputs = CostInputs {
            is_rivian_network: Some(false),
            is_home: Some(true),
            is_free_session: None,
            network_cost_mode: None,
            cost_override_mode: "automatic".into(),
            cost_override_usd: None,
            rivian_paid_total: Some(999.99),
            energy_added_kwh: Some(46.51),
            energy_used_kwh: None,
            duration_minutes: 360,
            started_at: start,
            ended_at: Some(end),
            timed_kwh_readings: vec![],
            charges_session_fee: true,
        };
        let result = apply_cost_inputs(&inputs, Some(&profile));
        assert_eq!(result.cost_method, "profile");
        assert_eq!(result.cost_usd, Some(0.0));
    }

    // ── Regression: the bug observed in the screenshot session.
    // ── Session window: 7 PM – 10:41 AM CDT (spans both paid daytime and
    // ── free evening/overnight). Time-weighted average assigns ~$0.12/kWh
    // ── because it counts the paid hour at session start (7–8 PM) and the
    // ── paid 4.7 hours at session end (6–10:41 AM) even though no charging
    // ── occurred then. Actual readings show all kWh delivered in the free
    // ── Evening/Overnight window → cost must be $0.
    #[test]
    fn tou_uses_actual_readings_not_session_window() {
        let mut profile = make_profile("tou", 0.0, 0.0);
        profile.timezone = Some("America/Chicago".into());
        profile.tou_periods = json!([
            { "label": "Overnight", "start_minute": 0,    "end_minute": 360,  "rate": 0.0 },
            { "label": "Daytime",   "start_minute": 360,  "end_minute": 1200, "rate": 0.322499 },
            { "label": "Evening",   "start_minute": 1200, "end_minute": 1440, "rate": 0.0 }
        ]);
        // Session window: 2026-05-09 19:01 CDT → 2026-05-10 10:41 CDT
        // CDT = UTC-5, so: 2026-05-10 00:01 UTC → 2026-05-10 15:41 UTC
        let start = Utc.with_ymd_and_hms(2026, 5, 10, 0, 1, 0).single().unwrap();
        let end = Utc
            .with_ymd_and_hms(2026, 5, 10, 15, 41, 0)
            .single()
            .unwrap();

        // Actual charging: 9:30 PM – 11:30 PM CDT = 02:30–04:30 UTC
        // All in Evening (8 pm – midnight) and Overnight (midnight – 6 am) → rate = 0.
        let readings = vec![
            TimedEnergyPoint {
                ts: Utc
                    .with_ymd_and_hms(2026, 5, 10, 2, 30, 0)
                    .single()
                    .unwrap(),
                kwh: 5.0,
            }, // 9:30 PM CDT – Evening
            TimedEnergyPoint {
                ts: Utc.with_ymd_and_hms(2026, 5, 10, 3, 0, 0).single().unwrap(),
                kwh: 8.0,
            }, // 10:00 PM CDT – Evening
            TimedEnergyPoint {
                ts: Utc.with_ymd_and_hms(2026, 5, 10, 4, 0, 0).single().unwrap(),
                kwh: 8.0,
            }, // 11:00 PM CDT – Evening
            TimedEnergyPoint {
                ts: Utc
                    .with_ymd_and_hms(2026, 5, 10, 4, 30, 0)
                    .single()
                    .unwrap(),
                kwh: 8.0,
            }, // 11:30 PM CDT – Evening
            TimedEnergyPoint {
                ts: Utc.with_ymd_and_hms(2026, 5, 10, 5, 0, 0).single().unwrap(),
                kwh: 5.0,
            }, // midnight CDT – Overnight
            TimedEnergyPoint {
                ts: Utc
                    .with_ymd_and_hms(2026, 5, 10, 5, 30, 0)
                    .single()
                    .unwrap(),
                kwh: 5.0,
            }, // 12:30 AM CDT – Overnight
        ];
        let total_kwh: f64 = readings.iter().map(|r| r.kwh).sum(); // 39.0

        let inputs = CostInputs {
            is_rivian_network: Some(false),
            is_home: Some(true),
            is_free_session: None,
            network_cost_mode: None,
            cost_override_mode: "automatic".into(),
            cost_override_usd: None,
            rivian_paid_total: None,
            energy_added_kwh: Some(total_kwh),
            energy_used_kwh: None,
            duration_minutes: ((end - start).num_seconds() / 60) as i32,
            started_at: start,
            ended_at: Some(end),
            timed_kwh_readings: readings,
            charges_session_fee: true,
        };
        let result = apply_cost_inputs(&inputs, Some(&profile));
        assert_eq!(result.cost_method, "profile");
        // Time-weighted (old) path would give ~$4.50. Reading-based path must give $0.
        assert_eq!(
            result.cost_usd,
            Some(0.0),
            "expected $0 since all charging is in free periods"
        );
    }

    fn soc_sample(hour: u32, minute: u32, soc: f64) -> SocSample {
        SocSample {
            ts: Utc
                .with_ymd_and_hms(2026, 11, 12, hour, minute, 0)
                .single()
                .unwrap(),
            soc,
            cap_wh: Some(111_095.0),
        }
    }

    fn free_overnight_profile() -> CostProfile {
        let mut profile = make_profile("tou", 0.0, 0.0);
        profile.timezone = Some("America/Chicago".into());
        profile.tou_periods = json!([
            { "label": "Night 1", "start_minute": 0,    "end_minute": 360,  "rate": 0.0 },
            { "label": "Day",     "start_minute": 360,  "end_minute": 1200, "rate": 0.322499 },
            { "label": "Night 2", "start_minute": 1200, "end_minute": 1440, "rate": 0.0 }
        ]);
        profile
    }

    // ── Regression: Nov 11, 2026 home session, 9:30 PM – 6:09 AM CST.
    // ── Telemetry stopped at 5:51 AM (98.9%) and the next sample was the
    // ── 100% reading at 6:09 AM. Stamping that whole 1.1% rise on 6:09 billed
    // ── 1.22 kWh at the Day rate ($0.39) although charging ended before 6 AM.
    #[test]
    fn soc_rise_after_telemetry_gap_is_not_billed_after_charging_stopped() {
        // CST = UTC-6: 11:30Z is 5:30 AM local. Values copied from production.
        let samples = vec![
            soc_sample(11, 30, 95.900002),
            soc_sample(11, 31, 96.099998),
            soc_sample(11, 32, 96.200005),
            soc_sample(11, 33, 96.400002),
            soc_sample(11, 35, 96.6500015),
            soc_sample(11, 36, 96.900002),
            soc_sample(11, 38, 97.1500015),
            soc_sample(11, 40, 97.400002),
            soc_sample(11, 42, 97.6500015),
            soc_sample(11, 43, 97.900002),
            soc_sample(11, 45, 98.1500015),
            soc_sample(11, 47, 98.400002),
            soc_sample(11, 49, 98.6500015),
            soc_sample(11, 51, 98.900002),
            soc_sample(12, 9, 100.0),
        ];
        let readings = soc_samples_to_energy_readings(&samples);

        let total: f64 = readings.iter().map(|r| r.kwh).sum();
        let expected = (100.0 - 95.900002) / 100.0 * 111.095;
        assert!((total - expected).abs() < 1e-9, "energy must be conserved");

        let six_am = Utc
            .with_ymd_and_hms(2026, 11, 12, 12, 0, 0)
            .single()
            .unwrap();
        assert!(
            readings.iter().all(|r| r.ts < six_am),
            "no energy should land after 6 AM: {readings:?}"
        );
        let cost = compute_tou_cost_from_readings(&free_overnight_profile(), &readings);
        assert_eq!(cost, Some(0.0));
    }

    #[test]
    fn consecutive_minute_rises_keep_their_own_bucket() {
        let samples = vec![
            soc_sample(4, 0, 50.0),
            soc_sample(4, 1, 50.2),
            soc_sample(4, 2, 50.4),
        ];
        let readings = soc_samples_to_energy_readings(&samples);
        let stamps: Vec<_> = readings.iter().map(|r| r.ts).collect();
        assert_eq!(stamps, vec![samples[1].ts, samples[2].ts]);
    }

    #[test]
    fn mid_session_gap_at_steady_rate_spreads_across_the_gap() {
        // 0.1%/minute throughout, with a ten-minute connectivity gap.
        let samples = vec![
            soc_sample(4, 0, 50.0),
            soc_sample(4, 1, 50.1),
            soc_sample(4, 2, 50.2),
            soc_sample(4, 12, 51.2),
        ];
        let readings = soc_samples_to_energy_readings(&samples);
        assert_eq!(readings.len(), 12);
        let per_minute = 0.1 / 100.0 * 111.095;
        for reading in &readings {
            assert!((reading.kwh - per_minute).abs() < 1e-9, "{readings:?}");
        }
        assert_eq!(readings.last().unwrap().ts, samples[3].ts);
    }

    #[test]
    fn soc_drops_and_missing_capacity_yield_no_energy() {
        let mut samples = vec![soc_sample(4, 0, 60.0), soc_sample(4, 1, 59.5)];
        assert!(soc_samples_to_energy_readings(&samples).is_empty());
        samples = vec![soc_sample(4, 0, 60.0), soc_sample(4, 1, 61.0)];
        samples.iter_mut().for_each(|s| s.cap_wh = None);
        assert!(soc_samples_to_energy_readings(&samples).is_empty());
    }

    #[test]
    fn a_session_without_the_plug_in_fee_pays_for_energy_only() {
        let mut inputs = home_inputs(10.0, 60);
        for (billing_type, rate) in [("per_kwh", 0.2), ("per_minute", 0.05), ("flat", 3.0)] {
            let profile = make_profile(billing_type, rate, 0.99);
            inputs.charges_session_fee = true;
            let with_fee = apply_cost_inputs(&inputs, Some(&profile)).cost_usd.unwrap();
            inputs.charges_session_fee = false;
            let result = apply_cost_inputs(&inputs, Some(&profile));
            assert_eq!(result.cost_profile_id, Some(profile.id));
            assert_eq!(result.cost_method, "profile");
            assert!((with_fee - result.cost_usd.unwrap() - 0.99).abs() < 1e-9);
        }
    }
}
