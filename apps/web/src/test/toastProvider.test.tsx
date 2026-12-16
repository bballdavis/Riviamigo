import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../components/feedback/ToastProvider';
import { emitToast } from '../components/feedback/toast';

describe('ToastProvider', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows a toast for 7 seconds by default', () => {
    render(<ToastProvider>{null}</ToastProvider>);
    act(() => emitToast({ title: 'Saved', message: 'Settings saved.', variant: 'success' }));

    expect(screen.getByText('Settings saved.')).toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(6999));
    expect(screen.getByText('Settings saved.')).toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(1));
    expect(screen.queryByText('Settings saved.')).not.toBeInTheDocument();
  });

  it('shows an action as a link that opens in a new tab, and honours a longer duration', () => {
    render(<ToastProvider>{null}</ToastProvider>);
    act(() =>
      emitToast({
        title: 'Signed in with an Authorized Driver account?',
        message: 'Rivian didn’t say which role this account has.',
        variant: 'info',
        durationMs: 20_000,
        action: { label: 'Read how and why', href: 'https://riviamigo.com/docs/guide/#section' },
      }),
    );

    const link = screen.getByRole('link', { name: 'Read how and why' });
    expect(link).toHaveAttribute('href', 'https://riviamigo.com/docs/guide/#section');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));

    act(() => void vi.advanceTimersByTime(19_999));
    expect(screen.getByRole('link', { name: 'Read how and why' })).toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(1));
    expect(screen.queryByRole('link', { name: 'Read how and why' })).not.toBeInTheDocument();
  });

  it('shows no link when a toast has no action', () => {
    render(<ToastProvider>{null}</ToastProvider>);
    act(() => emitToast({ title: 'Oops', message: 'Something failed.', variant: 'error' }));
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});
