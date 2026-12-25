import type { DashboardTimeframe, PresetKey } from '@riviamigo/types';
import { formatAppDateTime } from './dateTime';

export const PRESET_LABELS: Record<PresetKey, string> = {
  '1h': 'Last 1h',
  '6h': 'Last 6h',
  '12h': 'Last 12h',
  '24h': 'Last 24h',
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
  '1y': 'Last year',
  lifetime: 'Lifetime',
};

/** The name of a page's date range, in the words of the date picker. */
export function getTimeframeLabel(timeframe: DashboardTimeframe): string {
  switch (timeframe.kind) {
    case 'preset':
      return PRESET_LABELS[timeframe.preset];
    case 'lifetime':
      return 'Lifetime';
    case 'custom':
      return `${formatAppDateTime(timeframe.from)} - ${formatAppDateTime(timeframe.to)}`;
  }
}
