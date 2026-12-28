import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ChargeSessionRow } from '../../../../packages/ui/src/tables/chargingColumns';

vi.mock('@riviamigo/ui/primitives', async () => {
  const m = await import('./mockPrimitives');
  return m;
});

const sessions: ChargeSessionRow[] = Array.from({ length: 39 }, (_, index) => ({
  id: `charge-${index + 1}`,
  started_at: `2024-01-${String((index % 28) + 1).padStart(2, '0')}T00:00:00Z`,
  session_day_local: null,
  duration_min: 60,
  energy_added_kwh: 40 + index,
  soc_start: 20,
  soc_end: 80,
  peak_power_kw: 11,
  cost_usd: 10,
  charger_type: 'ac_l2',
  location_name: `Home ${index + 1}`,
  network_vendor: null,
  range_added_km: null,
  is_free_session: false,
  is_rivian_network: false,
  rivian_paid_total: null,
}));

const hooks = vi.hoisted(() => ({ request: vi.fn(), layouts: {} as Record<string, unknown> }));

vi.mock('@riviamigo/hooks', () => ({
  useChargeSessions: (...args: unknown[]) => {
    hooks.request(...args);
    return { data: { items: sessions, total: 39, page: 1, per_page: args[4] }, isLoading: false };
  },
  useUserPreferences: () => ({ data: { table_layouts: hooks.layouts }, fetchStatus: 'idle' }),
}));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
}));

import { ChargingTableWidget } from '../../../../packages/dashboards/src/widgets/table/ChargingTableWidget';
import type { ChartBarFilter } from '../../../../packages/dashboards/src/widgets/table/chartBarFilter';
import { getWidget } from '../../../../packages/dashboards/src/registry';

describe('ChargingTableWidget', () => {
  it('names the day picked in Daily Charge Sessions and clears it', () => {
    const setChargeBarFilter = vi.fn();
    const show = (chargeBarFilter: ChartBarFilter | null) => (
      <ChargingTableWidget
        instance={{} as never}
        ctx={{ vehicleId: 'vehicle-1', from: '2024-01-01', to: '2024-01-31', chargeBarFilter, setChargeBarFilter }}
      />
    );
    const { rerender } = render(show({ period: 'day', picked: '2024-01-09', zoom: null }));
    expect(hooks.request.mock.lastCall?.slice(1, 3)).toEqual(['2024-01-01', '2024-01-31']);
    expect(hooks.request.mock.lastCall?.[6]).toBe('2024-01-09');
    fireEvent.click(screen.getByRole('button', { name: 'Clear Jan 9, 2024 filter' }));
    expect(setChargeBarFilter).toHaveBeenCalledWith(null);

    rerender(show({ period: 'day', picked: null, zoom: { from: '2024-01-09', to: '2024-01-11' } }));
    expect(screen.getByRole('button', { name: 'Clear Jan 9, 2024 to Jan 11, 2024 filter' })).toBeInTheDocument();
    expect(hooks.request.mock.lastCall?.[1]).toMatch(/^2024-01-09T/);
    expect(hooks.request.mock.lastCall?.[2]).toMatch(/^2024-01-1[12]T.*999999Z$/);
    expect(hooks.request.mock.lastCall?.[6]).toBeNull();
    rerender(show(null));
    expect(screen.queryByRole('button', { name: /^Clear .* filter$/ })).toBeNull();
  });

  it('renders every session for a 100-row desktop page', () => {
    const { container } = render(
      <ChargingTableWidget
        instance={{} as never}
        ctx={{ vehicleId: 'vehicle-1', from: '2024-01-01', to: '2024-01-31' }}
      />,
    );

    const rowsPerPage = screen.getByRole('combobox', { name: 'Charging sessions per page' });
    expect(rowsPerPage).toHaveValue('15');
    expect(screen.getByRole('option', { name: '100' })).toBeInTheDocument();
    fireEvent.change(rowsPerPage, { target: { value: '100' } });
    expect(rowsPerPage).toHaveValue('100');
    expect(screen.getByText('Page 1 of 1 · 39 sessions')).toBeInTheDocument();

    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(40);
    expect(container.firstElementChild).toHaveClass('!h-auto');
  });

  it('sends the sort to the API and starts again from page 1', () => {
    render(<ChargingTableWidget instance={{} as never} ctx={{ vehicleId: 'vehicle-1', from: null, to: null }} />);
    const lastRequest = () => {
      const args = hooks.request.mock.lastCall ?? [];
      return { page: args[3], sort: args[7] };
    };
    expect(lastRequest()).toEqual({ page: 1, sort: { by: 'started_at', direction: 'desc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(lastRequest().page).toBe(2);

    hooks.request.mockClear();
    fireEvent.click(screen.getByRole('columnheader', { name: 'Delivered' }));
    expect(lastRequest()).toEqual({ page: 1, sort: { by: 'delivered_kwh', direction: 'desc' } });
    // Page 2 is never requested in the new order.
    expect(hooks.request.mock.calls.every((args) => args[3] === 1)).toBe(true);
    // The rows stay in the order the API sent them.
    expect(within(screen.getAllByRole('row')[1]!).getByText('Home 1')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('columnheader', { name: 'Location' }));
    expect(lastRequest().sort).toEqual({ by: 'delivered_kwh', direction: 'desc' });
  });

  it('applies the saved layout and scrolls sideways when the columns need more room', async () => {
    // The last table's sort goes a tick after it does.
    await new Promise((done) => { window.setTimeout(done, 5); });
    hooks.layouts = {
      'charging-sessions': {
        columns: [{ id: 'cost_usd', visible: true }, { id: 'started_at', visible: true }, { id: 'network_vendor', visible: true }],
        sort: { column_id: 'cost_usd', desc: true },
      },
    };
    render(<ChargingTableWidget instance={{} as never} ctx={{ vehicleId: 'vehicle-1', from: null, to: null }} />);
    hooks.layouts = {};
    expect(screen.getAllByRole('columnheader')[0]).toHaveTextContent('Cost');
    expect(screen.getByRole('columnheader', { name: 'Network' })).toBeInTheDocument();
    expect(hooks.request.mock.lastCall?.[7]).toEqual({ by: 'cost_usd', direction: 'desc' });
    const table = screen.getByRole('table');
    expect(table.style.minWidth).toBe('68rem');
    expect(table.parentElement).toHaveClass('overflow-x-auto');
    expect(table.parentElement).not.toHaveClass('overflow-x-hidden');
  });

  it('asks the dashboard grid to grow its rows to hold every row it shows', () => {
    expect(getWidget('custom', 'charging.sessions.table')?.growsToFit).toBe(true);
  });

  it('shows delivered and into-battery energy separately, marking an estimate', () => {
    const [first, second] = [sessions[0]!, sessions[1]!];
    sessions[0] = {
      ...sessions[0]!, energy_added_kwh: 9, delivered_kwh: 9, into_battery_kwh: 8.1,
      estimated_battery_kwh: 7.9, energy_source: 'parallax',
    };
    sessions[1] = {
      ...sessions[1]!, energy_added_kwh: 7.9, delivered_kwh: null, into_battery_kwh: null,
      estimated_battery_kwh: 7.9, energy_source: 'soc_estimate',
    };
    render(<ChargingTableWidget instance={{} as never} ctx={{ vehicleId: 'vehicle-1', from: null, to: null }} />);
    const table = screen.getByRole('table');
    expect(within(table).getByRole('columnheader', { name: /Delivered/ })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: /Into Battery/ })).toBeInTheDocument();
    const [, rivianRow, estimateRow] = within(table).getAllByRole('row');
    expect(rivianRow).toHaveTextContent('9.0 kWh');
    expect(rivianRow).toHaveTextContent('8.1 kWh');
    expect(rivianRow).not.toHaveTextContent('≈');
    expect(estimateRow).toHaveTextContent('≈ 7.9 kWh');
    expect(within(estimateRow!).getByRole('button', { name: 'About this estimate' }).parentElement!.parentElement).toHaveTextContent('≈ 7.9 kWh');
    expect(within(rivianRow!).queryByRole('button', { name: 'About this estimate' })).not.toBeInTheDocument();
    sessions[0] = first;
    sessions[1] = second;
  });

  it('uses live fallbacks and pending cost for an active desktop row', () => {
    sessions[0] = {
      ...sessions[0]!, ended_at: null, energy_added_kwh: null, duration_min: null, soc_end: null,
      // The API sends this top-up's share; the live total counts the whole plug-in.
      peak_power_kw: null, cost_usd: null, delivered_kwh: 9.5, live_total_charged_kwh: 31.2, live_time_elapsed_seconds: 1200,
      live_soc_pct: 44, live_power_kw: 7.2, live_range_added_km: 31.4,
    };
    render(<ChargingTableWidget instance={{} as never} ctx={{ vehicleId: 'vehicle-1', from: null, to: null }} />);

    const table = screen.getByRole('table');
    expect(within(table).getByText('9.5 kWh · Live')).toBeInTheDocument();
    expect(table).not.toHaveTextContent('31.2 kWh');
    expect(within(table).getByText('20% → 44% · Live')).toBeInTheDocument();
    expect(within(table).getByText('20m · Live')).toBeInTheDocument();
    expect(within(table).getByText('Pending')).toBeInTheDocument();
  });

  it('uses live fallbacks on the mobile session card', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as MediaQueryList);
    sessions[0] = { ...sessions[0]!, ended_at: null, energy_added_kwh: null, duration_min: null, delivered_kwh: 8.2, live_total_charged_kwh: 30.0, live_time_elapsed_seconds: 600, live_power_kw: 6.1, live_soc_pct: 35, soc_end: null, cost_usd: null };
    render(<ChargingTableWidget instance={{} as never} ctx={{ vehicleId: 'vehicle-1', from: null, to: null }} />);
    expect(screen.getByText('8.2 kWh delivered · Live')).toBeInTheDocument();
    expect(screen.getByText('10m · Live')).toBeInTheDocument();
    expect(screen.getByText('Power 6.1 kW')).toBeInTheDocument();
    // Meta items are spaced by the gap, so no standalone separator can be
    // left at the start or end of a wrapped line.
    const meta = screen.getByText('Power 6.1 kW').parentElement!;
    for (const item of Array.from(meta.children)) {
      expect(item.textContent?.trim()).not.toMatch(/^·|·$/);
    }
  });

  it('shows a Rivian-billed cost in its currency on the mobile session card', () => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as MediaQueryList);
    sessions[1] = { ...sessions[1]!, cost_usd: 18.5, cost_currency: 'CAD' };
    render(<ChargingTableWidget instance={{} as never} ctx={{ vehicleId: 'vehicle-1', from: null, to: null }} />);
    expect(screen.getByText('CA$18.50')).toBeInTheDocument();
  });
});
