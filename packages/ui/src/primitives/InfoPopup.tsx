import * as React from 'react';
import { ArrowRight, Info } from 'lucide-react';
import { cn } from '../lib/utils';
import { AnchoredSurface, isFocusVisible } from './Tooltip';

/**
 * The one set of rules for info popups. An item (a card, tile, or row) is
 * wrapped in `InfoPopup` and carries an `InfoMark`, the "i" that says a popup
 * exists. The rules follow the input in use, not the device:
 *
 * - Mouse: hovering anywhere on the item opens it at once. A click keeps the
 *   item's own job, and the popup's last line says what that is.
 * - Touch: a completed tap on the "i" opens it, as does a tap anywhere on an
 *   item without a link. The last line is a button that follows the link, and
 *   the popup keeps its taps to itself.
 * - Keyboard: focus on the item's own button or its "i" opens it.
 *
 * Scrolling the item, Escape, and a press outside the item and its popup close
 * it, and only one is open at a time. `InfoTip` is the "i" on its own, for
 * charts, table headers, and settings, where only the icon opens the popup.
 */

type PopupMode = 'mouse' | 'touch' | 'keyboard';

export interface InfoPopupLink {
  /** What selecting the item does, as the end of "Click to …", such as "show Trip History". */
  action: string;
  /** The touch button's label, such as "Open Trip History". */
  openLabel: string;
  onActivate: () => void;
  /** On touch, the item's first tap explains it and a second one follows the link. */
  explainFirst?: boolean | undefined;
}

export interface InfoPopupProps {
  /** Names the popup and its "i": "About {label}". */
  label: string;
  /** Null leaves the item without a popup or an "i". */
  content: React.ReactNode;
  link?: InfoPopupLink | null | undefined;
  side?: 'top' | 'bottom' | undefined;
  align?: 'start' | 'center' | 'end' | undefined;
  /** Classes for the item's wrapper, which is also the hover area. */
  className?: string | undefined;
  surfaceClassName?: string | undefined;
  children: React.ReactNode;
}

interface InfoPopupState {
  active: boolean;
  open: boolean;
  popupId: string;
  label: string;
  hasLink: boolean;
  followLink: (event: React.MouseEvent) => void;
}

const InfoPopupContext = React.createContext<InfoPopupState | null>(null);
const InfoPopupsOffContext = React.createContext(false);

/** Turns off every info popup inside it, "i" included, such as while a dashboard is being arranged. */
export function InfoPopupsOff({ children }: { children: React.ReactNode }) {
  return <InfoPopupsOffContext.Provider value>{children}</InfoPopupsOffContext.Provider>;
}

const TRIGGER = '[data-info-trigger]';
const MARK = '[data-info-mark]';
const CONTROL = 'a[href],button,input,select,textarea,label,[role="button"]';

/** Focusing an item that is off screen scrolls it into view; that scroll must not close its popup. */
const FOCUS_SCROLL_MS = 400;
/** Movement under this is a layout nudge or a bounce, not a scroll. */
const SCROLL_TOLERANCE_PX = 2;

/** Closes the popup that is open now, wherever it is. */
let closeOpenPopup: (() => void) | null = null;

export function InfoPopup({
  label,
  content,
  link,
  side,
  align,
  className,
  surfaceClassName,
  children,
}: InfoPopupProps) {
  const off = React.useContext(InfoPopupsOffContext);
  const active = !off && content != null && content !== false && content !== '';
  const [mode, setMode] = React.useState<PopupMode | null>(null);
  const openMode = active ? mode : null;
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const surfaceRef = React.useRef<HTMLSpanElement | null>(null);
  const lastPointer = React.useRef<string | null>(null);
  const popupId = React.useId();

  const hide = React.useCallback(() => {
    if (closeOpenPopup === hide) closeOpenPopup = null;
    setMode(null);
  }, []);
  const show = (next: PopupMode) => {
    if (closeOpenPopup !== hide) closeOpenPopup?.();
    closeOpenPopup = hide;
    setMode(next);
  };
  React.useEffect(() => () => {
    if (closeOpenPopup === hide) closeOpenPopup = null;
  }, [hide]);

  React.useEffect(() => {
    if (!openMode) return;
    const openedAt = performance.now();
    let start = rootRef.current?.getBoundingClientRect();

    const closeOnOutsidePress = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!rootRef.current?.contains(target) && !surfaceRef.current?.contains(target)) hide();
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') hide();
    };
    const closeOnScroll = () => {
      const now = rootRef.current?.getBoundingClientRect();
      if (!now || !start) return;
      const moved = Math.max(Math.abs(now.top - start.top), Math.abs(now.left - start.left));
      // Something else on the page scrolled, such as the popup's own content.
      if (moved <= SCROLL_TOLERANCE_PX) return;
      if (openMode === 'keyboard' && performance.now() - openedAt < FOCUS_SCROLL_MS) {
        start = now;
        return;
      }
      hide();
    };

    document.addEventListener('pointerdown', closeOnOutsidePress, true);
    document.addEventListener('keydown', closeOnEscape);
    window.addEventListener('scroll', closeOnScroll, true);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePress, true);
      document.removeEventListener('keydown', closeOnEscape);
      window.removeEventListener('scroll', closeOnScroll, true);
    };
  }, [hide, openMode]);

  const modeOf = (event: React.MouseEvent): PopupMode => {
    // A click with no pointer behind it (detail 0) is the keyboard.
    if (event.detail === 0) return 'keyboard';
    const type = (event.nativeEvent as PointerEvent).pointerType || lastPointer.current;
    // A pen taps like a finger; not every one can hover.
    return type === 'touch' || type === 'pen' ? 'touch' : 'mouse';
  };

  const followLink = (event: React.MouseEvent) => {
    if (!link) return;
    const next = modeOf(event);
    if (active && link.explainFirst && next === 'touch' && openMode !== 'touch') {
      show('touch');
      return;
    }
    hide();
    link.onActivate();
  };

  const handleClick = (event: React.MouseEvent) => {
    if (!active) return;
    const target = event.target as Element;
    if (target.closest(MARK)) {
      // The "i" does one thing, even in a header that sorts when it is clicked.
      event.stopPropagation();
    } else {
      if (link) return;
      // Some other control inside the item, such as a link to release notes.
      const control = target.closest(CONTROL);
      if (control && rootRef.current?.contains(control) && !control.matches(TRIGGER)) return;
    }
    show(modeOf(event));
  };

  return (
    <InfoPopupContext.Provider
      value={{ active, open: openMode !== null, popupId, label, hasLink: Boolean(link), followLink }}
    >
      <div
        ref={rootRef}
        className={className}
        data-info-popup={active ? (openMode ? 'open' : 'closed') : undefined}
        onPointerEnter={(event) => {
          // A popup opened by touch keeps its button when a mouse wanders over it.
          if (active && event.pointerType === 'mouse' && openMode !== 'touch') show('mouse');
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === 'mouse' && mode === 'mouse') hide();
        }}
        onPointerDownCapture={(event) => {
          lastPointer.current = event.pointerType;
        }}
        onClick={handleClick}
        onFocus={(event) => {
          // Only focus the user can see, on the item's own button or its "i".
          if (active && event.target.closest(`${TRIGGER},${MARK}`) && isFocusVisible(event.target)) show('keyboard');
        }}
        onBlur={(event) => {
          if (mode === 'keyboard' && !event.currentTarget.contains(event.relatedTarget as Node | null)) hide();
        }}
      >
        {children}
        {openMode ? (
          <AnchoredSurface
            id={popupId}
            surfaceRef={surfaceRef}
            anchorRef={rootRef}
            side={side}
            align={align}
            clearAnchor={openMode === 'touch'}
            // With a button in it, it is more than a description.
            {...(openMode === 'touch' && link ? { role: 'dialog', 'aria-label': label } : { role: 'tooltip' })}
            // On touch the popup keeps its taps; with a mouse, a click meant for the item goes through to it.
            className={cn('w-80 px-3.5 py-3 text-xs', openMode !== 'touch' && 'pointer-events-none', surfaceClassName)}
            onClick={(event) => event.stopPropagation()}
          >
            {content}
            {link ? (
              <PopupLink
                link={link}
                mode={openMode}
                onFollow={() => {
                  hide();
                  link.onActivate();
                }}
              />
            ) : null}
          </AnchoredSurface>
        ) : null}
      </div>
    </InfoPopupContext.Provider>
  );
}

function PopupLink({ link, mode, onFollow }: { link: InfoPopupLink; mode: PopupMode; onFollow: () => void }) {
  if (mode !== 'touch') {
    // Plain text, no arrow: it describes the item, and the popup itself can't be clicked.
    return (
      <span className="mt-2.5 block border-t border-border pt-2 text-[11px] text-fg-tertiary" data-testid="info-popup-link">
        {mode === 'mouse' ? 'Click' : 'Select'} to {link.action}
      </span>
    );
  }
  return (
    // Stays in reach at the bottom edge when a short screen makes the popup scroll.
    <span className="sticky -bottom-3 -mb-3 block bg-bg-surface pb-3 pt-2.5">
      <button
        type="button"
        onClick={onFollow}
        data-testid="info-popup-link"
        className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg border border-accent/30 bg-accent-muted px-3 text-left text-xs font-semibold text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <span>{link.openLabel}</span>
        <ArrowRight aria-hidden className="h-3.5 w-3.5 shrink-0" />
      </button>
    </span>
  );
}

/**
 * The button that spans an item: the link of a linked card, or a whole row or
 * tile. Inside one, use `InfoMark decorative`, since a button can't hold another.
 */
export function InfoPopupTrigger({ children, ...props }: Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'type'>) {
  const popup = usePopup('InfoPopupTrigger');
  return (
    <button
      {...props}
      type="button"
      data-info-trigger=""
      aria-describedby={popup.open ? popup.popupId : undefined}
      onClick={popup.hasLink ? popup.followLink : undefined}
    >
      {children}
    </button>
  );
}

const MARK_ICON = 'h-3.5 w-3.5';

/** The "i". Shown only where there is a popup, so it never promises one that isn't there. */
export function InfoMark({ decorative = false, className }: { decorative?: boolean; className?: string }) {
  const popup = usePopup('InfoMark');
  if (!popup.active) return null;
  if (decorative) {
    return (
      <Info
        aria-hidden="true"
        data-testid="info-mark"
        className={cn(MARK_ICON, 'shrink-0 text-fg-tertiary', className)}
      />
    );
  }
  return (
    <button
      type="button"
      data-info-mark=""
      data-testid="info-mark"
      aria-label={`About ${popup.label}`}
      aria-expanded={popup.open}
      aria-describedby={popup.open ? popup.popupId : undefined}
      // The pseudo-element makes a 44px target for fingers without growing the icon.
      className={cn(
        'relative inline-flex shrink-0 rounded text-fg-tertiary transition-colors before:absolute before:-inset-1 hover:text-fg focus:outline-none focus-visible:ring-1 focus-visible:ring-accent any-pointer-coarse:before:-inset-[15px]',
        className,
      )}
    >
      <Info className={MARK_ICON} aria-hidden="true" />
    </button>
  );
}

function usePopup(name: string) {
  const popup = React.useContext(InfoPopupContext);
  if (!popup) throw new Error(`${name} must be inside an InfoPopup`);
  return popup;
}

type InfoTipSize = 'inline' | 'title' | 'control';

export interface InfoTipProps extends Pick<InfoPopupProps, 'content' | 'side' | 'align' | 'surfaceClassName'> {
  /** The icon's accessible name, such as "How to read Efficiency Trend". */
  label: string;
  /**
   * `inline` sits in a line of small text, `title` follows a label or section
   * title, and `control` is as large as the buttons beside it.
   */
  size?: InfoTipSize;
}

/**
 * An "i" that is the whole item: only the icon opens the popup. For charts,
 * table headers, settings, and section titles, where hovering the thing itself
 * already does something else or covers too much.
 */
export function InfoTip({ label, size = 'control', ...popup }: InfoTipProps) {
  return (
    <InfoPopup {...popup} label={label} className="inline-flex shrink-0">
      <InfoTipButton label={label} size={size} />
    </InfoPopup>
  );
}

const TIP_SIZE: Record<InfoTipSize, string> = {
  inline: 'relative rounded before:absolute before:-inset-1 any-pointer-coarse:before:-inset-[15px]',
  title: '-m-2 min-h-11 min-w-11 rounded-md sm:min-h-8 sm:min-w-8',
  control: 'h-9 w-9 rounded-lg',
};

function InfoTipButton({ label, size }: { label: string; size: InfoTipSize }) {
  const popup = usePopup('InfoTip');
  if (!popup.active) return null;
  return (
    <button
      type="button"
      data-info-mark=""
      data-testid="info-mark"
      aria-label={label}
      aria-expanded={popup.open}
      aria-describedby={popup.open ? popup.popupId : undefined}
      className={cn(
        'inline-flex shrink-0 items-center justify-center text-fg-tertiary transition-colors hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent',
        TIP_SIZE[size],
      )}
    >
      <Info className={size === 'inline' ? MARK_ICON : 'h-4 w-4'} aria-hidden="true" />
    </button>
  );
}
