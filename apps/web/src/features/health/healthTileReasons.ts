import type { VehicleHealthRuntime } from '@riviamigo/types';
import type { TireWheel } from '@riviamigo/ui/lib/vehicleTires';
import { getTireHealthTone } from '@riviamigo/ui/lib/vehicleTires';
import { formatPressure } from '@riviamigo/ui/lib/utils';

/**
 * Pure builders for the Health page's four status tiles (Collector, 12V,
 * Thermal, Tires) and the Tire Pressure card. They turn the data the page
 * already has into what a tile means, the readings behind it, why it is not
 * normal, and what to do, so the tooltips and the cards never repeat the logic.
 */

export type HealthTileKind = 'collector' | 'battery' | 'thermal' | 'tires';
export type HealthTileVariant = 'default' | 'accent' | 'success' | 'info' | 'warning' | 'danger';
export type HealthTileState = { label: string; variant: HealthTileVariant };

/** One reading shown in an explanation, such as "Rivian sign-in: Authorized". */
export type HealthFact = { label: string; value: string; tone?: HealthTileVariant | undefined };

export type HealthTileExplanation = {
  /** What the tile measures. */
  meaning: string;
  /** The readings behind the state. */
  facts: HealthFact[];
  /** Why the tile is not normal; empty when it is. */
  reasons: string[];
  /** Practical next steps; empty when there is nothing to do. */
  actions: string[];
  /** When the tile's data was last reported, for the footer. */
  updatedAt: string | null;
  isNormal: boolean;
};

/** Where a tile leads: the id of the card that holds its details. */
export const HEALTH_TILE_TARGETS: Record<HealthTileKind, { id: string; label: string }> = {
  collector: { id: 'health-signal-freshness', label: 'Signal Freshness' },
  battery: { id: 'health-12v-battery', label: '12V Battery' },
  thermal: { id: 'health-hv-thermal', label: 'HV Thermal Activity' },
  tires: { id: 'health-tire-pressure', label: 'Tire Pressure' },
};

export function titleCase(value: string) {
  return value.replace(/[_-]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

/** "just now", "12 min ago", "3 h ago", "2 days ago"; null for no time. */
export function formatAge(at: string | null | undefined, now: number = Date.now()): string | null {
  if (!at) return null;
  const ms = now - new Date(at).getTime();
  if (!Number.isFinite(ms)) return null;
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

export function formatUpdated(at: string | null | undefined, now?: number): string | null {
  const age = formatAge(at, now);
  return age ? `Updated ${age}` : null;
}

const isNormalVariant = (state: HealthTileState) => state.variant === 'success';
const isAuthorized = (auth: string | null | undefined) =>
  !auth || /^(authorized|ok|valid|active)$/i.test(auth.trim());

export function explainCollectorTile(
  state: HealthTileState,
  runtime:
    | (Pick<VehicleHealthRuntime, 'worker_health' | 'worker_health_msg' | 'auth_state' | 'auth_reason_code'> &
        Partial<Pick<VehicleHealthRuntime, 'is_online' | 'last_event_at'>>)
    | null
    | undefined,
  freshness: HealthTileState | null,
  now?: number
): HealthTileExplanation {
  const meaning =
    "Riviamigo's connection to your Rivian account, which collects this vehicle's data. While it is down, charts and trips have gaps.";
  const isNormal = isNormalVariant(state);
  const auth = runtime?.auth_state?.trim() || null;
  const lastEventAge = formatAge(runtime?.last_event_at, now);
  const facts: HealthFact[] = [
    {
      label: 'Collector',
      value: runtime?.worker_health ? titleCase(runtime.worker_health) : 'Not reported',
      tone: state.variant,
    },
    {
      label: 'Rivian sign-in',
      value: auth ? titleCase(auth) : 'Unknown',
      tone: auth ? (isAuthorized(auth) ? 'success' : 'warning') : undefined,
    },
    { label: 'Last vehicle event', value: lastEventAge ?? 'None yet', tone: freshness?.variant },
  ];
  if (runtime?.is_online != null) {
    facts.push({ label: 'Vehicle', value: runtime.is_online ? 'Online' : 'Asleep or offline' });
  }

  const reasons: string[] = [];
  const actions: string[] = [];
  if (!isNormal) {
    if (!runtime?.worker_health) {
      reasons.push('The collector has not reported a status yet.');
      actions.push('Give a newly connected vehicle a minute; the first status arrives with its first update.');
    } else {
      const message = runtime.worker_health_msg?.trim();
      reasons.push(`The collector reports "${titleCase(runtime.worker_health)}"${message ? `: ${message}` : '.'}`);
    }
    if (!isAuthorized(auth)) {
      const code = runtime?.auth_reason_code?.trim();
      reasons.push(`Rivian sign-in is "${titleCase(auth as string)}"${code ? ` (${titleCase(code)})` : ''}.`);
      actions.push('Sign in to Rivian again from Settings > Vehicles.');
    } else if (runtime?.worker_health) {
      actions.push("Settings > Jobs shows the collector's recent runs and errors.");
    }
  }
  if (freshness && (freshness.variant === 'warning' || freshness.variant === 'danger')) {
    reasons.push(lastEventAge ? `The last vehicle event was ${lastEventAge}.` : 'The last vehicle event is stale.');
    actions.push('A parked vehicle that is asleep sends little. Data resumes when it wakes or is driven.');
  }
  return { meaning, facts, reasons, actions, updatedAt: runtime?.last_event_at ?? null, isNormal };
}

export function explainTwelveVoltTile(
  state: HealthTileState,
  rawHealth: string | null | undefined,
  updatedAt: string | null | undefined = null
): HealthTileExplanation {
  const meaning =
    'The 12V battery runs the computers, locks, and lights, and wakes the vehicle. The high-voltage pack keeps it charged, and Rivian grades its health.';
  const isNormal = isNormalVariant(state);
  const facts: HealthFact[] = [
    { label: 'Rivian reports', value: rawHealth ? titleCase(rawHealth) : 'Not reported', tone: state.variant },
  ];
  const base = { meaning, facts, isNormal, updatedAt: updatedAt ?? null };
  if (isNormal) return { ...base, reasons: [], actions: [] };
  if (!rawHealth) {
    return {
      ...base,
      reasons: ['Rivian has not reported 12V battery health for this vehicle yet.'],
      actions: ['It usually arrives once the vehicle wakes. Nothing to do unless the vehicle warns you.'],
    };
  }
  return {
    ...base,
    reasons: [`Rivian grades the 12V battery "${state.label}".`],
    actions: [
      'Drive the vehicle or leave it plugged in so the 12V keeps charging.',
      'If it stays this way or the vehicle shows a 12V warning, book a Rivian Service visit. A weak 12V can keep the vehicle from waking.',
    ],
  };
}

export function explainThermalTile(
  state: HealthTileState,
  rawEvent: string | null | undefined,
  events30d: number,
  updatedAt: string | null | undefined = null
): HealthTileExplanation {
  const meaning =
    'Heating and cooling of the high-voltage battery. Events are normal during fast charging and in hot or cold weather, and they protect the pack.';
  const isNormal = isNormalVariant(state);
  const facts: HealthFact[] = [
    { label: 'Current state', value: rawEvent ? titleCase(rawEvent) : 'None reported', tone: state.variant },
    { label: 'Events, last 30 days', value: String(events30d) },
  ];
  const base = { meaning, facts, isNormal, updatedAt: updatedAt ?? null };
  if (isNormal) return { ...base, reasons: [], actions: [] };
  return {
    ...base,
    reasons: [
      rawEvent ? `Rivian is reporting the thermal event "${state.label}".` : 'Rivian has not reported a thermal state yet.',
    ],
    actions: [
      'Usually nothing: it is temperature regulation, and it ends once the pack is back in range.',
      'If the vehicle shows a battery temperature warning, follow it and contact Rivian Service.',
    ],
  };
}

export type TireFinding = {
  position: TireWheel['position'];
  label: string;
  psi: number | null;
  /** psi below the target, for a tire that is low. */
  belowPsi: number | null;
  /** One line for the Tire Pressure card, such as "Front Left: 43 psi, 5 psi below target". */
  line: string;
};

export type TireExplanation = HealthTileExplanation & {
  /** The target in the user's pressure unit, such as "48 psi". */
  targetLabel: string;
  /** Tires that need a look, in wheel order. */
  findings: TireFinding[];
};

/**
 * `summaryLabel` is the tile's own label (Normal, Check, Partial, Unavailable),
 * so the reasons always explain the state that is shown.
 */
export function explainTires(
  wheels: TireWheel[],
  targetPsi: number,
  summaryLabel: string,
  isNormal: boolean,
  updatedAt: string | null | undefined = null
): TireExplanation {
  const targetLabel = formatPressure(targetPsi);
  // Same rule as the badge: a tire 3 psi or more below target needs a look.
  const meaning = `Each tire compared with your ${targetLabel} target from Settings > Vehicles. A tire ${formatPressure(3)} or more below it shows Check.`;

  const findings: TireFinding[] = [];
  const reasons: string[] = [];
  let lowCount = 0;
  for (const wheel of wheels) {
    if (wheel.valid === false) {
      const line = `${wheel.label}: sensor is reporting invalid data.`;
      findings.push({ position: wheel.position, label: wheel.label, psi: wheel.psi, belowPsi: null, line });
      reasons.push(line);
      continue;
    }
    const tone = getTireHealthTone({ psi: wheel.psi, status: wheel.status, targetPsi });
    if (tone !== 'warning' && tone !== 'danger') continue;
    if (wheel.psi === null) {
      const line = `${wheel.label} reports "${titleCase(wheel.status ?? 'unknown')}".`;
      findings.push({ position: wheel.position, label: wheel.label, psi: null, belowPsi: null, line });
      reasons.push(line);
      continue;
    }
    lowCount += 1;
    const belowPsi = Math.round(targetPsi) - Math.round(wheel.psi);
    findings.push({
      position: wheel.position,
      label: wheel.label,
      psi: wheel.psi,
      belowPsi,
      line: `${wheel.label}: ${formatPressure(wheel.psi)}, ${formatPressure(belowPsi)} below target`,
    });
  }

  const lowFindings = findings.filter((finding) => finding.belowPsi !== null);
  if (lowCount > 0 && lowCount === wheels.length) {
    const readings = lowFindings.map((finding) => finding.psi as number);
    const lowest = Math.min(...readings);
    const highest = Math.max(...readings);
    reasons.unshift(
      `All four tires are below the ${targetLabel} target (${
        lowest === highest ? formatPressure(lowest) : `${formatPressure(lowest)} to ${formatPressure(highest)}`
      }).`
    );
  } else {
    reasons.unshift(...lowFindings.map((finding) => `${finding.line}.`));
  }

  const readingCount = wheels.filter((wheel) => typeof wheel.psi === 'number').length;
  if (reasons.length === 0 && !isNormal) {
    reasons.push(
      readingCount === 0
        ? 'Riviamigo has not stored tire pressure readings yet.'
        : readingCount < wheels.length
          ? `Only ${readingCount} of ${wheels.length} tires have a reading, so the rest cannot be compared with the target.`
          : `The tire state is ${summaryLabel.toLowerCase()}.`
    );
  }

  const facts: HealthFact[] = [{ label: 'Target', value: targetLabel }];
  for (const wheel of wheels) {
    const flagged = findings.some((finding) => finding.position === wheel.position);
    facts.push({
      label: wheel.label,
      value:
        wheel.valid === false
          ? 'Invalid sensor'
          : typeof wheel.psi === 'number'
            ? formatPressure(wheel.psi)
            : 'No reading',
      tone: flagged ? 'warning' : typeof wheel.psi === 'number' ? 'success' : undefined,
    });
  }

  const actions: string[] = [];
  if (!isNormal) {
    if (lowCount > 0) {
      actions.push('Inflate to the pressure on the driver door placard, ideally before driving while the tires are cold.');
      actions.push('Pressure falls as the air cools, so a cold morning can trip this on its own.');
    }
    if (findings.some((finding) => finding.belowPsi === null)) {
      actions.push('A sensor reporting invalid data often recovers after a short drive. If it persists, have it checked.');
    }
    actions.push('If your placard pressure differs from the target, change the target in Settings > Vehicles.');
  }

  return {
    meaning,
    facts,
    isNormal,
    reasons: isNormal ? [] : reasons,
    actions,
    updatedAt: updatedAt ?? null,
    targetLabel,
    findings,
  };
}
