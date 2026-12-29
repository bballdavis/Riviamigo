import React, { useEffect, useMemo, useState } from 'react';
import { Save, Trash2 } from 'lucide-react';
import { useMetricCatalog } from '@riviamigo/hooks';
import {
  ChartColorField,
  CHART_COLOR_TOKENS,
  CHART_SERIES_TOKENS,
  chartSmoothingOptions,
  chartSmoothingSettings,
  DEFAULT_CURVE_SMOOTHNESS,
  DEFAULT_SPRITE_TIME_FILTER,
  normalizeCurveSmoothness,
  resolveChartSmoothingLevel,
  normalizeTimeFilter,
  TIME_FILTER_OPTIONS,
  timeFilterLabel,
  getChartColor,
  type CurveSmoothness,
  type TimeFilterWindow,
} from '@riviamigo/ui/charts';
import { useDocumentPalette } from '@riviamigo/ui/hooks';
import type { ChartColorDefinition, ChartColorToken } from '@riviamigo/types';
import { SelectPicker } from '@riviamigo/ui/primitives';
import { getWidgetForInstance } from '../registry';
import type { WidgetInstance } from '../schema';
import {
  getWidgetVisibilityRules,
  setVehicleConnectionVisibility,
} from '../dashboardVisibility';
import { getChartDefinitions, type DashboardChartPage } from '../charts/catalog';
import {
  getSensorDefinition,
  getSensorDataAccent,
  resolveSensorColorToken,
  SENSOR_DEFINITIONS,
  type SensorDataSource,
  type SensorValueColor,
} from '../widgets/sensor/sensorDefinitions';
import {
  getOverviewStatOptions,
  resolveOverviewStatIds,
} from '../widgets/custom/overviewStats';
import {
  OVERVIEW_MAP_MODE_OPTIONS,
  OVERVIEW_MAP_STYLE_OPTIONS,
  resolveOverviewMapOptions,
  type OverviewMapMode,
  type OverviewMapStyle,
} from '../widgets/custom/overviewMap';
import { DECIMAL_CHOICES, readDecimals } from '../widgets/decimals';
import { IconPicker } from './IconPicker';
import { LinkedChartField } from './LinkedChartField';
import { LinkedTableField, offersLinkedTable } from './LinkedTableField';
import { resolveIconId } from './iconMigration';
import { DEFAULT_WINDOW_DAYS, followsDateRange } from './dailyDelta';


/** Drawer background color — matches EditorDrawer's --rm-bg. Fields stack on top. */
const FIELD_BG = 'bg-bg-elevated';
const SECTION_BG = 'bg-bg-surface/30';

interface WidgetEditFormProps {
  widget: WidgetInstance;
  onChange: (next: WidgetInstance) => void;
  onClose: () => void;
  onRemove?: () => void;
  /** Every widget on the dashboard, for settings that point at another widget. */
  dashboardWidgets?: readonly WidgetInstance[];
  dashboardSlug?: string;
}

const NO_WIDGETS: readonly WidgetInstance[] = [];

export function WidgetEditForm({
  widget,
  onChange,
  onClose,
  onRemove,
  dashboardWidgets = NO_WIDGETS,
  dashboardSlug,
}: WidgetEditFormProps) {
  const def = getWidgetForInstance(widget);
  const { data: catalog = [] } = useMetricCatalog();
  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);

  const sensorMode = widget.componentType === 'sensor';
  const chartMode = widget.componentType === 'chart';
  const customMode = widget.componentType === 'custom';
  const sensorDefinition = sensorMode ? getSensorDefinition(widget.definitionId) : undefined;
  const decimalsSupported = def?.supportsDecimals?.(widget) === true;

  const options = (widget.options ?? {}) as Record<string, unknown>;
  const overviewVehicleMode = customMode && widget.definitionId === 'overview.vehicle';
  const overviewStatIds = resolveOverviewStatIds(options.stats);
  const overviewStatOptions = useMemo(() => getOverviewStatOptions(), []);
  const overviewMap = resolveOverviewMapOptions(options);
  const title = widget.title ?? '';
  const connectionVisibility = getWidgetVisibilityRules(widget)
    .find((rule) => rule.type === 'vehicle-connection')?.value ?? 'always';
  const dataSource = isSensorDataSource(options.dataSource)
    ? options.dataSource
    : sensorDefinition?.dataSource ?? 'metric';
  const metric = typeof options.metric === 'string' ? options.metric : sensorDefinition?.metric ?? 'total_miles';
  const palette = useDocumentPalette();
  const automaticCurveColor = getChartColor(resolveSensorColorToken(metric, sensorDefinition, palette));
  const chartType = typeof options.chartType === 'string' ? options.chartType : sensorDefinition?.chartType ?? 'line';
  const timeframeScope = typeof options.timeframeScope === 'string' ? options.timeframeScope : sensorDefinition?.timeframeScope ?? 'range';
  const curveColor = normalizeChartColor(options.curveColor);
  const timeFilterSupported = supportsSpriteTimeFilter(chartType);
  const timeFilter = normalizeTimeFilter(
    options.timeFilter,
    legacySmoothingToTimeFilter(options.curveSmoothing, chartType),
  );
  const timeFilterIndex = Math.max(0, TIME_FILTER_OPTIONS.findIndex((option) => option.value === timeFilter));
  const smoothnessSupported = chartType === 'line' || chartType === 'area';
  const smoothness = normalizeCurveSmoothness(options.smoothness, legacyCurveSmoothingToSmoothness(options.curveSmoothing, chartType));
  // Lines and areas get one smoothing scale. Bars keep the separate time-bin
  // control below, because a window there adds values up rather than evening
  // them out.
  const smoothingSupport = { timeWindows: smoothnessSupported && timeFilterSupported, curve: smoothnessSupported };
  const smoothingOptions = chartSmoothingOptions(smoothingSupport);
  const smoothingIndex = Math.max(
    0,
    smoothingOptions.findIndex((option) => option.value === resolveChartSmoothingLevel(timeFilter, smoothness, smoothingSupport)),
  );
  const smoothingOption = smoothingOptions[smoothingIndex];
  const valueSize = typeof options.valueSize === 'string' ? options.valueSize : 'md';
  const valueMode = typeof options.valueMode === 'string' ? options.valueMode : sensorDefinition?.valueMode ?? 'latest';
  const iconId = resolveIconId(typeof options.icon === 'string' ? options.icon : sensorDefinition?.icon);
  const showSprite = typeof options.showSprite === 'boolean' ? options.showSprite : chartType !== 'none';
  const accentBorder = typeof options.accentBorder === 'boolean' ? options.accentBorder : sensorDefinition?.accent === true;
  const valueColor = isSensorValueColor(options.valueColor) ? options.valueColor : sensorDefinition?.valueColor ?? 'accent';
  const showSubtitle = options.showSubtitle === true;
  const subtitle = typeof options.subtitle === 'string' ? options.subtitle : '';
  const valuePath = typeof options.valuePath === 'string' ? options.valuePath : sensorDefinition?.valuePath ?? '';
  const fallbackValuePath = typeof options.fallbackValuePath === 'string' ? options.fallbackValuePath : sensorDefinition?.fallbackValuePath ?? '';
  const valueFormula = typeof options.valueFormula === 'string' ? options.valueFormula : sensorDefinition?.valueFormula ?? '';
  const unit = typeof options.unit === 'string' ? options.unit : sensorDefinition?.unit ?? '';
  const inlineSecondaryPath = typeof options.inlineSecondaryPath === 'string' ? options.inlineSecondaryPath : sensorDefinition?.inlineSecondaryPath ?? '';
  const inlineSecondaryFormula = typeof options.inlineSecondaryFormula === 'string' ? options.inlineSecondaryFormula : sensorDefinition?.inlineSecondaryFormula ?? '';
  const inlineSecondaryTemplate = typeof options.inlineSecondaryTemplate === 'string' ? options.inlineSecondaryTemplate : sensorDefinition?.inlineSecondaryTemplate ?? '';
  const inlineSecondaryUnit = typeof options.inlineSecondaryUnit === 'string' ? options.inlineSecondaryUnit : sensorDefinition?.inlineSecondaryUnit ?? '';
  const inlineSecondaryPrefix = typeof options.inlineSecondaryPrefix === 'string' ? options.inlineSecondaryPrefix : sensorDefinition?.inlineSecondaryPrefix ?? '';
  const secondaryTemplate = typeof options.secondaryTemplate === 'string' ? options.secondaryTemplate : sensorDefinition?.secondaryTemplate ?? '';
  const labelSuffix = typeof options.labelSuffix === 'string' ? options.labelSuffix : sensorDefinition?.labelSuffix ?? '';
  const windowDays =
    typeof options.windowDays === 'number' && Number.isFinite(options.windowDays)
      ? Math.max(1, Math.min(365, Math.round(options.windowDays)))
      : DEFAULT_WINDOW_DAYS;

  const chartPage = isDashboardChartPage(options.page) ? options.page : undefined;
  const chartDefinitions = getChartDefinitions(chartPage);
  const metricOptions = catalog.length > 0
    ? catalog.map((entry) => ({ value: entry.id, label: entry.label }))
    : SENSOR_DEFINITIONS
      .filter((entry) => (entry.dataSource ?? 'metric') === 'metric')
      .map((entry) => ({ value: entry.metric ?? entry.id, label: entry.title }));
  const configuredChartIds = Array.isArray(options.chartIds)
    ? options.chartIds.filter(
        (id): id is string =>
          typeof id === 'string' && chartDefinitions.some((d) => d.id === id)
      )
    : [];
  const selectedChartIds =
    configuredChartIds.length > 0 ? configuredChartIds : chartDefinitions.map((d) => d.id);
  const selectedChartIdSet = new Set(selectedChartIds);
  const selectedChartId =
    typeof options.chartId === 'string' && selectedChartIdSet.has(options.chartId)
      ? options.chartId
      : selectedChartIds[0] ?? chartDefinitions[0]?.id ?? '';
  const showPicker = options.showPicker !== false;
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [advancedText, setAdvancedText] = useState(() => JSON.stringify(options, null, 2));
  const [advancedError, setAdvancedError] = useState<string | null>(null);

  const formId = useMemo(() => widget.id, [widget.id]);
  useEffect(() => {
    setAdvancedText(JSON.stringify(options, null, 2));
    setAdvancedError(null);
  }, [formId]);

  useEffect(() => {
    if (!advancedOpen) {
      setAdvancedText(JSON.stringify(options, null, 2));
      setAdvancedError(null);
    }
  }, [advancedOpen, options]);

  function patch(patchOptions: Record<string, unknown>) {
    onChange({ ...widget, options: { ...options, ...patchOptions } });
  }

  function clearOption(key: string) {
    const next = { ...options };
    delete next[key];
    onChange({ ...widget, options: next });
  }

  /** A card links to a chart or to a table, never both. */
  function setLink(key: 'linkedChart' | 'linkedTable', link: unknown) {
    const next: Record<string, unknown> = { ...options };
    delete next.linkedChart;
    delete next.linkedTable;
    if (link) next[key] = link;
    onChange({ ...widget, options: next });
  }

  function patchTitle(next: string) {
    onChange({ ...widget, title: next.trim() ? next : undefined });
  }

  function applyAdvanced() {
    try {
      const parsed = JSON.parse(advancedText || '{}') as Record<string, unknown>;
      onChange({ ...widget, options: parsed });
      setAdvancedError(null);
    } catch (error) {
      setAdvancedError(error instanceof Error ? error.message : 'Invalid JSON');
    }
  }

  function handleChartTypeChange(nextType: string) {
    patch({
      chartType: nextType,
      timeFilter: supportsSpriteTimeFilter(nextType)
        ? supportsSpriteTimeFilter(chartType)
          ? timeFilter
          : DEFAULT_SPRITE_TIME_FILTER
        : 'raw',
      smoothness: nextType === 'line' || nextType === 'area'
        ? smoothnessSupported ? smoothness : DEFAULT_CURVE_SMOOTHNESS
        : 'straight',
    });
  }

  function toggleChartDefinition(id: string) {
    const nextIds = selectedChartIdSet.has(id)
      ? selectedChartIds.filter((cid) => cid !== id)
      : [...selectedChartIds, id];
    const safeIds = nextIds.length > 0 ? nextIds : [id];
    patch({
      chartIds: safeIds,
      chartId: safeIds.includes(selectedChartId) ? selectedChartId : safeIds[0],
    });
  }

  return (
    <div className="flex flex-col">
      {/* Sticky header — pins to top of the EditorDrawer scroll container */}
      <div
        className="sticky top-0 z-10 flex items-center justify-between gap-2 px-3 pb-2 pt-3"
        style={{ backgroundColor: 'var(--rm-bg-page)' }}
      >
        <div className="min-w-0">
          <p className="text-[10px] font-medium uppercase tracking-wider text-fg-tertiary">
            Editing
          </p>
          <h2 className="truncate text-sm font-semibold text-fg">
            {def?.title ?? `${widget.componentType}/${widget.definitionId}`}
          </h2>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="text-[11px] font-medium text-fg-tertiary">Component</span>
          <button
            type="button"
            onClick={onClose}
            title="Save component"
            className="flex items-center justify-center rounded-lg bg-accent p-2 text-fg-on-accent transition-colors hover:bg-accent/90"
          >
            <Save className="h-4 w-4" />
          </button>
          {onRemove ? (
            <button
              type="button"
              onClick={() => setConfirmRemoveOpen(true)}
              title="Remove component"
              aria-label="Remove component"
              className="flex items-center justify-center rounded-lg border border-border p-2 text-fg-tertiary transition-colors hover:border-status-danger/60 hover:text-status-danger"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          ) : null}
        </div>
      </div>

      <div className="flex flex-col gap-3 px-3 pb-3">
        <Section title="Identity">
          <Field label="Title">
            <input
              value={title}
              onChange={(e) => patchTitle(e.target.value)}
              placeholder={def?.title ?? ''}
              className={`w-full rounded-lg border border-border ${FIELD_BG} px-3 py-2 text-sm text-fg outline-none focus:border-accent`}
            />
          </Field>
          {sensorMode ? (
            <Field label="Icon">
              <IconPicker value={iconId} onChange={(next) => patch({ icon: next })} />
            </Field>
          ) : null}
          {sensorMode ? (
            <div className="grid grid-cols-2 gap-2">
              <Field label="Value size">
                <SelectPicker
                  className="w-full"
                  value={valueSize}
                  onChange={(value) => patch({ valueSize: value })}
                  aria-label="Value size"
                  options={[{ value: 'sm', label: 'Small' }, { value: 'md', label: 'Medium' }, { value: 'lg', label: 'Large' }]}
                />
              </Field>
              <ToggleSwitch
                label="Show subtitle"
                checked={showSubtitle}
                onChange={(c) => patch({ showSubtitle: c })}
              />
            </div>
          ) : null}
          {sensorMode && showSubtitle ? (
            <Field label="Subtitle">
              <input
                value={subtitle}
                onChange={(e) => patch({ subtitle: e.target.value })}
                className={`w-full rounded-lg border border-border ${FIELD_BG} px-3 py-2 text-sm text-fg outline-none focus:border-accent`}
              />
            </Field>
          ) : null}
        </Section>

        <Section title="Visibility">
          <Field label="Show this widget">
            <SelectPicker
              className="w-full"
              value={connectionVisibility}
              onChange={(value) => onChange(setVehicleConnectionVisibility(
                widget,
                value === 'plugged' || value === 'unplugged' ? value : null,
              ))}
              aria-label="Widget visibility"
              options={[
                { value: 'always', label: 'Always' },
                { value: 'plugged', label: 'Vehicle plugged in' },
                { value: 'unplugged', label: 'Vehicle unplugged' },
              ]}
            />
          </Field>
        </Section>

        {/* Cost per Mile works out its own figure, so there is no source or formula to pick. */}
        {sensorMode && dataSource !== 'costPerMile' ? (
          <Section title="Sensor">
            <Field label="Data source">
              <SelectPicker
                className="w-full"
                value={dataSource}
                onChange={(value) => patch({ dataSource: value as SensorDataSource })}
                aria-label="Data source"
                options={[
                  { value: 'metric', label: 'Metric catalog' },
                  { value: 'batteryHealth', label: 'Battery health' },
                  { value: 'chargingSummary', label: 'Charging summary' },
                  { value: 'vehicleStatus', label: 'Vehicle status' },
                ]}
              />
            </Field>
            {dataSource === 'metric' ? (
              <>
                <Field label="Metric">
                  <SelectPicker
                    className="w-full"
                    value={metric}
                    onChange={(value) => patch({ metric: value })}
                    aria-label="Metric"
                    options={metricOptions}
                  />
                </Field>
                <Field label="Aggregation">
                  <SelectPicker
                    className="w-full"
                    value={valueMode}
                    onChange={(value) => patch({ valueMode: value })}
                    aria-label="Aggregation"
                    options={[
                      { value: 'latest', label: 'Latest' },
                      { value: 'sum', label: 'Sum' },
                      { value: 'avg', label: 'Average' },
                      { value: 'count', label: 'Count' },
                    ]}
                  />
                </Field>
              </>
            ) : (
              <div className="grid gap-2">
                <Field label="Value path">
                  <input
                    value={valuePath}
                    onChange={(e) => patch({ valuePath: e.target.value })}
                    placeholder="usable_now_kwh"
                    className={`w-full rounded-lg border border-border ${FIELD_BG} px-3 py-2 text-sm text-fg outline-none focus:border-accent`}
                  />
                </Field>
                <Field label="Fallback path">
                  <input
                    value={fallbackValuePath}
                    onChange={(e) => patch({ fallbackValuePath: e.target.value })}
                    placeholder="charge_count"
                    className={`w-full rounded-lg border border-border ${FIELD_BG} px-3 py-2 text-sm text-fg outline-none focus:border-accent`}
                  />
                </Field>
                <Field label="Formula">
                  <input
                    value={valueFormula}
                    onChange={(e) => patch({ valueFormula: e.target.value })}
                    placeholder="([home_kwh] / [total_energy_kwh]) * 100"
                    className={`w-full rounded-lg border border-border ${FIELD_BG} px-3 py-2 text-sm text-fg outline-none focus:border-accent`}
                  />
                </Field>
                <Field label="Unit">
                  <input
                    value={unit ?? ''}
                    onChange={(e) => patch({ unit: e.target.value || null })}
                    placeholder="%, mi, kWh, USD"
                    className={`w-full rounded-lg border border-border ${FIELD_BG} px-3 py-2 text-sm text-fg outline-none focus:border-accent`}
                  />
                </Field>
              </div>
            )}
          </Section>
        ) : null}

        {sensorMode ? (
          <Section title="Display Language">
            <div className="grid grid-cols-2 gap-2">
              <Field label="Label suffix">
                <input
                  value={labelSuffix}
                  onChange={(e) => patch({ labelSuffix: e.target.value })}
                  placeholder="now/new"
                  className={`w-full rounded-lg border border-border ${FIELD_BG} px-3 py-2 text-sm text-fg outline-none focus:border-accent`}
                />
              </Field>
              <Field label="Value color">
                <SelectPicker
                  className="w-full"
                  value={valueColor}
                  onChange={(value) => patch({ valueColor: value as SensorValueColor })}
                  aria-label="Value color"
                  options={[
                    ...(getSensorDataAccent(metric, sensorDefinition) ? [{ value: 'data', label: 'Automatic' }] : []),
                    { value: 'accent', label: 'Accent' },
                    { value: 'default', label: 'Default' },
                  ]}
                />
              </Field>
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,5rem)] gap-2">
              <Field label="Inline path">
                <input
                  value={inlineSecondaryPath}
                  onChange={(e) => patch({ inlineSecondaryPath: e.target.value })}
                  placeholder="usable_new_kwh"
                  className={`w-full rounded-lg border border-border ${FIELD_BG} px-3 py-2 text-sm text-fg outline-none focus:border-accent`}
                />
              </Field>
              <Field label="Prefix">
                <input
                  value={inlineSecondaryPrefix}
                  onChange={(e) => patch({ inlineSecondaryPrefix: e.target.value })}
                  placeholder="/"
                  className={`w-full rounded-lg border border-border ${FIELD_BG} px-3 py-2 text-sm text-fg outline-none focus:border-accent`}
                />
              </Field>
            </div>
            <Field label="Inline formula">
              <input
                value={inlineSecondaryFormula}
                onChange={(e) => patch({ inlineSecondaryFormula: e.target.value })}
                placeholder="([range_miles] / [battery_level]) * 100"
                className={`w-full rounded-lg border border-border ${FIELD_BG} px-3 py-2 text-sm text-fg outline-none focus:border-accent`}
              />
            </Field>
            <Field label="Inline template">
              <input
                value={inlineSecondaryTemplate}
                onChange={(e) => patch({ inlineSecondaryTemplate: e.target.value })}
                placeholder="/[usable_new_kwh:kWh]"
                className={`w-full rounded-lg border border-border ${FIELD_BG} px-3 py-2 text-sm text-fg outline-none focus:border-accent`}
              />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Inline unit">
                <input
                  value={inlineSecondaryUnit ?? ''}
                  onChange={(e) => patch({ inlineSecondaryUnit: e.target.value || null })}
                  placeholder="kWh"
                  className={`w-full rounded-lg border border-border ${FIELD_BG} px-3 py-2 text-sm text-fg outline-none focus:border-accent`}
                />
              </Field>
              <Field label="Secondary line">
                <input
                  value={secondaryTemplate}
                  onChange={(e) => patch({ secondaryTemplate: e.target.value })}
                  placeholder="Home [home_kwh:kWh] / Away [away_kwh:kWh]"
                  className={`w-full rounded-lg border border-border ${FIELD_BG} px-3 py-2 text-sm text-fg outline-none focus:border-accent`}
                />
              </Field>
            </div>
          </Section>
        ) : null}

        {sensorMode ? (
          <Section title="Background Graph">
            <ToggleSwitch
              label="Enable background graph"
              checked={showSprite}
              onChange={(c) => patch({ showSprite: c })}
            />
            {showSprite ? (
              <div className="grid gap-2">
                <Field label="Graph type">
                  <SelectPicker
                    className="w-full"
                    value={chartType}
                    onChange={handleChartTypeChange}
                    aria-label="Graph type"
                    options={[
                      { value: 'none', label: 'None' },
                      { value: 'line', label: 'Line' },
                      { value: 'area', label: 'Area' },
                      { value: 'bar', label: 'Bar' },
                      { value: 'daily_delta', label: 'Daily delta (per-day change)' },
                    ]}
                  />
                </Field>
                {chartType === 'daily_delta' ? (
                  <Field
                    label={dataSource === 'metric' && followsDateRange(metric, timeframeScope, windowDays)
                      ? `Show last N days (${DEFAULT_WINDOW_DAYS} = the selected date range)`
                      : `Show last ${windowDays} day${windowDays === 1 ? '' : 's'}`}
                  >
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={windowDays}
                      onChange={(e) => {
                        const next = Number(e.target.value);
                        if (Number.isFinite(next)) {
                          patch({ windowDays: Math.max(1, Math.min(365, Math.round(next))) });
                        }
                      }}
                      className={`w-full rounded-lg border border-border ${FIELD_BG} px-3 py-2 text-sm text-fg outline-none focus:border-accent`}
                    />
                  </Field>
                ) : null}
                {smoothingOption ? (
                  <div>
                    <Field label={`Smoothing - ${smoothingOption.label}`}>
                      <input
                        type="range"
                        min={0}
                        max={smoothingOptions.length - 1}
                        step={1}
                        value={smoothingIndex}
                        onChange={(e) => patch(chartSmoothingSettings(smoothingOptions[Number(e.target.value)]!.value))}
                        className="rm-accent-range w-full"
                        aria-label="Smoothing"
                        aria-valuetext={smoothingOption.label}
                      />
                    </Field>
                    <p className="mt-1.5 text-xs text-fg-tertiary">{smoothingOption.description}</p>
                  </div>
                ) : timeFilterSupported ? (
                  <div>
                    <Field label={`Time bins - ${timeFilterLabel(timeFilter)}`}>
                      <input
                        type="range"
                        min={0}
                        max={TIME_FILTER_OPTIONS.length - 1}
                        step={1}
                        value={timeFilterIndex}
                        onChange={(e) => patch({ timeFilter: TIME_FILTER_OPTIONS[Number(e.target.value)]!.value })}
                        className="rm-accent-range w-full"
                        aria-label="Time bins"
                        aria-valuetext={timeFilterLabel(timeFilter)}
                      />
                    </Field>
                    <p className="mt-1.5 text-xs text-fg-tertiary">
                      Raw keeps one bar per reading. Any other window adds the readings in each time bin into one bar.
                    </p>
                  </div>
                ) : null}
                <ChartColorField
                  value={curveColor}
                  {...(sensorMode ? {
                    automatic: {
                      active: options.curveColor == null,
                      color: automaticCurveColor,
                      onSelect: () => clearOption('curveColor'),
                    },
                  } : {})}
                  onChange={(color) => patch({ curveColor: color.mode === 'token' ? color.token : color })}
                />
              </div>
            ) : null}
          </Section>
        ) : null}

        {sensorMode || decimalsSupported ? (
          <Section title="Appearance">
            {decimalsSupported ? (
              <Field label="Decimals">
                <SelectPicker
                  className="w-full"
                  value={String(readDecimals(options) ?? 'auto')}
                  onChange={(value) => (value === 'auto' ? clearOption('decimals') : patch({ decimals: Number(value) }))}
                  aria-label="Decimals"
                  options={[
                    { value: 'auto', label: 'Automatic' },
                    ...DECIMAL_CHOICES.map((choice) => ({ value: String(choice), label: String(choice) })),
                  ]}
                />
              </Field>
            ) : null}
            {sensorMode ? (
              <ToggleSwitch
                label="Orange accent border"
                checked={accentBorder}
                onChange={(c) => patch({ accentBorder: c })}
              />
            ) : null}
          </Section>
        ) : null}

        {sensorMode ? (
          <Section title="Linked chart">
            <LinkedChartField
              options={options}
              dashboardWidgets={dashboardWidgets}
              dashboardSlug={dashboardSlug}
              onChange={(next) => setLink('linkedChart', next)}
            />
          </Section>
        ) : null}

        {sensorMode && offersLinkedTable(options, dashboardWidgets) ? (
          <Section title="Linked table">
            <LinkedTableField
              options={options}
              dashboardWidgets={dashboardWidgets}
              onChange={(next) => setLink('linkedTable', next)}
            />
          </Section>
        ) : null}

        {chartMode ? (
          <Section title="Chart">
            <div className="grid grid-cols-2 gap-2">
              <Field label="Group">
                <SelectPicker
                  className="w-full"
                  value={chartPage ?? ''}
                  onChange={(value) =>
                    patch({ page: value || undefined, chartIds: undefined })
                  }
                  aria-label="Chart group"
                  options={[
                    { value: '', label: 'All charts' },
                    { value: 'overview', label: 'Overview' },
                    { value: 'battery', label: 'Battery' },
                    { value: 'charging', label: 'Charging' },
                    { value: 'efficiency', label: 'Efficiency' },
                    { value: 'trips', label: 'Trips' },
                  ]}
                />
              </Field>
              <Field label="Default chart">
                <SelectPicker
                  className="w-full"
                  value={selectedChartId}
                  onChange={(value) => patch({ chartId: value })}
                  aria-label="Default chart"
                  options={chartDefinitions.map((definition) => ({ value: definition.id, label: definition.title }))}
                />
              </Field>
            </div>
            <ToggleSwitch
              label="Show chart dropdown inside widget"
              checked={showPicker}
              onChange={(c) => patch({ showPicker: c })}
            />
            <div className={`rounded-lg border border-border ${FIELD_BG} p-2`}>
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-fg-secondary">Available charts</span>
                <span className="text-[10px] text-fg-tertiary">
                  {selectedChartIds.length} selected
                </span>
              </div>
              <div className="grid max-h-44 gap-1 overflow-y-auto pr-1">
                {chartDefinitions.map((d) => (
                  <label
                    key={d.id}
                    className="flex cursor-pointer items-start gap-2 rounded-md px-1.5 py-1.5 text-xs text-fg-secondary hover:bg-bg-surface/30"
                  >
                    <input
                      type="checkbox"
                      checked={selectedChartIdSet.has(d.id)}
                      onChange={() => toggleChartDefinition(d.id)}
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--rm-accent)]"
                    />
                    <span className="grid gap-0.5">
                      <span className="font-medium text-fg">{d.title}</span>
                      {d.description ? (
                        <span className="text-[11px] text-fg-tertiary">{d.description}</span>
                      ) : null}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          </Section>
        ) : null}

        {overviewVehicleMode ? (
          <Section title="Stat rows">
            <p className="text-[11px] text-fg-tertiary">
              Choose the five current readings shown beside the vehicle. Search by name. A reading can only appear once. Distances, speeds, temperatures and pressures follow your unit settings.
            </p>
            {overviewStatIds.map((statId, slot) => (
              <Field key={slot} label={`Row ${slot + 1}`}>
                <SelectPicker
                  className="w-full"
                  value={statId}
                  onChange={(next) => {
                    const nextIds = [...overviewStatIds];
                    nextIds[slot] = next;
                    patch({ stats: nextIds });
                  }}
                  aria-label={`Stat row ${slot + 1}`}
                  searchable
                  searchPlaceholder="Search readings"
                  menuClassName="min-w-64"
                  options={overviewStatOptions
                    .filter((option) => option.id === statId || !overviewStatIds.includes(option.id))
                    .map((option) => ({ value: option.id, label: option.label, group: option.group, keywords: option.keywords }))}
                />
              </Field>
            ))}
            <button
              type="button"
              onClick={() => clearOption('stats')}
              className="self-start text-[11px] font-medium text-fg-tertiary underline-offset-2 hover:text-fg hover:underline"
            >
              Reset to defaults
            </button>
          </Section>
        ) : null}

        {overviewVehicleMode ? (
          <Section title="Location map">
            <p className="text-[11px] text-fg-tertiary">
              Adds a cluster and map toggle to the overview header. The cluster view stays the default; the map view shows the current location in place of the stat rows.
            </p>
            <ToggleSwitch
              label="Offer location map"
              checked={overviewMap.enabled}
              onChange={(checked) => (checked ? clearOption('locationMap') : patch({ locationMap: false }))}
            />
            {overviewMap.enabled ? (
              <>
                <Field label="Light or dark">
                  <SelectPicker
                    className="w-full"
                    value={overviewMap.mode}
                    onChange={(next) => patch({ mapMode: next as OverviewMapMode })}
                    aria-label="Map light or dark mode"
                    options={OVERVIEW_MAP_MODE_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
                  />
                </Field>
                <Field label="Map type">
                  <SelectPicker
                    className="w-full"
                    value={overviewMap.style}
                    onChange={(next) => patch({ mapStyle: next as OverviewMapStyle })}
                    aria-label="Map type"
                    options={OVERVIEW_MAP_STYLE_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
                  />
                </Field>
                <p className="text-[11px] text-fg-tertiary">
                  App setting uses the map style chosen in Settings &gt; Appearance.
                </p>
              </>
            ) : null}
          </Section>
        ) : null}

        <details
          open={advancedOpen}
          onToggle={(e) => setAdvancedOpen((e.target as HTMLDetailsElement).open)}
          className={`rounded-lg border border-border ${FIELD_BG}`}
        >
          <summary className="cursor-pointer select-none px-3 py-2 text-[11px] font-medium uppercase tracking-wider text-fg-tertiary hover:text-fg-secondary">
            {customMode ? 'Custom Config (JSON)' : 'Advanced (raw JSON)'}
          </summary>
          <div className="grid gap-2 p-3 pt-0">
            <textarea
              value={advancedText}
              onChange={(e) => setAdvancedText(e.target.value)}
              rows={customMode ? 14 : 8}
              spellCheck={false}
              className="w-full rounded-lg border border-border bg-bg-page/30 px-3 py-2 font-mono text-xs text-fg outline-none focus:border-accent"
            />
            {advancedError ? <p className="text-xs text-status-danger">{advancedError}</p> : null}
            <button
              type="button"
              onClick={applyAdvanced}
              className="self-end rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-fg-on-accent hover:brightness-110"
            >
              Apply JSON
            </button>
          </div>
        </details>
      </div>

      {confirmRemoveOpen ? (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-bg-page/80 backdrop-blur-sm">
          <div className="w-full max-w-sm rounded-xl border border-border bg-bg-surface p-5 shadow-lg">
            <h3 className="text-sm font-semibold text-fg">Delete this widget?</h3>
            <p className="mt-2 text-xs text-fg-tertiary">
              This removes the widget from the current dashboard layout immediately.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmRemoveOpen(false)}
                className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-fg-secondary transition-colors hover:border-border-strong hover:text-fg"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmRemoveOpen(false);
                  onRemove?.();
                }}
                className="rounded-lg border border-status-danger/60 bg-status-danger px-3 py-1.5 text-xs font-medium text-fg-on-accent transition-colors hover:brightness-110"
              >
                Delete Widget
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/* ── Sub-components ── */

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className={`grid gap-2 rounded-xl border border-border ${SECTION_BG} p-3`}>
      <p className="text-[10px] font-medium uppercase tracking-wider text-fg-tertiary">{title}</p>
      {children}
    </section>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="grid gap-1 text-xs font-medium text-fg-secondary">
      <span>{label}</span>
      {children}
    </label>
  );
}

function ToggleSwitch({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`flex w-full items-center justify-between gap-3 rounded-lg border px-3 py-2 text-xs font-medium transition-all ${
        checked
          ? 'border-accent/50 bg-accent/10 text-fg'
          : 'border-border bg-transparent text-fg-secondary hover:border-border-strong hover:text-fg'
      }`}
    >
      <span>{label}</span>
      {/* Pill track */}
      <span
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border px-0.5 transition-all duration-150 ${
          checked
            ? 'border-accent bg-accent shadow-[0_0_0_1px_var(--rm-accent)]'
            : 'border-border-strong bg-bg-elevated'
        }`}
      >
        {/* Thumb */}
        <span
          className={`h-4 w-4 rounded-full border bg-bg-surface shadow-sm ${
            checked ? 'border-accent' : 'border-border-strong'
          }`}
          style={{ transition: 'transform 150ms', transform: checked ? 'translateX(20px)' : 'translateX(0px)' }}
        />
      </span>
    </button>
  );
}

/* ── Helpers ── */

function isDashboardChartPage(value: unknown): value is DashboardChartPage {
  return (
    value === 'overview' ||
    value === 'battery' ||
    value === 'charging' ||
    value === 'efficiency' ||
    value === 'trips'
  );
}

function normalizeChartColor(value: unknown): ChartColorDefinition {
  if (isChartColorToken(value)) return { mode: 'token', token: value };
  if (value && typeof value === 'object') {
    const color = value as Partial<ChartColorDefinition>;
    if (color.mode === 'custom' && typeof color.light === 'string' && typeof color.dark === 'string') {
      return { mode: 'custom', light: color.light, dark: color.dark };
    }
    if (color.mode === 'token' && isChartColorToken(color.token)) return { mode: 'token', token: color.token };
  }
  return { mode: 'token', token: 'accent' };
}

function isChartColorToken(value: unknown): value is ChartColorToken {
  return typeof value === 'string' && ([...CHART_COLOR_TOKENS, ...CHART_SERIES_TOKENS] as readonly string[]).includes(value);
}

function legacySmoothingToTimeFilter(value: unknown, chartType: string): TimeFilterWindow {
  if (chartType === 'bar' || chartType === 'daily_delta') return DEFAULT_SPRITE_TIME_FILTER;
  if ((chartType !== 'line' && chartType !== 'area') || value === false || value === 0) return 'raw';
  return DEFAULT_SPRITE_TIME_FILTER;
}

function legacyCurveSmoothingToSmoothness(value: unknown, chartType: string): CurveSmoothness {
  if (chartType !== 'line' && chartType !== 'area') return 'straight';
  return normalizeCurveSmoothness(value);
}

function isSensorDataSource(value: unknown): value is SensorDataSource {
  return (
    value === 'metric' ||
    value === 'batteryHealth' ||
    value === 'chargingSummary' ||
    value === 'vehicleStatus' ||
    value === 'costPerMile'
  );
}

function isSensorValueColor(value: unknown): value is SensorValueColor {
  return value === 'accent' || value === 'data' || value === 'default';
}

function supportsSpriteTimeFilter(chartType: string) {
  return chartType === 'line' || chartType === 'area' || chartType === 'bar' || chartType === 'daily_delta';
}
