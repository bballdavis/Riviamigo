import * as React from 'react';
import { cn } from '../lib/utils';
import type { NavItem } from './sidebarTypes';

/** Pause before a flyout closes, so the pointer can cross from the icon into it. */
const FLYOUT_CLOSE_DELAY_MS = 200;

interface CollapsedFlyoutItemProps {
  item: NavItem;
  isActive: boolean;
  activeKey: string;
  onNavigate: (href: string) => void;
  itemClassName: string;
}

/**
 * A collapsed-rail nav item that has children. Hover, click, or keyboard focus
 * opens a flyout to the right of the rail listing the parent and its children
 * by name. The flyout is `position: fixed` and rendered next to its trigger (no
 * portal) so the rail's scroll container does not clip it and Tab order flows
 * from the icon into the flyout.
 */
export function CollapsedFlyoutItem({ item, isActive, activeKey, onNavigate, itemClassName }: CollapsedFlyoutItemProps) {
  const [open, setOpen] = React.useState(false);
  const [pinned, setPinned] = React.useState(false);
  const [position, setPosition] = React.useState<{ top: number; left: number } | null>(null);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const flyoutRef = React.useRef<HTMLDivElement>(null);
  const closeTimerRef = React.useRef<number | null>(null);
  const suppressFocusOpenRef = React.useRef(false);
  const flyoutId = React.useId();
  const entries = [item, ...(item.children ?? [])];

  const clearCloseTimer = React.useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const close = React.useCallback(() => {
    clearCloseTimer();
    setOpen(false);
    setPinned(false);
  }, [clearCloseTimer]);

  const openFlyout = React.useCallback(() => {
    clearCloseTimer();
    setOpen(true);
  }, [clearCloseTimer]);

  const closeAndFocusTrigger = React.useCallback(() => {
    close();
    // Returning focus to the icon must not reopen the flyout through onFocus.
    suppressFocusOpenRef.current = true;
    triggerRef.current?.focus();
    suppressFocusOpenRef.current = false;
  }, [close]);

  const scheduleClose = React.useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(close, FLYOUT_CLOSE_DELAY_MS);
  }, [clearCloseTimer, close]);

  React.useEffect(() => clearCloseTimer, [clearCloseTimer]);

  React.useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const triggerRect = trigger.getBoundingClientRect();
      const railRight = trigger.closest('aside')?.getBoundingClientRect().right ?? triggerRect.right;
      const height = flyoutRef.current?.offsetHeight ?? 0;
      const maxTop = Math.max(8, window.innerHeight - height - 8);
      setPosition({ top: Math.min(Math.max(8, triggerRect.top), maxTop), left: railRight + 4 });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open]);

  // Escape closes the flyout wherever focus is, including while only hovering.
  React.useEffect(() => {
    if (!open) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      closeAndFocusTrigger();
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [closeAndFocusTrigger, open]);

  // A flyout opened by click stays until the user dismisses it.
  React.useEffect(() => {
    if (!open || !pinned) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close();
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [close, open, pinned]);

  const focusEntry = (index: number) => {
    const buttons = flyoutRef.current?.querySelectorAll<HTMLButtonElement>('button');
    buttons?.[(index + (buttons?.length ?? 0)) % (buttons?.length || 1)]?.focus();
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (!open) return;
    const buttons = Array.from(flyoutRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      event.preventDefault();
      focusEntry(current + 1);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      event.preventDefault();
      if (current <= 0) triggerRef.current?.focus();
      else focusEntry(current - 1);
    }
  };

  return (
    <div
      ref={rootRef}
      className="flex w-full justify-center"
      onMouseEnter={openFlyout}
      onMouseLeave={() => { if (!pinned) scheduleClose(); }}
      onFocus={() => { if (!suppressFocusOpenRef.current) openFlyout(); }}
      onBlur={(event) => {
        if (!rootRef.current?.contains(event.relatedTarget as Node | null)) close();
      }}
      onKeyDown={handleKeyDown}
    >
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          openFlyout();
          setPinned(true);
        }}
        aria-label={item.label}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? flyoutId : undefined}
        aria-current={isActive ? 'page' : undefined}
        className={itemClassName}
      >
        <span className="h-5 w-5 shrink-0 inline-flex items-center justify-center leading-none">{item.icon}</span>
      </button>

      {open && (
        <div
          ref={flyoutRef}
          id={flyoutId}
          role="group"
          aria-label={`${item.label} pages`}
          data-sidebar-flyout={item.key}
          className="fixed z-50 min-w-48 rounded-xl border border-border bg-bg-surface p-1.5 shadow-xl"
          style={{
            top: position?.top ?? 0,
            left: position?.left ?? 0,
            visibility: position ? 'visible' : 'hidden',
          }}
        >
          {entries.map((entry) => {
            const entryIsCurrent = entry.key === activeKey;
            return (
              <button
                key={entry.key}
                type="button"
                onClick={() => {
                  close();
                  onNavigate(entry.href);
                }}
                aria-current={entryIsCurrent ? 'page' : undefined}
                className={cn(
                  'flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                  entryIsCurrent
                    ? 'bg-accent-muted text-accent'
                    : 'text-fg-secondary hover:bg-bg-elevated hover:text-fg'
                )}
              >
                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center leading-none">{entry.icon}</span>
                <span className="leading-none">{entry.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
