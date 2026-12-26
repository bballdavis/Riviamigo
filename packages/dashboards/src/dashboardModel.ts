import { v4 as uuidv4 } from 'uuid';
import type { DashboardConfig, WidgetInstance, WidgetLayout } from './schema';
import type { WidgetDef } from './registry';
import { sanitizeDashboardConfig, sanitizeWidgetInstance, sanitizeWidgetLayout } from './layout';
import type { DashboardVisibilityState } from './dashboardVisibility';
import { isWidgetVisible } from './dashboardVisibility';

export const DASHBOARD_GRID_COLUMNS = 12;
export const DASHBOARD_ROW_HEIGHT = 40;
export type DashboardOwnership = 'system-default' | 'user-owned';

export interface DashboardLayoutPatch {
  i: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export function dashboardKey(config: DashboardConfig | null | undefined, fallbackSlug: string) {
  return config ? `${config.id}:${config.slug}` : `pending:${fallbackSlug}`;
}

export function widgetKeyForInstance(widget: WidgetInstance) {
  return `${widget.id}:${widget.componentType}:${widget.definitionId}`;
}

export function getDashboardOwnership(config: DashboardConfig): DashboardOwnership {
  return config.ownerId ? 'user-owned' : 'system-default';
}

export function isSystemDefaultDashboard(config: DashboardConfig) {
  return config.isDefault && !config.ownerId;
}

export function isUserOwnedDashboard(config: DashboardConfig) {
  return Boolean(config.ownerId);
}

export function findOwnedDashboardBySlug(
  dashboards: DashboardConfig[] | undefined,
  slug: string,
): DashboardConfig | undefined {
  return dashboards?.find((dashboard) => dashboard.slug === slug && dashboard.ownerId != null);
}

export function materializeUserDashboardDraft(
  draft: DashboardConfig,
  ownedCopy?: DashboardConfig | null,
): DashboardConfig {
  return sanitizeDashboardConfig({
    ...draft,
    id: ownedCopy?.id ?? (draft.ownerId ? draft.id : uuidv4()),
    ownerId: ownedCopy?.ownerId ?? draft.ownerId ?? null,
    isDefault: false,
    isLocked: false,
  });
}

export function materializeSystemDashboardDraft(
  draft: DashboardConfig,
  systemDefault: DashboardConfig,
): DashboardConfig {
  return sanitizeDashboardConfig({
    ...draft,
    id: systemDefault.id,
    ownerId: systemDefault.ownerId,
    isDefault: true,
    isLocked: systemDefault.isLocked,
  });
}

export function createWidgetInstance(
  def: WidgetDef,
  layout: Pick<WidgetLayout, 'x' | 'y'> & Partial<Pick<WidgetLayout, 'w' | 'h'>>,
): WidgetInstance {
  return sanitizeWidgetInstance({
    id: uuidv4(),
    componentType: def.componentType,
    definitionId: def.definitionId,
    title: def.title,
    layout: {
      x: layout.x,
      y: layout.y,
      w: layout.w ?? def.defaultSize.w,
      h: layout.h ?? def.defaultSize.h,
    },
    options: def.defaultOptions,
  });
}

export function applyWidgetLayout(
  widgets: WidgetInstance[],
  layout: readonly DashboardLayoutPatch[],
): WidgetInstance[] {
  const map = new Map(layout.map((item) => [item.i, item]));
  let changed = false;

  const next = widgets.map((widget) => {
    const item = map.get(widget.id);
    if (!item) return widget;

    const candidate = sanitizeWidgetInstance({
      ...widget,
      layout: sanitizeWidgetLayout({ x: item.x, y: item.y, w: item.w, h: item.h }),
    });

    if (layoutsEqual(candidate.layout, widget.layout)) return widget;
    changed = true;
    return candidate;
  });

  return changed ? next : widgets;
}

export function resolveDashboardViewWidgets(
  widgets: readonly WidgetInstance[],
  state: DashboardVisibilityState,
): WidgetInstance[] {
  const visibleWidgets = widgets.filter((widget) => isWidgetVisible(widget, state));

  return expandUnpluggedChargingMixRow(
    visibleWidgets,
    state['vehicle-connection'] === 'plugged',
  );
}

/**
 * Unplugged, the bundled Charging layout hides the connection panel and leaves
 * the right half of the Home / DC Fast Charging row empty, so those two cards
 * stretch to share the full row. That only applies while the space they grow
 * into is empty: once another visible card sits where either stretched card
 * would go, the saved layout is drawn exactly as the editor shows it, so a
 * stretched card never lands on top of another one.
 */
function expandUnpluggedChargingMixRow(
  widgets: readonly WidgetInstance[],
  pluggedIn: boolean,
): WidgetInstance[] {
  if (pluggedIn) return [...widgets];

  const expanded = new Map<string, WidgetLayout>();
  for (const widget of widgets) {
    if (isChargingMixSensor(widget, 'home')) expanded.set(widget.id, { ...widget.layout, x: 0, w: 6 });
    else if (isChargingMixSensor(widget, 'dc')) expanded.set(widget.id, { ...widget.layout, x: 6, w: 6 });
  }
  if (expanded.size === 0) return [...widgets];

  const others = widgets.filter((widget) => !expanded.has(widget.id));
  const targets = [...expanded.values()];
  const blocked = targets.some((target, index) => (
    others.some((widget) => layoutsOverlap(target, widget.layout))
    || targets.some((other, otherIndex) => otherIndex !== index && layoutsOverlap(target, other))
  ));
  if (blocked) return [...widgets];

  return widgets.map((widget) => {
    const layout = expanded.get(widget.id);
    return layout ? { ...widget, layout } : widget;
  });
}

export function layoutsOverlap(a: WidgetLayout, b: WidgetLayout) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

function isChargingMixSensor(widget: WidgetInstance, mix: 'home' | 'dc') {
  const oldDefinitionId = mix === 'home' ? 'home_share' : 'dc_share';
  const sensorDefinitionId = mix === 'home' ? 'charging_home_share' : 'charging_dc_share';
  return (
    (widget.componentType === 'charging' && widget.definitionId === oldDefinitionId) ||
    (widget.componentType === 'sensor' && widget.definitionId === sensorDefinitionId)
  );
}

function layoutsEqual(a: WidgetLayout, b: WidgetLayout) {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}
