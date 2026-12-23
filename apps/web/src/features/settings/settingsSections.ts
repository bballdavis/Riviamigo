import type React from 'react';
import {
  Car, ChartLine, CircleDollarSign, Clipboard, Database, DatabaseBackup, Globe2, History, KeyRound, ListChecks, Lock, LogOut, MapPin, Ruler, ShieldCheck, Table2, Zap,
} from 'lucide-react';

export type SettingsSection = 'vehicles' | 'dashboards' | 'charts' | 'tables' | 'units' | 'places' | 'charging' | 'ownership' | 'external' | 'api' | 'jobs' | 'imports' | 'raw' | 'backup' | 'appearance' | 'account' | 'authentication';

export interface SettingsSectionInfo {
  id: SettingsSection;
  label: string;
  icon: React.ElementType;
}

/** Sections every signed-in user sees. Backups and Authentication are added by role. */
export const baseSections: SettingsSectionInfo[] = [
  { id: 'vehicles', label: 'Vehicles', icon: Car },
  { id: 'dashboards', label: 'Dashboards', icon: Clipboard },
  { id: 'charts', label: 'Charts', icon: ChartLine },
  { id: 'tables', label: 'Tables', icon: Table2 },
  { id: 'units', label: 'Units', icon: Ruler },
  { id: 'places', label: 'Places', icon: MapPin },
  { id: 'charging', label: 'Charging', icon: Zap },
  { id: 'ownership', label: 'Ownership', icon: CircleDollarSign },
  { id: 'external', label: 'External Connections', icon: Globe2 },
  { id: 'api', label: 'API Access', icon: KeyRound },
  { id: 'jobs', label: 'Jobs', icon: ListChecks },
  { id: 'imports', label: 'Import history', icon: History },
  { id: 'raw', label: 'Raw Data', icon: Database },
  { id: 'appearance', label: 'Appearance', icon: ShieldCheck },
  { id: 'account', label: 'Account', icon: LogOut },
];

export const backupSection: SettingsSectionInfo = { id: 'backup', label: 'Backups', icon: DatabaseBackup };
export const authenticationSection: SettingsSectionInfo = { id: 'authentication', label: 'Authentication', icon: Lock };
