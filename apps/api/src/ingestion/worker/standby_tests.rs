//! Standby from a power report to the state timeline (issue #290). Run with
//! `cargo test -- --ignored` and a disposable TimescaleDB `DATABASE_URL`.

use super::{
    blank_event, infer_vehicle_state, reconcile_state_period_tail, transition_state_period,
    upsert_latest_status, write_telemetry, PowerState,
};
use crate::services::charge_energy::db_tests::{seed_vehicle, test_pool};
use chrono::{Duration, Utc};

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn a_standby_report_is_stored_and_reconciled_without_relabeling_unknown() {
    let (_database, pool) = test_pool("riviamigo_standby_test").await;
    let vehicle = seed_vehicle(&pool).await;
    let start = Utc::now() - Duration::hours(1);

    let mut open = None;
    for (minutes, power) in [
        (0, PowerState::Ready),
        (10, PowerState::Unknown),
        (20, PowerState::Standby),
    ] {
        let mut event = blank_event(vehicle, start + Duration::minutes(minutes));
        event.power_state = Some(power);
        event.power_state_ts = Some(event.ts);
        write_telemetry(&pool, &event, None, None).await.unwrap();
        upsert_latest_status(&pool, &event).await.unwrap();
        // The last report reaches the timeline only through reconciliation.
        if minutes < 20 {
            open = transition_state_period(
                &pool,
                vehicle,
                open,
                infer_vehicle_state(&event),
                event.ts,
            )
            .await
            .unwrap();
        }
    }
    reconcile_state_period_tail(&pool, vehicle, open)
        .await
        .unwrap();

    let periods: Vec<(String, bool)> = sqlx::query_as(
        "SELECT state, ended_at IS NULL FROM riviamigo.vehicle_state_periods
         WHERE vehicle_id = $1 ORDER BY started_at",
    )
    .bind(vehicle)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        periods,
        vec![
            ("ready".to_owned(), false),
            ("unknown".to_owned(), false),
            ("standby".to_owned(), true),
        ]
    );
    let latest: Option<String> = sqlx::query_scalar(
        "SELECT power_state FROM riviamigo.vehicle_latest_status WHERE vehicle_id = $1",
    )
    .bind(vehicle)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(latest.as_deref(), Some("standby"));
}
