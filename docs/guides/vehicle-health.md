---
title: Vehicle Health
description: Read the Health page, which shows collector status, 12V and thermal readings, diagnostics, tires, doors and windows, software updates, and software history.
slug: /using-riviamigo/vehicle-health/
sidebar_label: Vehicle Health
app_page: health
---

# Vehicle Health

The **Health** page (`/vehicle-health`, titled **Vehicle Health**) gathers
mechanical signals, software state, and how fresh your telemetry is. It is a
read-only page. With more than one vehicle, use the picker at the top right to
switch. The **Efficiency** display toggle appears there too, unless your units
are set to custom.

## Top of the page

The hero card on the left shows the vehicle name, model, odometer, VIN, and a
picture. Four status tiles sit under it:

| Tile | What it shows |
| --- | --- |
| **Collector** | Whether Riviamigo's connection to Rivian is healthy. |
| **12V** | The 12V battery's health, as Rivian reports it. |
| **Thermal** | **No event**, or the high-voltage thermal event Rivian reports. |
| **Tires** | **Normal**, **Check**, **Partial**, or **Unavailable**. |

Each tile shows its state as text, such as **Normal** or **Check**. Hover a
tile, focus it with the keyboard, or tap it to open its explanation card:

- what the tile measures, in plain words;
- the readings behind the state, such as the collector status, your Rivian
  sign-in, and the last vehicle event, or each tire's pressure against the
  target;
- **Why**, when it is not normal: for example, "All four tires are below the
  48 psi target (43 psi).";
- **What to do**: practical next steps, such as inflating to the pressure on
  the driver door placard, signing in to Rivian again from **Settings >
  Vehicles**, or booking a Rivian Service visit for a weak 12V battery. A
  normal tile says **Nothing to do.**;
- when it was last updated, and which card selecting it opens.

The reasons come from the same readings the cards below show.

Anything on this page with a small "i" has an explanation like this, and a value
that is missing or out of date always says why.

Select a tile to jump to the card with its details: **Collector** to Signal
Freshness, **12V** to 12V Battery, **Thermal** to HV Thermal Activity, and
**Tires** to Tire Pressure. The page glides there, or jumps if your device is
set to reduce motion, and keyboard focus moves to the card. On a touch screen
the first tap shows the explanation, which ends with "Tap again to open…", and
a second tap on the same tile goes to the card.

On the right are these compact panels:

- **Connectivity** shows Wi-Fi signal, throughput, and Wi-Fi status. It needs
  the extended telemetry collector. See
  [Extended Vehicle Telemetry](./extended-vehicle-telemetry.md). Hover over
  or tap **Wi-Fi signal** for what the current strength means for software
  downloads:

  | Signal | Strength | In practice |
  | --- | --- | --- |
  | **Strong** | -55 dBm or better | Enough for large software downloads |
  | **Good** | -67 to -56 dBm | Downloads should run without trouble |
  | **Fair** | -75 to -68 dBm | Works, but a download may be slow |
  | **Weak** | Below -75 dBm | A download may stall or fail |

- **Rivian estimates** appears when Rivian reports any of them: **Est.
  Efficiency**, **Vehicle mass**, and **Cold-weather impact**. These are
  Rivian's own estimates, from the same extended telemetry collector.
  **Est. Efficiency** is Rivian's *learned* efficiency. Under it,
  **Rivian reference** is a separate reference efficiency figure from Rivian,
  and it can be present even when the learned value is missing. When Rivian
  hasn't sent a learned efficiency, the line reads **Not reported yet**
  instead of a dash, and the hover says so and gives the reference. If
  Rivian's newest updates don't include a learned efficiency but an earlier
  one did, the line shows that last learned value with **Last sent** and its
  date under it, and the reference moves to the hover. Efficiency follows
  your efficiency display setting.
- **Drive conditions** appears when the vehicle reports any of them:
  **Battery temperature**, with its coldest and hottest cell, **Limited by the
  cold** (regen, acceleration, or power held back because the battery is cold),
  and **Trailer**. Each is the last value sent, so they stay as they were while
  the vehicle sleeps. The same readings for a past drive are on
  [its trip page](./trips.md#driver-trailer-and-battery-temperature).
- **Signal Freshness** shows **Live**, **Recent**, **Stale**, or **Old**, the
  last vehicle event, when the page's data was generated, and the extended
  telemetry **Acquisition** state. The last vehicle event is the last time the
  vehicle sent anything: a changed reading, or a check-in with nothing new. It
  is **Live** for 15 minutes, then **Recent** until two hours, **Stale** until
  24 hours, and **Old** after that. A parked vehicle that is asleep sends
  little, so Stale or Old is normal then. Hover over a line, or tap it, for
  what it means and whether anything needs doing. The Acquisition popup answers
  first, with the connection's technical details in smaller text below.

## Status panels

Three thin rows follow, each with its state on the right. Hover over
or tap a row, or focus its "i", for what its value means and what to do.

- **12V Battery**: Rivian's health flag for the small battery that runs the
  computers, locks, lights, and door handles and wakes the vehicle.
  `NORMAL_OPERATION` shows as **Normal**. Rivian reports only a pass or fault
  flag, not a voltage, so there is no charge level to show. Any other value
  means the vehicle flagged the battery, and the card suggests a Rivian
  Service visit.
- **HV Thermal Activity**: Rivian's alert for a thermal event in the
  high-voltage battery. Rivian sends `off`, `none`, or `undefined` while
  nothing is happening, which shows as **No event**. The card also counts the
  readings in the last 30 days that reported an actual event. Readings of
  `off`, `none`, or `undefined` are not counted.
- **Software**: the installed version, and a second badge when an update is
  available or under way, such as **2026.12.0 available** or **Downloading
  42%**. The card shows the installed and available versions, the
  over-the-air update stage in plain words (such as **Ready to download**,
  **Downloading · 42%**, **Download paused, no connection**, or **Scheduled to
  install**) with a progress bar while it downloads or installs, the update
  type (such as **Bug fix** or **Security update**), when it is scheduled to
  install, how long the install is expected to take, the time left before an
  install starts, what the install is waiting for (such as "Waiting for: park
  the vehicle, plug in"), whether the last update failed to install, and
  what to do next.
  A row is left out when Rivian has not reported it for your vehicle.
  **Release notes** links to Rivian's notes when they are known.

  When Rivian re-ships a fix under the same version number, the new build
  shows as available with its short build hash, such as **2026.12.0
  (0a1b2c3)**. That needs Rivian to send a build hash for both the installed
  and the available build.

## Diagnostics

The Diagnostics card has one badge and a grid of rows. Each row shows a
reading from the latest vehicle status:

- Brake Fluid
- Wiper Fluid
- Service Mode
- Alarm
- Gear Guard Cable
- Charge Port
- Charger Derate
- Defrost
- Cabin Precondition

The badge summarizes the rows Rivian has reported:

| Badge | Meaning |
| --- | --- |
| **All clear** | Every reported row is normal. |
| **Active** | Something is running, such as defrost, but nothing is wrong. |
| **Check** | At least one row needs a look. |
| **Attention** | At least one row needs action. |
| **Unavailable** | No row has a reading yet. |

Hover or tap a **Check** or **Attention** badge to see the rows behind it,
such as "Charge Port: Open".

Hover, focus, or tap any row to open the same kind of explanation card as the
tiles: what the reading is, what its current value means, and what to do. For
example, **Charge Port: Open** suggests closing the door when you aren't
charging, **Brake Fluid** that needs a look suggests a Rivian Service visit
(low brake fluid can mean worn pads or a leak), and **Defrost: On** explains
that it turns itself off once the glass is clear. Rows that are fine say so,
and the card ends with when the reading last updated.

Some rows read differently by model:

- **Gear Guard Cable** is the lock on the R1T's Gear Guard cable in the bed,
  not the alarm or the Gear Guard cameras. The info mark beside it says so. An
  R1S has no cable port, so there the row shows **N/A** with "No cable port on
  this model" and never counts toward the badge.
- **Cabin Precondition** shows **Idle** when Rivian reports that nothing is
  preconditioning.

## Tires, doors, and windows

- **Tire Pressure** shows the four tires with their pressure, a badge for the
  overall state, and when the reading was updated. A tire with a faulty sensor
  shows **Invalid Sensor** and no pressure. A full-width chip at the top shows
  the target pressure, which comes from your vehicle's settings. If you own or
  manage the vehicle, its **Change** button opens the vehicle in **Settings >
  Vehicles** with the **Target Tire Pressure** field selected; otherwise the
  chip names **Settings > Vehicles**. A tire 3 psi or more below the target
  makes the badge **Check**, and a tag beside its reading says how far off it
  is, such as **5 low**; the other tires then show **OK**. Hover, focus, or tap a
  **Check** badge to see the reason.
- **Doors and Windows** has a card for each opening your model has: the frunk,
  the liftgate or tailgate, and the four doors. A door's card shows the door
  and its window, such as **Door closed** and **Window open**. On an R2 that
  reports its rear drop glass, the liftgate card shows the glass too. Gray
  **No data** means the vehicle has not reported that part. One that is moving
  shows **Opening…** or **Closing…**. Hover over a card, focus it, or tap it
  for the door, its lock, and its window in words, when they were last
  updated, and whether anything needs doing.

  The badge reads **Secured** or how many doors and gates are open. Windows do
  not change it, because a Rivian can be locked with its windows vented.
  Rivian reports a vented window as open, so Riviamigo can't tell the two
  apart.

## Software

The Software card at the bottom of the page brings the software details
together. Its badge reads **Up to date**, **Update available**, or the stage
of an update that is under way, such as **Downloading 42%** or **Scheduled**.

- **Installed** shows the version running on the vehicle, its short build hash
  when Rivian sends one, and when Riviamigo first saw it. With nothing waiting,
  it also carries the release notes link and, only if the last update failed
  or couldn't start installing, a line saying so. A successful install is not
  called out: the installed version already says it.
- **Update** appears only while an update is available or under way. It shows
  the available version with its build hash and update type, a progress bar
  while it downloads or installs, and one line of details under it: the
  scheduled install time (only when the install is scheduled), the expected
  install time, the time left before an install starts, a failed last update,
  and the release notes link. What the install is waiting for sits below that
  line. Details Rivian has not reported are left out.
- **History** lists every build Riviamigo has seen, newest first: its version,
  its short build hash when known, the dates it was seen, and for how long.
  The current build is marked **Current**. A build re-shipped under the same
  version number gets its own entry. After four builds, **Show all** opens the
  rest.

The scheduled install time is the vehicle's own clock time.

## Editing this page

Health is not an editable dashboard and has no chart widgets. See
[Edit a dashboard](./dashboard-editing.md#pages-you-cannot-edit).
