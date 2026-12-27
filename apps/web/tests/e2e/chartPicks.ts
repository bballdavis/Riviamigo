import type { Request } from '@playwright/test';

/** The chart picks a mocked account holds, saved and read back like the API's. */
export function chartPickStore() {
  const picks: Record<string, { authored: string; value: string }> = {};
  return {
    picks,
    save(request: Request) {
      const { key, authored, value } = request.postDataJSON() as { key: string; authored: string; value: string };
      picks[key] = { authored, value };
      return { chart_picks: picks };
    },
  };
}
