import { describe, expect, it } from 'vitest';
import { DEFAULT_DASHBOARDS, normalizeDashboardConfig, type DashboardConfig, type WidgetInstance } from '@riviamigo/dashboards';

function card(definitionId: string, title: string, options: Record<string, unknown> = {}): WidgetInstance {
  return { id: `card-${definitionId}`, componentType: 'sensor', definitionId, title, options, layout: { x: 0, y: 0, w: 3, h: 2 } };
}

function titlesAfterLoading(widgets: WidgetInstance[]) {
  const saved: DashboardConfig = {
    schemaVersion: 2,
    id: '00000000-0000-0000-0000-000000000099',
    slug: 'saved',
    name: 'Saved',
    isDefault: false,
    isLocked: false,
    ownerId: null,
    controls: { dateRange: true },
    widgets: widgets.map((widget, index) => ({ ...widget, id: `d9000009-0000-0000-0000-${String(index).padStart(12, '0')}` })),
  };
  return normalizeDashboardConfig(saved).widgets.map((widget) => widget.title);
}

describe('cards saved before a figure was renamed', () => {
  it('shows the current name in place of each old stock title', () => {
    expect(titlesAfterLoading([
      card('avg_efficiency', 'Avg Consumption (net)', { metric: 'avg_efficiency' }),
      card('avg_efficiency', 'Avg Consumption'),
      card('avg_gross_efficiency', 'Avg Consumption (gross)', { metric: 'avg_gross_efficiency' }),
      card('avg_gross_efficiency', 'Avg Gross Efficiency'),
      card('cost_per_mile', 'Cost per Mile', { metric: '', dataSource: 'costPerMile' }),
      card('cost_per_mile', 'Cost per Mile'),
      // A card someone switched to another metric follows what it shows.
      card('total_miles', 'Avg Consumption', { metric: 'avg_efficiency' }),
    ])).toEqual([
      'Avg Efficiency',
      'Avg Efficiency',
      'Efficiency Without Regen',
      'Efficiency Without Regen',
      'Energy Cost per Mile',
      'Energy Cost per Mile',
      'Avg Efficiency',
    ]);
  });

  it('keeps a title someone wrote, and an old name on a card showing something else', () => {
    expect(titlesAfterLoading([
      card('avg_efficiency', 'My efficiency', { metric: 'avg_efficiency' }),
      card('avg_efficiency', 'Avg Consumption (gross)', { metric: 'avg_efficiency' }),
      card('total_miles', 'Cost per Mile', { metric: 'total_miles' }),
    ])).toEqual(['My efficiency', 'Avg Consumption (gross)', 'Cost per Mile']);
  });

  it('leaves no old name in the built-in dashboards', () => {
    const titles = Object.values(DEFAULT_DASHBOARDS).flatMap((dashboard) => dashboard.widgets.map((widget) => widget.title));

    expect(titles).not.toContainEqual(expect.stringMatching(/Consumption|Cost per Mile/));
  });
});
