import React from 'react';
import type { OverviewVehicleStyle, VehicleStatus } from '@riviamigo/types';
import { formatTireLabel, getTireHealthTone } from '@riviamigo/ui/lib/vehicleTires';
import { OverviewCornerChip } from './OverviewCornerChips';
import { OverviewStatusSide } from './OverviewStatusLabels';
import type { TireReading, VehicleCorner } from './OverviewStatusParts';
import { cornerChipRise, layoutCornerChips, readDoor, SUV_DOOR_SPANS, TRUCK_DOOR_SPANS } from './overviewStatusLayout';
import type { VehicleFrame } from './overviewVehicleLayout';

const TIRE_NAMES: Record<VehicleCorner, { key: 'rl' | 'fl' | 'rr' | 'fr'; label: string }> = {
  rear_left: { key: 'rl', label: 'Rear left' },
  front_left: { key: 'fl', label: 'Front left' },
  rear_right: { key: 'rr', label: 'Rear right' },
  front_right: { key: 'fr', label: 'Front right' },
};

/** The doors and tires around the vehicle's picture, in the style the user picked. */
export function OverviewVehicleStatus({ style, status, frame, vehicleModel, targetTirePressurePsi }: {
  style: OverviewVehicleStyle;
  status: VehicleStatus | null | undefined;
  frame: VehicleFrame;
  vehicleModel?: string | undefined;
  targetTirePressurePsi?: number | null | undefined;
}) {
  const loaded = Boolean(status);
  const readTire = (corner: VehicleCorner): TireReading => {
    const { key, label } = TIRE_NAMES[corner];
    const psi = status?.[`tire_${key}_psi`];
    const word = status?.[`tire_${key}_status`];
    return { label, value: formatTireLabel(psi, word), tone: getTireHealthTone({ psi, status: word, targetPsi: targetTirePressurePsi }) };
  };
  if (style === 'chips') {
    const rise = cornerChipRise(frame.height);
    return (['left', 'right'] as const).map((side) => {
      const content = (corner: VehicleCorner) => ({ reading: readTire(corner).value, doorOpen: readDoor(corner, status).closed === false });
      const layouts = layoutCornerChips(frame, { rear: content(`rear_${side}`), front: content(`front_${side}`) });
      return (['rear', 'front'] as const).map((end) => (
        <OverviewCornerChip
          key={`${end}_${side}`}
          door={readDoor(`${end}_${side}`, status)}
          tire={readTire(`${end}_${side}`)}
          loaded={loaded}
          layout={layouts[end]}
          middle={side === 'right' ? frame.height * 1.02 + rise : -rise}
          targetTirePressurePsi={targetTirePressurePsi}
        />
      ));
    });
  }
  return (['left', 'right'] as const).map((side) => (
    <OverviewStatusSide
      key={side}
      rear={readDoor(`rear_${side}`, status)}
      front={readDoor(`front_${side}`, status)}
      rearTire={readTire(`rear_${side}`)}
      frontTire={readTire(`front_${side}`)}
      loaded={loaded}
      frameWidth={frame.width}
      frameHeight={frame.height}
      outsideRoom={frame.outsideRoom}
      spans={vehicleModel === 'R1T' ? TRUCK_DOOR_SPANS : SUV_DOOR_SPANS}
      targetTirePressurePsi={targetTirePressurePsi}
    />
  ));
}
