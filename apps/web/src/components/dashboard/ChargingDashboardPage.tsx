import React from 'react';
import { useNavigate } from '@tanstack/react-router';
import { dismissedNoticeKey, useDismissNotice, useUserPreferences, useVehicles } from '@riviamigo/hooks';
import type { DismissibleNotice } from '@riviamigo/types';
import { Button } from '@riviamigo/ui/primitives';
import { DashboardPageShell } from './DashboardPageShell';
import type { DashboardPageProps } from './DashboardPage';
import { RivianDriverAccountNotice } from '../vehicle/RivianDriverAccountNotice';

/**
 * The selected vehicle collects through an Authorized Driver account, or
 * Rivian refused to say whether it does (issue 201): then ask, and point to the
 * Settings switch that declares it. Either note can be hidden for good, per
 * user and vehicle.
 */
function DriverAccountNotice({ vehicleId }: { vehicleId: string | null }) {
  const { data: vehicles } = useVehicles();
  const preferences = useUserPreferences();
  const dismissNotice = useDismissNotice();
  const navigate = useNavigate();
  const vehicle = vehicles?.find((candidate) => candidate.id === vehicleId);
  if (!vehicle) return null;

  let notice: DismissibleNotice | null = null;
  if (vehicle.rivian_access === 'driver') notice = 'rivian-driver-account';
  else if (vehicle.rivian_access == null && vehicle.rivian_access_refused) notice = 'rivian-role-unknown';
  // Wait for the user's preferences, so a hidden note never flashes on load.
  if (!notice || preferences.isPending) return null;
  const key = dismissedNoticeKey(notice, vehicle.id);
  if (preferences.data?.dismissed_notices?.[key]) return null;

  const hide = (
    <Button variant="ghost" size="sm" onClick={() => dismissNotice.mutate(key)}>
      Don’t show again
    </Button>
  );
  if (notice === 'rivian-driver-account') {
    return <RivianDriverAccountNotice context="charging" className="mb-4" action={hide} />;
  }
  const canManage = vehicle.membership_role === 'owner' || vehicle.membership_role === 'manager';
  return (
    <RivianDriverAccountNotice
      context={canManage ? 'role-unknown' : 'role-unknown-viewer'}
      className="mb-4"
      action={
        <div className="flex flex-wrap gap-2">
          {canManage ? (
            <Button variant="secondary" size="sm" onClick={() => void navigate({ to: '/settings', search: {} })}>
              Open vehicle settings
            </Button>
          ) : null}
          {hide}
        </div>
      }
    />
  );
}

export function ChargingDashboardPage({ navKey, slug, title }: DashboardPageProps) {
  return (
    <DashboardPageShell
      navKey={navKey}
      slug={slug}
      title={title}
      renderBeforeDashboard={({ vehicleId }) => <DriverAccountNotice vehicleId={vehicleId} />}
    />
  );
}
