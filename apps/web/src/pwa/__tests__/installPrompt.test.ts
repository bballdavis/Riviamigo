import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  installInstallPromptCapture,
  isAppleMobileDevice,
  isStandaloneDisplay,
  promptInstall,
  resetInstallPromptForTests,
  useInstallAvailability,
} from '../installPrompt';

function matchMediaStub(matches: (query: string) => boolean) {
  return vi.fn((query: string) => ({
    matches: matches(query),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

describe('install prompt', () => {
  afterEach(() => {
    resetInstallPromptForTests();
    vi.restoreAllMocks();
  });

  it('detects iPhone and iPadOS (desktop UA with touch) but not a Mac', () => {
    expect(isAppleMobileDevice({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', maxTouchPoints: 5 })).toBe(true);
    expect(isAppleMobileDevice({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 5 })).toBe(true);
    expect(isAppleMobileDevice({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 0 })).toBe(false);
    expect(isAppleMobileDevice({ userAgent: 'Mozilla/5.0 (Linux; Android 15)', maxTouchPoints: 5 })).toBe(false);
  });

  it('reports standalone display modes as installed', () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(matchMediaStub((query) => query.includes('standalone')));
    expect(isStandaloneDisplay()).toBe(true);
  });

  it('offers the captured browser prompt and records an accepted install', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(matchMediaStub(() => false));
    installInstallPromptCapture();
    const { result } = renderHook(() => useInstallAvailability());

    const prompt = vi.fn().mockResolvedValue(undefined);
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt,
      userChoice: Promise.resolve({ outcome: 'accepted' as const, platform: 'web' }),
    });
    act(() => {
      window.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(result.current).toBe('prompt');

    let accepted = false;
    await act(async () => {
      accepted = await promptInstall();
    });
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(accepted).toBe(true);
    expect(result.current).toBe('installed');
  });
});
