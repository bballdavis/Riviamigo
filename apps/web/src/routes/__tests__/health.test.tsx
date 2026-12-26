import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@riviamigo/ui/primitives', async () => {
  const m = await import('../../test/mockPrimitives');
  return m;
});

const navigateMock = vi.hoisted(() => vi.fn());
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => navigateMock,
}));

const healthPageMocks = vi.hoisted(() => ({
  auth: {
    defaultVehicleId: 'veh-1' as string | null,
    activeVehicleId: null as string | null,
    setActiveVehicleId: vi.fn(),
  },
  vehicles: [
    { id: 'veh-1', display_name: 'Truck', model: 'R1T' },
    { id: 'demo-v1', display_name: 'Demo R1T', model: 'R1T' },
  ],
  imagesByVehicleId: {
    'veh-1': {
      all: [
        {
          placement: 'side',
          design: 'light',
          size: null,
          resolution: null,
          url: 'https://example.com/three_quarter_light.png',
        },
      ],
      side: { light: 'https://example.com/side.png', dark: null },
    },
    'demo-v1': {
      all: [
        {
          placement: 'side',
          design: 'light',
          size: null,
          resolution: null,
          url: 'https://example.com/demo-side.png',
        },
      ],
      side: { light: 'https://example.com/demo-side.png', dark: null },
    },
  } as Record<string, any>,
}));

const healthDataBase: any = {
  vehicle_id: 'veh-1',
  vehicle: { name: 'Truck', model: 'R1T', trim: 'Adventure', vin: 'VIN123' },
  generated_at: '2026-05-30T01:00:00Z',
  runtime: {
    is_online: true,
    last_event_at: '2026-05-30T01:00:00Z',
    worker_health: 'connected',
    worker_health_msg: null,
    auth_state: 'authorized',
    auth_reason_code: null,
    updated_at: '2026-05-30T01:00:00Z',
  },
  latest: {
    ts: '2026-05-30T01:00:00Z',
    twelve_volt_health: 'normal',
    hv_thermal_event: 'none',
    ota_current_version: '2026.10.2',
    ota_available_version: null,
    ota_status: 'idle',
    ota_current_status: 'idle',
    is_online: true,
  },
  tires: {
    ts: '2026-05-30T01:00:00Z',
    tire_fl_psi: 48,
    tire_fr_psi: 48,
    tire_rl_psi: 50,
    tire_rr_psi: 50,
    tire_fl_status: 'normal',
    tire_fr_status: 'normal',
    tire_rl_status: 'normal',
    tire_rr_status: 'normal',
  },
  closures: {
    ts: '2026-05-30T01:00:00Z',
    closure_frunk_closed: true,
    closure_liftgate_closed: true,
    closure_tailgate_closed: null,
    door_front_left_closed: true,
    door_front_right_closed: true,
    door_rear_left_closed: true,
    door_rear_right_closed: true,
  },
  current_software_version: '2026.10.2',
  ota_release_notes_url: 'https://example.com/release',
  software_history: [
    { version: '2026.10.2', installed_at: '2026-05-10T00:00:00Z', observed_until: null },
    {
      version: '2026.10.2',
      installed_at: '2026-05-01T00:00:00Z',
      observed_until: '2026-05-09T00:00:00Z',
    },
  ],
  thermal_events_30d: 123,
};

const statusBase = {
  closure_motion: {} as Record<string, 'opening' | 'closing'>,
  closure_tailgate_closed: true,
  brake_fluid_low: null,
  wiper_fluid_low: false,
  service_mode: false,
  alarm_active: false,
  gear_guard_locked: true,
  charge_port_open: false,
  charger_derate_active: false,
  defrost_active: false,
  cabin_precon_status: 'off',
  tire_fl_psi: 48,
  tire_fr_psi: 48,
  tire_rl_psi: 50,
  tire_rr_psi: 50,
  tire_fl_status: 'normal',
  tire_fr_status: 'normal',
  tire_rl_status: 'normal',
  tire_rr_status: 'normal',
  tire_fl_valid: true,
  tire_fr_valid: true,
  tire_rl_valid: true,
  tire_rr_valid: true,
  closure_frunk_closed: true,
  closure_liftgate_closed: true,
  door_front_left_closed: true,
  door_front_right_closed: true,
  door_rear_left_closed: true,
  door_rear_right_closed: true,
  field_availability: {
    brake_fluid_low: {
      ever_seen: false,
      last_seen_at: null,
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'never_seen',
      reason_code: 'never_seen',
    },
    wiper_fluid_low: {
      ever_seen: true,
      last_seen_at: '2026-05-30T01:00:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'current',
      reason_code: null,
    },
    service_mode: {
      ever_seen: true,
      last_seen_at: '2026-05-30T01:00:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'current',
      reason_code: null,
    },
    alarm_active: {
      ever_seen: true,
      last_seen_at: '2026-05-30T01:00:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'current',
      reason_code: null,
    },
    gear_guard_locked: {
      ever_seen: true,
      last_seen_at: '2026-05-29T22:00:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'historical',
      reason_code: 'missing_recent_payload',
    },
    gear_guard_video_status: {
      ever_seen: false,
      last_seen_at: null,
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'never_seen',
      reason_code: 'never_seen',
    },
    charge_port_open: {
      ever_seen: true,
      last_seen_at: '2026-05-30T01:00:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'current',
      reason_code: null,
    },
    charger_derate_active: {
      ever_seen: true,
      last_seen_at: '2026-05-30T01:00:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'current',
      reason_code: null,
    },
    defrost_active: {
      ever_seen: true,
      last_seen_at: '2026-05-30T01:00:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'current',
      reason_code: null,
    },
    cabin_precon_status: {
      ever_seen: true,
      last_seen_at: '2026-05-29T23:30:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'historical',
      reason_code: 'missing_recent_payload',
    },
    cabin_precon_type: {
      ever_seen: false,
      last_seen_at: null,
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'never_seen',
      reason_code: 'never_seen',
    },
    tire_fl_psi: {
      ever_seen: true,
      last_seen_at: '2026-05-29T23:30:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'historical',
      reason_code: 'missing_recent_payload',
    },
    tire_fr_psi: {
      ever_seen: true,
      last_seen_at: '2026-05-29T23:30:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'historical',
      reason_code: 'missing_recent_payload',
    },
    tire_rl_psi: {
      ever_seen: true,
      last_seen_at: '2026-05-29T23:30:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'historical',
      reason_code: 'missing_recent_payload',
    },
    tire_rr_psi: {
      ever_seen: true,
      last_seen_at: '2026-05-29T23:30:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'historical',
      reason_code: 'missing_recent_payload',
    },
    tire_fl_status: {
      ever_seen: true,
      last_seen_at: '2026-05-29T23:30:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'historical',
      reason_code: 'missing_recent_payload',
    },
    tire_fr_status: {
      ever_seen: true,
      last_seen_at: '2026-05-29T23:30:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'historical',
      reason_code: 'missing_recent_payload',
    },
    tire_rl_status: {
      ever_seen: true,
      last_seen_at: '2026-05-29T23:30:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'historical',
      reason_code: 'missing_recent_payload',
    },
    tire_rr_status: {
      ever_seen: true,
      last_seen_at: '2026-05-29T23:30:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'historical',
      reason_code: 'missing_recent_payload',
    },
    tire_fl_valid: {
      ever_seen: true,
      last_seen_at: '2026-05-30T01:00:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'current',
      reason_code: null,
    },
    tire_fr_valid: {
      ever_seen: true,
      last_seen_at: '2026-05-30T01:00:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'current',
      reason_code: null,
    },
    tire_rl_valid: {
      ever_seen: true,
      last_seen_at: '2026-05-30T01:00:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'current',
      reason_code: null,
    },
    tire_rr_valid: {
      ever_seen: true,
      last_seen_at: '2026-05-30T01:00:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'current',
      reason_code: null,
    },
    tire_pressure_status: {
      ever_seen: true,
      last_seen_at: '2026-05-29T23:30:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'historical',
      reason_code: 'missing_recent_payload',
    },
    closure_tailgate_closed: {
      ever_seen: true,
      last_seen_at: '2026-05-29T22:00:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'historical',
      reason_code: 'missing_recent_payload',
    },
    closure_frunk_closed: {
      ever_seen: true,
      last_seen_at: '2026-05-30T01:00:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'current',
      reason_code: null,
    },
    closure_liftgate_closed: {
      ever_seen: true,
      last_seen_at: '2026-05-30T01:00:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'current',
      reason_code: null,
    },
    door_front_left_closed: {
      ever_seen: true,
      last_seen_at: '2026-05-30T01:00:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'current',
      reason_code: null,
    },
    door_front_right_closed: {
      ever_seen: true,
      last_seen_at: '2026-05-30T01:00:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'current',
      reason_code: null,
    },
    door_rear_left_closed: {
      ever_seen: true,
      last_seen_at: '2026-05-30T01:00:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'current',
      reason_code: null,
    },
    door_rear_right_closed: {
      ever_seen: true,
      last_seen_at: '2026-05-30T01:00:00Z',
      latest_event_at: '2026-05-30T01:00:00Z',
      availability: 'current',
      reason_code: null,
    },
  },
};

const mockUseVehicleHealth = vi.fn((vehicleId?: string | null) => ({
  data: {
    ...healthDataBase,
    vehicle_id: vehicleId ?? 'veh-1',
    vehicle: {
      ...healthDataBase.vehicle,
      name: vehicleId === 'demo-v1' ? 'Demo R1T' : 'Truck',
    },
  },
  isLoading: false,
}));
const mockUseCurrentVehicleStatus = vi.fn((_vehicleId?: string | null) => ({ data: statusBase }));
const mockUseTelemetryLanes = vi.fn((_vehicleId?: string | null, _query?: unknown) => ({
  data: undefined,
  isLoading: false,
}));
const mockUseQuery = vi.fn(({ queryKey }: { queryKey: unknown[] }) => ({
  data: healthPageMocks.imagesByVehicleId[String(queryKey[2])] ?? null,
}));

vi.mock('@riviamigo/hooks', () => ({
  queryKeys: {
    vehicle: {
      images: (vehicleId: string | null) => ['vehicles', 'images', vehicleId],
    },
  },
  useAuth: () => healthPageMocks.auth,
  AuthenticatedVehicleArtwork: ({
    source,
    fallbackSource,
    alt,
    className,
  }: {
    source: string | null;
    fallbackSource?: string | null;
    alt: string;
    className?: string;
  }) => <img src={source ?? fallbackSource ?? undefined} alt={alt} className={className} />,
  useResolvedVehicleSelection: () => ({
    authReady: true,
    effectiveVehicleId:
      healthPageMocks.auth.activeVehicleId ??
      healthPageMocks.auth.defaultVehicleId ??
      healthPageMocks.vehicles[0]?.id ??
      null,
    vehicleSelectionReady: true,
    vehicles: healthPageMocks.vehicles,
  }),
  useVehicleHealth: (vehicleId?: string | null) => mockUseVehicleHealth(vehicleId),
  useCurrentVehicleStatus: (vehicleId?: string | null) => mockUseCurrentVehicleStatus(vehicleId),
  useTelemetryLanes: (vehicleId?: string | null, query?: unknown) =>
    mockUseTelemetryLanes(vehicleId, query),
  resolveVehicleArtwork: (images: any, model: string | null | undefined) => {
    const normalized = (model ?? '').toLowerCase();
    const vehicleModel = normalized.includes('r1s')
      ? 'r1s'
      : normalized.includes('r1t')
        ? 'r1t'
        : normalized.includes('r2s')
          ? 'r2s'
          : null;
    const all = images?.all ?? [];
    const text = (image: any) =>
      `${image.placement ?? ''} ${image.url ?? ''} ${JSON.stringify(image.metadata ?? {})}`.toLowerCase();
    const hero =
      all.find(
        (image: any) =>
          text(image).includes('health-hero') && !text(image).includes('health-hero-fallback')
      ) ??
      all.find(
        (image: any) =>
          text(image).includes('three-quarter') || text(image).includes('three_quarter')
      );
    const side = images?.side?.light
      ? { url: images.side.light }
      : all.find(
          (image: any) =>
            String(image.placement).toLowerCase() === 'side' && !text(image).includes('charg')
        );
    const taggedFallback = all.find((image: any) => text(image).includes('health-hero-fallback'));
    const front = images?.front?.light
      ? { url: images.front.light }
      : all.find((image: any) => String(image.placement).toLowerCase().includes('front'));
    return {
      light: hero?.url ?? side?.url ?? taggedFallback?.url ?? front?.url ?? null,
      dark: hero?.url ?? side?.url ?? taggedFallback?.url ?? front?.url ?? null,
      fallback: vehicleModel ? `/vehicle-images/fallbacks/${vehicleModel}/health.webp` : null,
    };
  },
  api: { vehicleImages: vi.fn() },
}));

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>();
  return { ...actual, useQuery: (options: { queryKey: unknown[] }) => mockUseQuery(options) };
});

vi.mock('../../components/layout/AppLayout', () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../components/layout/AuthGuard', () => ({
  AuthGuard: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { healthRoute } from '../health';

const HealthContent = healthRoute.options.component as React.ComponentType;

describe('/vehicle-health page cleanup', () => {
  beforeEach(() => {
    healthPageMocks.auth.defaultVehicleId = 'veh-1';
    healthPageMocks.auth.activeVehicleId = null;
    healthPageMocks.auth.setActiveVehicleId.mockReset();
    healthPageMocks.imagesByVehicleId['veh-1'] = {
      all: [
        {
          placement: 'side',
          design: 'light',
          size: null,
          resolution: null,
          url: 'https://example.com/three_quarter_light.png',
        },
      ],
      side: { light: 'https://example.com/side.png', dark: null },
    };
    healthPageMocks.imagesByVehicleId['demo-v1'] = {
      all: [
        {
          placement: 'side',
          design: 'light',
          size: null,
          resolution: null,
          url: 'https://example.com/demo-side.png',
        },
      ],
      side: { light: 'https://example.com/demo-side.png', dark: null },
    };
    mockUseVehicleHealth.mockClear();
    mockUseCurrentVehicleStatus.mockClear();
    mockUseTelemetryLanes.mockClear();
    mockUseQuery.mockClear();
  });

  it('uses the vehicle health dashboard path', () => {
    expect((healthRoute.options as { path?: string }).path).toBe('/vehicle-health');
  });

  it('renders the hero three-quarter image and software release notes link with no fake update banner', () => {
    healthPageMocks.imagesByVehicleId['veh-1'] = {
      all: [
        {
          placement: 'side',
          design: 'light',
          size: null,
          resolution: null,
          url: 'https://example.com/side.png',
        },
        {
          placement: 'front_side',
          design: 'light',
          size: null,
          resolution: null,
          url: 'https://example.com/three-quarter.png',
          metadata: { angle: '3/4' },
        },
      ],
      side: { light: 'https://example.com/side.png', dark: null },
    };
    render(<HealthContent />);
    const image = screen.getByAltText('Vehicle three-quarter view');
    expect(image).toHaveAttribute('src', 'https://example.com/three-quarter.png');
    // One link on the Software panel, one in the Software card's update block.
    expect(screen.getAllByRole('link', { name: 'Release notes' })).toHaveLength(2);
    expect(screen.queryByText(/Update .* available/)).not.toBeInTheDocument();
  });

  it('falls back to plain side art before front hero art when no three-quarter image exists', () => {
    healthPageMocks.imagesByVehicleId['veh-1'] = {
      all: [
        {
          placement: 'side',
          design: 'light',
          size: null,
          resolution: null,
          url: 'https://example.com/side.png',
          metadata: { app_usage: ['health-hero-fallback'] },
        },
        {
          placement: 'front',
          design: 'light',
          size: null,
          resolution: null,
          url: 'https://example.com/front.png',
          metadata: { app_usage: ['health-hero-fallback'] },
        },
      ],
      front: { light: 'https://example.com/front.png', dark: null },
      side: { light: 'https://example.com/side.png', dark: null },
    };
    render(<HealthContent />);
    const image = screen.getByAltText('Vehicle three-quarter view');
    expect(image).toHaveAttribute('src', 'https://example.com/side.png');
  });

  it('uses packaged health artwork when the image query returns no usable image', () => {
    healthPageMocks.imagesByVehicleId['veh-1'] = null;

    render(<HealthContent />);

    expect(screen.getByAltText('Vehicle three-quarter view')).toHaveAttribute(
      'src',
      '/vehicle-images/fallbacks/r1t/health.webp'
    );
  });

  it('shows update banner when a real update version exists', () => {
    mockUseVehicleHealth.mockReturnValueOnce({
      data: {
        ...healthDataBase,
        latest: { ...healthDataBase.latest, ota_available_version: '2026.11.0' },
      },
      isLoading: false,
    });
    render(<HealthContent />);
    expect(screen.getByText('2026.11.0 available')).toBeInTheDocument();
  });

  it('shows an update in progress with its percent on the Software panel and card', () => {
    mockUseVehicleHealth.mockReturnValueOnce({
      data: {
        ...healthDataBase,
        latest: { ...healthDataBase.latest, ota_available_version: '2026.11.0', ota_status: 'Downloading', ota_download_progress: 42 },
      },
      isLoading: false,
    });
    render(<HealthContent />);
    // The panel badge and the card headline.
    expect(screen.getAllByText('Downloading 42%')).toHaveLength(2);
    expect(within(screen.getByTestId('software-update')).getByRole('progressbar', { name: 'Downloading' })).toHaveAttribute(
      'aria-valuenow',
      '42'
    );
  });

  it('uses the active session vehicle when health is pointed at a demo truck', () => {
    healthPageMocks.auth.activeVehicleId = 'demo-v1';
    render(<HealthContent />);
    expect(mockUseVehicleHealth).toHaveBeenLastCalledWith('demo-v1');
    expect(screen.getByRole('heading', { level: 2, name: 'Demo R1T' })).toBeInTheDocument();
    expect(screen.getByAltText('Vehicle three-quarter view')).toHaveAttribute(
      'src',
      'https://example.com/demo-side.png'
    );
  });

  it('uses the first accessible vehicle when the user has no default vehicle', () => {
    healthPageMocks.auth.defaultVehicleId = null;
    render(<HealthContent />);

    expect(mockUseVehicleHealth).toHaveBeenLastCalledWith('veh-1');
  });

  it('renders a vehicle picker and routes selection changes through the session vehicle setter', () => {
    render(<HealthContent />);
    const picker = screen.getByLabelText('Select vehicle');
    expect(picker).toBeInTheDocument();
    fireEvent.change(picker, { target: { value: 'demo-v1' } });
    expect(healthPageMocks.auth.setActiveVehicleId).toHaveBeenCalledWith('demo-v1');
  });

  it('shows the tire reading timestamp beside the tire pressure title', () => {
    render(<HealthContent />);

    const lastUpdated = screen.getByTestId('tire-reading-updated');
    expect(lastUpdated).toHaveTextContent('Updated:');
    expect(lastUpdated).toHaveTextContent('May 30, 2026');
    expect(lastUpdated).not.toHaveTextContent('Last');
    expect(lastUpdated).not.toHaveTextContent('48–50 psi');
  });

  it('uses tailgate fallback from current status and renders the Doors and Windows section', () => {
    render(<HealthContent />);
    expect(screen.getByText('Doors and Windows')).toBeInTheDocument();
    expect(screen.getByText('Tailgate')).toBeInTheDocument();
    expect(screen.getAllByText('Closed').length).toBeGreaterThan(0);
    expect(screen.getByTestId('closure-icon-closure_frunk_closed')).toHaveAttribute(
      'data-closure-kind',
      'gate'
    );
    expect(screen.getByTestId('closure-icon-door_front_left_closed')).toHaveAttribute(
      'data-closure-kind',
      'door'
    );
    expect(
      screen.getByTestId('closure-icon-door_front_left_closed').querySelector('svg')
    ).not.toHaveStyle({
      transform: 'scaleX(-1)',
    });
    expect(
      screen.getByTestId('closure-icon-door_front_right_closed').querySelector('svg')
    ).toHaveStyle({
      transform: 'scaleX(-1)',
    });
  });

  it('renders tire readings as sensor chips with the available pressure history', () => {
    mockUseTelemetryLanes.mockReturnValueOnce({
      data: {
        spine: ['2026-05-29T01:00:00Z', '2026-05-30T01:00:00Z'],
        lanes: {
          health: {
            numeric: {
              tire_fl_psi: [46, 48],
              tire_fr_psi: [47, 48],
              tire_rl_psi: [49, 50],
              tire_rr_psi: [48, 50],
            },
          },
        },
      },
      isLoading: false,
    } as any);

    render(<HealthContent />);

    expect(screen.getAllByTestId('sensor-chip')).toHaveLength(4);
    expect(screen.queryAllByTestId('sensor-sprite-layer')).toHaveLength(0);
    expect(screen.queryByText(/30-day history|observation|No history/)).not.toBeInTheDocument();
    expect(screen.getAllByText('48.0 psi')).toHaveLength(2);
    expect(mockUseTelemetryLanes).not.toHaveBeenCalled();
  });

  it('names the target and the low tires on the Tire Pressure card and its Check badge', () => {
    const lowStatus = {
      ...statusBase,
      tire_fl_psi: 43,
      tire_fr_psi: 43,
      tire_rl_psi: 43,
      tire_rr_psi: 43,
    };
    mockUseCurrentVehicleStatus.mockImplementation(() => ({ data: lowStatus }));
    const [vehicle] = healthPageMocks.vehicles;
    Object.assign(vehicle!, { target_tire_pressure_psi: 48 });
    try {
      render(<HealthContent />);
      expect(screen.getByTestId('health-tile-tires')).toHaveAccessibleName('Tires: Check');
      const badge = screen.getByRole('button', {
        name: 'Check: All four tires are below the 48 psi target (43.0 psi).',
      });
      expect(badge).toBeInTheDocument();
      const note = screen.getByTestId('tire-target-note');
      expect(note).toHaveTextContent('Target pressure 48 psi');
      expect(note).not.toHaveTextContent('below target');
      const cards = screen.getAllByTestId('sensor-chip');
      expect(cards).toHaveLength(4);
      for (const card of cards) {
        expect(within(card).getByTestId('tire-badge')).toHaveTextContent('5.0 low');
      }
      for (const id of [
        'health-signal-freshness',
        'health-12v-battery',
        'health-hv-thermal',
        'health-tire-pressure',
      ]) {
        expect(document.getElementById(id)).toHaveAttribute('tabindex', '-1');
      }
    } finally {
      delete (vehicle as { target_tire_pressure_psi?: number }).target_tire_pressure_psi;
      mockUseCurrentVehicleStatus.mockImplementation(() => ({ data: statusBase }));
    }
  });

  it('puts each tire warning in that tire card, and marks the others OK', () => {
    mockUseCurrentVehicleStatus.mockImplementation(() => ({
      data: { ...statusBase, tire_fl_psi: 40, tire_fr_psi: 36.6, tire_rl_psi: 40, tire_rr_psi: 40 },
    }));
    try {
      render(<HealthContent />);
      expect(screen.getAllByTestId('tire-badge').map((badge) => badge.textContent)).toEqual([
        'OK', '3.4 low', 'OK', 'OK',
      ]);
    } finally {
      mockUseCurrentVehicleStatus.mockImplementation(() => ({ data: statusBase }));
    }
  });

  it('gives all four status tiles an explanation target', () => {
    render(<HealthContent />);
    expect(screen.queryByTestId('tire-badge')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Collector: Connected' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '12V: Normal' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Thermal: No event' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tires: Normal' })).toBeInTheDocument();
    expect(screen.getByTestId('tire-target-note')).toHaveTextContent('Target pressure 40 psi');
  });

  it('puts the tire target in a chip with a Change button that opens the vehicle in Settings', () => {
    const vehicle = healthPageMocks.vehicles[0] as { membership_role?: string };
    vehicle.membership_role = 'owner';
    navigateMock.mockClear();
    try {
      render(<HealthContent />);
      const chip = screen.getByTestId('tire-target-chip');
      expect(chip).toHaveTextContent('Target pressure 40 psi');
      fireEvent.click(within(chip).getByRole('button', { name: 'Change the target tire pressure in Settings' }));
      expect(navigateMock).toHaveBeenCalledWith({ to: '/settings', search: { edit: 'veh-1' } });
    } finally {
      delete vehicle.membership_role;
    }
  });

  it('names where the tire target lives, without a button, for a viewer who cannot edit the vehicle', () => {
    render(<HealthContent />);
    const chip = screen.getByTestId('tire-target-chip');
    expect(within(chip).queryByRole('button')).not.toBeInTheDocument();
    expect(chip).toHaveTextContent('Settings > Vehicles');
  });

  it('shows live opening and closing motion on closure badges', () => {
    mockUseCurrentVehicleStatus.mockReturnValueOnce({
      data: {
        ...statusBase,
        closure_frunk_closed: false,
        door_front_left_closed: false,
        closure_motion: {
          closure_frunk_closed: 'closing',
          door_front_left_closed: 'opening',
        },
      },
    });

    render(<HealthContent />);

    expect(screen.getByText('Closing…')).toBeInTheDocument();
    expect(screen.getByTestId('closure-card-front_left')).toHaveTextContent('Door opening…');
  });

  describe('Doors and Windows', () => {
    const at = '2026-12-01T14:00:00Z';
    const FIELDS = {
      closure_frunk_closed: true, closure_liftgate_closed: true,
      door_front_left_closed: true, door_front_right_closed: true, door_rear_left_closed: true, door_rear_right_closed: true,
      window_fl_closed: true, window_fr_closed: true, window_rl_closed: true, window_rr_closed: true,
    };
    const LOCKS = {
      closure_frunk_locked: true, closure_liftgate_locked: true,
      door_front_left_locked: true, door_front_right_locked: true, door_rear_left_locked: true, door_rear_right_locked: true,
    };
    const show = (over: Record<string, unknown> = {}, model = 'R1S') => {
      const values = { ...FIELDS, ...LOCKS, ...over };
      mockUseVehicleHealth.mockReturnValue({ data: { ...healthDataBase, vehicle: { ...healthDataBase.vehicle, model }, closures: null }, isLoading: false });
      mockUseCurrentVehicleStatus.mockReturnValue({
        data: {
          vehicle_id: 'veh-1', ...values,
          field_availability: Object.fromEntries(Object.keys(values).filter((field) => field.endsWith('_closed')).map((field) => [field, {
            ever_seen: true, last_seen_at: at, latest_event_at: at, availability: 'historical', reason_code: 'missing_recent_payload',
          }])),
        } as unknown as typeof statusBase,
      });
      render(<HealthContent />);
    };
    const explain = (id: string) => {
      fireEvent.pointerEnter(screen.getByTestId(`closure-card-${id}`).parentElement!, { pointerType: 'mouse' });
      return screen.getByRole('tooltip');
    };
    beforeEach(() => vi.spyOn(performance, 'now').mockReturnValue(1e9));
    afterEach(() => {
      vi.restoreAllMocks();
      mockUseVehicleHealth.mockReturnValue({ data: healthDataBase, isLoading: false });
      mockUseCurrentVehicleStatus.mockReturnValue({ data: statusBase });
    });

    it('shows the door and the window on each door card, and one badge on the gates', () => {
      show({ window_fl_closed: false, window_rr_closed: null });
      expect(within(screen.getByTestId('closure-grid')).getAllByRole('button')).toHaveLength(6);
      expect(screen.getByTestId('closure-card-front_left')).toHaveAccessibleName('Front left, Door closed, Window open');
      expect(screen.getByTestId('closure-card-front_right')).toHaveTextContent('Window closed');
      expect(screen.getByTestId('closure-card-rear_right')).toHaveTextContent('Window: no data');
      expect(screen.getByTestId('closure-card-frunk')).toHaveAccessibleName('Frunk, Closed');
    });

    it('stays Secured with windows open, and counts open doors only', () => {
      show({ window_fl_closed: false, window_fr_closed: false });
      expect(screen.getByText('Secured')).toBeInTheDocument();
      cleanup();
      show({ window_fl_closed: false, door_rear_left_closed: false });
      expect(screen.queryByText('Secured')).not.toBeInTheDocument();
      expect(screen.getByText('1 open')).toBeInTheDocument();
    });

    it('explains a vented window, a closed door, and the frunk', () => {
      show({ window_fl_closed: false });
      const vented = explain('front_left');
      expect(vented).toHaveTextContent('Window open');
      expect(vented).toHaveTextContent('The door is closed and locked. Rivian reports a vented window as \u201copen\u201d.');
      expect(vented).toHaveTextContent('DoorClosedLockLockedWindowOpen');
      expect(vented).toHaveTextContent('Nothing to do if you vented it on purpose.');
      expect(vented).toHaveTextContent('Last updated Dec 1, 2026');
      const closed = explain('front_right');
      expect(closed).toHaveTextContent('The door and its window are closed, and the door is locked.');
      expect(closed).toHaveTextContent('Nothing to do.');
      const frunk = explain('frunk');
      expect(frunk).toHaveTextContent('The front trunk under the hood. It is closed and locked.');
      expect(frunk).toHaveTextContent('LidClosedLockLocked');
      expect(frunk).toHaveTextContent('Nothing to do.');
      for (const id of ['liftgate', 'rear_left', 'rear_right']) expect(explain(id)).toHaveTextContent('Nothing to do.');
    });

    it.each([
      ['an open door', { door_front_left_closed: false }, 'Close it before driving.'],
      ['an unlocked door', { door_front_left_locked: false }, 'Lock the vehicle before you leave it.'],
      ['an unreported window', { window_fl_closed: null }, 'Rivian has not reported the window yet.'],
      ['an unreported lock', { door_front_left_locked: null }, 'Rivian has not reported the lock yet.'],
    ])('never says "Nothing to do" about %s', (_what, over, says) => {
      show(over);
      expect(explain('front_left')).toHaveTextContent(says);
      expect(screen.getByRole('tooltip')).not.toHaveTextContent('Nothing to do');
    });

    it('shows the rear drop glass on the Liftgate card only when it is reported', () => {
      show({}, 'R2');
      expect(screen.getByTestId('closure-card-liftgate')).not.toHaveTextContent(/glass/i);
      cleanup();
      show({ window_rear_closed: false }, 'R2');
      expect(screen.getByTestId('closure-card-liftgate')).toHaveTextContent('Glass open');
      expect(screen.getByText('Secured')).toBeInTheDocument();
      expect(explain('liftgate')).toHaveTextContent('Its rear glass is open.');
    });
  });

  it('omits unsupported tailgate telemetry for an R1S health view', () => {
    mockUseVehicleHealth.mockReturnValueOnce({
      data: {
        ...healthDataBase,
        vehicle: { ...healthDataBase.vehicle, model: 'R1S' },
      },
      isLoading: false,
    });

    render(<HealthContent />);

    expect(screen.getByText('Liftgate')).toBeInTheDocument();
    expect(screen.queryByText('Tailgate')).not.toBeInTheDocument();
  });

  it('renders unavailable diagnostics and historical timestamps while deduping software history versions', () => {
    render(<HealthContent />);
    expect(screen.getByText('Unavailable')).toBeInTheDocument();
    expect(screen.getAllByText(/Last updated/).length).toBeGreaterThan(0);
    // The two periods of 2026.10.2 (no hashes) merge into one build.
    expect(within(screen.getByTestId('software-history')).getAllByTestId('software-history-entry')).toHaveLength(1);
    expect(within(screen.getByTestId('software-history')).getByText('1 build')).toBeInTheDocument();
  });

  it('renders compact telemetry with tooltip-only diagnostics and unit controls', () => {
    mockUseVehicleHealth.mockReturnValueOnce({
      data: {
        ...healthDataBase,
        extended_telemetry: {
          collector: {
            status: 'connected',
            running: true,
            connected_at: '2026-05-30T00:00:00Z',
            last_event_at: '2026-05-30T01:00:00Z',
            last_error: null,
            updated_at: '2026-05-30T01:00:00Z',
          },
          parallax: {
            status: 'connected',
            last_frame_at: '2026-05-30T01:00:00Z',
            last_meaningful_frame_at: '2026-05-30T01:00:00Z',
            reconnect_count: 2,
            decode_error_count: 1,
            empty_frame_count: 4,
            ambiguity_count: 0,
            last_error: null,
          },
          legacy_charging_session: {
            classification: 'meaningful',
            last_frame_at: '2026-05-30T01:00:00Z',
            last_meaningful_frame_at: '2026-05-30T01:00:00Z',
            null_count: 3,
            missing_count: 0,
            malformed_count: 0,
            all_null_count: 8,
            meaningful_count: 2,
          },
          session_repair: {
            repair_key: 'active-tail-merge:a:b',
            reason: 'telemetry_proven_restart_split',
            created_at: '2026-05-30T00:30:00Z',
          },
          network: {
            source_at: '2026-05-30T01:00:00Z',
            wifi_connected: true,
            wifi_rssi_dbm: -56,
            wifi_link_speed_mbps: 117,
            wifi_frequency_mhz: 2437,
            wifi_channel_width_mhz: 20,
            cellular_access_technology: 'LTE',
            cellular_signal_dbm: null,
          },
          efficiency: {
            source_at: '2026-05-30T01:00:00Z',
            reference_wh_per_km: 207,
            learned_wh_per_km: 248,
            learned_source_at: '2026-05-30T01:00:00Z',
            mode_ranges_km: { '1': 531 },
          },
          mass: {
            source_at: '2026-05-30T01:00:00Z',
            estimated_mass_kg: 3160,
          },
          cold_weather: {
            source_at: '2026-05-30T01:00:00Z',
            available_soc_pct: 74,
            cold_limited_soc_pct: 68,
            cold_range_impact_km: 12.4,
          },
        },
      },
      isLoading: false,
    });

    render(<HealthContent />);

    expect(screen.queryByText('Vehicle telemetry')).not.toBeInTheDocument();
    expect(screen.getByText('Connectivity')).toBeInTheDocument();
    expect(screen.getByText('Wi-Fi signal')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Wi-Fi strength: Good' })).toBeInTheDocument();
    expect(screen.getByText('Throughput')).toBeInTheDocument();
    expect(screen.getByText('117 Mbps')).toBeInTheDocument();
    expect(screen.getByText('Wi-Fi status')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Wi-Fi connection details' })).not.toBeInTheDocument();
    expect(screen.getByText(/-56 dBm/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Toggle efficiency units/ })).toBeInTheDocument();
    expect(screen.getByText('Est. Efficiency')).toBeInTheDocument();
    expect(screen.getByText('Vehicle mass')).toBeInTheDocument();
    expect(screen.getByText('Cold-weather impact')).toBeInTheDocument();
    // Estimates sit in their own card, not under the Connectivity heading.
    const estimates = screen.getByTestId('vehicle-rivian-estimates');
    const connectivityCard = screen.getByTestId('vehicle-telemetry-summary');
    expect(within(estimates).getByText('Rivian estimates')).toBeInTheDocument();
    expect(within(estimates).getByText('Est. Efficiency')).toBeInTheDocument();
    expect(within(estimates).getByText('Vehicle mass')).toBeInTheDocument();
    expect(within(estimates).getByText('Cold-weather impact')).toBeInTheDocument();
    expect(within(connectivityCard).queryByText('Est. Efficiency')).not.toBeInTheDocument();
    expect(within(connectivityCard).queryByText('Vehicle mass')).not.toBeInTheDocument();
    expect(within(connectivityCard).queryByText('Cold-weather impact')).not.toBeInTheDocument();
    expect(within(connectivityCard).getByText('Connectivity')).toBeInTheDocument();
    // Learned value present: shown as the value, reference labelled beside it.
    expect(within(estimates).queryByText('Not reported yet')).not.toBeInTheDocument();
    expect(within(estimates).getByText(/Rivian reference: /)).toBeInTheDocument();
    // Collector tile state, Signal Freshness acquisition, and the connectivity row.
    expect(screen.getAllByText('Connected')).toHaveLength(3);
    expect(screen.getByText('Acquisition')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'About Acquisition' })).toBeInTheDocument();
    expect(screen.queryByText(/2 reconnects/)).not.toBeInTheDocument();
    expect(screen.queryByText(/1 decode · 4 empty · 0 ambiguous/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Generated from the latest stored telemetry/)).not.toBeInTheDocument();
    expect(screen.queryByText('Acquisition diagnostics')).not.toBeInTheDocument();
    expect(screen.queryByText('Legacy chargingSession')).not.toBeInTheDocument();
    expect(screen.queryByText(/telemetry proven restart split/)).not.toBeInTheDocument();

    const softwareHistory = screen.getByTestId('software-card');
    const telemetrySummary = screen.getByTestId('vehicle-telemetry-summary');
    const signalFreshness = screen.getByText('Signal Freshness');
    const toggle = screen.getByRole('button', { name: /Toggle efficiency units/ });
    const vehiclePicker = screen.getByRole('combobox', { name: 'Select vehicle' });
    expect(toggle.compareDocumentPosition(vehiclePicker) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(telemetrySummary.compareDocumentPosition(softwareHistory) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(telemetrySummary.compareDocumentPosition(signalFreshness) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByTestId('extended-vehicle-telemetry')).not.toBeInTheDocument();
  });

  it('keeps compact telemetry visible when the Parallax companion is not running', () => {
    mockUseVehicleHealth.mockReturnValueOnce({
      data: {
        ...healthDataBase,
        extended_telemetry: {
          collector: {
            status: 'disconnected',
            running: false,
            connected_at: null,
            last_event_at: null,
            last_error: 'Collector stopped',
            updated_at: '2026-05-30T01:00:00Z',
          },
          parallax: {
            status: 'duplicate_owner',
            last_frame_at: null,
            last_meaningful_frame_at: null,
            reconnect_count: 0,
            decode_error_count: 0,
            empty_frame_count: 0,
            ambiguity_count: 0,
            last_error: 'Standalone collector lease is still fresh',
          },
          legacy_charging_session: {
            classification: 'all_null',
            last_frame_at: '2026-05-30T01:00:00Z',
            last_meaningful_frame_at: null,
            null_count: 0,
            missing_count: 0,
            malformed_count: 0,
            all_null_count: 12,
            meaningful_count: 0,
          },
          session_repair: null,
          network: null,
          efficiency: null,
          mass: null,
          cold_weather: null,
        },
      },
      isLoading: false,
    });

    render(<HealthContent />);

    expect(screen.getByTestId('vehicle-telemetry-summary')).toBeInTheDocument();
    expect(screen.getByText('Disconnected')).toBeInTheDocument();
    expect(screen.getByText(/canonical vehicle telemetry continues independently/i)).toBeInTheDocument();
    expect(screen.queryByTestId('extended-vehicle-telemetry')).not.toBeInTheDocument();
  });

  describe('Est. Efficiency states', () => {
    const efficiencyHealth = (efficiency: unknown) => ({
      data: {
        ...healthDataBase,
        extended_telemetry: {
          collector: {
            status: 'connected',
            running: true,
            connected_at: '2026-05-30T00:00:00Z',
            last_event_at: '2026-05-30T01:00:00Z',
            last_error: null,
            updated_at: '2026-05-30T01:00:00Z',
          },
          parallax: null,
          legacy_charging_session: null,
          session_repair: null,
          network: null,
          efficiency,
          mass: null,
          cold_weather: null,
        },
      },
      isLoading: false,
    });

    const explain = (estimates: HTMLElement) => {
      fireEvent.click(within(estimates).getByRole('button', { name: 'About Est. Efficiency' }));
      return screen.getByRole('tooltip');
    };

    it('shows the learned value and labels the reference separately', () => {
      mockUseVehicleHealth.mockReturnValueOnce(
        efficiencyHealth({ source_at: '2026-05-30T01:00:00Z', reference_wh_per_km: 207, learned_wh_per_km: 248, learned_source_at: '2026-05-30T01:00:00Z', mode_ranges_km: {} }),
      );
      render(<HealthContent />);
      const estimates = screen.getByTestId('vehicle-rivian-estimates');
      expect(within(estimates).queryByText('Not reported yet')).not.toBeInTheDocument();
      expect(within(estimates).getByText(/^Rivian reference: .+/)).toBeInTheDocument();
      expect(explain(estimates)).toHaveTextContent(/Rivian's learned efficiency.*Rivian reference/);
    });

    it('dates a learned value that is older than the newest update', () => {
      mockUseVehicleHealth.mockReturnValueOnce(
        efficiencyHealth({
          source_at: '2026-05-30T01:00:00Z',
          reference_wh_per_km: 207,
          learned_wh_per_km: 248,
          learned_source_at: '2026-04-12T18:00:00Z',
          mode_ranges_km: {},
        }),
      );
      render(<HealthContent />);
      const estimates = screen.getByTestId('vehicle-rivian-estimates');
      expect(within(estimates).queryByText('Not reported yet')).not.toBeInTheDocument();
      expect(within(estimates).getByText(/^Last sent .+/)).toBeInTheDocument();
      expect(explain(estimates)).toHaveTextContent(/Rivian reference.*Last sent .+; Rivian's newer updates haven't included one\./);
    });

    it('says the learned value is not reported yet when only the reference exists', () => {
      mockUseVehicleHealth.mockReturnValueOnce(
        efficiencyHealth({ source_at: '2026-05-30T01:00:00Z', reference_wh_per_km: 207, learned_wh_per_km: null, learned_source_at: null, mode_ranges_km: {} }),
      );
      render(<HealthContent />);
      const estimates = screen.getByTestId('vehicle-rivian-estimates');
      expect(within(estimates).getByText('Not reported yet')).toBeInTheDocument();
      expect(within(estimates).getByText(/^Rivian reference: .+/)).toBeInTheDocument();
      const popup = explain(estimates);
      expect(popup).toHaveTextContent("Rivian hasn't sent a learned efficiency yet.");
      expect(popup).toHaveTextContent('Rivian reference');
    });

    it('says nothing was reported when neither value exists', () => {
      mockUseVehicleHealth.mockReturnValueOnce(
        efficiencyHealth({ source_at: '2026-05-30T01:00:00Z', reference_wh_per_km: null, learned_wh_per_km: null, learned_source_at: null, mode_ranges_km: {} }),
      );
      render(<HealthContent />);
      const estimates = screen.getByTestId('vehicle-rivian-estimates');
      expect(within(estimates).getByText('Not reported yet')).toBeInTheDocument();
      expect(within(estimates).queryByText(/Rivian reference: /)).not.toBeInTheDocument();
      const popup = explain(estimates);
      expect(popup).toHaveTextContent("Rivian hasn't sent a learned or reference efficiency yet.");
    });
  });

  it('hides the Rivian estimates card when no estimate is reported', () => {
    mockUseVehicleHealth.mockReturnValueOnce({
      data: {
        ...healthDataBase,
        extended_telemetry: {
          collector: { status: 'connected', running: true, connected_at: null, last_event_at: null, last_error: null, updated_at: '2026-05-30T01:00:00Z' },
          parallax: null,
          legacy_charging_session: null,
          session_repair: null,
          network: null,
          efficiency: null,
          mass: null,
          cold_weather: null,
        },
      },
      isLoading: false,
    });
    render(<HealthContent />);
    expect(screen.queryByTestId('vehicle-rivian-estimates')).not.toBeInTheDocument();
    expect(screen.queryByText('Rivian estimates')).not.toBeInTheDocument();
  });

  it('shows battery temperature, cold limits and trailer once the vehicle reports them', () => {
    const extended = {
      collector: null, parallax: null, legacy_charging_session: null, session_repair: null,
      network: null, efficiency: null, mass: null, cold_weather: null,
    };
    const show = (reported: object) => mockUseVehicleHealth.mockReturnValueOnce({
      data: { ...healthDataBase, extended_telemetry: { ...extended, ...reported } },
      isLoading: false,
    });
    const nothing = { accel_limited_cold: null, regen_limited_cold: null, power_limited_cold: null, trailer_connected: null };
    show({ pack_temperature: null, drive_state: { source_at: null, ...nothing } });
    const { unmount } = render(<HealthContent />);
    expect(screen.queryByTestId('vehicle-drive-conditions')).not.toBeInTheDocument();
    unmount();

    show({
      pack_temperature: { source_at: '2026-05-30T01:00:00Z', average_c: 4, coldest_c: 2, hottest_c: 6 },
      drive_state: { source_at: '2026-05-30T01:00:00Z', ...nothing, regen_limited_cold: true, accel_limited_cold: false },
    });
    render(<HealthContent />);
    const card = within(screen.getByTestId('vehicle-drive-conditions'));
    expect(card.getByText('Battery temperature')).toBeInTheDocument();
    expect(card.getByText(/^Cells from/)).toBeInTheDocument();
    expect(card.getByText('Regen')).toBeInTheDocument();
    fireEvent.click(card.getByRole('button', { name: /Limited by the cold/ }));
    expect(screen.getByRole('tooltip')).toHaveTextContent('With less regen, it slows down less');
    expect(screen.getByRole('tooltip')).not.toHaveTextContent('it feels slower');
    expect(card.queryByText('Trailer')).not.toBeInTheDocument();
  });
});
