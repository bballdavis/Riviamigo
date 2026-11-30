import { afterEach, describe, expect, it } from 'vitest';
import { syncThemeColorMeta } from '../themeColor';

describe('theme-color sync', () => {
  afterEach(() => {
    document.head.querySelector('meta[name="theme-color"]')?.remove();
    document.documentElement.style.removeProperty('--rm-bg-surface');
  });

  it('mirrors the active surface token into the theme-color meta tag', () => {
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    meta.content = 'initial';
    document.head.appendChild(meta);

    document.documentElement.style.setProperty('--rm-bg-surface', 'rgb(1, 2, 3)');
    syncThemeColorMeta();
    expect(meta.content).toBe('rgb(1, 2, 3)');
  });

  it('keeps the fallback when the token is not available', () => {
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    meta.content = 'fallback';
    document.head.appendChild(meta);

    syncThemeColorMeta();
    expect(meta.content).toBe('fallback');
  });
});
