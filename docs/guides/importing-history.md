---
title: Importing history
description: Bring in vehicle history from the Home Assistant Rivian integration or from a CSV or JSON file.
slug: /using-riviamigo/importing-history/
app_page: settings.imports
---

# Importing history

Riviamigo only knows what it collected after you added your vehicle. If you
already have history in the Home Assistant Rivian integration, or in another
tool you can export from, you can import it so it shows up in Riviamigo's
charts and trends.

An import never changes or removes data Riviamigo collected itself, and every
import can be undone as a whole. Running the same import again does not add
duplicate rows.

Open **Settings > Import history**. You need the owner or manager role for the
vehicle; vehicles where you are only a viewer are not offered.

## What gets imported

Imported history fills the same telemetry that Riviamigo collects, so charts,
metrics and trends that read telemetry show it: battery level and range,
odometer and daily distance, tire pressures, temperatures and, if you choose,
vehicle state, doors and locks, and location.

Riviamigo does not build trips, charging sessions or costs from imported
history, and maintenance jobs such as **Recover missed charging sessions**
ignore it. Home Assistant only records a value when it changes, which is not
enough to rebuild trips reliably. Views built from trips and charging sessions
start where Riviamigo's own collection starts, and live tiles always show what
Riviamigo collected.

You choose which groups to import. Battery, odometer, tires and climate are on
by default. Vehicle state, doors and locks, and location are off by default.

## Modes

- **Before Riviamigo's own history** (default): imports only what happened
  before the first data Riviamigo collected for this vehicle.
- **Fill gaps**: also imports periods inside Riviamigo's own history where it
  has no data, skipping anything within 30 minutes of collected data. It stops
  at the latest data Riviamigo collected, so imported history never shows as
  the vehicle's current state.

## From Home Assistant

You need the [Rivian integration](https://github.com/bretterer/home-assistant-rivian)
installed in Home Assistant, and a long-lived access token.

1. In Home Assistant, open your profile, then **Security**, and create a
   **Long-lived access token**. A token from an administrator account works
   best, because Riviamigo reads Home Assistant's device and entity lists.
2. In Riviamigo, enter your Home Assistant URL, such as
   `http://192.168.1.20:8123`, and paste the token.
3. Select **Find vehicles**. Riviamigo lists the Rivian vehicles it finds and
   preselects the one with this vehicle's VIN.
4. Choose the groups, the mode and, if you like, a start date, then select
   **Start import**.

Riviamigo reads Home Assistant's detailed history a week at a time. Home
Assistant keeps detailed history for 10 days by default, so for older periods
Riviamigo also reads the hourly long-term statistics Home Assistant keeps for
numeric sensors such as battery level, odometer, range and tire pressure. You
can turn statistics off. Where both exist, detailed history wins.

Long-term statistics keep one average per hour, so imported periods are
smoothed: a short dip or peak inside an hour doesn't show. For example, a
month's lowest battery level can read 31% in Riviamigo where Home Assistant's
detailed history briefly showed 17%. Averages over days and months still match.

The integration's optional **Outside temperature** sensor isn't imported. It
comes from a weather service (Open-Meteo) at the vehicle's approximate
location, not from the vehicle, so it doesn't belong in vehicle telemetry.
Riviamigo looks up the weather for your trips on its own. If you imported it
with an earlier version, undoing that import removes it. Before running the
import again, keep in mind it only brings back what Home Assistant still has:
detailed history for its recorder window (10 days by default) and hourly
averages before that, so periods that were imported in detail may come back
as hourly averages.

Home Assistant records each value in the unit the entity showed at the time.
If you changed a sensor's unit (for example kilometres to miles), Riviamigo
finds when it changed and converts each side with its own unit; readings it
cannot place on either side are skipped. Values outside what a Rivian can
report, and odometer readings that go backwards or jump in a way the
readings after them do not confirm, are skipped as well and counted in the
import's skipped total. A long drive across a gap in the history is kept once
the following readings agree with it. A unit changed and changed back within the same week is not noticed,
and a temperature in the wrong unit can still look plausible, so check a
temperature chart after importing.

The token is used only while the import runs. Riviamigo does not store it or
write it to its logs. You can delete the token in Home Assistant once the
import has finished.

### Home Assistant on your local network

Riviamigo refuses to contact private network addresses unless the person who
runs your Riviamigo server allows them. If Home Assistant is on your local
network, add its address to `HOME_ASSISTANT_PRIVATE_NETWORK_ALLOWLIST`. List
just Home Assistant's own address as a `/32` rather than your whole network, so
this setting reaches nothing else, for example:

```bash
HOME_ASSISTANT_PRIVATE_NETWORK_ALLOWLIST=192.168.1.20/32
```

Then restart Riviamigo. Plain `http://` is allowed only to these addresses; use
`https://` for a Home Assistant you reach over the internet. Addresses such as
`localhost` are always refused, so use Home Assistant's LAN address even when
both run on the same machine. See [environment variables](../environment-variables.md).

Some addresses cannot be used at all, and the allowlist cannot change that:

- The allowlist accepts only private IPv4 ranges (`10.0.0.0/8`,
  `172.16.0.0/12`, `192.168.0.0/16`) and IPv6 unique local addresses
  (`fc00::/7`). Tailscale and other carrier-grade NAT addresses
  (`100.64.0.0/10`) are refused and cannot be allowed, so use Home Assistant's
  LAN address instead.
- Certificates are verified. A Home Assistant that uses HTTPS with a
  self-signed or otherwise untrusted certificate is refused. Use its `http://`
  LAN address (allowlisted as above) or give it a certificate from a trusted
  authority.

## From a file

Use a file when your history lives somewhere else, such as InfluxDB, or when
Home Assistant is not reachable from Riviamigo. Select a CSV or JSON file,
select **Preview** to see what would be imported and any lines that cannot be
used, then select **Import**. Files can be up to 64 MiB.

### CSV format

One reading per line, with a header row:

```csv
timestamp,metric,value,unit
2024-05-01T10:00:00Z,battery_level,80,%
2024-05-01T10:00:00Z,tire_fl_psi,2.9,bar
2024-05-01T11:00:00-07:00,odometer_miles,16093.4,km
2024-05-01T11:00:00Z,door_front_left_closed,true,
```

- `timestamp`: RFC 3339 with a time zone (`Z` or an offset such as `-07:00`),
  or Unix time in seconds or milliseconds. Times without a time zone are
  rejected.
- `metric`: a metric id from the list below.
- `value`: a number, text, or `true`/`false` (`on`/`off`, `yes`/`no` and
  `1`/`0` also work). Empty values, `unknown` and `unavailable` are skipped.
- `unit` (optional): the value's unit. Without one, the metric's own unit is
  assumed. Values outside what a Rivian can report are rejected, and so are
  odometer readings that go backwards or jump in a way the readings after
  them do not confirm. Repeated identical values for a metric are thinned to
  where the value changes.

### JSON format

```json
{
  "format": "riviamigo.history.v1",
  "samples": [
    { "ts": "2024-05-01T10:00:00Z", "metric": "battery_level", "value": 80, "unit": "%" },
    { "ts": 1714557600, "metric": "door_front_left_closed", "value": true }
  ]
}
```

### Metrics and units

| Metric | Unit | Accepted units |
| --- | --- | --- |
| `battery_level`, `battery_limit` | % | % |
| `battery_capacity_wh` | Wh | Wh, kWh |
| `distance_to_empty_mi`, `odometer_miles` | mi | mi, km, m, ft |
| `time_to_end_of_charge_min` | min | min |
| `tire_fl_psi`, `tire_fr_psi`, `tire_rl_psi`, `tire_rr_psi` | psi | psi, bar, kPa, hPa, Pa |
| `cabin_temp_c`, `driver_temp_c`, `outside_temp_c` | °C | °C, °F, K |
| `altitude_m` | m | m, ft, km, mi |
| `heading_deg`, `latitude`, `longitude` | degrees | ° |
| `speed_mph` | mph | mph, km/h, m/s, kn |
| `tire_fl_status` (and `fr`, `rl`, `rr`) | text | `OK` or the warning name |
| `power_state`, `charger_state`, `drive_mode`, `gear_status`, `twelve_volt_health` | text | |
| `tire_fl_valid` (and others), `defrost_active`, `pet_mode_active`, `charge_port_open`, `alarm_active` | true/false | |
| `door_*_closed`, `door_*_locked`, `window_*_closed`, `closure_*`, `tonneau_*`, `side_bin_*`, `gear_guard_locked` | true/false | |

The complete list, with labels and groups, is returned by
`GET /v1/history-imports/catalog`.

Readings in the same minute are combined, and the last reading of each metric
in that minute is kept.

## Undo and cancel

Each import is listed with its progress, the time range it covered and how many
rows it added. **Cancel** stops a running import and keeps what it already
wrote. **Undo** removes every row that import added and nothing else.

Only one import or undo can run for a vehicle at a time, and at most two across
the whole server. If both are busy, try again when one finishes. If Riviamigo restarts
during an import, the import is marked as interrupted after 15 minutes; run it
again to finish, and rows already written are not duplicated. Undo still
removes everything an interrupted import wrote. Charts catch up on an
interrupted import's history when Riviamigo starts, or the next time you open
**Settings > Import history**.

## Reporting a problem

The Home Assistant import is new, and there are many setups it hasn't been
tested against yet. If an import fails, skips more than you expect, or
something looks off in your charts afterwards, please
[open a bug report](https://github.com/bballdavis/Riviamigo/issues/new?template=bug-report.yml&title=bug%3A+History+import%3A+).
Include your Home Assistant and Rivian integration versions, how Riviamigo
reaches Home Assistant, which groups and mode you picked, and the error or
skipped count shown in **Settings > Import history**. Leave out your access
token and anything that shows where you live or park.
