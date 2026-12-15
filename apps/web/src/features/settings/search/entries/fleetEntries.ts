import { entry, type SettingsSearchEntry } from '../settingsSearchTypes';

/** Vehicles, Dashboards and Charts. */
export const fleetEntries: SettingsSearchEntry[] = [
  // Vehicles
  entry('vehicles', 'vehicles-list', 'Vehicle list', 'Connected vehicles with their status, model, VIN, Rivian ID and credential renewal date.', ['vin', 'model', 'status', 'connected', 'rivian id', 'renewal', 'worker health', 'garage']),
  entry('vehicles', 'vehicles-add-vehicle', 'Add a vehicle', 'Connect another Rivian vehicle to Riviamigo.', ['connect', 'link', 'new vehicle', 'rivian login', 'pair', 'onboard']),
  entry('vehicles', 'vehicles-demo-vehicle', 'Add a demo vehicle', 'Create a vehicle with sample data (R1T, R1S or R2).', ['sample data', 'fake', 'test vehicle', 'r1t', 'r1s', 'r2', 'try it out'], { requires: 'backups' }),
  entry('vehicles', 'vehicles-default-vehicle', 'Set the default vehicle', 'Choose which vehicle opens first.', ['star', 'primary', 'active vehicle', 'preferred', 'main vehicle']),
  entry('vehicles', 'vehicles-sharing', 'Share a vehicle', 'Manage who has access to a vehicle and invite people.', ['invite', 'members', 'access', 'role', 'viewer', 'manager', 'owner', 'collaborators', 'family', 'permissions']),
  entry('vehicles', 'vehicles-pause-collection', 'Pause or resume data collection', 'Stop or restart collecting telemetry from Rivian for one vehicle.', ['stop polling', 'rivian collection', 'production copy', 'suspend', 'halt', 'resume']),
  entry('vehicles', 'vehicles-rivian-account', 'Authorized Driver account', 'Say that Riviamigo signs in with an Authorized Driver Rivian account when Rivian does not report the role.', ['driver account', 'authorized driver', 'keyless', 'rivian role', 'owner account', 'charge history missing', 'wallboxes', 'charging schedule', 'user is unauthenticated']),
  entry('vehicles', 'vehicles-refresh-login', 'Refresh Rivian login', 'Sign in to Rivian again when credentials expire.', ['reauth', 're-authenticate', 'credentials', 'token', 'renew', 'expired', 'otp', 'mfa', 'two factor', 'password']),
  entry('vehicles', 'vehicles-clear-artwork-cache', 'Clear the vehicle artwork cache', 'Remove locally cached vehicle images; the next view restores them.', ['images', 'pictures', 'photos', 'purge', 'cache'], { requires: 'systemAdmin' }),
  entry('vehicles', 'vehicles-refresh-artwork', 'Refresh vehicle artwork', 'Download the vehicle images from Rivian again.', ['images', 'pictures', 'photos', 'renders', 'update'], { requires: 'systemAdmin' }),
  entry('vehicles', 'vehicles-refresh-demo', 'Refresh demo data', 'Regenerate the sample data of a demo vehicle.', ['sample data', 'reset demo', 'regenerate'], { requires: 'systemAdmin' }),
  entry('vehicles', 'vehicles-edit', 'Edit a vehicle', 'Rename the vehicle and set its battery capacity and tire pressure target.', ['rename', 'edit vehicle', 'details', 'settings']),
  entry('vehicles', 'vehicles-edit', 'Vehicle name', 'The display name shown across Riviamigo.', ['rename', 'display name', 'nickname', 'title'], { id: 'vehicles-name' }),
  entry('vehicles', 'vehicles-edit', 'Battery capacity', 'Factory battery generation, pack and usable kWh.', ['kwh', 'battery pack', 'generation', 'max pack', 'large pack', 'standard', 'factory', 'usable'], { id: 'vehicles-battery' }),
  entry('vehicles', 'vehicles-edit', 'Target tire pressure', 'The pressure the tire widgets compare against.', ['tpms', 'psi', 'kpa', 'tires', 'tyre', 'inflation'], { id: 'vehicles-tire-pressure' }),
  entry('vehicles', 'vehicles-delete', 'Delete a vehicle', 'Permanently remove a vehicle and its history (owners only).', ['remove', 'erase', 'destroy', 'owner']),

  // Dashboards
  entry('dashboards', 'dashboards-how-it-works', 'How dashboard defaults and personal copies work', 'Explains system defaults, personal copies, reset and restore.', ['help', 'explanation', 'system default', 'customize', 'reset', 'personal copy']),
  entry('dashboards', 'dashboards-edit-button', 'Show edit button on dashboard pages', 'Adds the page-level edit shortcut to every dashboard.', ['edit mode', 'shortcut', 'pencil', 'toggle', 'switch', 'layout']),
  entry('dashboards', 'dashboards-system-defaults', 'System default dashboards', 'Dashboards shared across this installation.', ['defaults', 'bundled', 'shared', 'admin']),
  entry('dashboards', 'dashboards-my-dashboards', 'My dashboards', 'Your private dashboards and personal copies of defaults.', ['personal', 'custom', 'mine', 'private']),
  entry('dashboards', 'dashboards-open', 'Open a dashboard', 'Go to a dashboard from the list.', ['view', 'launch', 'go to']),
  entry('dashboards', 'dashboards-edit', 'Edit a dashboard', 'Open a dashboard in edit mode.', ['layout', 'widgets', 'rearrange', 'customize layout']),
  entry('dashboards', 'dashboards-customize', 'Customize a default dashboard', 'Create your own copy of a system default.', ['personal copy', 'clone', 'override', 'my version']),
  entry('dashboards', 'dashboards-duplicate', 'Duplicate a dashboard', 'Make a copy of one of your dashboards.', ['copy', 'clone']),
  entry('dashboards', 'dashboards-export', 'Export a dashboard', 'Download a dashboard as a YAML file.', ['yaml', 'download', 'backup', 'share', 'save as file']),
  entry('dashboards', 'dashboards-lock', 'Lock or unlock a default dashboard', 'Stop or allow people from customizing a system default.', ['prevent edits', 'protect', 'admin'], { requires: 'systemAdmin' }),
  entry('dashboards', 'dashboards-restore-bundled', 'Restore a default dashboard to the bundled version', 'Replace a system default with the version shipped with Riviamigo.', ['reset', 'factory', 'revert', 'original', 'admin'], { requires: 'systemAdmin' }),
  entry('dashboards', 'dashboards-delete', 'Reset to default or delete a personal dashboard', 'Remove your copy of a default, or delete a dashboard you made.', ['remove', 'discard', 'revert', 'trash']),

  // Charts
  entry('charts', 'charts-import', 'Import a chart', 'Load a chart from a .riviamigo-chart.json file.', ['upload', 'json', 'file', 'portable']),
  entry('charts', 'charts-create', 'Create a chart', 'Open the chart editor to build a new chart.', ['new chart', 'add chart', 'editor', 'author', 'build']),
  entry('charts', 'charts-search', 'Search charts', 'Filter the chart list by name.', ['find', 'filter charts']),
  entry('charts', 'charts-filter', 'Filter charts', 'Show app defaults, your charts, customized, disabled or unassigned charts.', ['app defaults', 'mine', 'customized', 'disabled', 'unassigned', 'drop-down']),
  entry('charts', 'charts-assignments', 'Assign a chart to dashboards', 'Choose which dashboards a chart appears on.', ['placement', 'assigned dashboards', 'add to dashboard', 'where']),
  entry('charts', 'charts-edit', 'Edit a chart', 'Open a chart in the chart editor.', ['series', 'sources', 'colors', 'modify']),
  entry('charts', 'charts-duplicate', 'Duplicate a chart', 'Make a personal copy of a chart.', ['copy', 'clone']),
  entry('charts', 'charts-export', 'Export a chart', 'Download a chart as a portable JSON file.', ['download', 'json', 'share', 'save as file']),
  entry('charts', 'charts-lock', 'Lock or unlock a chart', 'Control whether a default chart can be customized.', ['protect', 'prevent edits', 'admin'], { requires: 'systemAdmin' }),
  entry('charts', 'charts-restore-bundled', 'Restore a chart to the bundled version', 'Replace a default chart with the version shipped with Riviamigo.', ['reset', 'factory', 'revert', 'original', 'admin'], { requires: 'systemAdmin' }),
  entry('charts', 'charts-delete', 'Reset or delete a chart', 'Return a customized chart to its app default or delete your own chart.', ['remove', 'trash', 'more actions', 'revert']),
  entry('charts', 'charts-enable', 'Enable or disable a chart', 'Turn a chart on or off everywhere it is placed.', ['switch', 'toggle', 'hide', 'show']),
];
