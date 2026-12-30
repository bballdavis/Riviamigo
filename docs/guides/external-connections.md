---
title: External connections
description: Configure weather, geocoding, basemap, proxy, privacy, and self-hosted providers.
slug: /using-riviamigo/external-connections/
app_page: settings.external
---

# External connections

Open **Settings > External Connections** to see every service Riviamigo may contact. All signed-in users can read the inventory and its data disclosures. Administrators and super users control the installation-wide policy.

Riviamigo does not send product analytics. These connections exist only to provide a feature you request. External-provider cards show the destination, data sent, last sanitized result, daily request count, and what stops if the connection is disabled. **Disable optional** stops weather, geocoding, basemaps, and remote icon catalog access without deleting stored results.

## GitHub Releases

The Settings heading shows the running build version and links to the [Riviamigo
releases page](https://github.com/bballdavis/Riviamigo/releases). GitHub
Releases is listed alongside the other external connections and controls the
optional checks. The sidebar download icon appears only when a newer release
exists, opens the release page, and does not install or apply an update.

Optional release checks are disabled by default. An administrator or super user
can enable them for the installation and choose hourly, daily, weekly, or
monthly checks (every 30 days). While enabled, each browser checks on its first
open and then at the selected interval while Riviamigo is open. After an
upgrade or rollback it checks again on the next open instead of waiting for the
interval, and right away it compares the release it last found with the
running version, so a stale download icon goes away at once. The browser
requests GitHub's [latest release endpoint](https://docs.github.com/en/rest/releases/releases#get-the-latest-release)
directly; GitHub's endpoint selects the latest published stable release and
excludes drafts and prereleases. The request adds no user, vehicle, or usage
data. GitHub receives the ordinary network metadata needed to serve a browser
request, while Riviamigo receives no check counts or results. The last attempt,
release result, and the version it ran under stay in that browser.

## Weather and outside temperature

Rivian's usable vehicle-state subscription currently provides cabin and driver-set temperatures but rejects its exterior-temperature field. Riviamigo therefore estimates exterior temperature after a drive using Open-Meteo.

- The drive start, end, and each 15-minute point are selected from the exact local route.
- Provider coordinates are rounded to roughly 1 km by default (see [Weather location](#weather-location)), deduplicated, shuffled, and sent in batches of up to 50 locations.
- Exact route points and timestamps stay in Riviamigo. Returned hourly temperatures are mapped back to the local timeline.
- Trips less than five days old use the forecast endpoint; older trips use the archive endpoint.
- The trip summary is a time-weighted average. The same value powers the trip timeline, average-outside-temperature card, and efficiency temperature buckets.
- Stored samples say whether values came from `vehicle`, `open_meteo`, or both. If Rivian supplies a raw exterior value in the future, it wins at covered times.

Remote Open-Meteo is enabled on upgrade to preserve existing behavior. Administrators can choose a custom forecast and archive URL, add a write-only encrypted API key, choose [exact weather coordinates](#weather-location), or disable weather. Disabling weather pauses queued jobs and preserves history. An Open-Meteo-compatible endpoint is the supported self-hosted contract.

### Weather location

**Weather location** on the Open-Meteo card chooses how precisely the coordinates sent to Open-Meteo are rounded. It does not change which points are used. Both options send the same points: the drive's start, its end, and one point every 15 minutes in between, each taken from the local route position nearest that time. A point is skipped when the vehicle itself reported an exterior temperature within about seven and a half minutes of it.

| Option | Rounding | What Open-Meteo receives |
| --- | --- | --- |
| **Approximate (~1 km)**, the default | 2 decimal places | Cell centers about 1.1 km apart north to south, and less east to west. Points that fall in the same cell are merged into one lookup, and the lookups are sent in shuffled order, so the request does not read as a route. |
| **Exact (~1 m)** | 5 decimal places | Positions within about 1 m of the actual road, including where each drive starts and ends. Identical positions are still merged, and the order is still shuffled. |

Accuracy: Open-Meteo's weather models use grids coarser than 1 km, from a few kilometers for the finest regional models to about 10 to 25 km for the historical data behind older drives. Two points a kilometer apart usually read from the same grid cell, so **Exact** rarely changes the temperature. The one place it can is hilly terrain, where Open-Meteo adjusts the model value for the elevation at the requested coordinates. Riviamigo does not tune that adjustment, and the difference is typically small. **Approximate** is recommended: it gives practically the same temperatures without sending road-level positions or drive endpoints such as home and work.

After a fresh install or a sanitized restore, Riviamigo restores the built-in remote connection records automatically. Custom endpoints and encrypted secrets are never recreated. Completed trips with usable coordinates are reconciled in bounded background batches for missing weather and reverse-geocoded locations; trips without usable coordinates are reported as unavailable rather than retried indefinitely.

## Geocoding

Public mode sends exact coordinates or explicitly submitted search text to Nominatim through the Riviamigo server. Exact values are necessary for accurate addresses. Riviamigo checks saved places and cached results first, identifies itself with a static project User-Agent, and limits public requests to one per second. The public service is never queried on every keystroke.

A custom or self-hosted Nominatim base URL can optionally enable debounced autocomplete. The custom selector includes the standard Nominatim-compatible contract and a local Nominatim example; it still uses the normal `/search` and `/reverse` paths. Disabling geocoding stops new searches and automatic trip labels; coordinates, saved places, and cached labels remain.

## Basemaps

Trip geometry remains exact. Basemap resources are requested through an authenticated Riviamigo proxy, so providers see the requested map area and the server connection, not each viewer's browser identity. **Automatic** uses CARTO when an encrypted CARTO Basemap key is stored and OpenFreeMap when it is not. Administrators can pin OpenFreeMap or CARTO; clearing a CARTO key while CARTO is pinned returns the policy to Automatic and therefore OpenFreeMap. CARTO keys are write-only and sent only server-side to CARTO-owned hosts, never to an arbitrary custom tile provider or back to a browser. Request this product-specific key from [CARTO's Basemap-key page](https://carto.com/basemaps/apikey/); it is different from a CARTO API Access Token. Custom XYZ raster templates still require `{z}`, `{x}`, and `{y}`, attribution, and may include an encrypted bearer token. Saving or clearing basemap settings purges the server cache and gives the browser a fresh first-party resource URL.

When OpenFreeMap is resolved, each user can choose Follow appearance, Positron, Bright, Liberty, Dark, Fiord, or 3D (Liberty) in **Settings > Appearance**. Follow appearance selects the light/dark style with the application theme and recolors it to match your palette, with higher-contrast labels; named styles keep OpenFreeMap's original look and remain pinned across theme changes. CARTO and custom raster tiles are shown as the provider draws them. 3D uses Liberty with a pitched, rotatable camera and resets to a flat camera when leaving 3D. OpenFreeMap and CARTO attribution is rendered as accessible links on the map. The browser contacts only Riviamigo's same-origin basemap paths; style JSON, vector tiles, sprites, and glyphs are proxied and revisioned.

Choosing **Disabled** keeps the route on a neutral background. Custom XYZ raster tile servers are supported, including TileServer GL-compatible raster templates; the selector provides a TileServer GL local example. HTTP is accepted only for a confirmed RFC1918 or IPv6-ULA private endpoint with an explicit CIDR allowlist; loopback, link-local, cloud-metadata, unspecified, multicast, and other forbidden ranges are never allowed.

## Local provider caches

Riviamigo keeps a persistent local cache for basemap tiles and address-search results. Reopening a map or repeating an address search uses the local cache instead of contacting the provider again. Reverse-geocoded address records are also stored in the database and survive restarts.

Use **Test with synthetic data** in External Connections to verify a provider without sending vehicle history. If a map has route geometry but its basemap is unavailable, Riviamigo keeps the route visible on a neutral background and identifies the failure. **Map configuration unavailable** means the signed-in basemap configuration request failed; **Loading map** is shown while the routes, style and visible tiles load, which can take a few seconds on a cold cache; **Map tiles unavailable** means they did not finish loading within 20 seconds, or a configured style or tile resource failed and stayed missing. Riviamigo asks again up to three times for whatever failed while the map loads before it says so. It also redraws a map the browser cleared, which phones do to pages in the background. Each state has its own retry action, and actionable browser diagnostics remain available in the local console.

The selected connection shows its entry count and storage use. Administrators can use **Purge cache** when a provider changes data or storage needs to be reclaimed. Purging map tiles means the next view may request a tile again. Purging Nominatim removes lookup-only address records and search results, while preserving addresses attached to trips, charge sessions, or saved places.

## Other connections

- **Iconify:** catalog searches and runtime icon files use the Riviamigo proxy. Disabling it preserves bundled icons and existing supported selections.
- **Fuel prices:** the server downloads monthly U.S. average regular and premium gasoline prices from the U.S. Energy Information Administration for the Ownership page. The request is the same for every installation and contains no vehicle data. It runs in the background when Ownership is opened, at most once a day, and stores the series locally. The page never waits for it: it shows the stored prices and picks up the new ones when the download finishes. If the download fails, a notice says so, the page keeps the last stored prices, and Riviamigo tries again a few hours later. Requests use EIA's shared demo key unless an administrator saves a free [EIA API key](https://www.eia.gov/opendata/register.php) on the connection; the key is encrypted and write-only. Disabling the connection stops downloads; stored months keep working and other months use the flat gas price from **Settings > Ownership**.
- **Vehicle lookup:** when someone adds a comparison vehicle on the Ownership page, the server asks fueleconomy.gov for the year, make, model, and trim lists and the selected vehicle's fuel economy. Only those selections are sent. Disabling the connection removes the search; vehicles can still be added by entering figures by hand.
- **S3-compatible backups:** status is shown here, while endpoint and credential controls remain in **Settings > Backups**.
- **Rivian account:** vehicle connectivity and artwork remain managed from **Settings > Vehicles**. Rivian-provided artwork is fetched with the same encrypted account session used for telemetry, stored under the persistent application cache directory, and served only from first-party cache URLs. While an image is missing, loading, or being repaired, Riviamigo immediately shows the packaged fallback for that vehicle model; the browser never requests a Rivian image URL. Administrators can use **Refresh vehicle artwork** from the vehicle card to fetch a new manifest and invalidate immutable image URLs.

## Custom endpoint safety

Custom endpoints accept HTTPS. HTTP is restricted to confirmed private
destinations. Private service access requires a non-empty CIDR allowlist made
only of RFC1918 IPv4 or IPv6 ULA ranges; the resolved private address must be
inside that list. A legacy private-network opt-in is deliberately represented as
`migration_required` and is disabled until an administrator saves explicit
allowlists. The connection inventory exposes the policy state and canonical
allowlist but never a stored secret.

Riviamigo resolves the hostname both while validating a change and immediately
before each outbound request. It rejects mixed public/private results and pins
the request to the approved resolved addresses while retaining the hostname for
HTTP Host and TLS SNI. It does not follow redirects, so a provider cannot turn
an approved URL into a second destination. The service also rejects executable
and file schemes, credentials/query strings/fragments in custom URLs,
link-local and cloud-metadata addresses, bounds proxy responses, and never
returns stored secrets to the browser. Connection logs omit coordinates,
addresses, search text, query strings, credentials, VINs, and vehicle names.

## Verify a connection

Use **Test with synthetic data** before relying on a provider. The result is separate from runtime health, so testing an unsaved endpoint never overwrites the installed provider's last-success record. Each result shows named checks and safe messages; it uses a generic location, map tile, or icon name rather than a real drive.

For a release or a new self-hosted endpoint, verify every enabled connection, then inspect a signed-in browser's network panel. Browser requests should target only Riviamigo's same-origin basemap and Iconify proxy paths. A configuration or tile failure switches the map to a neutral recovery state with the matching retry action; it must not leave a blank interactive map. See [Frontend error observability](../architecture/frontend-error-observability.md) for the safe diagnostic fields and expected quiet failures.

## Destination checks and bounded caches

Provider DNS is checked for every new outbound request and approved addresses
are pinned for the connection. Mixed public/private answers, metadata and
link-local destinations, and redirects fail closed. Private weather/geocoder
CIDRs must match the saved connection policy; OIDC/S3 private CIDRs are operator
environment settings. Response bodies are bounded by actual bytes, including
chunked transfers.

Basemap resources share a 128 MiB cache budget and expire after seven days by
default. Least-recently-used basemap entries can expire earlier under pressure;
operational Redis keys do not participate. Legacy permanent tile entries are
invalidated in bounded scans during upgrade, so some map requests become cold
cache misses. Manual purge remains available.
