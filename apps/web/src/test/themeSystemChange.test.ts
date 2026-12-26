import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { useDocumentTheme } from '@riviamigo/ui/hooks';
import { applyThemePreferences, resetThemePreferences } from '@riviamigo/ui/lib/theme';

const originalMatchMedia = window.matchMedia;

/** Like a browser: a query knows a change at once, and reports it a frame later only if it was there before the change. */
function installSystemTheme() {
  let dark = true;
  const queries = new Set<{ reported: boolean; listeners: Set<() => void> }>();
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (media: string) => {
      const query = { reported: dark, listeners: new Set<() => void>() };
      queries.add(query);
      return {
        media,
        get matches() { return dark; },
        addEventListener: (_: string, listener: () => void) => query.listeners.add(listener),
        removeEventListener: (_: string, listener: () => void) => query.listeners.delete(listener),
      };
    },
  });
  return {
    change: (next: boolean) => { dark = next; },
    report: () => {
      for (const query of queries) {
        if (query.reported === dark) continue;
        query.reported = dark;
        [...query.listeners].forEach((listener) => listener());
      }
    },
  };
}

afterEach(() => {
  Object.defineProperty(window, 'matchMedia', { writable: true, value: originalMatchMedia });
  resetThemePreferences();
});

it('follows a system change that lands while part of the page is still appearing', () => {
  const system = installSystemTheme();
  applyThemePreferences({ mode: 'system', palette: 'classic' });
  expect(document.documentElement).toHaveClass('dark');

  system.change(false);
  const part = renderHook(() => useDocumentTheme());
  act(() => system.report());
  expect(document.documentElement).toHaveClass('light');

  system.change(true);
  act(() => system.report());
  expect(document.documentElement).toHaveClass('dark');
  part.unmount();
});
