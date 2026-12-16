import {
  PHANTOM_DRAIN_DEFAULT_PARK_COLORS,
  configuredPhantomDrainParkColors,
  resolvePhantomDrainParkColors,
} from '@riviamigo/dashboards';
import type { ChartColorDefinition, ChartSeriesDefinition } from '@riviamigo/types';
import { ChartColorField, resolveChartColor } from '@riviamigo/ui/charts';
import { useDocumentTheme, useThemeRevision } from '@riviamigo/ui/hooks';

const DEFAULT_PRIMARY: ChartColorDefinition = { mode: 'token', token: 'accent' };
// Shown as the picker's value until a second color is chosen; the default
// option is what is actually active while `alternateColor` is absent.
const PLACEHOLDER_SECONDARY: ChartColorDefinition = { mode: 'token', token: 'sky' };

/**
 * The two colors the Daily Phantom Drain's parked periods alternate through.
 * The first is the curve's own color, so a chart edited before this existed
 * keeps working: the default accent token means the established violet.
 */
export function ParkColorFields({
  series,
  onChange,
}: {
  series: ChartSeriesDefinition;
  onChange: (next: ChartSeriesDefinition) => void;
}) {
  const isDark = useDocumentTheme();
  useThemeRevision();
  const configured = configuredPhantomDrainParkColors(series, isDark);
  const [defaultPrimary] = PHANTOM_DRAIN_DEFAULT_PARK_COLORS;
  const [, defaultSecondary] = resolvePhantomDrainParkColors({
    ...(configured.primary ? { primary: configured.primary } : {}),
    isDark,
    resolve: (color) => resolveChartColor(color),
  });
  const primaryIsDefault = configured.primary === undefined;
  const secondaryIsDefault = series.alternateColor === undefined;

  return (
    <>
      <ChartColorField
        className="sm:col-span-2"
        label="Park color A"
        value={series.color}
        onChange={(color) => onChange({ ...series, color })}
        automatic={{
          active: primaryIsDefault,
          color: defaultPrimary,
          label: 'Default violet',
          onSelect: () => onChange({ ...series, color: DEFAULT_PRIMARY }),
        }}
      />
      <ChartColorField
        className="sm:col-span-2"
        label="Park color B"
        value={series.alternateColor ?? PLACEHOLDER_SECONDARY}
        onChange={(alternateColor) => onChange({ ...series, alternateColor })}
        automatic={{
          active: secondaryIsDefault,
          color: defaultSecondary,
          label: primaryIsDefault ? 'Default sky' : 'Shade of color A',
          onSelect: () => {
            const next = { ...series };
            delete next.alternateColor;
            onChange(next);
          },
        }}
      />
    </>
  );
}
