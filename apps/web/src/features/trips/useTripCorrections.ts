import { useCorrectTripDriveData } from '@riviamigo/hooks';
import type { Trip, TripDriveDataCorrection } from '@riviamigo/types';

export interface TripCorrections {
  save: (change: TripDriveDataCorrection) => void;
  isPending: boolean;
  isError: boolean;
  dismissError: () => void;
}

/** Saves a corrected driver or trailer. Each control has its own, so a failure shows beside it. */
export function useTripCorrections(trip: Trip, vehicleId: string | null): TripCorrections {
  const correct = useCorrectTripDriveData(vehicleId);
  return {
    save: (change) => correct.mutate({ tripId: trip.id, ...change }),
    isPending: correct.isPending,
    isError: correct.isError,
    dismissError: correct.reset,
  };
}

export const SAVE_FAILED = 'Couldn’t save the change. Try again.';

/** Offered once a value was corrected, to go back to what the vehicle said. */
export const VEHICLE_VALUE = { value: 'vehicle', label: 'Use what the vehicle reported' } as const;
