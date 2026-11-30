/**
 * Keeps `<meta name="theme-color">` matched to the active theme's surface
 * token, so the installed app's status bar and the browser toolbar blend with
 * the mobile header in every palette and light/dark mode.
 */
const SURFACE_TOKEN = '--rm-bg-surface';

export function resolveThemeColor(root: HTMLElement = document.documentElement): string | null {
  const value = getComputedStyle(root).getPropertyValue(SURFACE_TOKEN).trim();
  return value.length > 0 ? value : null;
}

export function syncThemeColorMeta(doc: Document = document): void {
  const meta = doc.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) return;
  const color = resolveThemeColor(doc.documentElement);
  if (color && meta.content !== color) meta.content = color;
}

/** Re-sync whenever the theme runtime changes the root's class, style, or palette. */
export function installThemeColorSync(doc: Document = document): () => void {
  if (typeof MutationObserver === 'undefined') return () => undefined;
  let frame: number | null = null;
  const schedule = () => {
    if (frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      syncThemeColorMeta(doc);
    });
  };
  const observer = new MutationObserver(schedule);
  observer.observe(doc.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-rm-palette', 'data-rm-theme-id', 'data-rm-theme-revision'] });
  // Theme stylesheets can also be swapped in <head>.
  observer.observe(doc.head, { childList: true });
  syncThemeColorMeta(doc);
  return () => {
    observer.disconnect();
    if (frame !== null) cancelAnimationFrame(frame);
  };
}
