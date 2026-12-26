//! A re-sent drive mode must not replace a newer one.
//!
//! Parallax reports the drive mode only when it changes, and sends its last
//! report again after a reconnect. If it missed a change that the main feed
//! told of, that report is older than the mode already known.

use chrono::{DateTime, Utc};

use crate::models::telemetry::{DriveMode, TelemetryEvent};

/// When the newest known drive mode was reported, by either feed.
#[derive(Debug, Default)]
pub(super) struct ModeClock {
    newest: Option<DateTime<Utc>>,
}

impl ModeClock {
    /// Removes the drive mode of a re-sent snapshot, reported by the vehicle at
    /// `snapshot_source_at`, when a newer mode is known.
    pub(super) fn observe(
        &mut self,
        event: &mut TelemetryEvent,
        snapshot_source_at: Option<DateTime<Utc>>,
        received_at: DateTime<Utc>,
    ) {
        if matches!(event.drive_mode, None | Some(DriveMode::Unknown)) {
            return;
        }
        let at = snapshot_source_at.unwrap_or(event.ts).min(received_at);
        if snapshot_source_at.is_some() && self.newest.is_some_and(|newest| at < newest) {
            event.drive_mode = None;
            return;
        }
        self.newest = self.newest.max(Some(at));
    }
}

#[cfg(test)]
mod tests {
    use chrono::Duration;
    use uuid::Uuid;

    use super::*;

    /// The mode left after a report `minutes` from the start, in `clock`.
    fn seen(
        clock: &mut ModeClock,
        mode: DriveMode,
        minutes: i64,
        resent: bool,
    ) -> Option<DriveMode> {
        let start = DateTime::<Utc>::UNIX_EPOCH + Duration::days(20_000);
        let (at, now) = (
            start + Duration::minutes(minutes),
            start + Duration::hours(2),
        );
        let mut event = TelemetryEvent::empty(Uuid::nil(), if resent { now } else { at });
        event.drive_mode = Some(mode);
        clock.observe(&mut event, resent.then_some(at), now);
        event.drive_mode
    }

    #[test]
    fn a_resent_mode_gives_way_only_to_a_newer_one() {
        let mut clock = ModeClock::default();
        // The only report there is, as after a restart with the main feed down.
        assert_eq!(
            seen(&mut clock, DriveMode::Snow, 0, true),
            Some(DriveMode::Snow)
        );
        assert_eq!(
            seen(&mut clock, DriveMode::AllPurpose, 30, false),
            Some(DriveMode::AllPurpose)
        );
        assert_eq!(seen(&mut clock, DriveMode::Snow, 0, true), None);
        assert_eq!(
            seen(&mut clock, DriveMode::Sport, 40, true),
            Some(DriveMode::Sport)
        );
        // A live report is always taken, and an unknown mode proves nothing.
        assert_eq!(
            seen(&mut clock, DriveMode::Snow, 35, false),
            Some(DriveMode::Snow)
        );
        seen(&mut clock, DriveMode::Unknown, 90, false);
        assert_eq!(
            seen(&mut clock, DriveMode::Sport, 40, true),
            Some(DriveMode::Sport)
        );
    }
}
