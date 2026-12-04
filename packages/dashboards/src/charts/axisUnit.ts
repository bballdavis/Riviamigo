import type { ChartDefinitionV1, ChartSourceManifest } from '@riviamigo/types';

export type ChartAxisKey = 'x' | 'y' | 'y2';

/** Looks up the stored unit of a field from a source binding. */
export type ChartFieldUnitLookup = (sourceBindingId: string, field: string) => string | undefined;

/**
 * Picks the stored unit for an axis: the axis's own unit, else the unit of the
 * first field plotted on it. Chart data and definitions use stored units
 * (mi, mph, Wh/mi, psi, C, m); renderers and editors convert them to the
 * user's units for display.
 */
export function chartAxisStoredUnit(
  definition: ChartDefinitionV1,
  axis: ChartAxisKey,
  fieldUnit: ChartFieldUnitLookup
): string | undefined {
  const declared = definition.axes[axis]?.unit;
  if (declared) return declared;
  if (axis === 'x') {
    return definition.x.unit ?? fieldUnit(definition.x.field.sourceBindingId, definition.x.field.field);
  }
  for (const series of definition.series) {
    if (series.yAxis !== axis) continue;
    const unit = fieldUnit(series.y.sourceBindingId, series.y.field);
    if (unit) return unit;
  }
  return undefined;
}

/** A field-unit lookup from source manifests, for editors that have no data yet. */
export function manifestFieldUnitLookup(
  definition: ChartDefinitionV1,
  manifests: ChartSourceManifest[]
): ChartFieldUnitLookup {
  return (sourceBindingId, field) => {
    const binding = definition.sources.find((candidate) => candidate.id === sourceBindingId);
    const manifest = binding ? manifests.find((candidate) => candidate.id === binding.sourceId) : undefined;
    return manifest?.fields.find((candidate) => candidate.id === field)?.unit;
  };
}
