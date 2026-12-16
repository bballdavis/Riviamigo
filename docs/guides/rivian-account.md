---
title: Rivian account setup
description: Connect a Rivian account and handle MFA or authentication repair.
slug: /getting-started/rivian-account/
app_page:
  - connect
  - connect.otp
  - connect.authorized-driver#when-rivian-doesnt-report-the-role
  - settings.vehicles
---

# Rivian account setup

After you create your Riviamigo owner account, open **Settings → Vehicles** and choose **Add Vehicle**.

1. Enter the email address and password for your Rivian account.
2. Complete the one-time passcode (OTP) Rivian sends through its normal authentication flow.
3. Riviamigo encrypts the credentials at rest, saves the vehicle, and starts its
   telemetry collector. The completion screen distinguishes that durable save
   from telemetry readiness.

If Rivian rejects the email, password, or verification code, Riviamigo shows that specific correction beside the form. If the secure sign-in handoff expires before the vehicle is added, start again from the account step.

The first update can take a little while, especially if the vehicle is asleep.
You can open the dashboard while the collector starts. If startup reports that
it needs attention, use the vehicle health details and app logs; successfully
saving a vehicle does not require a container restart. Riviamigo uses Rivian's
unofficial API and WebSocket behavior, so upstream changes can occasionally
require a project update.

## Authorized Driver accounts

You can connect with an Authorized Driver account that the owner invited
instead of the owner's account. The live feed works the same way, but
Rivian doesn't give driver accounts the owner's charging history, home
chargers (wallboxes), charging schedule, the vehicle's starting state snapshot
or its vehicle details. When you add the vehicle, Riviamigo reads the
account's role from Rivian and says so on the completion screen (and, when the
account has several vehicles, with an **Authorized Driver** label in the
vehicle list), and the **Charging** page shows a note at the top. Charging then lists
the sessions Riviamigo records while connected; to sync Rivian's full history,
refresh the Rivian login with the owner's account.

Riviamigo stops asking Rivian for these on a driver account, so the app log
shows `rivian poll not available to this account` once per request instead of a
warning at every connection. It asks again only if you refresh the Rivian
login, if you turn **Authorized Driver** off (see below), or if Rivian reports
the account as the owner's.

### When Rivian doesn't report the role

Rivian refuses some driver accounts, such as a keyless one, even the request
that lists the account's role. Riviamigo then can't tell a driver account from
an owner's, so some refused reads (those Rivian answers with `Unexpected
error occurred`) keep being logged as warnings at every connection, the rest
are retried every hour instead of being left alone, and the
**Charging** page asks **Is this an Authorized Driver account?** instead of
showing the note. Riviamigo asks only when Rivian refuses this as you sign in,
with a session that was just created; a refusal later on, in a session that has
been running, can happen to an owner's account too (see below), so it doesn't
ask then. When you add a vehicle and Rivian won't name the role, a notification says so
right away, with a **Read how and why** link to this section. To fix it, open **Settings > Vehicles**, select the pencil
(**Edit vehicle**) on the vehicle's card, turn on **Authorized Driver** at the
bottom of the editor, and select **Save** (owners and managers of the vehicle
can change it). The info icon beside the switch explains what it does. The
vehicle's card then shows **Rivian account: Authorized Driver**, and from the
next check Riviamigo handles the account like any other driver account, with no
restart needed. Turning the switch off again makes the reads Rivian had refused
run again at their next turn.

If the switch isn't there for a keyless driver account, refresh the Rivian login
in **Settings > Vehicles** and look again. Riviamigo learns that Rivian won't
name the role only at a sign-in, so a vehicle connected with an earlier version
of Riviamigo, or whose sign-in check failed for another reason such as a
timeout, doesn't offer it until then.

Either **Charging** note has a **Don’t show again** button. It hides that note
for you, for that vehicle, on every device you sign in on; other people who
share the vehicle still see it. Hiding a note doesn't change what Riviamigo
collects or how it treats the account.

The switch appears only while Rivian hasn't reported a role and has refused to
(or you have already turned it on). If Rivian later lists the account as the
owner or a driver, its answer wins and the switch goes away. Riviamigo turns
the setting off by itself once Rivian lists the account as the owner, for
example after you refresh the login with the owner's account.

### When an owner's account is refused reads

Rivian sometimes refuses an owner's account the reads an owner normally gets:
its role, charging history, home chargers, the charging schedule, the starting
state snapshot and vehicle details. It happens after a Rivian session has been
running for a long time, and while another server or integration is signed in
with the same Rivian login. The live feed keeps working, so the dashboard looks
normal, but charging history from Rivian stops syncing and the app log shows
`rivian poll not available to this account` and `rivian account role not
available to this account`.

To fix it, refresh the Rivian login in **Settings > Vehicles** with the
owner's account. If another server or integration uses the same Rivian login,
pause or sign it out first. The new session gets the owner's reads back:
Riviamigo reads the role and keeps it, and the reads it skipped start again
right away. Riviamigo doesn't ask whether the account is a driver's for a
refusal like this, because it didn't happen at sign-in.

## Vehicle generation and battery capacity

In **Settings > Vehicles**, the R1 battery generation uses the vehicle's model
year: 2025 and newer are Gen 2; earlier model years are Gen 1. Riviamigo
decodes the year from the vehicle's saved VIN each time Settings loads, so a
vehicle with a valid VIN shows its year immediately after upgrading, without
another Rivian request. R2 vehicles default to the R2 pack; model year does not
select an R1 generation for them.

Riviamigo saves the VIN when you add a vehicle and refreshes it when you renew
the Rivian connection or the collector starts, including for vehicles added
before the VIN was captured. If the year is missing, let the collector connect
successfully, then reload Settings. Removing and re-adding the vehicle is not
necessary. If the year remains unavailable, check the app logs for
`fetch_vehicle_enrichment failed` or `vehicle model year unavailable`; a
connected telemetry stream alone does not prove that account metadata was
fetched successfully.

If the model year is unavailable, Riviamigo uses a generation hint in the model
name or a matching saved battery-capacity preset, falling back to Gen 1 when
neither is available.

A corrected generation does not overwrite your saved factory battery capacity.
If that capacity matches only the other generation's presets, it appears as
**Custom** under the corrected generation, with a note that the saved capacity
matches the other generation's pack. Select the appropriate pack and save to
correct a previously saved default. Model year identifies the generation, not
whether the vehicle has a Standard, Large, or Max pack.

## Estimated connection renewal

Riviamigo records the time of each complete Rivian sign-in and shows an
estimated renewal date 180 days later. Starting seven days before that date,
the sidebar and **Settings → Vehicles** recommend refreshing the Rivian login.
The estimate is based on current behavior documented by unofficial Rivian
clients; Rivian does not publish a supported token-lifetime contract.

This reminder is preventive, not a statement that the connection has already
expired. A password change, account unlink, or Rivian-side revocation can still
require an earlier sign-in. Riviamigo automatically renews the shorter-lived
CSRF and application-session pair without moving the 180-day estimate, but a
complete Rivian account renewal remains a user-assisted flow.

Choose **Refresh Rivian login** on the vehicle card. Completion waits for the
new credentials to be verified and for vehicle discovery to succeed. The
sidebar, vehicle list, health state, and live telemetry connection then refresh
without a browser reload. If credentials are saved but telemetry is still
starting, Riviamigo keeps the new credentials and shows a recoverable waiting
state.

## Pausing data collection

An owner or manager can pause the Rivian connection for one vehicle with the
pause button on its card in **Settings → Vehicles**. While paused, Riviamigo
stops live data, charge history sync, and artwork repair for that vehicle, and
the card shows **Paused**. Recorded history stays available. The play button
resumes collection. The choice is saved, so a paused vehicle stays paused after
a restart. Refreshing the Rivian login for a paused vehicle saves the new
credentials but leaves collection paused; resume the vehicle to reconnect.

Pause a vehicle before running a second copy of the same data, such as a
restored backup on a test machine. Two servers polling one Rivian account
interfere with each other, and Rivian requests start failing with
`User is unauthenticated`. Riviamigo then logs
`rivian poll not available to this account` and tries those requests again an
hour later, so they recover by themselves once the other copy is paused.

## Several vehicles on one Rivian account

Rivian reports charging history for the whole account, so each session is
matched to a vehicle before it is stored. A session Rivian ties to one of your
vehicles goes to that vehicle, and a session tied to a different vehicle is
never stored against yours. A session Rivian reports without a vehicle is kept
only when your vehicle is the only one on the account; once a second vehicle or
a second user shares the Rivian login, those sessions are skipped rather than
guessed. Charge-history backfill and the history repairs also move a session
that an earlier release stored against the wrong one of your vehicles, when
Rivian's record names the right one. For the details and the repair commands,
see the
[vehicle history rebuild runbook](../runbooks/vehicle-history-rebuild.md).

## Troubleshooting

- Watch the app logs with `docker compose --env-file .env -f compose/docker-compose.yml logs -f riviamigo`.
- If authentication expires or is revoked, use **Refresh Rivian login** on the existing vehicle. Removing the vehicle is not required.
- If an OTP does not arrive, confirm the phone number on the Rivian account and retry from Settings.
- If the app reports temporary secure-session storage is unavailable, do not keep retrying Rivian credentials. Confirm the Riviamigo container is healthy, then inspect its logs for `secure session store unavailable`; this means the server cannot authenticate to or reach its Redis session store.

Rivian requests carry the information necessary to authenticate and collect vehicle data. See [privacy](../privacy.md) for the wider data-flow picture.
