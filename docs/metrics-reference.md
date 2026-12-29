---
title: Riviamigo Metrics Reference
description: Review metric definitions, units, sources, availability, and parity goals.
slug: /reference/metrics/
sidebar_label: Metrics
---

# Riviamigo Metrics Reference

Compiled from Teslamate (open-source, most comprehensive), Tessie, and Rivian Roamer.
Used to ensure full parity with the best-in-class EV trackers.

---

## 1. Battery Health

| Metric | Unit | Source | Notes |
|--------|------|--------|-------|
| State of Charge (SoC) | % | Time-series | Raw + smoothed |
| Estimated range | mi / km | Time-series | Based on reported DTE |
| Battery capacity (rated) | kWh | Static | From vehicle config |
| Battery capacity (usable) | kWh | Derived | From charge session data |
| Degradation % | % | Derived | Usable/rated × 100 |
| Phantom drain rate | %/hr | Derived | SoC lost while parked/asleep |
| Phantom drain daily total | % | Derived | Aggregated per day |
| Charge limit | % | Time-series | User-set limit |
| Preconditioning active | bool | Time-series | Battery thermal prep |
| HV battery thermal event | enum | Time-series | None/Reduced/Forced |
| 12V battery health | enum | Time-series | Normal/Warning/Critical |
| Cell voltage min/max | V | Optional | Not always exposed by Rivian |

---

## 2. Charging

| Metric | Unit | Source | Notes |
|--------|------|--------|-------|
| Charger type | AC/L2/DCFC | Per session | |
| Charger power (live) | kW | Time-series | Peak and live |
| Energy added | kWh | Per session | |
| Charge cycles | cycles | Aggregate | Energy into the battery ÷ usable capacity when new. The API gives it rounded down (`charging_cycles`) and exact (`charging_cycles_exact`) |
| SoC start → end | % | Per session | |
| Duration | min | Per session | |
| Charge cost | $ | Per session | Calculated from rate × kWh, plus the place's session fee on the first session of each plug-in |
| Charge curve | kW @ SoC% | Time-series | For charge speed visualization |
| Charged In | min | Live | Time left until the charge limit |
| Charge rate (avg) | kW | Per session | energy_added / duration |
| Location (home / away) | bool + name | Per session | Geo-reverse or home radius |
| Sessions per week | count | Aggregate | |
| Energy per week | kWh | Aggregate | |
| Cost per week / month | $ | Aggregate | |
| DC fast charge count | count | Aggregate | Counts DCFC use |
| Charge efficiency | % | Derived | Energy into the battery ÷ energy delivered, both as Rivian reports them; none when either is missing |
| Peak charge speed | kW | Per session | |
| kWh added at home vs away | kWh | Aggregate | Split by location |

---

## 3. Trips / Driving

| Metric | Unit | Source | Notes |
|--------|------|--------|-------|
| Distance | mi | Per trip | |
| Duration | min | Per trip | |
| Start / end SoC | % | Per trip | |
| Energy used | kWh | Per trip | |
| Efficiency | Wh/mi | Per trip | |
| Max speed | mph | Per trip | |
| Avg speed | mph | Per trip | |
| Drive mode | enum | Per trip | Sport / All-Purpose / Conserve / Off-Road; the mode used for the most time |
| Outside temp | °C / °F | Per trip | Time-weighted along the route from Open-Meteo after the trip; Rivian accounts have not been seen to send one, but a reading from the vehicle is preferred |
| Battery temp | °C / °F | Per trip | Time-weighted average of the cells, with the coldest and hottest; from Parallax |
| Limited by the cold | s | Per trip | How long regen, acceleration, and power were each held back |
| Trailer | bool | Per trip | Connected for at least half the trip, or corrected by a user |
| Driver | name | Per trip | The driver profile in use a minute after setting off, or corrected by a user |
| Planned and actual | points, % | Per trip | Navigation plan to the next stop beside the drive from then on |
| Elevation gain | ft / m | Per trip | From GPS track |
| Route map (GPS track) | path | Per trip | Lat/lng polyline. It begins and ends at the trip's stored start and end points when the first or last position fix lands more than 25 m from them, as the trip list map does. `GET /v1/trips/{id}/track` adds those points at `started_at` and `ended_at` with no speed or altitude; a trip with no fixes returns an empty track. Track points are the stored position samples: a new GPS fix is stored at least 5 s after the last one and only when the vehicle is moving or has moved 100 m, so a once-a-minute source gives about one point per minute while driving; see [Telemetry persistence gate](./architecture/backend-data-flow.md#telemetry-persistence-gate). |
| Speed profile | mph over time | Per trip | For speed-over-elapsed chart |
| Altitude profile | ft over dist | Per trip | Elevation vs distance |
| Signed net power (estimated) | kW over time | Per trip | Derived from bounded SoC changes and median battery capacity when direct power is unavailable; positive = pack discharge, negative = net regeneration |
| Direct traction / regen power | kW over time | Per trip | Nullable upstream fields; used when at least two valid direct samples are present |
| Regen braking % | % of energy | Per trip | regen_kWh / total_kWh |
| Trips per week | count | Aggregate | |
| Miles per week | mi | Aggregate | |
| Efficiency trend | Wh/mi over time | Per trip | Every completed trip plus a distance-weighted rolling average line over 24 hours, 7 days (default), or 30 days |
| Efficiency by drive mode | Wh/mi | Aggregate | Grouped |
| Efficiency vs temp | Wh/mi @ temp | Aggregate | Scatter / binned |
| Efficiency vs speed | Wh/mi @ speed | Aggregate | Binned speed buckets |

---

## 4. Live / Real-Time Vehicle Status

| Metric | Unit | Source | Notes |
|--------|------|--------|-------|
| Power state | enum | Live | Sleep / Standby / Ready / Go / Drive / Charging; an unrecognized value is Unknown |
| Speed | mph | Live | |
| Gear | enum | Live | P / R / N / D |
| Odometer | mi | Live | Cumulative |
| Latitude / Longitude | deg | Live | Current position |
| Altitude | m | Live | |
| Heading | deg | Optional | |
| Is online | bool | Live | |
| Last seen | timestamp | Derived | |
| Cabin temp | °C | Live | |
| Driver set temp | °C | Live | |
| Outside temp | °C | Live | If reported |
| HVAC mode | enum | Optional | Heat / Cool / Auto / Off |
| HVAC running | bool | Optional | |
| Doors locked | bool | Optional | |
| Windows status | enum | Optional | |
| Tire pressure (per wheel) | PSI | Optional | Front-L/R, Rear-L/R |
| Center display version | string | Optional | Software version |

---

## 5. Efficiency and Performance

| Metric | Unit | Source | Notes |
|--------|------|--------|-------|
| Avg efficiency (period) | Wh/mi | Aggregate | Configurable window; leaves out trips with a trailer unless a tag filter is on |
| Efficiency without regen (period) | Wh/mi | Aggregate | The same trips, with regenerated energy added back; empty when none of them has a regen reading |
| Avg trip speed (period) | mph | Aggregate | Distance ÷ trip time, stops included, over every trip; the average in Overview's Speed popup |
| Overall efficiency (incl. parked) | Wh/mi | Aggregate | (Usable energy at the start − at the end + energy charged into the battery) ÷ trip miles; empty under 48 h, 1 mi, or 5% of the pack, and with a tag filter |
| P10 / P90 efficiency | Wh/mi | Aggregate | Distribution percentiles |
| Efficiency by drive mode | Wh/mi | Aggregate | Grouped bar chart |
| Efficiency vs temperature | Wh/mi | Aggregate | Cold/warm correction insight |
| Avg outside temperature | °C | Trip weather timeline | Time-weighted merged vehicle/Open-Meteo samples; estimated provenance is shown in the UI |
| Efficiency trend (rolling) | Wh/mi | Per trip time-series | Distance-weighted rolling average over the chart's window: 24 hours, 7 days (default), or 30 days |
| Energy cost per mile | $/mi | Derived | Energy used driving × average price paid ÷ miles, from trips with an energy reading. The price is session cost ÷ energy added over sessions with a cost, or the last such session before the period. Parked energy is a separate part |
| Energy cost total (period) | $ | Aggregate | By day, week, or month in Charging Cost, split home / away AC / DC fast / unknown |
| Regen recovered (period) | kWh | Aggregate | |
| Regen as % of consumption | % | Derived | |

---

## 6. Climate and Environment

| Metric | Unit | Source | Notes |
|--------|------|--------|-------|
| Cabin temp history | °C | Time-series | When online |
| Outside temp correlation | °C vs Wh/mi | Derived | Uses the same route-aware trip summary as the timeline and efficiency buckets |
| Preconditioning events | count/duration | Aggregate | |
| Cabin overheat protection | bool | Optional | |

---

## 7. Odometer and Lifetime Stats

| Metric | Unit | Source | Notes |
|--------|------|--------|-------|
| Total lifetime miles | mi | Live odometer | Dashboard should use latest `odometer_miles` first, with trip-distance sum only as a fallback. |
| Total lifetime trips | count | Cumulative | |
| Total lifetime energy used | kWh | Cumulative | |
| Total lifetime charge sessions | count | Cumulative | |
| Total lifetime energy charged | kWh | Cumulative | |
| Total cost (energy) | $ | Cumulative | |
| Avg efficiency (lifetime) | Wh/mi | Derived | |
| Longest trip | mi | Lifetime best | |
| Highest speed | mph | Lifetime best | |

---

## 8. Gaps vs Current Implementation

### Schema additions needed (timeseries.telemetry)
- `heading_deg` FLOAT8
  - Rivian's `gnssBearing` is the course over ground (direction of travel), so it points backwards while reversing and a parked vehicle keeps the course of its last movement. `GET /v1/vehicles/{id}/status` therefore also returns a derived `facing_deg` (not stored): the course turned 180° when the most recent drive or reverse shift that the vehicle moved after was reverse. A reverse shift counts when a later bearing (before the next shift) turned at least 45° from the one held at the shift; a drive shift counts on the same turn or on a reported speed of at least 1 mph within 15 minutes. Shifting to drive or reverse without moving leaves the earlier facing in place, and gear values are matched case-insensitively. The decision is saved with the vehicle's latest state (`vehicle_latest_status.facing_reversed`, added by migration `0040_vehicle_facing_state`). Ingestion clears it after storing a drive or reverse row, a moving speed, or a changed bearing, and the next status read works it out again from at most 1,000 recent drive/reverse rows in the last 30 days and saves it, so a parked vehicle's status does not read its telemetry. Once saved, a decision is kept after those 30 days pass. See `apps/api/src/services/vehicle_facing.rs`.
- Raw `outside_temp_c` acquisition remains unavailable from the current Rivian subscription; the normalized column is retained so vehicle readings can supersede estimates if upstream support appears.
- `hvac_active` BOOLEAN
- `regen_power_kw` FLOAT8 (direct upstream field when available)
- `power_kw` FLOAT8 (direct net traction power when available; positive = consuming, negative = regen)
- Signed net power is also derived at read time from SoC deltas when direct fields are absent; it is not written back into telemetry.
- `elevation_gain_m` FLOAT8 (per-event or derived from altitude delta)
- `tire_pressure_fl_psi` FLOAT8
- `tire_pressure_fr_psi` FLOAT8
- `tire_pressure_rl_psi` FLOAT8
- `tire_pressure_rr_psi` FLOAT8

### Trip record additions needed (riviamigo.trips)
- `avg_speed_mph` FLOAT8
- `energy_wh` FLOAT8 (rename from efficiency_wh_per_mile → add absolute)
- `regen_wh` FLOAT8
- `elevation_gain_m` FLOAT8
- `outside_temp_c` FLOAT8 (already in schema ✓)
- `outside_temp_source` TEXT and route-aware `trip_weather_samples` (implemented)

### Time-series API density

- `POST /v1/metrics/batch` accepts `density: "full"` for dashboard chart and
  sparkline requests. Full responses contain every retained source point in the
  requested timeframe and omit `max_points`; `compact` retains the legacy
  capped response for compatibility callers.
- `GET /v1/efficiency/trend` returns per-trip `ts`,
  `trip_efficiency_wh_mi`, and `rolling_24h_wh_mi` values. It does not group
  trips by local day. The optional `window` parameter (`24h`, `7d`, or `30d`;
  default `7d`) sets the trailing window of the distance-weighted rolling
  average; any other value returns `400`. The field keeps its
  `rolling_24h_wh_mi` name for every window. Trips up to one window before
  `from` feed the average, but only trips within the range are returned.
- Battery and charge-curve time-series routes return their direct normalized
  telemetry samples when retained. Cross-session DC curves preserve raw
  session evidence. A session curve has one point a minute and cross-session DC
  curves one point every 20 seconds, each built by `services::charge_curve`.
  Each point's power comes from the first source that covers it: Parallax
  `charging.session.power` (`sample_source: parallax_session_power`), the
  Parallax breakdown power (`parallax_breakdown`), legacy telemetry power
  (`telemetry`), and vehicle charging-curve points held until the next point for
  at most ten minutes (`parallax_charge_curve_points`,
  `rivian_charge_curve_points`). These are `power_method: recorded`. Without
  them, `energy_delta` is the least-squares slope of the Parallax breakdown's
  running energy total and `soc_delta` the slope of battery level times pack
  capacity, each over a centred window of two to ten minutes that widens until
  it spans fifteen reporting steps (0.1 kWh or 0.1%). A one-minute difference
  of 0.1% battery steps produced false spikes (an 11 kW charger read as up to
  16.7 kW). AC power is capped at 22 kW and DC at 300 kW. `soc_method` says
  where the point's battery level came from: `measured` (a reading in its
  bucket), `interpolated` (between readings, or the nearest within two
  minutes), or `session_bounds` (a straight line between the session's start
  and end level; cross-session curves treat these as estimated history).
  Curves are computed when requested and never stored, so a change to this
  logic applies to every existing session the next time it is read. The
  Parallax collector and the telemetry worker write separate tables and the
  curve only reads them, so the source order is a fixed per-point choice, not
  a race between writers. Three timing effects remain:
  - On an open session the last few minutes can change between requests: a
    point moves from an estimate to `recorded` once its reading is stored,
    and an estimate's centred window reaches up to five minutes past the point.
  - Where measured power drops out partway through a session, those points
    fall back to estimates. A `soc_delta` estimate measures energy reaching
    the battery, so it reads about 5-7% below charger-reported power (about
    10.5 kW against 11.2 kW on an 11 kW charger), which can show as a small
    step.
  - A `charging.session.power` frame that arrives just before the status
    frame saying charging stopped is stored as a nonzero reading, so the curve
    can show up to about 60 seconds of power after the stop.

### Historical API inventory
- `GET /v1/battery/degradation` — capacity trend over time
- `GET /v1/efficiency/vs-temp` — efficiency binned by temperature
- `GET /v1/efficiency/by-speed` — efficiency grouped into average-speed bands
- `GET /v1/efficiency/by-trip-length` — efficiency grouped into trip-length bands
- `GET /v1/efficiency/trend` — per-trip Wh/mi with a rolling 24-hour, 7-day, or 30-day trend
- `GET /v1/stats/lifetime` — lifetime cumulative stats
- `GET /v1/trips/:id/elevation` — altitude profile for a trip
- `GET /v1/vehicles/:id/raw-data` — raw telemetry coverage and recent samples for acquisition debugging

### New chart components needed
- `DegradationChart` — capacity % over odometer or time
- `EfficiencyVsTempChart` — scatter/binned bar
- `EfficiencyTrendChart` — rolling avg line
- `ElevationProfileChart` — altitude vs distance for a trip
- `ChargingHeatmap` — day-of-week / hour-of-day charge frequency

### UI layout needed
- `MetricTabs` primitive — pill tabs or segmented control, collapses to dropdown at N > 5
- Battery page: tabs for SoC / Range / Phantom Drain / Degradation
- Efficiency page: tabs for By Mode / vs Temp / vs Speed / Trend
- Charging page: tabs for Sessions / Curve / Summary / Heatmap
- Trips page: tabs for List / Map / Stats
