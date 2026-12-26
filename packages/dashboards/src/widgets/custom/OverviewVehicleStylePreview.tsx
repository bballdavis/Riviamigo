import React from 'react';
import { AuthenticatedVehicleArtwork, resolveVehicleArtwork } from '@riviamigo/hooks';
import type { OverviewVehicleStyle, VehicleStatus } from '@riviamigo/types';
import { InfoPopupsOff } from '@riviamigo/ui/primitives';
import { OverviewVehicleStatus } from './OverviewVehicleStatus';

/** One window open, so the preview shows what each style does about it. */
const SAMPLE_STATUS = {
  door_front_left_closed: true, door_front_right_closed: true, door_rear_left_closed: true, door_rear_right_closed: true,
  door_front_left_locked: true, door_front_right_locked: true, door_rear_left_locked: true, door_rear_right_locked: true,
  window_fl_closed: false, window_fr_closed: true, window_rl_closed: true, window_rr_closed: true,
  tire_fl_psi: 48, tire_fr_psi: 48, tire_rl_psi: 48, tire_rr_psi: 48,
} as VehicleStatus;
/** The Overview's own frame on a phone. */
const FRAME = { width: 279, height: 124, outsideRoom: 32 };
/** The packaged pictures sit a little forward in the frame. See `endBadgeMidpointPct`. */
const PICTURE_CENTER = '53%';

/** A still picture of one way to show the doors and tires, drawn with the Overview's own parts. */
export function OverviewVehicleStylePreview({ style }: { style: OverviewVehicleStyle }) {
  const { fallback } = resolveVehicleArtwork(undefined, 'R1S', 'overview');
  return (
    <div aria-hidden="true" inert className="flex h-[188px] items-center justify-center overflow-hidden rounded-lg border border-border bg-bg-surface/70">
      <div className="relative shrink-0 max-[359px]:scale-[0.8]" style={{ width: FRAME.width, height: FRAME.height, left: '-1.5%' }}>
        <AuthenticatedVehicleArtwork
          source={fallback}
          alt=""
          className="absolute top-1/2 max-w-none object-contain object-center"
          style={{ height: FRAME.width, width: FRAME.height, left: PICTURE_CENTER, transform: 'translate(-50%, -50%) rotate(90deg)' }}
        />
        <InfoPopupsOff>
          <OverviewVehicleStatus style={style} status={SAMPLE_STATUS} frame={FRAME} vehicleModel="R1S" targetTirePressurePsi={48} />
        </InfoPopupsOff>
      </div>
    </div>
  );
}
