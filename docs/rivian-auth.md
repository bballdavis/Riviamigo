# Rivian Auth Reference

Rivian does not publish a supported public owner API. Riviamigo follows the same
cloud API shape used by the unofficial Home Assistant Rivian integration and the
`rivian-python-client` package.

## Upstream References

- Home Assistant integration: `https://github.com/bretterer/home-assistant-rivian`
- Client library pinned by that integration: `rivian-python-client[ble]==2.0.0`
- Source file to compare when auth breaks: `rivian/rivian.py`
- Rivian Roamer account-linking guide: `https://rivianroamer.com/guides/account-linking`
- `rivian-ls` implementation notes: `https://github.com/pfrederiksen/rivian-ls/blob/main/CLAUDE.md`

## Current Endpoints

- GraphQL gateway: `https://rivian.com/api/gql/gateway/graphql`
- The separate charging endpoint (`https://rivian.com/api/gql/chrg/user/graphql`) was retired on 2026-12-02 and returns 404. Wallbox, charge-history and live-session queries now go to the gateway.
- Vehicle state WebSocket: `wss://api.rivian.com/gql-consumer-subscriptions/graphql`

## Required Headers

Base GraphQL requests should include:

- `User-Agent: RivianApp/707 CFNetwork/1237 Darwin/20.4.0`
- `Accept: application/json`
- `Content-Type: application/json`
- `Apollographql-Client-Name: com.rivian.ios.consumer-apollo-ios`
- `dc-cid: m-ios-<uuid>`

After creating a CSRF session, login and OTP requests also include:

- `Csrf-Token: <csrfToken>`
- `A-Sess: <appSessionToken>`

Authenticated GraphQL requests generally use:

- `A-Sess: <appSessionToken>`
- `U-Sess: <userSessionToken>`
- `Authorization: Bearer <accessToken>`

The GraphQL WebSocket uses the `graphql-transport-ws` subprotocol. Its
handshake carries `A-Sess`, `U-Sess`, and `Csrf-Token`; `connection_init` also
sends `u-sess` in the payload.

The worker starts two subscriptions on the same authenticated socket: the
partial `vehicleState($vehicleID: String!)` stream and
`chargingSession($vehicleID: String!)`. The latter is the live charging source;
its `liveData` contains power, energy, range, elapsed/remaining seconds, price,
currency, and charger state, while `chartData` contains observed SoC/power
points. `getLiveSessionHistory($vehicleId: ID!)` remains a REST reconciliation
query after a session, not a replacement for the live stream.

## Login Flow

1. Call `CreateCSRFToken`.
2. Save `csrfToken` and `appSessionToken`.
3. Call `Login` with email/password and the CSRF/app-session headers.
4. If Rivian returns `MobileMFALoginResponse`, save `otpToken` plus the CSRF
   session and ask the user for the MFA code.
5. Call `LoginWithOTP` with email, `otpCode`, and `otpToken`.
6. Save `accessToken`, `refreshToken`, `userSessionToken`, `appSessionToken`,
   `csrfToken`, and the creation timestamp.
7. Call `getUserInfo` against the same gateway to read
   `currentUser.vehicles[].id`, `vin`, `name`, and `vehicle.model`. The model
   year shown during discovery is decoded from the VIN.
8. `/v1/vehicles/connect` returns those vehicle summaries. The browser must
   follow a successful connect by calling `POST /v1/vehicles`, which encrypts
   and persists the temporary token bundle from Redis into
   `riviamigo.vehicle_credentials` and sets `users.default_vehicle_id` if it is
   currently empty.

Refreshing credentials for an existing vehicle uses the same encrypted storage
path and immediately sends a worker-restart command. This matters after a restore:
provider credentials are intentionally redacted from recovery packages, so the
vehicle can exist in PostgreSQL without a credential row. Startup still runs the
vehicle worker long enough to replace stale `authorized`/`connected` state with
an actionable `needs_reauth` status. After the user reconnects the Rivian
account, the supervisor replaces that completed worker and starts ingestion
immediately. A worker that is still running is stopped and replaced as well,
because it would keep its open Rivian connection and never repeat its startup
sync with the new credentials; the new worker starts only after the old one has
stopped, so one vehicle never runs two. A successful refresh should therefore
be followed by worker health and telemetry-timestamp checks, not only by an
`authorized` database state.

A vehicle whose collection a manager paused is the exception: the refresh
stores the credentials and marks the vehicle `authorized`, but sends no
worker-restart command and does not wait for vehicle data. The response reports
`connection_status` and `telemetry_status` as `paused`, and resuming the
vehicle starts the worker.

## Advisory Renewal Policy

Riviamigo treats the durable token bundle creation time as the most recent full
Rivian authentication. The API derives `expected_renewal_at` at 180 days and a
typed `renewal_state`: `healthy`, `renewal_soon`, `renewal_due`, or
`reauth_required`. The seven-day `renewal_soon` threshold is an application
policy informed by current unofficial-client behavior, not an official Rivian
expiry guarantee. Observed credential rejection always overrides the timer.

The Rivian account entry in `GET /v1/settings/external-connections` is
computed per caller: the earliest credential time, the credential-rejection
override, and the reported worker health and message cover only vehicles the
caller is a member of (only the key's vehicle for a vehicle-scoped API key),
and leave out vehicles whose collection is paused. One user's vehicle needing
reauthorization therefore does not mark the connection `reauth_required` for
members of other vehicles, and its worker message is not shown to them.

A successful full login or OTP credential refresh resets the creation time.
Automatic CSRF/app-session renewal preserves it because that rotation does not
represent a new long-lived Rivian authorization. Do not move the advisory date
from routine WebSocket reconnects or short-lived session refreshes.

The credential-refresh route verifies the selected Rivian vehicle before
storage, starts the worker (replacing one that is still running), and waits for
runtime health plus vehicle discovery
for a bounded interval. It returns `telemetry_status: connected` only after that
proof. A bounded timeout returns `waiting_for_vehicle_data` with a recoverable message while
retaining the valid encrypted credentials. The browser invalidates the vehicle,
status, and health queries and explicitly reconnects the live vehicle socket
after either result.

## Account Roles and Refused Requests

`getUserInfo` lists the account's `roles` on each vehicle: `primary-owner` for
the owner and `driver` for an Authorized Driver invited by the owner. Riviamigo
asks for them in a separate request (so a failure there never blocks
connecting) when a Rivian account signs in and at each worker start, and keeps
the result in `vehicle_runtime_state.rivian_access` (`owner`, `driver`, or
NULL when unknown).

Rivian refuses even this request to a keyless Authorized Driver account: it
answers `currentUser.vehicles` with `User is unauthenticated`
[`INTERNAL_SERVER_ERROR`], so the role stays unknown. A refusal at sign-in (a
new vehicle or a login refresh), on a session that was just created, is noted
under the `account_role` key of
`vehicle_runtime_state.rivian_unavailable_operations` and cleared once Rivian
answers. The worker's own role read never notes it: it logs the refusal at
info level once per worker start (`rivian account role not available to this
account`) and at debug on the periodic recheck. An owner's long-running session
can drift into the same refusal, as can two servers sharing an owner's login,
and signing in again clears it, so only the sign-in refusal says anything
about the account. Migration `0055_forget_worker_role_refusals.sql` removed the
notes earlier versions let the worker write, so vehicles connected before
stopped being asked without signing in again.

Even a sign-in refusal is never taken as proof of a driver account. Instead,
an owner or manager of the vehicle can declare it with
the **Authorized Driver** switch in the vehicle editor in **Settings >
Vehicles** (`PUT /v1/vehicles/{id}/rivian-access` with
`{"driver_declared": true}`), which sets `vehicles.rivian_driver_declared`.
The switch is a staged field of the editor, saved with the page's Save bar, and
is offered only while Rivian has not reported a role and either refused the role
read or a declaration is already set; the vehicle card shows **Rivian account:
Authorized Driver** whenever `rivian_access` is `driver`.
The declaration stands in only while Rivian has not reported a role; a role
Rivian reports always wins, so an owner's account is never treated as a
driver's. It survives login refreshes and takes effect from the next
background read, without restarting the worker. Once Rivian reports the
owner (at sign-in or a worker role read), the declaration is withdrawn, so it
cannot outlive a switch to the owner's account.

When a vehicle is added, the same refusal is read from the sign-in session that
was just created, so it cannot be explained by two servers sharing a login
session. `/v1/vehicles/connect` then marks each vehicle summary
`access_refused: true` (and leaves `access` empty) when the roles request
answered `User is unauthenticated` without the `UNAUTHENTICATED` code. Besides
noting it under `account_role`, as for a login refresh, the sign-in never acts
on the refusal: it never turns on the declaration. The browser shows a notification after the vehicle is added, with
a **Read how and why** link to the guide section "When Rivian doesn't report
the role" (page id `connect.authorized-driver`). It appears only for a newly
added vehicle, not for a login refresh or a vehicle that was already set up, and
not when Rivian named the role. A refusal with `UNAUTHENTICATED`, or any other
error such as a timeout, is not flagged: the role stays unknown, the sign-in is
unaffected, and nothing asks until a later sign-in is refused or a manager
declares the account.

`GET /v1/vehicles` returns `rivian_access` (the role background reads go by:
the reported one, else `driver` when declared), `rivian_access_reported`,
`rivian_driver_declared`, and `rivian_access_refused` (Rivian refused the
role read at the last sign-in). Settings and the Charging page use the last one
to ask whether the account is a driver's. Each Charging note can be hidden per user and vehicle,
through `dismissed_notices` in the user's preferences; hiding one changes
nothing the worker does.

Rivian refuses an Authorized Driver account owner-level requests: charge
history, wallboxes, the charging schedule, the vehicle-state baseline and
vehicle details. It answers with HTTP 200 and a GraphQL error carrying
`INTERNAL_SERVER_ERROR`, either `User is unauthenticated` or `Unexpected error
occurred`, while the live subscription keeps working. Only
`extensions.code = "UNAUTHENTICATED"` (or HTTP 401) is a sign-in failure that
rotates the CSRF pair and counts toward `needs_reauth`. `User is
unauthenticated` with another code is classified as a refusal
(`RequestError::Denied`) and never touches the sign-in state; the same message
also appears on an owner's account when two servers poll one Rivian login, or
once an owner's long-running session has drifted. Refreshing the Rivian login
clears both.

`ingestion::rivian_poll::account_access::gated` wraps the background reads.
A refused read (a denial, or on a driver account, reported or declared, any
GraphQL error from one of the five reads above; live-session history must be denied outright) is stored
in `vehicle_runtime_state.rivian_unavailable_operations` with its time, logged
once at info level (`rivian poll not available to this account`), and skipped.
On a driver account, reported or declared, the five reads Rivian refuses
drivers stay skipped until something clears the refusal; no timer retries them.
Clearing happens when the Rivian login is refreshed, when the manager turns the
**Authorized Driver** switch off (and Rivian has not itself reported a driver),
when a successful manual backfill or schedule edit shows Rivian answers, or when
Rivian reports an owner, after which the account is not a driver's and the
usual hour applies. Every other refused read, including live-session history on
a driver account, is tried again after 24 hours on a driver account or one
hour otherwise, and a success clears it. Requests someone asks for, such as
charging-schedule edits, are never skipped.

The roles request is never skipped, so it doubles as the worker's sign-in
check. It runs at worker start and in place of each skipped periodic
charge-history sync, and an expired session there counts toward
`needs_reauth` like any other background read. A driver account whose login
expires is therefore flagged on the usual cadence, not a day later. GraphQL
error log lines include the failing field's path (field names and list
indexes only).

## Local Riviamigo Auth Gotcha

`/v1/vehicles/connect` is protected by Riviamigo's own JWT. A browser-side
`401 Unauthorized` on that route can mean the local 15-minute Riviamigo access
token expired before Rivian was contacted. The web API client retries protected
requests once after calling `/v1/auth/refresh`.

If the UI returns to "Add a Vehicle" after a successful Rivian login, check:

- Redis key `rivian:connect:<user_id>` exists: Rivian auth succeeded but has not
  been persisted.
- `riviamigo.vehicles` has no row for the user: the browser did not complete
  `POST /v1/vehicles`.
- `users.default_vehicle_id` is null: the dashboard will continue to show the
  empty vehicle state even though Rivian auth temporarily succeeded.
