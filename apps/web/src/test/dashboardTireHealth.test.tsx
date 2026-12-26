import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';

import { CurrentVehicleStatePanel } from '../components/dashboard/DashboardPage';
import type { VehicleStatus } from '@riviamigo/types';

const images = {
  all: [
    { placement: 'overhead', design: 'light', size: 'large', resolution: '@3x', url: '/rivian/overhead-light.webp' },
  ],
  overhead: {
    light: '/rivian/overhead-light.webp',
  },
};

function renderPanel(node: React.ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>);
}

describe('dashboard tire health', () => {
  it('colors tire borders from the saved target pressure', () => {
    renderPanel(
      <CurrentVehicleStatePanel
        images={images}
        targetTirePressurePsi={48}
        status={{
          vehicle_id: 'vehicle-1',
          battery_level: 80,
          range_miles: 250,
          power_state: 'ready',
          charger_state: 'Disconnected',
          speed_mph: 0,
          latitude: null,
          longitude: null,
          is_online: true,
          last_updated: '2026-06-03T12:00:00Z',
          tire_fl_psi: 46,
          tire_fr_psi: 44,
          tire_rl_psi: 41,
          tire_rr_psi: 51,
        }}
      />,
    );

    for (const [name, tone, color] of [
      ['Front left tire: 46 psi', 'success', 'text-status-positive'],
      ['Front right tire: 44 psi, needs attention', 'warning', 'text-status-warning'],
      ['Rear left tire: 41 psi, needs attention now', 'danger', 'text-status-danger'],
      ['Rear right tire: 51 psi', 'success', 'text-status-positive'],
    ] as const) {
      const tire = screen.getByRole('button', { name });
      expect(tire).toHaveAttribute('data-tone', tone);
      expect(tire.querySelector('svg')).toHaveClass(color);
    }
  });

  it('keeps invalid sensors neutral', () => {
    renderPanel(
      <CurrentVehicleStatePanel
        images={images}
        targetTirePressurePsi={48}
        status={{
          vehicle_id: 'vehicle-1',
          battery_level: 80,
          range_miles: 250,
          power_state: 'ready',
          charger_state: 'Disconnected',
          speed_mph: 0,
          latitude: null,
          longitude: null,
          is_online: true,
          last_updated: '2026-06-03T12:00:00Z',
          tire_fl_psi: null,
          tire_fl_status: 'invalid_sensor',
        }}
      />,
    );

    expect(screen.getByRole('button', { name: 'Front left tire: Invalid Sensor' })).toHaveAttribute('data-tone', 'neutral');
  });

  it('shows a threshold legend tooltip for tire health', async () => {
    renderPanel(
      <CurrentVehicleStatePanel
        images={images}
        targetTirePressurePsi={48}
        status={{
          vehicle_id: 'vehicle-1',
          battery_level: 80,
          range_miles: 250,
          power_state: 'ready',
          charger_state: 'Disconnected',
          speed_mph: 0,
          latitude: null,
          longitude: null,
          is_online: true,
          last_updated: '2026-06-03T12:00:00Z',
          tire_fl_psi: 46,
        }}
      />,
    );

    fireEvent.pointerEnter(screen.getByRole('button', { name: 'Front left tire: 46 psi' }).parentElement!, { pointerType: 'mouse' });

    expect(await screen.findByText('Tire Pressure Health')).toBeInTheDocument();
    expect(screen.getByText('Front left: 46 psi')).toBeInTheDocument();
    expect(screen.getByText('Target: 48 psi')).toBeInTheDocument();
    expect(screen.getByText('46+ psi')).toBeInTheDocument();
    expect(screen.getByText('43-45 psi')).toBeInTheDocument();
    expect(screen.getByText('<=42 psi')).toBeInTheDocument();
  });

  it('pulls the rear gate lock in only for real R2 artwork', () => {
    const status: VehicleStatus = {
      vehicle_id: 'vehicle-1',
      battery_level: 80,
      range_miles: 250,
      power_state: 'ready',
      charger_state: 'Disconnected',
      speed_mph: 0,
      latitude: null,
      longitude: null,
      is_online: true,
      last_updated: '2026-06-03T12:00:00Z',
      closure_liftgate_closed: true,
    };
    // The rear gate badge reads its position from the frame, which is centered by the same number.
    const rearGateLeft = () => {
      expect(screen.getByLabelText('Liftgate: closed').closest('[class*="left-["]')?.className).toContain('left-[var(--overview-rear-badge-x)]');
      const frame = screen.getByTestId('overview-vehicle-art-frame');
      return { left: frame.style.getPropertyValue('--overview-rear-badge-x'), transform: frame.style.transform };
    };

    const r2 = renderPanel(<CurrentVehicleStatePanel images={images} vehicleModel="R2" status={status} />);
    expect(rearGateLeft()).toEqual({ left: '8.8%', transform: 'translateX(-5.4%)' });
    r2.unmount();

    const r1s = renderPanel(<CurrentVehicleStatePanel images={images} vehicleModel="R1S" status={status} />);
    expect(rearGateLeft()).toEqual({ left: '4%', transform: 'translateX(-3%)' });
    r1s.unmount();

    renderPanel(<CurrentVehicleStatePanel images={images} vehicleModel="R2" isDemoVehicle status={status} />);
    expect(rearGateLeft()).toEqual({ left: '4%', transform: 'translateX(-3%)' });
  });
});
