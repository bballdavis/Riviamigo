const RELEASES = ['pointerup', 'pointercancel', 'mouseup', 'blur'] as const;

/**
 * Keeps a press on a chart from selecting text until it is let go. Safari
 * selects what the pointer passes outside the chart even when the chart itself
 * has `select-none`.
 */
export function holdTextSelection() {
  const prevent = (event: Event) => event.preventDefault();
  const release = () => {
    document.removeEventListener('selectstart', prevent);
    for (const type of RELEASES) window.removeEventListener(type, release, true);
  };
  document.addEventListener('selectstart', prevent);
  for (const type of RELEASES) window.addEventListener(type, release, true);
}
