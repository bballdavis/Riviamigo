import * as React from 'react';
import { useVisitState, visitContext } from '../../pageVisit';
import type { WidgetCtx } from '../../registry';
import { chartBarFilterKey, type ChartBarFilter } from './chartBarFilter';

interface TableState {
  page: number;
  pageSize: number;
  search: string;
}

const INITIAL: TableState = { page: 1, pageSize: 15, search: '' };

/** A table's page, rows per page and search. Every widget that names the same table shares them. */
export function useTableVisitState(ctx: WidgetCtx, table: 'trips' | 'charging') {
  const [state, setState] = useVisitState(ctx.visitId, `${table}-table`, visitContext(ctx), INITIAL);
  const setPage = React.useCallback(
    (page: number) => {
      if (page !== state.page) setState({ ...state, page });
    },
    [setState, state],
  );
  return {
    ...state,
    setPage,
    setPageSize: (pageSize: number) => setState({ ...state, pageSize, page: 1 }),
    setSearch: (search: string) => setState({ ...state, search, page: 1 }),
  };
}

/** Picking, changing or clearing a bar starts at the first page; opening the page does not. */
export function useFirstPageForFilter(
  filter: ChartBarFilter | null | undefined,
  setPage: (page: number) => void,
  visitId: string | undefined,
) {
  const key = chartBarFilterKey(filter);
  const previous = React.useRef({ key, visitId });
  React.useEffect(() => {
    const before = previous.current;
    previous.current = { key, visitId };
    // Another visit has its own page.
    if (before.visitId === visitId && before.key !== key) setPage(1);
  }, [key, setPage, visitId]);
}
