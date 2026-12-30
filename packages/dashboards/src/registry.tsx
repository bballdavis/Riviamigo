import type React from 'react';
import type { DashboardTimeframe } from '@riviamigo/types';
import type { TripTagMatch, TripsViewPreference } from '@riviamigo/types';
import type { DashboardVisibilityState } from './dashboardVisibility';
import type { DashboardComponentType, WidgetInstance } from './schema';
import type { ChartBarFilter } from './widgets/table/chartBarFilter';

export type { WidgetInstance };

export interface DashboardDataRequirements {
  metrics?: import('@riviamigo/types').MetricBatchMetricRequest[];
  status?: boolean;
  batteryHealth?: boolean;
  chargingSummary?: boolean;
  efficiencySummary?: boolean;
}

export interface WidgetCtx {
  vehicleId: string | null;
  dashboardSlug?: string;
  dashboardConfigId?: string;
  timeframe?: DashboardTimeframe;
  from: string | null;
  to: string | null;
  /** Names this visit to the page; what `useVisitState` keeps under it comes back with the browser's back button. */
  visitId?: string;
  chargeBarFilter?: ChartBarFilter | null;
  setChargeBarFilter?: (next: ChartBarFilter | null) => void;
  tripBarFilter?: ChartBarFilter | null;
  /** Absent on a dashboard with neither Trip History nor Trip Map. */
  setTripBarFilter?: (next: ChartBarFilter | null) => void;
  /** The days dragged across in Daily Phantom Drain. Set only where its list of parked periods is. */
  drainBarFilter?: ChartBarFilter | null;
  setDrainBarFilter?: (next: ChartBarFilter | null) => void;
  /** The view the Trips page is on for this visit; null until it opens on the saved one. */
  tripsView?: TripsViewPreference | null;
  setTripsView?: (view: TripsViewPreference) => void;
  chargeSessionId?: string | null;
  chargeSessionActive?: boolean;
  chargeSessionEnergyKwh?: number | null;
  updateWidgetOptions?: (widgetId: string, patch: Record<string, unknown>) => void;
  updateWidgetLayout?: (widgetId: string, nextHeight: number) => void;
  /** Temporary editor preview state; absent in normal dashboard view mode. */
  visibilityState?: DashboardVisibilityState;
  /** Trip-page-only server filter; omitted by every other dashboard. */
  tripTagFilter?: {
    tagIds: string[];
    tagMatch: TripTagMatch;
    untagged: boolean;
    setFilter?: (next: { tagIds: string[]; tagMatch: TripTagMatch; untagged: boolean }) => void;
  };
  /** Vehicle membership derived by the Trips route, never from account role. */
  canManageTripTags?: boolean;
}

export interface WidgetEditorMeta {
  category?: string;
  description?: string;
  deprecated: boolean;
  fixedSize: boolean;
  movable: boolean;
  resizable: boolean;
  maxSize?: { w: number; h: number };
}

export interface WidgetDef {
  componentType: DashboardComponentType;
  definitionId: string;
  title: string;
  defaultSize: { w: number; h: number };
  minSize: { w: number; h: number };
  defaultOptions?: Record<string, unknown>;
  /** Declares the compact shared data this widget needs in dashboard view. */
  dataRequirements?: (instance: WidgetInstance) => DashboardDataRequirements | undefined;
  editor?: Partial<WidgetEditorMeta>;
  /** Whether the card shows figures, so its editor offers the `decimals` option. */
  supportsDecimals?: (instance: WidgetInstance) => boolean;
  /**
   * The widget shows all of its content instead of scrolling inside its box,
   * as a table does with a long page of rows. In the saved 12-column layout the
   * rows under it grow to hold that content, so it never runs past its cell
   * over the widgets or page footer below it. Every other widget keeps the
   * saved height.
   */
  growsToFit?: boolean;
  component: React.ComponentType<{ instance: WidgetInstance; ctx: WidgetCtx }>;
}

const registry = new Map<string, WidgetDef>();
const editorRegistry = new Map<string, WidgetEditorMeta>();

const DEFAULT_EDITOR_META: WidgetEditorMeta = {
  deprecated: false,
  fixedSize: false,
  movable: true,
  resizable: true,
};

export function widgetKey(componentType: DashboardComponentType, definitionId: string) {
  return `${componentType}:${definitionId}`;
}

export function registerWidget(def: WidgetDef) {
  const key = widgetKey(def.componentType, def.definitionId);
  const editorMeta: WidgetEditorMeta = {
    ...DEFAULT_EDITOR_META,
    ...def.editor,
  };
  if (editorMeta.fixedSize) {
    editorMeta.resizable = false;
  }
  registry.set(key, def);
  editorRegistry.set(key, editorMeta);
}

export function getWidget(componentType: DashboardComponentType, definitionId: string): WidgetDef | undefined {
  return registry.get(widgetKey(componentType, definitionId));
}

export function getWidgetForInstance(instance: WidgetInstance): WidgetDef | undefined {
  return getWidget(instance.componentType, instance.definitionId);
}

export function getAllWidgets(): WidgetDef[] {
  return Array.from(registry.values());
}

export function getWidgetKeys(): string[] {
  return Array.from(registry.keys());
}

export function getWidgetEditorMeta(def: WidgetDef | undefined): WidgetEditorMeta {
  if (!def) return DEFAULT_EDITOR_META;
  return editorRegistry.get(widgetKey(def.componentType, def.definitionId)) ?? DEFAULT_EDITOR_META;
}
