export type VehicleGateCapability = 'liftgate' | 'tailgate';

/**
 * Resolve the single rear-closure capability that a known Rivian model should
 * display. Unknown models intentionally return null so observed telemetry can
 * decide which field is available instead of assuming both gates exist.
 */
export function resolveVehicleGateCapability(
  model: string | null | undefined
): VehicleGateCapability | null {
  const normalized = model?.trim().toUpperCase() ?? '';
  if (normalized.includes('R1T')) return 'tailgate';
  if (normalized.includes('R1S') || normalized.includes('R2S') || normalized.includes('R2')) return 'liftgate';
  return null;
}

/**
 * Whether a known Rivian model has the Gear Guard cable port: the R1T's
 * lockable cable in the bed. `gear_guard_locked` reports that cable's lock, so
 * on other models it never changes and isn't worth a status. Unknown models
 * return null so the status still shows.
 */
export function resolveGearGuardCableCapability(model: string | null | undefined): boolean | null {
  const normalized = model?.trim().toUpperCase() ?? '';
  if (normalized.includes('R1T')) return true;
  if (normalized.includes('R1S') || normalized.includes('R2')) return false;
  return null;
}
