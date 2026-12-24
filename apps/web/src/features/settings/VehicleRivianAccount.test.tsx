import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Vehicle } from '@riviamigo/types';
import { VehicleRivianAccountControl, isAuthorizedDriverAccount, rivianDriverControlNeeded } from './VehicleRivianAccount';

function vehicle(overrides: Partial<Vehicle> = {}): Vehicle {
  return {
    id: 'v1',
    display_name: 'Adventure Truck',
    rivian_vehicle_id: 'rivian-1',
    is_demo: false,
    rivian_access: null,
    rivian_access_reported: null,
    rivian_driver_declared: false,
    rivian_access_refused: false,
    ...overrides,
  } as Vehicle;
}

describe('rivianDriverControlNeeded', () => {
  it('is needed when Rivian refused to name the role, or a declaration is set', () => {
    expect(rivianDriverControlNeeded(vehicle({ rivian_access_refused: true }))).toBe(true);
    expect(rivianDriverControlNeeded(vehicle({ rivian_driver_declared: true, rivian_access: 'driver' }))).toBe(true);
  });

  it('is not needed when nothing was refused or declared', () => {
    expect(rivianDriverControlNeeded(vehicle())).toBe(false);
  });

  it('is not needed once Rivian reports a role, whatever else is set', () => {
    expect(rivianDriverControlNeeded(vehicle({ rivian_access_reported: 'owner', rivian_access: 'owner', rivian_access_refused: true }))).toBe(false);
    expect(rivianDriverControlNeeded(vehicle({ rivian_access_reported: 'driver', rivian_access: 'driver', rivian_driver_declared: true }))).toBe(false);
  });

  it('is never needed on a demo vehicle', () => {
    expect(rivianDriverControlNeeded(vehicle({ is_demo: true, rivian_access_refused: true }))).toBe(false);
  });
});

describe('isAuthorizedDriverAccount', () => {
  it('follows the role Riviamigo acts on', () => {
    expect(isAuthorizedDriverAccount(vehicle({ rivian_access: 'driver' }))).toBe(true);
    expect(isAuthorizedDriverAccount(vehicle({ rivian_access: 'owner' }))).toBe(false);
    expect(isAuthorizedDriverAccount(vehicle())).toBe(false);
  });
});

describe('VehicleRivianAccountControl', () => {
  it('labels the switch Authorized Driver and reports changes', () => {
    const onChange = vi.fn();
    render(<VehicleRivianAccountControl vehicleId="v1" checked={false} onChange={onChange} />);
    const driverSwitch = screen.getByRole('switch', { name: 'Authorized Driver' });
    expect(driverSwitch).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(driverSwitch);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('keeps the explanation out of the page and in a tooltip behind the info icon', () => {
    render(<VehicleRivianAccountControl vehicleId="v1" checked onChange={vi.fn()} />);
    expect(screen.queryByText(/Rivian didn’t say which role this account has/)).not.toBeInTheDocument();
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    act(() => screen.getByRole('button', { name: 'About the Authorized Driver setting' }).focus());
    const tooltip = screen.getByRole('tooltip');
    expect(tooltip).toHaveTextContent('Authorized Driver account');
    expect(tooltip).toHaveTextContent('Rivian didn’t say which role this account has.');
    expect(tooltip).toHaveTextContent('so the reads Rivian refuses drivers stop being reported as errors');
    expect(tooltip).toHaveTextContent('Riviamigo stops asking Rivian for charge history, home chargers and the charging schedule');
  });
});
