import { entry, type SettingsSearchEntry } from '../settingsSearchTypes';

const WEATHER = 'external-nav-open_meteo';
const GEOCODING = 'external-nav-nominatim';
const BASEMAP = 'external-nav-basemap';
const FUEL = 'external-nav-fuel_prices';
const GITHUB = 'external-nav-github';

/** External Connections, API Access and Jobs. */
export const connectionEntries: SettingsSearchEntry[] = [
  // External Connections
  entry('external', 'external-disable-optional', 'Disable every optional external connection', 'Stop weather, geocoding, basemaps, icons, fuel prices and vehicle lookup in one step.', ['privacy', 'offline', 'air gap', 'kill switch', 'block', 'egress'], { requires: 'backups' }),
  entry('external', 'external-nav', 'External connection list', 'Every service that can leave this installation.', ['providers', 'services', 'privacy', 'egress', 'outbound', 'network']),
  entry('external', 'external-nav-rivian_account', 'Rivian account connection', 'Rivian vehicle connectivity details.', ['rivian', 'api', 'websocket', 'telemetry source']),
  entry('external', WEATHER, 'Weather lookups (Open-Meteo)', 'Open-Meteo weather for trips: mode, precision and endpoint.', ['open-meteo', 'forecast', 'temperature', 'outside temperature', 'climate', 'weather provider']),
  entry('external', GEOCODING, 'Address lookups (Nominatim)', 'OpenStreetMap geocoding for places and addresses.', ['nominatim', 'openstreetmap', 'osm', 'geocoding', 'addresses', 'reverse geocode']),
  entry('external', BASEMAP, 'Map tiles (Basemap)', 'The basemap provider used for maps.', ['basemap', 'map tiles', 'openfreemap', 'carto', 'xyz', 'tiles', 'maps']),
  entry('external', 'external-nav-iconify', 'Icon library (Iconify)', 'Iconify icon lookups used by the dashboard editor.', ['iconify', 'icons', 'icon picker']),
  entry('external', FUEL, 'Fuel prices', 'Gas price lookups used by Ownership comparisons.', ['eia', 'gas', 'gasoline', 'diesel', 'fuel price', 'energy information administration']),
  entry('external', 'external-nav-vehicle_lookup', 'Vehicle lookup', 'Look up vehicle details for the Ownership page.', ['vin decode', 'ownership', 'vehicle data', 'compare vehicles']),
  entry('external', GITHUB, 'GitHub Releases connection', 'Optional browser-side release check.', ['updates', 'new version', 'releases', 'github']),
  entry('external', 'external-github-enable', 'Enable GitHub release checks', 'Check GitHub for new Riviamigo releases from this browser.', ['update check', 'new version', 'updates', 'toggle', 'switch', 'notify'], { reveal: GITHUB }),
  entry('external', 'external-github-frequency', 'GitHub release check frequency', 'Hourly, daily, weekly or monthly.', ['update check', 'interval', 'hourly', 'daily', 'weekly', 'monthly'], { reveal: GITHUB, fallback: 'external-github-enable' }),
  entry('external', 'external-purge-cache', 'Purge a connection cache', 'Clear locally cached provider responses.', ['clear cache', 'flush', 'geocode cache', 'weather cache'], { reveal: GEOCODING, fallback: 'external-mode' }),
  entry('external', 'external-mode', 'Connection mode', 'Remote, custom or disabled for the selected connection.', ['remote', 'custom', 'self-hosted', 'disabled', 'enable', 'turn off']),
  entry('external', 'external-weather-precision', 'Weather location precision', 'Approximate (about 1 km) or exact route samples sent to the weather provider.', ['privacy', 'approximate', 'exact', 'coordinates', 'location'], { reveal: WEATHER, fallback: 'external-mode' }),
  entry('external', 'external-basemap-provider', 'Basemap provider', 'Automatic, OpenFreeMap or CARTO.', ['openfreemap', 'carto', 'automatic', 'map provider'], { reveal: BASEMAP, fallback: 'external-mode' }),
  entry('external', 'external-carto-key', 'CARTO basemap key', 'The stored or new API key for CARTO tiles.', ['api key', 'secret', 'token', 'carto'], { reveal: BASEMAP, fallback: 'external-mode' }),
  entry('external', 'external-carto-replace', 'Replace the stored CARTO key', 'Enter a new CARTO key.', ['change key', 'rotate', 'api key'], { reveal: BASEMAP, fallback: 'external-mode' }),
  entry('external', 'external-carto-clear', 'Clear the stored CARTO key', 'Remove the saved CARTO key.', ['delete key', 'remove key', 'api key'], { reveal: BASEMAP, fallback: 'external-mode' }),
  entry('external', 'external-verify-key', 'Verify the CARTO key', 'Check that the stored key works.', ['test key', 'validate', 'check'], { reveal: BASEMAP, fallback: 'external-mode' }),
  entry('external', 'external-eia-key', 'EIA API key', 'Optional key for fuel price lookups.', ['api key', 'fuel prices', 'energy information administration', 'secret'], { reveal: FUEL, fallback: 'external-mode' }),
  entry('external', 'external-test-synthetic', 'Test a connection with synthetic data', 'Send a harmless test request to the unsaved endpoint settings.', ['verify', 'check', 'connectivity', 'try', 'ping'], { fallback: 'external-mode' }),
  entry('external', 'external-verify-connection', 'Verify a managed connection', 'Run a safe, non-mutating check on a managed connection.', ['test', 'check', 'connectivity', 'rivian'], { reveal: 'external-nav-rivian_account', fallback: 'external-mode' }),
  entry('external', 'external-custom-preset', 'Compatible endpoint preset', 'Fill in a self-hosted endpoint from a preset.', ['self-hosted', 'tileserver', 'local nominatim', 'localhost', 'preset', 'custom endpoint'], { reveal: GEOCODING, fallback: 'external-mode' }),
  entry('external', 'external-forecast-url', 'Weather forecast URL', 'Custom Open-Meteo compatible forecast endpoint.', ['custom endpoint', 'self-hosted', 'open-meteo', 'url'], { reveal: WEATHER, fallback: 'external-mode' }),
  entry('external', 'external-archive-url', 'Weather archive URL', 'Custom Open-Meteo compatible archive endpoint.', ['custom endpoint', 'self-hosted', 'open-meteo', 'history', 'url'], { reveal: WEATHER, fallback: 'external-mode' }),
  entry('external', 'external-weather-api-key', 'Weather API key', 'Optional key for a custom weather endpoint.', ['api key', 'secret', 'open-meteo', 'token'], { reveal: WEATHER, fallback: 'external-mode' }),
  entry('external', 'external-nominatim-url', 'Nominatim base URL', 'Custom or self-hosted Nominatim address.', ['self-hosted', 'custom endpoint', 'geocoder', 'url', 'openstreetmap'], { reveal: GEOCODING, fallback: 'external-mode' }),
  entry('external', 'external-request-identifier', 'Nominatim request identifier', 'Contact or project identifier sent with address lookups.', ['user agent', 'contact', 'email', 'nominatim policy'], { reveal: GEOCODING, fallback: 'external-mode' }),
  entry('external', 'external-custom-autocomplete', 'Allow address autocomplete on a self-hosted provider', 'Debounced address suggestions while you type.', ['typeahead', 'suggestions', 'debounce', 'nominatim'], { reveal: GEOCODING, fallback: 'external-mode' }),
  entry('external', 'external-light-template', 'Light map tile template', 'XYZ tile URL used in light themes.', ['xyz', 'tiles', 'url template', 'custom basemap', 'tileserver'], { reveal: BASEMAP, fallback: 'external-mode' }),
  entry('external', 'external-dark-template', 'Dark map tile template', 'Optional XYZ tile URL used in dark themes.', ['xyz', 'tiles', 'url template', 'custom basemap', 'night'], { reveal: BASEMAP, fallback: 'external-mode' }),
  entry('external', 'external-attribution', 'Map attribution text', 'Credit line shown for custom tiles.', ['credits', 'copyright', 'license'], { reveal: BASEMAP, fallback: 'external-mode' }),
  entry('external', 'external-attribution-url', 'Map attribution URL', 'Link for the tile credit line.', ['credits', 'copyright', 'license', 'link'], { reveal: BASEMAP, fallback: 'external-mode' }),
  entry('external', 'external-bearer-token', 'Basemap bearer token', 'Optional token sent to a custom tile server.', ['authorization', 'secret', 'api key', 'header'], { reveal: BASEMAP, fallback: 'external-mode' }),
  entry('external', 'external-private-network', 'Allow a local or private-network endpoint', 'Confirm the custom endpoint is on your own network.', ['localhost', 'lan', 'http', 'insecure', 'intranet', 'self-hosted'], { fallback: 'external-mode' }),

  // API Access
  entry('api', 'api-key-name', 'API key name', 'A label for a new integration key.', ['label', 'integration', 'home assistant', 'token']),
  entry('api', 'api-key-vehicle', 'API key vehicle', 'The one vehicle a new key can read.', ['scope', 'integration', 'select vehicle']),
  entry('api', 'api-key-create', 'Create an API key', 'Issue a read-only integration key for one vehicle.', ['new key', 'generate', 'token', 'integration', 'bearer', 'home assistant']),
  entry('api', 'api-key-copy', 'Copy the new API key', 'Copy the key that was just created (shown once).', ['clipboard', 'secret', 'token'], { fallback: 'api-key-create' }),
  entry('api', 'api-issued-keys', 'Issued API keys', 'Keys you have created, with last-used times.', ['list', 'tokens', 'revoked', 'last used']),
  entry('api', 'api-key-revoke', 'Revoke an API key', 'Disable an integration key.', ['delete key', 'remove key', 'disable', 'invalidate'], { fallback: 'api-issued-keys' }),
  entry('api', 'api-endpoint-search', 'Search API endpoints', 'Filter the integration reference.', ['endpoints', 'routes', 'documentation', 'rest', 'reference', 'catalog', 'swagger']),

  // Jobs
  entry('jobs', 'jobs-site', 'Site-wide jobs', 'Background work and repairs that cover every vehicle.', ['maintenance', 'repair', 'background', 'tasks', 'admin'], { requires: 'backups' }),
  entry('jobs', 'jobs-site-automatic', 'Automatic site jobs', 'Scheduled jobs: weather lookups, location catch-up, scheduled backups, security log cleanup.', ['weather lookups', 'location and weather catch-up', 'security log cleanup', 'scheduled backups', 'run now', 'cron'], { requires: 'backups', fallback: 'jobs-site' }),
  entry('jobs', 'jobs-site-manual', 'Manual site jobs', 'Run repairs on demand: recalculate charging costs and trip energy, recover missed sessions, trim charging windows.', ['recalculate charging costs', 'recalculate trip energy', 'recover missed charging sessions', 'trim charging sessions', 'repair', 'reprice', 'run'], { requires: 'backups', fallback: 'jobs-site' }),
  entry('jobs', 'jobs-vehicle', 'Vehicle jobs', 'Repairs for one vehicle’s history.', ['maintenance', 'repair', 'history', 'tasks']),
  entry('jobs', 'jobs-vehicle-picker', 'Vehicle jobs vehicle picker', 'Choose which vehicle the jobs apply to.', ['select vehicle', 'picker'], { fallback: 'jobs-vehicle' }),
  entry('jobs', 'jobs-backfill-run', 'Run charging history backfill', 'Download the vehicle’s full charging history from Rivian and merge it with recorded sessions.', ['backfill', 'import charging', 'rivian history', 'sync', 'missing sessions', 'catch up'], { fallback: 'jobs-vehicle' }),
  entry('jobs', 'jobs-vehicle-list', 'Vehicle job list', 'Per-vehicle maintenance jobs and their last run.', ['status', 'last run', 'maintenance jobs'], { fallback: 'jobs-vehicle' }),
];
