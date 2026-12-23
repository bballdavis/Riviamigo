import { z } from 'zod';

export const LayoutSchema = z.object({
  x: z.number().int().min(0).max(11),
  y: z.number().int().min(0),
  w: z.number().int().min(1).max(12),
  h: z.number().int().min(1),
});

export const ComponentTypeSchema = z.enum([
  'custom',
  'sensor',
  'chart',
  'battery',
  'charging',
  'table',
]);

export const DashboardVisibilityRuleSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('vehicle-connection'),
    value: z.enum(['plugged', 'unplugged']),
  }),
]);

/**
 * A card's `options.linkedChart`: the Charts section (`chart/catalog` widget)
 * on the same dashboard and the chart slug it should show when the card is
 * activated. Options stay loosely typed in `WidgetInstanceSchema`; readers
 * validate this shape and treat anything else as no link.
 */
export const LinkedChartOptionSchema = z.object({
  sectionWidgetId: z.guid(),
  chartSlug: z.string().trim().min(1).max(200),
});

/**
 * A card's `options.linkedTable`: a table widget on the same dashboard and,
 * optionally, how to sort it when the card is activated. Without a sort the
 * table keeps the one it has. Read the same way as `linkedChart`.
 */
export const LinkedTableOptionSchema = z.object({
  tableWidgetId: z.guid(),
  sort: z
    .object({
      columnId: z.string().trim().min(1).max(100),
      /** Highest, newest, or longest first. For efficiency, by energy per distance whatever unit is shown. */
      desc: z.boolean(),
    })
    .optional(),
});

export const WidgetInstanceSchema = z.object({
  id: z.guid(),
  componentType: ComponentTypeSchema,
  definitionId: z.string().min(1),
  /** Composition is owned by the bundled dashboard, while layout remains user-editable. */
  managed: z.boolean().optional(),
  managedKey: z.string().min(1).optional(),
  title: z.string().optional(),
  layout: LayoutSchema,
  options: z.record(z.string(), z.unknown()).optional(),
  visibility: z.array(DashboardVisibilityRuleSchema).optional(),
});

export const DashboardControlsSchema = z.object({
  dateRange: z.boolean(),
});

export const DashboardConfigSchema = z.object({
  schemaVersion: z.literal(2),
  id: z.guid(),
  slug: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string().min(1).max(100),
  description: z.string().optional(),
  isDefault: z.boolean(),
  isLocked: z.boolean(),
  ownerId: z.guid().nullable(),
  controls: DashboardControlsSchema,
  widgets: z.array(WidgetInstanceSchema),
});

export type WidgetLayout = z.infer<typeof LayoutSchema>;
export type DashboardComponentType = z.infer<typeof ComponentTypeSchema>;
export type DashboardVisibilityRule = z.infer<typeof DashboardVisibilityRuleSchema>;
export type DashboardVisibilityRuleType = DashboardVisibilityRule['type'];
export type VehicleConnectionVisibilityValue = Extract<
  DashboardVisibilityRule,
  { type: 'vehicle-connection' }
>['value'];
export type WidgetInstance = z.infer<typeof WidgetInstanceSchema>;
export type DashboardControls = z.infer<typeof DashboardControlsSchema>;
export type DashboardConfig = z.infer<typeof DashboardConfigSchema>;

/** Strip server-managed fields for export/import transfer. */
export type DashboardExport = Omit<DashboardConfig, 'id' | 'ownerId' | 'isDefault' | 'isLocked'>;

export const SCHEMA_VERSION = 2 as const;
export type LinkedChartOption = z.infer<typeof LinkedChartOptionSchema>;
export type LinkedTableOption = z.infer<typeof LinkedTableOptionSchema>;
