//! The `ota.deployment.state` topic: the installed software, the OTA being
//! offered or installed, its progress, its schedule, and what is blocking it.
//!
//! The message layout follows the reverse-engineered `ota.proto` in
//! rivian-python-client (`rivian/parallax/proto/ota.proto`), and the decoded
//! meaning follows its `decode_deployment_state`: the firmware deployment is
//! reported (as the Rivian app does), and an update counts as in progress
//! only while the progress wrapper carries a deployment id.

use chrono::{DateTime, Utc};
use prost::Message as ProstMessage;
use serde::Serialize;
use sqlx::PgPool;
use uuid::Uuid;

use super::SCHEMA_VERSION;

pub(super) const DEPLOYMENT_STATE_TOPIC: &str = "ota.deployment.state";

const SOFTWARE_CATEGORY_FIRMWARE: i32 = 1;
/// Minutes in a day: `install_tod` counts minutes after local midnight.
const MINUTES_PER_DAY: i32 = 24 * 60;

#[derive(Clone, PartialEq, ProstMessage)]
pub(super) struct DeploymentState {
    #[prost(message, repeated, tag = "1")]
    pub deployment: Vec<Deployment>,
}

#[derive(Clone, PartialEq, ProstMessage)]
pub(super) struct Deployment {
    #[prost(int32, optional, tag = "1")]
    pub software_category: Option<i32>,
    /// The installed version.
    #[prost(message, optional, tag = "2")]
    pub version: Option<Version>,
    #[prost(string, optional, tag = "3")]
    pub deployment_id: Option<String>,
    /// The available OTA. Always sent; its deployment id only while an update
    /// is in flight.
    #[prost(message, optional, tag = "4")]
    pub progress_wrapper: Option<ProgressWrapper>,
}

#[derive(Clone, PartialEq, ProstMessage)]
pub(super) struct Version {
    /// year.week.number
    #[prost(string, optional, tag = "1")]
    pub version_string: Option<String>,
    #[prost(string, optional, tag = "2")]
    pub software_version_id: Option<String>,
    #[prost(int32, optional, tag = "3")]
    pub version_year: Option<i32>,
    #[prost(int32, optional, tag = "4")]
    pub version_week: Option<i32>,
    #[prost(int32, optional, tag = "5")]
    pub version_number: Option<i32>,
    #[prost(string, optional, tag = "6")]
    pub git_hash: Option<String>,
}

#[derive(Clone, PartialEq, ProstMessage)]
pub(super) struct ProgressWrapper {
    #[prost(string, optional, tag = "1")]
    pub deployment_id: Option<String>,
    /// The version being offered or installed.
    #[prost(message, optional, tag = "2")]
    pub target_version: Option<Version>,
    #[prost(int32, optional, tag = "3")]
    pub ota_type: Option<i32>,
    #[prost(message, optional, tag = "5")]
    pub progress: Option<Progress>,
    /// Epoch seconds; its meaning is not established, so it is not stored.
    #[prost(int64, tag = "6")]
    pub install_time: i64,
    /// Minutes after the vehicle's local midnight.
    #[prost(int32, optional, tag = "7")]
    pub install_tod: Option<i32>,
    #[prost(int32, tag = "8")]
    pub skip_count: i32,
    #[prost(bool, tag = "9")]
    pub skip_allowed: bool,
    #[prost(int32, tag = "10")]
    pub deployment_intent: i32,
    #[prost(bool, optional, tag = "11")]
    pub is_active: Option<bool>,
}

#[derive(Clone, PartialEq, ProstMessage)]
pub(super) struct Progress {
    #[prost(int32, optional, tag = "1")]
    pub phase: Option<i32>,
    /// The last install's result.
    #[prost(int32, tag = "2")]
    pub current_status: i32,
    #[prost(message, optional, tag = "3")]
    pub download_progress: Option<Progress100>,
    #[prost(message, optional, tag = "4")]
    pub install_progress: Option<Progress100>,
    #[prost(message, optional, tag = "5")]
    pub pending_reasons: Option<PendingReasons>,
    /// Seconds; counts down during the install countdown.
    #[prost(int32, tag = "6")]
    pub time_remaining: i32,
    #[prost(bool, tag = "7")]
    pub install_ready: bool,
    #[prost(int32, tag = "8")]
    pub status_acknowledge: i32,
    /// Minutes.
    #[prost(int32, tag = "9")]
    pub install_duration: i32,
}

#[derive(Clone, PartialEq, ProstMessage)]
pub(super) struct Progress100 {
    #[prost(int32, optional, tag = "2")]
    pub progress_percent: Option<i32>,
}

#[derive(Clone, PartialEq, ProstMessage)]
pub(super) struct PendingReasons {
    #[prost(bool, tag = "1")]
    pub active_mode: bool,
    #[prost(bool, tag = "2")]
    pub fast_charging: bool,
    #[prost(bool, tag = "3")]
    pub hv_batt_low: bool,
    #[prost(bool, tag = "4")]
    pub lv_batt: bool,
    #[prost(bool, tag = "5")]
    pub lv_temp_low: bool,
    #[prost(bool, tag = "6")]
    pub not_parked: bool,
    #[prost(bool, tag = "7")]
    pub other: bool,
    #[prost(bool, tag = "8")]
    pub transport: bool,
    #[prost(bool, tag = "9")]
    pub unplugged: bool,
    #[prost(bool, tag = "10")]
    pub camp_mode: bool,
}

/// One decoded `ota.deployment.state` frame, as stored and served.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub(super) struct OtaSample {
    pub status: Option<&'static str>,
    pub update_in_progress: bool,
    pub download_progress: Option<i32>,
    pub install_progress: Option<i32>,
    pub time_remaining_s: Option<i32>,
    pub install_duration_min: Option<i32>,
    pub install_time_of_day_min: Option<i32>,
    pub install_ready: Option<bool>,
    pub last_install_result: Option<&'static str>,
    pub deployment_intent: Option<&'static str>,
    pub pending_reasons: Vec<&'static str>,
    pub current_version: Option<String>,
    pub current_git_hash: Option<String>,
    pub available_version: Option<String>,
    pub available_git_hash: Option<String>,
}

fn phase_label(phase: i32) -> Option<&'static str> {
    Some(match phase {
        1 => "idle",
        2 => "ready_to_download",
        3 => "fault",
        4 => "connection_lost",
        5 => "install_countdown",
        6 => "preparing",
        7 => "downloading",
        8 => "ready_to_install",
        9 => "scheduled_to_install",
        10 => "awaiting_install",
        11 => "installing",
        12 => "install_success",
        13 => "download_failed",
        14 => "install_failed",
        _ => return None,
    })
}

fn install_result_label(status: i32) -> Option<&'static str> {
    Some(match status {
        1 => "install_success",
        2 => "install_failed",
        3 => "install_unable_to_start",
        _ => return None,
    })
}

fn deployment_intent_label(intent: i32) -> Option<&'static str> {
    Some(match intent {
        1 => "performance_upgrade",
        2 => "bug_fix",
        3 => "security_update",
        4 => "feature_addition",
        _ => return None,
    })
}

/// A label for a known enum value. Zero is "unspecified" and reads as not
/// reported; any other unknown value is skipped with a note so a capture
/// shows that Rivian added one.
fn enum_label(
    value: i32,
    label: fn(i32) -> Option<&'static str>,
    what: &str,
    notes: &mut Vec<String>,
) -> Option<&'static str> {
    if value == 0 {
        return None;
    }
    let found = label(value);
    if found.is_none() {
        notes.push(format!("skipped unknown OTA {what} {value}"));
    }
    found
}

fn text(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

/// A version string; `0.0.0` is Rivian's "none" sentinel.
fn version_string(version: Option<&Version>) -> Option<String> {
    text(version?.version_string.as_deref()).filter(|value| value != "0.0.0")
}

/// A git hash, lowercased like the vehicleState hashes. Blank or all-zero
/// values mean "not reported".
fn git_hash(version: Option<&Version>) -> Option<String> {
    text(version?.git_hash.as_deref())
        .filter(|hash| hash.chars().any(|c| c != '0' && c != '.'))
        .map(|hash| hash.to_ascii_lowercase())
}

fn percent(progress: Option<&Progress100>, what: &str, notes: &mut Vec<String>) -> Option<i32> {
    let value = progress?.progress_percent?;
    if (0..=100).contains(&value) {
        Some(value)
    } else {
        notes.push(format!("skipped out-of-range OTA {what} progress {value}"));
        None
    }
}

fn pending_reason_labels(reasons: &PendingReasons) -> Vec<&'static str> {
    [
        (reasons.active_mode, "active_mode"),
        (reasons.fast_charging, "fast_charging"),
        (reasons.hv_batt_low, "hv_batt_low"),
        (reasons.lv_batt, "lv_batt"),
        (reasons.lv_temp_low, "lv_temp_low"),
        (reasons.not_parked, "not_parked"),
        (reasons.other, "other"),
        (reasons.transport, "transport"),
        (reasons.unplugged, "unplugged"),
        (reasons.camp_mode, "camp_mode"),
    ]
    .into_iter()
    .filter_map(|(set, label)| set.then_some(label))
    .collect()
}

/// Decode one frame. `Ok(None)` when it carries no deployment; values outside
/// their documented ranges are skipped with a note rather than rejecting the
/// frame.
pub(super) fn decode_deployment_state(
    payload: &[u8],
    notes: &mut Vec<String>,
) -> Result<Option<OtaSample>, prost::DecodeError> {
    let message = DeploymentState::decode(payload)?;
    // Like the app, report the firmware deployment.
    let Some(deployment) = message
        .deployment
        .iter()
        .find(|deployment| deployment.software_category == Some(SOFTWARE_CATEGORY_FIRMWARE))
        .or_else(|| message.deployment.first())
    else {
        return Ok(None);
    };

    let mut sample = OtaSample {
        current_version: version_string(deployment.version.as_ref()),
        current_git_hash: git_hash(deployment.version.as_ref()),
        ..OtaSample::default()
    };
    let Some(wrapper) = deployment.progress_wrapper.as_ref() else {
        return Ok(Some(sample));
    };
    sample.update_in_progress = wrapper.deployment_id.is_some();
    sample.available_version = version_string(wrapper.target_version.as_ref());
    sample.available_git_hash = git_hash(wrapper.target_version.as_ref());
    sample.install_time_of_day_min = match wrapper.install_tod {
        Some(minutes) if (0..MINUTES_PER_DAY).contains(&minutes) => Some(minutes),
        Some(minutes) => {
            notes.push(format!(
                "skipped out-of-range OTA install time of day {minutes}"
            ));
            None
        }
        None => None,
    };
    sample.deployment_intent = enum_label(
        wrapper.deployment_intent,
        deployment_intent_label,
        "deployment intent",
        notes,
    );

    let Some(progress) = wrapper.progress.as_ref() else {
        return Ok(Some(sample));
    };
    sample.status = match progress.phase {
        Some(phase) => enum_label(phase, phase_label, "phase", notes),
        None => None,
    };
    sample.last_install_result = enum_label(
        progress.current_status,
        install_result_label,
        "install result",
        notes,
    );
    sample.download_progress = percent(progress.download_progress.as_ref(), "download", notes);
    sample.install_progress = percent(progress.install_progress.as_ref(), "install", notes);
    sample.time_remaining_s = Some(progress.time_remaining).filter(|seconds| *seconds >= 0);
    sample.install_ready = Some(progress.install_ready);
    sample.install_duration_min = Some(progress.install_duration).filter(|minutes| *minutes >= 0);
    sample.pending_reasons = progress
        .pending_reasons
        .as_ref()
        .map(pending_reason_labels)
        .unwrap_or_default();
    Ok(Some(sample))
}

/// Store one decoded frame. Samples are keyed by payload, so a state the
/// vehicle returns to (A, then B, then A again) moves the stored A forward to
/// its newest time; otherwise B would stay the newest sample.
pub(super) async fn insert_sample(
    pool: &PgPool,
    vehicle_id: Uuid,
    source_at: DateTime<Utc>,
    received_at: DateTime<Utc>,
    payload_hash: &[u8],
    sample: &OtaSample,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        r#"INSERT INTO timeseries.parallax_ota_samples
           (vehicle_id, source_at, received_at, payload_hash, status, update_in_progress,
            download_progress, install_progress, time_remaining_s, install_duration_min,
            install_time_of_day_min, install_ready, last_install_result,
            deployment_intent, pending_reasons, current_version, current_git_hash,
            available_version, available_git_hash, schema_version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
           ON CONFLICT (vehicle_id, payload_hash) DO UPDATE
           SET source_at = GREATEST(timeseries.parallax_ota_samples.source_at, EXCLUDED.source_at),
               received_at = GREATEST(timeseries.parallax_ota_samples.received_at, EXCLUDED.received_at)"#,
    )
    .bind(vehicle_id)
    .bind(source_at)
    .bind(received_at)
    .bind(payload_hash)
    .bind(sample.status)
    .bind(sample.update_in_progress)
    .bind(sample.download_progress)
    .bind(sample.install_progress)
    .bind(sample.time_remaining_s)
    .bind(sample.install_duration_min)
    .bind(sample.install_time_of_day_min)
    .bind(sample.install_ready)
    .bind(sample.last_install_result)
    .bind(sample.deployment_intent)
    .bind(&sample.pending_reasons)
    .bind(&sample.current_version)
    .bind(&sample.current_git_hash)
    .bind(&sample.available_version)
    .bind(&sample.available_git_hash)
    .bind(SCHEMA_VERSION)
    .execute(pool)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn version() -> Version {
        Version {
            version_string: Some("2026.36.1".into()),
            version_year: Some(2026),
            version_week: Some(36),
            git_hash: Some("0a1b2c3d".into()),
            ..Version::default()
        }
    }

    fn decode(message: DeploymentState) -> (Option<OtaSample>, Vec<String>) {
        let mut notes = Vec::new();
        let sample = decode_deployment_state(&message.encode_to_vec(), &mut notes).unwrap();
        (sample, notes)
    }

    fn one(deployment: Deployment) -> DeploymentState {
        DeploymentState {
            deployment: vec![deployment],
        }
    }

    #[test]
    fn idle_reports_the_installed_version_and_no_update() {
        let (sample, notes) = decode(one(Deployment {
            software_category: Some(SOFTWARE_CATEGORY_FIRMWARE),
            version: Some(version()),
            progress_wrapper: Some(ProgressWrapper {
                progress: Some(Progress {
                    phase: Some(1),
                    ..Progress::default()
                }),
                ..ProgressWrapper::default()
            }),
            ..Deployment::default()
        }));
        let sample = sample.unwrap();
        assert!(notes.is_empty());
        assert_eq!(sample.status, Some("idle"));
        assert!(!sample.update_in_progress);
        assert_eq!(sample.current_version.as_deref(), Some("2026.36.1"));
        assert_eq!(sample.current_git_hash.as_deref(), Some("0a1b2c3d"));
        assert_eq!(sample.install_ready, Some(false));
        assert_eq!(sample.pending_reasons, Vec::<&str>::new());
        assert_eq!(sample.last_install_result, None);
        assert_eq!(sample.deployment_intent, None);
    }

    #[test]
    fn downloading_counts_as_in_progress_with_a_deployment_id() {
        let (sample, _) = decode(one(Deployment {
            version: Some(version()),
            progress_wrapper: Some(ProgressWrapper {
                deployment_id: Some("uuid".into()),
                target_version: Some(Version {
                    version_string: Some("2026.40.0".into()),
                    git_hash: Some("9F8E7D6C".into()),
                    ..Version::default()
                }),
                progress: Some(Progress {
                    phase: Some(7),
                    download_progress: Some(Progress100 {
                        progress_percent: Some(42),
                    }),
                    ..Progress::default()
                }),
                ..ProgressWrapper::default()
            }),
            ..Deployment::default()
        }));
        let sample = sample.unwrap();
        assert!(sample.update_in_progress);
        assert_eq!(sample.status, Some("downloading"));
        assert_eq!(sample.download_progress, Some(42));
        assert_eq!(sample.install_progress, None);
        assert_eq!(sample.install_ready, Some(false));
        assert_eq!(sample.available_version.as_deref(), Some("2026.40.0"));
        assert_eq!(sample.available_git_hash.as_deref(), Some("9f8e7d6c"));
        assert!(sample.pending_reasons.is_empty());
    }

    #[test]
    fn ready_to_install_carries_schedule_intent_result_and_blockers() {
        let (sample, notes) = decode(one(Deployment {
            progress_wrapper: Some(ProgressWrapper {
                install_tod: Some(180),
                deployment_intent: 2,
                progress: Some(Progress {
                    phase: Some(8),
                    current_status: 1,
                    install_ready: true,
                    install_duration: 50,
                    time_remaining: 600,
                    pending_reasons: Some(PendingReasons {
                        not_parked: true,
                        unplugged: true,
                        ..PendingReasons::default()
                    }),
                    ..Progress::default()
                }),
                ..ProgressWrapper::default()
            }),
            ..Deployment::default()
        }));
        let sample = sample.unwrap();
        assert!(notes.is_empty());
        assert_eq!(sample.status, Some("ready_to_install"));
        assert_eq!(sample.install_time_of_day_min, Some(180));
        assert_eq!(sample.deployment_intent, Some("bug_fix"));
        assert_eq!(sample.last_install_result, Some("install_success"));
        assert_eq!(sample.install_ready, Some(true));
        assert_eq!(sample.install_duration_min, Some(50));
        assert_eq!(sample.time_remaining_s, Some(600));
        assert_eq!(sample.pending_reasons, vec!["not_parked", "unplugged"]);
        assert!(!sample.update_in_progress);
    }

    #[test]
    fn the_firmware_deployment_is_preferred() {
        let (sample, _) = decode(DeploymentState {
            deployment: vec![
                Deployment {
                    software_category: Some(2),
                    version: Some(Version {
                        version_string: Some("maps".into()),
                        ..Version::default()
                    }),
                    ..Deployment::default()
                },
                Deployment {
                    software_category: Some(SOFTWARE_CATEGORY_FIRMWARE),
                    version: Some(version()),
                    ..Deployment::default()
                },
            ],
        });
        assert_eq!(
            sample.unwrap().current_version.as_deref(),
            Some("2026.36.1")
        );
    }

    #[test]
    fn no_deployment_is_no_sample() {
        assert_eq!(decode(DeploymentState::default()).0, None);
    }

    #[test]
    fn unknown_and_out_of_range_values_are_skipped_with_a_note() {
        let (sample, notes) = decode(one(Deployment {
            progress_wrapper: Some(ProgressWrapper {
                install_tod: Some(MINUTES_PER_DAY),
                deployment_intent: 9,
                target_version: Some(Version {
                    version_string: Some("0.0.0".into()),
                    git_hash: Some("".into()),
                    ..Version::default()
                }),
                progress: Some(Progress {
                    phase: Some(99),
                    current_status: 7,
                    download_progress: Some(Progress100 {
                        progress_percent: Some(140),
                    }),
                    ..Progress::default()
                }),
                ..ProgressWrapper::default()
            }),
            ..Deployment::default()
        }));
        let sample = sample.unwrap();
        assert_eq!(sample.status, None);
        assert_eq!(sample.deployment_intent, None);
        assert_eq!(sample.last_install_result, None);
        assert_eq!(sample.download_progress, None);
        assert_eq!(sample.install_time_of_day_min, None);
        assert_eq!(sample.available_version, None);
        assert_eq!(sample.available_git_hash, None);
        assert_eq!(notes.len(), 5, "{notes:?}");
    }

    #[test]
    fn a_malformed_payload_is_rejected() {
        assert!(decode_deployment_state(&[0x0a, 0xff], &mut Vec::new()).is_err());
    }

    #[tokio::test]
    #[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
    async fn a_state_the_vehicle_returns_to_is_the_newest_sample() {
        use sqlx::postgres::PgPoolOptions;

        let database =
            crate::db::test_database::TestDatabase::create("riviamigo_parallax_ota_test").await;
        let pool = PgPoolOptions::new()
            .max_connections(2)
            .connect(database.url())
            .await
            .expect("connect");
        crate::db::migrations::run_current_migrations(&pool)
            .await
            .expect("migrate");
        let user_id: Uuid = sqlx::query_scalar(
            "INSERT INTO riviamigo.users (email, password_hash) VALUES ($1, 'test-only') RETURNING id",
        )
        .bind(format!("ota-test-{}@example.test", Uuid::new_v4()))
        .fetch_one(&pool)
        .await
        .unwrap();
        let vehicle_id: Uuid = sqlx::query_scalar(
            "INSERT INTO riviamigo.vehicles (user_id, rivian_vehicle_id, model, name)
             VALUES ($1, $2, 'R1T', 'Test truck') RETURNING id",
        )
        .bind(user_id)
        .bind(Uuid::new_v4().to_string())
        .fetch_one(&pool)
        .await
        .unwrap();

        let (sample, _) = decode(one(Deployment {
            version: Some(version()),
            progress_wrapper: Some(ProgressWrapper {
                deployment_id: Some("uuid".into()),
                install_tod: Some(180),
                deployment_intent: 3,
                progress: Some(Progress {
                    phase: Some(7),
                    download_progress: Some(Progress100 {
                        progress_percent: Some(42),
                    }),
                    pending_reasons: Some(PendingReasons {
                        unplugged: true,
                        ..PendingReasons::default()
                    }),
                    ..Progress::default()
                }),
                ..ProgressWrapper::default()
            }),
            ..Deployment::default()
        }));
        let sample = sample.unwrap();
        let now = Utc::now();
        let at = |minutes: i64| now + chrono::Duration::minutes(minutes);
        let other = OtaSample {
            status: Some("idle"),
            ..OtaSample::default()
        };
        // State A, then B, then A again with the same bytes.
        insert_sample(&pool, vehicle_id, at(0), at(0), b"a", &sample)
            .await
            .unwrap();
        insert_sample(&pool, vehicle_id, at(1), at(1), b"b", &other)
            .await
            .unwrap();
        insert_sample(&pool, vehicle_id, at(2), at(2), b"a", &sample)
            .await
            .unwrap();
        // An older re-send never moves a sample back.
        insert_sample(&pool, vehicle_id, at(-5), at(-5), b"a", &sample)
            .await
            .unwrap();
        let newest: (Vec<u8>, DateTime<Utc>) = sqlx::query_as(
            "SELECT payload_hash, source_at FROM timeseries.parallax_ota_samples
             WHERE vehicle_id = $1 ORDER BY source_at DESC LIMIT 1",
        )
        .bind(vehicle_id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(newest.0, b"a".to_vec());
        assert_eq!(newest.1.timestamp_micros(), at(2).timestamp_micros());
        sqlx::query("DELETE FROM timeseries.parallax_ota_samples WHERE payload_hash = 'b'::bytea")
            .execute(&pool)
            .await
            .unwrap();
        type StoredRow = (
            Option<String>,
            bool,
            Option<i32>,
            Option<i32>,
            Option<String>,
            Vec<String>,
        );
        let rows: Vec<StoredRow> = sqlx::query_as(
            "SELECT status, update_in_progress, download_progress, install_time_of_day_min,
                    deployment_intent, pending_reasons
             FROM timeseries.parallax_ota_samples WHERE vehicle_id = $1",
        )
        .bind(vehicle_id)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            rows,
            vec![(
                Some("downloading".into()),
                true,
                Some(42),
                Some(180),
                Some("security_update".into()),
                vec!["unplugged".to_string()],
            )]
        );
        pool.close().await;
    }
}
