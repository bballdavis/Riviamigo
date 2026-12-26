export { api, themeClient, historyImportClient, rangeSummaryClient, vehicleRivianAccessClient, setApiBaseUrl, resolveApiBaseUrl } from './api';
export type { VehicleRivianAccessResult } from './api';
export { authClient, vehicleClient, tripClient, chargingClient, telemetryClient, analyticsClient, systemClient } from './api';
export { queryKeys } from './queryKeys';
export type { ChargingSchedule, ChargingScheduleInput, DepartureSchedule, DepartureScheduleInput, DepartureOccurrence, DepartureComfortSettings, LiveSession, BackfillStatus, MaintenanceJobStatus } from './api';
export { consumeExplicitLogoutIntent, recordExplicitLogoutIntent, useAuth } from './useAuth';
export type { ResumeSessionOptions, SessionResumeOutcome } from './useAuth';
export {
  isServerUnreachableError,
  reportGatewaySignInRequired,
  reportServerReachable,
  reportServerUnreachable,
  useServerReachability,
} from './serverReachability';
export type { ProbeResult } from './serverReachability';
export { useAuthReady, useResolvedVehicleSelection } from './useAuthState';
export { useDashboardChartFavorites, useUpdateDashboardChartFavorite } from './useDashboardChartFavorites';
export {
  useChartManager,
  useEffectiveCharts,
  useChartSources,
  useCreateChart,
  useUpdateChart,
  useCloneChart,
  useDeleteChart,
  useResetChart,
  useSetChartEnabled,
  useSetChartPlacements,
  useAdminUpdateChart,
  useAdminSetChartLock,
  useAdminRestoreChart,
} from './useCharts';
export type { ChartRecordInput, ChartUpdateInput, ChartPlacementUpdate, ChartEnabledUpdate } from './useCharts';
export { CHART_SOURCE_ADAPTERS, useChartDatasets } from './chartSources';
export type { ChartRuntimeContext, ChartSourceAdapter, ChartSourceQueryArgs } from './chartSources';
export { useMe } from './useMe';
export {
	useVehicleStatus,
	useLiveStatusStore,
	useCurrentVehicleStatus,
	notifyVehicleCredentialsRefreshed,
	VEHICLE_CREDENTIALS_REFRESHED_EVENT,
} from './useVehicleStatus';
export { useVehicleNavigation, useLiveNavigationStore } from './useVehicleNavigation';
export { useSocHistory, useRangeHistory, usePhantomDrain, usePhantomDrainPeriods, useParkedEnergy, useDegradation, useBatteryHealth, useBatteryMileage, invalidateVehicleCapacityData } from './useBattery';
export {
	useTrips,
	useTripMapRoutes,
	useTrip,
	useTripDetailData,
	useTripTrack,
	useSpeedProfile,
	useElevationProfile,
	useTripPowerProfile,
	useTripDetailSeries,
	useTirePressureTimeline,
	useDrivingDays,
	useDrivingCost,
	useTripTags,
	useCreateTripTag,
	useUpdateTripTag,
	useDeleteTripTag,
	useUpdateTripTagAssignments,
	useVehicleDrivers,
	useCorrectTripDriveData,
} from './useTrips';
export { invalidateChargingData, useChargeSessions, useChargeSession, useSavedPlaces, useUpdateChargeSessionLocation, useUpdateChargeSession, useChargingNetworkPreferences, useUpdateChargingNetworkPreference, useChargeCurve, useChargeSessionReadings, useChargeCurveAnalysis, useChargingSummary, useChargingChartSeries, useChargingSchedule, useUpdateChargingSchedule, useDepartureSchedules, useCreateDepartureSchedule, useUpdateDepartureSchedule, useDeleteDepartureSchedule, useLiveSession } from './useCharging';
export { useEfficiencySummary, useEfficiencyByMode, useEfficiencyTrend, useEfficiencyVsTemp, useEfficiencyByTag, useEfficiencyBands, efficiencyBandUnits } from './useEfficiency';
export type { TripTagFilters } from './useTrips';
export { useSummaryStats } from './useStats';
export { useOverviewRangeSummary, useChargingSummaryDetails } from './useRangeSummaries';
export { useMetricCatalog, useMetricValue, useMetricSeries, useMetricBatch } from './useMetrics';
export { useVehicles, useDefaultVehicleId } from './useVehicles';
export { useVehicleHealth } from './useHealth';
export {
  useOwnership,
  useOwnershipSettings,
  useOwnershipVehicleLookupMenu,
  useUpdateOwnershipSettings,
} from './useOwnership';
export { useTelemetryLanes } from './useTelemetryLanes';
export { BASEMAP_CONFIG_QUERY_KEY, useBasemapConfig } from './useBasemapConfig';
export type { BasemapConfigPayload } from './useBasemapConfig';
export {
  dismissedNoticeKey,
  useDismissNotice,
  useUpdateChartPick,
  useUpdateTableLayout,
  useOwnershipEnabled,
  useUpdateMapStyle,
  useUpdateOverviewMapExpanded,
  useUpdateOverviewVehicleStyle,
  useUpdateOverviewView,
  useUpdateTripsView,
  useUpdateOwnershipPreference,
  useUserPreferences,
} from './useUserPreferences';
export { useSidebarPageOrder, useUpdateSidebarPageOrder } from './useSidebarPageOrder';
export { useDocumentTheme } from './useDocumentTheme';
export { AuthenticatedVehicleArtwork, useVehicleArtwork } from './useVehicleArtwork';
export { clearVehicleArtworkCache } from './vehicleArtworkCache';
export { getVehicleArtworkFallback, normalizeVehicleArtworkModel, resolveVehicleArtwork } from './vehicleArtworkFallback';
export type { ResolvedVehicleArtwork, VehicleArtworkFallbackModel, VehicleArtworkUsage } from './vehicleArtworkFallback';
