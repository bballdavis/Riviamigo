import type { VehicleHealthRuntime } from '@riviamigo/types';
import type { TireWheel } from '@riviamigo/ui/lib/vehicleTires';
import { getTireHealthTone } from '@riviamigo/ui/lib/vehicleTires';
import { formatPressure } from '@riviamigo/ui/lib/utils';

/**
 * Pure builders for the Health page's four status tiles (Collector, 12V,
 * Thermal, Tires) and the Tire Pressure card. They turn the data the page
 * already has into "what it means" and "why it is not normal" text, so the
 * tooltips and the card never repeat the logic.
 */

export type HealthTileKind = 'collector' | 'battery' | 'thermal' | 'tires';
export type HealthTileVariant = 'default' | 'accent' | 'success' | 'info' | 'warning' | 'danger';
export type HealthTileState = { label: string; variant: HealthTileVariant };

export type HealthTileExplanation = {
  /** What the tile measures. */
  meaning: string;
  /** Why the tile is not normal; empty when it is. */
  reasons: string[];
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

const isNormalVariant = (state: HealthTileState) => state.variant === 'success';

export function explainCollectorTile(
  state: HealthTileState,
  runtime: Pick<VehicleHealthRuntime, 'worker_health' | 'worker_health_msg' | 'auth_state' | 'auth_reason_code'> | null | undefined,
  freshness: HealthTileState | null
): HealthTileExplanation {
  const meaning = "Whether Riviamigo's connection to Rivian is collecting data for this vehicle.";
  const isNormal = isNormalVariant(state);
  if (isNormal) return { meaning, reasons: [], isNormal };

  const reasons: string[] = [];
  if (!runtime?.worker_health) {
    reasons.push('The collector has not reported a status yet.');
  } else {
    const message = runtime.worker_health_msg?.trim();
    reasons.push(
      `The collector reports "${titleCase(runtime.worker_health)}"${message ? `: ${message}` : '.'}`
    );
  }
  const auth = runtime?.auth_state?.trim();
  if (auth && !/^(authorized|ok)$/i.test(auth)) {
    const code = runtime?.auth_reason_code?.trim();
    reasons.push(`Rivian sign-in is "${titleCase(auth)}"${code ? ` (${titleCase(code)})` : ''}.`);
  }
  if (freshness && (freshness.variant === 'warning' || freshness.variant === 'danger')) {
    reasons.push(`The last vehicle event is ${freshness.label.toLowerCase()}.`);
  }
  return { meaning, reasons, isNormal };
}

export function explainTwelveVoltTile(
  state: HealthTileState,
  rawHealth: string | null | undefined
): HealthTileExplanation {
  const meaning = "The 12V battery's health, as Rivian reports it.";
  const isNormal = isNormalVariant(state);
  if (isNormal) return { meaning, reasons: [], isNormal };
  return {
    meaning,
    isNormal,
    reasons: [
      rawHealth
        ? `Rivian reports the 12V battery health as "${state.label}".`
        : 'Rivian has not reported 12V battery health for this vehicle yet.',
    ],
  };
}

export function explainThermalTile(
  state: HealthTileState,
  rawEvent: string | null | undefined,
  events30d: number
): HealthTileExplanation {
  const meaning =
    'The high-voltage battery thermal state. Thermal events are usually normal temperature regulation.';
  const isNormal = isNormalVariant(state);
  if (isNormal) return { meaning, reasons: [], isNormal };
  return {
    meaning,
    isNormal,
    reasons: [
      rawEvent
        ? `Rivian is reporting the thermal event "${state.label}".`
        : 'Rivian has not reported a thermal state yet.',
      `${events30d} thermal ${events30d === 1 ? 'event' : 'events'} in the last 30 days.`,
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
  isNormal: boolean
): TireExplanation {
  const targetLabel = formatPressure(targetPsi);
  // Same rule as the badge: a tire 3 psi or more below target needs a look.
  const meaning = `Tire pressure compared with your ${targetLabel} target (Settings > Vehicles). A tire ${formatPressure(3)} or more below target shows Check.`;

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

  return { meaning, isNormal, reasons: isNormal ? [] : reasons, targetLabel, findings };
}
