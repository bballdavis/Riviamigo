---
title: Extended Vehicle Telemetry
description: Enable Rivian-reported connectivity, efficiency, mass, parked-energy, and software update readings.
---

# Extended Vehicle Telemetry

Riviamigo runs an integrated, isolated Parallax acquisition subsystem inside each vehicle worker. It adds
privacy-filtered vehicle readings to the compact Connectivity and Signal
Freshness panels at the top of Health, plus a Rivian-reported Parked Energy
breakdown to Phantom Drain.

The subsystem ships as part of the normal API process. It
uses its own WebSocket, persistence path, reconnect loop, health state, and
bounded lease, so failure cannot block canonical vehicle acquisition. Set
`PARALLAX_ENABLED=false` only as an emergency rollback; no separate container
or launcher is required.

The Parked Energy card distinguishes the two available perspectives:

- **Rivian reported:** vehicle-calculated energy attributed to vehicle systems,
  climate, Gear Guard, and outlets.
- **Riviamigo battery-change estimate:** the existing calculation from
  validated parked-session battery and range changes.

The two sources are displayed separately because their windows and measurement
methods differ. Riviamigo does not silently substitute one for the other.

Health keeps the integrated acquisition state visible in the compact top panels, including
never-observed, starting, connected, reconnecting, stale, disabled,
duplicate-owner, and error states. The Health summary includes vehicle Wi-Fi,
unit-aware estimated efficiency, unit-aware vehicle mass, optional cold-weather
impact, and acquisition diagnostics. The Connectivity panel presents
Connectivity as separate Wi-Fi signal, throughput, and Wi-Fi status metrics.
Acquisition is the integrated Parallax subsystem's separate Rivian GraphQL WebSocket state:
Connected means its handshake, subscription, and heartbeat are active, while
Error means its latest token, socket, subscription, or heartbeat attempt
failed and will be retried. Error does not by itself indicate a vehicle fault
or canonical telemetry failure; the info popup on the Health page's Acquisition line explains this alongside
the latest frame and diagnostic counts.

The popup also shows **Vehicle last reported**: the newest timestamp the
vehicle itself put on a Parallax value. Each time the subscription is sent,
Rivian re-sends the latest value of every topic with its original timestamp.
Those re-sent values keep the socket busy without the vehicle saying anything
new, so a recent frame next to an old "Vehicle last reported" time means the
vehicle is asleep or not reaching Rivian, not that live data is flowing.

When the subscription delivers nothing for 60 seconds, Riviamigo sends it
again on the open socket. While the canonical connection shows the vehicle
moving, Parallax must also deliver a fresh value within two minutes; re-sent
values do not count. If two re-sends go unanswered, the socket is replaced.
A sleeping vehicle answers each re-send with its re-sent values, so its socket
is kept rather than torn down, and the wait before the next re-send doubles
each time, up to ten minutes. Fresh data or motion on the canonical connection
returns it to one minute.

Both Rivian sockets share one hold when Rivian closes a socket as
**Rate limited** or **Unauthenticated**, or does not acknowledge it within 20
seconds: neither reconnects until the hold ends. Holds start at 30 seconds plus
random jitter, double with each consecutive hold up to 15 minutes, and reset
once vehicle data arrives. An Unauthenticated close waits at least five
minutes, because only a credential refresh or reauthorization fixes it.
Ordinary reconnect delays also carry random jitter. A database error while the
socket is open is logged and retried; it does not close the socket.
Legacy charging-session and repair-journal details are not part of that compact
summary. When Parallax acquisition is unavailable,
canonical telemetry and Riviamigo's derived Phantom Drain history continue
normally.

Connectivity collection excludes network names and hardware identifiers.
Values such as mass and learned efficiency are labeled as Rivian estimates,
not independently measured specifications.

## Vehicle state readings and trips

The same allowlisted Parallax subscription requests power, GNSS, odometer,
gear, closures and locks, tire state, and cabin readings for every enrolled vehicle
model. Validated readings join the ordinary vehicle status and telemetry
history. Availability still depends on what that vehicle and Rivian send. A
missing or unrecognized value does not become an inferred state, and Parallax
readings do not start or end charging sessions.

Tire readings carry the vehicle's validity flag. An invalid sensor shows as
**Invalid Sensor** without its stale pressure. Rivian sometimes sends 6.38 bar
(92.5 psi), marked valid, when a sensor has no reading. Riviamigo records it
as no reading, so the last real reading stays. This applies here, in the main
Rivian feed and in imported history, and upgrading to 2026.12.5 clears the
placeholder from readings stored before. Any other pressure above 80 psi (5.5 bar) is skipped
as impossible: Rivian recommends 48 psi, and no tire that fits is rated above
80.
Tire status keeps its kind:
OK, hard warning, soft warning, or puncture, and a puncture shows as a danger
state. The R2 liftgate's rear drop glass is reported as the **Rear window**:
it counts toward the Windows status and open-closure list when the vehicle
reports it. The outside temperature in the cabin-temperature frame is recorded
when the vehicle sends it, and trip outside temperatures prefer it over the
weather estimate. Preconditioning status and type use the same values as the
canonical connection, including **Unavailable**, which the vehicle reports
while driving.

A Parallax cabin reading newer than the last one stored is kept in history with
the time the vehicle gave it, during a drive and when the temperature did not
change. A repeated or older one is skipped, and so is one that is more than five
minutes old or 30 seconds ahead when it arrives. Cabin temperatures from the main Rivian feed still add a
row only when they change enough while parked. This stores more rows than
before; how many depends on how often your vehicle reports.

A lock report that arrives late does not replace a newer one for the same lock,
and shifting gear never changes a lock. A late report that is skipped this way
is not added to history. A lock report from the main Rivian feed is stored at
the time of the update that carried it, which can be later than the lock itself.

While the vehicle is navigating, its navigation progress carries a live
position, speed, and heading about every five seconds. That position fix joins
the trip path, which makes it much denser. A position more than five minutes
older than the message is ignored, because the vehicle keeps re-sending its
last progress after navigation ends.

The subscription also asks for the battery's cell temperatures, whether the cold
is limiting acceleration, regen, or power, whether a trailer is connected, the
drive mode, and which driver profile is active. Riviamigo keeps a battery
temperature when it moves by half a degree Celsius and at least every five
minutes while the vehicle is awake, and keeps the others when they change. When a trip ends it
works out what the drive was like for the
[chips and trailer icon on the trip's page](./trips.md#driver-trailer-and-battery-temperature). The main Rivian feed
reports the cold limits and the drive mode too, so those can appear on vehicles
that send little over Parallax. A drive mode Riviamigo does not know is skipped
rather than guessed.

The active driver arrives as an opaque profile ID, without a name. Riviamigo
stores only a one-way hash of it, made separately for each vehicle, and you can
give that driver a name in **Settings > Vehicles**.

The same subscription carries the route the vehicle's own planner computed:
the remaining stops with their names, the route line, and the arrival time.
Riviamigo shows these live on the
[Vehicle Overview map](./vehicle-overview.md#navigation) and does not store
them. They are held in the server's memory and sent only over the live
connection to signed-in members of that vehicle. A route stops being shown
once the vehicle has not confirmed it for 15 minutes, and comes back if the
vehicle confirms it again. It is discarded when navigation ends, when a new
route replaces it, or when the server restarts. The route, the stop names, and
the arrival time are never written to the database, telemetry history, trips,
backups, logs, or an ingestion capture. The plan's figures up to the next stop
are kept: the battery level it started from and expected on arrival, and its
energy, distance, and duration. They feed the
[comparison with the plan](./trips.md#planned-and-actual) on the trip's chips and
name no place. A capture describes a navigation
message with counts only, such as the number of stops and the number of points
on the line.

Parallax charging status decides whether charging power is flowing. Live
charging power (about every five seconds), the energy-breakdown power, and the
charging-curve power update the active session only while that status says
the vehicle is connecting or charging, because the vehicle does not send a
final zero reading when charging stops; when it stops, the session's live
power is set to zero. Predicted charging-curve segments are not stored as
observations, and only a valid charging time estimate is used.

The live charging power is also kept as a history, about one reading every 15
seconds (sooner when the power changes), ending with a zero when charging
stops, and the energy breakdown keeps its power reading beside its running
energy total. The session charge curve draws from these measured readings
first. Where none cover a minute, it uses the vehicle's charging-curve points,
then a rate worked out from the running energy total, and only then a rate
worked out from battery level. The two worked-out rates are marked as
estimates.

The session page plots the measured readings themselves as points, from one
source (live power history first, then the energy-breakdown power, then
telemetry power, then the charge graph points), with a trend line through them
and battery level on the right axis.

The curve is worked out each time it is shown, so improvements apply to past
sessions too. While a session is still charging, its last few minutes can
change on the next refresh as readings arrive. Where measured readings drop
out partway through a session, the estimated points can read slightly lower,
about 5-7%, because they measure the energy that reaches the battery. A
reading that arrives just before the vehicle reports charging stopped can
show up to about a minute of power after the stop.

Charge sessions still start and end from the canonical connection, so there
is one charge lifecycle. When the charging status stops arriving for 30
minutes, the session ends at the last charging reading, or later at the
highest battery level if the battery kept rising after it while the car was
not being driven.

Once a session ends, its start and end move in to the time power was flowing:

- **Start:** the first measured power reading, only when an idle reading comes
  before it and never past the first rise in battery level. Otherwise, a
  scheduled charge starts just before the battery began rising, but only when
  the battery was seen at that level from the start of the session, and never
  later than the first measured power or charging status.
- **End:** the last measured power or the last rise in battery level,
  whichever is later. The end moves only when a later reading shows charging
  had stopped: power near zero, a charger status that shows the car unplugged,
  done, or idle with no charge time left, or a battery reading long enough
  afterwards that continued charging would have raised it, and no more than
  one step higher. The battery standing higher later in the session means
  charging went on, so the end stays. So does a charging status well after
  the end, unless measured power showed the stop. When readings simply stop
  partway through a charge, the end stays where it was.

Telemetry power logged in drive or reverse does not count. A shorter session
can show a faster average rate, so its charger type is raised to match when
the average proves it, and never lowered. The charging status also names the
kind of charger (EVSE type 1 for AC, 2 for DC); when it does, that is the
session's charger type and the rate is not used. A later check reads the window first
recorded, so checking a session again never shortens it further. Battery level
for this check comes from telemetry; the charging-curve points round it to
whole percent, so they are used only when telemetry has none.

The R2's charge-port door is manual, so its door state is shown only as open
or closed and never as plugged in.

Parallax also reports when a door, gate, frunk, or window is moving. The
vehicle status page then shows **Opening…** or **Closing…** for that closure
until it settles. When Rivian only reports that a closure is ajar, the
direction comes from its last settled state: a closure that was closed is
opening, and one that was open is closing. This motion is live only and is not
stored in telemetry history; the stored value is simply "not closed".

**Standby** is a power state of its own when the vehicle reports it, separate
from Sleep and from Unknown, which now means a power value Riviamigo does not
recognize. It is never assumed because the vehicle went quiet. Standby does not
start or end a trip and does not count as sleep in Phantom Drain. Time recorded
as Unknown before migration 0060 stays Unknown.

Power state keeps the freshness rule of its source. Parallax reports state when
it changes, so the latest recognized Parallax state stays current until a newer
state arrives. The values Rivian re-sends on each subscribe are accepted for
state that only reports changes (power, gear, closures, locks, preconditioning,
and defrost), even when their timestamps are older than five minutes, because
they are still the vehicle's current state. This lets Riviamigo learn that the
vehicle is in Go or in gear after a restart mid-drive. They keep their original
timestamp for ordering, do not refresh the vehicle's "last seen" time, and are
handled once even when Rivian re-sends them again. Old positions, odometer
readings, tire pressures, and temperatures are not accepted this way. Legacy periodic `vehicleState` power samples are considered
fresh for at most two minutes. When both sources contribute, the newest
accepted sample by source timestamp controls the cached state and its freshness
rule follows that sample's source. Unrecognized power values remain unknown and
do not become sleep or drive decisions.

Parallax GNSS frames carry the vehicle's own ground speed and heading, which
Riviamigo records as speed and heading. Position and speed take the time of
the fix itself. Some vehicles send it in GPS time, which is recognised by its
distance from the frame's timestamp and converted, and a fix time more than
ten minutes from the frame's timestamp is ignored, with the capture note
naming the raw value and how far it lands from the frame under each reading, so
a vehicle on a different clock can be identified. A fix that leaves speed off
(proto3 omits zero, as when parked) reports no speed rather than zero until
the vehicle's GNSS frames have carried a speed at least once; after that it
means stopped. A vehicle that never sends speed keeps its derived estimate.

A Parallax frame that holds an unknown or transitional value is never
rejected as a whole: only that value is skipped and described in the capture
notes. Power states such as OTA update, vehicle reset, and shutdown, an empty
GNSS frame, an undefined gear or defrost value, and a tire's warning or bad
reading no longer drop the frame, so a puncture warning on one tire keeps all
four pressures.

Gear also marks a trip in progress. A drive or reverse gear that is at least
as recent as the power state wakes the vehicle for trip start, even when power
is missing or still says sleep, and a sleep state older than that gear does
not end the trip. The shift into gear (or into Go) anchors the backdated start
at the time the vehicle reported it, so late power frames no longer move the
start. Gear keeps the same freshness rule as power: change-only Parallax gear
holds until the next change, periodic legacy gear is fresh for two minutes.

Gear also ends a trip. When the vehicle reports park and stays in park, not
moving, for two minutes, the trip ends and its end time is the moment it
shifted into park, not when the two minutes ran out. Two minutes absorbs a
drive, park, reverse parking manoeuvre or a quick drop-off, while a parked and
locked errand still splits from the next one instead of waiting for the
five-minute stopped rule or sleep. The two minutes are measured on the
readings' own times: a later frame that shows the vehicle left park (a newer
drive or reverse gear, a newer drive or go power state, or speed above 2 mph)
ends the trip only if the park had already lasted two minutes by then, and
otherwise cancels the pending end and keeps one trip. A frame that arrives
much later, such as the wake hours after parking, closes the old trip at the
park time first and can start the next trip. A park reading from before the
trip began, or more than 30 seconds before the latest movement, is a latched
leftover and is ignored. A newer idle power reading does not hide the park.
Vehicles that never report gear keep the sleep rule and the five-minute
stopped rule, and sleep after a park also ends the trip at the park time.

Trip processing uses the vehicle's direct numeric speed when one is present.
Only when direct speed is absent can shared telemetry fusion estimate speed:
it uses successive plausible GNSS fixes after enough movement is observed, or
an increasing odometer when GNSS has not yet shown movement. The source value
is kept intact; an estimate is not written back as a vehicle-reported speed.
Trip distance starts from the odometer reading at the detected shift into
gear, so early odometer steps are retained. When that backdates the start,
the trip also starts at the shift time and at the last location seen while
parked, so duration, average speed, and start places such as Home match the
distance. A shift more than 15 minutes before the first detected motion is
not used, so a missed drive is not attributed to a later trip. Old fixes, implausible jumps, and
parked odometer readings are excluded from trip detection. Historical replay
does not retain power-source provenance. It treats power-only rows as
change-only frames and richer power rows as periodic telemetry. A legacy
power-only row is indistinguishable, so this remains a replay limitation;
live fusion uses the actual sample source.

## Software updates

The same subscription carries the vehicle's software update state. Riviamigo
stores it and shows the newest reading on Health. Each reading has:

- the update phase, such as downloading, ready to install, scheduled, or
  installing
- download and install progress, from 0 to 100
- the seconds remaining in an install countdown
- the expected install time in minutes, and the scheduled time of day
- whether the update is ready to install, and why it cannot install yet, for
  example because the vehicle is not parked or not plugged in
- the result of the last install
- Rivian's reason for the update (a bug fix, a security update, a performance
  upgrade, or new features)
- the installed and offered versions, each with its build's git hash

An update counts as in progress only while Rivian attaches a deployment to it.
The main Rivian feed also reports download and install progress, readiness,
and both git hashes. Those values appear in vehicle status and in Settings >
Raw data. Rivian can ship a build again under the same version number. When
the git hash of the installed build changes, the software history starts a
new entry for the same version. Riviamigo records the hash only from an update that
also carries the version number. Rivian often leaves unchanged values out, so
such an entry can start a little later than the install, usually at the next
reconnect.

Rivian may send none of these values to a vehicle or an account type. Missing
values are hidden, not shown as zero.

## Investigate missing readings

When a maintainer asks for evidence about a missing reading, record an
**ingestion capture** and share the downloaded file:

1. In **Settings → Raw data → Ingestion capture**, an owner or manager selects
   **Start capture** for the affected non-demo vehicle. Recording starts
   immediately and stops on its own after one hour.
2. Reproduce the problem: open and close the doors, drive, plug in, or wait
   for the update that goes missing. A sleeping vehicle may send nothing.
3. Select **Stop**, then **Download**. The file is named
   `riviamigo-capture-<model>-<start time>.jsonl`, with one JSON object per
   line.
4. Share the file with the maintainer as it is. It is safe to share.

Each vehicle keeps only its most recent capture. Starting a new one replaces
the previous file, and a stopped capture is deleted after 24 hours.

A capture file contains:

- a header line with the app version, vehicle model, capture window, event
  counts by kind, and whether any events were dropped or the 50,000-event limit
  was reached;
- `parallax_envelope`: every Parallax frame with its topic, source timestamp
  and age, decode outcome, whether it reached the canonical worker, the decoded
  values, and the raw payload bytes (except GNSS, navigation, and network frames). Body
  frames also list each closure or lock position with the field it maps to, or
  `null` when Riviamigo does not know the position;
- `parallax_connection` and `legacy_connection`: subscribe, close, and
  connection-renewal events for both Rivian streams;
- `legacy_frame`: each legacy WebSocket update with every reported field, its
  value, and Rivian's timestamp, so it can be lined up against Parallax;
- `ingestion`: what the worker did with each sample: its source, values,
  whether it was stored or suppressed as a duplicate, the state it implies,
  and whether charge and power lifecycle signals were updated;
- `trip`: the trip detector's power and speed choices, GNSS and odometer
  evidence, start decision, and transition;
- `poll`: each Rivian GraphQL fetch (vehicle-state baseline, vehicle details,
  wallboxes, charge history, charging schedule) with its outcome. A failed
  fetch records an error class (`auth_required`, `transport`, `http_status`
  with the status code, `graphql`, `denied` when Rivian refused the request
  for this account, `unavailable` when it was skipped because Rivian refused
  it recently, `not_found`, or `other`) instead of the error text. The startup
  fetches run when the vehicle's worker starts, so they appear only in a
  capture that spans an API restart. The baseline's fields also appear as a
  `legacy_frame` with message type `baseline`.

Captures never include coordinates, credentials, the VIN, the vehicle ID, or
vehicle and account names. GNSS frames record only that a location was present.
Rivian error messages and close reasons are free text that can name the
vehicle, so `legacy_connection` events keep only their type, codes, and
Riviamigo's own classification of them.

Operators can still follow API output with
`docker compose --env-file .env -f compose/docker-compose.yml logs -f riviamigo`,
but diagnostic detail now goes to the capture rather than the log. See the
[maintainer runbook](../runbooks/r2-ingestion-diagnostics.md) for reading a
capture, and the [API reference](../api-access.md) for the session-only capture
endpoints.
