import React from 'react';
import type { TripRow } from '@riviamigo/ui/tables';
import { pickRouteColorSlot } from '@riviamigo/ui/lib/routeColors';

type Listener = () => void;

const _state = {
  selectedIds: [] as string[],
  /** Map route color slot for each selected trip, fixed from selection until deselection. */
  colorSlots: {} as Record<string, number>,
  tripRegistry: {} as Record<string, TripRow>,
  /** When each known trip started. The map knows trips the table has not loaded. */
  tripStarts: {} as Record<string, string>,
  contextKey: '',
};

const _listeners = new Set<Listener>();

function _notify() {
  for (const fn of _listeners) fn();
}

/** Resets selection when the vehicle/date context changes, or forcibly when requested. */
export function resetTripSelection(contextKey: string, options?: { force?: boolean }) {
  if (!options?.force && _state.contextKey === contextKey) return;
  _state.contextKey = contextKey;
  _state.selectedIds = [];
  _state.colorSlots = {};
  _state.tripRegistry = {};
  _state.tripStarts = {};
  _notify();
}

export function toggleTripSelection(id: string) {
  if (_state.selectedIds.includes(id)) {
    _state.selectedIds = _state.selectedIds.filter((x) => x !== id);
    _state.colorSlots = Object.fromEntries(
      Object.entries(_state.colorSlots).filter(([key]) => key !== id),
    );
  } else {
    _state.colorSlots = {
      ..._state.colorSlots,
      [id]: pickRouteColorSlot(Object.values(_state.colorSlots)),
    };
    _state.selectedIds = [..._state.selectedIds, id];
  }
  _notify();
}

export function clearTripSelection() {
  if (_state.selectedIds.length === 0) return;
  _state.selectedIds = [];
  _state.colorSlots = {};
  _notify();
}

/** Adds trips to the registry so stats can be computed from selected trip data. */
export function registerTripsInStore(trips: TripRow[]) {
  for (const trip of trips) {
    _state.tripRegistry[trip.id] = trip;
    _state.tripStarts[trip.id] = trip.started_at;
  }
}

/** Adds the start times of trips drawn on the map, so charts can place a selected one. */
export function registerTripStarts(trips: ReadonlyArray<{ id: string; started_at: string }>) {
  for (const trip of trips) _state.tripStarts[trip.id] = trip.started_at;
}

export function useTripSelection() {
  const [, rerender] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    _listeners.add(rerender);
    return () => {
      _listeners.delete(rerender);
    };
  }, []);
  return {
    selectedIds: _state.selectedIds,
    colorSlots: _state.colorSlots,
    tripRegistry: _state.tripRegistry,
    tripStarts: _state.tripStarts,
  };
}

/** Current selection and route color slots, for code that is not a React component. */
export function getTripSelectionSnapshot() {
  return { selectedIds: _state.selectedIds, colorSlots: _state.colorSlots };
}
