import type { ConnectedRivianVehicle } from '@riviamigo/types';
import { emitToast } from '../../components/feedback/toast';
import { helpUrl } from '../../lib/helpLinks';

/** Long enough to read and to open the guide; the default toast is gone in 7 seconds. */
const TOAST_DURATION_MS = 20_000;

/**
 * Whether Rivian listed the vehicle but would not name the account's role.
 * A keyless Authorized Driver account looks like this, and Riviamigo cannot
 * tell it from an owner's. Rivian naming the role always settles it.
 */
export function rivianRoleWasRefused(vehicle: Pick<ConnectedRivianVehicle, 'access' | 'access_refused'>): boolean {
  return !vehicle.access && vehicle.access_refused === true;
}

/**
 * Right after a vehicle is added: when Rivian refused to name the account's
 * role, point to the guide that explains the Authorized Driver switch in the
 * vehicle editor. Says nothing when Rivian named the role (the completion
 * screen covers a driver account) or answered normally.
 */
export function announceUnnamedRivianRole(vehicle: Pick<ConnectedRivianVehicle, 'access' | 'access_refused'>): void {
  if (!rivianRoleWasRefused(vehicle)) return;
  emitToast({
    title: 'Signed in with an Authorized Driver account?',
    message:
      'Rivian didn’t say which role this account has. If it’s an Authorized Driver account, turn on Authorized Driver when you edit the vehicle in Settings.',
    variant: 'info',
    durationMs: TOAST_DURATION_MS,
    action: { label: 'Read how and why', href: helpUrl('connect.authorized-driver') },
  });
}
