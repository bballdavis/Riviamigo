import type { HealthTileVariant } from './healthTileReasons';

/**
 * What each Diagnostics row reports and what to do about its current value.
 * The page shows Rivian's own reading; this adds the plain-language meaning
 * and practical next steps, so a row like "Charge Port: Open" says why that
 * matters. Kept pure so the copy is tested and reviewed in one place.
 */
export type DiagnosticKey =
  | 'brake_fluid'
  | 'wiper_fluid'
  | 'service_mode'
  | 'alarm'
  | 'gear_guard_cable'
  | 'charge_port'
  | 'charger_derate'
  | 'defrost'
  | 'cabin_precondition';

export type DiagnosticGuidance = {
  meaning: string;
  /** What the current value means, when it needs saying. */
  now: string | null;
  actions: string[];
};

type Entry = {
  meaning: string;
  /** Guidance for a reading that needs a look (warning or danger). */
  flagged?: { now: string; actions: string[] };
  /** Guidance for an active, harmless state (info), such as defrost running. */
  active?: { now: string; actions?: string[] };
  /** Guidance for the normal state, when the label alone is unclear. */
  normal?: string;
};

const GUIDE: Record<DiagnosticKey, Entry> = {
  brake_fluid: {
    meaning: "The brake fluid level sensor. Brake fluid doesn't get used up, so a low level points to something else.",
    normal: 'The brake fluid level is fine.',
    flagged: {
      now: 'The brake fluid level is low.',
      actions: [
        'Book a Rivian Service visit soon. Low fluid can mean worn brake pads or a leak, so topping it up alone is not a fix.',
        'If the brake pedal feels soft or the vehicle shows a brake warning, stop driving and contact Rivian Roadside.',
      ],
    },
  },
  wiper_fluid: {
    meaning: 'The windshield washer fluid level.',
    normal: 'There is enough washer fluid.',
    flagged: {
      now: 'The washer fluid is low.',
      actions: [
        "Top it up with washer fluid. Your owner's guide shows where the reservoir is.",
        'In freezing weather, use a fluid rated for winter.',
      ],
    },
  },
  service_mode: {
    meaning: 'Service Mode is used during repairs and limits some vehicle functions while it is on.',
    normal: 'The vehicle is in its normal driving mode.',
    flagged: {
      now: 'Service Mode is on.',
      actions: [
        'Rivian Service turns it off when the work is done.',
        'If the vehicle is back from service and it is still on, contact Rivian Service.',
      ],
    },
    active: {
      now: 'Service Mode is on.',
      actions: ['If the vehicle is back from service and it is still on, contact Rivian Service.'],
    },
  },
  alarm: {
    meaning: "The vehicle's security alarm. It arms when the vehicle locks.",
    normal: 'The alarm is set or ready, and nothing has set it off.',
    flagged: {
      now: 'The alarm reported a problem or went off.',
      actions: ['Check on the vehicle, or look at its cameras in the Rivian app.'],
    },
    active: { now: 'The alarm is in a temporary state, such as arming.' },
  },
  gear_guard_cable: {
    meaning:
      'The lock on the Gear Guard cable in the truck bed. Not related to the alarm or the Gear Guard cameras.',
    normal: 'The cable lock is locked.',
    flagged: {
      now: 'The cable lock is unlocked.',
      actions: ['If a cable is attached to your gear, lock it from the vehicle or the Rivian app.'],
    },
  },
  charge_port: {
    meaning: 'Whether the charge port door is open.',
    normal: 'The charge port door is closed.',
    flagged: {
      now: 'The charge port door is open.',
      actions: [
        "Close it when you aren't charging, to keep water and dirt out. You can close it from the vehicle or the Rivian app.",
      ],
    },
  },
  charger_derate: {
    meaning: 'Whether the vehicle is charging slower than the charger could supply.',
    normal: 'Charging is not being limited.',
    flagged: {
      now: 'Charging power is being reduced.',
      actions: [
        "Common causes are heat, a weak circuit, or the charger itself. Check that the plug and outlet aren't hot.",
        "If it keeps happening on one charger, try another one, or check the charger's current limit.",
      ],
    },
    active: { now: 'Charging power is being reduced right now.' },
  },
  defrost: {
    meaning: 'Windshield and window defrost.',
    normal: 'Defrost is off.',
    active: { now: 'Defrost is running. It turns itself off once the glass is clear.' },
    flagged: { now: 'Defrost reported an unexpected state.', actions: ['Check the climate controls in the vehicle.'] },
  },
  cabin_precondition: {
    meaning: 'Heating or cooling the cabin before a drive.',
    normal: 'Nothing is preconditioning.',
    active: {
      now: 'The cabin is being preconditioned.',
      actions: ['It uses some battery. When the vehicle is plugged in, it uses grid power instead.'],
    },
    flagged: { now: 'Preconditioning reported an unexpected state.', actions: ['Check the climate schedule in the Rivian app.'] },
  },
};

export function diagnosticGuidance(key: DiagnosticKey, variant: HealthTileVariant): DiagnosticGuidance {
  const entry = GUIDE[key];
  if ((variant === 'warning' || variant === 'danger') && entry.flagged) {
    return { meaning: entry.meaning, now: entry.flagged.now, actions: entry.flagged.actions };
  }
  if (variant === 'info' && entry.active) {
    return { meaning: entry.meaning, now: entry.active.now, actions: entry.active.actions ?? [] };
  }
  if (variant === 'success') {
    return { meaning: entry.meaning, now: entry.normal ?? null, actions: [] };
  }
  return { meaning: entry.meaning, now: null, actions: [] };
}
