import * as React from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../lib/utils';

export interface TooltipProps {
  content: React.ReactNode;
  children: React.ReactNode;
  side?: 'top' | 'bottom';
  align?: 'start' | 'center' | 'end';
  className?: string;
  /**
   * Classes for the element around `children`. It sizes to its content by
   * default. When the child must fill the space instead, such as a card that
   * is a size container and so has no content width of its own, pass
   * `grid w-full min-w-0` here and `w-full min-w-0` as `className`.
   */
  triggerClassName?: string;
  contentClassName?: string;
}

export function isFocusVisible(element: Element) {
  try {
    return element.matches(':focus-visible');
  } catch {
    // Browsers without :focus-visible keep the tooltip available to keyboards.
    return true;
  }
}

/** Room kept between the surface and its anchor, and between it and the window's edges. */
const SURFACE_GAP = 8;
const VIEWPORT_PADDING = 8;
/** Less room than this shows too little to read, so covering the anchor is better. */
const MIN_SURFACE_HEIGHT = 160;

export interface AnchoredSurfaceProps
  extends Pick<React.HTMLAttributes<HTMLSpanElement>, 'id' | 'role' | 'aria-label' | 'tabIndex' | 'onClick' | 'className'> {
  anchorRef: React.RefObject<HTMLElement | null>;
  surfaceRef?: React.RefObject<HTMLSpanElement | null>;
  side?: 'top' | 'bottom' | undefined;
  align?: 'start' | 'center' | 'end' | undefined;
  /**
   * Never cover the anchor: with too little room on either side, the surface
   * takes the larger one and scrolls. For a surface that takes taps, beside an
   * anchor that can still be tapped.
   */
  clearAnchor?: boolean | undefined;
  /** Move the focus to the surface once it is placed, for one with controls in it. */
  takeFocus?: boolean | undefined;
  children: React.ReactNode;
}

/**
 * The floating panel under every tooltip and info popup: rendered at the end
 * of the page, placed beside its anchor, flipped when there is no room, and
 * kept inside the window. What opens and closes it is up to the caller.
 */
export function AnchoredSurface({
  anchorRef,
  surfaceRef,
  side = 'top',
  align = 'center',
  clearAnchor = false,
  takeFocus = false,
  className,
  children,
  ...props
}: AnchoredSurfaceProps) {
  const ownRef = React.useRef<HTMLSpanElement | null>(null);
  const contentRef = surfaceRef ?? ownRef;
  const [position, setPosition] = React.useState<{ top: number; left: number; maxHeight?: number } | null>(null);

  React.useLayoutEffect(() => {
    const updatePosition = () => {
      const anchor = anchorRef.current;
      const content = contentRef.current;
      if (!anchor || !content) return;

      const anchorRect = anchor.getBoundingClientRect();
      const contentRect = content.getBoundingClientRect();
      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;

      const roomAbove = anchorRect.top - SURFACE_GAP - VIEWPORT_PADDING;
      const roomBelow = viewportHeight - anchorRect.bottom - SURFACE_GAP - VIEWPORT_PADDING;
      const fullHeight = content.scrollHeight + content.offsetHeight - content.clientHeight;
      const room = Math.max(roomAbove, roomBelow);
      const maxHeight = clearAnchor && fullHeight > room && room >= MIN_SURFACE_HEIGHT ? room : undefined;
      const height = maxHeight ?? (clearAnchor ? Math.min(fullHeight, viewportHeight - 2 * VIEWPORT_PADDING) : contentRect.height);

      const above = anchorRect.top - height - SURFACE_GAP;
      const below = anchorRect.bottom + SURFACE_GAP;
      let top = side === 'top' ? above : below;
      if (top < VIEWPORT_PADDING || top + height > viewportHeight - VIEWPORT_PADDING) {
        top = side === 'top' ? below : above;
      }
      top = Math.min(
        Math.max(top, VIEWPORT_PADDING),
        Math.max(VIEWPORT_PADDING, viewportHeight - VIEWPORT_PADDING - height),
      );

      let left = anchorRect.left;
      if (align === 'center') {
        left = anchorRect.left + (anchorRect.width / 2) - (contentRect.width / 2);
      } else if (align === 'end') {
        left = anchorRect.right - contentRect.width;
      }
      left = Math.min(
        Math.max(left, VIEWPORT_PADDING),
        Math.max(VIEWPORT_PADDING, viewportWidth - VIEWPORT_PADDING - contentRect.width),
      );

      setPosition((current) => (
        current?.top === top && current.left === left && current.maxHeight === maxHeight
          ? current
          : { top, left, ...(maxHeight === undefined ? {} : { maxHeight }) }
      ));
    };

    updatePosition();

    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [align, anchorRef, children, clearAnchor, contentRef, side]);

  // Until it is placed it is hidden, and can't take the focus.
  const placed = position !== null;
  React.useEffect(() => {
    if (placed && takeFocus) contentRef.current?.focus({ preventScroll: true });
  }, [contentRef, placed, takeFocus]);

  if (typeof document === 'undefined') return null;
  return createPortal(
    <span
      {...props}
      ref={contentRef}
      className={cn(
        'fixed z-50 max-h-[calc(100vh-1rem)] max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg border border-border bg-bg-surface normal-case tracking-normal text-fg shadow-lg',
        className,
      )}
      style={{ maxHeight: position?.maxHeight, top: position?.top ?? 0, left: position?.left ?? 0, visibility: position ? 'visible' : 'hidden' }}
    >
      {children}
    </span>,
    document.body,
  );
}

/**
 * Names or briefly explains a control: a button's label, a badge on the
 * vehicle picture. An explanation of a card, tile, row, chart, column, or
 * setting is an info popup instead; use `InfoPopup` or `InfoTip`.
 */
export function Tooltip({
  content,
  children,
  side = 'top',
  align = 'center',
  className,
  triggerClassName,
  contentClassName,
}: TooltipProps) {
  const [open, setOpen] = React.useState(false);
  const rootRef = React.useRef<HTMLSpanElement | null>(null);
  const triggerRef = React.useRef<HTMLSpanElement | null>(null);
  const tooltipId = React.useId();

  React.useEffect(() => {
    if (!open) return;

    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node | null)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };

    document.addEventListener('pointerdown', closeOnOutsidePointer);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePointer);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [open]);

  const describedBy = React.isValidElement(children)
    ? [
      (children as React.ReactElement<{ 'aria-describedby'?: string }>).props['aria-describedby'],
      open ? tooltipId : null,
    ].filter((value): value is string => Boolean(value)).join(' ')
    : '';
  const describedChild = React.isValidElement(children)
    ? React.cloneElement(
      children as React.ReactElement<{ 'aria-describedby'?: string }>,
      describedBy ? { 'aria-describedby': describedBy } : {},
    )
    : children;

  return (
    <span
      ref={rootRef}
      className={cn('relative inline-flex', className)}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onPointerDown={(event) => {
        if (event.pointerType === 'touch') setOpen(true);
      }}
      onFocus={(event) => {
        // Only focus the user can see opens the tooltip. A dialog returns focus
        // to its trigger when it closes; after a mouse click that would reopen
        // the tooltip with no pointer or blur left to close it.
        if (isFocusVisible(event.target)) setOpen(true);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setOpen(false);
        }
      }}
    >
      <span ref={triggerRef} className={cn('inline-flex', triggerClassName)}>
        {describedChild}
      </span>
      {open ? (
        <AnchoredSurface
          id={tooltipId}
          role="tooltip"
          anchorRef={triggerRef}
          side={side}
          align={align}
          className={cn('pointer-events-none w-56 px-3 py-2 text-[11px]', contentClassName)}
        >
          {content}
        </AnchoredSurface>
      ) : null}
    </span>
  );
}
