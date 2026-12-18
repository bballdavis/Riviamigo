import React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, BASEMAP_CONFIG_QUERY_KEY, queryKeys } from '@riviamigo/hooks';
import type {
  ExternalConnectionMode,
  ExternalConnectionRecord,
  UpdateCheckSettings,
  UpdateExternalConnectionBody,
} from '@riviamigo/types';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, SelectPicker, Switch, Tooltip } from '@riviamigo/ui/primitives';
import { ExternalLink, Info as InfoIcon, RefreshCw, ShieldOff, Trash2 } from 'lucide-react';
import { formatAppDateTime } from '@riviamigo/ui/lib/dateTime';
import { useReleaseCheckStatus } from '../../hooks/useGithubReleaseCheck';
import { RELEASES_URL } from '../../lib/releaseCheck';
import { useSettingsDraft, useSettingsLeaveGuard } from '../../features/settings/drafts/SettingsDraftProvider';
import { useStagedValue } from '../../features/settings/drafts/useStagedValue';
import { saveFailure } from '../../features/settings/drafts/saveFailure';
import { SettingsConfirmationDialog, type SettingsConfirmation } from '../../features/settings/SettingsConfirmationDialog';
import { defineSettingsTargets, settingsTarget } from '@/features/settings/search/settingsTarget';

/** Search metadata for anchors this section renders through props and lookup tables. */
defineSettingsTargets({
  'external-nav-rivian_account': {
    label: 'Rivian account connection',
    description: 'Rivian vehicle connectivity details.',
    keywords: ['rivian', 'api', 'websocket', 'telemetry source'],
  },
  'external-nav-open_meteo': {
    label: 'Weather lookups (Open-Meteo)',
    description: 'Open-Meteo weather for trips: mode, precision and endpoint.',
    keywords: ['open-meteo', 'forecast', 'temperature', 'outside temperature', 'climate', 'weather provider'],
  },
  'external-nav-nominatim': {
    label: 'Address lookups (Nominatim)',
    description: 'OpenStreetMap geocoding for places and addresses.',
    keywords: ['nominatim', 'openstreetmap', 'osm', 'geocoding', 'addresses', 'reverse geocode'],
  },
  'external-nav-basemap': {
    label: 'Map tiles (Basemap)',
    description: 'The basemap provider used for maps.',
    keywords: ['basemap', 'map tiles', 'openfreemap', 'carto', 'xyz', 'tiles', 'maps'],
  },
  'external-nav-iconify': {
    label: 'Icon library (Iconify)',
    description: 'Iconify icon lookups used by the dashboard editor.',
    keywords: ['iconify', 'icons', 'icon picker'],
  },
  'external-nav-fuel_prices': {
    label: 'Fuel prices',
    description: 'Gas price lookups used by Ownership comparisons.',
    keywords: ['eia', 'gas', 'gasoline', 'diesel', 'fuel price', 'energy information administration'],
  },
  'external-nav-vehicle_lookup': {
    label: 'Vehicle lookup',
    description: 'Look up vehicle details for the Ownership page.',
    keywords: ['vin decode', 'ownership', 'vehicle data', 'compare vehicles'],
  },
  'external-mode': {
    label: 'Connection mode',
    description: 'Remote, custom or disabled for the selected connection.',
    keywords: ['remote', 'custom', 'self-hosted', 'disabled', 'enable', 'turn off'],
  },
  'external-weather-precision': {
    label: 'Weather location precision',
    description: 'Approximate (about 1 km) or exact (about 1 m) positions sent to the weather provider.',
    keywords: ['privacy', 'approximate', 'exact', 'coordinates', 'location'],
    reveal: 'external-nav-open_meteo',
    fallback: 'external-mode',
  },
  'external-basemap-provider': {
    label: 'Basemap provider',
    description: 'Automatic, OpenFreeMap or CARTO.',
    keywords: ['openfreemap', 'carto', 'automatic', 'map provider'],
    reveal: 'external-nav-basemap',
    fallback: 'external-mode',
  },
  'external-carto-key': {
    label: 'CARTO basemap key',
    description: 'The stored or new API key for CARTO tiles.',
    keywords: ['api key', 'secret', 'token', 'carto'],
    reveal: 'external-nav-basemap',
    fallback: 'external-mode',
  },
  'external-eia-key': {
    label: 'EIA API key',
    description: 'Optional key for fuel price lookups.',
    keywords: ['api key', 'fuel prices', 'energy information administration', 'secret'],
    reveal: 'external-nav-fuel_prices',
    fallback: 'external-mode',
  },
  'external-custom-preset': {
    label: 'Compatible endpoint preset',
    description: 'Fill in a self-hosted endpoint from a preset.',
    keywords: ['self-hosted', 'tileserver', 'local nominatim', 'localhost', 'preset', 'custom endpoint'],
    reveal: 'external-nav-nominatim',
    fallback: 'external-mode',
  },
  'external-forecast-url': {
    label: 'Weather forecast URL',
    description: 'Custom Open-Meteo compatible forecast endpoint.',
    keywords: ['custom endpoint', 'self-hosted', 'open-meteo', 'url'],
    reveal: 'external-nav-open_meteo',
    fallback: 'external-mode',
  },
  'external-archive-url': {
    label: 'Weather archive URL',
    description: 'Custom Open-Meteo compatible archive endpoint.',
    keywords: ['custom endpoint', 'self-hosted', 'open-meteo', 'history', 'url'],
    reveal: 'external-nav-open_meteo',
    fallback: 'external-mode',
  },
  'external-weather-api-key': {
    label: 'Weather API key',
    description: 'Optional key for a custom weather endpoint.',
    keywords: ['api key', 'secret', 'open-meteo', 'token'],
    reveal: 'external-nav-open_meteo',
    fallback: 'external-mode',
  },
  'external-nominatim-url': {
    label: 'Nominatim base URL',
    description: 'Custom or self-hosted Nominatim address.',
    keywords: ['self-hosted', 'custom endpoint', 'geocoder', 'url', 'openstreetmap'],
    reveal: 'external-nav-nominatim',
    fallback: 'external-mode',
  },
  'external-request-identifier': {
    label: 'Nominatim request identifier',
    description: 'Contact or project identifier sent with address lookups.',
    keywords: ['user agent', 'contact', 'email', 'nominatim policy'],
    reveal: 'external-nav-nominatim',
    fallback: 'external-mode',
  },
  'external-light-template': {
    label: 'Light map tile template',
    description: 'XYZ tile URL used in light themes.',
    keywords: ['xyz', 'tiles', 'url template', 'custom basemap', 'tileserver'],
    reveal: 'external-nav-basemap',
    fallback: 'external-mode',
  },
  'external-dark-template': {
    label: 'Dark map tile template',
    description: 'Optional XYZ tile URL used in dark themes.',
    keywords: ['xyz', 'tiles', 'url template', 'custom basemap', 'night'],
    reveal: 'external-nav-basemap',
    fallback: 'external-mode',
  },
  'external-attribution': {
    label: 'Map attribution text',
    description: 'Credit line shown for custom tiles.',
    keywords: ['credits', 'copyright', 'license'],
    reveal: 'external-nav-basemap',
    fallback: 'external-mode',
  },
  'external-attribution-url': {
    label: 'Map attribution URL',
    description: 'Link for the tile credit line.',
    keywords: ['credits', 'copyright', 'license', 'link'],
    reveal: 'external-nav-basemap',
    fallback: 'external-mode',
  },
  'external-bearer-token': {
    label: 'Basemap bearer token',
    description: 'Optional token sent to a custom tile server.',
    keywords: ['authorization', 'secret', 'api key', 'header'],
    reveal: 'external-nav-basemap',
    fallback: 'external-mode',
  },
});

const CONNECTION_QUERY_KEY = queryKeys.externalConnections.all;
const GITHUB_RELEASES_ID = 'github_releases';
/** Ownership responses carry the fuel-price and vehicle-lookup connection state. */
const OWNERSHIP_QUERY_KEY = ['vehicles', 'ownership'] as const;
const OWNERSHIP_CONNECTION_IDS = new Set(['fuel_prices', 'vehicle_lookup']);
/** Settings search anchors for the connection list buttons, keyed by connection id. */
const NAV_ANCHORS: Record<string, string> = {
  rivian_account: 'external-nav-rivian_account',
  open_meteo: 'external-nav-open_meteo',
  nominatim: 'external-nav-nominatim',
  basemap: 'external-nav-basemap',
  iconify: 'external-nav-iconify',
  fuel_prices: 'external-nav-fuel_prices',
  vehicle_lookup: 'external-nav-vehicle_lookup',
};
/** Settings search anchors for the custom-endpoint text fields, keyed by draft field. */
const TEXT_FIELD_ANCHORS: Record<string, string> = {
  forecast_url: 'external-forecast-url',
  archive_url: 'external-archive-url',
  base_url: 'external-nominatim-url',
  request_identifier: 'external-request-identifier',
  light_url_template: 'external-light-template',
  dark_url_template: 'external-dark-template',
  attribution: 'external-attribution',
  attribution_url: 'external-attribution-url',
};

export function ExternalConnectionsSection() {
  const queryClient = useQueryClient();
  const requestLeave = useSettingsLeaveGuard();
  const connections = useQuery({
    queryKey: CONNECTION_QUERY_KEY,
    queryFn: () => api.getExternalConnections(),
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });
  const disableOptional = useMutation({
    mutationFn: () => api.disableOptionalExternalConnections(),
    onSuccess: (data) => {
      queryClient.setQueryData(CONNECTION_QUERY_KEY, data);
      void queryClient.invalidateQueries({ queryKey: BASEMAP_CONFIG_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: OWNERSHIP_QUERY_KEY });
    },
  });

  const canManage = connections.data?.can_manage ?? false;
  const items = connections.data?.connections ?? [];
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [optionalConfirmation, setOptionalConfirmation] = React.useState<SettingsConfirmation | null>(null);
  const releaseCheckSettings = useQuery({
    queryKey: queryKeys.updateCheck.current,
    queryFn: () => api.getUpdateCheckSettings(),
    staleTime: 60_000,
    retry: false,
  });
  const releaseChecksEnabled = releaseCheckSettings.data?.enabled === true;
  const showReleases = selectedId === GITHUB_RELEASES_ID;
  const selected = showReleases ? undefined : (items.find((connection) => connection.id === selectedId) ?? items[0]);
  React.useEffect(() => {
    if (selected && selected.id !== selectedId) setSelectedId(selected.id);
  }, [selected, selectedId]);

  return (
    <div className="flex flex-col gap-5">
      <Card>
        <CardHeader className="items-start">
          <div className="flex w-full flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <CardTitle>External Connections</CardTitle>
              <p className="mt-1 max-w-3xl text-sm text-fg-tertiary">
                See what leaves this installation, choose remote or self-hosted providers, and understand what stops when a connection is disabled. GitHub release checks, if enabled, connect directly from this browser.
              </p>
            </div>
            {canManage ? (
              <Button
                variant="danger"
                size="sm"
                {...settingsTarget('external-disable-optional', {
                  label: 'Disable every optional external connection',
                  description: 'Stop weather, geocoding, basemaps, icons, fuel prices and vehicle lookup in one step.',
                  keywords: ['privacy', 'offline', 'air gap', 'kill switch', 'block', 'egress'],
                  requires: 'backups',
                })}
                iconLeft={<ShieldOff className="h-3.5 w-3.5" />}
                loading={disableOptional.isPending}
                className="shrink-0"
                onClick={() => setOptionalConfirmation({
                  title: 'Disable every optional external connection?',
                  description: 'Rivian vehicle connectivity remains configured, but weather, geocoding, basemaps, Iconify, fuel prices, and vehicle lookup will stop.',
                  confirmLabel: 'Disable optional',
                  run: () => disableOptional.mutateAsync(),
                })}
              >
                Disable optional
              </Button>
            ) : null}
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid gap-3 md:grid-cols-3">
            <SummaryItem label="Policy" value="Installation-wide" />
            <SummaryItem label="Provider egress" value="Per-service disclosure" />
            <SummaryItem label="Weather precision" value="Approx. 1 km by default" />
          </div>
          {!canManage && !connections.isLoading ? (
            <p className="mt-4 rounded-lg border border-border bg-bg-elevated/40 p-3 text-sm text-fg-tertiary">
              These settings are visible to everyone. An administrator controls the installation policy.
            </p>
          ) : null}
        </CardContent>
      </Card>

      {connections.isLoading ? (
        <Card><CardContent className="py-8 text-sm text-fg-tertiary">Loading external connections…</CardContent></Card>
      ) : null}
      {connections.isError ? (
        <Card>
          <CardContent className="flex items-center justify-between gap-3 py-5">
            <p className="text-sm text-fg">External connection settings could not be loaded.</p>
            <Button variant="secondary" size="sm" iconLeft={<RefreshCw className="h-3.5 w-3.5" />} onClick={() => connections.refetch()}>Retry</Button>
          </CardContent>
        </Card>
      ) : null}

      {!connections.isLoading ? (
        <div className="grid gap-4 lg:grid-cols-[15rem_minmax(0,1fr)]">
          <nav aria-label="External connections"
            {...settingsTarget('external-nav', {
              label: 'External connection list',
              description: 'Every service that can leave this installation.',
              keywords: ['providers', 'services', 'privacy', 'egress', 'outbound', 'network'],
            })}
            className="flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible">
            {items.map((connection) => {
              const active = connection.enabled && connection.mode !== 'disabled';
              const selectedConnection = connection.id === selected?.id;
              return (
                <button
                  key={connection.id}
                  type="button"
                  data-settings-anchor={NAV_ANCHORS[connection.id]}
                  onClick={() => requestLeave(() => setSelectedId(connection.id))}
                  className={`min-w-44 rounded-xl border px-3 py-2.5 text-left transition lg:min-w-0 ${selectedConnection ? 'border-accent bg-accent/10' : 'border-border bg-bg-elevated/30 hover:bg-bg-elevated/60'}`}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium text-fg">{connection.name}</span>
                    <Badge variant={active ? 'success' : 'default'}>{active ? 'Enabled' : 'Disabled'}</Badge>
                  </span>
                  <span className="mt-1 block truncate text-xs text-fg-tertiary">{connection.mode === 'remote' ? 'Remote service' : connection.mode === 'custom' ? 'Custom endpoint' : 'No outbound requests'}</span>
                </button>
              );
            })}
            <button
              type="button"
              {...settingsTarget('external-nav-github', {
                label: 'GitHub Releases connection',
                description: 'Optional browser-side release check.',
                keywords: ['updates', 'new version', 'releases', 'github'],
              })}
              onClick={() => requestLeave(() => setSelectedId(GITHUB_RELEASES_ID))}
              className={`min-w-44 rounded-xl border px-3 py-2.5 text-left transition lg:min-w-0 ${showReleases ? 'border-accent bg-accent/10' : 'border-border bg-bg-elevated/30 hover:bg-bg-elevated/60'}`}
            >
              <span className="flex items-center justify-between gap-2">
                <span className="truncate text-sm font-medium text-fg">GitHub Releases</span>
                <Badge variant={releaseChecksEnabled ? 'success' : 'default'}>{releaseChecksEnabled ? 'Enabled' : 'Disabled'}</Badge>
              </span>
              <span className="mt-1 block truncate text-xs text-fg-tertiary">{releaseChecksEnabled ? 'Browser-side release check' : 'No outbound requests'}</span>
            </button>
          </nav>
          {showReleases ? <GitHubReleasesCard canManage={canManage} connectionsLoaded={connections.isSuccess} /> : null}
          {selected ? <ConnectionCard key={selected.id} connection={selected} canManage={canManage} onUpdated={(data) => queryClient.setQueryData(CONNECTION_QUERY_KEY, data)} /> : null}
        </div>
      ) : null}
      {optionalConfirmation ? (
        <SettingsConfirmationDialog confirmation={optionalConfirmation} onClose={() => setOptionalConfirmation(null)} />
      ) : null}
    </div>
  );
}

/** Compares the two release-check fields; a null value (not loaded yet) only equals null. */
function sameReleaseSettings(left: UpdateCheckSettings | null, right: UpdateCheckSettings | null) {
  if (!left || !right) return left === right;
  return left.enabled === right.enabled && left.frequency === right.frequency;
}

function GitHubReleasesCard({ canManage, connectionsLoaded }: { canManage: boolean; connectionsLoaded: boolean }) {
  const queryClient = useQueryClient();
  const releaseStatus = useReleaseCheckStatus();
  const updateCheckSettings = useQuery({
    queryKey: queryKeys.updateCheck.current,
    queryFn: () => api.getUpdateCheckSettings(),
    staleTime: 60_000,
    retry: false,
  });
  const appVersion = useQuery({
    queryKey: queryKeys.appVersion.current,
    queryFn: () => api.getAppVersion(),
    enabled: updateCheckSettings.data?.enabled === true,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const staged = useStagedValue<UpdateCheckSettings | null>(updateCheckSettings.data ?? null, sameReleaseSettings);
  const releaseSettings = staged.value;
  const setReleaseSettings = staged.setValue;
  const updateCheckMutation = useMutation({
    mutationFn: (settings: UpdateCheckSettings) => api.updateUpdateCheckSettings(settings),
    onSuccess: (settings) => {
      queryClient.setQueryData(queryKeys.updateCheck.current, settings);
    },
  });
  const { saving } = useSettingsDraft('github-release-checks', {
    isDirty: staged.isDirty,
    save: saveReleaseSettings,
    discard: staged.reset,
  });

  async function saveReleaseSettings() {
    if (!releaseSettings) throw new Error('Release check settings are still loading. Try again.');
    const payload: UpdateCheckSettings = { enabled: releaseSettings.enabled, frequency: releaseSettings.frequency };
    try {
      await updateCheckMutation.mutateAsync(payload);
    } catch {
      throw new Error('GitHub release check settings could not be saved. The previous settings remain active.');
    }
    staged.commit(payload);
  }
  const releaseStatusMessage = updateCheckSettings.data?.enabled && (
    appVersion.isError || !appVersion.data?.version || appVersion.data.version === 'unknown'
  )
    ? 'The running version is unknown, so this browser cannot compare releases.'
    : releaseStatus.checking
      ? 'Checking GitHub for the latest stable release…'
      : releaseStatus.updateAvailable && releaseStatus.latestVersion
        ? `${releaseStatus.error ? 'The latest check failed. ' : ''}Version ${releaseStatus.latestVersion} is available.`
        : releaseStatus.error
          ? 'GitHub could not be checked. The last successful result is retained in this browser.'
          : releaseStatus.updateAvailable === false && releaseStatus.latestVersion
            ? `This browser found no newer release than ${releaseStatus.latestVersion}.`
            : releaseStatus.latestVersion
              ? `Latest stable release: ${releaseStatus.latestVersion}.`
              : 'No release check has run in this browser yet.';


  return (
    <Card className="min-w-0">
          <CardHeader className="items-start">
            <div className="flex w-full flex-wrap items-start justify-between gap-3">
              <div>
                <CardTitle>GitHub Releases</CardTitle>
                <p className="mt-1 max-w-3xl text-sm text-fg-tertiary">
                  Optionally check GitHub’s latest stable release directly from this browser. The request contains no user, vehicle, or usage data. Riviamigo receives no check counts or results, and checks run only while this app is open.
                </p>
              </div>
              <a href={RELEASES_URL} target="_blank" rel="noopener noreferrer" className="inline-flex shrink-0 items-center gap-1 text-sm text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
                View releases <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </div>
          </CardHeader>
          <CardContent className="grid gap-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-medium text-fg">Enable release checks</p>
                <p className="mt-0.5 text-xs text-fg-tertiary">Disabled by default for this installation.</p>
              </div>
              <Switch
                {...settingsTarget('external-github-enable', {
                  label: 'Enable GitHub release checks',
                  description: 'Check GitHub for new Riviamigo releases from this browser.',
                  keywords: ['update check', 'new version', 'updates', 'toggle', 'switch', 'notify'],
                  reveal: 'external-nav-github',
                })}
                checked={releaseSettings?.enabled ?? false}
                onChange={(enabled) => setReleaseSettings((current) => (current ? { ...current, enabled } : current))}
                aria-label="Enable GitHub release checks"
                disabled={!canManage || updateCheckSettings.isLoading || updateCheckSettings.isError || saving}
              />
            </div>

            {releaseSettings?.enabled ? (
              <div
                {...settingsTarget('external-github-frequency', {
                  label: 'GitHub release check frequency',
                  description: 'Hourly, daily, weekly or monthly.',
                  keywords: ['update check', 'interval', 'hourly', 'daily', 'weekly', 'monthly'],
                  reveal: 'external-nav-github',
                  fallback: 'external-github-enable',
                })}
                className="grid gap-3 border-t border-border pt-4 sm:grid-cols-[minmax(0,1fr)_minmax(12rem,0.8fr)] sm:items-end">
                <div>
                  <p className="text-sm font-medium text-fg">Check frequency</p>
                  <p className="mt-0.5 text-xs text-fg-tertiary">Each browser checks when first enabled or when its selected interval is due.</p>
                </div>
                <SelectPicker
                  className="w-full"
                  value={releaseSettings.frequency}
                  onChange={(frequency) => setReleaseSettings((current) => (
                    current ? { ...current, frequency: frequency as UpdateCheckSettings['frequency'] } : current
                  ))}
                  aria-label="GitHub release check frequency"
                  disabled={!canManage || saving}
                  options={[
                    { value: 'hourly', label: 'Hourly' },
                    { value: 'daily', label: 'Daily' },
                    { value: 'weekly', label: 'Weekly' },
                    { value: 'monthly', label: 'Monthly (every 30 days)' },
                  ]}
                />
              </div>
            ) : null}

            {updateCheckSettings.isError ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-status-warning/25 bg-status-warning/10 px-3 py-2.5">
                <p role="alert" className="text-sm text-fg">Release check settings could not be loaded.</p>
                <Button variant="secondary" size="sm" iconLeft={<RefreshCw className="h-3.5 w-3.5" />} onClick={() => updateCheckSettings.refetch()}>Retry</Button>
              </div>
            ) : null}
            {updateCheckSettings.isSuccess ? (
              <div className="grid gap-1 rounded-lg border border-border bg-bg-elevated/35 px-3 py-2.5">
                <p role="status" className={`text-sm ${releaseStatus.updateAvailable ? 'font-medium text-status-positive' : 'text-fg-secondary'}`}>
                  {releaseStatusMessage}
                </p>
                {releaseStatus.lastAttemptAt ? (
                  <p className="text-xs text-fg-tertiary">Last check: {new Date(releaseStatus.lastAttemptAt).toLocaleString()}</p>
                ) : null}
              </div>
            ) : null}
            {connectionsLoaded && !canManage ? (
              <p className="text-xs text-fg-tertiary">All signed-in users can view this status. An administrator controls the installation-wide setting.</p>
            ) : null}
          </CardContent>
        </Card>
  );
}

function SummaryItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-border bg-bg-elevated/35 p-3">
      <p className="text-xs font-medium uppercase tracking-wide text-fg-tertiary">{label}</p>
      <p className="mt-1 text-sm text-fg">{value}</p>
    </div>
  );
}

function ConnectionCard({
  connection,
  canManage,
  onUpdated,
}: {
  connection: ExternalConnectionRecord;
  canManage: boolean;
  onUpdated: (data: Awaited<ReturnType<typeof api.getExternalConnections>>) => void;
}) {
  const queryClient = useQueryClient();
  // Saved baseline follows the server; the staged draft keeps edits through refetches.
  const savedDraft = React.useMemo(() => toDraft(connection), [connection]);
  const staged = useStagedValue<UpdateExternalConnectionBody>(savedDraft);
  const draft = staged.value;
  const setDraft = staged.setValue;
  const [apiKey, setApiKey] = React.useState('');
  const [isReplacingApiKey, setIsReplacingApiKey] = React.useState(false);
  const [isClearingApiKey, setIsClearingApiKey] = React.useState(false);
  const [bearerToken, setBearerToken] = React.useState('');
  // Latest typed secrets, read after an awaited save to tell whether they changed since submit.
  const apiKeyRef = React.useRef(apiKey);
  apiKeyRef.current = apiKey;
  const bearerTokenRef = React.useRef(bearerToken);
  bearerTokenRef.current = bearerToken;
  const [message, setMessage] = React.useState<string | null>(null);
  const [previewDataUrl, setPreviewDataUrl] = React.useState<string | null>(null);
  const [confirmation, setConfirmation] = React.useState<SettingsConfirmation | null>(null);
  // A secret counts (and is sent) only while its field is on screen: switching
  // the mode or provider away from it must not save a hidden key.
  const draftActive = draft.enabled && draft.mode !== 'disabled';
  const apiKeyShown = draft.mode === 'custom'
    || (connection.id === 'basemap' && draftActive && (draft.basemap_provider ?? 'auto') !== 'openfreemap')
    || (connection.id === 'fuel_prices' && draftActive);
  const bearerShown = draft.mode === 'custom';
  const pendingApiKey = apiKeyShown ? apiKey.trim() : '';
  const pendingBearerToken = bearerShown ? bearerToken.trim() : '';
  const hasSecretEdits = pendingApiKey !== '' || pendingBearerToken !== '';

  const update = useMutation({
    mutationFn: (body: UpdateExternalConnectionBody) => api.updateExternalConnection(connection.id, body),
    onSuccess: async (data) => {
      onUpdated(data);
      if (connection.id === 'basemap') {
        await queryClient.invalidateQueries({ queryKey: BASEMAP_CONFIG_QUERY_KEY });
      }
      if (OWNERSHIP_CONNECTION_IDS.has(connection.id)) {
        void queryClient.invalidateQueries({ queryKey: OWNERSHIP_QUERY_KEY });
      }
    },
  });
  const { saving } = useSettingsDraft(`external-connection:${connection.id}`, {
    isDirty: staged.isDirty || hasSecretEdits,
    save: saveDraft,
    discard: discardDraft,
  });
  const test = useMutation({
    mutationFn: (body: UpdateExternalConnectionBody) => api.testExternalConnection(connection.id, body),
    onSuccess: (result) => {
      setMessage(result.checks.map((check) => `${check.label}: ${check.message}`).join(' '));
      setPreviewDataUrl(result.preview_data_url);
    },
    onError: (error) => setMessage(error instanceof Error ? error.message : 'Connection test failed.'),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: CONNECTION_QUERY_KEY });
    },
  });
  const purgeCache = useMutation({
    mutationFn: () => api.purgeExternalConnectionCache(connection.id),
    onSuccess: (result) => {
      setMessage(`${result.message} ${result.purged_entries.toLocaleString()} entries removed.`);
      queryClient.invalidateQueries({ queryKey: CONNECTION_QUERY_KEY });
    },
    onError: (error) => setMessage(error instanceof Error ? error.message : 'Could not purge cache.'),
  });

  const active = draft.enabled && draft.mode !== 'disabled';
  const custom = draft.mode === 'custom';
  const basemapProviderChanged = connection.id === 'basemap'
    && (draft.basemap_provider ?? 'auto') !== (connection.basemap_provider ?? 'auto');

  /**
   * Stages a mode. Turning off a live connection is confirmed here, before it is staged, so the page
   * save never opens a dialog on top of another one (such as the unsaved-changes prompt).
   */
  function chooseMode(value: ExternalConnectionMode) {
    const stage = () => setDraft((current) => ({ ...current, mode: value, enabled: value !== 'disabled' }));
    if (value === 'disabled' && connection.enabled) {
      setConfirmation({
        title: `Disable ${connection.name}?`,
        description: connection.disabled_effect,
        confirmLabel: 'Disable',
        run: async () => stage(),
      });
      return;
    }
    stage();
  }

  /** Save for the page bar. Rejects with a short message when the server refuses the change. */
  async function saveDraft() {
    const submitted = draft;
    const submittedApiKey = apiKey;
    const submittedBearerToken = bearerToken;
    const response = await update.mutateAsync({
      ...submitted,
      ...(pendingApiKey ? { api_key: pendingApiKey } : {}),
      ...(pendingBearerToken ? { bearer_token: pendingBearerToken } : {}),
      ...(isReplacingApiKey ? { clear_api_key: false } : {}),
    }).catch((error: unknown) => {
      throw saveFailure(error, 'Could not save connection.');
    });
    const saved = response.connections.find((item) => item.id === connection.id);
    // Edits made while the request was in flight stay staged; only the submitted part is adopted.
    staged.commit(saved ? toDraft(saved) : submitted, submitted);
    // A secret is cleared only if the user has not typed a new one since submitting.
    if (apiKeyRef.current === submittedApiKey) {
      setApiKey('');
      setIsReplacingApiKey(false);
      setIsClearingApiKey(false);
    }
    if (bearerTokenRef.current === submittedBearerToken) setBearerToken('');
  }

  function discardDraft() {
    staged.reset();
    setApiKey('');
    setBearerToken('');
    setIsReplacingApiKey(false);
    setIsClearingApiKey(false);
    setPreviewDataUrl(null);
  }

  function testDraft() {
    test.mutate({
      ...draft,
      ...(pendingApiKey ? { api_key: pendingApiKey } : {}),
      ...(pendingBearerToken ? { bearer_token: pendingBearerToken } : {}),
    });
  }

  /** One-shot action: clears the stored key from the saved settings, leaving other staged edits alone. */
  function clearStoredBasemapKey() {
    update.mutate({ ...savedDraft, basemap_provider: 'auto', clear_api_key: true }, {
      onSuccess: () => setIsClearingApiKey(false),
      onError: (error) => setMessage(error instanceof Error ? error.message : 'Could not clear the stored key.'),
    });
  }

  return (
    <Card className="min-w-0">
      <CardHeader className="items-start">
        <div className="flex w-full items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle>{connection.name}</CardTitle>
              {connection.endpoint_is_private ? <Badge variant="default">Local/private</Badge> : null}
            </div>
            <p className="mt-1 text-sm text-fg-tertiary">{connection.purpose}</p>
          </div>
          <Badge className="shrink-0" variant={active ? 'success' : 'default'}>{active ? 'Enabled' : 'Disabled'}</Badge>
        </div>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div className="grid gap-2 text-xs sm:grid-cols-2">
          <Info label="Runs from" value={connection.execution} />
          <Info label="Requests today" value={String(connection.request_count_today)} />
          <Info label="Endpoint" value={connection.endpoint ?? 'Managed elsewhere'} mono />
                          <Info label="Last attempt" value={connection.last_attempt_at ? formatAppDateTime(connection.last_attempt_at) : 'No recorded request'} />
                          <Info label="Last success" value={connection.last_success_at ? formatAppDateTime(connection.last_success_at) : 'No recorded request'} />
                          <Info label="Last verification" value={connection.last_test_at ? `${connection.last_test_ok ? 'Passed' : 'Failed'} ${formatAppDateTime(connection.last_test_at)}` : 'Not verified'} />
          {connection.id === 'open_meteo' ? <Info label="Sampling / budget" value={`${connection.request_count_today.toLocaleString()} / 8,000 requests today; 15-minute samples`} /> : null}
        </div>

        <div className="rounded-xl border border-border bg-bg-elevated/30 p-3">
          <p className="text-xs font-medium uppercase tracking-wide text-fg-tertiary">Data shared</p>
          <ul className="mt-2 grid gap-1 text-sm text-fg">
            {connection.data_shared.map((item) => <li key={item}>• {item}</li>)}
          </ul>
          <p className="mt-3 text-xs text-fg-tertiary"><span className="font-medium text-fg">If disabled:</span> {connection.disabled_effect}</p>
        </div>

        {connection.cache ? (
          <div className="rounded-xl border border-border bg-bg-elevated/30 p-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-fg-tertiary">Local cache</p>
                <p className="mt-1 text-sm text-fg">{connection.cache.entries.toLocaleString()} entries · {formatBytes(connection.cache.bytes)}</p>
                <p className="mt-1 max-w-2xl text-xs text-fg-tertiary">{connection.cache.description}</p>
              </div>
              {canManage && connection.cache.purgeable ? (
                <Button
                  variant="secondary"
                  size="sm"
                  {...settingsTarget('external-purge-cache', {
                    label: 'Purge a connection cache',
                    description: 'Clear locally cached provider responses.',
                    keywords: ['clear cache', 'flush', 'geocode cache', 'weather cache'],
                    reveal: 'external-nav-nominatim',
                    fallback: 'external-mode',
                  })}
                  loading={purgeCache.isPending}
                  onClick={() => {
                    setConfirmation({
                      title: `Purge the ${connection.name} cache?`,
                      description: 'The next matching request may contact the provider again.',
                      confirmLabel: 'Purge cache',
                      run: () => purgeCache.mutateAsync(),
                    });
                  }}
                >
                  Purge cache
                </Button>
              ) : null}
            </div>
            <p className="mt-2 text-xs text-fg-tertiary">{connection.cache.persistent ? 'Persistent across normal restarts.' : 'In-memory only.'}</p>
          </div>
        ) : null}

        {connection.editable ? (
          <fieldset disabled={saving} className="contents">
          <div className="grid gap-3 rounded-xl border border-border p-3">
            <div className="grid items-start gap-3 sm:grid-cols-2">
              <Field label="Mode" anchor="external-mode">
                <SelectPicker
                  className="w-full"
                  value={draft.mode}
                  onChange={(value) => chooseMode(value as ExternalConnectionMode)}
                  aria-label={`${connection.name} mode`}
                  options={modeOptions(connection.id)}
                />
              </Field>
              {connection.id === 'open_meteo' ? (
                <Field label="Weather location" anchor="external-weather-precision" info={<WeatherLocationInfo />}>
                  <SelectPicker
                    className="w-full"
                    value={draft.weather_precision ?? 'approximate'}
                    onChange={(value) => setDraft((current) => ({ ...current, weather_precision: value as 'approximate' | 'exact' }))}
                    aria-label="Weather location precision"
                    options={[{ value: 'approximate', label: 'Approximate (~1 km)' }, { value: 'exact', label: 'Exact (~1 m)' }]}
                  />
                </Field>
              ) : null}
              {connection.id === 'basemap' && draft.mode === 'remote' ? (
                <Field label="Basemap provider" anchor="external-basemap-provider">
                  <SelectPicker
                    className="w-full"
                    value={draft.basemap_provider ?? 'auto'}
                    onChange={(value) => setDraft((current) => ({ ...current, basemap_provider: value as 'auto' | 'openfreemap' | 'carto' }))}
                    aria-label="Basemap provider"
                    options={[
                      { value: 'auto', label: 'Automatic (recommended)' },
                      { value: 'openfreemap', label: 'OpenFreeMap' },
                      { value: 'carto', label: 'CARTO' },
                    ]}
                  />
                  <span className="text-xs text-fg-tertiary">
                    {(draft.basemap_provider ?? 'auto') === 'openfreemap'
                      ? 'Always uses OpenFreeMap; no key is required.'
                      : (draft.basemap_provider ?? 'auto') === 'carto'
                        ? 'Always uses CARTO and requires a stored or new CARTO key.'
                        : 'Automatic uses CARTO when a key is stored; otherwise it uses OpenFreeMap.'}
                    {basemapProviderChanged ? ' Save to apply this provider to maps.' : ''}
                  </span>
                </Field>
              ) : null}
            </div>

            {custom ? <CustomFields connection={connection} draft={draft} setDraft={setDraft} apiKey={apiKey} setApiKey={setApiKey} bearerToken={bearerToken} setBearerToken={setBearerToken} /> : null}
            {connection.id === 'basemap' && active && (draft.basemap_provider ?? 'auto') !== 'openfreemap' ? (
              connection.has_api_key && !isReplacingApiKey ? (
                <div data-settings-anchor="external-carto-key" className="grid gap-2">
                  <span className="text-xs font-medium uppercase tracking-wide text-fg-tertiary">CARTO Basemap key</span>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge className="h-7" variant="success">Key saved</Badge>
                    <BasemapVerificationStatus connection={connection} />
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      {...settingsTarget('external-verify-key', {
                        label: 'Verify the CARTO key',
                        description: 'Check that the stored key works.',
                        keywords: ['test key', 'validate', 'check'],
                        reveal: 'external-nav-basemap',
                        fallback: 'external-mode',
                      })}
                      loading={test.isPending}
                      onClick={testDraft}
                    >
                      Verify key
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="h-7 w-7 px-0"
                      aria-label="Replace stored CARTO Basemap key"
                      {...settingsTarget('external-carto-replace', {
                        label: 'Replace the stored CARTO key',
                        description: 'Enter a new CARTO key.',
                        keywords: ['change key', 'rotate', 'api key'],
                        reveal: 'external-nav-basemap',
                        fallback: 'external-mode',
                      })}
                      iconLeft={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
                      onClick={() => setIsReplacingApiKey(true)}
                    />
                    <Button
                      type="button"
                      variant="danger"
                      size="sm"
                      className="h-7 w-7 px-0"
                      aria-label="Clear stored CARTO Basemap key"
                      {...settingsTarget('external-carto-clear', {
                        label: 'Clear the stored CARTO key',
                        description: 'Remove the saved CARTO key.',
                        keywords: ['delete key', 'remove key', 'api key'],
                        reveal: 'external-nav-basemap',
                        fallback: 'external-mode',
                      })}
                      title="Clear stored key"
                      loading={update.isPending}
                      iconLeft={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                      onClick={() => setIsClearingApiKey(true)}
                    />
                  </div>
                  {isClearingApiKey ? (
                    <div className="flex flex-col gap-3 rounded-lg border border-status-danger/30 bg-status-danger/10 p-3 sm:flex-row sm:items-center">
                      <p className="text-sm text-fg sm:mr-auto">Clear the saved key? Automatic will use OpenFreeMap until a new CARTO key is saved.</p>
                      <div className="flex gap-2">
                        <Button type="button" variant="secondary" size="sm" onClick={() => setIsClearingApiKey(false)}>Keep key</Button>
                        <Button type="button" variant="danger" size="sm" loading={update.isPending} onClick={clearStoredBasemapKey}>Clear key</Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : (
                <Field label={connection.has_api_key ? 'Replace CARTO Basemap key' : 'CARTO Basemap key'} anchor="external-carto-key">
                  <input
                    type="password"
                    value={apiKey}
                    onChange={(event) => setApiKey(event.target.value)}
                    placeholder={connection.has_api_key
                      ? 'Enter a replacement Basemap key'
                      : (draft.basemap_provider ?? 'auto') === 'carto'
                        ? 'Required for CARTO'
                        : 'Optional — makes Automatic use CARTO'}
                    className="h-9 w-full rounded-lg border border-border bg-bg-elevated px-3 text-sm text-fg outline-none focus:border-accent"
                  />
                </Field>
              )
            ) : null}
            {connection.id === 'fuel_prices' && active && !custom ? (
              <Field label={`EIA API key${connection.has_api_key ? ' (stored)' : ''}`} anchor="external-eia-key">
                <input
                  type="password"
                  autoComplete="off"
                  value={apiKey}
                  onChange={(event) => setApiKey(event.target.value)}
                  placeholder={connection.has_api_key ? 'Leave blank to keep stored key' : 'Optional. The shared demo key is used when blank'}
                  className="h-9 w-full rounded-lg border border-border bg-bg-elevated px-3 text-sm text-fg outline-none focus:border-accent"
                />
              </Field>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              {active && !(
                connection.id === 'basemap'
                && connection.has_api_key
                && !isReplacingApiKey
                && (draft.basemap_provider ?? 'auto') !== 'openfreemap'
              ) ? <Button variant="secondary" size="sm"
              {...settingsTarget('external-test-synthetic', {
                label: 'Test a connection with synthetic data',
                description: 'Send a harmless test request to the unsaved endpoint settings.',
                keywords: ['verify', 'check', 'connectivity', 'try', 'ping'],
                fallback: 'external-mode',
              })}
              loading={test.isPending} onClick={testDraft}>Test with synthetic data</Button> : null}
            </div>
            {previewDataUrl ? (
              <div className="overflow-hidden rounded-xl border border-border bg-bg-elevated/40">
                <img src={previewDataUrl} alt="Synthetic basemap preview" className="h-36 w-full object-cover" />
                <p className="p-2 text-xs text-fg-tertiary">Synthetic world-tile preview from the unsaved endpoint settings above.</p>
              </div>
            ) : null}
          </div>
          </fieldset>
        ) : null}

        {!connection.editable && canManage && active ? (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border p-3">
            <p className="mr-auto text-xs text-fg-tertiary">Verify this managed connection with a safe, non-mutating check.</p>
            <Button variant="secondary" size="sm"
              {...settingsTarget('external-verify-connection', {
                label: 'Verify a managed connection',
                description: 'Run a safe, non-mutating check on a managed connection.',
                keywords: ['test', 'check', 'connectivity', 'rivian'],
                reveal: 'external-nav-rivian_account',
                fallback: 'external-mode',
              })}
              loading={test.isPending} onClick={testDraft}>Verify connection</Button>
          </div>
        ) : null}

        {connection.last_error ? <p className="rounded-lg border border-status-danger/30 bg-status-danger/10 p-2 text-xs text-fg">Last runtime error: {connection.last_error}</p> : null}
        {connection.last_test_error ? <p className="rounded-lg border border-status-danger/30 bg-status-danger/10 p-2 text-xs text-fg">Last verification error: {connection.last_test_error}</p> : null}
        {message ? <p className="text-xs text-fg-tertiary" role="status">{message}</p> : null}
        <div className="flex flex-wrap gap-3 text-xs">
          {connection.privacy_url ? <ExternalAnchor href={connection.privacy_url}>Privacy</ExternalAnchor> : null}
          {connection.terms_url ? <ExternalAnchor href={connection.terms_url}>Terms / policy</ExternalAnchor> : null}
          {connection.attribution_url ? <ExternalAnchor href={connection.attribution_url}>{connection.attribution ?? 'Attribution'}</ExternalAnchor> : null}
        </div>
      </CardContent>
      {confirmation ? <SettingsConfirmationDialog confirmation={confirmation} onClose={() => setConfirmation(null)} /> : null}
    </Card>
  );
}

function BasemapVerificationStatus({ connection }: { connection: ExternalConnectionRecord }) {
  const status = getBasemapVerificationStatus(connection);
  return <Badge className="h-7" variant={status.variant}>{status.label}</Badge>;
}

function getBasemapVerificationStatus(connection: ExternalConnectionRecord): { label: string; variant: 'default' | 'success' | 'danger' } {
  if (!connection.last_test_at || !isCurrentVerification(connection)) return { label: 'Not verified', variant: 'default' };
  if (connection.last_test_ok) return { label: 'Key verified', variant: 'success' };
  if (/\bHTTP\s+(401|403)\b/i.test(connection.last_test_error ?? '')) return { label: 'Key rejected', variant: 'danger' };
  return { label: 'Verification failed', variant: 'danger' };
}

function isCurrentVerification(connection: ExternalConnectionRecord) {
  const testedAt = Date.parse(connection.last_test_at ?? '');
  const updatedAt = Date.parse(connection.updated_at);
  return Number.isFinite(testedAt) && Number.isFinite(updatedAt) && testedAt >= updatedAt;
}

function CustomFields({ connection, draft, setDraft, apiKey, setApiKey, bearerToken, setBearerToken }: {
  connection: ExternalConnectionRecord;
  draft: UpdateExternalConnectionBody;
  setDraft: React.Dispatch<React.SetStateAction<UpdateExternalConnectionBody>>;
  apiKey: string;
  setApiKey: (value: string) => void;
  bearerToken: string;
  setBearerToken: (value: string) => void;
}) {
  const [preset, setPreset] = React.useState('generic');
  const usesHttp = [draft.forecast_url, draft.archive_url, draft.base_url, draft.light_url_template, draft.dark_url_template]
    .some((value) => typeof value === 'string' && value.trim().toLowerCase().startsWith('http://'));
  const textField = (key: keyof UpdateExternalConnectionBody, label: string, placeholder = '') => (
    <Field label={label} anchor={TEXT_FIELD_ANCHORS[key]}>
      <input value={String(draft[key] ?? '')} placeholder={placeholder} onChange={(event) => setDraft((current) => ({ ...current, [key]: event.target.value }))} className="h-9 w-full rounded-lg border border-border bg-bg-elevated px-3 text-sm text-fg outline-none focus:border-accent" />
    </Field>
  );

  return (
    <div className="grid gap-3">
      {connection.id === 'open_meteo' || connection.id === 'nominatim' || connection.id === 'basemap' ? (
        <Field label="Compatible preset" anchor="external-custom-preset">
          <SelectPicker
            className="w-full"
            value={preset}
            onChange={(value) => {
              setPreset(value);
              const values = customPreset(connection.id, value);
              if (values) setDraft((current) => ({ ...current, ...values }));
            }}
            aria-label={`${connection.name} custom endpoint preset`}
            options={presetOptions(connection.id)}
          />
        </Field>
      ) : null}
      {connection.id === 'open_meteo' ? <>
        {textField('forecast_url', 'Forecast URL')}
        {textField('archive_url', 'Archive URL')}
        <Field label={`API key${connection.has_api_key ? ' (stored)' : ''}`} anchor="external-weather-api-key"><input type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={connection.has_api_key ? 'Leave blank to keep stored key' : 'Optional'} className="h-9 w-full rounded-lg border border-border bg-bg-elevated px-3 text-sm text-fg outline-none focus:border-accent" /></Field>
      </> : null}
      {connection.id === 'nominatim' ? <>
        {textField('base_url', 'Nominatim base URL')}
        {textField('request_identifier', 'Request identifier / contact', 'Riviamigo project identifier')}
        <label
          {...settingsTarget('external-custom-autocomplete', {
            label: 'Allow address autocomplete on a self-hosted provider',
            description: 'Debounced address suggestions while you type.',
            keywords: ['typeahead', 'suggestions', 'debounce', 'nominatim'],
            reveal: 'external-nav-nominatim',
            fallback: 'external-mode',
          })}
          className="flex items-start gap-2 text-sm text-fg"><input type="checkbox" checked={draft.custom_autocomplete ?? false} onChange={(event) => setDraft((current) => ({ ...current, custom_autocomplete: event.target.checked }))} className="mt-0.5" /><span>Allow debounced autocomplete on this self-hosted provider</span></label>
      </> : null}
      {connection.id === 'basemap' ? <>
        {textField('light_url_template', 'Light XYZ template', 'https://tiles/{z}/{x}/{y}.png')}
        {textField('dark_url_template', 'Dark XYZ template (optional)')}
        {textField('attribution', 'Attribution')}
        {textField('attribution_url', 'Attribution URL')}
        <Field label={`Bearer token${connection.has_bearer_token ? ' (stored)' : ''}`} anchor="external-bearer-token"><input type="password" value={bearerToken} onChange={(event) => setBearerToken(event.target.value)} placeholder={connection.has_bearer_token ? 'Leave blank to keep stored token' : 'Optional'} className="h-9 w-full rounded-lg border border-border bg-bg-elevated px-3 text-sm text-fg outline-none focus:border-accent" /></Field>
      </> : null}
      {usesHttp ? (
        <p className="rounded-lg border border-status-warning/30 bg-status-warning/10 p-3 text-xs text-fg">
          HTTP is accepted only for a local/private endpoint. Traffic to that service is not encrypted.
        </p>
      ) : null}
      <label
        {...settingsTarget('external-private-network', {
          label: 'Allow a local or private-network endpoint',
          description: 'Confirm the custom endpoint is on your own network.',
          keywords: ['localhost', 'lan', 'http', 'insecure', 'intranet', 'self-hosted'],
          fallback: 'external-mode',
        })}
        className="flex items-start gap-2 text-sm text-fg"><input type="checkbox" checked={draft.allow_private_network ?? false} onChange={(event) => setDraft((current) => ({ ...current, allow_private_network: event.target.checked }))} className="mt-0.5" /><span>This is an intentional local/private-network endpoint</span></label>
    </div>
  );
}

/** What each Weather location choice sends to Open-Meteo; shown in a rich tooltip beside the dropdown. */
function WeatherLocationInfo() {
  return (
    <Tooltip
      side="bottom"
      align="start"
      contentClassName="w-72 text-xs"
      content={(
        <span className="grid gap-2">
          <span className="font-semibold text-fg">Weather location</span>
          <span className="text-fg-secondary">Both options look up the same points: the drive&apos;s start, its end, and every 15 minutes along the route. Only the rounding differs.</span>
          <span className="grid gap-0.5">
            <span className="font-semibold text-accent">Approximate (~1 km)</span>
            <span className="text-fg-secondary">Rounds positions to about 1 km and merges nearby points. Recommended: weather models are not finer than this.</span>
          </span>
          <span className="grid gap-0.5">
            <span className="font-semibold text-accent">Exact (~1 m)</span>
            <span className="text-fg-secondary">Sends road positions to about 1 m, including where drives start and end. It rarely changes temperatures.</span>
          </span>
          <span className="text-fg-tertiary">More in the External connections guide, under Weather location.</span>
        </span>
      )}
    >
      <button
        type="button"
        aria-label="About the Weather location setting"
        className="-m-2 inline-flex min-h-11 min-w-11 items-center justify-center rounded-md text-fg-secondary transition-colors hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:min-h-8 sm:min-w-8"
      >
        <InfoIcon className="h-4 w-4" />
      </button>
    </Tooltip>
  );
}

function Field({ label, anchor, info, children }: { label: string; anchor?: string | undefined; info?: React.ReactNode; children: React.ReactNode }) {
  if (info) {
    return (
      <div data-settings-anchor={anchor} className="grid content-start gap-1">
        <span className="flex items-center gap-1 text-xs font-medium uppercase tracking-wide text-fg-tertiary">{label}{info}</span>
        {children}
      </div>
    );
  }
  return <label data-settings-anchor={anchor} className="grid content-start gap-1"><span className="text-xs font-medium uppercase tracking-wide text-fg-tertiary">{label}</span>{children}</label>;
}

function Info({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return <div className="min-w-0"><p className="font-medium uppercase tracking-wide text-fg-tertiary">{label}</p><p className={`mt-0.5 truncate text-fg ${mono ? 'font-mono' : ''}`} title={value}>{value}</p></div>;
}

function ExternalAnchor({ href, children }: { href: string; children: React.ReactNode }) {
  return <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline">{children}<ExternalLink className="h-3 w-3" /></a>;
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function toDraft(connection: ExternalConnectionRecord): UpdateExternalConnectionBody {
  return {
    enabled: connection.enabled,
    mode: connection.mode,
    ...(connection.id === 'basemap'
      ? { basemap_provider: connection.basemap_provider ?? 'auto' }
      : {}),
    weather_precision: connection.weather_precision,
    forecast_url: connection.forecast_url,
    archive_url: connection.archive_url,
    base_url: connection.base_url,
    light_url_template: connection.light_url_template,
    dark_url_template: connection.dark_url_template,
    attribution: connection.attribution,
    attribution_url: connection.attribution_url,
    request_identifier: connection.request_identifier,
    custom_autocomplete: connection.custom_autocomplete,
    allow_private_network: connection.allow_private_network,
  };
}

function modeOptions(id: string) {
  if (id === 'basemap') return [{ value: 'remote', label: 'Remote basemap' }, { value: 'custom', label: 'Custom XYZ' }, { value: 'disabled', label: 'None' }];
  if (id === 'nominatim') return [{ value: 'remote', label: 'Remote OpenStreetMap' }, { value: 'custom', label: 'Custom / self-hosted' }, { value: 'disabled', label: 'Disabled' }];
  if (id === 'open_meteo') return [{ value: 'remote', label: 'Remote Open-Meteo' }, { value: 'custom', label: 'Custom / self-hosted' }, { value: 'disabled', label: 'Disabled' }];
  return [{ value: 'remote', label: 'Remote service' }, { value: 'disabled', label: 'Disabled' }];
}

function presetOptions(id: string) {
  if (id === 'open_meteo') return [{ value: 'generic', label: 'Open-Meteo compatible' }];
  if (id === 'nominatim') return [{ value: 'generic', label: 'Nominatim compatible' }, { value: 'nominatim-local', label: 'Local Nominatim (http://localhost:8080)' }];
  return [{ value: 'generic', label: 'Generic XYZ template' }, { value: 'tileserver-gl', label: 'TileServer GL raster (http://localhost:8080)' }];
}

function customPreset(id: string, preset: string): Partial<UpdateExternalConnectionBody> | null {
  if (id === 'nominatim' && preset === 'nominatim-local') return { base_url: 'http://localhost:8080', allow_private_network: true };
  if (id === 'basemap' && preset === 'tileserver-gl') return {
    light_url_template: 'http://localhost:8080/styles/osm-bright/{z}/{x}/{y}.png',
    dark_url_template: '',
    attribution: '© OpenStreetMap contributors',
    attribution_url: 'https://www.openstreetmap.org/copyright',
    allow_private_network: true,
  };
  return null;
}
