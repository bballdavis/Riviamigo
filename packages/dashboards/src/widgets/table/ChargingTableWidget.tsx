import React from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useChargeSessions } from '@riviamigo/hooks';
import { DataTable, chargingColumns, type ChargeSessionRow } from '@riviamigo/ui/tables';
import { EstimateTip } from '@riviamigo/ui/tables';
import { Badge, SelectPicker } from '@riviamigo/ui/primitives';
import { useTableFit } from '@riviamigo/ui/hooks';
import { formatDistanceKm, formatKwh, formatDuration, formatCurrency, formatPercent } from '@riviamigo/ui/lib/utils';
import { batteryEnergy, deliveredEnergy, formatEnergyFigure } from '@riviamigo/ui/lib/chargeEnergy';
import { format, parseISO } from 'date-fns';
import { registerWidget } from '../../registry';
import type { WidgetInstance, WidgetCtx } from '../../registry';
import type { Row } from '@tanstack/react-table';
import type { ChargeSortColumn } from '@riviamigo/types';
import { usePageForSort, useTableView } from '../../tables/useTableView';
import { ChargeFilterChip } from './BarFilterChip';
import { chartBarFilterRange } from './chartBarFilter';
import { useFirstPageForFilter, useTableVisitState } from './useTableVisitState';
import { openChargeSession } from '../openDetail';

const CHARGER_VARIANT: Record<string, 'accent' | 'info' | 'success' | 'warning'> = {
  dcfc: 'warning', dc: 'warning', ac: 'success', ac_l2: 'success',
};

function normalizeAcDcType(chargerType: string | null | undefined): 'ac' | 'dc' | null {
  if (!chargerType) return null;
  const normalized = chargerType.toLowerCase();
  if (normalized === 'dc' || normalized === 'dcfc') return 'dc';
  if (normalized === 'ac' || normalized === 'ac_l2') return 'ac';
  return null;
}

function deriveAcDcType(session: ChargeSessionRow): 'ac' | 'dc' | null {
  const explicit = normalizeAcDcType(session.charger_type);
  if (explicit) return explicit;

  const vendor = (session.network_vendor ?? '').trim().toLowerCase();
  if (vendor && ['tesla', 'rivian', 'electrify america', 'evgo'].includes(vendor)) {
    return 'dc';
  }

  const observedPower = session.ended_at == null ? session.live_power_kw ?? session.peak_power_kw : session.peak_power_kw;
  if (observedPower != null && Number.isFinite(observedPower)) {
    return observedPower < 20 ? 'ac' : 'dc';
  }

  return null;
}

function formatSessionDay(session: ChargeSessionRow): string {
  if (session.session_day_local) {
    return format(parseISO(`${session.session_day_local}T00:00:00`), 'MMM d, yyyy');
  }
  return format(parseISO(session.started_at), 'MMM d, yyyy');
}

function ChargeSessionCard({ session, onClick }: { session: ChargeSessionRow; onClick: () => void }) {
  const type = deriveAcDcType(session);
  const active = session.ended_at == null;
  const delivered = deliveredEnergy(session);
  const battery = batteryEnergy(session);
  const duration = active && session.live_time_elapsed_seconds != null ? session.live_time_elapsed_seconds / 60 : session.duration_min;
  const power = active ? session.live_power_kw ?? session.peak_power_kw : session.peak_power_kw;
  const socEnd = active ? session.live_soc_pct ?? session.soc_end : session.soc_end;
  const range = active ? session.live_range_added_km ?? session.range_added_km : session.range_added_km;

  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full text-left rounded-xl border border-border bg-bg-elevated/60 px-3 py-2 transition-colors hover:bg-bg-elevated"
    >
      <div className="flex items-center justify-between gap-2 mb-1">
        <div className="flex flex-col gap-0.5">
          <span className="text-xs font-medium text-fg">
            {formatSessionDay(session)}
          </span>
          <span className="text-xs text-fg-tertiary">
            {format(parseISO(session.started_at), 'h:mm a')}
            {duration != null
              ? ` – ${format(new Date(parseISO(session.started_at).getTime() + duration * 60000), 'h:mm a')}`
              : null}
          </span>
        </div>
        {type && (
          <Badge variant={CHARGER_VARIANT[type] ?? 'default'} size="sm">
            {type.toUpperCase()}
          </Badge>
        )}
      </div>
      {session.location_name && (
        <p className="mb-1 truncate text-xs text-fg-secondary">{session.location_name}</p>
      )}
      {/* Items are spaced by the gap rather than separated by dots, so a
          wrapped line never starts or ends with a separator. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-fg-secondary">
        {delivered.kwh != null && (
          <span className="font-mono font-medium text-fg">{formatKwh(delivered.kwh)} delivered{delivered.live ? ' · Live' : ''}</span>
        )}
        {battery.kwh != null && (
          <span
            className={`inline-flex items-center gap-1.5 font-mono ${delivered.kwh != null ? '' : 'font-medium text-fg'}`}
          >
            {formatEnergyFigure(battery, formatKwh)} battery
            {battery.estimated ? <EstimateTip /> : null}
          </span>
        )}
        {duration != null && (
          <span>{formatDuration(duration)}{active && session.live_time_elapsed_seconds != null ? ' · Live' : ''}</span>
        )}
        {power != null && (
          <span className="font-mono">{active && session.live_power_kw != null ? 'Power' : 'Peak'} {power.toFixed(1)} kW</span>
        )}
        {session.soc_start != null && socEnd != null && (
          <span className="font-mono text-fg-tertiary">
            {formatPercent(session.soc_start, 0)} → {formatPercent(socEnd, 0)}{active && session.live_soc_pct != null ? ' · Live' : ''}
          </span>
        )}
        {range != null && (
          <span className="font-mono text-fg-tertiary">+{formatDistanceKm(range)}</span>
        )}
        {session.cost_usd != null ? (
          <span className="ml-auto font-mono text-accent">{formatCurrency(session.cost_usd, session.cost_currency)}</span>
        ) : active ? <span className="ml-auto text-fg-tertiary">Pending</span> : null}
      </div>
    </button>
  );
}

export function ChargingTableWidget({ instance, ctx }: { instance: WidgetInstance; ctx: WidgetCtx }) {
  const navigate = useNavigate();
  const { page: chosenPage, setPage, pageSize, setPageSize, search, setSearch } = useTableVisitState(ctx, 'charging');
  const view = useTableView('charging-sessions', instance.id, ctx.visitId);
  const page = usePageForSort(chosenPage, setPage, view.sortId, ctx.visitId);
  const deferredSearch = React.useDeferredValue(search);
  const normalizedSearch = deferredSearch.trim();
  const { ref: layoutRef, showCards, phone } = useTableFit(view.cardsBelowRem);
  const pickedDay = ctx.chargeBarFilter?.picked ?? null;
  // The API narrows to one day by itself.
  const shown = chartBarFilterRange(pickedDay ? null : ctx.chargeBarFilter, ctx.from, ctx.to);
  const sessionsQuery = useChargeSessions(
    view.ready ? ctx.vehicleId : null,
    shown.from,
    shown.to,
    page,
    pageSize,
    normalizedSearch,
    pickedDay,
    { by: view.sort.columnId as ChargeSortColumn, direction: view.sort.desc ? 'desc' : 'asc' },
  );
  const { data } = sessionsQuery;
  const isLoading = sessionsQuery.isLoading || !view.ready;
  const sessions = (data?.items ?? []) as unknown as ChargeSessionRow[];
  const totalPages = data ? Math.ceil(data.total / data.per_page) : 1;
  const totalSessions = data?.total ?? 0;

  useFirstPageForFilter(ctx.chargeBarFilter, setPage, ctx.visitId);

  function handleRowClick(row: Row<ChargeSessionRow>) {
    openChargeSession(navigate, ctx, row.original.id);
  }

  const pagination = totalSessions > 0 ? (
    <div className="flex shrink-0 items-center justify-between border-t border-border pt-3">
      <p className="text-xs text-fg-tertiary">
        Page {page} of {Math.max(totalPages, 1)} · {totalSessions} session{totalSessions === 1 ? '' : 's'}
      </p>
      <div className="flex gap-2">
        <button
          disabled={page <= 1}
          onClick={() => setPage(page - 1)}
          className="rounded-lg border border-border px-3 py-1.5 text-xs transition-colors hover:bg-bg-elevated disabled:opacity-40"
        >
          Prev
        </button>
        <button
          disabled={page >= totalPages || totalPages <= 1}
          onClick={() => setPage(page + 1)}
          className="rounded-lg border border-border px-3 py-1.5 text-xs transition-colors hover:bg-bg-elevated disabled:opacity-40"
        >
          Next
        </button>
      </div>
    </div>
  ) : null;

  return (
    <div ref={layoutRef} className="flex !h-auto min-h-full flex-col gap-2">
      {/* Search and controls header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <label className="relative flex-1 min-w-0 sm:min-w-[14rem] max-w-md">
          <span className="sr-only">Search locations</span>
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search location"
            className="w-full rounded-lg border border-border bg-bg-surface px-3 py-2 text-sm text-fg outline-none placeholder:text-fg-tertiary focus:border-accent"
          />
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <ChargeFilterChip ctx={ctx} />
          {!phone && (
            <label className="flex items-center gap-2 text-xs text-fg-tertiary shrink-0">
              Rows
              <SelectPicker
                className="min-w-[4.5rem]"
                value={String(pageSize)}
                onChange={(value) => setPageSize(Number(value))}
                aria-label="Charging sessions per page"
                size="sm"
                options={[15, 25, 50, 100].map((option) => ({ value: String(option), label: String(option) }))}
              />
            </label>
          )}
        </div>
      </div>

      {/* Table content */}
      {showCards ? (
        <div className="flex flex-col gap-1 min-h-0 flex-1 overflow-y-auto">
          {isLoading
            ? Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="h-16 animate-pulse rounded-xl border border-border bg-bg-elevated/60" />
              ))
            : sessions.length === 0
            ? <p className="py-4 text-center text-xs text-fg-tertiary">{search ? 'No sessions match that location.' : 'No charging sessions found'}</p>
            : sessions.map((session) => (
                <ChargeSessionCard
                  key={session.id}
                  session={session}
                  onClick={() => openChargeSession(navigate, ctx, session.id)}
                />
              ))
          }
        </div>
      ) : (
        <DataTable
          data={sessions}
          columns={chargingColumns}
          loading={isLoading}
          loadingRows={pageSize}
          onRowClick={handleRowClick}
          emptyTitle="No charging sessions"
          emptyDescription={search ? 'No sessions match that location.' : 'Sessions will appear here after your vehicle has charged.'}
          columnVisibilityMenu
          {...view.tableProps}
        />
      )}

      {/* Pagination */}
      {pagination}
    </div>
  );
}

registerWidget({
  componentType: 'custom',
  definitionId: 'charging.sessions.table',
  title: 'Charging Sessions',
  defaultSize: { w: 12, h: 10 },
  minSize: { w: 6, h: 6 },
  defaultOptions: {},
  growsToFit: true,
  component: ChargingTableWidget,
});
