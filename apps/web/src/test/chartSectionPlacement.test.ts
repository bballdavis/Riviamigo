import { describe, expect, it } from 'vitest';
import { chartSectionPlacement } from '../../../../packages/dashboards/src/widgets/chart/chartSectionCatalog';

describe('chartSectionPlacement', () => {
  it('reads Overview charts from overview, with or without a configured page', () => {
    expect(chartSectionPlacement({ page: 'overview' }, 'dashboard')).toBe('overview');
    expect(chartSectionPlacement({}, 'dashboard')).toBe('overview');
  });

  it('keeps every other dashboard slug', () => {
    expect(chartSectionPlacement({}, 'trips')).toBe('trips');
    expect(chartSectionPlacement({}, undefined)).toBeNull();
  });
});
