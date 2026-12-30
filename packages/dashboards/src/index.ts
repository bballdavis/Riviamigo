// Side-effect: registers all widgets into the registry.
import './widgets/index';

export { DashboardRenderer } from './DashboardRenderer';
export type { DashboardConfigChange } from './DashboardRenderer';
export { DashboardGrid } from './DashboardGrid';
export { WidgetHost } from './WidgetHost';
export { WidgetChrome } from './WidgetChrome';
export {
  DashboardChartWidget,
  DashboardChartRenderer,
  ChargeSessionCurveDetail,
  ManagedChartRuntime,
} from './widgets/chart/DashboardChartWidget';
export { ChartDefinitionRenderer } from './widgets/chart/ChartDefinitionRenderer';
export { setTableSort } from './tables/tableSortStore';
export { usePageForSort, useTableView } from './tables/useTableView';
export { TripTagPicker } from './widgets/table/TripTagPicker';
export {
  PHANTOM_DRAIN_DEFAULT_PARK_COLORS,
  PhantomDrainChart,
  buildPhantomDrainDailySeries,
  configuredPhantomDrainParkColors,
  resolvePhantomDrainParkColors,
} from './widgets/chart/PhantomDrainChart';
export type {
  PhantomDrainChartProps,
  PhantomDrainDailyPoint,
} from './widgets/chart/PhantomDrainChart';
export { SensorChipSummary } from './widgets/sensor/SensorChipSummary';
export type { SensorChipSummaryProps } from './widgets/sensor/SensorChipSummary';
export type { SensorChipInfo, SensorChipMark } from './widgets/sensor/SensorChipCard';
export type { SensorDataAccent } from './widgets/sensor/sensorDefinitions';
export { CurrentVehicleStatePanel } from './widgets/custom/OverviewVehicleWidget';
export { OverviewVehicleStylePreview } from './widgets/custom/OverviewVehicleStylePreview';
export {
  registerWidget,
  getWidget,
  getAllWidgets,
  getWidgetKeys,
  getWidgetEditorMeta,
} from './registry';
export type { WidgetDef, WidgetCtx, WidgetEditorMeta } from './registry';
export { chartBarFilterKey, overlapsBarFilter, type ChartBarFilter } from './widgets/table/chartBarFilter';
export { DrainFilterChip } from './widgets/table/BarFilterChip';
export * from './schema';
export * from './api';
export * from './dashboardModel';
export * from './dashboardVisibility';
export {
  BUNDLED_RENDERER_CAPABILITIES,
  getBundledRendererFields,
  getChartDefinition,
  getChartDefinitions,
  getChartOptions,
  getChartSettingsCapabilities,
  supportsBundledAlternateColor,
  supportsBundledRichEditing,
  supportsBundledRendererCurve,
  validateBundledRendererDefinition,
} from './charts/catalog';
export {
  parseSafeMathExpression,
  resolveSafeExpression,
  resolveSafeNumberPath,
} from './charts/expressions';
export {
  BUNDLED_CHART_DEFINITIONS,
  BUNDLED_CHART_SLUGS,
  getBundledChartDefinition,
} from './charts/defaults';
export { normalizeLegacyBundledChartRecord } from './charts/legacyBaseline';
export {
  DEFAULT_EFFICIENCY_TREND_WINDOW,
  EFFICIENCY_TREND_WINDOWS,
  efficiencyTrendSeriesLabel,
  efficiencyTrendWindowOf,
  efficiencyTrendWindowOptionLabel,
  isEfficiencyTrendWindow,
  withEfficiencyTrendWindow,
  type EfficiencyTrendWindow,
} from './charts/efficiencyTrendWindow';
export { CHART_VIEW_LABELS, CHART_VIEWS, chartViewOf, isChartView, supportsChartView, withChartView } from './charts/chartView';
export { isChartPeriod, periodGroupingOf, supportsPeriodGrouping, withPeriodGrouping } from './charts/periodGrouping';
export {
  chartAxisStoredUnit,
  manifestFieldUnitLookup,
  type ChartAxisKey,
  type ChartFieldUnitLookup,
} from './charts/axisUnit';
export {
  CHART_SOURCE_MANIFESTS,
  getChartSourceManifest,
  resolveChartSourceCapabilities,
} from './charts/sources';
export {
  buildCurveCatalog,
  domainSignature,
  isMixedDomain,
  removeCurveAndUnusedSources,
  sharedDomain,
} from './charts/curveCatalog';
export { CHART_RENDERER_PLUGINS, getChartRenderer } from './charts/rendererRegistry';
export {
  buildChartManagerEntries,
  chartHasPlacement,
  chartOrigin,
  defaultChartPermissions,
  resolveAssignedCharts,
  withChartPlacement,
} from './charts/model';
export {
  CHART_EXPORT_KIND,
  CHART_EXPORT_VERSION,
  downloadChartJson,
  exportChartJson,
  importChartJson,
  parseChartJson,
} from './charts/portable';
export {
  ChartAnnotationDefinitionSchema,
  ChartAxesDefinitionSchema,
  ChartColorDefinitionSchema,
  ChartDefinitionV1Schema,
  ChartFieldEncodingSchema,
  ChartFieldRefSchema,
  ChartInteractionDefaultsSchema,
  ChartPlacementSchema,
  ChartRecordSchema,
  ChartSeriesDefinitionSchema,
  ChartSourceBindingSchema,
  ChartSourceFilterSchema,
  ChartTimeframePolicySchema,
  ChartTransformDefinitionSchema,
  PortableChartDocumentSchema,
  parseChartDefinitionV1,
  validateChartDefinitionAgainstSources,
} from './charts/schema';
export type {
  DashboardChartAxisCapability,
  DashboardChartAxisId,
  DashboardChartDefinition,
  DashboardChartPage,
  DashboardChartSettingsCapabilities,
  DashboardChartSource,
  DashboardChartXDomainSource,
} from './charts/catalog';
export { sanitizeDashboardConfig, sanitizeWidgetInstance, sanitizeWidgetLayout } from './layout';
export { applyImportedDashboard, exportDashboardYaml, downloadDashboardYaml, importDashboardYaml } from './yaml';
export { DEFAULT_DASHBOARDS, getDefaultBySlug } from './defaults/index';
export {
  DashboardDataProvider,
  collectDashboardDataRequirements,
  useDashboardDataSelector,
  useDashboardMetric,
} from './dashboardData';
export type { DashboardDataRequirements, DashboardDataSnapshot } from './dashboardData';
export {
  DashboardChartLinkProvider,
  ChartLinkResolver,
  readLinkedChart,
} from './widgets/chart/chartLinks';
export {
  isChartSectionWidget,
  readChartSectionCatalog,
  useChartSectionCharts,
} from './widgets/chart/chartSectionCatalog';
