import React, { useEffect, useState } from 'react';
import { formatAppDateTime } from '@riviamigo/ui/lib/dateTime';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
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
  BatteryWarning,
  Cable,
  CircleAlert,
  Cpu,
  Gauge,
  HeartPulse,
  Radio,
  Snowflake,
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
  InfoMark,
  InfoPopup,
  InfoPopupTrigger,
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
  cn,
  formatDistanceKm,
  formatMassKg,
  formatMiles,
  getUnitPreferences,
} from '@riviamigo/ui/lib/utils';
import { resolveDisplayUnit } from '@riviamigo/ui/lib/unitConversion';
import { useUnitPreferencesVersion } from '@riviamigo/ui/lib/useUnitPreferencesVersion';
import {
  buildAvailabilityTooltip,
  formatAvailabilityLastUpdated,
  summarizeStatusAvailability,
  type StatusAvailabilitySummary,
} from '@riviamigo/ui/lib/vehicleStatus';
import { AppLayout } from '../../components/layout/AppLayout';
import { NoVehicleState } from '../../components/layout/NoVehicleState';
import { diagnosticInfo, summarizeDiagnostics, type DiagnosticRowSummary, type DiagnosticState } from './healthDiagnostics';
import { ConnectivityMetric, EfficiencyEstimateLine, HealthLine } from './HealthLines';
import { HealthInfoCard, type HealthInfo } from './HealthInfoCard';
import { readThermal, readTwelveVolt, SOFTWARE_MEANING } from './healthSignalGuide';
import { SoftwareCard } from './SoftwareCard';
import { buildSoftwareSummary, softwareActions, softwareFacts } from './softwareSummary';
import { ReasonBadge, TireTargetNote } from './HealthReasonParts';
import { HealthStatusTile } from './HealthStatusTile';
import {
  explainCollectorTile,
  explainThermalTile,
  explainTires,
  explainTwelveVoltTile,
  formatAge,
  formatUpdated,
  HEALTH_TILE_TARGETS,
  type HealthTileExplanation,
  titleCase,
} from './healthTileReasons';

type BadgeVariant = NonNullable<BadgeProps['variant']>;
type HealthState = { label: string; variant: BadgeVariant };

// Cards the status tiles lead to: reachable by script, no outline for a pointer user,
// and clear of the mobile menu button when scrolled into view.
/** Decimals for psi on the Tire Pressure card; the sensor's step is about 0.36 psi. */
const TIRE_CARD_PSI_DIGITS = 1;
const TILE_TARGET_CLASS = 'scroll-mt-16 outline-none focus-visible:ring-2 focus-visible:ring-accent lg:scroll-mt-4';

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
  const navigate = useNavigate();
  // Owners and managers can change the target; the button opens that vehicle's editor in Settings.
  const canEditVehicle = activeVehicle?.membership_role === 'owner' || activeVehicle?.membership_role === 'manager';
  const openTireTargetSettings = activeVehicle && canEditVehicle
    ? () => void navigate({ to: '/settings', search: { edit: activeVehicle.id } })
    : undefined;
  const { data, isLoading } = useVehicleHealth(effectiveVehicleId);
  const { data: status } = useCurrentVehicleStatus(effectiveVehicleId);
  const { data: images } = useQuery({
    queryKey: queryKeys.vehicle.images(effectiveVehicleId),
    queryFn: () => api.vehicleImages(effectiveVehicleId!),
    enabled: authReady && Boolean(effectiveVehicleId) && !!accessToken,
  });

  const diagnostics = summarizeDiagnostics(status, data?.vehicle?.model ?? activeVehicle?.model);
  const extended = data?.extended_telemetry;
  const showEstimates = !isLoading && Boolean(extended?.efficiency || extended?.mass || extended?.cold_weather);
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
  // Before the page's data arrives, nothing is known about why a value is missing.
  const loadProblem = data ? null : isLoading ? 'Still loading.' : "Vehicle health hasn't loaded.";
  const lastEventAt = data?.runtime?.last_event_at ?? data?.latest?.ts ?? null;
  const freshness = getFreshness(lastEventAt);
  const freshnessReasons = explainFreshness(freshness, lastEventAt, loadProblem);
  const collector = getCollectorState(data?.runtime?.worker_health ?? null);
  const twelveVolt = readTwelveVolt(data?.latest?.twelve_volt_health);
  const thermal = readThermal(data?.latest?.hv_thermal_event);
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
  const explainTiresAt = (psiDigits: number) =>
    explainTires(
      tireWheels,
      targetTirePressurePsi,
      tireSummary.label,
      tireSummary.variant === 'success',
      data?.tires?.ts ?? null,
      psiDigits
    );
  // The card is for a closer look, so it shows which tire is lowest; the tile is a glance.
  const tireExplanation = explainTiresAt(TIRE_CARD_PSI_DIGITS);
  const tileExplanations = whileLoading(loadProblem, {
    collector: explainCollectorTile(collector, data?.runtime, freshness),
    battery: explainTwelveVoltTile(twelveVolt, data?.latest?.twelve_volt_health, data?.latest?.ts),
    thermal: explainThermalTile(
      thermal,
      data?.latest?.hv_thermal_event,
      data?.thermal_events_30d ?? 0,
      data?.latest?.ts
    ),
    tires: explainTiresAt(0),
  });
  const software = buildSoftwareSummary(data);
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
                    <HealthStatusTile label="Collector" kind="collector" state={collector} explanation={tileExplanations.collector} />
                    <HealthStatusTile label="12V" kind="battery" state={twelveVolt} explanation={tileExplanations.battery} />
                    <HealthStatusTile label="Thermal" kind="thermal" state={thermal} explanation={tileExplanations.thermal} />
                    <HealthStatusTile label="Tires" kind="tires" state={tireSummary} explanation={tileExplanations.tires} />
                  </div>
                </div>
              </Card>

              <div
                className={`grid min-w-0 gap-2 xl:h-full ${
                  showEstimates ? 'xl:grid-rows-[auto_auto_minmax(0,1fr)]' : 'xl:grid-rows-[auto_minmax(0,1fr)]'
                }`}
              >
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
                      <ConnectivitySection network={extended?.network} />
                    )}
                  </CardContent>
                </Card>

                {showEstimates ? (
                  <Card data-testid="vehicle-rivian-estimates" padding="none" className="px-3 py-2">
                    <CardHeader className="mb-0.5 flex-wrap items-start gap-1">
                      <div className="min-w-0">
                        <CardTitle>Rivian estimates</CardTitle>
                      </div>
                    </CardHeader>
                    <CardContent>
                      <div className="grid gap-2">
                        <div className="grid gap-1.5 sm:grid-cols-2">
                          <EfficiencyEstimateLine efficiency={extended?.efficiency} />
                          <HealthLine
                            icon={<GiWeight className="h-4 w-4" />}
                            label="Vehicle mass"
                            value={formatMassKg(extended?.mass?.estimated_mass_kg)}
                            info={{
                              meaning: "Rivian's own estimate of what the vehicle weighs.",
                              reasons: extended?.mass?.estimated_mass_kg == null ? ["Rivian hasn't sent a mass estimate yet."] : [],
                            }}
                          />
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
                    </CardContent>
                  </Card>
                ) : null}

                <Card
                  id={HEALTH_TILE_TARGETS.collector.id}
                  tabIndex={-1}
                  padding="none"
                  className={`flex flex-col px-3 py-2 xl:h-full ${TILE_TARGET_CLASS}`}
                >
                  <CardHeader className="mb-0.5">
                    <CardTitle>Signal Freshness</CardTitle>
                    <ReasonBadge
                      title="Signal Freshness"
                      label={freshness.label}
                      variant={freshness.variant}
                      reasons={freshnessReasons}
                      dot
                    />
                  </CardHeader>
                  <CardContent className="flex flex-col gap-1.5 xl:flex-1 xl:justify-between xl:gap-0">
                    <HealthLine
                      icon={<Radio className="h-4 w-4" />}
                      label="Last vehicle event"
                      value={formatDateTime(lastEventAt)}
                      info={freshnessReasons.length > 0 ? {
                        reasons: freshnessReasons,
                        notes: lastEventAt ? ['A parked vehicle that is asleep sends little. Data resumes when it wakes or is driven.'] : [],
                      } : null}
                    />
                    <HealthLine
                      icon={<Activity className="h-4 w-4" />}
                      label="API snapshot"
                      value={formatDateTime(data?.generated_at)}
                      info={{
                        meaning: 'When this page was last put together, from the latest stored telemetry and software periods.',
                        reasons: loadProblem ? [loadProblem] : [],
                      }}
                    />
                    <HealthLine
                      icon={<Cable className="h-4 w-4" />}
                      label="Acquisition"
                      value={formatAcquisitionState(extended)}
                      info={acquisitionInfo(extended, loadProblem)}
                    />
                  </CardContent>
                </Card>
              </div>
            </section>

            <section className="grid gap-3 xl:grid-cols-3">
              <StatusPanel
                icon={<BatteryWarning className="h-4 w-4" />}
                id={HEALTH_TILE_TARGETS.battery.id}
                title="12V Battery"
                value={twelveVolt.label}
                variant={twelveVolt.variant}
                isLoading={isLoading}
                info={{
                  title: '12V battery',
                  icon: <BatteryWarning />,
                  state: twelveVolt,
                  ...explanationInfo(tileExplanations.battery),
                }}
              />
              <StatusPanel
                icon={<Gauge className="h-4 w-4" />}
                id={HEALTH_TILE_TARGETS.thermal.id}
                title="HV Thermal Activity"
                value={thermal.label}
                variant={thermal.variant}
                isLoading={isLoading}
                info={{
                  title: 'High-voltage battery thermal',
                  icon: <Gauge />,
                  state: thermal,
                  ...explanationInfo(tileExplanations.thermal),
                }}
              />
              <StatusPanel
                icon={<Cpu className="h-4 w-4" />}
                title="Software"
                value={software.currentVersion}
                extra={
                  software.state.label !== 'Up to date' ? (
                    <Badge variant={software.state.variant} size="sm" className="shrink-0">
                      {software.state.label === 'Update available' && software.update
                        ? `${software.update.label} available`
                        : software.state.label}
                    </Badge>
                  ) : null
                }
                link={data?.ota_release_notes_url ? { href: data.ota_release_notes_url, label: 'Release notes' } : null}
                variant={software.update ? 'info' : 'success'}
                isLoading={isLoading}
                info={{
                  title: 'Software',
                  icon: <Cpu />,
                  state: software.state,
                  meaning: SOFTWARE_MEANING,
                  facts: softwareFacts(software),
                  progress: software.progress
                    ? { label: software.progress.kind === 'download' ? 'Downloading' : 'Installing', percent: software.progress.percent }
                    : null,
                  reasons: software.blockers ? [software.blockers] : [],
                  actions: softwareActions(software),
                  updated: formatUpdated(latestOtaAt(data)),
                }}
              />
            </section>

            <Card>
              <CardHeader>
                <CardTitle>Diagnostics</CardTitle>
                <ReasonBadge
                  title="Diagnostics"
                  label={diagnostics.overall.label}
                  variant={diagnostics.overall.variant}
                  reasons={
                    diagnostics.overall.label !== 'Unavailable'
                      ? diagnostics.overall.causes
                      : [status ? 'None of these readings has been stored yet.' : "The vehicle's status hasn't loaded."]
                  }
                  dot
                />
              </CardHeader>
              <CardContent>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {diagnostics.rows.map((row) => (
                    <DiagnosticRow key={row.label} row={row} />
                  ))}
                </div>
              </CardContent>
            </Card>

            <section className="grid gap-4 xl:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]">
              <Card id={HEALTH_TILE_TARGETS.tires.id} tabIndex={-1} className={TILE_TARGET_CLASS}>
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
                  <ReasonBadge
                    title="Tire Pressure"
                    label={tireSummary.label}
                    variant={tireSummary.variant}
                    reasons={loadProblem && !status ? [loadProblem] : tireExplanation.reasons}
                  />
                </CardHeader>
                <CardContent>
                  {isLoading ? (
                    <HealthGridSkeleton />
                  ) : !data?.tires ? (
                    <EmptyPanel text="No tire telemetry found yet." />
                  ) : (
                    <>
                    <TireTargetNote explanation={tireExplanation} onChangeTarget={openTireTargetSettings} />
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
                    </>
                  )}
                </CardContent>
              </Card>

              {/* Beside the taller Tire Pressure card, the rows share the extra height
                  evenly instead of leaving a gap under them. */}
              <Card className="flex flex-col">
                <CardHeader>
                  <CardTitle>Doors &amp; Gates</CardTitle>
                  <ReasonBadge
                    title="Doors &amp; Gates"
                    label={closures.label}
                    variant={closures.variant}
                    reasons={closures.label === 'Unavailable'
                      ? [loadProblem && !status ? loadProblem : 'No door or gate reading has been stored yet.']
                      : []}
                    dot
                  />
                </CardHeader>
                <CardContent className="flex flex-1 flex-col">
                  {isLoading ? (
                    <HealthGridSkeleton />
                  ) : !data?.closures ? (
                    <EmptyPanel text="No door and gate telemetry found yet." />
                  ) : (
                    <div data-testid="closure-grid" className="grid flex-1 auto-rows-fr gap-2 sm:grid-cols-2">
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

            <SoftwareCard summary={software} releaseNotesUrl={data?.ota_release_notes_url} isLoading={isLoading} />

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
          info={strength === 'Unavailable' ? { reasons: [
            connected === false ? 'The vehicle is not connected to Wi-Fi.' : !network ? "Rivian hasn't sent a network report yet." : "Rivian's latest network report has no Wi-Fi signal reading.",
          ] } : null}
        />
        <ConnectivityMetric
          icon={<Gauge className="h-4 w-4" />}
          label="Throughput"
          value={network?.wifi_link_speed_mbps == null ? 'Unavailable' : `${network.wifi_link_speed_mbps} Mbps`}
          detail={formatWifiRadioDetail(network)}
          info={network?.wifi_link_speed_mbps == null ? { reasons: [
            connected === false ? 'The vehicle is not connected to Wi-Fi.' : !network ? "Rivian hasn't sent a network report yet." : "Rivian's latest network report has no Wi-Fi speed.",
          ] } : null}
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
          info={connected == null ? { reasons: [
            network ? "Rivian's latest network report doesn't say whether Wi-Fi is connected." : "Rivian hasn't sent a network report yet.",
          ] } : null}
        />
      </div>
    </section>
  );
}

function acquisitionInfo(
  extended: VehicleHealth['extended_telemetry'] | undefined,
  loadProblem: string | null,
): Omit<HealthInfo, 'title' | 'icon' | 'value'> {
  const parallax = extended?.parallax;
  return {
    meaning:
      "Riviamigo's Parallax acquisition WebSocket, separate from the canonical vehicle telemetry connection.",
    facts: loadProblem ? [] : [
      {
        label: 'Meaningful frame',
        value: parallax?.last_meaningful_frame_at ? formatAppDateTime(parallax.last_meaningful_frame_at) : 'None yet',
      },
      {
        label: 'Vehicle last reported',
        value: parallax?.last_vehicle_reported_at ? formatAppDateTime(parallax.last_vehicle_reported_at) : 'Not yet',
      },
    ],
    reasons: loadProblem
      ? [loadProblem]
      : !parallax?.last_meaningful_frame_at && parallax?.last_error
        ? [parallax.last_error]
        : [],
    notes: [
      'Connected means the socket handshake and subscription are active.',
      'Error means the latest token, socket, subscription, or heartbeat attempt failed and will be retried; it does not by itself indicate a vehicle fault.',
    ],
    caveat: loadProblem
      ? null
      : `${parallax?.reconnect_count ?? 0} reconnects · ${parallax?.resubscribe_count ?? 0} resubscribes · ${parallax?.decode_error_count ?? 0} decode · ${parallax?.empty_frame_count ?? 0} empty · ${parallax?.ambiguity_count ?? 0} ambiguous`,
  };
}

/** Why the last vehicle event is missing or old; empty while events are arriving. */
function explainFreshness(freshness: HealthState, at: string | null, loadProblem: string | null): string[] {
  if (loadProblem) return [loadProblem];
  if (!at) return ['No vehicle event has been stored yet.'];
  if (freshness.variant !== 'warning' && freshness.variant !== 'danger') return [];
  return [`The last vehicle event was ${formatAge(at) ?? 'some time ago'}.`];
}

/** Until the page's data arrives, a tile says that instead of explaining readings it doesn't have. */
function whileLoading<T extends Record<string, HealthTileExplanation>>(problem: string | null, explanations: T): T {
  if (!problem) return explanations;
  return Object.fromEntries(
    Object.entries(explanations).map(([key, explanation]) => [
      key,
      { ...explanation, facts: [], reasons: [problem], actions: [], notes: [], updatedAt: null },
    ]),
  ) as unknown as T;
}

/** The explanation fields a status panel's info card shares with its tile. */
function explanationInfo(explanation: HealthTileExplanation) {
  return {
    meaning: explanation.meaning,
    facts: explanation.facts,
    reasons: explanation.reasons,
    actions: explanation.actions,
    notes: explanation.notes,
    updated: formatUpdated(explanation.updatedAt),
  };
}

/**
 * A thin status row: icon, title, "i", and the state badge. Hovering
 * anywhere on it opens the rich explanation; the detail lives there, not under the row.
 */
function StatusPanel({
  id,
  icon,
  title,
  value,
  variant,
  isLoading,
  info,
  extra,
  link,
}: {
  id?: string;
  icon: React.ReactNode;
  title: string;
  value: string;
  variant: BadgeVariant;
  isLoading: boolean;
  info: HealthInfo;
  extra?: React.ReactNode;
  link?: { href: string; label: string } | null;
}) {
  return (
    <InfoPopup label={title} content={<HealthInfoCard info={info} />} className="grid min-w-0">
      <Card id={id} tabIndex={id ? -1 : undefined} className={cn('!p-3 sm:!p-4', id ? TILE_TARGET_CLASS : undefined)}>
        <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-bg-elevated text-accent">
            {icon}
          </div>
          {/* The title keeps its width; when space runs out the badge wraps below it. */}
          <div className="flex flex-none items-center gap-1.5">
            <p className="whitespace-nowrap text-xs font-semibold uppercase tracking-wider text-fg-tertiary">{title}</p>
            <InfoMark />
          </div>
          <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-2">
            {link ? (
              <a
                className="text-xs text-accent underline-offset-2 hover:underline"
                href={link.href}
                target="_blank"
                rel="noreferrer"
              >
                {link.label}
              </a>
            ) : null}
            {extra}
            {isLoading ? <Skeleton className="h-6 w-20" /> : <Badge variant={variant}>{value}</Badge>}
          </div>
        </div>
      </Card>
    </InfoPopup>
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
        : formatTireLabel(value, status, TIRE_CARD_PSI_DIGITS);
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
  const missing = displayValue === '-' || displayValue === 'Unavailable' || valid === false;
  const reason = state.tooltip
    ?? (availability ? buildAvailabilityTooltip(`${label} tire pressure`, availability) : null)
    ?? (missing ? 'The latest tire report has no pressure for this tire.' : null);
  return (
    <SensorChipSummary
      title={label}
      value={displayValue}
      icon="lucide:gauge"
      valueTone={valueTone}
      valueSize="lg"
      info={reason ? { value: displayValue, reasons: [reason], updated: state.lastUpdatedLabel } : null}
    />
  );
}

function DiagnosticRow({ row }: { row: DiagnosticRowSummary }) {
  const { icon, label, state } = row;
  return (
    <InfoPopup label={label} content={<HealthInfoCard info={diagnosticInfo(row)} />} className="grid min-w-0">
      <InfoPopupTrigger
        aria-label={`${label}: ${state.label}`}
        data-testid={`diagnostic-row-${row.key}`}
        className="flex min-h-11 w-full min-w-0 items-center justify-between gap-3 rounded-lg border border-border bg-bg-elevated/55 px-3 py-2 text-left transition-colors hover:border-border-strong hover:bg-bg-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <span className="min-w-0">
          <span className="flex min-w-0 items-center gap-2">
            <span className="text-fg-tertiary">{icon}</span>
            <span className="min-w-0 text-sm leading-snug text-fg-secondary">{label}</span>
            <InfoMark decorative />
          </span>
          {state.lastUpdatedLabel ? (
            <span className="mt-1 block truncate text-[11px] text-fg-tertiary">{state.lastUpdatedLabel}</span>
          ) : null}
        </span>
        <Badge variant={state.variant} size="sm" className={state.notApplicable ? 'shrink-0 opacity-70' : 'shrink-0'}>
          {state.label}
        </Badge>
      </InfoPopupTrigger>
    </InfoPopup>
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
  const stateLabel = isUnavailable
    ? 'Unavailable'
    : motion === 'opening'
      ? 'Opening…'
      : motion === 'closing'
        ? 'Closing…'
        : asOpenClosed(value);
  const updated = availability ? formatAvailabilityLastUpdated(availability) : null;
  const reason = availability
    ? buildAvailabilityTooltip(label, availability) ?? (value === null ? `The latest vehicle status has no value for ${label}.` : null)
    : `${label} is ${value === null ? 'unavailable' : 'from the last stored reading'} because the vehicle's status hasn't loaded.`;
  return (
    <InfoPopup
      label={label}
      content={reason ? (
        <HealthInfoCard
          info={{
            title: label,
            icon: <ClosureIcon field={field} isGate={isGate} isUnavailable={isUnavailable} />,
            state: { label: stateLabel, variant },
            reasons: [reason],
            updated,
          }}
        />
      ) : null}
      className="flex items-center justify-between gap-3 rounded-lg border border-border bg-bg-elevated/55 px-3 py-2"
    >
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <ClosureIcon field={field} isGate={isGate} isUnavailable={isUnavailable} />
          <span className="truncate text-sm text-fg-secondary">{label}</span>
          <InfoMark />
        </div>
        {updated ? <p className="mt-1 truncate text-[11px] text-fg-tertiary">{updated}</p> : null}
      </div>
      <Badge variant={variant}>{stateLabel}</Badge>
    </InfoPopup>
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

/** The newer of the two OTA readings' times: the vehicle state, or the Parallax OTA frame. */
function latestOtaAt(data: VehicleHealth | undefined) {
  const candidates = [data?.latest?.ts, data?.extended_telemetry?.ota?.source_at].filter(
    (value): value is string => Boolean(value) && Number.isFinite(new Date(value!).getTime())
  );
  if (candidates.length === 0) return null;
  return candidates.reduce((newest, value) => (new Date(value).getTime() > new Date(newest).getTime() ? value : newest));
}
