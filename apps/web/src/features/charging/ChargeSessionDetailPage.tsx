import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { useChargeSession, useResolvedVehicleSelection, useSavedPlaces, useUpdateChargeSession, useVehicles } from '@riviamigo/hooks';
import type { ChargeSessionUpdate, Place } from '@riviamigo/types';
import {
  PageLayout, Card, CardContent, CardHeader, CardTitle, Button, Input, SegmentedControl, SelectPicker,
} from '@riviamigo/ui/primitives';
import { ChargeSessionCurveDetail, SensorChipSummary } from '@riviamigo/dashboards';
import { AppLayout } from '../../components/layout/AppLayout';
import { ChargeEnergyBreakdownCard, ChargeSessionEnergyChip, PENDING_REASON } from './ChargeSessionEnergy';
import { NoVehicleState } from '../../components/layout/NoVehicleState';
import { formatDuration, formatCurrency, formatMph, formatPercent, MPH_TO_KMH } from '@riviamigo/ui/lib/utils';
import { splitSessionFee } from '@riviamigo/ui/lib/chargeCost';
import { useUnitPreferencesVersion } from '@riviamigo/ui/lib/useUnitPreferencesVersion';
import { formatAppDate, formatAppTime } from '@riviamigo/ui/lib/dateTime';
import { parseISO } from 'date-fns';
import { ArrowLeft, ArrowRight, Edit2, Info, MapPin, RotateCcw, Save } from 'lucide-react';

export function ChargeSessionContent() {
  return <ChargeSessionContentInner />;
}

const SOURCE_DETAILS_ID = 'charge-session-source-details';

function ChargeSessionContentInner() {
  // Formatters read unit preferences at render time; re-render on any change.
  useUnitPreferencesVersion();
  const { effectiveVehicleId, authReady, vehicleSelectionReady } = useResolvedVehicleSelection();
  const navigate = useNavigate();
  const { sessionId } = useParams({ from: '/charging/$sessionId' });

  const { data: session } = useChargeSession(sessionId, effectiveVehicleId);
  const {
    data: places = [],
    isLoading: placesLoading,
    isFetching: placesFetching,
    isError: placesError,
  } = useSavedPlaces();
  const updateSession = useUpdateChargeSession(effectiveVehicleId);
  const { data: vehicles = [] } = useVehicles();
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [isEditingCorrections, setIsEditingCorrections] = useState(false);
  const [showSourceDetails, setShowSourceDetails] = useState(false);
  const hasVehicle = !!effectiveVehicleId;
  const isPlacesLoading = placesLoading || placesFetching;

  const title = session
    ? (() => {
      const start = parseISO(session.started_at);
      const dateStr = formatAppDate(start, { month: 'long', day: 'numeric', year: 'numeric' });
      const startTime = formatAppTime(start);
      const endTime = session.ended_at ? formatAppTime(parseISO(session.ended_at)) : null;
      return endTime ? `${dateStr} - ${startTime} - ${endTime}` : `${dateStr} - ${startTime}`;
    })()
    : 'Charge Session';

  const locationLabel = session?.location_name ?? formatCoordinates(session?.location_lat, session?.location_lng);
  const locationSubtitle = locationLabel ? (
    <span className="flex max-w-full min-w-0 items-start gap-1.5 text-sm text-fg">
      <MapPin className="h-3.5 w-3.5 text-accent" />
      <span className="min-w-0 break-words whitespace-normal" title={locationLabel}>{locationLabel}</span>
    </span>
  ) : null;
  const membershipRole = vehicles.find((vehicle) => vehicle.id === effectiveVehicleId)?.membership_role ?? 'viewer';
  const canManageSession = membershipRole === 'owner' || membershipRole === 'manager';
  const isActiveSession = session?.ended_at == null;
  const feeSplit = session ? splitSessionFee(session) : null;
  const liveDuration = session?.live_time_elapsed_seconds != null
    ? session.live_time_elapsed_seconds / 60
    : null;
  const liveSoc = session?.live_soc_pct ?? null;
  const livePower = session?.live_power_kw ?? null;
  const liveRate = session?.live_charge_rate_kph ?? null;
  const liveState = session?.live_charger_state ?? session?.live_charger_status ?? null;
  const displayedDuration = liveDuration ?? session?.duration_min ?? null;
  const socChange = session?.soc_start != null && (liveSoc != null || session.soc_end != null)
    ? <SocChange start={session.soc_start} end={liveSoc ?? session.soc_end!} />
    : null;

  const backButton = (
    <button
      type="button"
      aria-label="Back to charging"
      className="inline-flex h-[2.125rem] w-[2.125rem] shrink-0 items-center justify-center rounded-lg border border-accent bg-bg-surface text-accent transition-colors hover:bg-accent/10 focus:outline-none focus:ring-1 focus:ring-accent"
      onClick={() => navigate({ to: '/charging' })}
    >
      <ArrowLeft className="h-6 w-6" />
    </button>
  );

  return (
    <AppLayout activeKey="charging" helpPageId="charging.session">
      <PageLayout
        title={title}
        subtitle={locationSubtitle}
        titleAction={backButton}
        titleActionPosition="left"
        titleActionAfter={canManageSession ? (
          <button
            type="button"
            className="inline-flex h-11 w-11 items-center justify-center rounded-md text-fg-tertiary/80 transition-colors hover:bg-bg-elevated hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-bg-page"
            title={isEditingCorrections ? 'Close correction editor' : 'Edit charging session'}
            aria-label={isEditingCorrections ? 'Close correction editor' : 'Edit charging session'}
            aria-expanded={isEditingCorrections}
            onClick={() => setIsEditingCorrections((editing) => !editing)}
          >
            <Edit2 className="h-5 w-5" />
          </button>
        ) : undefined}
        actions={session ? (
          <button
            type="button"
            aria-label={showSourceDetails ? 'Hide session source details' : 'Show session source details'}
            title={showSourceDetails ? 'Hide session source details' : 'Show session source details'}
            aria-expanded={showSourceDetails}
            aria-controls={SOURCE_DETAILS_ID}
            className="inline-flex h-[2.125rem] w-[2.125rem] shrink-0 items-center justify-center rounded-lg border border-accent bg-bg-surface text-accent transition-colors hover:bg-accent/10 focus:outline-none focus:ring-1 focus:ring-accent"
            onClick={() => setShowSourceDetails((visible) => !visible)}
          >
            <Info className="h-5 w-5" />
          </button>
        ) : undefined}
      >
        {!authReady || !vehicleSelectionReady ? (
          <div className="p-4 text-xs text-fg-tertiary">Loading...</div>
        ) : !hasVehicle ? (
          <NoVehicleState
            title="No vehicle selected"
            description="Connect your Rivian account before opening charging session details."
          />
        ) : (
          <>
            {session && showSourceDetails && <SessionSourcePanel session={session} />}

            {session && isEditingCorrections && (
              <ChargeSessionCorrectionPanel
                session={session}
                places={places}
                placesLoading={isPlacesLoading}
                placesError={placesError}
                canManage={canManageSession}
                isPending={updateSession.isPending}
                {...(updateSession.error?.message ? { error: updateSession.error.message } : {})}
                {...(saveMessage ? { successMessage: saveMessage } : {})}
                onSave={(body) => {
                  setSaveMessage(null);
                  updateSession.mutate({ sessionId, ...body }, { onSuccess: () => setSaveMessage('Corrections saved.') });
                }}
              />
            )}

            {session ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <ChargeSessionEnergyChip session={session} />
                {socChange ? (
                  <SensorChipSummary
                    definitionId="charging_max_limit"
                    title="SoC"
                    value={socChange}
                    secondary={isActiveSession && liveSoc != null ? 'Live' : undefined}
                  />
                ) : null}
                {displayedDuration != null || isActiveSession ? (
                  <SensorChipSummary
                    title="Charging time"
                    value={displayedDuration != null ? formatDuration(displayedDuration) : 'Pending'}
                    icon="lucide:clock-3"
                    dataAccent="series-14"
                    valueColor="data"
                    info={displayedDuration == null ? { value: 'Pending', reasons: [PENDING_REASON] } : null}
                  />
                ) : null}
                {session.cost_usd != null || isActiveSession ? (
                  <SensorChipSummary
                    definitionId="charging_total_cost"
                    title="Cost"
                    value={session.cost_usd != null ? formatCurrency(session.cost_usd, session.cost_currency) : 'Pending'}
                    info={session.cost_usd == null ? { value: 'Pending', reasons: [PENDING_REASON] } : null}
                    secondary={isActiveSession && session.live_current_price != null
                      ? `Current estimate: ${formatCurrency(session.live_current_price, session.live_current_currency)}`
                      : feeSplit
                        ? `${formatCurrency(feeSplit.energy, session.cost_currency)} energy + ${formatCurrency(feeSplit.fee, session.cost_currency)} session fee`
                        : undefined}
                  />
                ) : null}
              </div>
            ) : null}

            {session && isActiveSession ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" role="status" aria-label="Live charging status">
                {livePower != null ? <SensorChipSummary title="Power" value={`${livePower.toFixed(1)} kW`} icon="lucide:activity" /> : null}
                {liveRate != null ? <SensorChipSummary title="Charge rate" value={formatMph(liveRate / MPH_TO_KMH)} icon="lucide:gauge" /> : null}
                {session.live_time_remaining_min != null ? <SensorChipSummary title="Remaining" value={formatDuration(session.live_time_remaining_min)} icon="lucide:timer" /> : null}
                {liveState ? <SensorChipSummary title="State" value={liveState.replaceAll('_', ' ')} icon="lucide:plug-zap" /> : null}
              </div>
            ) : null}

            {session ? <ChargeEnergyBreakdownCard session={session} /> : null}

            <Card>
              <CardContent>
                <div style={{ minHeight: 400 }}>
                  {session && (
                    <ChargeSessionCurveDetail
                      title={<CardTitle>Session charging trace</CardTitle>}
                      subtitle={(
                        <p className="mt-1 text-sm text-fg-tertiary">
                          Power readings, charge rate (kW), and battery level (%) from when power started to when it stopped
                        </p>
                      )}
                      height={400}
                      ctx={{
                        vehicleId: effectiveVehicleId,
                        timeframe: {
                          kind: 'custom',
                          from: new Date(session.started_at),
                          to: new Date(session.ended_at ?? Date.now()),
                        },
                        from: session.started_at,
                        to: session.ended_at ?? new Date().toISOString(),
                        chargeSessionId: sessionId,
                        chargeSessionActive: isActiveSession,
                        chargeSessionEnergyKwh: session.delivered_kwh ?? session.energy_added_kwh ?? null,
                      }}
                    />
                  )}
                </div>
              </CardContent>
            </Card>
          </>
        )}
      </PageLayout>
    </AppLayout>
  );
}

function ChargeSessionCorrectionPanel({
  session,
  places,
  placesLoading,
  placesError,
  canManage,
  isPending,
  error,
  successMessage,
  onSave,
}: {
  session: ChargeSessionDetail;
  places: Place[];
  placesLoading: boolean;
  placesError: boolean;
  canManage: boolean;
  isPending: boolean;
  error?: string;
  successMessage?: string;
  onSave: (body: ChargeSessionUpdate) => void;
}) {
  type LocationMode = NonNullable<ChargeSessionDetail['location_override_mode']>;
  type CostMode = NonNullable<ChargeSessionDetail['cost_override_mode']>;
  const sortedPlaces = useMemo(
    () => [...places].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })),
    [places],
  );
  const initialLocationMode: LocationMode = session.location_override_mode ?? 'automatic';
  const initialCostMode: CostMode = session.cost_override_mode ?? 'automatic';
  const [locationMode, setLocationMode] = useState<LocationMode>(initialLocationMode);
  const [costMode, setCostMode] = useState<CostMode>(initialCostMode);
  const [placeId, setPlaceId] = useState('');
  const [manualCost, setManualCost] = useState(session.cost_override_usd?.toFixed(2) ?? '');

  useEffect(() => {
    setLocationMode(session.location_override_mode ?? 'automatic');
    setCostMode(session.cost_override_mode ?? 'automatic');
    setManualCost(session.cost_override_usd?.toFixed(2) ?? '');
    const matchingPlace = places.find((place) => place.name.trim().toLocaleLowerCase() === session.location_name?.trim().toLocaleLowerCase());
    setPlaceId(matchingPlace?.id ?? '');
  }, [session.id, session.location_override_mode, session.cost_override_mode, session.cost_override_usd, session.location_name, places]);

  const trimmedManualCost = manualCost.trim();
  const parsedManualCost = Number(trimmedManualCost);
  const manualCostError = costMode === 'manual' && (!trimmedManualCost || !Number.isFinite(parsedManualCost) || parsedManualCost < 0)
    ? 'Enter a non-negative USD amount.'
    : undefined;
  const locationError = locationMode === 'saved_place' && !placeId
    ? 'Choose a saved place before saving.'
    : undefined;
  const sourceLocation = formatCoordinates(session.source_location_lat, session.source_location_lng);
  const effectiveLocation = session.location_name ?? formatCoordinates(session.location_lat, session.location_lng) ?? 'No location';
  const costDescription = costMode === 'free'
    ? 'Marked free for this session.'
    : costMode === 'manual'
      ? 'Manually set for this session.'
      : 'Calculated from charging data, network preferences, or saved-place pricing.';

  function save() {
    if (manualCostError || locationError) return;
    onSave({
      location_mode: locationMode,
      ...(locationMode === 'saved_place' ? { place_id: placeId } : {}),
      cost_mode: costMode,
      ...(costMode === 'manual' ? { cost_usd: parsedManualCost } : {}),
    });
  }

  return (
    <Card>
      <CardHeader>
        <div className="min-w-0">
          <CardTitle>Corrections</CardTitle>
          <p className="mt-1 text-sm text-fg-tertiary">Update the location or cost used for this charge.</p>
        </div>
        {canManage ? (
          <Button
            type="button"
            size="md"
            loading={isPending}
            disabled={Boolean(manualCostError || locationError)}
            onClick={save}
            aria-label="Save charging corrections"
            title="Save charging corrections"
            className="h-11 w-11 shrink-0 p-0"
          >
            <Save className="h-4 w-4" />
          </Button>
        ) : null}
      </CardHeader>
      <CardContent className="grid gap-5">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="min-w-0 rounded-xl border border-border bg-bg-elevated/35 p-3">
            <p className="text-xs font-medium uppercase tracking-wide text-fg-tertiary">Location</p>
            <p className="mt-1 truncate text-sm font-medium text-fg" title={effectiveLocation}>{effectiveLocation}</p>
            <p className="mt-1 truncate text-xs text-fg-tertiary" title={sourceLocation ?? undefined}>
              Recorded coordinates: {sourceLocation ?? 'Unavailable'}
            </p>
          </div>
          <div className="min-w-0 rounded-xl border border-border bg-bg-elevated/35 p-3">
            <p className="text-xs font-medium uppercase tracking-wide text-fg-tertiary">Cost</p>
            <p className="mt-1 truncate text-sm font-medium text-fg" title={session.cost_usd != null ? formatCurrency(session.cost_usd, session.cost_currency) : undefined}>
              {session.cost_usd != null ? formatCurrency(session.cost_usd, session.cost_currency) : 'Unavailable'}
            </p>
            <p className="mt-1 text-xs text-fg-tertiary">Current session cost</p>
          </div>
        </div>

        <div className="grid gap-3 lg:grid-cols-2 lg:gap-6">
          <fieldset className="min-w-0" disabled={!canManage || isPending}>
            <legend className="text-sm font-medium text-fg">Location</legend>
            <p className="mt-1 text-xs text-fg-tertiary">Use automatic matching, a saved place, or intentionally clear the location.</p>
            <ModeSegments
              label="Location source"
              value={locationMode}
              options={[
                { value: 'automatic', label: 'Automatic' },
                { value: 'saved_place', label: 'Saved place' },
                { value: 'none', label: 'No location' },
              ]}
              onChange={setLocationMode}
            />
            {locationMode === 'saved_place' ? (
              <div className="mt-3">
                <SelectPicker
                  className="w-full"
                  value={placeId}
                  aria-label="Saved place"
                  onChange={setPlaceId}
                  disabled={placesLoading || placesError || !canManage || isPending}
                  placeholder={placesLoading ? 'Loading saved places…' : placesError ? 'Unable to load saved places' : 'Choose a saved place'}
                  options={sortedPlaces.map((place) => ({ value: place.id, label: place.name, description: place.address?.display_name ?? undefined }))}
                />
                {locationError ? <p className="mt-1 text-xs text-status-danger">{locationError}</p> : null}
              </div>
            ) : null}
            {locationMode !== 'automatic' && canManage ? (
              <button type="button" className="mt-3 inline-flex min-h-11 items-center gap-2 text-sm font-medium text-accent hover:text-accent-hover focus:outline-none focus:ring-1 focus:ring-accent" onClick={() => onSave({ location_mode: 'automatic' })} disabled={isPending}>
                <RotateCcw className="h-4 w-4" /> Restore automatic location
              </button>
            ) : null}
          </fieldset>

          <fieldset className="min-w-0" disabled={!canManage || isPending}>
            <legend className="text-sm font-medium text-fg">Cost</legend>
            <p className="mt-1 text-xs text-fg-tertiary">{costDescription}</p>
            <ModeSegments
              label="Cost source"
              value={costMode}
              options={[
                { value: 'automatic', label: 'Automatic' },
                { value: 'free', label: 'Free' },
                { value: 'manual', label: 'Manual' },
              ]}
              onChange={setCostMode}
            />
            {costMode === 'manual' ? (
              <Input label="Manual cost (USD)" value={manualCost} onChange={(event) => setManualCost(event.target.value)} inputMode="decimal" {...(manualCostError ? { error: manualCostError } : {})} className="mt-3" />
            ) : null}
            {costMode !== 'automatic' && canManage ? (
              <button type="button" className="mt-3 inline-flex min-h-11 items-center gap-2 text-sm font-medium text-accent hover:text-accent-hover focus:outline-none focus:ring-1 focus:ring-accent" onClick={() => onSave({ cost_mode: 'automatic' })} disabled={isPending}>
                <RotateCcw className="h-4 w-4" /> Restore automatic cost
              </button>
            ) : null}
          </fieldset>
        </div>

        {error ? <p role="alert" className="rounded-lg border border-status-danger/30 bg-status-danger/10 px-3 py-2 text-sm text-status-danger">{error} Try again.</p> : null}
        {successMessage ? <p role="status" className="rounded-lg border border-status-positive/30 bg-status-positive/10 px-3 py-2 text-sm text-status-positive">{successMessage}</p> : null}
      </CardContent>
    </Card>
  );
}

function ModeSegments<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: Array<{ value: T; label: string }>; onChange: (value: T) => void }) {
  return (
    <SegmentedControl
      label={label}
      value={value}
      options={options}
      onChange={onChange}
      fullWidth
      className="mt-3"
      optionClassName="px-2 sm:min-h-11"
    />
  );
}

function formatCoordinates(lat: number | null | undefined, lng: number | null | undefined) {
  return lat != null && lng != null ? `${lat.toFixed(4)}, ${lng.toFixed(4)}` : null;
}

type ChargeSessionDetail = NonNullable<ReturnType<typeof useChargeSession>['data']>;

function SessionSourcePanel({ session }: { session: ChargeSessionDetail }) {
  const telemetryCount = session.telemetry_sample_count ?? 0;
  const telemetryLabel = telemetryCount > 0
    ? `${telemetryCount.toLocaleString()} samples matched`
    : 'No telemetry samples matched';
  const networkLabel = session.network_vendor
    ?? (session.location_name?.toLowerCase().includes('home') ? 'Home' : null)
    ?? session.charger_id
    ?? session.rivian_charger_type
    ?? (session.charger_type ? session.charger_type.toUpperCase() : 'Unknown');
  const facts = [
    { icon: 'lucide:database', label: 'Source', value: formatSourceLabel(session.source, telemetryCount) },
    { icon: 'lucide:radio-tower', label: 'Telemetry', value: telemetryLabel },
    { icon: 'lucide:zap', label: 'Network', value: networkLabel },
    session.rivian_paid_total != null
      ? { icon: 'lucide:receipt', label: 'Rivian billed', value: formatCurrency(session.rivian_paid_total, session.currency_code) }
      : null,
    session.is_free_session
      ? { icon: 'lucide:receipt', label: 'Billing', value: 'Free session' }
      : null,
    session.rivian_city
      ? { icon: 'lucide:map-pin', label: 'Rivian city', value: session.rivian_city }
      : null,
  ].filter(Boolean) as Array<{ icon: string; label: string; value: string }>;

  return (
    <section
      id={SOURCE_DETAILS_ID}
      aria-labelledby="source-information-title"
      className="rounded-xl border border-border bg-bg-surface p-4"
    >
      <h2 id="source-information-title" className="mb-3 text-sm font-semibold text-fg">
        Source Information
      </h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {facts.map((fact) => (
          <SensorChipSummary
            key={`${fact.label}-${fact.value}`}
            title={fact.label}
            value={fact.value}
            valueColor="default"
            icon={fact.icon}
          />
        ))}
      </div>
    </section>
  );
}

function SocChange({ start, end }: { start: number; end: number }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span>{formatPercent(start, 0)}</span>
      <ArrowRight aria-hidden="true" className="h-[0.8em] w-[0.8em] shrink-0 opacity-70" strokeWidth={2.5} />
      <span className="sr-only"> to </span>
      <span>{formatPercent(end, 0)}</span>
    </span>
  );
}

function formatSourceLabel(source: string | null | undefined, telemetryCount: number) {
  if (source === 'rivian_api' && telemetryCount > 0) return 'Telemetry + Rivian API';
  if (source === 'rivian_api') return 'Rivian API backfill';
  if (source === 'telemetry+rivian_api') return 'Telemetry + Rivian API';
  return 'Live telemetry';
}
