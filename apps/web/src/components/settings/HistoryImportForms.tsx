import React from 'react';
import { useMutation } from '@tanstack/react-query';
import { Play, Search } from 'lucide-react';
import { historyImportClient } from '@riviamigo/hooks';
import type {
  HistoryImportCatalog,
  HistoryImportMode,
  HomeAssistantVehicle,
} from '@riviamigo/types';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Input, SegmentedControl, Switch } from '@riviamigo/ui/primitives';
import { appDatePartsToDate } from '@riviamigo/ui/lib/dateTime';
import { settingsTarget } from '@/features/settings/search/settingsTarget';

export interface ImportFormProps {
  vehicleId: string;
  catalog: HistoryImportCatalog | undefined;
  catalogError: boolean;
  /** Called once an import has started, so the list can refresh. */
  onStarted: () => void;
}

export const STARTED_NOTICE = 'Import started. Its progress shows in the list above.';

/** The API's own message as a sentence, or the fallback when there is none. */
export function apiErrorMessage(error: unknown, fallback: string) {
  const message = (error as { detail?: { message?: string } } | null)?.detail?.message?.trim();
  if (!message) return fallback;
  const sentence = message.charAt(0).toUpperCase() + message.slice(1);
  return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
}

/** Ids of every catalog metric in the picked groups. */
export function metricIds(catalog: HistoryImportCatalog | undefined, groups: string[]) {
  return (catalog?.metrics ?? []).filter((metric) => groups.includes(metric.group)).map((metric) => metric.id);
}

/** Picked groups: the person's choice, or the catalog's defaults until they change it. */
export function useGroupSelection(catalog: HistoryImportCatalog | undefined) {
  const [picked, setPicked] = React.useState<string[] | null>(null);
  const groups = picked ?? (catalog?.groups ?? []).filter((group) => group.default_selected).map((group) => group.id);
  return [groups, setPicked] as const;
}

/** `YYYY-MM-DD` from a date input, as the start of that day in the app's time zone. */
function startOfDayIso(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return undefined;
  return appDatePartsToDate({
    year: Number(match[1]), month: Number(match[2]), day: Number(match[3]), hour: 0, minute: 0, second: 0,
  }).toISOString();
}

export function HomeAssistantImportCard({ vehicleId, catalog, catalogError, onStarted }: ImportFormProps) {
  const id = React.useId();
  const [baseUrl, setBaseUrl] = React.useState('');
  // The token lives only in this state and the request body; it is never cached or stored.
  const [token, setToken] = React.useState('');
  const [groups, setGroups] = useGroupSelection(catalog);
  const [mode, setMode] = React.useState<HistoryImportMode>('before_native');
  const [start, setStart] = React.useState('');
  const [useStatistics, setUseStatistics] = React.useState(true);
  const [deviceId, setDeviceId] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  const discover = useMutation({
    mutationFn: () => historyImportClient.discoverHomeAssistant(vehicleId, {
      base_url: baseUrl.trim(),
      access_token: token.trim(),
    }),
    onMutate: () => { setDeviceId(null); setNotice(null); },
  });
  const discovered = discover.data?.vehicles ?? [];
  const device = discovered.find((vehicle) => vehicle.device_id === deviceId)
    ?? discovered.find((vehicle) => vehicle.matches_vehicle)
    ?? discovered[0]
    ?? null;
  const metrics = metricIds(catalog, groups);

  const startImport = useMutation({
    mutationFn: () => {
      const startIso = startOfDayIso(start);
      return historyImportClient.startHomeAssistant(vehicleId, {
        base_url: baseUrl.trim(),
        access_token: token.trim(),
        ...(device ? { device_id: device.device_id } : {}),
        metrics,
        mode,
        ...(startIso ? { start: startIso } : {}),
        use_statistics: useStatistics,
      });
    },
    onMutate: () => setNotice(null),
    onSuccess: () => {
      setToken('');
      setNotice(STARTED_NOTICE);
      onStarted();
    },
  });

  const canDiscover = baseUrl.trim() !== '' && token.trim() !== '';
  const canStart = canDiscover && device != null && metrics.length > 0;

  return (
    <Card>
      <CardHeader className="flex-col items-start gap-1">
        <CardTitle>Home Assistant</CardTitle>
        <p className="text-sm text-fg-tertiary">Bring in history the Home Assistant Rivian integration recorded.</p>
      </CardHeader>
      <CardContent>
        <div className="grid gap-5">
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (canDiscover) discover.mutate();
            }}
          >
            <Input
              id={`${id}-url`}
              label="Home Assistant URL"
              {...settingsTarget('imports-ha-url', {
                label: 'Home Assistant URL',
                description: 'The address you open Home Assistant at.',
                keywords: ['home assistant', 'ha', 'server', 'address', 'integration'],
              })}
              type="text"
              inputMode="url"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="http://192.168.1.20:8123"
              hint="The address you open Home Assistant at. A bare address such as 192.168.1.20:8123 works too."
              value={baseUrl}
              onChange={(event) => { setBaseUrl(event.target.value); discover.reset(); }}
            />
            <Input
              id={`${id}-token`}
              label="Long-lived access token"
              {...settingsTarget('imports-ha-token', {
                label: 'Home Assistant long-lived access token',
                description: 'A token created in your Home Assistant profile.',
                keywords: ['home assistant', 'secret', 'api key', 'bearer', 'security'],
              })}
              type="password"
              autoComplete="off"
              spellCheck={false}
              hint="Create a token in Home Assistant under your profile, Security, Long-lived access tokens."
              value={token}
              onChange={(event) => setToken(event.target.value)}
            />
            <div>
              <Button
                type="submit"
                variant="secondary"
                size="sm"
                {...settingsTarget('imports-ha-find', {
                  label: 'Find Rivian vehicles in Home Assistant',
                  description: 'Connect to Home Assistant and list its Rivian vehicles.',
                  keywords: ['discover', 'home assistant', 'search devices', 'connect'],
                })}
                iconLeft={<Search className="h-3.5 w-3.5" />}
                loading={discover.isPending}
                disabled={!canDiscover}
              >
                Find vehicles
              </Button>
            </div>
            {discover.isError ? (
              <p role="alert" className="text-sm text-status-danger">
                {apiErrorMessage(discover.error, 'Could not reach Home Assistant.')}
              </p>
            ) : null}
          </form>

          {discover.data ? (
            <div className="grid gap-4">
              {discover.data.home_assistant_version ? (
                <p className="text-xs text-fg-secondary">Connected to Home Assistant {discover.data.home_assistant_version}.</p>
              ) : null}
              {discover.data.warnings.length > 0 ? (
                <ul className="grid gap-1 text-xs text-status-warning">
                  {discover.data.warnings.map((warning) => <li key={warning}>{warning}</li>)}
                </ul>
              ) : null}
              {discovered.length === 0 ? (
                <p className="text-sm text-fg-tertiary">No Rivian vehicles found in Home Assistant.</p>
              ) : (
                <DiscoveredVehicles
                  name={`${id}-device`}
                  vehicles={discovered}
                  selectedId={device?.device_id ?? null}
                  onSelect={setDeviceId}
                />
              )}
              <ImportOptions
                idPrefix={`${id}-options`}
                catalog={catalog}
                catalogError={catalogError}
                groups={groups}
                onGroupsChange={setGroups}
                mode={mode}
                onModeChange={setMode}
                modeLabel="Home Assistant import mode"
              />
              <Input
                id={`${id}-start`}
                label="Start date (optional)"
                {...settingsTarget('imports-ha-start-date', {
                  label: 'Import start date',
                  description: 'Optional earliest date to import from Home Assistant.',
                  keywords: ['from date', 'since', 'range', 'home assistant'],
                  fallback: 'imports-ha-url',
                })}
                type="date"
                value={start}
                onChange={(event) => setStart(event.target.value)}
              />
              <SwitchField
                id={`${id}-statistics`}
                label="Use long-term statistics for older history"
                description="Hourly averages Home Assistant keeps after it purges detailed history."
                checked={useStatistics}
                onChange={setUseStatistics}
              />
              <div>
                <Button
                  variant="primary"
                  size="sm"
                  {...settingsTarget('imports-ha-start', {
                    label: 'Start a Home Assistant import',
                    description: 'Begin importing the chosen vehicle’s history.',
                    keywords: ['run import', 'begin', 'home assistant'],
                    fallback: 'imports-ha-url',
                  })}
                  iconLeft={<Play className="h-3.5 w-3.5" />}
                  loading={startImport.isPending}
                  disabled={!canStart}
                  onClick={() => startImport.mutate()}
                >
                  Start import
                </Button>
              </div>
            </div>
          ) : null}
          {startImport.isError ? (
            <p role="alert" className="text-sm text-status-danger">
              {apiErrorMessage(startImport.error, 'Could not start the import.')}
            </p>
          ) : null}
          {notice ? <p role="status" className="text-sm text-fg-secondary">{notice}</p> : null}
        </div>
      </CardContent>
    </Card>
  );
}

function DiscoveredVehicles({
  name,
  vehicles,
  selectedId,
  onSelect,
}: {
  name: string;
  vehicles: HomeAssistantVehicle[];
  selectedId: string | null;
  onSelect: (deviceId: string) => void;
}) {
  return (
    <fieldset
      {...settingsTarget('imports-ha-vehicle', {
        label: 'Home Assistant vehicle',
        description: 'Choose which Home Assistant vehicle to import.',
        keywords: ['device', 'select', 'home assistant'],
        fallback: 'imports-ha-url',
      })}
      className="grid gap-2">
      <legend className="mb-1 text-sm font-medium text-fg-secondary">Home Assistant vehicle</legend>
      {vehicles.map((vehicle) => {
        const inputId = `${name}-${vehicle.device_id}`;
        const details = [vehicle.model, vehicle.vin ? `VIN ${vehicle.vin}` : null, entityCount(vehicle.entities.length)]
          .filter(Boolean)
          .join(' · ');
        return (
          <div key={vehicle.device_id} className="flex items-start gap-3 rounded-lg border border-border px-3 py-2 has-[:focus-visible]:border-accent">
            <input
              id={inputId}
              type="radio"
              name={name}
              checked={vehicle.device_id === selectedId}
              onChange={() => onSelect(vehicle.device_id)}
              aria-describedby={`${inputId}-details`}
              className="mt-0.5 h-4 w-4 shrink-0 accent-accent"
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor={inputId} className="text-sm text-fg">{vehicle.name}</label>
                {vehicle.matches_vehicle ? <Badge variant="success" size="sm">Matches this vehicle</Badge> : null}
              </div>
              <p id={`${inputId}-details`} className="text-xs text-fg-tertiary break-words">{details}</p>
            </div>
          </div>
        );
      })}
    </fieldset>
  );
}

export function ImportOptions({
  idPrefix,
  catalog,
  catalogError,
  groups,
  onGroupsChange,
  mode,
  onModeChange,
  modeLabel,
}: {
  idPrefix: string;
  catalog: HistoryImportCatalog | undefined;
  catalogError: boolean;
  groups: string[];
  onGroupsChange: (groups: string[]) => void;
  mode: HistoryImportMode;
  onModeChange: (mode: HistoryImportMode) => void;
  modeLabel: string;
}) {
  return (
    <>
      <fieldset
        {...settingsTarget('imports-metrics', {
          label: 'Metrics to import',
          description: 'Which groups of metrics to bring in.',
          keywords: ['fields', 'checkboxes', 'groups', 'battery', 'location', 'what to import'],
        })}
        className="grid gap-2">
        <legend className="mb-1 text-sm font-medium text-fg-secondary">Metrics</legend>
        {catalogError ? (
          <p className="text-sm text-status-danger">Could not load the list of metrics.</p>
        ) : catalog == null ? (
          <p className="text-sm text-fg-tertiary">Loading metrics…</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {catalog.groups.map((group) => (
              <CheckboxField
                key={group.id}
                id={`${idPrefix}-${group.id}`}
                label={group.label}
                description={group.description}
                checked={groups.includes(group.id)}
                onChange={(checked) => onGroupsChange(
                  checked ? [...groups, group.id] : groups.filter((picked) => picked !== group.id),
                )}
              />
            ))}
          </div>
        )}
      </fieldset>
      <div
        {...settingsTarget('imports-mode', {
          label: 'Import mode',
          description: 'Add history from before Riviamigo started, or also fill gaps.',
          keywords: ['before riviamigo', 'fill gaps', 'merge', 'overlap', 'native history'],
        })}
        className="grid gap-1.5">
        <span className="text-sm font-medium text-fg-secondary">Mode</span>
        <SegmentedControl<HistoryImportMode>
          label={modeLabel}
          fullWidth
          className="sm:max-w-md"
          value={mode}
          options={[
            { value: 'before_native', label: "Before Riviamigo's own history" },
            { value: 'fill_gaps', label: 'Fill gaps' },
          ]}
          onChange={onModeChange}
        />
        <p className="text-xs text-fg-tertiary">
          {mode === 'fill_gaps'
            ? "Also fills gaps in Riviamigo's own history. Skips anything within 30 minutes of data it collected."
            : 'Only adds history from before Riviamigo started collecting for this vehicle.'}
        </p>
      </div>
    </>
  );
}

function CheckboxField({
  id,
  label,
  description,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-start gap-3 rounded-lg border border-border px-3 py-2 has-[:focus-visible]:border-accent">
      <input
        // Not searchable on its own: these options belong to the import form that the imports entries reach.
        data-settings-search="skip"
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        aria-describedby={`${id}-description`}
        className="mt-0.5 h-4 w-4 shrink-0 accent-accent"
      />
      <div className="min-w-0">
        <label htmlFor={id} className="block text-sm text-fg">{label}</label>
        <p id={`${id}-description`} className="text-xs text-fg-tertiary">{description}</p>
      </div>
    </div>
  );
}

function SwitchField({
  id,
  label,
  description,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div
      {...settingsTarget('imports-ha-statistics', {
        label: 'Use long-term statistics for older history',
        description: 'Include Home Assistant’s hourly averages for data it has purged.',
        keywords: ['long term statistics', 'hourly', 'purged', 'recorder', 'home assistant'],
        fallback: 'imports-ha-url',
      })}
      className="flex items-start justify-between gap-3 rounded-lg border border-border px-3 py-2">
      <div className="min-w-0">
        <span id={`${id}-label`} className="block text-sm text-fg">{label}</span>
        <p id={`${id}-description`} className="text-xs text-fg-tertiary">{description}</p>
      </div>
      <Switch
        id={id}
        checked={checked}
        onChange={onChange}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-description`}
        className="mt-0.5"
      />
    </div>
  );
}

export function count(value: number) {
  return value.toLocaleString();
}

function entityCount(entities: number) {
  return `${count(entities)} ${entities === 1 ? 'entity' : 'entities'}`;
}
