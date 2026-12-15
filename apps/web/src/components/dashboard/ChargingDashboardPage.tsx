import React from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useVehicles } from '@riviamigo/hooks';
import { Button } from '@riviamigo/ui/primitives';
import { DashboardPageShell } from './DashboardPageShell';
import type { DashboardPageProps } from './DashboardPage';
import { RivianDriverAccountNotice } from '../vehicle/RivianDriverAccountNotice';

/**
 * The selected vehicle collects through an Authorized Driver account, or
 * Rivian refused to say whether it does (issue 201): then ask, and point to the
 * Settings switch that declares it.
 */
function DriverAccountNotice({ vehicleId }: { vehicleId: string | null }) {
  const { data: vehicles } = useVehicles();
  const navigate = useNavigate();
  const vehicle = vehicles?.find((candidate) => candidate.id === vehicleId);
  if (vehicle?.rivian_access === 'driver') {
    return <RivianDriverAccountNotice context="charging" className="mb-4" />;
  }
  if (vehicle && vehicle.rivian_access == null && vehicle.rivian_access_refused) {
    const canManage = vehicle.membership_role === 'owner' || vehicle.membership_role === 'manager';
    return (
      <RivianDriverAccountNotice
        context={canManage ? 'role-unknown' : 'role-unknown-viewer'}
        className="mb-4"
        action={canManage ? (
          <Button variant="secondary" size="sm" onClick={() => void navigate({ to: '/settings', search: {} })}>
            Open vehicle settings
          </Button>
        ) : undefined}
      />
    );
  }
  return null;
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
