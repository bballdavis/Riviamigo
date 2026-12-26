import React from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, clearVehicleArtworkCache, queryKeys, useAuth } from '@riviamigo/hooks';
import type { Vehicle } from '@riviamigo/types';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Tooltip } from '@riviamigo/ui/primitives';
import { Car, Palette, Pause, Pencil, Play, Plus, RefreshCw, RotateCcw, Star, Trash2, Users } from 'lucide-react';
import { formatRivianRenewalDate, getRivianCredentialRenewalNotice } from '../../lib/rivianCredentialRenewal';
import { useSettingsLeaveGuard } from './drafts/SettingsDraftProvider';
import { saveFailure } from './drafts/saveFailure';
import { ThemeVehicleImage, formatMembershipRole, membershipBadgeVariant } from './vehicleSettingsDisplay';
import { VehicleBatteryEditor, type VehicleEditFocus } from './VehicleBatteryEditor';
import { VehicleConfirmDialogs } from './VehicleConfirmDialogs';
import { isAuthorizedDriverAccount } from './VehicleRivianAccount';
import { VehicleSharingPanel } from './VehicleSharingPanel';
import { settingsTarget } from '@/features/settings/search/settingsTarget';

export interface VehiclesSectionProps {
  vehicles: Vehicle[] | undefined;
  defaultVehicleId: string | null | undefined;
  currentUserId: string | undefined;
  isAdmin: boolean;
  canCreateDemoVehicle: boolean;
  /** Held by the page so the token survives switching sections, as before. */
  latestInviteToken: string | null;
  onLatestInviteTokenChange: (token: string | null) => void;
  /** Opens this vehicle's editor once the list has loaded, if the user may edit it (`?edit=`). */
  initialEditVehicleId?: string;
  /** The part of that editor to put in view (`?focus=`). */
  initialEditFocus?: VehicleEditFocus;
}

/** Vehicle list with defaults, artwork, collection pause, Rivian account role, editing, sharing, and deletion. */
export function VehiclesSection({
  vehicles,
  defaultVehicleId,
  currentUserId,
  isAdmin,
  canCreateDemoVehicle,
  latestInviteToken,
  onLatestInviteTokenChange,
  initialEditVehicleId,
  initialEditFocus = 'tire-pressure',
}: VehiclesSectionProps) {
  const requestLeave = useSettingsLeaveGuard();
  const { setDefaultVehicleId, setActiveVehicleId } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [editingBatteryVehicleId, setEditingBatteryVehicleId] = React.useState<string | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = React.useState<string | null>(null);
  // `?edit=` opens one vehicle's editor, once, and puts its tire pressure field, or what `?focus=` names, in view.
  const [revealInEditorOf, setRevealInEditorOf] = React.useState<string | null>(null);
  const appliedInitialEdit = React.useRef(false);
  React.useEffect(() => {
    if (!initialEditVehicleId || appliedInitialEdit.current || !vehicles) return;
    appliedInitialEdit.current = true;
    const role = vehicles.find((vehicle) => vehicle.id === initialEditVehicleId)?.membership_role;
    if (role !== 'owner' && role !== 'manager') return;
    setEditingBatteryVehicleId(initialEditVehicleId);
    setRevealInEditorOf(initialEditVehicleId);
  }, [initialEditVehicleId, vehicles]);
  const [deleteConfirmText, setDeleteConfirmText] = React.useState('');
  const [demoRefreshConfirmId, setDemoRefreshConfirmId] = React.useState<string | null>(null);
  const closeDelete = () => { setDeleteConfirmId(null); setDeleteConfirmText(''); };
  const [sharingVehicleId, setSharingVehicleId] = React.useState<string | null>(null);
  const [demoPickerOpen, setDemoPickerOpen] = React.useState(false);

  React.useEffect(() => {
    if (!sharingVehicleId) return;
    if (!(vehicles ?? []).some((vehicle) => vehicle.id === sharingVehicleId)) {
      setSharingVehicleId(null);
    }
  }, [sharingVehicleId, vehicles]);

  // Row actions report failures here; the API message explains refusals such
  // as refreshing artwork for a paused vehicle.
  const [actionError, setActionError] = React.useState<string | null>(null);
  const rowAction = (fallback: string) => ({
    onMutate: () => setActionError(null),
    onError: (error: unknown) => setActionError(saveFailure(error, fallback).message),
  });

  const deleteVehicle = useMutation({
    mutationFn: (vehicleId: string) => api.deleteVehicle(vehicleId),
    ...rowAction('Unable to delete the vehicle.'),
    onSuccess: (result) => {
      setDefaultVehicleId(result.default_vehicle_id ?? null);
      queryClient.invalidateQueries({ queryKey: queryKeys.vehicles.all, exact: true });
    },
  });

  const refreshVehicleArtwork = useMutation({
    mutationFn: (vehicleId: string) => api.refreshVehicleArtwork(vehicleId),
    ...rowAction('Unable to refresh vehicle artwork.'),
    onSuccess: (result) => {
      // The artwork was replaced on the server; drop this browser's copies too.
      void clearVehicleArtworkCache();
      void queryClient.invalidateQueries({ queryKey: queryKeys.vehicles.all, exact: true });
      void queryClient.invalidateQueries({ queryKey: queryKeys.vehicle.images(result.vehicle_id) });
    },
  });

  const updateVehicleCollection = useMutation({
    mutationFn: ({ vehicleId, paused }: { vehicleId: string; paused: boolean }) =>
      api.updateVehicleCollection(vehicleId, paused),
    ...rowAction('Unable to change data collection for the vehicle.'),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.vehicles.all, exact: true });
    },
  });

  const purgeVehicleArtworkCache = useMutation({
    mutationFn: (vehicleId: string) => api.purgeVehicleArtworkCache(vehicleId),
    ...rowAction('Unable to clear the artwork cache.'),
    onSuccess: (result) => {
      // The artwork was replaced on the server; drop this browser's copies too.
      void clearVehicleArtworkCache();
      void queryClient.invalidateQueries({ queryKey: queryKeys.vehicles.all, exact: true });
      void queryClient.invalidateQueries({ queryKey: queryKeys.vehicle.images(result.vehicle_id) });
    },
  });

  const refreshDemoVehicle = useMutation({
    mutationFn: (vehicleId: string) => api.refreshDemoVehicle(vehicleId),
    ...rowAction('Unable to refresh demo data.'),
    onSuccess: () => {
      setDemoRefreshConfirmId(null);
      void queryClient.invalidateQueries();
    },
  });

  const setDefaultVehicle = useMutation({
    mutationFn: (vehicleId: string) => api.setDefaultVehicle(vehicleId),
    ...rowAction('Unable to set the default vehicle.'),
    onSuccess: (result) => {
      setDefaultVehicleId(result.default_vehicle_id);
      queryClient.invalidateQueries({ queryKey: queryKeys.vehicles.all, exact: true });
      queryClient.invalidateQueries({ queryKey: queryKeys.me.all });
    },
  });

  const createDemoVehicle = useMutation({
    mutationFn: (model: 'R1T' | 'R1S' | 'R2') => api.createDemoVehicle({ model }),
    onSuccess: (result) => {
      setActiveVehicleId(result.vehicle_id);
      setDemoPickerOpen(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.vehicles.all, exact: true });
      void queryClient.invalidateQueries({ queryKey: queryKeys.vehicles.status(result.vehicle_id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.vehicle.health(result.vehicle_id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.vehicle.images(result.vehicle_id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.me.all });
    },
  });

  function startEditVehicle(vehicleId: string) {
    if (editingBatteryVehicleId === vehicleId) return;
    requestLeave(() => setEditingBatteryVehicleId(vehicleId));
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Vehicles</CardTitle>
        <div className="flex items-center gap-2">
          {canCreateDemoVehicle && (
            <div className="relative">
              <Button
                variant="secondary"
                size="sm"
                {...settingsTarget('vehicles-demo-vehicle', {
                  label: 'Add a demo vehicle',
                  description: 'Create a vehicle with sample data (R1T, R1S or R2).',
                  keywords: ['sample data', 'fake', 'test vehicle', 'r1t', 'r1s', 'r2', 'try it out'],
                  requires: 'backups',
                })}
                iconLeft={<Plus className="h-3.5 w-3.5" />}
                loading={createDemoVehicle.isPending}
                onClick={() => setDemoPickerOpen((current) => !current)}
              >
                Demo Vehicle
              </Button>
              {demoPickerOpen && (
                <div className="absolute right-0 top-full z-20 mt-2 w-40 rounded-lg border border-border bg-bg-surface p-1 shadow-lg">
                  {(['R1T', 'R1S', 'R2'] as const).map((model) => (
                    <button
                      key={model}
                      type="button"
                      className="w-full rounded-md px-2 py-1.5 text-left text-sm text-fg-secondary transition-colors hover:bg-bg-elevated hover:text-fg"
                      onClick={() => createDemoVehicle.mutate(model)}
                    >
                      {model}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <Button variant="secondary" size="sm" iconLeft={<Plus className="h-3.5 w-3.5" />}
            {...settingsTarget('vehicles-add-vehicle', {
              label: 'Add a vehicle',
              description: 'Connect another Rivian vehicle to Riviamigo.',
              keywords: ['connect', 'link', 'new vehicle', 'rivian login', 'pair', 'onboard'],
            })}
            onClick={() => navigate({ to: '/connect' })}>
            Vehicle
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {(vehicles?.length ?? 0) === 0 && (
          <p className="text-sm text-fg-tertiary">No vehicles connected yet.</p>
        )}
        {actionError ? (
          <p role="alert" className="mb-3 rounded-lg border border-status-danger/30 bg-status-danger/10 px-3 py-2 text-sm text-status-danger">
            {actionError}
          </p>
        ) : null}
        <VehicleConfirmDialogs
          vehicles={vehicles}
          deleteConfirmId={deleteConfirmId}
          deleteConfirmText={deleteConfirmText}
          onDeleteConfirmTextChange={setDeleteConfirmText}
          onDismissDelete={closeDelete}
          onConfirmDelete={(vehicleId) => {
            deleteVehicle.mutate(vehicleId);
            closeDelete();
          }}
          deletePending={deleteVehicle.isPending}
          demoRefreshConfirmId={demoRefreshConfirmId}
          onDismissDemoRefresh={() => setDemoRefreshConfirmId(null)}
          onConfirmDemoRefresh={(vehicleId) => refreshDemoVehicle.mutateAsync(vehicleId)}
        />
        <div className="divide-y divide-border">
          {vehicles?.map((v) => {
            const isActive = defaultVehicleId === v.id || (!defaultVehicleId && vehicles[0]?.id === v.id);
            const isEditingBattery = editingBatteryVehicleId === v.id;
            const isSharingExpanded = sharingVehicleId === v.id;
            const membershipRole = v.membership_role ?? 'viewer';
            const canManageVehicle = membershipRole === 'owner' || membershipRole === 'manager';
            const canManageMembers = membershipRole === 'owner';
            const isDemo = v.is_demo ?? v.rivian_vehicle_id?.startsWith('demo-') ?? false;

            const needsReauth = !isDemo && v.auth_state === 'needs_reauth';
            const renewalNotice = !isDemo && !needsReauth
              ? getRivianCredentialRenewalNotice(v)
              : null;
            const expectedRenewalDate = !isDemo
              ? formatRivianRenewalDate(v.expected_renewal_at)
              : null;
            const collectionPaused = !isDemo && v.collection_paused === true;
            const collectorHealthy = v.worker_health === 'ok' || v.worker_health === 'connected';
            const collectorPassive = v.worker_health === 'passive';
            const healthColor = isDemo
              ? 'var(--rm-status-info)'
              : collectionPaused
              ? 'var(--rm-status-warning)'
              : needsReauth
              ? 'var(--rm-status-warning)'
              : collectorHealthy
                ? 'var(--rm-status-positive)'
                : collectorPassive
                  ? 'var(--rm-border-default)'
                : v.worker_health != null
                  ? 'var(--rm-status-danger)'
                  : 'var(--rm-border-default)';
            const healthText = isDemo
              ? 'Demo data'
              : collectionPaused
              ? 'Paused'
              : needsReauth
              ? 'Login required'
              : collectorHealthy
                ? (isActive ? 'Active' : 'Connected')
                : collectorPassive
                  ? 'Standby'
                : v.worker_health != null
                  ? 'Error'
                  : (isActive ? 'Active' : 'Offline');
            const hasGlow = isDemo || collectionPaused || needsReauth || v.worker_health != null;

            // A trim like "R1S Dual" already names the model; do not repeat it.
            const trimRepeatsModel =
              !!v.model && !!v.trim && v.trim.toLowerCase().startsWith(v.model.toLowerCase());
            const modelLine =
              [trimRepeatsModel ? null : v.model, v.year, v.trim].filter(Boolean).join(' · ') ||
              'Vehicle details pending';
            const batteryLabel = v.battery_capacity_kwh != null ? ` · ${v.battery_capacity_kwh} kWh` : '';

            return (
            <div key={v.id} className="py-2">
              <div
                {...settingsTarget('vehicles-list', {
                  label: 'Vehicle list',
                  description: 'Connected vehicles with their status, model, VIN, Rivian ID and credential renewal date.',
                  keywords: ['vin', 'model', 'status', 'connected', 'rivian id', 'renewal', 'worker health', 'garage'],
                })}
                className="@container/vehicle rounded-lg border border-border bg-bg-elevated/35 p-3">
                {/* Sized by the card, not the window: image and details sit side by side once
                    the card is wide enough, and the actions join that row only when the
                    details still have room, so nothing overlaps at in-between widths. */}
                <div className="grid gap-3 @min-[30rem]/vehicle:grid-cols-[10rem_minmax(0,1fr)] @min-[56rem]/vehicle:grid-cols-[10rem_minmax(0,1fr)_auto]">
                  {/* Status chip */}
                  <div
                    className="flex w-full flex-col items-center justify-center gap-1 rounded-xl border bg-bg-elevated/70 px-1.5 py-2 transition-shadow"
                    style={{
                      borderColor: healthColor,
                      boxShadow: hasGlow
                        ? `0 0 18px color-mix(in oklab, ${healthColor} 35%, transparent)`
                        : 'none',
                    }}
                  >
                    <ThemeVehicleImage
                      images={v.images}
                      model={v.model}
                      placement="side"
                      className="w-full object-contain"
                      fallback={<Car className="h-6 w-6 text-fg-secondary" />}
                    />
                    <span className="text-[10px] font-medium leading-none" style={{ color: healthColor }}>
                      {healthText}
                    </span>
                  </div>

                  {/* Name + model */}
                  <div className="flex min-w-0 flex-1 flex-col">
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                      <p className="text-lg font-medium text-fg">{v.display_name}</p>
                      <Badge variant={membershipBadgeVariant(membershipRole)} size="sm">
                        {formatMembershipRole(membershipRole)}
                      </Badge>
                      {isDemo && (
                        <Badge variant="info" size="sm" dot>Demo data</Badge>
                      )}
                      {isActive && (
                        <Badge variant="success" size="sm" dot>Default vehicle</Badge>
                      )}
                      {collectionPaused && (
                        <Badge variant="warning" size="sm" dot>Collection paused</Badge>
                      )}
                      {needsReauth && (
                        <Badge variant="warning" size="sm" dot>Refresh Rivian login required</Badge>
                      )}
                      {renewalNotice && (
                        <Badge variant="warning" size="sm" dot>{renewalNotice.label}</Badge>
                      )}
                      {isAdmin && !isDemo && v.images?.cache && (
                        <Badge
                          variant={v.images.cache.status === 'ready' ? 'success' : v.images.cache.status === 'failed' ? 'warning' : 'default'}
                          size="sm"
                          title={v.images.cache.last_error ?? undefined}
                        >
                          {v.images.cache.status === 'ready' ? 'Artwork' : 'Artwork restoring'} {v.images.cache.ready_asset_count}/{v.images.cache.asset_count}
                        </Badge>
                      )}
                    </div>
                    <div className="mt-auto grid grid-cols-[auto_1fr] items-baseline gap-x-2 gap-y-0.5 text-sm">
                      <span className="text-fg-tertiary">Model</span>
                      <span className="text-fg">{modelLine}{!isEditingBattery && batteryLabel}</span>
                      <span className="text-fg-tertiary">VIN</span>
                      <span className="break-all font-mono text-fg">{v.vin ?? 'Not reported'}</span>
                      <span className="whitespace-nowrap text-fg-tertiary">Rivian ID</span>
                      <span className="break-all font-mono text-fg">{v.rivian_vehicle_id}</span>
                      {!isDemo && (
                        <>
                          <span className="whitespace-nowrap text-fg-tertiary">Rivian renewal</span>
                          <span className="text-fg">
                            {expectedRenewalDate ? `${expectedRenewalDate} (estimated)` : 'Estimate unavailable'}
                          </span>
                          {isAuthorizedDriverAccount(v) && (
                            <>
                              <span className="whitespace-nowrap text-fg-tertiary">Rivian account</span>
                              <span className="text-fg">Authorized Driver</span>
                            </>
                          )}
                        </>
                      )}
                    </div>
                    {renewalNotice ? (
                      <p className="mt-2 max-w-[65ch] text-sm leading-5 text-status-warning">
                        {renewalNotice.message}
                      </p>
                    ) : null}
                  </div>

                  {/* Action buttons */}
                  <div className="flex flex-wrap items-center justify-start gap-1.5 border-t border-border/60 pt-3 @min-[30rem]/vehicle:col-span-2 @min-[30rem]/vehicle:justify-end @min-[56rem]/vehicle:col-span-1 @min-[56rem]/vehicle:self-center @min-[56rem]/vehicle:border-t-0 @min-[56rem]/vehicle:pt-0">
                    {!isActive && (
                      <Tooltip content="Set as default vehicle">
                        <Button
                          aria-label={`Set ${v.display_name} as default vehicle`}
                          {...settingsTarget('vehicles-default-vehicle', {
                            label: 'Set the default vehicle',
                            description: 'Choose which vehicle opens first.',
                            keywords: ['star', 'primary', 'active vehicle', 'preferred', 'main vehicle'],
                          })}
                          variant="secondary"
                          size="sm"
                          className="h-8 w-8 px-0"
                          loading={setDefaultVehicle.isPending && setDefaultVehicle.variables === v.id}
                          onClick={() => setDefaultVehicle.mutate(v.id)}
                        >
                          <Star className="h-3.5 w-3.5" />
                        </Button>
                      </Tooltip>
                    )}
                    {canManageMembers && (
                      <Tooltip content={isSharingExpanded ? 'Hide sharing' : 'Manage sharing'}>
                        <Button
                          aria-label={`${isSharingExpanded ? 'Hide sharing for' : 'Manage sharing for'} ${v.display_name}`}
                          {...settingsTarget('vehicles-sharing', {
                            label: 'Share a vehicle',
                            description: 'Manage who has access to a vehicle and invite people.',
                            keywords: ['invite', 'members', 'access', 'role', 'viewer', 'manager', 'owner', 'collaborators', 'family', 'permissions'],
                          })}
                          variant="secondary"
                          size="sm"
                          className="h-8 w-8 px-0"
                          onClick={() => {
                            setSharingVehicleId((current) => current === v.id ? null : v.id);
                          }}
                        >
                          <Users className="h-3.5 w-3.5" />
                        </Button>
                      </Tooltip>
                    )}
                    {canManageVehicle && !isDemo && (
                      <Tooltip content={collectionPaused ? 'Resume data collection from Rivian' : 'Pause data collection from Rivian'}>
                        <Button
                          aria-label={`${collectionPaused ? 'Resume' : 'Pause'} data collection for ${v.display_name}`}
                          aria-pressed={collectionPaused}
                          {...settingsTarget('vehicles-pause-collection', {
                            label: 'Pause or resume data collection',
                            description: 'Stop or restart collecting telemetry from Rivian for one vehicle.',
                            keywords: ['stop polling', 'rivian collection', 'production copy', 'suspend', 'halt', 'resume'],
                          })}
                          variant="secondary"
                          size="sm"
                          className={[
                            'h-8 w-8 px-0',
                            collectionPaused
                              ? 'border-[var(--rm-status-warning)] text-[var(--rm-status-warning)] hover:border-[var(--rm-status-warning)] hover:text-[var(--rm-status-warning)]'
                              : '',
                          ].join(' ')}
                          loading={updateVehicleCollection.isPending && updateVehicleCollection.variables?.vehicleId === v.id}
                          onClick={() => updateVehicleCollection.mutate({ vehicleId: v.id, paused: !collectionPaused })}
                        >
                          {collectionPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                        </Button>
                      </Tooltip>
                    )}
                    {canManageVehicle && !isDemo && (
                      <Tooltip content="Refresh Rivian login">
                        <Button
                          aria-label={`Refresh Rivian login for ${v.display_name}`}
                          {...settingsTarget('vehicles-refresh-login', {
                            label: 'Refresh Rivian login',
                            description: 'Sign in to Rivian again when credentials expire.',
                            keywords: ['reauth', 're-authenticate', 'credentials', 'token', 'renew', 'expired', 'otp', 'mfa', 'two factor', 'password'],
                          })}
                          variant="secondary"
                          size="sm"
                          className={[
                            'h-8 w-8 px-0',
                            needsReauth
                              ? 'border-[var(--rm-status-warning)] text-[var(--rm-status-warning)] hover:border-[var(--rm-status-warning)] hover:text-[var(--rm-status-warning)]'
                              : '',
                          ].join(' ')}
                          onClick={() => navigate({ to: '/connect', search: { mode: 'refresh', vehicle_id: v.id } })}
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                        </Button>
                      </Tooltip>
                    )}
                    {isAdmin && !isDemo && (
                      <Tooltip content="Clear local artwork cache; the next artwork view restores it">
                        <Button
                          aria-label={`Clear local artwork cache for ${v.display_name}`}
                          {...settingsTarget('vehicles-clear-artwork-cache', {
                            label: 'Clear the vehicle artwork cache',
                            description: 'Remove locally cached vehicle images; the next view restores them.',
                            keywords: ['images', 'pictures', 'photos', 'purge', 'cache'],
                            requires: 'systemAdmin',
                          })}
                          variant="secondary"
                          size="sm"
                          className="h-8 w-8 px-0"
                          loading={purgeVehicleArtworkCache.isPending && purgeVehicleArtworkCache.variables === v.id}
                          onClick={() => purgeVehicleArtworkCache.mutate(v.id)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </Tooltip>
                    )}
                    {isAdmin && !isDemo && (
                      <Tooltip content={collectionPaused ? 'Resume data collection to refresh artwork from Rivian' : 'Refresh vehicle artwork from Rivian'}>
                        <Button
                          aria-label={`Refresh vehicle artwork for ${v.display_name}`}
                          {...settingsTarget('vehicles-refresh-artwork', {
                            label: 'Refresh vehicle artwork',
                            description: 'Download the vehicle images from Rivian again.',
                            keywords: ['images', 'pictures', 'photos', 'renders', 'update'],
                            requires: 'systemAdmin',
                          })}
                          variant="secondary"
                          size="sm"
                          className="h-8 w-8 px-0"
                          disabled={collectionPaused}
                          loading={refreshVehicleArtwork.isPending && refreshVehicleArtwork.variables === v.id}
                          onClick={() => refreshVehicleArtwork.mutate(v.id)}
                        >
                          <Palette className="h-3.5 w-3.5" />
                        </Button>
                      </Tooltip>
                    )}
                    {isAdmin && isDemo && (
                      <Tooltip content="Refresh demo data">
                        <Button
                          aria-label={`Refresh demo data for ${v.display_name}`}
                          {...settingsTarget('vehicles-refresh-demo', {
                            label: 'Refresh demo data',
                            description: 'Regenerate the sample data of a demo vehicle.',
                            keywords: ['sample data', 'reset demo', 'regenerate'],
                            requires: 'systemAdmin',
                          })}
                          variant="secondary"
                          size="sm"
                          className="h-8 w-8 px-0"
                          loading={refreshDemoVehicle.isPending && refreshDemoVehicle.variables === v.id}
                          onClick={() => setDemoRefreshConfirmId(v.id)}
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                        </Button>
                      </Tooltip>
                    )}
                    {canManageVehicle && (
                      <Tooltip content="Edit vehicle">
                        <Button
                          aria-label={`Edit ${v.display_name}`}
                          {...settingsTarget('vehicles-edit', {
                            label: 'Edit a vehicle',
                            description: 'Rename the vehicle and set its battery capacity, tire pressure target and driver names.',
                            keywords: ['rename', 'edit vehicle', 'details', 'settings'],
                            also: [
                              {
                                id: 'vehicles-name',
                                label: 'Vehicle name',
                                description: 'The display name shown across Riviamigo.',
                                keywords: ['rename', 'display name', 'nickname', 'title'],
                              },
                              {
                                id: 'vehicles-battery',
                                label: 'Battery capacity',
                                description: 'Factory battery generation, pack and usable kWh.',
                                keywords: ['kwh', 'battery pack', 'generation', 'max pack', 'large pack', 'standard', 'factory', 'usable'],
                              },
                              {
                                id: 'vehicles-tire-pressure',
                                label: 'Target tire pressure',
                                description: 'The pressure the tire widgets compare against.',
                                keywords: ['tpms', 'psi', 'kpa', 'tires', 'tyre', 'inflation'],
                              },
                              {
                                id: 'vehicles-drivers',
                                label: 'Driver names',
                                description: 'Name the driver profiles the vehicle has used, shown on trips.',
                                keywords: ['driver', 'profile', 'who drove', 'rename driver', 'family', 'people'],
                              },
                              {
                                id: 'vehicles-rivian-driver-account',
                                label: 'Authorized Driver account',
                                description: 'In the vehicle editor, when Rivian does not report the account’s role: say Riviamigo signs in with an Authorized Driver account.',
                                keywords: ['driver account', 'authorized driver', 'keyless', 'rivian role', 'charge history missing', 'wallboxes', 'charging schedule', 'user is unauthenticated'],
                              },
                            ],
                          })}
                          variant="secondary"
                          size="sm"
                          className="h-8 w-8 px-0"
                          onClick={() => startEditVehicle(v.id)}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                      </Tooltip>
                    )}
                    {membershipRole === 'owner' && (
                      <Tooltip content="Delete vehicle">
                        <Button
                          aria-label={`Delete ${v.display_name}`}
                          {...settingsTarget('vehicles-delete', {
                            label: 'Delete a vehicle',
                            description: 'Permanently remove a vehicle and its history (owners only).',
                            keywords: ['remove', 'erase', 'destroy', 'owner'],
                          })}
                          variant="danger"
                          size="sm"
                          className="h-8 w-8 px-0"
                          onClick={() => { setDeleteConfirmId(v.id); setDeleteConfirmText(''); }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </Tooltip>
                    )}
                  </div>
                </div>

                {/* Battery capacity edit — only when open. Staged; the page bar saves it. */}
                {isEditingBattery && (
                  <VehicleBatteryEditor
                    key={v.id}
                    vehicle={v}
                    {...(revealInEditorOf === v.id ? { reveal: initialEditFocus } : {})}
                    onDone={() => setEditingBatteryVehicleId((current) => (current === v.id ? null : current))}
                  />
                )}
                {isSharingExpanded && (
                  <VehicleSharingPanel
                    vehicleId={v.id}
                    currentUserId={currentUserId}
                    latestInviteToken={latestInviteToken}
                    onLatestInviteTokenChange={onLatestInviteTokenChange}
                  />
                )}
              </div>
            </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
