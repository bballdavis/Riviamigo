import type { PeriodBarDatum, PeriodBarTooltipRow } from './periodBarShape';
import { periodLabel, type ChartPeriod } from '../lib/chartPeriods';
import { cn } from '../lib/utils';

/**
 * A table, so like values line up under each other: the parts first, then their
 * totals under a divider. Column headings only when a row has more than one value.
 */
export function PeriodTooltip({ datum, period }: { datum: PeriodBarDatum; period: ChartPeriod }) {
  const { columns, rows, summary, detail, note } = datum.tooltip;
  const valueColumns = Math.max(1, columns?.length ?? 1);
  const hasRows = rows.length > 0 || summary.length > 0;
  return (
    <div data-testid="period-tooltip" className="min-w-[180px] rounded-xl border border-border bg-bg-elevated/95 px-2 py-2.5 min-[360px]:px-3 text-xs shadow-lg backdrop-blur-md">
      <p className="mb-1.5 font-medium text-fg-tertiary">{periodLabel(datum.start, period)}</p>
      {hasRows ? (
        <table className="w-full border-collapse whitespace-nowrap">
          {columns && rows.length > 0 ? (
            <thead>
              <tr>
                <td />
                {columns.map((column) => (
                  <th key={column} scope="col" className="pb-1 pl-1.5 min-[360px]:pl-2.5 text-right text-[11px] font-medium text-fg-tertiary sm:pl-4">{column}</th>
                ))}
              </tr>
            </thead>
          ) : null}
          <tbody className={cn(summary.length > 0 && 'after:block after:h-1 after:content-[\'\']')}>
            {/* By position too: two trips can start in the same minute. */}
            {rows.map((row, index) => <TooltipRow key={`${index}-${row.label}`} row={row} valueColumns={valueColumns} />)}
          </tbody>
          {summary.length > 0 ? (
            <tbody className={cn(rows.length > 0 && 'border-t border-border before:block before:h-1.5 before:content-[\'\']')}>
              {summary.map((row) => <TooltipRow key={row.label} row={row} valueColumns={valueColumns} />)}
            </tbody>
          ) : null}
        </table>
      ) : null}
      {/* Wraps to the table's width instead of widening the tooltip. */}
      {detail ? <p className="mt-1.5 w-0 min-w-full text-fg-secondary">{detail}</p> : null}
      {note ? <p className={cn('text-fg-tertiary', hasRows && 'mt-1.5')}>{note}</p> : null}
    </div>
  );
}

function TooltipRow({ row, valueColumns }: { row: PeriodBarTooltipRow; valueColumns: number }) {
  const cells = row.cells ?? [];
  return (
    <tr>
      <th scope="row" className="py-0.5 text-left font-normal text-fg-secondary">
        <span className="flex items-center gap-1.5">
          {row.color ? <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: row.color }} /> : null}
          {row.label}
        </span>
      </th>
      <td colSpan={valueColumns - cells.length} className="py-0.5 pl-1.5 min-[360px]:pl-2.5 text-right font-mono font-medium tabular-nums text-fg sm:pl-4">{row.value}</td>
      {cells.map((cell, index) => (
        <td key={index} className="py-0.5 pl-1.5 min-[360px]:pl-2.5 text-right font-mono tabular-nums text-fg-secondary sm:pl-4">{cell}</td>
      ))}
    </tr>
  );
}
