/**
 * Every table a user can lay out, and the columns each one offers. This is the
 * single source for the tables themselves, their right-click Columns menu and
 * Settings > Tables. To add a table: add it here, give it a preview in
 * `tablePreviews.ts`, build its columns with `withCatalog`, and list its id in
 * `TABLE_IDS` (`apps/api/src/routes/auth/table_layouts.rs`).
 */

export type TableId = 'trips' | 'charging-sessions' | 'phantom-drain-periods';

/** What a column holds, which decides how its sort directions read and which one a first click picks. */
export type TableSortKind = 'date' | 'duration' | 'number' | 'text' | 'flag';

export interface TableColumnInfo {
  /** Stable: saved layouts and the list endpoints refer to it. */
  id: string;
  /** The name in the Columns menu and in Settings. The header can be shorter. */
  label: string;
  /** Set when the table can be sorted by this column. */
  sort?: TableSortKind;
  /** Left out until the user shows it. */
  hidden?: true;
  /** Room the column needs, padding included, in rem. */
  widthRem: number;
  /** What a column that gives way to the others takes once the table scrolls and need not. */
  roomyWidthRem?: number;
  /** When the column is not always there, why. Shown in Settings. */
  note?: string;
}

export interface TableSort {
  columnId: string;
  /** Highest, newest or Z first, by the value the table shows. */
  desc: boolean;
}

export interface TableInfo {
  id: TableId;
  label: string;
  /** Where the table appears. */
  description: string;
  columns: readonly TableColumnInfo[];
  defaultSort: TableSort;
  /** Room for columns that are always there and not offered, such as a row's details button. */
  fixedWidthRem?: number;
}

export const TABLE_CATALOG: readonly TableInfo[] = [
  {
    id: 'trips',
    label: 'Trip History',
    description: 'The list of trips on the Trips page.',
    defaultSort: { columnId: 'started_at', desc: true },
    fixedWidthRem: 3.25,
    columns: [
      { id: 'started_at', label: 'Date', sort: 'date', widthRem: 10.75 },
      { id: 'start', label: 'Start', widthRem: 5.5, roomyWidthRem: 7.25 },
      { id: 'end', label: 'Destination', widthRem: 5.5, roomyWidthRem: 7.25 },
      { id: 'duration_min', label: 'Duration', sort: 'duration', widthRem: 5.75 },
      { id: 'distance_mi', label: 'Distance', sort: 'number', widthRem: 5.5 },
      { id: 'avg_speed_mph', label: 'Average Speed', sort: 'number', hidden: true, widthRem: 8.25 },
      { id: 'max_speed_mph', label: 'Top Speed', sort: 'number', hidden: true, widthRem: 7.75 },
      { id: 'soc_range', label: 'SoC', widthRem: 5.25 },
      { id: 'efficiency_wh_mi', label: 'Average Efficiency', sort: 'number', widthRem: 7.75 },
      { id: 'drive_mode', label: 'Mode', widthRem: 6.5 },
      { id: 'driver_name', label: 'Driver', hidden: true, widthRem: 7 },
      { id: 'pack_temp_avg_c', label: 'Battery Temperature', hidden: true, widthRem: 7 },
      { id: 'tags', label: 'Tags', widthRem: 3.25, note: 'Shown when a trip on the page has tags.' },
    ],
  },
  {
    id: 'charging-sessions',
    label: 'Charging Sessions',
    description: 'The list of sessions on the Charging page.',
    defaultSort: { columnId: 'started_at', desc: true },
    columns: [
      { id: 'started_at', label: 'Date / Time', sort: 'date', widthRem: 9 },
      { id: 'location_name', label: 'Location', widthRem: 9 },
      { id: 'network_vendor', label: 'Network', hidden: true, widthRem: 9 },
      { id: 'charger_type', label: 'Type', widthRem: 4.5 },
      { id: 'delivered_kwh', label: 'Delivered', sort: 'number', widthRem: 6.75 },
      { id: 'into_battery_kwh', label: 'Into Battery', widthRem: 7.5 },
      { id: 'soc_start', label: 'SoC', widthRem: 6.5 },
      { id: 'peak_power_kw', label: 'Peak', sort: 'number', widthRem: 5.5 },
      { id: 'duration_min', label: 'Duration', sort: 'duration', widthRem: 5.75 },
      { id: 'cost_usd', label: 'Cost', sort: 'number', widthRem: 4.5 },
    ],
  },
  {
    id: 'phantom-drain-periods',
    label: 'Phantom Drain periods',
    description: 'The list of parked periods on the Phantom Drain page.',
    defaultSort: { columnId: 'period_start', desc: true },
    // Start and Dur already give the end of a period, and Power follows from
    // kWh over Dur; the other hidden columns are detail most readers skip.
    columns: [
      { id: 'period_start', label: 'Start', sort: 'date', widthRem: 11.25 },
      { id: 'period_end', label: 'End', sort: 'date', hidden: true, widthRem: 11.25 },
      { id: 'duration_hours', label: 'Duration', sort: 'duration', widthRem: 4.75 },
      { id: 'sleep_share_pct', label: 'Sleep', sort: 'number', widthRem: 5.75 },
      { id: 'state_coverage_pct', label: 'State Coverage', sort: 'number', hidden: true, widthRem: 7.75 },
      { id: 'soc_range', label: 'SoC', widthRem: 6.5 },
      { id: 'soc_lost_pct', label: 'SoC Diff', sort: 'number', widthRem: 7 },
      { id: 'drain_pct_per_hour', label: 'Drain / h', sort: 'number', widthRem: 7.25 },
      { id: 'range_lost_mi', label: 'Range', sort: 'number', widthRem: 6.25 },
      { id: 'range_lost_per_hour_mi', label: 'Range / h', sort: 'number', hidden: true, widthRem: 7.5 },
      { id: 'energy_drained_kwh', label: 'kWh', sort: 'number', widthRem: 5.25 },
      { id: 'avg_power_w', label: 'Power', sort: 'number', hidden: true, widthRem: 6.25 },
      { id: 'validation_reason', label: 'Reason', sort: 'text', hidden: true, widthRem: 8 },
      { id: 'has_reduced_range', label: 'Reduced range', sort: 'flag', widthRem: 2 },
    ],
  },
];

export function getTableInfo(tableId: TableId): TableInfo {
  const info = TABLE_CATALOG.find((table) => table.id === tableId);
  if (!info) throw new Error(`Unknown table: ${tableId}`);
  return info;
}

/** A first click on a header puts the oldest date and the first letter on top, and otherwise the highest value. */
export function sortsDescendingFirst(kind: TableSortKind): boolean {
  return kind !== 'date' && kind !== 'text';
}

const SORT_DIRECTION_LABELS: Record<TableSortKind, { desc: string; asc: string }> = {
  date: { desc: 'Newest first', asc: 'Oldest first' },
  duration: { desc: 'Longest first', asc: 'Shortest first' },
  number: { desc: 'Highest first', asc: 'Lowest first' },
  text: { desc: 'Z to A', asc: 'A to Z' },
  flag: { desc: 'Marked first', asc: 'Unmarked first' },
};

export function sortDirectionLabels(kind: TableSortKind) {
  return SORT_DIRECTION_LABELS[kind];
}
