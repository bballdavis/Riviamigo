/**
 * Where the Vehicle Overview's vehicle sits in its panel.
 *
 * The vehicle picture, its tire labels and its lock icons are one unit: a
 * frame the size of the picture, with every label placed in percent of it.
 * The unit's outermost parts are the two end badges, the rear gate on the
 * left and the frunk on the right, so those two decide where the unit goes.
 */

/** Horizontal centers of the two end badges, in percent of the frame's width. */
export interface VehicleEndBadges {
  rearPct: number;
  frontPct: number;
}

/** Fits Rivian's R1 pictures and every packaged fallback picture. */
export const SHARED_END_BADGES: VehicleEndBadges = { rearPct: 4, frontPct: 102 };

/**
 * Rivian's own R2 picture has more empty canvas behind the tailgate than the
 * R1 pictures, so the rear badge moves in to sit as close to the vehicle as
 * the frunk badge does.
 */
export const R2_PICTURE_END_BADGES: VehicleEndBadges = { rearPct: 8.8, frontPct: 102 };

/** Widths of the two badge sizes, in rem. They match the badges' size classes. */
export const LARGE_END_BADGE_REM = 2.25;
export const SMALL_END_BADGE_REM = 1.5;

/** The point of the frame, in percent of its width, midway between the two end badges. */
export function endBadgeMidpointPct(badges: VehicleEndBadges): number {
  return round((badges.rearPct + badges.frontPct) / 2);
}

/**
 * The `transform` that centers the unit in its panel: the rear badge's outer
 * edge ends up as far from the panel's left side as the frunk badge's outer
 * edge is from its right side.
 *
 * The frame itself is centered by its parent, so this is the distance from
 * the frame's middle to the middle of the two badges' outer edges. Percent
 * resolves against the frame's own width; the badges do not scale with it,
 * so a size difference between them is corrected in rem.
 */
export function resolveVehicleUnitTransform(
  badges: VehicleEndBadges,
  rearBadgeRem: number,
  frontBadgeRem: number,
): string {
  const percent = round(50 - (badges.rearPct + badges.frontPct) / 2);
  const rem = round((rearBadgeRem - frontBadgeRem) / 4);
  if (rem === 0) return `translateX(${percent}%)`;
  return `translateX(calc(${percent}% ${rem < 0 ? '-' : '+'} ${Math.abs(rem)}rem))`;
}

function round(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/** Below this frame width a row has no room for two tire labels and two door pills side by side. */
const DOOR_PILLS_BESIDE_TIRES_PX = 320;
/** From a tire label's middle to the middle of a door pill in a row of its own. */
const DOOR_PILL_RISE_PX = 28;
/** Half a pill, and a little room to the panel's edge. */
const DOOR_PILL_CLEARANCE_PX = 14;
/** The pills' resting distance, in percent of the frame's width (43% to 60%). */
const DOOR_PILL_GAP_PCT = 17;
/** Far enough apart for two 44px touch targets and a gap. */
const DOOR_PILL_MIN_GAP_PX = 50;

/**
 * Fits the vehicle's frame into its panel. In a narrow frame, such as on a
 * phone, the door pills move to a row of their own outside the tire labels, and
 * apart from each other, so nothing overlaps and each can be tapped.
 */
export function resolveVehicleFrame(panelWidth: number, panelHeight: number, aspectRatio: number) {
  const fit = (reserved: number) => {
    const maxHeight = panelHeight > 0 ? Math.max(120, Math.min((panelHeight - 34) / 1.12, panelHeight - reserved)) : 216;
    // The compact tier's stage can be narrower than 260px; a larger floor would
    // size the frame past the stage and clip the vehicle.
    const maxWidth = panelWidth > 0 ? Math.max(160, (panelWidth - 34) / 1.04) : 520;
    const height = Math.round(Math.min(maxHeight, maxWidth / aspectRatio));
    return { height, width: Math.round(height * aspectRatio) };
  };
  const beside = fit(0);
  if (beside.width >= DOOR_PILLS_BESIDE_TIRES_PX) return { ...beside, doorRise: 0, doorSpread: 0 };
  const frame = fit(2 * (DOOR_PILL_RISE_PX + DOOR_PILL_CLEARANCE_PX));
  const spread = Math.max(0, (DOOR_PILL_MIN_GAP_PX - (frame.width * DOOR_PILL_GAP_PCT) / 100) / 2);
  return { ...frame, doorRise: DOOR_PILL_RISE_PX, doorSpread: Math.round(spread) };
}
