# Backend Data Flow

## Audience

Backend contributors changing auth, ingestion, storage, or route behavior.

## Source Of Truth

This document is canonical for the high-level backend flow. Update it when the API runtime path or ingestion architecture changes materially.

## Flow Summary

1. User authenticates with Riviamigo through the auth routes.
2. Vehicle credentials and session state are stored by the API.
3. Per-vehicle ingestion workers maintain Rivian connectivity through WebSocket and supporting poll flows, with a watchdog that restarts a collector if the WebSocket stream goes silent while still holding the worker lock. The authenticated socket carries both `vehicleState` and the documented `chargingSession` subscription. A small one-shot `GetVehicleState` query at startup supplies a baseline for fields that have not changed since subscription.
4. Parsed telemetry updates a canonical `vehicle_latest_status` row using per-field Rivian timestamps so older partial payloads cannot overwrite fresher SoC, range, charge-state, or odometer values. The same row saves whether the vehicle backed into position (`facing_reversed`); the worker clears it after storing telemetry that can change it, and the next status read works it out from recent drive/reverse telemetry and saves it again (`services/vehicle_facing.rs`). The Health page reads the 12V, HV thermal, and OTA values from this row rather than from the newest telemetry row, because Rivian sends only changed fields and a newer row often holds just one of them. The OTA values include download and install progress, install readiness, duration, type, the raw install time, and the git hashes of the installed and available builds (migration 0056, forward-only). A git hash is stored in its own column and never stands in for a missing version, because Rivian sends a null for every unchanged field and a re-shipped build can arrive as a hash alone. Software history (`riviamigo.software_versions`) opens a new entry when the version changes, or when the version is unchanged but both the open entry's git hash and the reported one are known and differ (a re-shipped build); a known hash for an open entry without one fills it in. A hash counts only when the same frame also carries the version: a hash alone may belong to a build whose version has not arrived yet, and every (re)subscribe sends a full snapshot that records the hash with its version. `vehicle_latest_status.ota_ts` is the time of the newest frame carrying any OTA value (`ts` moves with every frame); Health serves it as `latest.ota_ts` and `/status` as `ota_ts`. Rivian's OTA statuses are TitleCase (`Downloading`, `Install_Countdown`); the backend stores them as sent and compares them without case. Parallax OTA samples are keyed by payload, so a state the vehicle returns to moves its stored sample forward to the newest time. The worker applies this rule in one transaction (`ingestion::worker::record_software_version`), and `backfill_software_versions` replays it over telemetry.
5. Supporting poll flows reconcile charging sessions and post-session history into canonical `charge_sessions`, preserving telemetry-backed windows as the public session timeline while storing Rivian aliases and API-only history as enrichment evidence. Canonical `vehicleState` owns charge lifecycle and UUID identity. Fresh, fixture-proven Parallax fields enrich power, curve, energy-breakdown, and time estimates; meaningful legacy `chargingSession` values update the provisional active-session projection before canonical finalization. Empty, stale, or terminal legacy frames never extend the live projection, and canonical termination deletes Redis state immediately. Final cost is computed only after the session has an authoritative end time. When the charging status goes quiet for 30 minutes, or when the vehicle shifts into drive/reverse while not actively charging (GNSS speed alone never closes a live session), the detector ends the session at its last charging sample, or at the highest later battery level if the battery kept rising while parked; non-positive wake-from-sleep `battery_level` dropouts (`<= 0%`) are ignored. Before pricing, `services::charge_window` trims a finished session to its active charging window. The start is the first measured power after an idle reading (never past the first telemetry battery-level rise). Otherwise it is just before the battery began rising, only when a reading at or shortly before the start shows the battery at that level, within one step, and never past the first measured power or charging state. The end is the later of the last measured power and the last battery-level rise, ignoring non-positive wake-from-sleep SoC dropouts, driving telemetry, and implausibly fast multi-step SoC rebounds (`> 400 kW` implied). It moves only when a later reading confirms the stop, and not when a charging state comes well after the end or the battery stands more than one step higher later in the window; on the measured-power path only a charging state that follows a non-charging one counts, since power shows a real resumption. A confirming reading is one of: power near zero; a charger status showing unplugged, done, or idle with no charge time left; shifting into drive/reverse or moving above 1 mph; or a battery reading late enough that continued charging would have raised it, and no more than one step higher. Readings up to 20 minutes either side of the window can show the starting level or confirm a stop, but never set an edge. When the window shrinks, the trim refreshes `soc_start`/`soc_end` (and telemetry-only `energy_added_wh`/`kwh_added`) plus `max_charge_rate_kw` from the trimmed window's evidence, raises an `ac`/`ac_l2` charger type when the shorter window's average rate proves a faster charger (DC from 20 kW, `charge_detector::DC_MIN_KW`) unless the Parallax charging status named the charger (`evse=1` AC, `evse=2` DC; that type wins on every write: the status update, the close upsert, the trim, the history merge, and duplicate merges), and marks the session checked only after it is repriced. At worker startup `services::charge_sessions::reconcile_charger_types` sets every finished session to its EVSE type and changes a stored AC type to DC when the session averaged 20 kW or more without one. Charge curve and readings queries (`services::charge_curve`) also filter out non-positive `battery_level` wake dropouts. Evidence is read across the detected window kept in `detected_started_at`/`detected_ended_at`, so a repeat check is stable, and the session only ever shortens. The session is marked in `charging_window_checked_at`; the worker checks older sessions in bounded batches at startup. A failed trim is logged and the session is still priced, and it stays unchecked so a later startup retries it.
6. API routes expose typed data to the frontend through `packages/types` and `packages/hooks`.
   A finished session's Rivian-reported energy is settled by `services::charge_energy` (migration 0057, forward-only) after the trim and before pricing, and again when a charging-history record merges into it. It stores `delivered_energy_kwh`, `energy_into_battery_kwh`, `energy_into_thermal_kwh`, `delivered_energy_source`, and `delivered_energy_observed_at`, and sets `kwh_added` to the delivered figure; `energy_added_wh` keeps the SoC-delta estimate. Sources, in order: (1) the Parallax `charge_session_breakdown` readings stored in `timeseries.parallax_charge_breakdown_samples`, used only when they reach within 15 minutes of the session's end; (2) the charging-history record's `totalEnergyKwh` (from `rivian_meta`), only when no other session overlaps that record's plug-in window; (3) the live `totalChargedEnergy`, less the total an earlier session with the same `live_session_started_at` already recorded. The breakdown is a running total per plug-in, not per session: a session's figure is the sum of the rises over its readings (those stamped with the session, plus unstamped ones from its start until 15 minutes after its end or the next session's start), counted from the newest reading before it within seven days; a drop of more than 0.05 kWh is a new Rivian session and counts from zero. A battery reading without a thermal share means no heating; the battery share is left unknown when a reading carrying it follows one that does not inside the same Rivian session. `charge_sessions.parallax_total_charged_kwh` remains the raw running total the live view shows. Neither the close upsert, the trim's telemetry-only energy refresh, nor recovery replaces a stored Rivian figure (settled source or live total) with the estimate. The worker settles older finished sessions once each, newest first, in up to 20 batches of 50 at startup (`delivered_energy_settled_at`), and reprices those whose figures changed; a failed session stays unsettled and is retried at the next start.
   A cost profile's session fee is charged once per physical plug-in (`services::cost`, migration 0058). Pricing a session reprices every automatically priced session on its plug-in, oldest first, in one transaction under a per-vehicle advisory lock; the fee goes to the first one at each profile with energy and a profile cost. Consecutive sessions share a plug-in when a connected `charger_status` was stored between them, or the Parallax running total carried on, and nothing shows an unplug: `chrgr_sts_not_connected`, a drive or reverse gear, or a drop in the running total. Without evidence each session is its own plug-in and keeps its fee. Code that deletes a session or moves it to another vehicle calls `recompute_after_session_removed`, so the fee can pass to the next top-up. After the energy settle at startup, the worker reprices sessions priced before 0058 once (`session_fee_per_plug_in_at`). Whatever prices a session also stores the fee inside the cost in `charge_sessions.session_fee_usd` (migration 0061): 0 for a rate without one, such as a top-up, and NULL where the cost is not from a rate (manual, free, network) or the fee is not known. After that one-time reprice the worker calls `fill_stored_session_fees`, which prices older sessions in memory with and without the fee and records it only when one of the two equals the stored cost; it never writes a cost.
   Charging frames rarely carry GPS, so a completed charge session without coordinates borrows the vehicle's last telemetry fix (within 12 hours before its start, else within 10 minutes after) before its saved place and address are matched. A six-hourly reconciler repeats this for trips and charge sessions that were missed: it recovers missing coordinates from telemetry (a trip's end never looks back past the trip's start), matches geofences, and reverse-geocodes the rest. Charge sessions whose location the user edited by hand (`location_override_mode` other than `automatic`) are never touched.
7. Completed trips enqueue an idempotent weather-enrichment job. The worker samples the exact route at endpoints and 15-minute intervals, derives rounded provider cells, batches Open-Meteo requests, stores `trip_weather_samples`, and updates the time-weighted `trips.outside_temp_c` summary used by trip and efficiency APIs.
8. `services::trip_drive_data::settle` then works out what the trip was like (migration 0065, forward-only) and stores it on the `trips` row: time-weighted battery cell temperature, seconds each cold limit was on, trailer, driver, and the navigation plan. It reads only stored rows for the trip's time span, so it can run again at any time; the history rebuild and a user dropping a correction both do. A failure is logged and never fails the trip. A trailer or driver with source `manual` is kept. The plan's energy is what is left on the leg to the next stop, while its distance is the whole leg. Parked at the end of a leg or charging, the vehicle still reports a few watt-hours left over, and a leg planned while parked keeps that leftover until a minute or three after setting off. Anything under 0.05 kWh is therefore no figure, at decoding and again when stored rows are read. A trip whose plan has none keeps that plan, with its time, charge levels, distance and comparison, and takes only the energy from the first later sample to the same stop that has one, within 10 minutes of the start. That figure is what was left by then, so the energy the battery level shows as used between the plan and that sample is added to it. A plan to the same stop from before the start that was only updated in the first two minutes counts from before the start, so the first miles are compared too. Once after startup the API settles again any saved trip still holding a leftover.

Trip boundaries come from `TripDetectorState` (`ingestion/trip_detector.rs`), which the live worker and the history replay in `rebuild_vehicle_history` both drive with fused samples. A trip starts on speed above 2 mph while power or gear says the vehicle is awake. It ends on the first of: sleep (at the park time when the vehicle had parked), more than five minutes since the vehicle last moved, or two minutes (`PARK_END_HOLD_SECS`) in park without moving. A park-ended trip's `ended_at` is the shift into park, and the hold is measured on the readings' own timestamps (a park reading older than the trip or more than 30 seconds before the last movement is ignored). The pending end is evaluated before an event is folded into the trip, so a late event closes the old trip first and may start the next one; the worker asks `trip_id_for` so that late row is not stamped with the closed trip. Vehicles that never report gear use only the sleep and five-minute rules.

Runtime feed health is separate from telemetry freshness. Authentication errors,
collector failures, degraded subscriptions, and a silent WebSocket can make the
feed unhealthy. A vehicle with collection paused reports a silent feed too;
the web app shows it as paused rather than unhealthy. Older battery, range, or
charging timestamps are reported as
field freshness diagnostics instead; parked vehicles are not expected to emit
continuous trip or charging telemetry.

Model year is a pure function of the VIN, so Riviamigo does not store it.
`GET /v1/vehicles` decodes `year` from `riviamigo.vehicles.vin` on every read.
The decoder validates the 17-character VIN alphabet and uses its alphabetic
seventh position to disambiguate the 2010-2039 tenth-position model-year codes;
a missing or undecodable VIN yields `year: null`. Enrollment saves the VIN from
Rivian's account `vin` field. Adding an already-enrolled vehicle, credential
renewal, and startup enrichment refresh the saved VIN when Rivian reports a
non-blank one and never clear a known VIN when Rivian omits it. Enrichment logs
`vehicle model year unavailable` without the VIN when no decodable VIN is on
record. Settings uses the year before battery-capacity presets when selecting
R1 generation (2025 onward is Gen 2); generation detection does not apply to
R2. An incompatible saved R1 capacity is preserved as a custom value with a
non-blocking hint rather than silently changing the battery-health baseline.

Telemetry is written to the `timeseries.telemetry` hypertable. The
`telemetry_1min` continuous aggregate incrementally materializes the prior
seven days once an hour, ending five minutes before the present. It remains a
real-time aggregate, so queries include the unmaterialized recent tail from
the hypertable. This keeps active dashboards and charge curves current without
running a refresh every five minutes. Do not stretch this policy to 12 hours or
daily: doing so makes dashboard reads carry an increasingly large raw-data
tail. `odometer_daily` has a separate hourly, materialized-only policy.

Optional outbound services are governed by `external_connection_settings`, not environment variables. Weather and Nominatim execute on the server. Basemap and Iconify browser requests terminate at authenticated same-origin proxy routes. Ownership fuel prices are fetched by the server into `fuel_price_months` when the Ownership endpoint is read and the stored series is more than a day old. The download runs in a background task after the claim, so the request serves the stored months at once and reports `refresh_pending`; the client polls until it lands and shows a toast when `refresh_failed`. A compare-and-set on the connection's `last_attempt_at` lets only one concurrent request start a download while the others serve the stored months; vehicle lookup is an authenticated proxy to fueleconomy.gov. The Ownership endpoint returns monthly usage, stored prices, and cost assumptions, and the web client builds the cost ledger from them. Custom endpoints are validated before storage, secrets are age-encrypted and write-only, and disabling a provider is enforced at the shared service seam.

Parallax collection runs as an integrated, isolated Tokio acquisition subsystem inside each production
vehicle worker. It opens its own allowlisted GraphQL WebSocket and writes normalized,
typed readings to the `timeseries.parallax_*` tables. The `ota.deployment.state` topic is decoded by `parallax::ota` (the firmware deployment, as the Rivian app reports it) into `timeseries.parallax_ota_samples`: phase, whether an update is in flight (a deployment id is present), download and install progress, time remaining, install duration and time of day, readiness, last install result, deployment intent, install blockers, and the installed and target versions with their git hashes. Health serves the newest sample as `extended_telemetry.ota`; it does not feed canonical telemetry or software history. A bounded channel also passes validated R2-relevant power, gear, GNSS (with speed and heading), navigation position fixes, odometer, closure, tire, and cabin readings to the canonical worker, where they enter latest status and telemetry history. The vehicle's planned route, stops, and arrival time (`navigation.navigation_service.trip_info`, and the arrival time in `trip_progress`) take a separate, memory-only path: `parallax::navigation` folds them into one state per vehicle and publishes it to `services::live_navigation`, a process-local hub the live WebSocket route subscribes to and sends as `{"type":"navigation"}` frames. That state never becomes a `TelemetryEvent`, so it cannot reach Redis, latest status, telemetry history, or a table, and a capture records only counts for it. The plan's numbers are the exception: `parallax::drive_data` stores the battery level, energy, distance, and duration to the next stop in `timeseries.parallax_trip_plan_samples`, and never a place. A route is shown only while the vehicle confirms it (a new route, or progress with a fresh position fix, within 15 minutes) and is cleared by the empty `trip_info` the vehicle sends when navigation ends. Parallax frames cannot create or end charge sessions. The collector never stores raw payloads, network identifiers, or credentials. Its failure cannot stall
the main telemetry worker. A silence watchdog re-sends the subscription after 60 seconds without a frame, or after two minutes without a fresh vehicle timestamp while legacy telemetry shows motion, and replaces the socket after two unanswered re-sends; while a parked vehicle answers only with snapshots, the silence window doubles up to ten minutes. Re-sent snapshots of change-only state topics are forwarded as current state with their original field timestamps, de-duplicated per topic once handled, and never refresh vehicle "last seen", add telemetry history rows, or move state periods; latest status takes them at their original timestamp. Rate-limited, unauthenticated, and unacknowledged connections start a hold in `ingestion::rivian_ws_backoff` that both Rivian sockets wait out before reconnecting. `parallax_collector_state.last_vehicle_reported_at` records the newest vehicle source timestamp, separate from `last_frame_at`. For R2 and legacy R2S models, trip detection joins recent power state with sparse GNSS fixes and may infer speed after two plausible moving segments; invalid, stale, and jumping fixes are rejected. The original telemetry values remain unmodified in storage. The API reads the normalized tables for the Health `charging.session.status` gates every Parallax charging-power write (`charging.session.power`, breakdown, and curve power), and its transition out of charging writes zero live power; it never starts or ends a charge session. Measured charging power is also stored as a series in `timeseries.parallax_charge_power_samples` (thinned to about 15 seconds, ending with a zero at the status transition) and as `power_kw` on `parallax_charge_breakdown_samples`; `services::charge_curve` reads both by vehicle and time window and prefers them over charging-graph points and over the energy-total and battery-level estimates. For R2 and legacy R2S models, trip detection joins recent power state with sparse GNSS fixes and may infer speed after two plausible moving segments; invalid, stale, and jumping fixes are rejected. The original telemetry values remain unmodified in storage. The API reads the normalized tables for the Health
page and Rivian-reported Parked Energy panel; the existing Phantom Drain
battery-change estimate remains an independent derived data source.
The subsystem is integrated and enabled by default, shares only the latest canonical active-session
context, and can be disabled for emergency rollback with `PARALLAX_ENABLED=false`.

`parallax::drive_data` also stores battery cell temperatures (`energy.high_voltage.battery_state`, `timeseries.parallax_battery_samples`) when they move by 0.5 °C or every five minutes, and hands the drive mode to the canonical worker. States that Rivian sends only when they change (the three cold limits, the trailer, and the active driver) go to `timeseries.vehicle_drive_state_changes` through `services::drive_state`, one row per change; a value holds until the next row for the same signal. `parallax` and `vehicle_state` rows are kept apart because either feed may be silent; where both report a signal, the newest row wins. A driver is a row in `riviamigo.vehicle_drivers`, keyed by a SHA-256 of the vehicle ID and the profile ID; the profile ID itself is never stored, logged, or captured.

`services::trip_drive_data::settle` works out a trip from these tables as it is saved. A held value is only as good as the feed that would have told of the next change, so `parallax::continuity` keeps track of that. The socket carries something at least every ten minutes, even from a sleeping vehicle; `parallax_collector_state.last_heard_at` records it, and a gap of 15 minutes or more means the feed was down. Every held Parallax state then gets a row without a value, dated to the start of the gap. When the feed is back, Rivian re-sends each state with the time it last changed: dated before the gap, it held all the way through and the row is removed; dated during the gap, the time before it stays unknown. A busy socket is not enough, because Rivian can go on re-sending old snapshots while the vehicle drives. If the main feed saw the vehicle move while Parallax told nothing new, that stretch counts as a gap too, from the last new report. Until the vehicle has been heard again, its Parallax states do not count at all. Where only one feed is down, the other one's value stands. A value reported again after ten minutes is stored again, so the feed that still speaks counts over one that has gone quiet. The main feed's cold limits are not marked this way: if that socket is down for a drive, the last value counts until it reports again, and trips since the change are then settled again.

The collector's heartbeat settles saved trips again when any of this changes what is known about them, and once an hour for the last three hours, in case a settlement failed. After a start it goes back to a day before the vehicle's last report. It looks back 30 days at most, spends at most two seconds per heartbeat, and never touches a user's correction.

Efficiency averages leave out trips with `trailer_connected` through one shared predicate, `routes::trip_tag_filter::without_towing`, which steps aside while a tag filter is active.

### Telemetry persistence gate

With `RIVIAN_SUPPRESS_DUPLICATE_TELEMETRY` on, `TelemetryPersistenceGate`
(`apps/api/src/ingestion/worker.rs`, position and speed rules in
`ingestion/worker/gnss_gate.rs`) decides which samples become telemetry rows.
The stored row is the event itself, never the merged state. Every position and
speed keeps its own timestamp:

- A reading is valid only if its time is within 10 minutes of the frame's
  arrival (`received_at`), the same bound `parallax.rs` puts on a fix time, so
  a stalled worker loop does not age queued fixes. A frame's own `ts` is not
  used: the parser sets it to the latest timestamp inside the frame, so a
  replayed reading never looks old next to it. Live data and Parallax (about 10
  s late at most) always pass; history import writes through its own path. A
  reading stripped for its age is logged at debug level with its age, at most
  once a minute per vehicle.
- A valid reading is new only if its time is later than the newest valid one
  already seen, stored or not (`newest_seen_fix_at`, `newest_seen_speed_at`,
  seeded at worker start from `riviamigo.vehicle_latest_status`, ignoring times
  more than 10 minutes ahead of now). Both clocks advance when the event is sanitized, so
  they move even with suppression off.
- Readings that are invalid or not new are removed before the gate and the
  write: position, altitude, bearing and fix time together, or speed alone. The
  bearing is kept only with a valid new position in the same frame. This drops
  the frozen position and zero speed that some vehicles (Authorized Driver and
  Gen 1 accounts) repeat in every legacy full-state frame, including one whose
  frozen time rolls over at midnight, once it is more than 10 minutes old. Trip detection, live status, and Redis
  read the original event.
- A new position becomes a row when at least 5 s of fix time have passed since
  the last stored fix, and the vehicle is moving (above 2 mph, or 25 m or more
  from the stored position when no speed is reported) or stopped but 100 m or
  more away, which skips garage multipath. The first stopped fix after a stored
  moving one is always stored (after the 5 s gap), so the place the vehicle
  parked is recorded. Rows from other sources never block a fix. Activity mode does not affect positions.
- A Parallax cabin frame (`comfort.cabin.cabin_temperatures`) with a cabin
  reading becomes a row whenever its time is later than the last one this
  worker stored, in any activity mode and even if the value is unchanged. The
  topic carries cabin, driver and outside temperatures only. The marker moves
  only after a successful write, and is empty after a restart. A failed write
  is not retried: the sample stays eligible, but the collector passes an
  identical frame on only once, so normally the next sample is the next row.
  These rows leave the merged state and the driving, charging
  and parked baselines alone. Legacy frames that carry a cabin temperature
  use the normal rules, because another field can give an old value a new
  frame time.
- Other fields keep their rules: immediate changes (power, gear, odometer,
  closures, and so on), and while driving a speed change of 1 mph or a battery
  change of 0.1 % at least 5 s after the last stored row.

### Lock ordering

`LockClock` (`ingestion/worker/lock_clock.rs`) runs before live publishing,
latest status and the gate. It removes a door, frunk, liftgate, tailgate,
tonneau or side-bin lock reading that is older than the newest one this worker
has seen for the same lock. A legacy reading is dated by its own `timeStamp`, a
re-sent Parallax snapshot by its source time, and any other reading by its
frame. Locks are never compared with gear, power or door reports. A removed
reading is not written to history.

A drive mode in a re-sent Parallax snapshot is removed the same way when either
feed has reported a newer one (`worker/mode_clock.rs`).

Readings are ordered by that source time, also when it is ahead of a slow server
clock. An unlock is accepted too when it is no older once both times are capped
at their arrival, so a lock dated ahead cannot hold it off. A locked reading
more than 30 s ahead is shown but does not advance the clock. The reverse is not
corrected: after an unlock dated up to 30 s ahead by mistake, a lock dated
before it is ignored and the lock shown unlocked until the next lock change.
A slow server clock can also let a delayed older unlock replace a newer lock
until that lock is reported again. Keep the server clock synchronized: if it is
more than 30 s slow, locked readings count as dated too far ahead, and an older
one that arrives late can replace a newer unlock.

The clock is in memory. A new worker seeds it from the last seven days of
history, and only for locks whose stored status is unlocked, with the time the
unlock was first recorded. That is the time of the whole row, so a lock reported
just before it can be ignored and the lock shown unlocked until the next lock
change. A stored *locked* value is not seeded, because the same looseness could
hide a real unlock. After a restart an older unlock can therefore still replace
a stored lock, and an unlock that is missing from history (learned only from a
re-sent snapshot, or older than seven days) is not protected.

The combined `doors_locked` value needs all four doors. Where the web app's live
and stored values of a lock differ, it weighs the stored status against that
lock's own live report, not against the newest live frame:

- The live value stands if the stored status arrived before the report, or is
  dated before it (the server has not stored it yet).
- Otherwise the stored value stands if its request started at least ten seconds
  after the report arrived.
- In between, the order is unknown and the lock is shown unlocked.

Doors, windows, and gates that differ are settled the same way
(`settleClosures`), by the time of each one's own report on both sides: the live
frame's, and the stored `field_availability.last_seen_at`. A changed closure is
always written to history, so that time is the stored value's own.

- The newer report wins. A live frame older than the one shown is ignored.
- With equal, missing, or impossible times the order is unknown and it is shown
  open.
- A stored *open* also stands over a newer live *closed* once the server has
  answered after that report and handled something newer, because an opening
  learned from a re-sent snapshot has no history row of its own. A closing
  learned that way does not clear a live *open*: it stays shown open until that
  closure is reported again or the page is reloaded.
- A movement ("Opening…") is forgotten when the live socket drops, because its
  end is sent only once.

`doors_locked` is then worked out from the lock result. When the live socket
reconnects, the web app reads the stored status again, at most every ten
seconds. One limit remains: a re-sent snapshot is published live with the time
it was learned but stored under its source time, so until a later event is
stored its live value stands over the stored one.

### Vehicle state periods

`vehicle_state_periods.state` is one of `drive`, `charging`, `ready`, `sleep`,
`standby`, `offline`, `updating` or `unknown` (check constraint, migration
0060). `standby` comes only from an explicit power report (Parallax power state
2, or the legacy string); charging, an install and an explicit offline report
win over it. `unknown` is a reported power value that is not recognized.
Periods recorded as `unknown` before 0060 are kept, and `rebuild_vehicle_history`
does not relabel them because the stored telemetry says `unknown` too.

### Rivian account access

The account's role on each vehicle (`owner` or `driver`) is read from Rivian
at sign-in and at each worker start and stored in
`vehicle_runtime_state.rivian_access`. Only a refusal at sign-in is noted
for Settings and the Charging page to ask about; the worker's role read only
logs one, because an owner's long-running session can drift into the same
refusal. When Rivian refuses that read (a
keyless driver account), a role the vehicle's owner or a manager declared in Settings
(`vehicles.rivian_driver_declared`) stands in until Rivian reports one.
Background reads (vehicle-state
baseline, vehicle details, wallboxes, charge history including the first-start
backfill and post-session syncs, live session history, charging schedule) run
through `rivian_poll::account_access::gated`: a read Rivian refuses for the
account is skipped, and the refusal never counts as a sign-in failure. On a
driver account the five reads Rivian refuses drivers stay skipped until the
login is refreshed, the declaration is withdrawn, or Rivian reports an owner;
any other refused read is retried after an hour (24 hours on a driver
account). See
[`../rivian-auth.md`](../rivian-auth.md#account-roles-and-refused-requests).

## Major Backend Areas

- `apps/api/src/routes`
  Public HTTP surface.
- `apps/api/src/ingestion`
  Rivian auth integration, WebSocket/poll workers, parser, detector logic.
- `apps/api/src/services`
  Shared backend business logic.
- `apps/api/src/models`
  DB-facing types and helpers.
- `apps/api/migrations`
  Schema evolution.

## Operational Rules

- New env vars must be reflected in `compose/.env.full.example`, the short Compose template when needed, and any relevant user-facing docs.
- New routes or route removals must update the relevant developer docs and any public-facing API references.
- Changes to auth, ingestion, or backup behavior must update runbooks if maintainers will need new recovery steps.

## Adjacent Docs

- [`../rivian-auth.md`](../rivian-auth.md)
- [`../api-access.md`](../api-access.md)
- [`../security.md`](../security.md)
- [`overview.md`](./overview.md)
