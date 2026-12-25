import { describe, expect, it } from 'vitest';
import { moveShownPage, orderPages, resolvePageOrder } from '../lib/pageOrder';

const APP_DEFAULT = ['dashboard', 'battery', 'charging', 'trips', 'efficiency', 'health', 'ownership'];
const pages = (keys: string[]) => keys.map((key) => ({ key }));
const keys = (items: Array<{ key: string }>) => items.map((item) => item.key);

describe('sidebar page order', () => {
  it('uses the app default until an order is saved', () => {
    expect(resolvePageOrder(null)).toEqual(APP_DEFAULT);
    expect(keys(orderPages(pages(APP_DEFAULT), null))).toEqual(APP_DEFAULT);
  });

  it('keeps the saved order and adds pages it does not list at the end', () => {
    expect(keys(orderPages(pages(APP_DEFAULT), ['trips', 'dashboard']))).toEqual(
      ['trips', 'dashboard', 'battery', 'charging', 'efficiency', 'health', 'ownership'],
    );
  });

  it('ignores a saved page this version does not have, and does not drop it', () => {
    const saved = ['trips', 'a-later-page', 'dashboard'];
    expect(keys(orderPages(pages(APP_DEFAULT), saved)).slice(0, 3)).toEqual(['trips', 'dashboard', 'battery']);
    expect(resolvePageOrder(saved).slice(0, 3)).toEqual(saved);
  });

  it('moves among the shown pages while hidden ones keep their slot', () => {
    const order = ['dashboard', 'ownership', 'battery', 'trips'];
    const shown = ['dashboard', 'battery', 'trips'];
    expect(moveShownPage(order, shown, 2, 0)).toEqual(['trips', 'ownership', 'dashboard', 'battery']);
    expect(moveShownPage(order, shown, 0, 1)).toEqual(['battery', 'ownership', 'dashboard', 'trips']);
    expect(moveShownPage(order, shown, 0, -1)).toBe(order);
    expect(moveShownPage(order, shown, 2, 3)).toBe(order);
  });
});
