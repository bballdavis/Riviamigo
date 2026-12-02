import { convertFromDisplay, displayLimit, resolveDisplayUnit } from '@riviamigo/ui/lib/unitConversion';

/**
 * The cabin temperature input in the user's unit: whole degrees in °F, half
 * degrees in °C. The value is stored in °C.
 */
export function cabinTempInput() {
  const display = resolveDisplayUnit('C');
  return {
    unit: display.unit ?? '°C',
    step: display.unit === '°F' ? '1' : '0.5',
    min: displayLimit(15, 'C', 'min'),
    max: displayLimit(32, 'C', 'max'),
    placeholder: `e.g. ${Math.round(display.convert(21))}`,
  };
}

/** A cabin temperature typed in the user's unit, as stored °C to one decimal. */
export function cabinTempToStoredC(value: number): number {
  return Math.round(convertFromDisplay(value, 'C') * 10) / 10;
}
