import { useEffect, useState } from 'react';
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SidebarPageOrderResponse } from '@riviamigo/types';
import { api } from './api';
import { useAuthReady } from './useAuthState';
import { queryKeys } from './queryKeys';

const PATH = '/v1/settings/sidebar-order';

/** Longest the sidebar holds back its pages for an order it has not seen yet. */
const HOLD_LIMIT_MS = 1500;

/** Sessions that already waited in vain. Every page mounts its own sidebar, and each would wait again. */
const gaveUpWaiting = new WeakSet<QueryClient>();

/**
 * The installation-wide sidebar page order. `pageOrder` is null for the app
 * default, which is also what a failed request falls back to. `pending` is true
 * only while nothing is known yet, and never longer than the hold limit.
 */
export function useSidebarPageOrder() {
  const authReady = useAuthReady();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: queryKeys.sidebarPageOrder.current,
    queryFn: (): Promise<SidebarPageOrderResponse> => api.apiFetch('GET', PATH),
    enabled: authReady,
    staleTime: 60 * 1000,
    retry: false,
  });
  const waiting = authReady && query.data === undefined && query.errorUpdateCount === 0;
  const [gaveUp, setGaveUp] = useState(() => gaveUpWaiting.has(queryClient));
  useEffect(() => {
    if (!waiting || gaveUp) return undefined;
    const timer = window.setTimeout(() => {
      gaveUpWaiting.add(queryClient);
      setGaveUp(true);
    }, HOLD_LIMIT_MS);
    return () => window.clearTimeout(timer);
  }, [waiting, gaveUp, queryClient]);

  return {
    pageOrder: query.data?.page_order ?? null,
    loaded: query.data !== undefined,
    isError: query.isError,
    refetch: query.refetch,
    pending: waiting && !gaveUp,
  };
}

/** Admins only: save the order for everyone, or pass null to go back to the app default. */
export function useUpdateSidebarPageOrder() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (pageOrder: string[] | null): Promise<SidebarPageOrderResponse> =>
      pageOrder
        ? api.apiFetch('PUT', PATH, { page_order: pageOrder })
        : api.apiFetch('DELETE', PATH),
    onSuccess: async (response) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.sidebarPageOrder.current });
      queryClient.setQueryData(queryKeys.sidebarPageOrder.current, response);
    },
  });
}
