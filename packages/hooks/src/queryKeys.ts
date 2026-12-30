/** Shared React Query keys. Keep public keys stable; version segments document intentional cache breaks. */
export const queryKeys = {
  me: { all: ['me'] as const },
  dashboards: {
    all: ['dashboards'] as const,
    bySlug: (slug: string) => ['dashboards', 'slug', slug] as const,
  },
  auth: { config: ['auth-config'] as const, identities: ['auth-identities'] as const, authenticationSettings: ['authentication-settings'] as const },
  vehicles: {
    /**
     * The vehicle list. Every other vehicle key starts with this prefix, so invalidating it without
     * `exact: true` also refetches each vehicle's status, health, images, and ownership.
     */
    all: ['vehicles'] as const,
    status: (vehicleId: string | null) => ['vehicles', 'status', vehicleId] as const,
  },
  vehicle: {
    health: (vehicleId: string | null) => ['vehicles', 'health', vehicleId] as const,
    images: (vehicleId: string | null) => ['vehicles', 'images', vehicleId] as const,
    ownership: (vehicleId: string | null) => ['vehicles', 'ownership', vehicleId] as const,
    drivers: (vehicleId: string | null) => ['vehicles', 'drivers', vehicleId] as const,
    ownershipSettings: (vehicleId: string | null) =>
      ['vehicles', 'ownership', vehicleId, 'settings'] as const,
  },
  apiKeys: { all: ['api-keys'] as const },
  apiCatalog: { all: ['api-catalog'] as const },
  /** Saved places. Charging and trip consumers read the same key. */
  places: { all: ['places'] as const },
  externalConnections: { all: ['external-connections'] as const },
  vehicleMembers: {
    byVehicle: (vehicleId: string | null) => ['vehicle-members', vehicleId] as const,
  },
  vehicleInvites: {
    byVehicle: (vehicleId: string | null) => ['vehicle-invites', vehicleId] as const,
  },
  unitPreferences: { current: ['unit-preferences'] as const },
  themePreferences: {
    all: ['theme-preferences', 'v2'] as const,
    forUser: (userId: string) => ['theme-preferences', 'v2', userId] as const,
  },
  themes: {
    all: ['themes'] as const,
    catalog: (userId: string) => ['themes', userId, 'catalog'] as const,
    resource: (userId: string, themeId: string) => ['themes', userId, 'resource', themeId] as const,
  },
  appTimezone: { current: ['app-timezone'] as const },
  appVersion: { current: ['app-version'] as const },
  updateCheck: { current: ['update-check-settings'] as const },
  /** The installation-wide order of the sidebar's pages. */
  sidebarPageOrder: { current: ['sidebar-page-order'] as const },
  backups: {
    all: ['backup-overview'] as const,
    overview: (page?: number, perPage?: number) => ['backup-overview', page, perPage] as const,
  },
  trips: {
    all: ['trips'] as const,
    list: (vehicleId: string | null, from: string | null, to: string | null, lifetime: boolean, page: number, perPage: number, search: string) =>
      ['trips', 'list', 'v2', vehicleId, from, to, lifetime, page, perPage, search] as const,
    detail: (tripId: string | null, vehicleId: string | null) => ['trips', 'detail', tripId, vehicleId] as const,
    daily: (vehicleId: string | null, from: string | null, to: string | null, lifetime: boolean, tagFilters: unknown) =>
      ['trips', 'daily', vehicleId, from, to, lifetime, tagFilters] as const,
    drivingCost: (vehicleId: string | null, from: string | null, to: string | null, lifetime: boolean, tagFilters: unknown) =>
      ['trips', 'driving-cost', vehicleId, from, to, lifetime, tagFilters] as const,
    detailData: (tripId: string | null, vehicleId: string | null) => ['trips', 'detail-data', 'v1', tripId, vehicleId] as const,
  },
  historyImports: {
    catalog: ['history-imports', 'catalog'] as const,
    byVehicle: (vehicleId: string | null) => ['history-imports', 'vehicle', vehicleId] as const,
  },
  efficiency: {
    /** Speed or trip-length bands; the unit system is part of the key because it moves the band edges. */
    bands: (vehicleId: string | null, dimension: string, units: string, from: string | null, to: string | null, lifetime: boolean, tagFilters: unknown) =>
      ['efficiency', 'bands', dimension, units, vehicleId, from, to, lifetime, tagFilters] as const,
  },
  charging: {
    detail: (sessionId: string | null, vehicleId: string | null) => ['charging', 'detail', sessionId, vehicleId] as const,
    /** Under `charging`, so a session edit refreshes it with the summary. */
    summaryDetails: (vehicleId: string | null, from: string | null, to: string | null) =>
      ['charging', 'summary-details', vehicleId, from, to] as const,
  },
  overview: {
    rangeSummary: (vehicleId: string | null, from: string | null, to: string | null) =>
      ['overview', 'range-summary', vehicleId, from, to] as const,
  },
  ownership: {
    /** One step of the vehicle lookup cascade; the year, make, and model narrow it. */
    vehicleLookup: (
      menu: 'years' | 'makes' | 'models' | 'options',
      params: { year?: string; make?: string; model?: string },
    ) => ['ownership', 'vehicle-lookup', menu, params.year ?? '', params.make ?? '', params.model ?? ''] as const,
  },
} as const;
