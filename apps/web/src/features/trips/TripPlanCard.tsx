import type { Trip, TripPlan } from '@riviamigo/types';
import { formatDuration, formatKwh, formatMiles, formatPercent } from '@riviamigo/ui/lib/utils';
import { useUnitPreferencesVersion } from '@riviamigo/ui/lib/useUnitPreferencesVersion';

type Row = { label: string; planned: string; actual: string; difference: string | null };

/** "2 points lower", or null when it came out as planned. */
function batteryDifference(planned: number, actual: number) {
  const points = Math.round(actual) - Math.round(planned);
  if (points === 0) return 'As planned';
  return `${Math.abs(points)} ${Math.abs(points) === 1 ? 'point' : 'points'} ${points > 0 ? 'higher' : 'lower'}`;
}

function shareDifference(planned: number, actual: number) {
  const percent = Math.round(((actual - planned) / planned) * 100);
  return percent === 0 ? 'As planned' : `${Math.abs(percent)}% ${percent > 0 ? 'more' : 'less'}`;
}

function planRows(plan: TripPlan, arrivedSoc: number | null): Row[] {
  const actual = (value: string | null) => (plan.reached && value != null ? value : '—');
  const rows: Row[] = [];
  if (plan.arrival_soc != null) {
    rows.push({
      label: 'Battery on arrival',
      planned: formatPercent(plan.arrival_soc),
      actual: actual(arrivedSoc == null ? null : formatPercent(arrivedSoc)),
      difference: plan.reached && arrivedSoc != null ? batteryDifference(plan.arrival_soc, arrivedSoc) : null,
    });
  }
  if (plan.energy_kwh != null && plan.energy_kwh > 0) {
    rows.push({
      label: 'Energy',
      planned: formatKwh(plan.energy_kwh),
      actual: actual(plan.used_kwh == null ? null : formatKwh(plan.used_kwh)),
      difference: plan.reached && plan.used_kwh != null ? shareDifference(plan.energy_kwh, plan.used_kwh) : null,
    });
  }
  if (plan.distance_mi != null && plan.distance_mi > 0) {
    rows.push({
      label: 'Distance',
      planned: formatMiles(plan.distance_mi),
      actual: actual(plan.driven_mi == null ? null : formatMiles(plan.driven_mi)),
      difference: plan.reached && plan.driven_mi != null ? shareDifference(plan.distance_mi, plan.driven_mi) : null,
    });
  }
  return rows;
}

function plannedWhen(plan: TripPlan, startedAt: string) {
  const minutes = (Date.parse(plan.planned_at) - Date.parse(startedAt)) / 60_000;
  return minutes < 1 ? 'Planned as the trip started' : `Planned ${formatDuration(minutes)} into the trip, and counted from there`;
}

/** The vehicle's navigation estimate beside what the drive took. */
export function TripPlanCard({ trip, plan }: { trip: Trip; plan: TripPlan }) {
  useUnitPreferencesVersion();
  const rows = planRows(plan, trip.soc_end);
  if (rows.length === 0) return null;

  return (
    <section aria-labelledby="trip-plan" className="rounded-xl border border-border bg-bg-surface p-4">
      <h3 id="trip-plan" className="text-sm font-semibold text-fg">Planned vs Actual</h3>
      <p className="mb-3 mt-0.5 text-xs text-fg-tertiary">{plannedWhen(plan, trip.started_at)}</p>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-xs text-fg-tertiary">
            <th scope="col" className="pb-1.5 text-left font-normal"><span className="sr-only">Figure</span></th>
            <th scope="col" className="pb-1.5 text-right font-normal">Planned</th>
            <th scope="col" className="pb-1.5 text-right font-normal">Actual</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label} className="border-t border-border/60 align-top">
              <th scope="row" className="py-2 pr-2 text-left font-normal text-fg-secondary">{row.label}</th>
              <td className="whitespace-nowrap py-2 pl-2 text-right font-mono text-fg">{row.planned}</td>
              <td className="py-2 pl-3 text-right text-fg">
                <span className="whitespace-nowrap font-mono">{row.actual}</span>
                {row.difference ? <span className="block text-xs text-fg-tertiary">{row.difference}</span> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {plan.reached ? null : (
        <p className="mt-2 text-xs leading-5 text-fg-tertiary">
          {plan.reached === false
            ? 'This trip ended somewhere other than the stop the vehicle planned for, so there is nothing to compare.'
            : "There aren't enough readings to tell whether this trip ended at the planned stop, so there is nothing to compare."}
        </p>
      )}
    </section>
  );
}
