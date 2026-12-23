import type { ListSort } from '@riviamigo/types';

/** Query parameters shared by the paged list endpoints: the page, the search text and the sort. */
export function pagedListParams(page: number, perPage: number, search: string, sort?: ListSort) {
  const trimmedSearch = search.trim();
  return {
    page,
    per_page: perPage,
    limit: perPage,
    offset: (page - 1) * perPage,
    ...(trimmedSearch ? { search: trimmedSearch } : {}),
    ...(sort ? { sort_by: sort.by, sort_dir: sort.direction } : {}),
  };
}
