import { entry, type SettingsSearchEntry } from '../settingsSearchTypes';

/** Units, Places, Charging and Ownership. */
export const dataEntries: SettingsSearchEntry[] = [
  // Units
  entry('units', 'units-preset-imperial', 'Imperial units', 'Miles, mph, Fahrenheit, psi and feet.', ['miles', 'mph', 'fahrenheit', 'psi', 'feet', 'us', 'preset']),
  entry('units', 'units-preset-metric', 'Metric units', 'Kilometers, km/h, Celsius, kPa and meters.', ['kilometers', 'km', 'kmh', 'celsius', 'kpa', 'meters', 'preset']),
  entry('units', 'units-preset-custom', 'Custom units', 'Choose each unit family independently.', ['mix', 'per unit', 'preset', 'individual']),
  entry('units', 'units-distance', 'Distance and range unit', 'Miles or kilometers.', ['miles', 'kilometers', 'mi', 'km', 'odometer', 'range'], { fallback: 'units-preset-custom' }),
  entry('units', 'units-speed', 'Speed unit', 'Miles per hour or kilometers per hour.', ['mph', 'km/h', 'kmh'], { fallback: 'units-preset-custom' }),
  entry('units', 'units-temperature', 'Temperature unit', 'Fahrenheit or Celsius.', ['fahrenheit', 'celsius', 'degrees', 'weather', 'cabin'], { fallback: 'units-preset-custom' }),
  entry('units', 'units-pressure', 'Pressure unit', 'PSI or kPa.', ['psi', 'kpa', 'tires', 'tire pressure', 'bar'], { fallback: 'units-preset-custom' }),
  entry('units', 'units-altitude', 'Altitude unit', 'Feet or meters.', ['elevation', 'feet', 'meters', 'height'], { fallback: 'units-preset-custom' }),
  entry('units', 'units-place-radius', 'Place radius unit', 'Feet or meters for saved place radii.', ['geofence', 'feet', 'meters', 'places'], { fallback: 'units-preset-custom' }),
  entry('units', 'units-efficiency', 'Efficiency display', 'Distance per energy or energy per distance.', ['mi/kwh', 'wh/mi', 'km/kwh', 'wh/km', 'consumption', 'economy', 'mpge'], { fallback: 'units-preset-custom' }),
  entry('units', 'units-timezone', 'Application time zone', 'The time zone used for all dates, charts, daily groupings and scheduled backups.', ['timezone', 'tz', 'clock', 'dst', 'utc', 'local time', 'date']),

  // Places
  entry('places', 'places-reset', 'Reset or start a new place', 'Clear the place form to start a new place.', ['new place', 'clear form', 'cancel edit']),
  entry('places', 'places-name', 'Place name', 'A name for a saved place such as Home garage.', ['label', 'home', 'work', 'garage']),
  entry('places', 'places-address', 'Place address search', 'Look up the address for a place.', ['geocode', 'location', 'street', 'find address', 'suggestions']),
  entry('places', 'places-address-search', 'Search for an address', 'Run the address search.', ['geocoding', 'lookup', 'find']),
  entry('places', 'places-radius', 'Place radius', 'How far from the pin counts as being at the place.', ['geofence', 'distance', 'feet', 'meters', 'range', 'boundary']),
  entry('places', 'places-type', 'Place type', 'Point of interest, home or work.', ['poi', 'home', 'work', 'category']),
  entry('places', 'places-charging-rates', 'Charging rates for a place', 'Turn on electricity pricing for charging at this place.', ['pricing', 'electricity', 'cost', 'toggle', 'tariff', 'utility']),
  entry('places', 'places-pricing-type', 'Pricing type', 'Per kWh or time-of-use pricing.', ['tou', 'time of use', 'per kwh', 'flat rate'], { fallback: 'places-charging-rates' }),
  entry('places', 'places-rate', 'Rate per kWh', 'The price of one kilowatt-hour at this place.', ['price', 'cost', 'electricity', 'dollars', 'cents'], { fallback: 'places-charging-rates' }),
  entry('places', 'places-session-fee', 'Session fee', 'A one-time charge for each charging session.', ['fee', 'connection fee', 'flat fee'], { fallback: 'places-charging-rates' }),
  entry('places', 'places-timezone', 'Pricing time zone', 'The time zone the time-of-use schedule follows.', ['tou', 'timezone', 'tz', 'schedule'], { fallback: 'places-charging-rates' }),
  entry('places', 'places-add-period', 'Add a time-of-use period', 'Add a pricing period to the time-of-use schedule.', ['tou', 'peak', 'off-peak', 'schedule', 'rate period', 'tariff'], { fallback: 'places-charging-rates' }),
  entry('places', 'places-saved-search', 'Search saved places', 'Filter the list of saved places.', ['find place', 'filter']),
  entry('places', 'places-saved-edit', 'Edit a saved place', 'Load a saved place into the form.', ['modify', 'change']),
  entry('places', 'places-saved-delete', 'Delete a saved place', 'Remove a saved place.', ['remove', 'trash']),

  // Charging
  entry('charging', 'charging-cost-policy', 'Charging network cost policy', 'Mark a charging network as Free or Automatic so its sessions are priced or zeroed.', ['free charging', 'automatic', 'network', 'vendor', 'cost', 'price', 'supercharger', 'electrify america', 'rivian adventure network', 'recalculate']),

  // Ownership
  entry('ownership', 'ownership-enabled', 'Show Ownership', 'Turn the Ownership page on for your account (preview).', ['enable', 'cost of ownership', 'navigation', 'toggle', 'switch', 'tco']),
  entry('ownership', 'ownership-vehicle', 'Vehicle whose Ownership settings to edit', 'Pick the vehicle you are editing ownership settings for.', ['select vehicle', 'picker'], { fallback: 'ownership-enabled' }),
  entry('ownership', 'ownership-purchasePrice', 'Purchase price', 'What you paid for the vehicle.', ['price', 'cost', 'msrp', 'dollars', 'bought'], { fallback: 'ownership-enabled' }),
  entry('ownership', 'ownership-purchaseDate', 'Purchase date', 'When you bought the vehicle.', ['bought', 'delivery', 'date', 'since'], { fallback: 'ownership-enabled' }),
  entry('ownership', 'ownership-purchaseOdometer', 'Odometer at purchase', 'The odometer reading when you bought it, for used vehicles.', ['miles at purchase', 'used', 'starting miles', 'mileage'], { fallback: 'ownership-enabled' }),
  entry('ownership', 'ownership-resaleValue', 'Resale value today', 'What the vehicle is worth now.', ['value', 'depreciation', 'trade-in', 'worth', 'sell'], { fallback: 'ownership-enabled' }),
  entry('ownership', 'ownership-insuranceMonthly', 'Insurance and other monthly costs', 'Insurance, registration and other fixed monthly costs.', ['insurance', 'registration', 'monthly', 'fixed costs', 'premium'], { fallback: 'ownership-enabled' }),
  entry('ownership', 'ownership-tireSetCost', 'Tire set cost', 'The price of a set of tires for the maintenance schedule.', ['tires', 'tyres', 'replacement', 'cost'], { fallback: 'ownership-enabled' }),
  entry('ownership', 'ownership-gasPrice', 'Gas price for comparisons', 'The fuel price used to compare against gas vehicles.', ['gasoline', 'fuel', 'petrol', 'per gallon', 'comparison', 'ice'], { fallback: 'ownership-enabled' }),
  entry('ownership', 'ownership-projectionYears', 'Projected ownership years', 'How long the Project view runs from the purchase date.', ['projection', 'forecast', 'future', 'years', 'horizon'], { fallback: 'ownership-enabled' }),
  entry('ownership', 'ownership-schedule-vehicle', 'Maintenance schedule vehicle', 'Pick which vehicle schedule to edit.', ['compare', 'compared vehicles', 'picker'], { fallback: 'ownership-enabled' }),
  entry('ownership', 'ownership-maintenance-label', 'Maintenance item name', 'The name of a maintenance item such as tire rotation.', ['service', 'tire rotation', 'cabin filter', 'brake fluid', 'wiper'], { fallback: 'ownership-enabled' }),
  entry('ownership', 'ownership-maintenance-miles', 'Maintenance interval in miles', 'How often an item is due by distance.', ['every', 'mileage', 'distance', 'interval'], { fallback: 'ownership-enabled' }),
  entry('ownership', 'ownership-maintenance-months', 'Maintenance interval in months', 'How often an item is due by time.', ['every', 'time', 'interval', 'months'], { fallback: 'ownership-enabled' }),
  entry('ownership', 'ownership-maintenance-cost', 'Maintenance item cost', 'The price of one service.', ['price', 'dollars', 'cost'], { fallback: 'ownership-enabled' }),
  entry('ownership', 'ownership-maintenance-category', 'Maintenance cost category', 'Which cost column an item counts toward.', ['counts as', 'service', 'tires', 'category'], { fallback: 'ownership-enabled' }),
  entry('ownership', 'ownership-maintenance-add', 'Add a maintenance item', 'Add another item to the maintenance schedule.', ['new item', 'service', 'schedule'], { fallback: 'ownership-enabled' }),
  entry('ownership', 'ownership-maintenance-reset', 'Reset maintenance schedule to built-in', 'Return the schedule to the manufacturer intervals.', ['defaults', 'factory', 'revert'], { fallback: 'ownership-enabled' }),
];
