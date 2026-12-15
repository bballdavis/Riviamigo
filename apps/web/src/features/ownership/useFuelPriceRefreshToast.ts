import { useEffect } from 'react';
import type { OwnershipFuelPrices } from '@riviamigo/types';
import { formatAppDate } from '@riviamigo/ui/lib/dateTime';
import { emitToast } from '../../components/feedback/toast';

const SHOWN_KEY = 'rm-fuel-price-refresh-toast';

/**
 * Tells the user once per browser session when the fuel-price refresh failed.
 * The page never waits on the refresh: it shows the stored prices, and the
 * server retries on its own schedule.
 */
export function useFuelPriceRefreshToast(fuel: OwnershipFuelPrices | undefined) {
  const failed = !!fuel?.refresh_failed && !fuel.refresh_pending;
  const lastUpdatedAt = fuel?.last_updated_at ?? null;

  useEffect(() => {
    if (!failed || typeof window === 'undefined') return;
    // One notice per stored copy, so a failure is not repeated on every visit.
    const marker = lastUpdatedAt ?? 'none';
    if (window.sessionStorage.getItem(SHOWN_KEY) === marker) return;
    window.sessionStorage.setItem(SHOWN_KEY, marker);
    emitToast({
      variant: 'warning',
      title: 'Fuel prices could not be updated',
      message: lastUpdatedAt
        ? `Showing prices last updated ${formatAppDate(lastUpdatedAt)}. Riviamigo will try again later.`
        : 'Gas comparisons use the default price until the update works. Riviamigo will try again later.',
    });
  }, [failed, lastUpdatedAt]);
}
