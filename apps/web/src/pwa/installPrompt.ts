import { useSyncExternalStore } from 'react';

/** Chromium's install prompt event (not yet in the DOM lib). */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export type InstallAvailability =
  /** Already running as an installed app. */
  | 'installed'
  /** The browser offered a one-tap install prompt. */
  | 'prompt'
  /** iOS/iPadOS Safari: install manually from the Share menu. */
  | 'ios-manual'
  /** No programmatic prompt; the browser menu may still offer install. */
  | 'browser-menu';

interface InstallState {
  availability: InstallAvailability;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let installedThisSession = false;
const listeners = new Set<() => void>();
let snapshot: InstallState = { availability: 'browser-menu' };

export function isStandaloneDisplay(win: Window = window): boolean {
  const navigatorStandalone = (win.navigator as Navigator & { standalone?: boolean }).standalone === true;
  const media = typeof win.matchMedia === 'function'
    ? ['standalone', 'minimal-ui', 'fullscreen', 'window-controls-overlay'].some(
        (mode) => win.matchMedia(`(display-mode: ${mode})`).matches
      )
    : false;
  return navigatorStandalone || media;
}

/** iPhone, iPod, and iPadOS (which reports a desktop Mac user agent with touch). */
export function isAppleMobileDevice(nav: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> = navigator): boolean {
  if (/iPhone|iPad|iPod/i.test(nav.userAgent)) return true;
  return /Macintosh/i.test(nav.userAgent) && nav.maxTouchPoints > 1;
}

function computeAvailability(): InstallAvailability {
  if (typeof window === 'undefined') return 'browser-menu';
  if (installedThisSession || isStandaloneDisplay()) return 'installed';
  if (deferredPrompt) return 'prompt';
  if (isAppleMobileDevice()) return 'ios-manual';
  return 'browser-menu';
}

function publish() {
  const availability = computeAvailability();
  if (availability !== snapshot.availability) snapshot = { availability };
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useInstallAvailability(): InstallAvailability {
  return useSyncExternalStore(subscribe, () => snapshot.availability, () => 'browser-menu');
}

/** Show the browser's install dialog. Resolves to whether the user installed. */
export async function promptInstall(): Promise<boolean> {
  const event = deferredPrompt;
  if (!event) return false;
  deferredPrompt = null;
  await event.prompt();
  const choice = await event.userChoice;
  if (choice.outcome === 'accepted') installedThisSession = true;
  publish();
  return choice.outcome === 'accepted';
}

/** Capture the install prompt as early as possible; browsers fire it once per load. */
export function installInstallPromptCapture(win: Window = window): void {
  win.addEventListener('beforeinstallprompt', (event) => {
    // Keep the browser's own mini-infobar quiet; Settings offers install instead.
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    publish();
  });
  win.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    installedThisSession = true;
    publish();
  });
  if (typeof win.matchMedia === 'function') {
    win.matchMedia('(display-mode: standalone)').addEventListener?.('change', publish);
  }
  publish();
}

/** Test-only reset of module state. */
export function resetInstallPromptForTests() {
  deferredPrompt = null;
  installedThisSession = false;
  snapshot = { availability: 'browser-menu' };
}
