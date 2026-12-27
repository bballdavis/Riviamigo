# Privacy

Riviamigo is designed so the dashboard, database, and backups live in infrastructure you operate. It does not include product analytics, tracking pixels, or telemetry sent to a Riviamigo-operated analytics service.

## What stays with your installation

Vehicle telemetry, account records, dashboards, and application data are stored in your Riviamigo database and any backup destination you configure. Rivian credentials are encrypted at rest using the installation's age key.

Your host, reverse proxy, identity provider, and backup provider have their own logs and retention policies. Configure them to match your privacy expectations.

While a vehicle is navigating, its planned route, stop names, and arrival time are shown live on the Vehicle Overview map to signed-in members of that vehicle. Riviamigo does not keep them: they are held in the server's memory and sent over the live connection, and are never written to the database, telemetry history, trips, backups, or logs. They are gone when navigation ends or the server restarts. What is kept from a plan is its figures up to the next stop, so a trip can show how the estimate compared: the battery level at the start and expected on arrival, energy, distance, and duration. The path the vehicle actually drives is still recorded as a trip, as for any drive.

Trips record which driver profile was in use. Rivian sends an opaque profile ID and no name; Riviamigo stores a one-way hash of it, made separately for each vehicle, and only the name you type yourself. Everyone who can see the vehicle's trips can see who drove, but an API key can't. A diagnostic capture never includes the profile.

Vehicle ingestion diagnostics are off by default and can be enabled by an owner or manager for one hour at a time. They record field coverage, timestamps, and decode outcomes for troubleshooting; they do not record raw upstream payloads, credentials, or precise coordinates.

## Requests to other services

Riviamigo still needs to communicate with services that make its features work:

- **Rivian:** account authentication, vehicle telemetry, and vehicle-artwork requests. Artwork is retrieved through the same encrypted account session, mirrored onto persistent local storage, and then served only from Riviamigo cache URLs or a local placeholder. The browser retrieves cache bytes through the existing authenticated Riviamigo API and never contacts Rivian artwork hosts directly. Loaded artwork is kept in the browser's IndexedDB so reloads do not download it again; it is removed when the vehicle no longer uses it and cleared when you sign out.
- **Open-Meteo:** completed-drive weather enrichment. Riviamigo selects exact local route samples, then rounds provider coordinates to roughly 1 km by default, deduplicates them, randomizes their batch order, and sends the drive's UTC date span. Exact weather coordinates (about 1 m, including where drives start and end) are an administrator option; see [Weather location](./guides/external-connections.md#weather-location) for what each choice sends.
- **OpenStreetMap Nominatim:** explicitly submitted search text or exact reverse-geocoding coordinates. Accuracy requires exact input. Requests are sent by the Riviamigo server, cached, and throttled; public mode does not autocomplete.
- **OpenFreeMap/CARTO basemap resources:** exact tile coordinates reveal the requested map area. Style JSON, vector tiles, sprites, glyphs, or raster tiles are fetched by an authenticated Riviamigo server proxy, so providers see the server connection rather than each viewer's browser identity.
- **Iconify:** explicit icon searches and missing icon resources, through the Riviamigo server proxy.
- **U.S. Energy Information Administration:** a fixed request for national average gasoline prices, sent by the server at most daily while the Ownership page is in use. It carries no vehicle or account data, and an EIA API key only if an administrator saved one.
- **fueleconomy.gov:** the year, make, model, and trim chosen when adding a comparison vehicle on the Ownership page, sent by the server.
- **Your configured S3-compatible backup service:** backup uploads, only when you enable it.
- **Your configured OIDC provider:** when SSO is enabled, Riviamigo sends the
  server-side authorization-code exchange and receives the claims required for
  login or explicit account linking. The provider's issuer, subject, email, and
  claim data are governed by that provider's privacy policy and logs. Riviamigo
  does not send vehicle telemetry or Rivian credentials to the OIDC provider.

These are feature requests, not product analytics. Their operators may have their own privacy policies and server logs. **Settings > External Connections** shows the exact disclosure and feature loss for each service. Administrators can disable optional connections or use self-hosted weather, Nominatim, and XYZ tile endpoints. Disabling a connection preserves data already stored. The connection verifier uses synthetic payloads and stores its outcome separately from normal runtime health; it does not expose secrets or provider query strings.

Riviamigo does not forward browser cookies, authorization headers, referrers, usernames, vehicle names, VINs, or unrelated telemetry to optional providers. Connection-health logs do not store coordinates, addresses, search text, or provider query strings. Persistent address-search cache keys use a digest rather than storing the search text in Redis. Proxying removes unnecessary browser identity, but it cannot hide an exact address query or map area without breaking the requested feature.

OIDC client secrets are write-only in the UI and are excluded from recovery
packages. Review the provider's claim and retention settings before enabling
automatic signup or verified-email account linking.

## Bundled demo data

Administrators can create R1T, R1S, and R2 demo vehicles without Rivian credentials. Their rolling 14-day history is illustrative and read-only: it uses aggregate density measured from a human-reviewed development sample, generated sensor values, and deterministic routes between public landmarks around Washington, DC. It does not contain source VINs, account identifiers, payloads, addresses, timestamps, coordinates, or route geometry.

Demo trips include stored route previews, reserved fixture addresses, and completed weather records. Viewing or refreshing a demo therefore does not call Rivian, Nominatim, or Open-Meteo. Refresh replaces only that demo vehicle's generated history, runtime status, and fixture artwork records; memberships, sharing, display names, preferences, and dashboard customizations remain intact.

## A practical reminder

Self-hosting gives you control; it does not make network traffic disappear. Keep Riviamigo behind authenticated access, secure your host and backups, and avoid sharing screenshots or logs that contain account details, locations, tokens, or vehicle data.
