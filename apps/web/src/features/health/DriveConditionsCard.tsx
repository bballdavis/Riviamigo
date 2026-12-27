import React from 'react';
import { Caravan, Snowflake, Thermometer } from 'lucide-react';
import type { VehicleHealth } from '@riviamigo/types';
import { Card, CardContent, CardHeader, CardTitle } from '@riviamigo/ui/primitives';
import { formatTemp } from '@riviamigo/ui/lib/utils';
import { COLD_LIMIT_REASON, COLD_LIMIT_TIP, coldLimitEffects } from '../../lib/coldLimits';
import { HealthLine } from './HealthLines';
import { formatUpdated, titleCase } from './healthTileReasons';

type ExtendedTelemetry = VehicleHealth['extended_telemetry'] | undefined;

export function hasDriveConditions(extended: ExtendedTelemetry) {
  return driveConditionLines(extended).length > 0;
}

/** What the vehicle last said about its battery's temperature, cold limits, and trailer socket. */
export function DriveConditionsCard({ extended }: { extended: ExtendedTelemetry }) {
  return (
    <Card data-testid="vehicle-drive-conditions">
      <CardHeader>
        <CardTitle>Drive conditions</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="grid gap-3 sm:grid-cols-3">{driveConditionLines(extended)}</div>
      </CardContent>
    </Card>
  );
}

/** Battery temperature, cold limits and trailer; each line only once the vehicle has reported it. */
function driveConditionLines(extended: ExtendedTelemetry): React.ReactElement[] {
  const pack = extended?.pack_temperature;
  const state = extended?.drive_state;
  const lines: React.ReactElement[] = [];
  if (pack) {
    lines.push(
      <HealthLine
        key="pack"
        icon={<Thermometer className="h-4 w-4" />}
        label="Battery temperature"
        value={formatTemp(pack.average_c)}
        detail={`Cells from ${formatTemp(pack.coldest_c)} to ${formatTemp(pack.hottest_c)}`}
        info={{
          meaning: 'How warm the high-voltage battery is, as an average of its cells.',
          notes: ['A cold battery gives less range and accepts less regen and slower charging until it warms up.'],
          updated: formatUpdated(pack.source_at),
        }}
      />,
    );
  }
  const limits = [
    ['regen', state?.regen_limited_cold],
    ['acceleration', state?.accel_limited_cold],
    ['power', state?.power_limited_cold],
  ] as const;
  if (limits.some(([, limited]) => limited != null)) {
    const active = limits.flatMap(([name, limited]) => (limited ? [name] : []));
    lines.push(
      <HealthLine
        key="cold"
        icon={<Snowflake className="h-4 w-4" />}
        label="Limited by the cold"
        value={active.length === 0 ? 'Nothing' : titleCase(active.join(', '))}
        info={{
          meaning: `What the vehicle is holding back because the battery is cold. ${COLD_LIMIT_REASON}.`,
          ...(active.length > 0 ? { actions: [COLD_LIMIT_TIP], notes: coldLimitEffects(active) } : {}),
        }}
      />,
    );
  }
  if (state?.trailer_connected != null) {
    lines.push(
      <HealthLine
        key="trailer"
        icon={<Caravan className="h-4 w-4" />}
        label="Trailer"
        value={state.trailer_connected ? 'Connected' : 'None'}
        info={{
          meaning: 'Whether something is plugged into the trailer socket.',
          notes: [
            'Trips with a trailer are left out of your average efficiency.',
            'A bike rack or cargo carrier with plugged-in lights can count as a trailer. You can correct a trip on its page.',
          ],
        }}
      />,
    );
  }
  return lines;
}
