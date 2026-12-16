import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TOUCH_ICON_SIZE,
  coverRect,
  installTouchIconSync,
  renderTouchIcon,
  syncTouchIcon,
  type IconCanvas,
  type IconSurface,
  type TouchIconDeps,
} from '../touchIcon';

const STATIC_HREF = '/pwa/apple-touch-icon-180x180.png';
const DRAWN = 'data:image/png;base64,DRAWN';

function addLinks(faviconHref = '/favicon.svg') {
  const touch = document.createElement('link');
  touch.rel = 'apple-touch-icon';
  touch.setAttribute('href', STATIC_HREF);
  touch.setAttribute('data-rm-touch-icon', '');
  const favicon = document.createElement('link');
  favicon.rel = 'icon';
  favicon.setAttribute('href', faviconHref);
  favicon.setAttribute('data-rm-favicon', '');
  document.head.append(touch, favicon);
  return { touch, favicon };
}

type Pixel = [number, number, number, number];

function fakeDeps(
  overrides: { context?: IconSurface | null; toDataURL?: () => string; load?: TouchIconDeps['loadImage']; pixel?: Pixel | 'throw' } = {},
) {
  const calls: string[] = [];
  const pixel = overrides.pixel ?? [18, 59, 67, 255];
  const context: IconSurface = {
    width: TOUCH_ICON_SIZE,
    height: TOUCH_ICON_SIZE,
    fillStyle: '',
    globalCompositeOperation: 'source-over',
    getImageData: vi.fn(() => {
      if (pixel === 'throw') throw new DOMException('tainted', 'SecurityError');
      return { data: pixel };
    }),
    fillRect: vi.fn(() => calls.push('fill')),
    drawImage: vi.fn(() => calls.push('draw')),
  };
  const canvas: IconCanvas = {
    width: 0,
    height: 0,
    getContext: () => (overrides.context === undefined ? context : overrides.context),
    toDataURL: overrides.toDataURL ?? (() => DRAWN),
  };
  const deps: TouchIconDeps = {
    loadImage: overrides.load ?? (async () => ({ image: 'image', width: 215, height: 204 })),
    createCanvas: () => canvas,
  };
  return { deps, context, calls };
}

describe('coverRect', () => {
  it('fills the square exactly for a square image', () => {
    expect(coverRect(64, 64)).toEqual({ x: 0, y: 0, width: 180, height: 180 });
  });

  it('crops the longer side of a wide image evenly', () => {
    const rect = coverRect(215, 204);
    expect(rect.height).toBeCloseTo(180);
    expect(rect.width).toBeCloseTo((215 / 204) * 180);
    expect(rect.x).toBeCloseTo((180 - rect.width) / 2);
    expect(rect.y).toBeCloseTo(0);
  });

  it('crops the longer side of a tall image evenly', () => {
    const rect = coverRect(100, 200);
    expect(rect.width).toBeCloseTo(180);
    expect(rect.height).toBeCloseTo(360);
    expect(rect.y).toBeCloseTo(-90);
  });

  it('treats an image with no intrinsic size as square', () => {
    expect(coverRect(0, 0)).toEqual({ x: 0, y: 0, width: 180, height: 180 });
  });
});

describe('renderTouchIcon', () => {
  it('draws the favicon, then fills only what is transparent behind it, and returns the PNG', async () => {
    const { deps, context, calls } = fakeDeps();
    await expect(renderTouchIcon('/favicon.svg', '#12121A', deps)).resolves.toBe(DRAWN);
    expect(calls).toEqual(['draw', 'fill']);
    const rect = coverRect(215, 204);
    expect(context.drawImage).toHaveBeenCalledWith('image', rect.x, rect.y, rect.width, rect.height);
    expect(context.globalCompositeOperation).toBe('destination-over');
    expect(context.fillRect).toHaveBeenCalledWith(0, 0, 180, 180);
  });

  it("backs a rounded tile with the tile's own edge color so its edge ends flush", async () => {
    const { deps, context } = fakeDeps({ pixel: [18, 59, 67, 255] });
    await renderTouchIcon('/rad-favicon.svg', '#FFFFFF', deps);
    expect(context.fillStyle.toLowerCase()).toBe('#123b43');
    expect(context.getImageData).toHaveBeenCalledWith(14, 90, 1, 1);
  });

  it('backs artwork that is not a tile with the theme surface color', async () => {
    const { deps, context } = fakeDeps({ pixel: [0, 0, 0, 0] });
    await renderTouchIcon('/logo.svg', '#FFFFFF', deps);
    expect(context.fillStyle).toBe('#FFFFFF');
  });

  it('falls back to the theme surface color when the canvas cannot be read', async () => {
    const { deps, context } = fakeDeps({ pixel: 'throw' });
    await expect(renderTouchIcon('/favicon.svg', '#12121A', deps)).resolves.toBe(DRAWN);
    expect(context.fillStyle).toBe('#12121A');
  });

  it('returns null when the browser has no canvas', async () => {
    const { deps } = fakeDeps({ context: null });
    await expect(renderTouchIcon('/favicon.svg', '#000', deps)).resolves.toBeNull();
  });

  it('returns null when the favicon cannot be loaded', async () => {
    const { deps } = fakeDeps({ load: () => Promise.reject(new Error('404')) });
    await expect(renderTouchIcon('/favicon.svg', '#000', deps)).resolves.toBeNull();
  });

  it('returns null when the browser refuses to export a tainted canvas', async () => {
    const { deps } = fakeDeps({
      toDataURL: () => {
        throw new DOMException('tainted', 'SecurityError');
      },
    });
    await expect(renderTouchIcon('/favicon.svg', '#000', deps)).resolves.toBeNull();
  });
});

describe('syncTouchIcon', () => {
  beforeEach(() => {
    document.documentElement.style.setProperty('--rm-bg-surface', '#12121A');
  });

  afterEach(() => {
    document.head.querySelectorAll('link[data-rm-touch-icon], link[data-rm-favicon]').forEach((node) => node.remove());
    document.documentElement.style.removeProperty('--rm-bg-surface');
  });

  it('replaces the static icon with one drawn from the favicon over the surface color', async () => {
    const { touch } = addLinks('/rad-favicon.svg');
    const render = vi.fn(async () => DRAWN);
    await syncTouchIcon(document, render);
    expect(render).toHaveBeenCalledWith(expect.stringContaining('/rad-favicon.svg'), '#12121A');
    expect(touch.getAttribute('href')).toBe(DRAWN);
  });

  it('does not draw again while the favicon and surface color are unchanged', async () => {
    addLinks();
    const render = vi.fn(async () => DRAWN);
    await syncTouchIcon(document, render);
    await syncTouchIcon(document, render);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it('draws again when the theme changes the favicon or the surface color', async () => {
    const { favicon } = addLinks('/favicon.svg');
    const render = vi.fn(async () => DRAWN);
    await syncTouchIcon(document, render);
    favicon.setAttribute('href', '/rad-favicon.svg');
    await syncTouchIcon(document, render);
    document.documentElement.style.setProperty('--rm-bg-surface', '#FFFFFF');
    await syncTouchIcon(document, render);
    expect(render).toHaveBeenCalledTimes(3);
    expect(render).toHaveBeenLastCalledWith(expect.stringContaining('/rad-favicon.svg'), '#FFFFFF');
  });

  it('puts the static icon back when a later draw fails', async () => {
    const { touch, favicon } = addLinks();
    await syncTouchIcon(document, async () => DRAWN);
    expect(touch.getAttribute('href')).toBe(DRAWN);
    favicon.setAttribute('href', '/rad-favicon.svg');
    await syncTouchIcon(document, async () => null);
    expect(touch.getAttribute('href')).toBe(STATIC_HREF);
  });

  it('keeps the static icon when the first draw fails', async () => {
    const { touch } = addLinks();
    await syncTouchIcon(document, async () => null);
    expect(touch.getAttribute('href')).toBe(STATIC_HREF);
  });

  it('discards a draw that a newer theme has superseded', async () => {
    const { touch, favicon } = addLinks('/favicon.svg');
    let finishFirst: (value: string) => void = () => undefined;
    const first = new Promise<string>((resolve) => {
      finishFirst = resolve;
    });
    const slow = syncTouchIcon(document, () => first);
    favicon.setAttribute('href', '/rad-favicon.svg');
    await syncTouchIcon(document, async () => 'data:image/png;base64,NEWER');
    finishFirst('data:image/png;base64,OLDER');
    await slow;
    expect(touch.getAttribute('href')).toBe('data:image/png;base64,NEWER');
  });

  it('waits until the theme has a surface color', async () => {
    document.documentElement.style.removeProperty('--rm-bg-surface');
    const { touch } = addLinks();
    const render = vi.fn(async () => DRAWN);
    await syncTouchIcon(document, render);
    expect(render).not.toHaveBeenCalled();
    expect(touch.getAttribute('href')).toBe(STATIC_HREF);
  });

  it('does nothing when the page has no touch-icon link', async () => {
    const render = vi.fn(async () => DRAWN);
    await syncTouchIcon(document, render);
    expect(render).not.toHaveBeenCalled();
  });
});

describe('installTouchIconSync', () => {
  afterEach(() => {
    document.head.querySelectorAll('link[data-rm-touch-icon], link[data-rm-favicon]').forEach((node) => node.remove());
    document.documentElement.style.removeProperty('--rm-bg-surface');
  });

  it('draws at install and again when the theme runtime changes the favicon', async () => {
    document.documentElement.style.setProperty('--rm-bg-surface', '#12121A');
    const { touch, favicon } = addLinks('/favicon.svg');
    const render = vi.fn(async (source: string) => `data:image/png;base64,${source.includes('rad') ? 'RAD' : 'CLASSIC'}`);
    const stop = installTouchIconSync(document, render);
    try {
      await vi.waitFor(() => expect(touch.getAttribute('href')).toBe('data:image/png;base64,CLASSIC'));
      favicon.setAttribute('href', '/rad-favicon.svg');
      await vi.waitFor(() => expect(touch.getAttribute('href')).toBe('data:image/png;base64,RAD'));
    } finally {
      stop();
    }
  });

  it('stops redrawing once uninstalled', async () => {
    document.documentElement.style.setProperty('--rm-bg-surface', '#12121A');
    const { favicon } = addLinks('/favicon.svg');
    const render = vi.fn(async () => DRAWN);
    const stop = installTouchIconSync(document, render);
    await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(1));
    stop();
    favicon.setAttribute('href', '/rad-favicon.svg');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(render).toHaveBeenCalledTimes(1);
  });
});

describe('index.html', () => {
  it('marks the touch-icon link and the favicon link the sync reads', () => {
    const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const touch = doc.querySelector('link[rel="apple-touch-icon"]');
    expect(touch?.hasAttribute('data-rm-touch-icon')).toBe(true);
    // The static PNG is the fallback until the first draw and when a draw fails.
    expect(touch?.getAttribute('href')).toBe(STATIC_HREF);
    expect(doc.querySelector('link[rel="icon"][data-rm-favicon]')).not.toBeNull();
  });
});
