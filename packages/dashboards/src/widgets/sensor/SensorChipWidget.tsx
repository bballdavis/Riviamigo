import React from 'react';
import type { ChartColorDefinition, ChartColorToken } from '@riviamigo/types';
import {
  useBatteryHealth,
  useChargingSummary,
  useCurrentVehicleStatus,
  useEfficiencySummary,
  useMetricSeries,
  useMetricValue,
} from '@riviamigo/hooks';
import {
  DEFAULT_CURVE_SMOOTHNESS,
  DEFAULT_SPRITE_TIME_FILTER,
  getChartColor,
  normalizeCurveSmoothness,
  normalizeTimeFilter,
  type CurveSmoothness,
  type MiniSparklineType,
  type TimeFilterWindow,
} from '@riviamigo/ui/charts';
import { Badge } from '@riviamigo/ui/primitives';
import { useDocumentPalette, useDocumentTheme } from '@riviamigo/ui/hooks';
import { useUnitPreferencesVersion } from '@riviamigo/ui/lib/useUnitPreferencesVersion';
import { presentVehicleStatusDefinition, type StatusTone } from '@riviamigo/ui/lib/vehicleStatus';
import { cn } from '@riviamigo/ui/lib/utils';
import { unitAwareTitle } from '../../charts/unitAwareTitle';
import { registerWidget } from '../../registry';
import type { WidgetInstance, WidgetCtx } from '../../registry';
import {
  useDashboardDataAvailable,
  useDashboardDataSelector,
  useDashboardMetric,
  type DashboardDataRequirements,
} from '../../dashboardData';
import {
  DEFAULT_WINDOW_DAYS,
  followsDateRange,
  isEventTotalMetric,
  seriesToDailyDeltas,
  seriesToDailyTotals,
  seriesToRangeTotals,
} from '../../editor/dailyDelta';
import type { TripRow } from '@riviamigo/ui/tables';
import { useTripSelection } from '../table/tripSelectionStore';
import {
  computeTripStat,
  formatTripSelectionLabel,
  formatTripStat,
  getTripStatKind,
} from '../table/tripStatMetrics';
import {
  getSensorDefinition,
  getSensorDataAccent,
  resolveSensorColorToken,
  resolveSensorValueColor,
  SENSOR_DEFINITIONS,
  type SensorChartType,
  type SensorDataSource,
  type SensorIconKey,
  type SensorValueColor,
} from './sensorDefinitions';
import { SensorChipCard, SensorChipValue, type SensorChipInfo } from './SensorChipCard';
import { ChargingAveragePrice } from './ChargingAveragePrice';
import { CostPerMileData, costPerMileInfo, type CostPerMileCardOf } from './CostPerMileData';
import { loadStateOf } from './missingValueReasons';
import { buildSensorInfo } from './sensorInfo';
import { ChartLinkResolver, type ResolvedChartLink } from '../chart/chartLinks';
import { ChargingDetails, type ChargingCardDetails, type ChargingCardKind } from '../charging/ChargingDetails';
import {
  buildSourceValues,
  configuredValuePath,
  formatMetricValue,
  resolveConfiguredValue,
  resolveFormula,
  resolveNumberPath,
  resolveTemplate,
} from './sensorValueResolution';
import { figureDigits, isCountFigure, readDecimals, withExactCycles, type CardDecimals } from '../decimals';

interface SensorChipOptions {
  metric?: string;
  icon?: SensorIconKey;
  chartType?: SensorChartType;
  dataSource?: SensorDataSource;
  valuePath?: string;
  fallbackValuePath?: string;
  valueFormula?: string;
  unit?: string | null;
  inlineSecondaryPath?: string;
  inlineSecondaryFormula?: string;
  inlineSecondaryTemplate?: string;
  inlineSecondaryUnit?: string | null;
  inlineSecondaryPrefix?: string;
  secondaryTemplate?: string;
  helpText?: string;
  labelSuffix?: string;
  showSprite?: boolean;
  showSubtitle?: boolean;
  subtitle?: string;
  accentBorder?: boolean;
  valueSize?: 'sm' | 'md' | 'lg';
  valueColor?: SensorValueColor;
  valueMode?: 'latest' | 'sum' | 'avg' | 'count';
  timeFilter?: TimeFilterWindow;
  smoothness?: CurveSmoothness;
  curveSmoothing?: number | boolean;
  curveColor?: ChartColorToken | ChartColorDefinition;
  windowDays?: number;
  timeframeScope?: 'range' | 'current' | 'lifetime';
  tripSelectionAware?: boolean;
}


/** The longest title that fits a narrow chip beside both its "i" and a Lifetime badge. */
const SHORT_TITLE_CHARS = 12;
const LIFETIME_NOTE = 'Lifetime figure. The dates you pick do not change it.';

/** The charging cards whose popup loads the sessions behind the value. */
const CHARGING_CARD_KINDS: Readonly<Record<string, ChargingCardKind>> = {
  charging_max_limit: 'limit',
  charging_efficiency_summary: 'efficiency',
  charging_max_rate: 'rate',
  charging_avg_session: 'average',
};

function readOptions(instance: WidgetInstance, automaticColor: ChartColorToken = 'accent'): Required<SensorChipOptions> {
  const definition = getSensorDefinition(instance.definitionId) ?? SENSOR_DEFINITIONS[0]!;
  const options = (instance.options ?? {}) as SensorChipOptions;
  const chartType = options.chartType ?? definition.chartType;

  return {
    metric: options.metric ?? definition.metric ?? '',
    icon: options.icon ?? definition.icon,
    chartType,
    dataSource: options.dataSource ?? definition.dataSource ?? 'metric',
    valuePath: options.valuePath ?? definition.valuePath ?? '',
    fallbackValuePath: options.fallbackValuePath ?? definition.fallbackValuePath ?? '',
    valueFormula: options.valueFormula ?? definition.valueFormula ?? '',
    unit: options.unit ?? definition.unit ?? null,
    inlineSecondaryPath: options.inlineSecondaryPath ?? definition.inlineSecondaryPath ?? '',
    inlineSecondaryFormula:
      options.inlineSecondaryFormula ?? definition.inlineSecondaryFormula ?? '',
    inlineSecondaryTemplate:
      options.inlineSecondaryTemplate ?? definition.inlineSecondaryTemplate ?? '',
    inlineSecondaryUnit: options.inlineSecondaryUnit ?? definition.inlineSecondaryUnit ?? null,
    inlineSecondaryPrefix: options.inlineSecondaryPrefix ?? definition.inlineSecondaryPrefix ?? '',
    secondaryTemplate: options.secondaryTemplate ?? definition.secondaryTemplate ?? '',
    // Cards added before their definition had help text stored it empty, and
    // ones added since may store an earlier wording of it.
    helpText: (definition.pastHelpText?.includes(options.helpText ?? '') ? '' : options.helpText)
      || definition.helpText || '',
    labelSuffix: options.labelSuffix ?? definition.labelSuffix ?? '',
    showSprite: options.showSprite ?? true,
    showSubtitle: options.showSubtitle ?? false,
    subtitle: options.subtitle ?? '',
    accentBorder: options.accentBorder ?? definition.accent ?? false,
    valueSize: options.valueSize ?? 'md',
    valueColor: options.valueColor ?? definition.valueColor ?? 'accent',
    valueMode: options.valueMode ?? definition.valueMode,
    curveColor: options.curveColor ?? automaticColor,
    timeframeScope: options.timeframeScope ?? definition.timeframeScope ?? 'range',
    tripSelectionAware: options.tripSelectionAware ?? false,
    curveSmoothing: options.curveSmoothing ?? 0,
    timeFilter: normalizeTimeFilter(options.timeFilter, legacySmoothingToTimeFilter(options.curveSmoothing, chartType)),
    smoothness: normalizeCurveSmoothness(options.smoothness, legacyCurveSmoothingToSmoothness(options.curveSmoothing, chartType)),
    windowDays:
      typeof options.windowDays === 'number' && Number.isFinite(options.windowDays)
        ? Math.max(1, Math.min(365, Math.round(options.windowDays)))
        : DEFAULT_WINDOW_DAYS,
  };
}

export function SensorChipWidget({ instance, ctx }: { instance: WidgetInstance; ctx: WidgetCtx }) {
  if (readOptions(instance).dataSource !== 'costPerMile') return <SensorChip instance={instance} ctx={ctx} />;
  return (
    <CostPerMileData ctx={ctx}>
      {(costOf) => <SensorChip instance={instance} ctx={ctx} costOf={costOf} />}
    </CostPerMileData>
  );
}

function SensorChip({ instance, ctx, costOf }: { instance: WidgetInstance; ctx: WidgetCtx; costOf?: CostPerMileCardOf }) {
  const definition = getSensorDefinition(instance.definitionId);
  const palette = useDocumentPalette();
  const rawOptions = (instance.options ?? {}) as SensorChipOptions;
  const automaticColor = resolveSensorColorToken(rawOptions.metric ?? definition?.metric, definition, palette);
  const options = readOptions(instance, automaticColor);
  const isDark = useDocumentTheme();
  const metricColor = resolveSensorVisualColor(rawOptions.curveColor, automaticColor, isDark);
  const metricValueColor = resolveSensorValueColor(rawOptions.curveColor, automaticColor, metricColor, isDark);
  const metricDataAccent = getSensorDataAccent(options.metric, definition);
  const hasVisualMetricColor = Boolean(metricDataAccent || rawOptions.curveColor);
  const metric = options.dataSource === 'metric' ? options.metric : null;
  const { selectedIds, tripRegistry } = useTripSelection();
  const needsHealth = options.dataSource === 'batteryHealth';
  const needsCharging = options.dataSource === 'chargingSummary';
  const needsEfficiency = usesEfficiencySummary(metric) || options.dataSource === 'efficiencySummary';
  const needsStatus = options.dataSource === 'vehicleStatus' || usesStatus(options);
  const followsTripSelection = ctx.dashboardSlug === 'trips' || options.tripSelectionAware;
  const tripSelectionStat = followsTripSelection ? getTripStatKind(metric) : null;
  const selectedTrips = tripSelectionStat || (costOf && followsTripSelection)
    ? selectedIds.map((id) => tripRegistry[id]).filter((trip): trip is TripRow => Boolean(trip))
    : [];
  const activeTripSelectionStat = tripSelectionStat != null && selectedTrips.length > 0 ? tripSelectionStat : null;
  const cost = costOf?.(selectedTrips);
  const showsSelection = activeTripSelectionStat != null || (cost != null && selectedTrips.length > 0);
  const selectionLabel = showsSelection ? formatTripSelectionLabel(selectedTrips.length) : null;
  const selectionValue = activeTripSelectionStat ? computeTripStat(activeTripSelectionStat, selectedTrips) : null;
  const dashboardDataAvailable = useDashboardDataAvailable();
  const dashboardMetric = useDashboardMetric(metric);
  const dashboardStatus = useDashboardDataSelector((snapshot) => snapshot.status);
  const dashboardHealth = useDashboardDataSelector((snapshot) => snapshot.batteryHealth);
  const dashboardCharging = useDashboardDataSelector((snapshot) => snapshot.chargingSummary);
  const dashboardEfficiency = useDashboardDataSelector((snapshot) => snapshot.efficiencySummary);
  const dashboardRefreshing = useDashboardDataSelector((snapshot) => snapshot.isRefreshing) ?? false;
  const metricsLoaded = useDashboardDataSelector((snapshot) => snapshot.metricsLoaded) ?? false;
  // Values and their descriptions read the unit at render time.
  useUnitPreferencesVersion();
  const { data: fetchedValue } = useMetricValue(
    dashboardDataAvailable ? null : ctx.vehicleId,
    dashboardDataAvailable ? null : metric,
    ctx.from,
    ctx.to,
  );
  const { data: fetchedSeries = [] } = useMetricSeries(
    dashboardDataAvailable ? null : ctx.vehicleId,
    dashboardDataAvailable ? null : metric,
    ctx.from,
    ctx.to,
  );
  const { data: fetchedEfficiencySummary } = useEfficiencySummary(
    !dashboardDataAvailable && needsEfficiency ? ctx.vehicleId : null,
    ctx.from,
    ctx.to,
    ctx.tripTagFilter,
  );
  const { data: fetchedHealth, isLoading: healthLoading } = useBatteryHealth(
    !dashboardDataAvailable && needsHealth ? ctx.vehicleId : null
  );
  const { data: fetchedChargingSummary, isLoading: chargingLoading } = useChargingSummary(
    !dashboardDataAvailable && needsCharging ? ctx.vehicleId : null,
    ctx.from,
    ctx.to
  );
  const { data: fetchedStatus, isLoading: statusLoading } = useCurrentVehicleStatus(
    !dashboardDataAvailable && needsStatus ? ctx.vehicleId : null
  );
  const value = dashboardDataAvailable ? dashboardMetric?.value : fetchedValue;
  const series = dashboardDataAvailable ? dashboardMetric?.series ?? [] : fetchedSeries;
  const efficiencySummary = dashboardDataAvailable ? dashboardEfficiency : fetchedEfficiencySummary;
  const health = dashboardDataAvailable ? dashboardHealth : fetchedHealth;
  const chargingSummary = dashboardDataAvailable ? dashboardCharging : fetchedChargingSummary;
  const status = dashboardDataAvailable ? dashboardStatus : fetchedStatus;
  const title = unitAwareTitle(instance.title ?? definition?.title ?? value?.label ?? options.metric);
  const decimals = readDecimals(instance.options);
  const sourceValues = buildSourceValues(
    options.dataSource,
    withExactCycles(health, decimals),
    withExactCycles(chargingSummary, decimals),
    efficiencySummary,
    status,
  );
  const timeframeScope = options.timeframeScope;
  const isLifetimeTimeframe = ctx.timeframe?.kind === 'lifetime';
  const allowLatestFallback = timeframeScope !== 'range' || isLifetimeTimeframe;
  // From the shared dashboard data, a chip is loading only until its own
  // source has data: the refresh flag also covers other widgets' background
  // polls, which must not blank values already on screen.
  const isLoading =
    options.dataSource === 'batteryHealth'
      ? dashboardDataAvailable ? dashboardRefreshing && (!health || (needsStatus && !status)) : healthLoading || (needsStatus && statusLoading)
      : options.dataSource === 'chargingSummary'
        ? dashboardDataAvailable ? dashboardRefreshing && !chargingSummary : chargingLoading
        : options.dataSource === 'vehicleStatus'
          ? dashboardDataAvailable ? dashboardRefreshing && !status : statusLoading
          : cost
            ? cost.refreshing && !cost.loaded
            : false;
  const hasFiniteSeriesPoint = series.some(
    (point) => typeof point.value === 'number' && Number.isFinite(point.value)
  );
  // Without a graph no readings are asked for, so the value's own time says
  // whether it belongs to the range. A total or average has always been worked out over it.
  const outsideRange = !allowLatestFallback && value?.value != null && isOutsideRange(value.ts, ctx.from, ctx.to);
  const inRange = options.chartType === 'none' ? !outsideRange : hasFiniteSeriesPoint;
  const resolvedMetricValue = allowLatestFallback || inRange ? (value?.value ?? null) : null;
  const resolvedValue =
    options.dataSource === 'metric'
      ? metric === 'avg_efficiency'
        ? (efficiencySummary?.avg ?? (allowLatestFallback ? (value?.value ?? null) : null))
        : resolvedMetricValue
      : cost
        ? (cost.summary?.drivePerMile ?? null)
        : resolveConfiguredValue(options, sourceValues);
  const statusPresentation =
    options.dataSource === 'vehicleStatus'
      ? presentVehicleStatusDefinition(instance.definitionId, status)
      : null;
  const unit = options.dataSource === 'metric' ? value?.unit : cost ? 'USD/mi' : options.unit;
  const displayValue = statusPresentation
    ? statusPresentation.label
    : isLoading
      ? '...'
      : activeTripSelectionStat
        ? formatTripStat(activeTripSelectionStat, selectionValue, decimals)
        : formatMetricValue(
            resolvedValue,
            unit,
            figureDigits(
              options.dataSource === 'metric' ? options.metric : configuredValuePath(options, sourceValues),
              decimals,
            ),
          );
  const inlineSecondary = statusPresentation
    ? ''
    : isLoading
      ? ''
      : activeTripSelectionStat
        ? ''
        : resolveInlineSecondary(options, sourceValues, decimals);
  const secondary = statusPresentation
    ? (statusPresentation.secondaryText ?? '')
    : isLoading
      ? ''
      : activeTripSelectionStat
        ? ''
        : resolveTemplate(options.secondaryTemplate, sourceValues, decimals);
  const lastUpdatedLabel = activeTripSelectionStat ? null : statusPresentation?.lastUpdatedLabel ?? null;
  // A stale reading with a secondary line would stack two small lines under the
  // value and overflow a default-height chip; share one line instead.
  const footnoteText =
    lastUpdatedLabel && secondary ? `${secondary} · ${lastUpdatedLabel}` : lastUpdatedLabel;
  const valueToneClass = statusPresentation
    ? statusToneClass(statusPresentation.variant)
    : options.valueColor === 'accent'
      ? 'text-accent'
      : 'text-fg';
  const valueToneStyle = !statusPresentation && options.valueColor === 'data'
    ? { color: metricValueColor }
    : undefined;
  const sourceLoaded =
    options.dataSource === 'metric'
      ? (dashboardDataAvailable ? metricsLoaded : fetchedValue !== undefined) || (metric === 'avg_efficiency' && Boolean(efficiencySummary))
      : cost
        ? cost.loaded
        : Boolean({ batteryHealth: health, chargingSummary, efficiencySummary, vehicleStatus: status, costPerMile: null }[options.dataSource]);
  const load = loadStateOf(sourceLoaded, cost ? cost.refreshing : dashboardDataAvailable ? dashboardRefreshing : isLoading);
  const info = buildSensorInfo({
    title,
    definition,
    options,
    metric,
    displayValue,
    missing: statusPresentation ? statusPresentation.renderUnavailableChip : displayValue === '-' || isLoading,
    load,
    range: timeframeScope === 'range' && !isLifetimeTimeframe,
    tagFiltered: hasTripTagFilter(ctx),
    outsideRange,
    selectedTrips: showsSelection ? selectedTrips.length : 0,
    efficiency: efficiencySummary,
    charging: chargingSummary,
    health,
    status,
    updated: lastUpdatedLabel,
    cost: cost ? costPerMileInfo({ card: cost, load, selectedTrips: selectedTrips.length, tagFiltered: hasTripTagFilter(ctx) }) : null,
  });

  const isDailyDelta = options.chartType === 'daily_delta';
  const sparklineType: MiniSparklineType = isDailyDelta
    ? 'bar'
    : (options.chartType as MiniSparklineType);
  const spriteData = isDailyDelta
    ? followsDateRange(metric ?? '', timeframeScope, options.windowDays)
      ? seriesToRangeTotals(series, ctx.from, ctx.to)
      : isEventTotalMetric(metric ?? '')
        ? seriesToDailyTotals(series, options.windowDays)
        : seriesToDailyDeltas(series, options.windowDays)
    : deriveSpriteData(
        series,
        allowLatestFallback ? resolvedValue : null,
        value?.ts ?? ctx.to ?? new Date().toISOString()
      );
  const showSprite = options.showSprite && options.chartType !== 'none' && !showsSelection;
  const spriteColor = metricColor;

  // In a narrow chip a longer title, its "i" and the Lifetime badge do not all fit. There the
  // badge gives way, and the popup says it instead.
  const badgeCanYield = timeframeScope === 'lifetime' && title.length + options.labelSuffix.length > SHORT_TITLE_CHARS;
  const withLifetimeNote = (content: SensorChipInfo | null) => content && badgeCanYield
    ? { ...content, notes: [...(content.notes ?? []), LIFETIME_NOTE] }
    : content;
  const chargingKind = needsCharging ? CHARGING_CARD_KINDS[instance.definitionId] : undefined;
  const renderCard = (
    chartLink: ResolvedChartLink | null,
    details?: ChargingCardDetails,
    onInfoOpenChange?: (open: boolean) => void,
    extraLine?: string | null,
  ) => (
    <SensorChipCard
      title={title}
      {...(options.labelSuffix ? { labelSuffix: options.labelSuffix } : {})}
      titleAddons={
        timeframeScope === 'lifetime' ? (
          <Badge
            size="sm"
            variant="default"
            className={cn(
              'min-w-0 rounded-md px-1.5 py-0.5 font-semibold @max-[15rem]/chip:px-1',
              badgeCanYield && (details ?? info) && '@max-[15rem]/chip:sr-only',
            )}
          >
            <span className="truncate">Lifetime</span>
          </Badge>
        ) : null
      }
      info={withLifetimeNote(details
        ? { value: isLoading ? null : displayValue, ...info, meaning: info?.meaning ?? details.meaning, detail: details.detail }
        : info)}
      onInfoOpenChange={onInfoOpenChange}
      {...(options.showSubtitle && options.subtitle ? { subtitle: options.subtitle } : {})}
      icon={options.icon}
      {...(hasVisualMetricColor ? { iconColor: metricColor } : {})}
      accentBorder={options.accentBorder}
      accentColor={metricColor}
      {...(showSprite
        ? {
            sprite: {
              data: spriteData,
              type: sparklineType,
              color: spriteColor,
              timeFilter: options.timeFilter,
              smoothness: options.smoothness,
            },
          }
        : {})}
      centered={!showsSelection && !showSprite}
      value={renderStatusValue({
        presentation: statusPresentation,
        displayValue,
        valueToneClass,
        ...(valueToneStyle ? { valueToneStyle } : {}),
        valueSize: options.valueSize,
      })}
      {...(inlineSecondary ? { inlineSecondary } : {})}
      footnote={
        selectionLabel ? (
          <p className="mt-0.5 text-[10px] text-fg-tertiary">{selectionLabel}</p>
        ) : footnoteText ? (
          <p className="mt-0.5 truncate text-[11px] text-fg-tertiary" title={info ? undefined : footnoteText}>
            {footnoteText}
          </p>
        ) : null
      }
      secondary={lastUpdatedLabel ? null : secondary || extraLine || null}
      {...(chartLink ? { link: { target: chartLink.target, label: chartLink.label, openLabel: chartLink.openLabel, onActivate: chartLink.activate } } : {})}
    />
  );

  // A card pointed at another figure keeps its id, and the average is not about that figure.
  const showsTotalCost = instance.definitionId === 'charging_total_cost'
    && options.dataSource === 'chargingSummary'
    && options.valuePath === 'total_cost_usd'
    && !options.valueFormula;
  if (showsTotalCost) {
    return (
      <ChargingAveragePrice ctx={ctx}>
        {(line) => (
          <ChartLinkResolver instance={instance}>
            {(chartLink) => renderCard(chartLink, undefined, undefined, line)}
          </ChartLinkResolver>
        )}
      </ChargingAveragePrice>
    );
  }
  if (!chargingKind) return <ChartLinkResolver instance={instance}>{renderCard}</ChartLinkResolver>;
  return (
    <ChargingDetails kind={chargingKind} ctx={ctx} hasReason={Boolean(info?.reasons?.length)}>
      {(details, onInfoOpenChange) => (
        <ChartLinkResolver instance={instance}>
          {(chartLink) => renderCard(chartLink, details, onInfoOpenChange)}
        </ChartLinkResolver>
      )}
    </ChargingDetails>
  );
}

function resolveSensorVisualColor(
  curveColor: ChartColorToken | ChartColorDefinition | undefined,
  automaticColor: ChartColorToken,
  isDark: boolean,
) {
  if (typeof curveColor === 'string') return getChartColor(curveColor);
  if (curveColor?.mode === 'token') return getChartColor(curveColor.token);
  if (curveColor?.mode === 'custom') return isDark ? curveColor.dark : curveColor.light;
  return getChartColor(automaticColor);
}

const DAY_MS = 86_400_000;

function isOutsideRange(ts: string | null | undefined, from: string | null | undefined, to: string | null | undefined) {
  const at = ts ? Date.parse(ts) : NaN;
  if (!Number.isFinite(at)) return false;
  const start = from ? Date.parse(from) : NaN;
  // A date without a time runs to the end of that day.
  const end = to ? Date.parse(to) + (to.length === 10 ? DAY_MS : 0) : NaN;
  return at < start || at > end;
}

function hasTripTagFilter(ctx: WidgetCtx) {
  return Boolean(ctx.tripTagFilter?.tagIds?.length || ctx.tripTagFilter?.untagged);
}

function resolveInlineSecondary(
  options: Required<SensorChipOptions>,
  values: Record<string, unknown>,
  decimals: CardDecimals | undefined
) {
  if (options.inlineSecondaryTemplate) {
    return resolveTemplate(options.inlineSecondaryTemplate, values, decimals);
  }

  const value = options.inlineSecondaryFormula
    ? resolveFormula(options.inlineSecondaryFormula, values)
    : resolveNumberPath(values, options.inlineSecondaryPath);

  if (value == null) return '';
  const digits = figureDigits(options.inlineSecondaryFormula ? '' : options.inlineSecondaryPath, decimals);
  return `${options.inlineSecondaryPrefix}${formatMetricValue(value, options.inlineSecondaryUnit, digits)}`;
}

/** Whether any figure on the chip can carry decimals: counts, durations and words cannot. */
function hasDecimalFigures(options: Required<SensorChipOptions>) {
  // Vehicle status chips show the status in words.
  if (options.dataSource === 'vehicleStatus') return false;
  const main = options.dataSource === 'metric'
    ? options.metric !== 'avg_trip_duration' && !isCountFigure(options.metric)
    : options.unit !== 'min' && (Boolean(options.valueFormula) || !isCountFigure(options.valuePath));
  const inline = options.inlineSecondaryTemplate
    ? templateHasDecimalFigures(options.inlineSecondaryTemplate)
    : options.inlineSecondaryUnit !== 'min' && (Boolean(options.inlineSecondaryFormula)
      || (Boolean(options.inlineSecondaryPath) && !isCountFigure(options.inlineSecondaryPath)));
  return main || inline || templateHasDecimalFigures(options.secondaryTemplate);
}

function templateHasDecimalFigures(template: string) {
  return Array.from(template.matchAll(/\[([^\]:]+)(?::([^\]]+))?\]/g)).some(([, path = '', format]) =>
    !isCountFigure(path.trim()) && format !== 'int' && format !== 'integer' && format !== 'min');
}

/** Net consumption reads the summary; gross needs it to say why it is missing. */
function usesEfficiencySummary(metric: string | null) {
  return metric === 'avg_efficiency' || metric === 'avg_gross_efficiency';
}

function usesStatus(options: Required<SensorChipOptions>) {
  return [
    options.valuePath,
    options.fallbackValuePath,
    options.valueFormula,
    options.inlineSecondaryPath,
    options.inlineSecondaryFormula,
    options.inlineSecondaryTemplate,
    options.secondaryTemplate,
  ].some((value) => value.includes('status.'));
}

function deriveSpriteData(
  series: Array<{ ts?: string; value: number | null | undefined }>,
  currentValue: number | null | undefined,
  currentTs: string
) {
  const finiteSeries = series.filter(
    (point) => typeof point.value === 'number' && Number.isFinite(point.value)
  );
  if (finiteSeries.length > 0) return finiteSeries;
  if (typeof currentValue === 'number' && Number.isFinite(currentValue)) {
    return [{ ts: currentTs, value: currentValue }];
  }
  return [];
}

function renderStatusValue({
  presentation,
  displayValue,
  valueToneClass,
  valueToneStyle,
  valueSize,
}: {
  presentation: ReturnType<typeof presentVehicleStatusDefinition> | null;
  displayValue: string;
  valueToneClass: string;
  valueToneStyle?: React.CSSProperties;
  valueSize: Required<SensorChipOptions>['valueSize'];
}) {
  if (presentation?.renderUnavailableChip) {
    return (
      <Badge
        variant="info"
        className="rounded-full font-semibold"
        data-testid="sensor-unavailable-chip"
      >
        {displayValue}
      </Badge>
    );
  }

  return (
    <SensorChipValue
      toneClass={valueToneClass}
      {...(valueToneStyle ? { style: valueToneStyle } : {})}
      size={valueSize}
    >
      {displayValue}
    </SensorChipValue>
  );
}

function statusToneClass(tone: StatusTone) {
  if (tone === 'success') return 'text-status-positive';
  if (tone === 'warning') return 'text-status-warning';
  if (tone === 'danger') return 'text-status-danger';
  if (tone === 'info') return 'text-status-info';
  return 'text-fg';
}

function legacySmoothingToTimeFilter(value: unknown, chartType: SensorChartType | 'none'): TimeFilterWindow {
  if (chartType === 'bar' || chartType === 'daily_delta') return DEFAULT_SPRITE_TIME_FILTER;
  if (chartType !== 'line' && chartType !== 'area') return 'raw';
  return value === false || value === 0 ? 'raw' : DEFAULT_SPRITE_TIME_FILTER;
}

function legacyCurveSmoothingToSmoothness(value: unknown, chartType: SensorChartType | 'none'): CurveSmoothness {
  if (chartType !== 'line' && chartType !== 'area') return 'straight';
  return normalizeCurveSmoothness(value, DEFAULT_CURVE_SMOOTHNESS);
}

function sensorDataRequirements(instance: WidgetInstance): DashboardDataRequirements {
  const options = readOptions(instance);
  const metric = options.dataSource === 'metric' && options.metric ? options.metric : null;
  return {
    ...(metric ? {
      metrics: [{
        metric,
        include_latest: true,
        include_series: options.chartType !== 'none',
      }],
    } : {}),
    ...(options.dataSource === 'batteryHealth' ? { batteryHealth: true } : {}),
    ...(options.dataSource === 'chargingSummary' ? { chargingSummary: true } : {}),
    ...(usesEfficiencySummary(metric) || options.dataSource === 'efficiencySummary' ? { efficiencySummary: true } : {}),
    ...(options.dataSource === 'vehicleStatus' || usesStatus(options) ? { status: true } : {}),
  };
}

for (const definition of SENSOR_DEFINITIONS) {
  const cumulative = definition.cumulative === true;
  registerWidget({
    componentType: 'sensor',
    definitionId: definition.id,
    title: definition.title,
    defaultSize: { w: 3, h: 2 },
    minSize: { w: 2, h: 2 },
    defaultOptions: {
      metric: definition.metric ?? '',
      icon: definition.icon,
      chartType: definition.chartType,
      dataSource: definition.dataSource ?? 'metric',
      valuePath: definition.valuePath ?? '',
      fallbackValuePath: definition.fallbackValuePath ?? '',
      valueFormula: definition.valueFormula ?? '',
      unit: definition.unit ?? null,
      inlineSecondaryPath: definition.inlineSecondaryPath ?? '',
      inlineSecondaryFormula: definition.inlineSecondaryFormula ?? '',
      inlineSecondaryTemplate: definition.inlineSecondaryTemplate ?? '',
      inlineSecondaryUnit: definition.inlineSecondaryUnit ?? null,
      inlineSecondaryPrefix: definition.inlineSecondaryPrefix ?? '',
      secondaryTemplate: definition.secondaryTemplate ?? '',
      helpText: definition.helpText ?? '',
      labelSuffix: definition.labelSuffix ?? '',
      valueMode: definition.valueMode,
      valueColor: definition.valueColor ?? 'accent',
      showSprite: definition.chartType !== 'none',
      timeFilter: definition.chartType === 'line' || definition.chartType === 'area' || definition.chartType === 'bar' || definition.chartType === 'daily_delta'
        ? DEFAULT_SPRITE_TIME_FILTER
        : 'raw',
      showSubtitle: false,
      accentBorder: definition.accent ?? false,
      valueSize: 'md',
      ...(cumulative ? { windowDays: DEFAULT_WINDOW_DAYS } : {}),
    },
    editor: {
      category: 'Sensors',
      description:
        definition.dataSource === 'metric'
          ? 'Resizable sensor chip backed by the metric catalog.'
          : 'Resizable sensor chip backed by dashboard summary data.',
    },
    dataRequirements: sensorDataRequirements,
    supportsDecimals: (instance) => hasDecimalFigures(readOptions(instance)),
    component: SensorChipWidget,
  });
}
