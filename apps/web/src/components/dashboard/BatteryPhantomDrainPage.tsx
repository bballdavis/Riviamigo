import React from 'react';
import {
  DashboardChartWidget,
  DrainFilterChip,
  SensorChipSummary,
  chartBarFilterKey,
  overlapsBarFilter,
  usePageForSort,
  useTableView,
  type ChartBarFilter,
  type WidgetInstance,
} from '@riviamigo/dashboards';
import { useVisitState, visitContext } from '@riviamigo/dashboards/pageVisit';
import { usePhantomDrainPeriods, useVehicleHealth } from '@riviamigo/hooks';
import type { PhantomDrainPeriod } from '@riviamigo/types';
import {
  DataTable,
  PhantomDrainPeriodCard,
  TableControls,
  phantomDrainColumns,
  sortTableRows,
} from '@riviamigo/ui/tables';
import { useTableFit } from '@riviamigo/ui/hooks';
import { ChipRow, EmptyState } from '@riviamigo/ui/primitives';
import { formatMiles, formatPercent } from '@riviamigo/ui/lib/utils';
import { useUnitPreferencesVersion } from '@riviamigo/ui/lib/useUnitPreferencesVersion';
import { DashboardPageShell, type DashboardPageShellRenderState } from './DashboardPageShell';
import type { DashboardPageProps } from './DashboardPage';
import { buildPhantomDrainSummaryCards, summarizePhantomDrainPeriods } from './phantomDrainSummary';
import { ParkedEnergyPanel } from './ParkedEnergyPanel';

const PHANTOM_DRAIN_CHART_INSTANCE: WidgetInstance = {
  id: 'd2000002-0000-0000-0000-000000000010',
  componentType: 'chart',
  definitionId: 'catalog',
  layout: { x: 0, y: 0, w: 12, h: 10 },
  options: {
    page: 'battery',
    chartId: 'phantom-drain',
    chartIds: ['soc-history', 'range-history', 'phantom-drain', 'battery-capacity-mileage', 'projected-range-mileage'],
    showPicker: true,
  },
};

function formatRatioPercent(value: number | null | undefined, decimals = 0) {
  if (value == null || Number.isNaN(value)) return null;
  return formatPercent(value * 100, decimals);
}

function formatPeriodSearchText(period: PhantomDrainPeriod) {
  const parts = [
    period.period_start,
    period.period_end,
    period.duration_hours == null ? null : `${period.duration_hours.toFixed(1)} h`,
    formatRatioPercent(period.sleep_share_pct, 0),
    period.state_coverage_pct == null ? null : `${formatRatioPercent(period.state_coverage_pct, 0)} coverage`,
    period.soc_start == null ? null : formatPercent(period.soc_start, 0),
    period.soc_end == null ? null : formatPercent(period.soc_end, 0),
    period.soc_lost_pct == null ? null : `-${formatPercent(period.soc_lost_pct, 2)}`,
    period.drain_pct_per_hour == null ? null : `drain ${formatPercent(period.drain_pct_per_hour, 2)} / h`,
    period.range_lost_mi == null ? null : formatMiles(period.range_lost_mi),
    period.energy_drained_kwh == null ? null : `${period.energy_drained_kwh.toFixed(2)} kWh`,
    period.avg_power_w == null ? null : `${period.avg_power_w.toFixed(0)} W`,
    period.has_reduced_range ? 'reduced range' : null,
    period.validation_reason,
  ];

  return parts.filter((part): part is string => !!part).join(' ').toLowerCase();
}

function PhantomDrainContent({ state }: { state: DashboardPageShellRenderState }) {
  const { vehicleId, ctx: pageCtx } = state;
  // Dragging across the chart narrows the list below it, and nothing else.
  const [drainBarFilter, setDrainBarFilter] = useVisitState<ChartBarFilter | null>(
    pageCtx.visitId, 'drain-bars', visitContext(pageCtx), null,
  );
  const ctx = React.useMemo(
    () => ({ ...pageCtx, drainBarFilter, setDrainBarFilter }),
    [pageCtx, drainBarFilter, setDrainBarFilter],
  );
  const barFilterKey = chartBarFilterKey(drainBarFilter);
  // The search text includes formatted distances; re-filter when the units change.
  const unitsVersion = useUnitPreferencesVersion();
  const { data: health } = useVehicleHealth(vehicleId);
  const view = useTableView('phantom-drain-periods');
  const { data, isLoading: periodsLoading } = usePhantomDrainPeriods(vehicleId, ctx.from, ctx.to, 500, 6);
  const isLoading = periodsLoading || !view.ready;
  const parallaxCollectorRunning =
    health?.vehicle_id === vehicleId && health.extended_telemetry.collector?.running === true;
  const periods = data?.periods ?? [];
  const [search, setSearch] = React.useState('');
  const [chosenPage, setPage] = React.useState(1);
  const page = usePageForSort(chosenPage, setPage, view.sortId);
  const [pageSize, setPageSize] = React.useState(15);
  const deferredSearch = React.useDeferredValue(search);
  const { ref: periodsRef, showCards } = useTableFit(view.cardsBelowRem);

  React.useEffect(() => {
    setPage(1);
  }, [ctx.from, ctx.to, ctx.vehicleId, pageSize, deferredSearch, barFilterKey]);

  const filteredPeriods = React.useMemo(() => {
    const query = deferredSearch.trim().toLowerCase();
    return periods.filter((period) => overlapsBarFilter(drainBarFilter, period.period_start, period.period_end)
      && (!query || formatPeriodSearchText(period).includes(query)));
  }, [deferredSearch, drainBarFilter, periods, unitsVersion]);

  const totalPages = Math.max(1, Math.ceil(filteredPeriods.length / pageSize));

  React.useEffect(() => {
    setPage((current) => Math.min(current, totalPages));
  }, [totalPages]);

  // Sort every period before taking a page, so the pages follow one order.
  const sortedPeriods = React.useMemo(
    () => sortTableRows(filteredPeriods, phantomDrainColumns, view.sort),
    [filteredPeriods, view.sort],
  );

  const pagedPeriods = React.useMemo(() => {
    const start = (page - 1) * pageSize;
    return sortedPeriods.slice(start, start + pageSize);
  }, [sortedPeriods, page, pageSize]);

  const summary = React.useMemo(() => summarizePhantomDrainPeriods(periods), [periods]);
  const summaryCards = React.useMemo(() => buildPhantomDrainSummaryCards(summary), [summary]);
  const emptyTitle = search ? 'No matching phantom drain periods' : 'No phantom drain periods';
  const emptyDescription = search
    ? 'No parked periods match that search.'
    : 'No qualifying parked periods were found in this date range.';
  return (
    <div className="grid gap-4 min-w-0">
      {parallaxCollectorRunning ? (
        <ParkedEnergyPanel key={vehicleId} vehicleId={vehicleId} from={ctx.from} to={ctx.to} />
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-fg">Riviamigo battery-change estimate</h2>
          <p className="text-xs text-fg-tertiary">
            Derived from validated parked sessions and retained when Rivian&apos;s breakdown is unavailable.
          </p>
        </div>
      </div>

      <ChipRow twoOnPhones>
        {summaryCards.map((card) => (
          <SensorChipSummary
            key={card.key}
            title={card.title}
            value={card.value}
            icon={card.icon}
            dataAccent={card.dataAccent}
            valueColor="data"
            info={card.value === '-' ? {
              value: card.value,
              reasons: [data
                ? periods.length > 0
                  ? "The parked periods in this date range don't have the data for this figure."
                  : 'There are no qualifying parked periods in this date range.'
                : periodsLoading ? 'Still loading.' : "The parked periods haven't loaded."],
            } : null}
            {...(card.accentBorder === undefined ? {} : { accentBorder: card.accentBorder })}
            {...(card.secondary === undefined ? {} : { secondary: card.secondary })}
          />
        ))}
      </ChipRow>

      <section className="h-[380px] min-w-0" data-testid="phantom-drain-chart-section">
        <DashboardChartWidget instance={PHANTOM_DRAIN_CHART_INSTANCE} ctx={ctx} />
      </section>

      <div data-testid="phantom-drain-periods-table" className="min-w-0 rounded-xl border border-border p-3">
        <TableControls
          search={search}
          onSearchChange={setSearch}
          searchPlaceholder="Search periods"
          rowsPerPage={pageSize}
          rowsPerPageOptions={[15, 25, 50, 100]}
          onRowsPerPageChange={setPageSize}
          page={page}
          totalPages={totalPages}
          totalItems={filteredPeriods.length}
          itemLabel="period"
          filter={<DrainFilterChip ctx={ctx} />}
        />

        <div ref={periodsRef} className="@container/periods min-w-0">
          {showCards ? (
            <div className="grid gap-2 @min-[40rem]/periods:grid-cols-2" data-testid="phantom-drain-period-cards">
              {isLoading ? (
                Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="h-24 animate-pulse rounded-xl border border-border bg-bg-elevated/60" />
                ))
              ) : pagedPeriods.length === 0 ? (
                <EmptyState
                  title={emptyTitle}
                  description={emptyDescription}
                  className="py-12 @min-[40rem]/periods:col-span-2"
                />
              ) : (
                pagedPeriods.map((period, index) => (
                  <PhantomDrainPeriodCard key={period.period_start ?? `period-${index}`} period={period} />
                ))
              )}
            </div>
          ) : (
            <DataTable
              data={pagedPeriods}
              columns={phantomDrainColumns}
              loading={isLoading}
              loadingRows={pageSize}
              emptyTitle={emptyTitle}
              emptyDescription={emptyDescription}
              columnVisibilityMenu
              fixedLayout
              {...view.tableProps}
            />
          )}
        </div>

        <div className="mt-3 flex items-center justify-between gap-3 border-t border-border pt-3">
          <p className="text-xs text-fg-tertiary">
            Showing {pagedPeriods.length} of {filteredPeriods.length} period{filteredPeriods.length === 1 ? '' : 's'}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((current) => Math.max(1, current - 1))}
              className="rounded-lg border border-border px-3 py-1.5 text-xs transition-colors hover:bg-bg-elevated disabled:opacity-40"
            >
              Prev
            </button>
            <button
              type="button"
              disabled={page >= totalPages || totalPages <= 1}
              onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
              className="rounded-lg border border-border px-3 py-1.5 text-xs transition-colors hover:bg-bg-elevated disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function BatteryPhantomDrainPage({ navKey, slug, title }: DashboardPageProps) {
  return (
    <DashboardPageShell
      navKey={navKey}
      slug={slug}
      title={title}
      enableDashboardEditing={false}
      renderBeforeDashboard={(state) => <PhantomDrainContent state={state} />}
      renderDashboard={() => false}
    />
  );
}
