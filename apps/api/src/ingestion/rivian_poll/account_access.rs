//! What the vehicle's Rivian account may do, and the background polls Rivian
//! refuses it.
//!
//! An Authorized Driver account (invited by the owner) gets the live feed, but
//! Rivian refuses it owner-level requests such as charge history, wallboxes
//! and the charging schedule. It answers those with a GraphQL error carrying
//! `INTERNAL_SERVER_ERROR`, either "User is unauthenticated" or "Unexpected
//! error occurred", at every session start. The session itself is fine, so
//! these are never sign-in failures.
//!
//! [`gated`] wraps a background poll. Once Rivian refuses one, it is skipped.
//! On a driver account the reads Rivian refuses drivers
//! ([`operations::REFUSED_TO_DRIVERS`]) stay skipped until something clears the
//! refusal: new credentials ([`reset_for_new_credentials`]), the manager
//! turning the driver declaration off ([`forget_refusals`]), a success of the
//! same request made on purpose ([`record_allowed`]), or Rivian naming an
//! owner, after which the account is no longer a driver's. Every other poll is
//! tried again after a while, so an account that gains access recovers by
//! itself: a day for the driver account's other polls
//! ([`DRIVER_RECHECK_AFTER`]), an hour otherwise ([`RECHECK_AFTER`]). On an
//! owner's account the same "User is
//! unauthenticated" also comes from two servers sharing one Rivian login, which
//! clears once one of them is paused. A refusal is a [`RequestError::Denied`],
//! or any GraphQL error from a read Rivian refuses drivers on an account taken
//! to be a driver's ([`effective_access`]). A skipped or refused poll
//! returns [`OperationUnavailable`], which callers log at debug level; the
//! refusal itself is logged once here at info level.
//!
//! The account's role is read from Rivian at sign-in and at each worker start
//! and kept in `vehicle_runtime_state.rivian_access`. Rivian refuses even that
//! read to a keyless driver account (#201); the refusal is noted under
//! [`operations::ACCOUNT_ROLE`] so Settings can ask, and the vehicle's manager
//! can then declare the account a driver's (`vehicles.rivian_driver_declared`).
//! A role Rivian reports always wins over the declaration ([`effective_access`]).

use std::future::Future;

use anyhow::Result;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use uuid::Uuid;

use super::transport::RequestError;

/// Stable keys for the gated background polls, as stored in
/// `rivian_unavailable_operations`.
pub mod operations {
    pub const VEHICLE_STATE: &str = "vehicle_state";
    pub const VEHICLE_ENRICHMENT: &str = "vehicle_enrichment";
    pub const WALLBOXES: &str = "wallboxes";
    pub const CHARGE_HISTORY: &str = "charge_history";
    pub const LIVE_SESSION_HISTORY: &str = "live_session_history";
    pub const CHARGING_SCHEDULE: &str = "charging_schedule";
    /// The role read itself. Never gated, because it doubles as the worker's
    /// sign-in check; only noted when Rivian refuses it, so Settings can
    /// suggest declaring a driver account.
    pub const ACCOUNT_ROLE: &str = "account_role";

    /// Every poll that goes through [`super::gated`], so a refusal of any of
    /// them can be forgotten at once. Not [`ACCOUNT_ROLE`], which is only noted.
    pub const POLLS: &[&str] = &[
        VEHICLE_STATE,
        VEHICLE_ENRICHMENT,
        WALLBOXES,
        CHARGE_HISTORY,
        LIVE_SESSION_HISTORY,
        CHARGING_SCHEDULE,
    ];

    /// The reads Rivian answers with a plain GraphQL error (code
    /// `INTERNAL_SERVER_ERROR`, "User is unauthenticated") for an Authorized
    /// Driver account (#168). On a driver account any GraphQL error from one of
    /// these is a refusal; every other read must be denied outright, so a
    /// passing Rivian fault can't skip it for a day.
    pub const REFUSED_TO_DRIVERS: &[&str] = &[
        VEHICLE_STATE,
        VEHICLE_ENRICHMENT,
        WALLBOXES,
        CHARGE_HISTORY,
        CHARGING_SCHEDULE,
    ];
}

/// How long a refused poll is skipped before it is tried again on an account
/// that is not known to be a driver's.
pub const RECHECK_AFTER: Duration = Duration::hours(1);
/// The same for a driver account's polls that Rivian is not known to refuse
/// drivers (live-session history). The reads in
/// [`operations::REFUSED_TO_DRIVERS`] are not retried on a timer at all.
pub const DRIVER_RECHECK_AFTER: Duration = Duration::hours(24);

/// How long a refused `operation` is skipped for an account taken to have
/// `access`; `None` is until something clears the refusal.
fn skip_window(access: Option<RivianAccess>, operation: &str) -> Option<Duration> {
    match access {
        Some(RivianAccess::Driver) if operations::REFUSED_TO_DRIVERS.contains(&operation) => None,
        Some(RivianAccess::Driver) => Some(DRIVER_RECHECK_AFTER),
        _ => Some(RECHECK_AFTER),
    }
}

/// The account's role on the vehicle, as Rivian lists it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RivianAccess {
    Owner,
    /// An Authorized Driver account.
    Driver,
}

impl RivianAccess {
    /// Read from the vehicle's `roles` in `getUserInfo`. Rivian sends
    /// `primary-owner` for the owner and `driver` for an Authorized Driver.
    /// Any role naming an owner counts as the owner; no roles is unknown.
    /// Any owner role wins; only an explicit `driver` role makes a driver.
    /// A role Riviamigo does not recognise leaves the access unknown, so an
    /// owner is never mistaken for a driver.
    pub fn from_roles<S: AsRef<str>>(roles: &[S]) -> Option<Self> {
        let roles: Vec<String> = roles
            .iter()
            .map(|role| role.as_ref().trim().to_ascii_lowercase())
            .collect();
        if roles.iter().any(|role| role.contains("owner")) {
            Some(Self::Owner)
        } else if roles.iter().any(|role| role == "driver") {
            Some(Self::Driver)
        } else {
            None
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Owner => "owner",
            Self::Driver => "driver",
        }
    }

    /// Read a role as stored in `vehicle_runtime_state.rivian_access`.
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "owner" => Some(Self::Owner),
            "driver" => Some(Self::Driver),
            _ => None,
        }
    }
}

/// The role the gated polls go by: the one Rivian reported, or a driver when
/// Rivian has not said and the vehicle's manager declared one. A declaration
/// never overrides a reported role, so an owner is never taken for a driver.
pub fn effective_access(
    reported: Option<RivianAccess>,
    declared_driver: bool,
) -> Option<RivianAccess> {
    reported.or(declared_driver.then_some(RivianAccess::Driver))
}

/// A background poll Rivian does not allow this account, skipped or just
/// refused.
#[derive(Debug, thiserror::Error)]
#[error("Rivian {operation} is not available to this account")]
pub struct OperationUnavailable {
    pub operation: &'static str,
    /// Rivian refused it just now; false when it was skipped without asking.
    pub refused: bool,
}

/// Whether `error` is a skipped or refused poll.
pub fn is_unavailable(error: &anyhow::Error) -> bool {
    error.downcast_ref::<OperationUnavailable>().is_some()
}

/// Record the account's role, or leave the stored one when Rivian did not
/// say. Failures are logged and ignored: the role only tunes logging and the
/// Charging page note. An owner role also withdraws any driver declaration.
pub async fn store_access(pool: &PgPool, vehicle_id: Uuid, access: Option<RivianAccess>) {
    let Some(access) = access else {
        return;
    };
    withdraw_declaration_for_owner(pool, vehicle_id, Some(access)).await;
    let result = sqlx::query(
        "INSERT INTO riviamigo.vehicle_runtime_state
             (vehicle_id, rivian_access, rivian_access_checked_at, updated_at)
         VALUES ($1, $2, now(), now())
         ON CONFLICT (vehicle_id) DO UPDATE
             SET rivian_access = EXCLUDED.rivian_access,
                 rivian_access_checked_at = now(),
                 updated_at = now()",
    )
    .bind(vehicle_id)
    .bind(access.as_str())
    .execute(pool)
    .await;
    if let Err(error) = result {
        tracing::warn!(
            vehicle_id = %vehicle_id,
            error = %error,
            "rivian account access update failed"
        );
    }
}

/// Rivian reported the owner: a driver declaration made for an earlier
/// account must not outlive it, so a later sign-in whose role read fails
/// never takes the owner for a driver.
async fn withdraw_declaration_for_owner(
    pool: &PgPool,
    vehicle_id: Uuid,
    access: Option<RivianAccess>,
) {
    if access != Some(RivianAccess::Owner) {
        return;
    }
    let result = sqlx::query(
        "UPDATE riviamigo.vehicles SET rivian_driver_declared = FALSE
         WHERE id = $1 AND rivian_driver_declared",
    )
    .bind(vehicle_id)
    .execute(pool)
    .await;
    if let Err(error) = result {
        tracing::warn!(
            vehicle_id = %vehicle_id,
            error = %error,
            "rivian driver declaration withdrawal failed"
        );
    }
}

/// Start over for credentials from a different sign-in: record the new
/// account's role (unknown when Rivian did not say) and forget what Rivian
/// refused the old one. Logged and ignored on failure, like [`store_access`].
pub async fn reset_for_new_credentials(
    pool: &PgPool,
    vehicle_id: Uuid,
    access: Option<RivianAccess>,
) {
    withdraw_declaration_for_owner(pool, vehicle_id, access).await;
    let result = sqlx::query(
        "INSERT INTO riviamigo.vehicle_runtime_state
             (vehicle_id, rivian_access, rivian_access_checked_at, updated_at)
         VALUES ($1, $2, now(), now())
         ON CONFLICT (vehicle_id) DO UPDATE
             SET rivian_access = EXCLUDED.rivian_access,
                 rivian_access_checked_at = now(),
                 rivian_unavailable_operations = '{}'::jsonb,
                 updated_at = now()",
    )
    .bind(vehicle_id)
    .bind(access.map(RivianAccess::as_str))
    .execute(pool)
    .await;
    if let Err(error) = result {
        tracing::warn!(
            vehicle_id = %vehicle_id,
            error = %error,
            "rivian account access reset failed"
        );
    }
}

/// What is stored for one poll: the role the account is taken to have (see
/// [`effective_access`]) and, when Rivian refused the poll, the stored time of
/// that refusal as text.
async fn load_state(
    pool: &PgPool,
    vehicle_id: Uuid,
    operation: &str,
) -> sqlx::Result<(Option<RivianAccess>, Option<String>)> {
    let row: Option<(Option<String>, bool, Option<String>)> = sqlx::query_as(
        "SELECT vrs.rivian_access, v.rivian_driver_declared,
                vrs.rivian_unavailable_operations ->> $2
         FROM riviamigo.vehicles v
         LEFT JOIN riviamigo.vehicle_runtime_state vrs ON vrs.vehicle_id = v.id
         WHERE v.id = $1",
    )
    .bind(vehicle_id)
    .bind(operation)
    .fetch_optional(pool)
    .await?;
    let Some((reported, declared_driver, refused_at)) = row else {
        return Ok((None, None));
    };
    let reported = reported.as_deref().and_then(RivianAccess::parse);
    Ok((effective_access(reported, declared_driver), refused_at))
}

/// A stored refusal time: RFC 3339 as written here, or PostgreSQL's own text
/// form. Anything else reads as no time, so the poll runs.
fn parse_refused_at(value: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(value)
        .or_else(|_| DateTime::parse_from_str(value, "%Y-%m-%d %H:%M:%S%.f%#z"))
        .ok()
        .map(|value| value.with_timezone(&Utc))
}

async fn mark_refused(pool: &PgPool, vehicle_id: Uuid, operation: &str, at: DateTime<Utc>) {
    let result = sqlx::query(
        "INSERT INTO riviamigo.vehicle_runtime_state
             (vehicle_id, rivian_unavailable_operations, updated_at)
         VALUES ($1, jsonb_build_object($2::text, $3::text), now())
         ON CONFLICT (vehicle_id) DO UPDATE
             SET rivian_unavailable_operations =
                     vehicle_runtime_state.rivian_unavailable_operations
                     || jsonb_build_object($2::text, $3::text),
                 updated_at = now()",
    )
    .bind(vehicle_id)
    .bind(operation)
    .bind(at.to_rfc3339())
    .execute(pool)
    .await;
    if let Err(error) = result {
        tracing::warn!(
            vehicle_id = %vehicle_id,
            operation,
            error = %error,
            "rivian unavailable operation update failed"
        );
    }
}

/// Record that Rivian answered `operation` for a request someone asked for,
/// such as a manual backfill, so its background poll stops being skipped.
pub async fn record_allowed(pool: &PgPool, vehicle_id: Uuid, operation: &str) {
    clear_refused(pool, vehicle_id, operation).await;
}

/// Forget what Rivian refused the account, so every poll runs at its next
/// turn. For when the account is no longer taken to be a driver's: the
/// manager turned the declaration off. The role read's note stays, because it
/// is about a different request and Settings uses it to offer the switch.
pub async fn forget_refusals(pool: &PgPool, vehicle_id: Uuid) {
    let polls: Vec<String> = operations::POLLS
        .iter()
        .map(|op| (*op).to_owned())
        .collect();
    let result = sqlx::query(
        "UPDATE riviamigo.vehicle_runtime_state
         SET rivian_unavailable_operations = rivian_unavailable_operations - $2::text[],
             updated_at = now()
         WHERE vehicle_id = $1",
    )
    .bind(vehicle_id)
    .bind(polls)
    .execute(pool)
    .await;
    if let Err(error) = result {
        tracing::warn!(
            vehicle_id = %vehicle_id,
            error = %error,
            "rivian unavailable operations reset failed"
        );
    }
}

async fn clear_refused(pool: &PgPool, vehicle_id: Uuid, operation: &str) {
    let result = sqlx::query(
        "UPDATE riviamigo.vehicle_runtime_state
         SET rivian_unavailable_operations = rivian_unavailable_operations - $2::text,
             updated_at = now()
         WHERE vehicle_id = $1",
    )
    .bind(vehicle_id)
    .bind(operation)
    .execute(pool)
    .await;
    if let Err(error) = result {
        tracing::warn!(
            vehicle_id = %vehicle_id,
            operation,
            error = %error,
            "rivian unavailable operation update failed"
        );
    }
}

/// Rivian answered the role read: forget that it once refused it.
pub async fn record_role_answered(pool: &PgPool, vehicle_id: Uuid) {
    clear_refused(pool, vehicle_id, operations::ACCOUNT_ROLE).await;
}

/// The role read failed with `error`. When Rivian refused it outright (the
/// "User is unauthenticated" a keyless driver account gets), note that so
/// Settings can suggest declaring the account a driver's. Returns true only
/// the first time, so the caller logs it once.
pub async fn record_role_refused(pool: &PgPool, vehicle_id: Uuid, error: &anyhow::Error) -> bool {
    if !is_refusal(error, None, operations::ACCOUNT_ROLE) {
        return false;
    }
    let result: sqlx::Result<Option<i32>> = sqlx::query_scalar(
        "INSERT INTO riviamigo.vehicle_runtime_state
             (vehicle_id, rivian_unavailable_operations, updated_at)
         VALUES ($1, jsonb_build_object($2::text, $3::text), now())
         ON CONFLICT (vehicle_id) DO UPDATE
             SET rivian_unavailable_operations =
                     vehicle_runtime_state.rivian_unavailable_operations
                     || jsonb_build_object($2::text, $3::text),
                 updated_at = now()
             WHERE (vehicle_runtime_state.rivian_unavailable_operations ->> $2::text) IS NULL
         RETURNING 1",
    )
    .bind(vehicle_id)
    .bind(operations::ACCOUNT_ROLE)
    .bind(Utc::now().to_rfc3339())
    .fetch_optional(pool)
    .await;
    match result {
        Ok(row) => row.is_some(),
        Err(error) => {
            tracing::warn!(
                vehicle_id = %vehicle_id,
                operation = operations::ACCOUNT_ROLE,
                error = %error,
                "rivian unavailable operation update failed"
            );
            false
        }
    }
}

/// Whether Rivian refused `error`'s request for `operation` on this account.
fn is_refusal(error: &anyhow::Error, access: Option<RivianAccess>, operation: &str) -> bool {
    let driver_refusal =
        access == Some(RivianAccess::Driver) && operations::REFUSED_TO_DRIVERS.contains(&operation);
    error
        .chain()
        .filter_map(|cause| cause.downcast_ref::<RequestError>())
        .any(|request| match request {
            RequestError::Denied { .. } => true,
            RequestError::Graphql { .. } => driver_refusal,
            _ => false,
        })
}

/// Whether a poll refused at `refused_at` is still skipped at `now`.
fn still_skipped(
    refused_at: Option<DateTime<Utc>>,
    now: DateTime<Utc>,
    access: Option<RivianAccess>,
    operation: &str,
) -> bool {
    let Some(at) = refused_at else {
        return false;
    };
    match skip_window(access, operation) {
        None => true,
        Some(window) => now < at + window && at <= now,
    }
}

/// Run a background poll unless Rivian recently refused it for this
/// account. `operation` is a stable key such as `charge_history`. Only for
/// background reads: a request someone asked for is never skipped.
pub async fn gated<T, F, Fut>(
    pool: &PgPool,
    vehicle_id: Uuid,
    operation: &'static str,
    run: F,
) -> Result<T>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = Result<T>>,
{
    // Reading the state is best effort: without it the poll simply runs.
    let (access, stored_refusal) = match load_state(pool, vehicle_id, operation).await {
        Ok(state) => state,
        Err(error) => {
            tracing::debug!(
                vehicle_id = %vehicle_id,
                operation,
                error = %error,
                "rivian account access state unavailable"
            );
            (None, None)
        }
    };
    let now = Utc::now();
    let refused_at = stored_refusal.as_deref().and_then(parse_refused_at);
    if still_skipped(refused_at, now, access, operation) {
        tracing::debug!(
            vehicle_id = %vehicle_id,
            operation,
            reason = "refused_for_account",
            "rivian poll skipped"
        );
        return Err(OperationUnavailable {
            operation,
            refused: false,
        }
        .into());
    }

    match run().await {
        Ok(value) => {
            if stored_refusal.is_some() {
                clear_refused(pool, vehicle_id, operation).await;
                tracing::info!(
                    vehicle_id = %vehicle_id,
                    operation,
                    "rivian poll available to this account again"
                );
            }
            Ok(value)
        }
        Err(error) if is_refusal(&error, access, operation) => {
            mark_refused(pool, vehicle_id, operation, now).await;
            tracing::info!(
                vehicle_id = %vehicle_id,
                operation,
                access = access.map(RivianAccess::as_str),
                error = %error,
                // Absent when the poll stays skipped until a refusal is cleared.
                retry_after_minutes = skip_window(access, operation).map(|window| window.num_minutes()),
                "rivian poll not available to this account"
            );
            Err(OperationUnavailable {
                operation,
                refused: true,
            }
            .into())
        }
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn graphql() -> anyhow::Error {
        RequestError::Graphql {
            operation: "getRegisteredWallboxes".into(),
            details: "Unexpected error occurred [INTERNAL_SERVER_ERROR]".into(),
        }
        .into()
    }

    fn denied() -> anyhow::Error {
        RequestError::Denied {
            operation: "GetChargingSchedule".into(),
            details: "User is unauthenticated [INTERNAL_SERVER_ERROR]".into(),
        }
        .into()
    }

    #[test]
    fn reads_the_role_rivian_lists() {
        assert_eq!(
            RivianAccess::from_roles(&["primary-owner"]),
            Some(RivianAccess::Owner)
        );
        assert_eq!(
            RivianAccess::from_roles(&["driver"]),
            Some(RivianAccess::Driver)
        );
        assert_eq!(
            RivianAccess::from_roles(&["driver", "owner"]),
            Some(RivianAccess::Owner)
        );
        assert_eq!(RivianAccess::from_roles::<&str>(&[]), None);
        // A role Riviamigo does not know is not taken for a driver.
        assert_eq!(RivianAccess::from_roles(&["account-holder"]), None);
        assert_eq!(
            RivianAccess::from_roles(&["admin", "driver"]),
            Some(RivianAccess::Driver)
        );
    }

    #[test]
    fn a_denial_is_a_refusal_for_any_account() {
        use operations::{CHARGING_SCHEDULE, LIVE_SESSION_HISTORY};
        assert!(is_refusal(&denied(), None, LIVE_SESSION_HISTORY));
        assert!(is_refusal(
            &denied(),
            Some(RivianAccess::Owner),
            CHARGING_SCHEDULE
        ));
        assert!(is_refusal(
            &denied().context("charging schedule sync"),
            Some(RivianAccess::Owner),
            CHARGING_SCHEDULE
        ));
    }

    #[test]
    fn a_graphql_error_is_a_refusal_only_for_a_read_rivian_refuses_drivers() {
        use operations::{CHARGE_HISTORY, LIVE_SESSION_HISTORY};
        let driver = Some(RivianAccess::Driver);
        assert!(is_refusal(&graphql(), driver, CHARGE_HISTORY));
        assert!(!is_refusal(
            &graphql(),
            Some(RivianAccess::Owner),
            CHARGE_HISTORY
        ));
        assert!(!is_refusal(&graphql(), None, CHARGE_HISTORY));
        // A driver may read live-session history; a passing fault there
        // must not skip it for a day.
        assert!(!is_refusal(&graphql(), driver, LIVE_SESSION_HISTORY));
        assert!(is_refusal(&denied(), driver, LIVE_SESSION_HISTORY));
        let network = anyhow::anyhow!("connection reset");
        assert!(!is_refusal(&network, driver, CHARGE_HISTORY));
    }

    #[test]
    fn a_declared_driver_stands_in_only_while_rivian_has_not_said() {
        use RivianAccess::{Driver, Owner};
        assert_eq!(effective_access(None, false), None);
        assert_eq!(effective_access(None, true), Some(Driver));
        assert_eq!(effective_access(Some(Driver), false), Some(Driver));
        // What Rivian reports wins: an owner is never taken for a driver.
        assert_eq!(effective_access(Some(Owner), true), Some(Owner));
    }

    #[test]
    fn only_an_outright_denial_of_the_role_read_is_noted() {
        use operations::ACCOUNT_ROLE;
        assert!(is_refusal(&denied(), None, ACCOUNT_ROLE));
        // A passing fault is not a refusal, on any account.
        assert!(!is_refusal(&graphql(), None, ACCOUNT_ROLE));
        assert!(!is_refusal(
            &graphql(),
            Some(RivianAccess::Driver),
            ACCOUNT_ROLE
        ));
    }

    #[test]
    fn reads_refusal_times_in_either_form() {
        let rfc = parse_refused_at("2026-12-14T01:20:17.307579+00:00").unwrap();
        let postgres = parse_refused_at("2026-12-14 01:20:17.307579+00").unwrap();
        assert_eq!(rfc, postgres);
        assert_eq!(parse_refused_at("yesterday"), None);
    }

    #[test]
    fn the_reads_rivian_refuses_drivers_stay_skipped_on_a_driver_account() {
        let at = Utc::now();
        let driver = Some(RivianAccess::Driver);
        for operation in operations::REFUSED_TO_DRIVERS {
            assert!(!still_skipped(None, at, driver, operation));
            // No timer ends the skip, however long ago it was refused.
            for later in [Duration::hours(2), Duration::hours(24), Duration::days(400)] {
                assert!(still_skipped(Some(at), at + later, driver, operation));
            }
        }
    }

    #[test]
    fn a_driver_accounts_other_polls_are_tried_again_after_a_day() {
        let at = Utc::now();
        let driver = Some(RivianAccess::Driver);
        let operation = operations::LIVE_SESSION_HISTORY;
        assert!(!operations::REFUSED_TO_DRIVERS.contains(&operation));
        assert!(!still_skipped(None, at, driver, operation));
        assert!(still_skipped(
            Some(at),
            at + Duration::hours(23),
            driver,
            operation
        ));
        assert!(!still_skipped(
            Some(at),
            at + Duration::hours(24),
            driver,
            operation
        ));
        // A refusal recorded in the future (a clock change) does not block.
        assert!(!still_skipped(
            Some(at + Duration::hours(1)),
            at,
            driver,
            operation
        ));
    }

    #[test]
    fn a_refused_poll_is_skipped_for_an_hour_on_other_accounts() {
        let at = Utc::now();
        for access in [None, Some(RivianAccess::Owner)] {
            for operation in operations::POLLS {
                assert!(still_skipped(
                    Some(at),
                    at + Duration::minutes(59),
                    access,
                    operation
                ));
                assert!(!still_skipped(
                    Some(at),
                    at + Duration::minutes(60),
                    access,
                    operation
                ));
            }
        }
    }

    #[test]
    fn every_poll_is_listed_so_a_refusal_can_be_forgotten() {
        for operation in operations::REFUSED_TO_DRIVERS {
            assert!(operations::POLLS.contains(operation));
        }
        assert!(!operations::POLLS.contains(&operations::ACCOUNT_ROLE));
    }
}
