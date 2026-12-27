import type { SensorChipInfo, SensorChipMark } from '@riviamigo/dashboards';
import type { Trip, TripPlan } from '@riviamigo/types';
import { formatDuration, formatKwh, formatMiles, formatPercent } from '@riviamigo/ui/lib/utils';

export interface PlanNote {
  mark: SensorChipMark;
  info: SensorChipInfo;
}

export type PlanFigure = 'battery' | 'energy' | 'distance';
export type PlanNotes = Partial<Record<PlanFigure, PlanNote>>;

interface Comparison {
  meaning: string;
  planned: string;
  actual: string;
  /** Short and signed, beside the icon. */
  short: string;
  /** The same in words. */
  words: string;
  /** Null when neither way is better. */
  verdict: 'better' | 'worse' | 'same' | null;
}

const PLAN_ICON = 'lucide:route';
const VERDICTS = {
  better: { tone: 'success', state: { label: 'Better', variant: 'success' }, suffix: ', better' },
  worse: { tone: 'danger', state: { label: 'Worse', variant: 'danger' }, suffix: ', worse' },
  same: { tone: 'neutral', state: { label: 'As planned', variant: 'default' }, suffix: '' },
} as const;

const signed = (value: number) => (value === 0 ? '0' : `${value > 0 ? '+' : '−'}${Math.abs(value)}`);
const shareChange = (planned: number, actual: number) => Math.round(((actual - planned) / planned) * 100);
const shareWords = (percent: number) => (percent === 0 ? 'As planned' : `${Math.abs(percent)}% ${percent > 0 ? 'more' : 'less'}`);

/** When the plan was made. One made partway is compared with the rest of the trip only. */
function plannedWhen(plan: TripPlan, startedAt: string) {
  return plannedFromStart(plan, startedAt)
    ? 'Planned as the trip started.'
    : `Planned ${formatDuration(minutesIn(plan, startedAt))} into the trip, and counted from there.`;
}

function minutesIn(plan: TripPlan, startedAt: string) {
  return (Date.parse(plan.planned_at) - Date.parse(startedAt)) / 60_000;
}

export function plannedFromStart(plan: TripPlan, startedAt: string) {
  return minutesIn(plan, startedAt) < 1;
}

function compareBattery(planned: number | null, actual: number | null): Comparison | null {
  if (planned == null || actual == null) return null;
  // A difference in points, not a share of what was planned.
  const points = Math.round(actual) - Math.round(planned);
  const size = Math.abs(points);
  return {
    meaning: 'Battery on arrival beside the navigation plan.',
    planned: formatPercent(planned),
    actual: formatPercent(actual),
    short: `${signed(points)} pt`,
    words: points === 0 ? 'As planned' : `${size} ${size === 1 ? 'point' : 'points'} ${points > 0 ? 'higher' : 'lower'}`,
    verdict: points === 0 ? 'same' : points > 0 ? 'better' : 'worse',
  };
}

function compareEnergy(planned: number | null, actual: number | null): Comparison | null {
  // The actual comes from the battery level. One that didn't drop is too coarse a reading to compare.
  if (planned == null || planned <= 0 || actual == null || actual <= 0) return null;
  const percent = shareChange(planned, actual);
  return {
    meaning: 'Energy used beside the navigation plan.',
    planned: formatKwh(planned),
    actual: formatKwh(actual),
    short: `${signed(percent)}%`,
    words: shareWords(percent),
    verdict: percent === 0 ? 'same' : percent < 0 ? 'better' : 'worse',
  };
}

function compareDistance(planned: number | null, actual: number | null): Comparison | null {
  if (planned == null || planned <= 0 || actual == null) return null;
  const percent = shareChange(planned, actual);
  return {
    meaning: 'Distance driven beside the navigation plan.',
    planned: formatMiles(planned),
    actual: formatMiles(actual),
    short: `${signed(percent)}%`,
    words: shareWords(percent),
    verdict: null,
  };
}

function toNote(comparison: Comparison, when: string): PlanNote {
  const verdict = comparison.verdict ? VERDICTS[comparison.verdict] : null;
  const tone = verdict?.tone ?? 'neutral';
  return {
    mark: {
      icon: PLAN_ICON,
      text: comparison.short,
      tone,
      label: comparison.verdict === 'same' ? 'as planned' : `${comparison.words} than planned${verdict?.suffix ?? ''}`,
    },
    info: {
      ...(verdict ? { state: verdict.state } : {}),
      meaning: `${comparison.meaning} ${when}`,
      facts: [
        { label: 'Planned', value: comparison.planned },
        { label: 'Actual', value: comparison.actual },
        { label: 'Difference', value: comparison.words, ...(tone === 'neutral' ? {} : { tone }) },
      ],
      allGood: null,
    },
  };
}

function whyNotCompared(reached: boolean | null) {
  if (reached === false) return 'This trip ended somewhere other than the stop the vehicle planned for, so there is nothing to compare.';
  if (reached == null) return "There aren't enough readings to tell whether this trip ended at the planned stop, so there is nothing to compare.";
  return 'The readings to compare with the plan are missing.';
}

/**
 * What each chip says about the vehicle's own navigation plan. `shown` is which
 * chips there are to carry it. A plan that can't be compared is noted once, on
 * the first of them.
 */
export function planNotes(trip: Trip, shown: { battery: boolean; energy: boolean }): PlanNotes {
  const plan = trip.plan;
  if (!plan) return {};
  const when = plannedWhen(plan, trip.started_at);

  if (plan.reached) {
    const battery = shown.battery ? compareBattery(plan.arrival_soc, trip.soc_end) : null;
    const energy = shown.energy ? compareEnergy(plan.energy_kwh, plan.used_kwh) : null;
    const distance = compareDistance(plan.distance_mi, plan.driven_mi);
    if (battery || energy || distance) {
      return {
        ...(battery ? { battery: toNote(battery, when) } : {}),
        ...(energy ? { energy: toNote(energy, when) } : {}),
        // Not worth a mark when both read the same on the page.
        ...(distance && distance.short !== '0%' && distance.planned !== distance.actual ? { distance: toNote(distance, when) } : {}),
      };
    }
  }

  const facts = [
    ...(plan.arrival_soc != null ? [{ label: 'Planned battery on arrival', value: formatPercent(plan.arrival_soc) }] : []),
    ...(plan.energy_kwh != null && plan.energy_kwh > 0 ? [{ label: 'Planned energy', value: formatKwh(plan.energy_kwh) }] : []),
    ...(plan.distance_mi != null && plan.distance_mi > 0 ? [{ label: 'Planned distance', value: formatMiles(plan.distance_mi) }] : []),
  ];
  if (facts.length === 0) return {};
  return {
    [shown.battery ? 'battery' : shown.energy ? 'energy' : 'distance']: {
      mark: {
        icon: PLAN_ICON,
        tone: 'neutral',
        label: plan.reached === false ? 'planned stop not reached' : 'not compared with the plan',
      },
      info: { meaning: when, facts, reasons: [whyNotCompared(plan.reached)] },
    } satisfies PlanNote,
  };
}
