import {
  formatAltitude,
  formatCostPerMile,
  formatCurrency,
  formatDistanceKm,
  formatDuration,
  formatEfficiency,
  formatKwh,
  formatMiles,
  formatMph,
  formatNumber,
  formatPressure,
  formatTemp,
} from '@riviamigo/ui/lib/utils';
import { resolveSafeExpression } from '../../charts/expressions';
import { figureDigits, type CardDecimals } from '../decimals';
import type { SensorDataSource } from './sensorDefinitions';

/**
 * Pure value resolution shared by the sensor chip and the vehicle overview
 * rows, so a sensor reads and formats identically wherever it is placed.
 */

/** The slice of a sensor's configuration that decides which number it shows. */
export interface SensorValueSpec {
  valuePath: string;
  fallbackValuePath: string;
  valueFormula: string;
}

export function buildSourceValues(
  dataSource: SensorDataSource,
  health: unknown,
  chargingSummary: unknown,
  efficiencySummary: unknown,
  status: unknown,
) {
  const charging = objectValues(chargingSummary);
  const primary =
    dataSource === 'batteryHealth'
      ? health
      : dataSource === 'chargingSummary'
        ? chargingSummary
        : dataSource === 'efficiencySummary'
          ? efficiencySummary
          : dataSource === 'vehicleStatus'
            ? status
            : {};

  return {
    ...objectValues(primary),
    ...(dataSource === 'chargingSummary'
      ? {
          away_kwh_including_unknown:
            (typeof charging.away_kwh === 'number' && Number.isFinite(charging.away_kwh)
              ? charging.away_kwh
              : 0) +
            (typeof charging.unknown_location_kwh === 'number' &&
            Number.isFinite(charging.unknown_location_kwh)
              ? charging.unknown_location_kwh
              : 0),
        }
      : {}),
    health,
    battery: health,
    charging: chargingSummary,
    efficiency: efficiencySummary,
    status,
  } as Record<string, unknown>;
}

export function objectValues(value: unknown) {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

export function resolveConfiguredValue(spec: SensorValueSpec, values: Record<string, unknown>) {
  if (spec.valueFormula) return resolveFormula(spec.valueFormula, values);
  const value = resolveNumberPath(values, spec.valuePath);
  if (value != null) return value;
  return resolveNumberPath(values, spec.fallbackValuePath);
}

/** The path `resolveConfiguredValue` reads; empty for a formula. */
export function configuredValuePath(spec: SensorValueSpec, values: Record<string, unknown>) {
  if (spec.valueFormula) return '';
  return resolveNumberPath(values, spec.valuePath) != null ? spec.valuePath : spec.fallbackValuePath;
}

export function resolveTemplate(template: string, values: Record<string, unknown>, decimals?: CardDecimals) {
  if (!template) return '';
  // `{ text [path] }` is an optional part: it is left out, not the whole
  // template, when a value in it is missing.
  const withOptional = template.replace(/\{([^{}]*)\}/g, (_match, part: string) =>
    resolveRequiredTemplate(part, values, decimals),
  );
  return resolveRequiredTemplate(withOptional, values, decimals);
}

function resolveRequiredTemplate(
  template: string,
  values: Record<string, unknown>,
  decimals: CardDecimals | undefined,
) {
  let missingValue = false;
  const resolved = template.replace(
    /\[([^\]:]+)(?::([^\]]+))?\]/g,
    (_match, rawPath: string, rawFormat: string | undefined) => {
      const value = resolveNumberPath(values, rawPath.trim());
      if (value == null) {
        missingValue = true;
        return '';
      }
      const path = rawPath.trim();
      // A cycle counts once it is complete, so its whole number never rounds up.
      const whole = rawFormat === 'int' || rawFormat === 'integer';
      const figure = whole && /(^|\.)charging_cycles$/.test(path) ? Math.floor(value) : value;
      return formatTemplateValue(figure, rawFormat, figureDigits(path, decimals));
    },
  );
  return missingValue ? '' : resolved;
}

function formatTemplateValue(value: number, format: string | undefined, digits: number | undefined) {
  if (!format) return formatMetricValue(value, undefined, digits);
  if (format === 'int' || format === 'integer') return value.toFixed(0);
  // A plain figure with one decimal and no unit, for a line that already names it.
  if (format === 'number') return formatNumber(value, digits ?? 1);
  // `plural:cycle:cycles` reads "1 cycle", "3 cycles".
  if (format.startsWith('plural:')) {
    const [, singular = '', plural = singular] = format.split(':');
    const count = value.toFixed(digits ?? 0);
    return `${count} ${count === '1' ? singular : plural}`;
  }
  return formatMetricValue(value, format, digits);
}

export function resolveNumberPath(values: Record<string, unknown>, path: string) {
  if (!path) return null;
  const value = resolvePath(values, path);
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function resolvePath(values: Record<string, unknown>, path: string): unknown {
  if (Object.prototype.hasOwnProperty.call(values, path)) return values[path];
  return path.split('.').reduce<unknown>((current, part) => {
    if (!current || typeof current !== 'object') return undefined;
    return (current as Record<string, unknown>)[part];
  }, values);
}

export function resolveFormula(formula: string, values: Record<string, unknown>) {
  return resolveSafeExpression(formula, values);
}

/** `digits` fixes the decimals; durations have none to fix. */
export function formatMetricValue(
  value: number | null | undefined,
  unit: string | null | undefined,
  digits?: number,
) {
  if (value == null || !Number.isFinite(value)) return '-';
  if (unit === 'mi') return formatMiles(value, digits);
  if (unit === 'km') return formatDistanceKm(value, digits);
  if (unit === 'kWh') return formatKwh(value, digits);
  if (unit === 'USD') return formatCurrency(value, null, digits);
  if (unit === 'USD/mi') return formatCostPerMile(value, digits);
  if (unit === 'Wh/mi') return formatEfficiency(value, digits);
  if (unit === 'min') return formatDuration(value);
  if (unit === '%') return `${value.toFixed(digits ?? (value >= 10 ? 0 : 1))}%`;
  if (unit === 'psi') return formatPressure(value, digits, digits);
  if (unit === 'mph') return formatMph(value, digits);
  if (unit === 'kW') return `${value.toFixed(digits ?? 1)} kW`;
  if (unit === 'C') return formatTemp(value, digits);
  if (unit === 'm') return formatAltitude(value, digits);
  if (digits !== undefined) return value.toFixed(digits);
  if (!unit && Number.isInteger(value)) return value.toFixed(0);
  return Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(1);
}
