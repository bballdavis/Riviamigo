import React, { useEffect, useState } from 'react';
import { formatAppDateTime } from '@riviamigo/ui/lib/dateTime';
import { useQuery } from '@tanstack/react-query';
import { GiWeight } from 'react-icons/gi';
import {
  MdSignalWifiStatusbar1Bar,
  MdSignalWifiStatusbar2Bar,
  MdSignalWifiStatusbar3Bar,
  MdSignalWifiStatusbar4Bar,
  MdSignalWifiStatusbarNull,
} from 'react-icons/md';
import { RiTaxiWifiLine } from 'react-icons/ri';
import { TbCarDoor } from 'react-icons/tb';
import {
  Activity,
  AlertTriangle,
  BatteryWarning,
  Bell,
  Cable,
  CheckCircle2,
  CircleAlert,
  Cpu,
  Droplets,
  Gauge,
  HeartPulse,
  Info,
  Link2Off,
  LockKeyhole,
  Plug,
  Radio,
  Shield,
  Snowflake,
  TriangleAlert,
  Wrench,
} from 'lucide-react';
import {
  api,
  AuthenticatedVehicleArtwork,
  queryKeys,
  resolveVehicleArtwork,
  useAuth,
  useCurrentVehicleStatus,
  useResolvedVehicleSelection,
  useVehicleHealth,
} from '@riviamigo/hooks';
import { resolveVehicleGateCapability, type ClosureMotion, type VehicleHealth } from '@riviamigo/types';
import { SensorChipSummary } from '@riviamigo/dashboards';
import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EfficiencyDisplayToggle,
  PageLayout,
  SelectPicker,
  Skeleton,
  Tooltip,
  type BadgeProps,
  FrunkIcon,
  LiftgateIcon,
  AssistantWave,
} from '@riviamigo/ui/primitives';
import {
  DEFAULT_TARGET_TIRE_PRESSURE_PSI,
  formatTireLabel,
  getTireHealthTone,
  normalizeTireWheels,
  summarizeTireHealth,
} from '@riviamigo/ui/lib/vehicleTires';
import {
  formatDistanceKm,
  formatEfficiencyFromWhPerKm,
  formatMassKg,
  formatMiles,
  getUnitPreferences,
} from '@riviamigo/ui/lib/utils';
import { resolveDisplayUnit } from '@riviamigo/ui/lib/unitConversion';
import { useUnitPreferencesVersion } from '@riviamigo/ui/lib/useUnitPreferencesVersion';
import {
  buildAvailabilityTooltip,
  formatAvailabilityLastUpdated,
  presentVehicleStatusDefinition,
  summarizeStatusAvailability,
  type StatusAvailabilitySummary,
  type StatusTone,
} from '@riviamigo/ui/lib/vehicleStatus';
import { AppLayout } from '../../components/layout/AppLayout';
import { NoVehicleState } from '../../components/layout/NoVehicleState';

type BadgeVariant = NonNullable<BadgeProps['variant']>;
type HealthState = { label: string; variant: BadgeVariant };
type DiagnosticState = {
  label: string;
  variant: BadgeVariant;
  isMissing?: boolean;
  tooltip?: string | null;
  lastUpdatedLabel?: string | null;
};

export function VehicleHealthContent() {
  const { accessToken, setActiveVehicleId } = useAuth();
  const setSessionVehicleId = setActiveVehicleId ?? (() => {});
  const {
    authReady,
    effectiveVehicleId,
    vehicleSelectionReady,
    vehicles: availableVehicles,
  } = useResolvedVehicleSelection();
  const hasVehicleChoices = availableVehicles.length > 1;
  const activeVehicle = availableVehicles.find((vehicle) => vehicle.id === effectiveVehicleId);
  const { data, isLoading } = useVehicleHealth(effectiveVehicleId);
  const { data: status } = useCurrentVehicleStatus(effectiveVehicleId);
  const { data: images } = useQuery({
    queryKey: queryKeys.vehicle.images(effectiveVehicleId),
    queryFn: () => api.vehicleImages(effectiveVehicleId!),
    enabled: authReady && Boolean(effectiveVehicleId) && !!accessToken,
  });

  const diagnostics = summarizeDiagnostics(status);
  const extended = data?.extended_telemetry;
  const [unitMode, setUnitMode] = useState(() => getUnitPreferences().mode);
  // Unit formatters read preferences at render time, so any preference change
  // (not just the mode) has to re-render this page.
  useUnitPreferencesVersion();
  useEffect(() => {
    const handleUnits = () => {
      setUnitMode(getUnitPreferences().mode);
    };
    window.addEventListener('rm-units-change', handleUnits as EventListener);
    window.addEventListener('storage', handleUnits);
    return () => {
      window.removeEventListener('rm-units-change', handleUnits as EventListener);
      window.removeEventListener('storage', handleUnits);
    };
  }, []);
  const vehicleName = data?.vehicle?.name || data?.vehicle?.model || 'Rivian';
  // Rivian often reports a trim that already starts with the model ("R1S Dual"),
  // so only prefix the model when the trim does not repeat it.
  const displayModel = (() => {
    const model = data?.vehicle?.model?.trim();
    const trim = data?.vehicle?.trim?.trim();
    if (model && trim && trim.toLowerCase().startsWith(model.toLowerCase())) return trim;
    return [model, trim].filter(Boolean).join(' ');
  })();
  const freshness = getFreshness(data?.runtime?.last_event_at ?? data?.latest?.ts ?? null);
  const collector = getCollectorState(data?.runtime?.worker_health ?? null);
  const twelveVolt = getHealthState(data?.latest?.twelve_volt_health ?? null);
  const thermal = getThermalState(
    data?.latest?.hv_thermal_event ?? null,
    data?.thermal_events_30d ?? 0
  );
  const closureModel = data?.vehicle?.model ?? activeVehicle?.model ?? null;
  const targetTirePressurePsi = Math.round(
    activeVehicle?.target_tire_pressure_psi ?? DEFAULT_TARGET_TIRE_PRESSURE_PSI
  );
  const tireWheels = normalizeTireWheels(status, data?.tires ?? null).map((wheel) => ({
    ...wheel,
    availability: status
      ? summarizeStatusAvailability(status, [
          `tire_${wheel.position}_psi`,
          `tire_${wheel.position}_status`,
          `tire_${wheel.position}_valid`,
        ])
      : null,
  }));
  const tireSummary = summarizeTires(tireWheels, targetTirePressurePsi);
  const softwareHistory = dedupeSoftwareHistory(data?.software_history ?? []);
  const currentSoftwareEntry =
    softwareHistory.find((entry) => !entry.observed_until) ?? softwareHistory[0];
  const currentSoftwareVersion =
    data?.current_software_version ?? currentSoftwareEntry?.version ?? 'Unknown';
  const updateVersion = sanitizeUpdateVersion(
    data?.latest?.ota_available_version ?? null,
    currentSoftwareVersion
  );
  const resolvedHealthArtwork = resolveVehicleArtwork(
    images ?? activeVehicle?.images,
    data?.vehicle?.model ?? activeVehicle?.model,
    'health'
  );
  const heroImageUrl = resolvedHealthArtwork.light;
  const fallbackHeroImageUrl = resolvedHealthArtwork.fallback;
  const closureStatusFallback = {
    closure_frunk_closed:
      status?.closure_frunk_closed ?? data?.closures?.closure_frunk_closed ?? null,
    closure_liftgate_closed:
      status?.closure_liftgate_closed ?? data?.closures?.closure_liftgate_closed ?? null,
    closure_tailgate_closed:
      status?.closure_tailgate_closed ?? data?.closures?.closure_tailgate_closed ?? null,
    door_front_left_closed:
      status?.door_front_left_closed ?? data?.closures?.door_front_left_closed ?? null,
    door_front_right_closed:
      status?.door_front_right_closed ?? data?.closures?.door_front_right_closed ?? null,
    door_rear_left_closed:
      status?.door_rear_left_closed ?? data?.closures?.door_rear_left_closed ?? null,
    door_rear_right_closed:
      status?.door_rear_right_closed ?? data?.closures?.door_rear_right_closed ?? null,
  };
  const closureRows = getHealthClosureRows(closureModel, closureStatusFallback, status);
  const closures = summarizeClosures(closureRows);

  return (
    <AppLayout activeKey="health">
      <PageLayout
        title="Vehicle Health"
        subtitle="Mechanical signals, software state, and telemetry freshness for your Rivian."
        className="pt-10 lg:pt-0"
        actions={
          hasVehicleChoices || unitMode !== 'custom' ? (
            <div className="flex flex-wrap items-center justify-end gap-2">
              {unitMode !== 'custom' ? <EfficiencyDisplayToggle /> : null}
              {hasVehicleChoices ? (
                <SelectPicker
                  className="min-w-[11rem]"
                  value={effectiveVehicleId ?? ''}
                  onChange={(vehicleId) => setSessionVehicleId(vehicleId || null)}
                  aria-label="Select vehicle"
                  options={availableVehicles.map((vehicle) => ({
                    value: vehicle.id,
                    label: vehicle.display_name || vehicle.model,
                    description:
                      vehicle.display_name && vehicle.model !== vehicle.display_name
                        ? vehicle.model
                        : undefined,
                  }))}
                />
              ) : null}
            </div>
          ) : null
        }
      >
        {!authReady || !vehicleSelectionReady ? (
          <div className="text-xs text-fg-tertiary p-4">Loading...</div>
        ) : !effectiveVehicleId ? (
          <NoVehicleState
            title="No vehicle selected"
            description="Connect your Rivian account to view vehicle health."
          />
        ) : (
          <>
            <section className="grid gap-4 xl:items-stretch xl:grid-cols-[minmax(0,1.35fr)_minmax(22rem,0.65fr)]">
              <Card
                className="overflow-hidden border-accent/20 p-3"
                style={{
                  background:
                    'radial-gradient(circle at 18% 0%, color-mix(in oklab, var(--rm-accent) 18%, transparent) 32%, transparent), var(--rm-bg-surface)',
                }}
              >
                <div className="flex flex-col gap-4">
                  <div className="grid min-w-0 gap-4 min-[1200px]:grid-cols-[minmax(0,1fr)_minmax(20rem,0.9fr)] min-[1200px]:items-end">
                    <div className="flex min-w-0 flex-col gap-3 pb-1">
                      <div className="inline-flex w-fit items-center gap-2 rounded-lg border border-accent/20 bg-accent-muted px-2 py-0.5 text-xs font-medium text-accent">
                        <HeartPulse className="h-3.5 w-3.5" />
                        Health Overview
                      </div>
                      <div className="min-w-0">
                        <h2 className="font-display text-4xl font-semibold tracking-tight text-fg">
                          {vehicleName}
                        </h2>
                        <div className="mt-1 flex flex-wrap items-baseline gap-x-3">
                          <p className="text-lg text-fg-secondary">
                            {displayModel || 'Vehicle identity pending telemetry'}
                          </p>
                          {status?.odometer_miles != null ? (
                            <p
                              className="font-mono text-sm tabular-nums text-fg-tertiary"
                              data-testid="health-hero-odometer"
                            >
                              {formatMiles(status.odometer_miles)}
                            </p>
                          ) : null}
                        </div>
                        {data?.vehicle?.vin ? (
                          <p className="mt-1 break-all font-mono text-sm text-fg-tertiary">
                            VIN {data.vehicle.vin}
                          </p>
                        ) : null}
                      </div>
                    </div>
                    {heroImageUrl || fallbackHeroImageUrl ? (
                      <div className="relative aspect-[16/9] w-full min-w-0 max-w-[42rem] justify-self-center overflow-hidden min-[1200px]:aspect-auto min-[1200px]:h-64 min-[1200px]:max-w-none">
                        <AuthenticatedVehicleArtwork
                          source={heroImageUrl}
                          fallbackSource={fallbackHeroImageUrl}
                          loadingIndicator={
                            <div className="absolute inset-0 flex items-center justify-center min-[1200px]:justify-end">
                              <AssistantWave label="Loading vehicle picture" className="w-2/3 max-w-sm" />
                            </div>
                          }
                          fallbackProps={{
                            className:
                              'absolute inset-0 h-full w-full object-contain object-center min-[1200px]:object-right-bottom',
                          }}
                          alt="Vehicle three-quarter view"
                          className="absolute inset-0 h-full w-full object-contain object-center min-[1200px]:object-right-bottom"
                        />
                      </div>
                    ) : null}
                  </div>
                  <div className="grid w-full grid-cols-1 gap-3 sm:grid-cols-2 min-[1200px]:grid-cols-4">
                    <HeroMetric label="Collector" state={collector} kind="collector" />
                    <HeroMetric label="12V" state={twelveVolt} kind="battery" />
                    <HeroMetric label="Thermal" state={thermal} kind="thermal" />
                    <HeroMetric label="Tires" state={tireSummary} kind="tires" />
                  </div>
                </div>
              </Card>

              <div className="grid min-w-0 gap-2 xl:h-full xl:grid-rows-[auto_minmax(0,1fr)]">
                <Card data-testid="vehicle-telemetry-summary" padding="none" className="px-3 py-2">
                  <CardHeader className="mb-0.5 flex-wrap items-start gap-1">
                    <div className="min-w-0">
                      <CardTitle>Connectivity</CardTitle>
                    </div>
                  </CardHeader>
                  <CardContent>
                    {isLoading ? (
                      <CompactTelemetrySkeleton />
                    ) : !extended?.network && !extended?.efficiency && !extended?.mass && !extended?.cold_weather ? (
                      <EmptyPanel text="Extended telemetry has not produced a meaningful frame yet. Canonical vehicle telemetry continues independently." />
                    ) : (
                      <div className="grid gap-2">
                        <ConnectivitySection network={extended?.network} />
                        <div className="grid gap-1.5 sm:grid-cols-2">
                          <Tooltip
                            content={formatEfficiencyProvenance(extended.efficiency?.reference_wh_per_km)}
                            className="w-full min-w-0"
                          >
                            <HealthLine
                              icon={<Gauge className="h-4 w-4" />}
                              label="Est. Efficiency"
                              value={formatEfficiencyFromWhPerKm(extended.efficiency?.learned_wh_per_km)}
                            />
                          </Tooltip>
                          <Tooltip content="Rivian estimate" className="w-full min-w-0">
                            <HealthLine
                              icon={<GiWeight className="h-4 w-4" />}
                              label="Vehicle mass"
                              value={formatMassKg(extended.mass?.estimated_mass_kg)}
                            />
                          </Tooltip>
                        </div>
                        {extended?.cold_weather ? (
                          <HealthLine
                            icon={<Snowflake className="h-4 w-4" />}
                            label="Cold-weather impact"
                            value={
                              extended.cold_weather.cold_range_impact_km == null
                                ? 'Observed'
                                : formatDistanceKm(extended.cold_weather.cold_range_impact_km)
                            }
                            detail="Rivian-reported cold-limited range impact."
                          />
                        ) : null}
                      </div>
                    )}
                  </CardContent>
                </Card>

                <Card padding="none" className="flex flex-col px-3 py-2 xl:h-full">
                  <CardHeader className="mb-0.5">
                    <CardTitle>Signal Freshness</CardTitle>
                    <Badge variant={freshness.variant} dot>
                      {freshness.label}
                    </Badge>
                  </CardHeader>
                  <CardContent className="flex flex-col gap-1.5 xl:flex-1 xl:justify-between xl:gap-0">
                    <HealthLine
                      icon={<Radio className="h-4 w-4" />}
                      label="Last vehicle event"
                      value={formatDateTime(data?.runtime?.last_event_at ?? data?.latest?.ts)}
                    />
                    <Tooltip
                      content="Generated from the latest stored telemetry and software periods."
                      className="w-full"
                    >
                      <HealthLine
                        icon={<Activity className="h-4 w-4" />}
                        label="API snapshot"
                        value={formatDateTime(data?.generated_at)}
                      />
                    </Tooltip>
                    <HealthLine
                      icon={<Cable className="h-4 w-4" />}
                      label="Acquisition"
                      labelAccessory={
                        <Tooltip
                          content={formatAcquisitionStatusTooltip(extended)}
                          contentClassName="w-72"
                        >
                          <button
                            type="button"
                            className="relative inline-flex h-3 w-3 items-center justify-center rounded-sm text-fg-tertiary transition-colors before:absolute before:-inset-2 hover:bg-bg-elevated hover:text-fg focus:outline-none focus:ring-1 focus:ring-accent"
                            aria-label="About acquisition status"
                          >
                            <Info className="h-2.5 w-2.5" />
                          </button>
                        </Tooltip>
                      }
                      value={formatAcquisitionState(extended)}
                    />
                  </CardContent>
                </Card>
              </div>
            </section>

            <section className="grid gap-4 lg:grid-cols-3">
              <StatusPanel
                icon={<BatteryWarning className="h-4 w-4" />}
                title="12V Battery"
                value={twelveVolt.label}
                detail="Reported by Rivian telemetry when the vehicle publishes low-voltage battery health."
                variant={twelveVolt.variant}
                isLoading={isLoading}
              />
              <StatusPanel
                icon={<Gauge className="h-4 w-4" />}
                title="HV Thermal Activity"
                titleAccessory={
                  <Tooltip content="HV thermal events are usually normal battery temperature regulation. High counts alone do not indicate a fault.">
                    <span className="text-fg-tertiary">
                      <Info className="h-3.5 w-3.5" />
                    </span>
                  </Tooltip>
                }
                value={thermal.label}
                detail={`${data?.thermal_events_30d ?? 0} thermal regulation events observed in the last 30 days.`}
                variant={thermal.variant}
                isLoading={isLoading}
              />
              <StatusPanel
                icon={<Cpu className="h-4 w-4" />}
                title="Software"
                value={currentSoftwareVersion}
                detailNode={
                  updateVersion ? (
                    <span>{`Update ${updateVersion} available`}</span>
                  ) : data?.ota_release_notes_url ? (
                    <a
                      className="text-accent underline-offset-2 hover:underline"
                      href={data.ota_release_notes_url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      View release notes
                    </a>
                  ) : (
                    <span>Current version is up to date.</span>
                  )
                }
                variant={updateVersion ? 'info' : 'success'}
                isLoading={isLoading}
              />
            </section>

            <Card>
              <CardHeader>
                <CardTitle>Diagnostics</CardTitle>
                <Badge variant={diagnostics.overall.variant} dot>
                  {diagnostics.overall.label}
                </Badge>
              </CardHeader>
              <CardContent>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {diagnostics.rows.map((row) => (
                    <DiagnosticRow
                      key={row.label}
                      icon={row.icon}
                      label={row.label}
                      state={row.state}
                    />
                  ))}
                </div>
              </CardContent>
            </Card>

            <section className="grid gap-4 xl:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]">
              <Card>
                <CardHeader className="flex-wrap items-start gap-x-3 gap-y-2">
                  <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-1">
                    <CardTitle>Tire Pressure</CardTitle>
                    {data?.tires?.ts ? (
                      <p
                        data-testid="tire-reading-updated"
                        className="min-w-0 break-words text-xs leading-5 text-fg-tertiary"
                      >
                        Updated: {formatAppDateTime(data.tires.ts)}
                      </p>
                    ) : null}
                  </div>
                  <Badge variant={tireSummary.variant}>{tireSummary.label}</Badge>
                </CardHeader>
                <CardContent>
                  {isLoading ? (
                    <HealthGridSkeleton />
                  ) : !data?.tires ? (
                    <EmptyPanel text="No tire telemetry found yet." />
                  ) : (
                    <div className="grid grid-cols-2 gap-3">
                      {tireWheels.map((wheel) => (
                        <TireGauge
                          key={wheel.position}
                          label={wheel.label}
                          targetPressurePsi={targetTirePressurePsi}
                          value={wheel.psi}
                          status={wheel.status}
                          valid={wheel.valid}
                          availability={wheel.availability}
                        />
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>Doors &amp; Gates</CardTitle>
                  <Badge variant={closures.variant} dot>
                    {closures.label}
                  </Badge>
                </CardHeader>
                <CardContent>
                  {isLoading ? (
                    <HealthGridSkeleton />
                  ) : !data?.closures ? (
                    <EmptyPanel text="No door and gate telemetry found yet." />
                  ) : (
                    <div className="grid gap-2 sm:grid-cols-2">
                      {closureRows.map((row) => (
                        <ClosureRow
                          key={row.field}
                          field={row.field}
                          label={row.label}
                          value={row.value}
                          motion={status?.closure_motion?.[row.field] ?? null}
                          availability={row.availability}
                        />
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </section>

            <Card>
              <CardHeader>
                <CardTitle>Software History</CardTitle>
                <Badge variant="info" className="max-w-full truncate font-mono">
                  {currentSoftwareVersion}
                </Badge>
              </CardHeader>
              <CardContent className="space-y-3">
                {softwareHistory.length === 0 ? (
                  <EmptyPanel text="No software version history yet." />
                ) : (
                  <>
                    {currentSoftwareEntry ? (
                      <div className="rounded-xl border border-accent/30 bg-accent-muted/40 px-3 py-2">
                        <p className="text-xs font-semibold uppercase tracking-wider text-fg-tertiary">
                          Current version
                        </p>
                        <p className="mt-1 font-mono text-sm text-fg">
                          {currentSoftwareEntry.version}
                        </p>
                        <p className="mt-1 text-xs text-fg-secondary">
                          Observed since {formatDateTime(currentSoftwareEntry.installed_at)}
                        </p>
                        {data?.ota_release_notes_url ? (
                          <a
                            className="mt-2 inline-flex text-xs text-accent underline-offset-2 hover:underline"
                            href={data.ota_release_notes_url}
                            target="_blank"
                            rel="noreferrer"
                          >
                            Changelog
                          </a>
                        ) : null}
                      </div>
                    ) : null}

                    <details className="group rounded-xl border border-border bg-bg-elevated/45 p-3">
                      <summary className="cursor-pointer list-none text-xs font-semibold uppercase tracking-wider text-fg-tertiary">
                        <span className="inline-flex items-center gap-2">
                          Full history ({softwareHistory.length} entries)
                          <span className="transition-transform group-open:rotate-180">▾</span>
                        </span>
                      </summary>
                      <div className="relative mt-3 space-y-3 before:absolute before:left-[0.42rem] before:top-2 before:h-[calc(100%-1rem)] before:w-px before:bg-border">
                        {softwareHistory.map((entry, index) => (
                          <div
                            key={`${entry.version}-${entry.installed_at}-${entry.observed_until ?? 'open'}`}
                            className="relative grid gap-1 pl-6 sm:grid-cols-[minmax(10rem,0.7fr)_minmax(0,1fr)]"
                          >
                            <span
                              className={`absolute left-0 top-1.5 h-3 w-3 rounded-full border ${index === 0 ? 'border-accent bg-accent' : 'border-border-strong bg-bg-elevated'}`}
                            />
                            <div>
                              <p className="font-mono text-sm text-fg">{entry.version}</p>
                              <p className="mt-0.5 text-xs text-fg-tertiary">
                                {entry.observed_until ? 'Previous software' : 'Current software'}
                              </p>
                            </div>
                            <p className="text-sm text-fg-secondary">
                              Observed {formatDateTime(entry.installed_at)}
                              <span className="text-fg-tertiary"> to </span>
                              {entry.observed_until
                                ? formatDateTime(entry.observed_until)
                                : 'Current'}
                            </p>
                          </div>
                        ))}
                      </div>
                    </details>
                  </>
                )}
              </CardContent>
            </Card>

          </>
        )}
      </PageLayout>
    </AppLayout>
  );
}

function formatParallaxState(status: string | undefined) {
  switch (status) {
    case 'connected': return 'Connected';
    case 'reconnecting': return 'Reconnecting';
    case 'stale': return 'Stale';
    case 'disabled': return 'Disabled';
    case 'duplicate_owner': return 'Duplicate owner';
    case 'error': return 'Error';
    case 'disconnected': return 'Disconnected';
    case 'starting': return 'Starting';
    default: return 'Never observed';
  }
}

function formatAcquisitionState(extended: VehicleHealth['extended_telemetry'] | undefined) {
  // The collector state is the authoritative connection state. Parallax is a
  // compatibility fallback for older API responses, not a second status.
  return formatParallaxState(extended?.collector?.status ?? extended?.parallax?.status);
}

function formatWifiRadioDetail(network: VehicleHealth['extended_telemetry']['network'] | undefined) {
  if (!network) return 'No radio reading';
  return [
    network.wifi_frequency_mhz == null ? null : `${(network.wifi_frequency_mhz / 1000).toFixed(1)} GHz`,
    network.wifi_channel_width_mhz == null ? null : `${network.wifi_channel_width_mhz} MHz`,
  ].filter(Boolean).join(' · ') || 'No radio reading';
}

function getWifiStrengthLabel(rssi: number) {
  if (rssi >= -55) return 'Strong';
  if (rssi >= -67) return 'Good';
  if (rssi >= -75) return 'Fair';
  return 'Weak';
}

function getWifiStrengthLevel(connected: boolean | null | undefined, rssi: number | null | undefined) {
  if (connected !== true || rssi == null) return 0;
  if (rssi >= -55) return 4;
  if (rssi >= -67) return 3;
  if (rssi >= -75) return 2;
  return 1;
}

function WifiStrengthGlyph({
  connected,
  rssi,
}: {
  connected: boolean | null | undefined;
  rssi: number | null | undefined;
}) {
  const level = getWifiStrengthLevel(connected, rssi);
  const Icon = connected !== true || rssi == null
    ? MdSignalWifiStatusbarNull
    : level >= 4
      ? MdSignalWifiStatusbar4Bar
      : level === 3
        ? MdSignalWifiStatusbar3Bar
        : level === 2
          ? MdSignalWifiStatusbar2Bar
          : MdSignalWifiStatusbar1Bar;

  return <Icon className="h-7 w-7" aria-hidden="true" />;
}

function ConnectivitySection({
  network,
}: {
  network: VehicleHealth['extended_telemetry']['network'] | undefined;
}) {
  const connected = network?.wifi_connected;
  const rssi = network?.wifi_rssi_dbm;
  const status = connected === true ? 'Connected' : connected === false ? 'Disconnected' : 'Unavailable';
  const strength = connected === true && rssi != null ? getWifiStrengthLabel(rssi) : 'Unavailable';

  return (
    <section aria-label="Connectivity">
      <div className="grid grid-cols-3 gap-1.5">
        <ConnectivityMetric
          icon={<WifiStrengthGlyph connected={connected} rssi={rssi} />}
          iconLabel={`Wi-Fi strength: ${strength}`}
          label="Wi-Fi signal"
          value={strength}
          detail={rssi == null ? 'No dBm reading' : `${rssi} dBm`}
        />
        <ConnectivityMetric
          icon={<Gauge className="h-4 w-4" />}
          label="Throughput"
          value={network?.wifi_link_speed_mbps == null ? 'Unavailable' : `${network.wifi_link_speed_mbps} Mbps`}
          detail={formatWifiRadioDetail(network)}
        />
        <ConnectivityMetric
          icon={<RiTaxiWifiLine className="h-4 w-4" />}
          label="Wi-Fi status"
          value={status}
          valueVariant={connected === true ? 'success' : connected === false ? 'warning' : 'default'}
          detail={
            connected === false && network?.cellular_access_technology
              ? `${network.cellular_access_technology} cellular`
              : undefined
          }
        />
      </div>
    </section>
  );
}

function ConnectivityMetric({
  icon,
  iconLabel,
  label,
  value,
  valueVariant,
  detail,
}: {
  icon: React.ReactNode;
  iconLabel?: string;
  label: string;
  value: string;
  valueVariant?: BadgeProps['variant'];
  detail?: string | undefined;
}) {
  return (
    <div className="min-w-0 rounded-lg border border-border bg-bg-elevated/45 p-1.5">
      <div className="flex h-8 w-8 items-center justify-center rounded-md border border-border bg-bg-elevated text-accent">
        {iconLabel ? <span role="img" aria-label={iconLabel}>{icon}</span> : icon}
      </div>
      <p className="mt-1.5 truncate text-[10px] font-semibold uppercase tracking-wider text-fg-tertiary">{label}</p>
      {valueVariant ? (
        <Badge variant={valueVariant} size="sm" className="mt-0.5 max-w-full truncate">
          {value}
        </Badge>
      ) : (
        <p className="mt-0.5 truncate font-mono text-[12px] text-fg">{value}</p>
      )}
      {detail ? <p className="mt-0.5 truncate text-[10px] text-fg-secondary">{detail}</p> : null}
    </div>
  );
}

function formatEfficiencyProvenance(referenceWhPerKm: number | null | undefined) {
  return referenceWhPerKm == null
    ? 'Rivian estimate. No reference efficiency is available.'
    : `Rivian estimate · ${formatEfficiencyFromWhPerKm(referenceWhPerKm)} reference`;
}

function formatAcquisitionTooltip(extended: VehicleHealth['extended_telemetry'] | undefined) {
  const parallax = extended?.parallax;
  const frame = parallax?.last_meaningful_frame_at
    ? formatAppDateTime(parallax.last_meaningful_frame_at)
    : parallax?.last_error ?? 'No meaningful frame observed';
  const reported = parallax?.last_vehicle_reported_at
    ? formatAppDateTime(parallax.last_vehicle_reported_at)
    : 'Not reported yet';
  const diagnostics = `${parallax?.reconnect_count ?? 0} reconnects · ${parallax?.resubscribe_count ?? 0} resubscribes · ${parallax?.decode_error_count ?? 0} decode · ${parallax?.empty_frame_count ?? 0} empty · ${parallax?.ambiguity_count ?? 0} ambiguous`;
  return (
    <div className="grid gap-1">
      <span className="font-medium text-fg">Meaningful frame</span>
      <span>{frame}</span>
      <span className="font-medium text-fg">Vehicle last reported</span>
      <span>{reported}</span>
      <span>{diagnostics}</span>
    </div>
  );
}

function formatAcquisitionStatusTooltip(extended: VehicleHealth['extended_telemetry'] | undefined) {
  return (
    <div className="grid gap-2 leading-4">
      <div className="grid gap-0.5">
        <span className="font-medium text-fg">Parallax acquisition</span>
        <span>This is Riviamigo&apos;s integrated Parallax acquisition WebSocket, separate from the canonical vehicle telemetry connection.</span>
      </div>
      <div className="grid gap-0.5 border-t border-border pt-2">
        <span className="font-medium text-fg">What the status means</span>
        <span>Connected means the socket handshake and subscription are active. Error means the latest token, socket, subscription, or heartbeat attempt failed and will be retried; it does not by itself indicate a vehicle fault.</span>
      </div>
      <div className="grid gap-0.5 border-t border-border pt-2">
        <span className="font-medium text-fg">Latest evidence</span>
        {formatAcquisitionTooltip(extended)}
      </div>
    </div>
  );
}

function HeroMetric({
  label,
  state,
  kind,
}: {
  label: string;
  state: HealthState;
  kind: 'collector' | 'battery' | 'thermal' | 'tires';
}) {
  const indicator = getHeroStateIcon(label, state);
  const leading = getHeroLeadingIcon(kind);

  return (
    <div
      className="flex w-full min-w-0 items-center justify-between gap-2 rounded-xl border border-border bg-bg-glass px-3 py-2.5"
      title={`${label}: ${state.label}`}
      aria-label={`${label}: ${state.label}`}
    >
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <span className="text-fg-tertiary">{leading}</span>
        <span className="truncate text-[13px] font-semibold uppercase tracking-wider text-fg-tertiary">
          {label}
        </span>
      </span>
      <span className="shrink-0 text-fg-tertiary">{indicator}</span>
    </div>
  );
}

function StatusPanel({
  icon,
  title,
  titleAccessory,
  value,
  detail,
  detailNode,
  variant,
  isLoading,
}: {
  icon: React.ReactNode;
  title: string;
  titleAccessory?: React.ReactNode;
  value: string;
  detail?: string;
  detailNode?: React.ReactNode;
  variant: BadgeVariant;
  isLoading: boolean;
}) {
  return (
    <Card>
      <div className="flex items-start gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-bg-elevated text-accent">
          {icon}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <p className="inline-flex items-center gap-1 text-xs font-semibold uppercase tracking-wider text-fg-tertiary">
              {title}
              {titleAccessory}
            </p>
            {isLoading ? (
              <Skeleton className="h-7 w-28" />
            ) : (
              <Badge variant={variant} className="max-w-full truncate">
                {value}
              </Badge>
            )}
          </div>
          <p className="mt-3 text-sm leading-5 text-fg-secondary">{detailNode ?? detail}</p>
        </div>
      </div>
    </Card>
  );
}

function HealthLine({
  icon,
  label,
  value,
  detail,
  labelAccessory,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  detail?: React.ReactNode;
  labelAccessory?: React.ReactNode;
}) {
  return (
    <div className="grid grid-cols-[2.125rem_minmax(0,1fr)] items-start gap-x-2">
      <div className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-lg border border-border bg-bg-elevated text-accent">
        {icon}
      </div>
      <div className="grid h-[34px] min-w-0 grid-rows-[14px_20px]">
        <p className="relative -top-px inline-flex items-start gap-1 text-[13px] font-semibold uppercase leading-[14px] tracking-wider text-fg-tertiary">
          {label}
          {labelAccessory}
        </p>
        <p className="self-end truncate font-mono text-[15px] leading-5 text-fg">{value}</p>
      </div>
      {detail ? <p className="col-start-2 mt-1 text-[11px] leading-3 text-fg-tertiary">{detail}</p> : null}
    </div>
  );
}

function TireGauge({
  label,
  value,
  targetPressurePsi,
  status,
  valid,
  availability,
}: {
  label: string;
  value: number | null;
  targetPressurePsi: number;
  status: string | null;
  valid: boolean | null;
  availability: StatusAvailabilitySummary | null;
}) {
  const state = getTireState(status, valid, availability);
  const displayValue =
    valid === false
      ? 'Invalid Sensor'
      : availability?.availability === 'never_seen' && value === null
        ? 'Unavailable'
        : formatTireLabel(value, status);
  const tone = getTireHealthTone({ psi: value, status, targetPsi: targetPressurePsi });
  const valueTone =
    valid === false || availability?.availability === 'never_seen'
      ? 'info'
      : tone === 'danger'
        ? 'danger'
        : tone === 'warning'
          ? 'warning'
          : tone === 'success'
            ? 'success'
            : 'neutral';
  const sensor = (
    <SensorChipSummary
      title={label}
      value={displayValue}
      icon="lucide:gauge"
      valueTone={valueTone}
      valueSize="lg"
    />
  );
  // The chip is a size container with no content width of its own, so the
  // tooltip's trigger has to stretch it across the column.
  return state.tooltip ? (
    <Tooltip content={state.tooltip} className="w-full min-w-0" triggerClassName="grid w-full min-w-0">
      {sensor}
    </Tooltip>
  ) : sensor;
}

function DiagnosticRow({
  icon,
  label,
  state,
}: {
  icon: React.ReactNode;
  label: string;
  state: DiagnosticState;
}) {
  const badge = (
    <Badge variant={state.variant} size="sm">
      {state.label}
    </Badge>
  );
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-bg-elevated/55 px-3 py-2">
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-fg-tertiary">{icon}</span>
          <span className="truncate text-sm text-fg-secondary">{label}</span>
        </div>
        {state.lastUpdatedLabel ? (
          <p className="mt-1 truncate text-[11px] text-fg-tertiary">{state.lastUpdatedLabel}</p>
        ) : null}
      </div>
      {state.tooltip ? <Tooltip content={state.tooltip}>{badge}</Tooltip> : badge}
    </div>
  );
}

function ClosureRow({
  field,
  label,
  value,
  motion,
  availability,
}: {
  field: HealthClosureField;
  label: string;
  value: boolean | null;
  motion: ClosureMotion | null;
  availability: StatusAvailabilitySummary | null;
}) {
  const isUnavailable = availability?.availability === 'never_seen' && value === null;
  const isGate = field.startsWith('closure_');
  const variant = isUnavailable
    ? 'info'
    : motion
      ? 'info'
      : value === false
        ? 'warning'
        : value === true
          ? 'success'
          : 'default';
  const badge = (
    <Badge variant={variant}>
      {isUnavailable
        ? 'Unavailable'
        : motion === 'opening'
          ? 'Opening…'
          : motion === 'closing'
            ? 'Closing…'
            : asOpenClosed(value)}
    </Badge>
  );
  const tooltip = buildAvailabilityTooltip(
    label,
    availability ?? {
      availability: 'never_seen',
      reasonCode: 'never_seen',
      lastSeenAt: null,
      latestEventAt: null,
      everSeen: false,
    }
  );
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-bg-elevated/55 px-3 py-2">
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <ClosureIcon field={field} isGate={isGate} isUnavailable={isUnavailable} />
          <span className="truncate text-sm text-fg-secondary">{label}</span>
        </div>
        {availability && formatAvailabilityLastUpdated(availability) ? (
          <p className="mt-1 truncate text-[11px] text-fg-tertiary">
            {formatAvailabilityLastUpdated(availability)}
          </p>
        ) : null}
      </div>
      {tooltip ? <Tooltip content={tooltip}>{badge}</Tooltip> : badge}
    </div>
  );
}

function HealthGridSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-3">
      {Array.from({ length: 4 }).map((_, index) => (
        <Skeleton key={index} className="h-24" />
      ))}
    </div>
  );
}

function CompactTelemetrySkeleton() {
  return (
    <div className="space-y-3">
      {Array.from({ length: 3 }).map((_, index) => (
        <Skeleton key={index} className="h-12" />
      ))}
    </div>
  );
}

function EmptyPanel({ text }: { text: string }) {
  return (
    <div className="rounded-xl border border-dashed border-border bg-bg-elevated/40 px-4 py-8 text-center text-sm text-fg-tertiary">
      {text}
    </div>
  );
}

function ClosureIcon({
  field,
  isGate,
  isUnavailable,
}: {
  field: HealthClosureField;
  isGate: boolean;
  isUnavailable: boolean;
}) {
  const className = 'h-4 w-4 shrink-0 text-fg-tertiary';
  const isRightDoor = !isGate && field.endsWith('_right_closed');
  const testId = `closure-icon-${field}`;

  return (
    <span
      className="inline-flex shrink-0"
      data-testid={testId}
      data-closure-kind={isGate ? 'gate' : 'door'}
      aria-hidden="true"
    >
      {isUnavailable ? (
        <CircleAlert className={className} />
      ) : !isGate ? (
        <TbCarDoor
          className={className}
          style={isRightDoor ? { transform: 'scaleX(-1)' } : undefined}
        />
      ) : field === 'closure_frunk_closed' ? (
        <FrunkIcon className={className} />
      ) : (
        <LiftgateIcon className={className} />
      )}
    </span>
  );
}

function summarizeTires(
  wheels: Array<ReturnType<typeof normalizeTireWheels>[number] & { availability: StatusAvailabilitySummary | null }>,
  targetPsi: number
): HealthState & { detail: string } {
  const health = summarizeTireHealth(wheels, targetPsi);

  if (health.hasInvalidSensor) return { label: 'Unavailable', detail: 'Invalid sensor', variant: 'info' };
  if (wheels.some((wheel) => wheel.availability?.availability === 'never_seen') && health.readings.length === 0) {
    return { label: 'Unavailable', detail: 'No readings yet', variant: 'info' };
  }
  if (health.tone === 'danger' || health.tone === 'warning')
    return { label: 'Check', detail: 'Attention needed', variant: health.tone };
  if (health.readings.length === 4) {
    const pressure = resolveDisplayUnit('psi');
    return {
      label: 'Normal',
      detail: `${Math.round(pressure.convert(Math.min(...health.readings)))}-${Math.round(pressure.convert(Math.max(...health.readings)))} ${pressure.unit}`,
      variant: 'success',
    };
  }
  if (health.readings.length > 0)
    return { label: 'Partial', detail: `${health.readings.length}/4 wheels`, variant: 'info' };
  return { label: 'Unavailable', detail: 'No readings yet', variant: 'info' };
}

type HealthClosureField =
  | 'closure_frunk_closed'
  | 'closure_liftgate_closed'
  | 'closure_tailgate_closed'
  | 'door_front_left_closed'
  | 'door_front_right_closed'
  | 'door_rear_left_closed'
  | 'door_rear_right_closed';

type HealthClosureRow = {
  field: HealthClosureField;
  label: string;
  value: boolean | null;
  availability: StatusAvailabilitySummary | null;
};

const HEALTH_CLOSURE_DEFINITIONS: Array<Pick<HealthClosureRow, 'field' | 'label'>> = [
  { field: 'closure_frunk_closed', label: 'Frunk' },
  { field: 'closure_liftgate_closed', label: 'Liftgate' },
  { field: 'closure_tailgate_closed', label: 'Tailgate' },
  { field: 'door_front_left_closed', label: 'Front left door' },
  { field: 'door_front_right_closed', label: 'Front right door' },
  { field: 'door_rear_left_closed', label: 'Rear left door' },
  { field: 'door_rear_right_closed', label: 'Rear right door' },
];

function getHealthClosureRows(
  model: string | null | undefined,
  values: Record<HealthClosureField, boolean | null>,
  status: import('@riviamigo/types').VehicleStatus | null | undefined
): HealthClosureRow[] {
  const gateCapability = resolveVehicleGateCapability(model);
  const knownModel = gateCapability !== null;
  const supportedGate: HealthClosureField | null =
    gateCapability === 'tailgate'
      ? 'closure_tailgate_closed'
      : gateCapability === 'liftgate'
        ? 'closure_liftgate_closed'
        : null;
  const definitions = HEALTH_CLOSURE_DEFINITIONS.filter(({ field }) => {
    if (field === 'closure_liftgate_closed' || field === 'closure_tailgate_closed') {
      if (knownModel) return field === supportedGate;
      return values[field] !== null || status?.field_availability?.[field]?.ever_seen === true;
    }
    if (!knownModel) {
      return values[field] !== null || status?.field_availability?.[field]?.ever_seen === true;
    }
    return true;
  });

  return definitions.map(({ field, label }) => ({
    field,
    label,
    value: values[field],
    availability: status ? summarizeStatusAvailability(status, [field]) : null,
  }));
}

function summarizeClosures(rows: HealthClosureRow[]) {
  const values = rows.map((row) => row.value);
  const open = values.filter((value) => value === false).length;
  if (open > 0) return { label: `${open} open`, variant: 'warning' as const };
  const known = values.filter((value) => value !== null).length;
  return known > 0
    ? { label: 'Secured', variant: 'success' as const }
    : { label: 'Unavailable', variant: 'info' as const };
}

function getCollectorState(value: string | null): HealthState {
  if (!value) return { label: 'Unknown', variant: 'default' };
  if (/connected|healthy|ok/i.test(value)) return { label: titleCase(value), variant: 'success' };
  if (/auth|error|failed/i.test(value)) return { label: titleCase(value), variant: 'danger' };
  return { label: titleCase(value), variant: 'warning' };
}

function getHealthState(value: string | null): HealthState {
  if (!value) return { label: 'Unknown', variant: 'default' };
  if (/normal|good|ok/i.test(value)) return { label: titleCase(value), variant: 'success' };
  if (/critical|fault|fail/i.test(value)) return { label: titleCase(value), variant: 'danger' };
  return { label: titleCase(value), variant: 'warning' };
}

function getThermalState(value: string | null, count: number): HealthState {
  if (value && /fault|fail|critical|error|overheat|warning/i.test(value))
    return { label: titleCase(value), variant: 'warning' };
  if (value && /^(off|none|inactive|normal|ok|good)$/i.test(value))
    return { label: 'Nominal', variant: 'success' };
  if (value && !/^none$/i.test(value)) return { label: titleCase(value), variant: 'warning' };
  if (count >= 0) return { label: 'Nominal', variant: 'success' };
  return { label: 'Nominal', variant: 'success' };
}

function getTireState(
  status: string | null,
  valid: boolean | null,
  availability: StatusAvailabilitySummary | null
): DiagnosticState {
  if (valid === false) {
    return {
      label: 'Invalid Sensor',
      variant: 'info',
      tooltip: buildAvailabilityTooltip('Tire pressure', {
        availability: availability?.availability ?? 'current',
        reasonCode: 'invalid_sensor',
        lastSeenAt: availability?.lastSeenAt ?? null,
        latestEventAt: availability?.latestEventAt ?? null,
        everSeen: availability?.everSeen ?? true,
      }),
      lastUpdatedLabel: formatAvailabilityLastUpdated(
        availability ?? {
          availability: 'current',
          reasonCode: 'invalid_sensor',
          lastSeenAt: null,
          latestEventAt: null,
          everSeen: true,
        }
      ),
    };
  }
  if (availability?.availability === 'never_seen' && !status) {
    return {
      label: 'Unavailable',
      variant: 'info',
      tooltip: buildAvailabilityTooltip('Tire pressure', availability),
    };
  }
  if (!status)
    return {
      label: 'No status',
      variant: 'default',
      lastUpdatedLabel: formatAvailabilityLastUpdated(availability ?? nullSummary()),
    };
  if (/normal|ok/i.test(status))
    return {
      label: titleCase(status),
      variant: 'success',
      lastUpdatedLabel: formatAvailabilityLastUpdated(availability ?? nullSummary()),
    };
  if (/critical|fault|puncture/i.test(status)) return { label: titleCase(status), variant: 'danger' };
  return {
    label: titleCase(status),
    variant: 'warning',
    lastUpdatedLabel: formatAvailabilityLastUpdated(availability ?? nullSummary()),
  };
}

function summarizeDiagnostics(status: import('@riviamigo/types').VehicleStatus | null | undefined) {
  const rows = [
    {
      label: 'Brake Fluid',
      icon: <Droplets className="h-4 w-4" />,
      state: asDiagnosticState(presentVehicleStatusDefinition('brake_fluid_warning', status)),
    },
    {
      label: 'Wiper Fluid',
      icon: <Droplets className="h-4 w-4" />,
      state: asDiagnosticState(presentVehicleStatusDefinition('wiper_fluid_warning', status)),
    },
    {
      label: 'Service Mode',
      icon: <Wrench className="h-4 w-4" />,
      state: asDiagnosticState(presentVehicleStatusDefinition('service_mode', status)),
    },
    {
      label: 'Alarm',
      icon: <Bell className="h-4 w-4" />,
      state: asDiagnosticState(presentVehicleStatusDefinition('alarm_status', status)),
    },
    {
      label: 'Gear Guard',
      icon: <Shield className="h-4 w-4" />,
      state: asDiagnosticState(presentVehicleStatusDefinition('gear_guard_locked', status)),
    },
    {
      label: 'Charge Port',
      icon: <Plug className="h-4 w-4" />,
      state: asDiagnosticState(presentVehicleStatusDefinition('charge_port_open', status)),
    },
    {
      label: 'Charger Derate',
      icon: <AlertTriangle className="h-4 w-4" />,
      state: asDiagnosticState(presentVehicleStatusDefinition('charger_derate_active', status)),
    },
    {
      label: 'Defrost',
      icon: <Snowflake className="h-4 w-4" />,
      state: asDiagnosticState(presentVehicleStatusDefinition('defrost_active', status)),
    },
    {
      label: 'Cabin Precondition',
      icon: <Activity className="h-4 w-4" />,
      state: asDiagnosticState(presentVehicleStatusDefinition('cabin_precon', status)),
    },
  ];

  const knownRows = rows.filter((row) => !row.state.isMissing);
  const all =
    knownRows.length > 0 ? knownRows.map((row) => row.state) : rows.map((row) => row.state);
  const overall: DiagnosticState =
    knownRows.length === 0
      ? { label: 'Unavailable', variant: 'info' }
      : all.some((state) => state.variant === 'danger')
        ? { label: 'Attention', variant: 'danger' }
        : all.some((state) => state.variant === 'warning')
          ? { label: 'Check', variant: 'warning' }
          : all.some((state) => state.variant === 'info')
            ? { label: 'Active', variant: 'info' }
            : all.some((state) => state.variant === 'success')
              ? { label: 'All clear', variant: 'success' }
              : { label: 'Unavailable', variant: 'info' };

  return { rows, overall };
}

function asDiagnosticState(
  presented: ReturnType<typeof presentVehicleStatusDefinition>
): DiagnosticState {
  return {
    label: presented.renderUnavailableChip ? 'Unavailable' : presented.label,
    variant: asBadgeVariant(presented.renderUnavailableChip ? 'info' : presented.variant),
    isMissing: presented.renderUnavailableChip,
    tooltip: presented.tooltip,
    lastUpdatedLabel: presented.lastUpdatedLabel,
  };
}

function asBadgeVariant(tone: StatusTone): BadgeVariant {
  if (tone === 'danger') return 'danger';
  if (tone === 'warning') return 'warning';
  if (tone === 'success') return 'success';
  if (tone === 'info') return 'info';
  return 'default';
}

function nullSummary(): StatusAvailabilitySummary {
  return {
    availability: 'never_seen',
    reasonCode: 'never_seen',
    lastSeenAt: null,
    latestEventAt: null,
    everSeen: false,
  };
}

function getFreshness(ts: string | null) {
  if (!ts) return { label: 'No events', variant: 'default' as const };
  const ageMs = Date.now() - new Date(ts).getTime();
  if (!Number.isFinite(ageMs)) return { label: 'Unknown', variant: 'default' as const };
  if (ageMs < 15 * 60 * 1000) return { label: 'Live', variant: 'success' as const };
  if (ageMs < 2 * 60 * 60 * 1000) return { label: 'Recent', variant: 'info' as const };
  if (ageMs < 24 * 60 * 60 * 1000) return { label: 'Stale', variant: 'warning' as const };
  return { label: 'Old', variant: 'danger' as const };
}

function formatDateTime(value?: string | null) {
  if (!value) return 'Unknown';
  return formatAppDateTime(value, { second: '2-digit', timeZoneName: 'short' });
}

function asOpenClosed(value: boolean | null) {
  if (value === null) return 'Unknown';
  return value ? 'Closed' : 'Open';
}

function titleCase(value: string) {
  return value.replace(/[_-]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function sanitizeUpdateVersion(version: string | null, currentVersion: string) {
  if (!version) return null;
  const normalized = version.trim();
  if (!normalized) return null;
  if (/^0+(\.0+)*$/.test(normalized)) return null;
  if (normalized === currentVersion) return null;
  return normalized;
}

function dedupeSoftwareHistory(entries: import('@riviamigo/types').VehicleHealthSoftwareEntry[]) {
  const sorted = entries
    .slice()
    .sort((a, b) => new Date(b.installed_at).getTime() - new Date(a.installed_at).getTime());
  if (sorted.length <= 1) return sorted;
  const deduped: typeof sorted = [];
  for (const entry of sorted) {
    const last = deduped[deduped.length - 1];
    if (!last || last.version !== entry.version) {
      deduped.push(entry);
      continue;
    }
    deduped[deduped.length - 1] = {
      ...last,
      installed_at:
        new Date(entry.installed_at).getTime() < new Date(last.installed_at).getTime()
          ? entry.installed_at
          : last.installed_at,
      observed_until:
        last.observed_until === null || entry.observed_until === null
          ? null
          : new Date(last.observed_until).getTime() > new Date(entry.observed_until).getTime()
            ? last.observed_until
            : entry.observed_until,
    };
  }
  return deduped;
}

function getHeroStateIcon(label: string, state: HealthState) {
  const lower = label.toLowerCase();
  if (lower.includes('collector')) {
    if (state.variant === 'success') return <Cable className="h-5 w-5 text-status-positive" />;
    if (state.variant === 'danger') return <Link2Off className="h-5 w-5 text-status-critical" />;
    return <Radio className="h-5 w-5" />;
  }
  if (lower.includes('12v')) {
    if (state.variant === 'success')
      return <CheckCircle2 className="h-5 w-5 text-status-positive" />;
    if (state.variant === 'danger' || state.variant === 'warning')
      return <BatteryWarning className="h-5 w-5 text-status-warning" />;
    return <BatteryWarning className="h-5 w-5" />;
  }
  if (lower.includes('thermal')) {
    if (state.variant === 'success')
      return <CheckCircle2 className="h-5 w-5 text-status-positive" />;
    if (state.variant === 'danger' || state.variant === 'warning')
      return <TriangleAlert className="h-5 w-5 text-status-warning" />;
    return <Gauge className="h-5 w-5" />;
  }
  if (lower.includes('tires')) {
    if (state.variant === 'success')
      return <CheckCircle2 className="h-5 w-5 text-status-positive" />;
    if (state.variant === 'danger' || state.variant === 'warning')
      return <TriangleAlert className="h-5 w-5 text-status-warning" />;
    return <CheckCircle2 className="h-5 w-5" />;
  }
  return iconFallback(state);
}

function iconFallback(state: HealthState) {
  if (state.variant === 'success') return <CheckCircle2 className="h-5 w-5" />;
  if (state.variant === 'danger' || state.variant === 'warning')
    return <TriangleAlert className="h-5 w-5" />;
  return <CircleAlert className="h-5 w-5" />;
}

function getHeroLeadingIcon(kind: 'collector' | 'battery' | 'thermal' | 'tires') {
  if (kind === 'collector') return <Radio className="h-5 w-5" />;
  if (kind === 'battery') return <BatteryWarning className="h-5 w-5" />;
  if (kind === 'thermal') return <Gauge className="h-5 w-5" />;
  return <LockKeyhole className="h-5 w-5" />;
}
