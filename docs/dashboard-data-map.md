---
title: Dashboard data map
description: Trace dashboard needs through telemetry, storage, API, and presentation ownership.
slug: /reference/dashboard-data-map/
---

# Dashboard data map

This document tracks what the dashboards need, what TeslaMate-style EV logging commonly shows, what Rivian appears to expose, and what Riviamigo currently stores.

Sources:

- Rivian vehicle state reference: https://rivian-api.kaedenb.org/app/vehicle-info/vehicle-state/
- Rivian websocket subscription reference: https://rivian-api.kaedenb.org/app/vehicle-info/subscriptions/
- Rivian vehicle image reference: https://rivian-api.kaedenb.org/app/vehicle-info/vehicle-images/
- TeslaMate car summary reference: https://deepwiki.com/teslamate-org/teslamate/4.3-car-summary-display
- Unofficial Rivian Home Assistant integration: https://github.com/bretterer/home-assistant-rivian
- Home Assistant Rivian entity definitions: `.codex_tmp/home-assistant-rivian/custom_components/rivian/const.py`
- Home Assistant Rivian image coordinator: `.codex_tmp/home-assistant-rivian/custom_components/rivian/coordinator.py`
- Rivian Python client image query: `.codex_tmp/rivian_python_client_2_0_0/rivian/rivian.py`

## Dashboard inventory

| Dashboard | Widgets | Primary data source | Current status |
| --- | --- | --- | --- |
| Dashboard | total miles, trips, energy, efficiency, SoC chart, efficiency trend | latest telemetry, trips, charges | Total miles now uses live odometer; efficiency waits for completed trips. |
| Battery | current SoC, estimated range, phantom drain, capacity health, SoC/range/drain/degradation charts | latest telemetry plus validated parked periods from the idle-drain route | Phantom Drain rate is duration-weighted from validated parked periods; current SoC/range use latest vehicle status; capacity falls back to latest usable kWh. |
| Efficiency | avg Wh/mi, best/worst bands, efficiency by mode, trend, temp bins, average-speed and trip-length bands, average trip speed, average outside temperature, overall efficiency including parked energy | completed trips plus route-aware trip weather samples | Overall efficiency is the battery-level change over the range plus the energy charged into the battery, over trip miles. Outside temperature is a time-weighted vehicle/Open-Meteo summary shared with the trip timeline. |
| Charging | energy, cost, sessions, charge mix, energy and cost by day/week/month, charging curve trend | charge session detector and charging curve samples | Charging charts use a dedicated daily chart-series endpoint and a session-aware curve-analysis path; daily totals and stacked session composition share the filled charging-bar visual; session and cross-session curves share `services::charge_curve`, which takes measured Parallax charging power first and estimates power from the energy total or battery level only where no measured reading covers a point. |
| Trips | trip list, route map, distance by day/week/month, tire-pressure/trip timeline, synchronized detail charts, speed, elevation, signed net power | completed trip detector, persisted route previews, full-density tire-pressure telemetry, adaptive telemetry samples, SoC/capacity telemetry | Map requests use one bounded route dataset; the tire-pressure timeline uses `GET /v1/trips/tire-pressure-timeline` for raw nullable PSI samples plus every overlapping trip interval. Interval lanes are spatial only and clicking a bar opens the trip. Detail requests use one columnar sample payload and canvas charts. Drive power uses direct fields when available, otherwise a bounded SoC-derived estimate with provenance and coverage metadata. |
| Settings Raw Data | bounded telemetry lanes, searchable normalized records, per-field coverage, selected-record inspection, and owner/manager-only retained inbound events | bucketed Timescale telemetry for dense views, compatibility raw records for detail, plus short-lived Rivian websocket payload retention | Use lanes for history visualization and the normalized record path for search/detail; original payloads are troubleshooting evidence, not a stable dashboard contract. |

## Full-density dashboard time-series rule

Dashboard time-series charts and sparklines return every retained normalized
telemetry, trip, or charge-session point in the selected range. They must not
silently switch to minute/hour/day/week averages or impose a display-point cap.
The typed batch and chart routes remain the only delivery seams; raw-event JSON
is still a troubleshooting contract, not a dashboard data source. Where older
raw history is unavailable, a chart may use the highest-resolution retained
aggregate and must retain its source provenance.

Intentional aggregation remains valid when it is the chart's meaning: charging
and Phantom Drain bars use local days, while drive-mode and temperature charts
use categories/bins. Trip-detail charts retain their 10-second synchronized
telemetry contract.

The `tire-pressure-trips` chart is an explicit full-density exception to
display filtering: it keeps each retained timestamp and each tire value,
including nulls, so short pressure drops and sensor gaps remain visible. The
API returns canonical PSI; the renderer converts values and the configured
target line to the user's PSI/kPa preference. Trip intervals use
timeframe-overlap filtering and carry route labels, duration, distance, and
tags.

## Account-scoped dashboard preferences

Chart-picker favorites are account data, not browser state. The authenticated
`GET`/`PUT /v1/auth/preferences/chart-favorites` endpoints read and update the
`user_preferences.dashboard_chart_favorites` JSON object. Each entry is keyed
by dashboard slug, dashboard config ID when present, and widget ID, so a user
can choose different defaults for different dashboard copies while retaining
the choice across browsers and sessions. Managed chart catalogs may gain new
definitions during an upgrade; a saved favorite remains the initial chart when
it is still present in the catalog. `PUT` with a null or missing `chart_id`
removes the entry, and the widget follows its configured default chart again.

Hidden notices are account data too. `PUT /v1/auth/preferences/dismissed-notices`
with `{ "notice": "<notice>:<vehicle id>", "dismissed": true }` hides a notice
for the signed-in user on every device, and `"dismissed": false` shows it
again. `GET /v1/auth/preferences` returns the `dismissed_notices` object, keyed
the same way, with when each notice was hidden; hiding one again keeps the
first time. Only the notices the API lists (`rivian-driver-account` and
`rivian-role-unknown`, the Charging page's account notes) and only vehicles the
user can see are accepted: others get 422 and 403. The object lives in
`user_preferences.dismissed_notices` (migration 0054).

What a user picks on a chart's own switch, the view of **Efficiency by
Temperature** or the period of **Energy Charged**, **Charging Cost** and
**Daily Driving**, is account data too. `PUT /v1/auth/preferences/chart-picks`
takes `{ "key": "view:<chart>", "authored": "bar", "value": "bar-line" }` or a
`period:<chart>` key with `day`, `week` or `month`, and returns every pick in
`chart_picks`, from `user_preferences.chart_picks` (migration 0067). `authored`
is the chart's default at the time: once an editor changes that default, the
pick no longer counts. Other keys and values get 422.

The Trips page's **Charts** or **Map** choice is account data too.
`PUT /v1/auth/preferences/trips-view` with `{ "trips_view": "charts" }` or
`"map"` saves it for the signed-in user and answers with the same body; any
other value gets 422. `GET /v1/auth/preferences` returns it in `trips_view`,
from `user_preferences.trips_view` (migration 0063, `map` by default). The
web app shows the map when an older API leaves the field out.

So is how the Overview shows the vehicle's doors and tires (**Settings >
Appearance > Doors and tires on Overview**).
`PUT /v1/auth/preferences/overview-vehicle-style` with
`{ "overview_vehicle_style": "chips" }` or `"labels"` saves it for the
signed-in user and answers with the same body; any other value gets 422.
`GET /v1/auth/preferences` returns it in `overview_vehicle_style`, from
`user_preferences.overview_vehicle_style` (migration 0064, `chips` by default).
The web app shows the corner chips when an older API leaves the field out.

Table layouts (**Settings > Tables**) are account data as well.
`PUT /v1/auth/preferences/table-layouts` takes
`{ "table_id": "trips", "layout": { "columns": [{ "id", "visible" }], "sort": { "column_id", "desc" } } }`
and `"layout": null` goes back to the app default. `GET /v1/auth/preferences`
returns them in `table_layouts`, keyed by table id, from
`user_preferences.table_layouts` (migration 0059). The API accepts only the
tables it lists, needs at least one visible column, and checks column ids for
shape only (422 otherwise); the web app ignores a saved column it no longer has
and shows a new one at its default. The tables and their columns are defined
once, in `packages/ui/src/tables/tableCatalog.ts`.

Deleting a personal chart removes the account's favorites that name its slug
unless a bundled chart with that slug remains, and migration 0052 pruned the
favorites that earlier deletions left behind.

## TeslaMate parity targets

### Charging energy semantics

- A session's `kwh_added` (the API's `energy_added_kwh`, the summary's
  `total_kwh` and every energy chart) is Rivian's delivered energy when Rivian reported
  one (`delivered_energy_kwh`, migration 0057), and otherwise the
  state-of-charge estimate (`energy_added_wh`: SoC change × pack capacity). The
  session list and detail also return `delivered_kwh`, `into_battery_kwh`,
  `thermal_kwh`, `vehicle_kwh` (delivered − battery − thermal, never negative),
  `estimated_battery_kwh`, `energy_source` (`parallax`, `rivian_history`,
  `rivian_live`, or `soc_estimate`; describes `energy_added_kwh`) and
  `charge_efficiency_pct`.
- Charge Efficiency (`/v1/charging/summary` and `/v1/battery/health`
  `charging_efficiency_pct`) is Σ into-battery ÷ Σ delivered over the sessions
  where Rivian reported both, and `null` otherwise (and for a session whose
  battery share exceeds its delivered energy). It is never derived from the SoC
  estimate or the integrated power total, so it cannot read a forced 100%.
- The summary also returns `total_delivered_kwh` (Σ Rivian delivered, the
  **Energy Delivered** card in the picker, and the value of **Total Energy**), `delivered_session_count`,
  `total_into_battery_kwh` (Σ Rivian into-battery, plus the SoC estimate for
  sessions without a Rivian battery figure: the **Into Battery** card in the picker, and the second line of **Total Energy**),
  `estimated_into_battery_kwh` (that estimated part, `null` when none), and
  `into_battery_session_count`. `charging_cycles` and the Battery page's
  energy added count energy into the battery (Rivian's figure, else the
  estimate), not delivered energy. `charging_cycles` is rounded down;
  `charging_cycles_exact` is the same figure unrounded, which a card reads when
  its `decimals` option is 1 or more.
- While a session is open, the list and detail return in `delivered_kwh` this
  session's share of Rivian's running totals so far, never the plug-in's whole
  running total. `total_energy_used_kwh` is Σ delivered where
  reported, else the larger of the session energy and integrated power.
- Charging costs are priced on the delivered figure when there is one, and on
  the SoC estimate otherwise; Ownership's charged kWh follows the same order.
  Time-of-use pricing spreads energy over the session's power readings; when
  Rivian reported the delivered figure, those readings are scaled so they add
  up to it, keeping when the energy flowed.

### Range summary semantics

`GET /v1/dashboard/overview/{vehicle_id}/range-summary`
(`routes/overview/range_summary.rs`, `useOverviewRangeSummary`) is what the
Overview's stat rows did over the selected range:

- **Drive modes** and **speed** come from completed trips, each counted whole in
  the range it started in and under its most-used mode. Trips without a mode are
  `unknown`. Average speed is miles over the trips' start-to-end time, stops
  included; top speed skips trips saved without speed readings. Imported history
  makes no trips, so it has neither.
- **Altitude** and **cabin temperature** are the lowest and highest stored
  readings, imported ones included. Readings outside -1,000 to 20,000 m and -80
  to 100 °C are skipped.
- **Average cabin temperature** covers only the time the vehicle was awake and
  reporting one (`covered_minutes`). Each 5-minute period with a reading counts
  once, at that period's own average. Every distinct Parallax cabin sample is
  stored, so averaging rows would let a burst of samples outweigh hours of
  slower ones. The cost is that a reading stands for one period only: a long
  park with few reports weighs little.
- **Software** is the version running now, plus others whose install was seen in
  the range. `first_recorded` marks the oldest version on record, which may have
  been installed before it was first seen.

It scans the vehicle's telemetry between the range's bounds once, on the
`(vehicle_id, ts)` index. `telemetry_1min` cannot answer it: it has no altitude,
averages the cabin's extremes away, and is not refreshed for rows that arrive
more than seven days late.

`GET /v1/charging/summary/details` (`routes/charging/summary_details.rs`,
`useChargingSummaryDetails`) is what is behind the charging cards. It reads the
same rows as `/v1/charging/summary` (`charging_sql::SUMMARY_SESSIONS`), so its
values equal the cards'. When sessions tie, the newest is named. Its energy
totals cover only the sessions Charge Efficiency counts, so they can be smaller
than **Total Energy**.

Both hooks fetch only while their `enabled` argument is true.

### Charging chart semantics

- `Energy Charged` (`charging-weekly-energy`) draws one bar per local day, week (from Sunday), or month of session starts, stacked into battery, battery heating, and vehicle use where Rivian reported the split and `Not split` elsewhere. Its charge efficiency covers only sessions with both figures, as the Charge Efficiency card does.
- `Charging Cost` (`charging-cost`) uses the same bars for the stored session cost, grouped `home` (`is_home`, whatever the charger), `away_ac`, `dc`, or `unknown`. The average per kWh divides by the energy of priced sessions only, and the tooltip counts sessions with no cost. Its session-fee line adds up `session_fee_usd` and counts the sessions that carry one, which is one per plug-in; sessions whose fee is not known (NULL) are left out. Both charts read `daily_sessions` from the chart-series endpoint, so one request serves both.
- `Daily Driving` (`daily-driving`, source `trips.daily`) reads `GET /v1/trips/daily`: completed trips summed per local start day. Each day also carries `trips`, its trips in start order (`started_at`, `distance_miles`, 0 where none was recorded), from the same rows and filters as the totals. By day, the chart cuts each bar into them in the theme's trip colors (`TRIP_COLORS`), unless a color other than the accent was picked for the series or the server sends no `trips`. Averages for a week or month are derived from its totals, never averaged from daily averages. Selecting a bar, or dragging across several, narrows the `from`/`to` sent to `GET /v1/trips` and `GET /v1/trips/map` to those periods in the app timezone, clipped to the page range.
- `Energy Cost per Mile` (`cost-per-mile`, source `trips.cost-per-mile`) and the card of the same name read `GET /v1/trips/cost-per-mile` (`routes/trips/cost.rs`, `useDrivingCost`). It returns parts per local day, never a finished figure: miles and energy of trips with an efficiency (trailers included), parked energy from the phantom-drain periods, and cost and energy of priced sessions, plus the price of the last priced charge before the range. `packages/ui/src/lib/costPerMile.ts` turns them into the card, the bars, and custom-chart rows, so they agree. A tag filter narrows the trips and leaves parked energy out (`parked_included: false`).
- `Daily Charge Sessions` (`charging-sessions-energy`) is a daily stacked bar chart. Each local start-date bar is composed of AC, DC, and Unknown session groups, with legend, grouped hover details including the sum of recorded USD costs per charger type, and optional day selection for the charging table (`session_day_local`; days dragged across narrow its `from`/`to`).
- `DC Charging Curve Trend` uses only completed, non-home sessions canonically classified as DC. It shows every telemetry-backed session/SoC point, collapsing only duplicate readings from the same session at the same exact SoC. Evidence points fade from accent orange at lower power to green at higher power. The in-chart trend control can show a smooth local observed regression or a local upper-quartile best-observed regression, or hide that line entirely. Direct Rivian kW is preferred; when unavailable, power is derived from observed SoC change and elapsed time. Saved Rivian curve points with interpolated SoC remain visibly marked as estimated history and never affect either summary.
- The period charts share `PeriodBarChart`; `Daily Charge Sessions` keeps its own per-session segments because it answers a different question and filters the table.

TeslaMate-style dashboards generally cover these data families:

| Family | Example metrics | Rivian candidate fields | Riviamigo status |
| --- | --- | --- | --- |
| Live battery | SoC, rated/estimated range, charge limit, usable capacity, cell chemistry | `batteryLevel`, `distanceToEmpty`, `batteryLimit`, `batteryCapacity`, `batteryCellType` | Live state is captured and surfaced; `batteryCellType` is persisted from the vehicle-state WebSocket rather than a startup-only HTTP query. |
| Location and motion | latitude, longitude, speed, altitude, heading, odometer | `gnssLocation`, `gnssSpeed`, `gnssAltitude`, `gnssBearing`, `vehicleMileage`; Parallax `dynamics.vehicle.gnss` speed, bearing, and fix time | Captured; odometer converted from meters to miles. Parallax GNSS speed (m/s) and bearing fill speed and heading where legacy sends none (R2). |
| Charging | plugged/charging state, charge status, time remaining, sessions, rate | `chargerState`, `chargerStatus`, `timeToEndOfCharge`, `chargingSession.liveData`, `chargingSession.chartData` | Vehicle-state status remains telemetry-backed; live power/energy/range/rate and observed SoC/power points come from the shared WebSocket charging subscription. REST `getLiveSessionHistory` is post-session enrichment only. |
| Drive efficiency | trip distance, Wh/mi, drive mode, elevation, cabin/setpoint temperature, estimated exterior temperature, signed net power | `driveMode`, telemetry deltas, `batteryLevel`, `batteryCapacity`, `cabinClimateInteriorTemperature`, trip points, `trip_weather_samples` | Exterior temperature comes from the Parallax cabin-temperature frame when the vehicle sends it; otherwise samples are estimated because Rivian rejects the legacy subscription field. Battery cell temperature, cold limits, trailer, driver, and navigation plan figures come from Parallax and are stored on the trip (migration 0065); power is direct only when Rivian supplies it, otherwise averaged between SoC updates with explicit provenance. |
| Climate | cabin temp, driver setpoint, preconditioning, pet mode, defrost, seat heat/vent | climate and seat fields in `vehicleState`; Parallax `comfort.cabin.*` | Cabin/driver temp, outside temp (Parallax), preconditioning status and type, defrost, pet mode, and seat heat/vent and steering wheel heat levels captured. Rivian sends the levels as text (`Off`, `Level_1` to `Level_3`), stored as 0 to 3. Parallax preconditioning uses the same status strings as legacy (`undefined`, `initiate`, `active`, `complete_maintain`, `unavailable`, and so on). |
| Closures and locks | doors, windows, frunk/liftgate/tailgate, side bins, tonneau, locked/unlocked | HASS `LOCK_STATE_ENTITIES`, `DOOR_STATE_ENTITIES`, `CLOSURE_STATE_ENTITIES` | Doors, frunk, liftgate, tailgate, side bins, tonneau, and the four side windows stored. The R2 liftgate's rear drop glass (Parallax closure 16) is stored as `window_rear_closed` and listed as "Rear window" in open closures. |
| Tires and maintenance | TPMS pressure, TPMS status/validity, 12V health, brake/wiper warnings | `tirePressure*` values are BAR in HASS, plus `tirePressureStatus*` and `tirePressureStatusValid*` | Numeric tire pressure converted to PSI on ingest; status stored (`OK`, `warning_hard`, `warning_soft`, `warning_puncture` from Parallax); validity stored from Parallax. Rivian marks every tire "not valid" once the vehicle parks and the wheel sensors go quiet, so ingestion (`apps/api/src/ingestion/tire_validity.rs`) ignores that flag unless the vehicle has been in a driving gear for at least 10 minutes; a parked vehicle keeps its last measured pressures. A flag accepted during a drive records only the invalid sensor, not a stale pressure. |
| Software | current version, available version, install status/progress/readiness, build git hashes | `otaCurrentVersion`, `otaAvailableVersion`, `otaStatus`, `otaCurrentStatus`, `otaDownloadProgress`, `otaInstallProgress`, `otaInstallReady`, `otaInstallDuration`, `otaInstallType`, `otaInstallTime`, `otaCurrentVersionGitHash`, `otaAvailableVersionGitHash` | Stored in telemetry and latest status and returned by `/status` (with `field_availability`), Health `latest`, and Raw data as `ota_download_progress`, `ota_install_progress` (0-100), `ota_install_ready`, `ota_install_duration_min`, `ota_install_type`, `ota_install_time` (raw; meaning unverified, not a date), `ota_current_version_git_hash`, and `ota_available_version_git_hash` (lowercased). `ota_ts` (status and Health `latest`) is when a frame last carried any OTA value. Rivian's statuses are TitleCase (`Downloading`, `Install_Success`) and are stored as sent. `otaAvailableVersion == 0.0.0` is the upstream no-update sentinel and is treated as no available update. A git hash never stands in for a missing version. Version year/week/number remain parity gaps. Parallax `ota.deployment.state` adds phase, time remaining, install time of day, last install result, intent, and install blockers under Health `extended_telemetry.ota`. |
| Media/images | configured vehicle images, style variants | HASS `VehicleImageCoordinator`; cel style uses vehicle version `3`, photo style uses version `2`, `resolution="@3x"` | Every Rivian-provided variant and overlay is mirrored through the existing account session to persistent local storage. UI consumes only first-party normalized side/overhead/front/rear URLs; model-specific packaged artwork renders immediately while missing blobs repair in the background. |

The authenticated artwork endpoint uses `200` only for a validated local mirror. Missing metadata, missing files, checksum failures, and active repairs return `202` with `x-riviamigo-artwork-state: restoring`, causing the browser to keep the packaged R1S/R1T/R2 fallback visible and poll for the completed first-party asset. The legacy R2S model value uses the same fallback files under the stable `r2s/` asset path. Startup repairs enrolled vehicles with bounded concurrency so one slow account does not block every other vehicle. Repairs never run for a vehicle whose collection is paused or while `RIVIAMIGO_RIVIAN_WORKERS_ENABLED=false`; such a vehicle keeps its existing mirror or the packaged fallback, and the administrator refresh action is rejected with an explanation. Listing vehicles never queues a repair.

## Home Assistant reference map

The HASS integration is the current executable reference for entity parity.

| Area | HASS fields / behavior | Riviamigo path |
| --- | --- | --- |
| Tire pressure | `tirePressureFrontLeft`, `tirePressureFrontRight`, `tirePressureRearLeft`, `tirePressureRearRight`; HASS declares unit as BAR. | Convert BAR -> PSI in `apps/api/src/ingestion/parser.rs` before storing in `timeseries.telemetry.tire_*_psi`. |
| Tire status | `tirePressureStatusFrontLeft`, `tirePressureStatusFrontRight`, `tirePressureStatusRearLeft`, `tirePressureStatusRearRight`; validity fields are `tirePressureStatusValid*`. | Status stored in `timeseries.telemetry.tire_*_status`; validity fields still need schema/parser coverage. |
| Charging connected | HASS treats `chargerStatus == "chrgr_sts_not_connected"` as unplugged and `chargerState in ["charging_active", "charging_connecting"]` as charging. | UI maps `chrgr_sts_not_connected` to "Not charging" and avoids showing raw `unknown`. |
| Drive mode | HASS maps `everyday` -> All-Purpose, `distance` -> Conserve, off-road variants to display labels. | UI uses the same display map before falling back to gear. |
| Locks | Aggregate locked state is true only when none of HASS `LOCK_STATE_ENTITIES` are `unlocked`. | Every lock boolean is stored. The Vehicle Overview's padlock applies the HASS rule in the client (`resolveVehicleLocks`), counting only the locks the model has, because a vehicle also reports locks for parts it lacks (an R1S sends tonneau and side-bin locks). The API's `doors_locked` field, shown by the Doors stat, still covers the four doors only. |
| Closures | Aggregate closure state checks doors plus frunk/liftgate/side bins/tailgate/tonneau for `open`. | Door/frunk/liftgate/tailgate closure booleans stored now; windows/side bins/tonneau next. |
| Software | HASS update entity compares current/available versions and treats `0.0.0` available as current; `otaStatus` `Idle` is not a user-facing drive/charging state. | UI maps no available version or equal version to "Up to date"; raw OTA fields remain in status/raw data. |
| Images | HASS calls `getVehicleMobileImages` through `get_vehicle_images(extension="png", resolution="@3x", vehicle_version="3")` for cel and version `2` for photo; image entities use `size == "large"`. | Riviamigo now requests both style versions, caches image rows, and normalizes placement/design for UI lookup. |

## Next acquisition batches

1. Closures and locks: add side-bin, tonneau, and window fields from HASS `LOCK_STATE_ENTITIES` / `CLOSURE_STATE_ENTITIES`.
2. OTA/software: add week/year/number fields from HASS update entity (git hashes, progress, and readiness are stored).
3. Tire status: add `tirePressureStatusValid*` fields; numeric pressures are confirmed BAR and should remain stored as converted PSI.
4. Climate depth: preconditioning, pet mode, defrost, steering wheel heat, and seat heat/vent.
5. Vehicle imagery: persist vehicle image URLs from `getVehicleImages` using vehicle version/config metadata; use generic model art until exact assets are known.

## Verification loop

For each new field family:

1. Add only schema-confirmed fields to the websocket or vehicle-state query.
2. Store raw normalized values in Timescale or a dedicated state table.
3. Add field coverage to `GET /v1/vehicles/:id/raw-data`.
4. Confirm non-null samples and the normalized field inspector in Settings -> Raw Data.
5. Promote the field into dashboard chips/cards/charts.
