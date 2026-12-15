import React from 'react';
import { useVehicles } from '@riviamigo/hooks';
import { DashboardPageShell } from './DashboardPageShell';
import type { DashboardPageProps } from './DashboardPage';
import { RivianDriverAccountNotice } from '../vehicle/RivianDriverAccountNotice';

/** The selected vehicle collects through an Authorized Driver account. */
function DriverAccountNotice({ vehicleId }: { vehicleId: string | null }) {
  const { data: vehicles } = useVehicles();
  const vehicle = vehicles?.find((candidate) => candidate.id === vehicleId);
  if (vehicle?.rivian_access !== 'driver') return null;
  return <RivianDriverAccountNotice context="charging" className="mb-4" />;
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
