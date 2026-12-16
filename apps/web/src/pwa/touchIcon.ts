/**
 * Draws the iOS home-screen icon from the active theme's favicon.
 *
 * Safari fetches `<link rel="apple-touch-icon">` outside the signed-in page, so
 * an identity-aware proxy answers it with a sign-in redirect and iOS falls back
 * to a plain letter tile. It also accepts only PNG, never the favicon's SVG.
 * Drawing the icon in the page and handing Safari an inline `data:` PNG fixes
 * both: nothing is fetched, and the icon is the one the active theme shows in
 * the browser tab. The static PNG named in `index.html` stays as the fallback
 * for the moment before the first draw and for any draw that fails.
 *
 * Transparent pixels would turn black on the home screen, so they are filled
 * behind the artwork: with the tile's own edge color when the favicon is a
 * rounded tile (so its edge ends flush, as in the tab), otherwise with the
 * theme's surface color.
 *
 * iOS reads the icon once, when the app is added to the home screen, so a theme
 * change later does not repaint an icon already on the home screen.
 */
import { rgbToHex } from '@riviamigo/ui/lib/color';
import { resolveThemeColor } from './themeColor';

/** iPhone home-screen icon size in pixels; iOS scales it for other devices. */
export const TOUCH_ICON_SIZE = 180;

const TOUCH_ICON_SELECTOR = 'link[data-rm-touch-icon]';
const FAVICON_SELECTOR = 'link[data-rm-favicon]';
/** Remembers the markup's static href so a failed draw can put it back. */
const STATIC_HREF_ATTRIBUTE = 'data-rm-static-href';
/** Where, as a fraction of the icon, to read a tile's own color: inside its edge, level with its middle. */
const TILE_COLOR_INSET = 0.08;

export interface IconRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Scales an image to fill a square completely, centered. The built-in favicons
 * are self-contained rounded tiles with transparent corners, which iOS masks
 * away, so filling the square reproduces the favicon as it looks in the tab.
 * An image with no intrinsic size (an SVG with only a viewBox, in some
 * browsers) is treated as square.
 */
export function coverRect(imageWidth: number, imageHeight: number, size: number = TOUCH_ICON_SIZE): IconRect {
  const width = imageWidth > 0 ? imageWidth : size;
  const height = imageHeight > 0 ? imageHeight : size;
  const scale = Math.max(size / width, size / height);
  const drawnWidth = width * scale;
  const drawnHeight = height * scale;
  return { x: (size - drawnWidth) / 2, y: (size - drawnHeight) / 2, width: drawnWidth, height: drawnHeight };
}

export interface IconSurface {
  width: number;
  height: number;
  fillStyle: string;
  globalCompositeOperation: string;
  getImageData(x: number, y: number, width: number, height: number): { data: ArrayLike<number> };
  fillRect(x: number, y: number, width: number, height: number): void;
  drawImage(image: unknown, x: number, y: number, width: number, height: number): void;
}

export interface IconCanvas {
  width: number;
  height: number;
  getContext(kind: '2d'): IconSurface | null;
  toDataURL(type: 'image/png'): string;
}

export interface LoadedIcon {
  image: unknown;
  width: number;
  height: number;
}

export interface TouchIconDeps {
  loadImage(source: string): Promise<LoadedIcon>;
  createCanvas(size: number): IconCanvas;
}

const browserDeps: TouchIconDeps = {
  loadImage: (source) =>
    new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve({ image, width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = () => reject(new Error('touch icon source failed to load'));
      image.src = source;
    }),
  createCanvas: (size) => {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    return canvas as unknown as IconCanvas;
  },
};

/** The opaque color just inside the artwork's left edge, or null when the artwork is not a tile. */
function tileColor(context: IconSurface): string | null {
  try {
    const { data } = context.getImageData(Math.round(TOUCH_ICON_SIZE * TILE_COLOR_INSET), Math.round(TOUCH_ICON_SIZE / 2), 1, 1);
    return data[3] === 255 ? rgbToHex({ r: data[0]!, g: data[1]!, b: data[2]! }) : null;
  } catch {
    return null;
  }
}

/**
 * Draws `source` and returns it as a PNG data URL, with any transparent pixels
 * filled behind it (see the file comment). Returns null when it cannot be
 * drawn: the image will not load, the browser has no canvas, or it refuses to
 * export one (a tainted canvas throws).
 */
export async function renderTouchIcon(
  source: string,
  background: string,
  deps: TouchIconDeps = browserDeps,
): Promise<string | null> {
  try {
    const loaded = await deps.loadImage(source);
    const canvas = deps.createCanvas(TOUCH_ICON_SIZE);
    const context = canvas.getContext('2d');
    if (!context) return null;
    const rect = coverRect(loaded.width, loaded.height);
    context.drawImage(loaded.image, rect.x, rect.y, rect.width, rect.height);
    context.globalCompositeOperation = 'destination-over';
    context.fillStyle = tileColor(context) ?? background;
    context.fillRect(0, 0, TOUCH_ICON_SIZE, TOUCH_ICON_SIZE);
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

export type TouchIconRenderer = (source: string, background: string) => Promise<string | null>;

/** What the icon was last drawn from, so an unchanged theme is not redrawn. */
const appliedKeys = new WeakMap<HTMLLinkElement, string>();

/**
 * Points the touch-icon link at an icon drawn from the favicon the theme
 * runtime currently shows. Does nothing until the markup has both links and the
 * theme has a surface color. A draw that fails restores the static icon, and a
 * draw superseded by a newer theme is discarded.
 */
export async function syncTouchIcon(
  doc: Document = document,
  render: TouchIconRenderer = renderTouchIcon,
): Promise<void> {
  const link = doc.querySelector<HTMLLinkElement>(TOUCH_ICON_SELECTOR);
  const favicon = doc.querySelector<HTMLLinkElement>(FAVICON_SELECTOR);
  const background = resolveThemeColor(doc.documentElement);
  if (!link || !favicon || !background) return;

  const source = favicon.href;
  if (!source) return;
  const key = `${source}|${background}`;
  if (appliedKeys.get(link) === key) return;
  appliedKeys.set(link, key);

  if (!link.hasAttribute(STATIC_HREF_ATTRIBUTE)) {
    link.setAttribute(STATIC_HREF_ATTRIBUTE, link.getAttribute('href') ?? '');
  }
  const drawn = await render(source, background);
  if (appliedKeys.get(link) !== key) return;
  if (drawn) {
    link.href = drawn;
  } else {
    link.setAttribute('href', link.getAttribute(STATIC_HREF_ATTRIBUTE) ?? '');
  }
}

/**
 * Redraws the icon whenever the theme runtime changes the favicon, the surface
 * color, or the palette. Returns a function that stops watching.
 */
export function installTouchIconSync(
  doc: Document = document,
  render: TouchIconRenderer = renderTouchIcon,
): () => void {
  if (typeof MutationObserver === 'undefined') return () => undefined;
  let frame: number | null = null;
  const schedule = () => {
    if (frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      void syncTouchIcon(doc, render);
    });
  };
  const observer = new MutationObserver(schedule);
  observer.observe(doc.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'style', 'data-rm-palette', 'data-rm-theme-id', 'data-rm-theme-revision'],
  });
  // The theme runtime swaps the favicon's href; theme stylesheets can be swapped in <head>.
  observer.observe(doc.head, { childList: true, subtree: true, attributes: true, attributeFilter: ['href'] });
  void syncTouchIcon(doc, render);
  return () => {
    observer.disconnect();
    if (frame !== null) cancelAnimationFrame(frame);
  };
}
