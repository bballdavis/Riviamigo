import React from 'react';
import { ChevronDown, ChevronUp, GripVertical } from 'lucide-react';
import { Button } from '@riviamigo/ui/primitives';
import {
  autoScrollStep, findScroller, rowShift, shiftedPosition, slotOffset, targetIndex, visibleBounds, type Slot,
} from './reorderGeometry';

/** `items` with the one at `from` moved to `to`; the same array when there is nothing to move. */
export function moveItem<T>(items: T[], from: number, to: number): T[] {
  const moved = items[from];
  if (moved === undefined || to < 0 || to >= items.length || from === to) return items;
  const next = items.filter((_, index) => index !== from);
  next.splice(to, 0, moved);
  return next;
}

/** How far a press travels before it is a drag; a finger wobbles more than a mouse. */
const DRAG_THRESHOLD = { mouse: 4, other: 6 };
/** Parts of a row that keep their own press. */
const CONTROLS = 'button, a, input, select, textarea, label';
const GRIP = '[data-reorder-grip]';

/** A row off its place, either following a pointer or picked up by key, tap or click. */
interface Drag {
  id: string;
  label: string;
  mode: 'pointer' | 'held';
  from: number;
  to: number;
  /** Pixels the row is moved from its own place. */
  offset: number;
  slots: Slot[];
  /** The rows as they were picked up; if they change, the drag is off. */
  order: string;
}

/** A pointer that is down on a row and may become a drag. */
interface Press {
  pointerId: number;
  id: string;
  x: number;
  y: number;
  /** Where the press landed, measured from the list's top so scrolling counts. */
  listY: number;
  lastY: number;
  active: boolean;
}

const orderOf = (items: { id: string }[]) => items.map((item) => item.id).join('\n');

/**
 * The list a user reorders in Settings (table columns, sidebar pages): a grip,
 * the row's content, then anything else the row carries. A row is dragged by its
 * grip with a mouse or a finger (with a mouse, by any part that is not a
 * control). Activating the grip (Enter, Space, a click or a tap) picks the row
 * up instead: arrows move it, and activating a grip again drops it there.
 * `onMove` is called once, on drop, and every step is announced.
 */
export function ReorderableList<TItem extends { id: string; label: string }>({
  items, disabled, onMove, moveButtons = false, rowProps, renderContent, renderTrailing,
}: {
  items: TItem[];
  disabled: boolean;
  /** Called only for a move that changes the order. */
  onMove: (from: number, to: number) => void;
  /** Also give each row up and down buttons. */
  moveButtons?: boolean;
  rowProps?: (item: TItem) => Record<`data-${string}`, string>;
  renderContent: (item: TItem) => React.ReactNode;
  renderTrailing?: (item: TItem) => React.ReactNode;
}) {
  const [drag, setDrag] = React.useState<Drag | null>(null);
  const [announcement, setAnnouncement] = React.useState('');
  const hintId = React.useId();
  const listRef = React.useRef<HTMLOListElement>(null);
  // The listeners a press adds outlive the render that added them, so they read these.
  const dragRef = React.useRef<Drag | null>(null);
  const latest = React.useRef({ items, disabled, onMove });
  latest.current = { items, disabled, onMove };
  const pressRef = React.useRef<Press | null>(null);
  const releaseRef = React.useRef<(() => void) | null>(null);
  /** A drag ends in a click on whatever it started on; that click is not an activation. */
  const draggedRef = React.useRef(false);
  /** What to do once the rows have been drawn in their final order. */
  const afterRef = React.useRef<{ id: string; delta: number; focus: boolean } | null>(null);

  function update(next: Drag | null) {
    dragRef.current = next;
    setDrag(next);
  }

  const rows = () => Array.from(listRef.current?.children ?? []) as HTMLElement[];
  const gripOf = (id: string) => rows()[latest.current.items.findIndex((item) => item.id === id)]?.querySelector<HTMLElement>(GRIP);
  const position = (index: number) => `position ${index + 1} of ${latest.current.items.length}`;

  /** Each row's place in the list, before anything moves. */
  function measure(list: HTMLElement): Slot[] {
    // A row still gliding from the last drop would be measured where it is drawn, not where it is.
    for (const row of rows()) row.getAnimations?.().forEach((animation) => animation.cancel());
    const listTop = list.getBoundingClientRect().top;
    return rows().map((row) => {
      const rect = row.getBoundingClientRect();
      return { top: rect.top - listTop, height: rect.height };
    });
  }

  function lift(id: string, mode: Drag['mode']) {
    const { items: current, disabled: off } = latest.current;
    const list = listRef.current;
    const from = current.findIndex((item) => item.id === id);
    const item = current[from];
    if (off || !list || !item) return false;
    // Taking over from a held row: the rows are still drawn out of place, so keep what was measured.
    const slots = dragRef.current?.slots ?? measure(list);
    update({ id, label: item.label, mode, from, to: from, offset: 0, slots, order: orderOf(current) });
    setAnnouncement(`Picked up ${item.label}, ${position(from)}.`);
    return true;
  }

  function place(to: number, offset: number) {
    const current = dragRef.current;
    if (!current || (current.to === to && current.offset === offset)) return;
    if (current.to !== to) setAnnouncement(`${current.label} moved to ${position(to)}.`);
    update({ ...current, to, offset });
  }

  function release() {
    releaseRef.current?.();
    releaseRef.current = null;
    pressRef.current = null;
  }

  /** Drop the row where it is, or put it back. */
  function finish(commit: boolean, focus = false) {
    const current = dragRef.current;
    // However a drag ends, the press that made it still ends in a click.
    if (pressRef.current?.active) draggedRef.current = true;
    release();
    if (!current) return;
    update(null);
    const unchanged = orderOf(latest.current.items) === current.order;
    afterRef.current = {
      id: current.id,
      // Glides the row from where it was let go to where it now belongs.
      delta: unchanged ? current.offset - (commit ? slotOffset(current.slots, current.from, current.to) : 0) : 0,
      focus,
    };
    if (commit) {
      if (current.to !== current.from) latest.current.onMove(current.from, current.to);
      setAnnouncement(`${current.label} dropped at ${position(current.to)}.`);
    } else {
      // The rows may have changed under the drag.
      const index = latest.current.items.findIndex((item) => item.id === current.id);
      setAnnouncement(index < 0 ? 'Move cancelled.' : `Move cancelled. ${current.label} is at ${position(index)}.`);
    }
  }

  /** Move the row under the pointer, wherever the page has scrolled to meanwhile. */
  function follow() {
    const current = dragRef.current;
    const press = pressRef.current;
    const list = listRef.current;
    if (!current || !press?.active || !list) return;
    const slot = current.slots[current.from];
    const last = current.slots[current.slots.length - 1];
    if (!slot || !last) return;
    const wanted = press.lastY - list.getBoundingClientRect().top - press.listY;
    const offset = Math.min(Math.max(wanted, -slot.top), last.top + last.height - slot.top - slot.height);
    place(targetIndex(current.slots, current.from, offset), offset);
  }

  function press(event: React.PointerEvent<HTMLLIElement>, id: string) {
    if (pressRef.current || !event.isPrimary || event.button !== 0) return;
    draggedRef.current = false;
    const list = listRef.current;
    const target = event.target as Element;
    const onGrip = target.closest(GRIP) !== null;
    // Nothing takes focus from a picked-up row, a switch or button in the list included: losing it
    // would put the row back, and the rows would move before this press became a click.
    const held = dragRef.current;
    if (held && event.pointerType === 'mouse') event.preventDefault();
    // A finger or pen anywhere but the grip is scrolling the page.
    if (disabled || !list || (!onGrip && (event.pointerType !== 'mouse' || target.closest(CONTROLS)))) return;
    // A grip takes focus only by being activated.
    if (onGrip) event.preventDefault();

    // While a row is picked up, rows are drawn away from the places a drag is measured from.
    const index = latest.current.items.findIndex((item) => item.id === id);
    const drawn = !held ? 0 : held.id === id ? held.offset : rowShift(held.slots, held.from, held.to, index);

    const state: Press = {
      pointerId: event.pointerId, id, x: event.clientX, y: event.clientY,
      listY: event.clientY - list.getBoundingClientRect().top - drawn, lastY: event.clientY, active: false,
    };
    pressRef.current = state;
    const threshold = event.pointerType === 'mouse' ? DRAG_THRESHOLD.mouse : DRAG_THRESHOLD.other;
    const width = list.offsetWidth;
    const body = document.body.style;
    const before = { cursor: body.cursor, userSelect: body.userSelect };
    let frame = 0;

    const end = (commit: boolean) => {
      if (state.active) finish(commit);
      else release();
    };
    const scroll = () => {
      const scroller = findScroller(list);
      const step = autoScrollStep(state.lastY, visibleBounds(scroller), list.getBoundingClientRect());
      // Only toward where the pointer is heading: a row picked up near an edge and dragged away stays put.
      if (step && Math.sign(step) === Math.sign(state.lastY - state.y)) {
        scroller.scrollTop += step;
        follow();
      }
      frame = window.requestAnimationFrame(scroll);
    };
    const onPointerMove = (move: PointerEvent) => {
      if (move.pointerId !== state.pointerId) return;
      // The button came up without a pointerup: released over another one, or lost.
      if (move.pointerType === 'mouse' && !(move.buttons & 1)) {
        if (move.button === 0) onPointerUp(move);
        else end(false);
        return;
      }
      state.lastY = move.clientY;
      if (!state.active) {
        if (Math.hypot(move.clientX - state.x, move.clientY - state.y) < threshold) return;
        if (!lift(state.id, 'pointer')) { release(); return; }
        state.active = true;
        body.cursor = 'grabbing';
        body.userSelect = 'none';
        frame = window.requestAnimationFrame(scroll);
      }
      follow();
    };
    const onPointerUp = (up: PointerEvent) => {
      if (up.pointerId !== state.pointerId) return;
      // Drop where the pointer is now, even if the page moved since it last did.
      state.lastY = up.clientY;
      follow();
      end(true);
    };
    const onPointerCancel = (cancel: PointerEvent) => { if (cancel.pointerId === state.pointerId) end(false); };
    const onKeyDown = (key: KeyboardEvent) => {
      if (key.key !== 'Escape' || !state.active) return;
      key.preventDefault();
      key.stopPropagation();
      end(false);
    };
    const onContextMenu = (menu: Event) => menu.preventDefault();
    const onBlur = () => end(false);
    const onResize = () => { if (list.offsetWidth !== width) end(false); };

    const listeners: [EventTarget, string, EventListener, boolean][] = [
      [window, 'pointermove', onPointerMove as EventListener, false],
      [window, 'pointerup', onPointerUp as EventListener, false],
      [window, 'pointercancel', onPointerCancel as EventListener, false],
      [window, 'keydown', onKeyDown as EventListener, true],
      [window, 'contextmenu', onContextMenu, true],
      [window, 'scroll', follow, true],
      [window, 'resize', onResize, false],
      [window, 'blur', onBlur, false],
    ];
    function detach() {
      for (const [source, type, listener, capture] of listeners) source.removeEventListener(type, listener, capture);
      window.cancelAnimationFrame(frame);
      Object.assign(body, before);
    }
    for (const [source, type, listener, capture] of listeners) source.addEventListener(type, listener, capture);
    releaseRef.current = detach;
  }

  /** Enter, Space, a click or a tap on a grip, from any input or assistive technology. */
  function activate(event: React.MouseEvent<HTMLButtonElement>, id: string, index: number) {
    if (draggedRef.current && event.detail !== 0) { draggedRef.current = false; return; }
    if (pressRef.current?.active) return;
    const held = dragRef.current;
    if (!held) {
      // Not every browser focuses a clicked button, and the arrows need it.
      event.currentTarget.focus();
      lift(id, 'held');
      return;
    }
    // Another row's grip puts the held row in that row's place.
    if (held.id !== id) place(index, slotOffset(held.slots, held.from, index));
    finish(true, true);
  }

  function steer(event: React.KeyboardEvent) {
    // A key held down would pick up and drop over and over.
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); return; }
    const held = dragRef.current;
    if (held?.mode !== 'held') return;
    if (event.key === 'Tab') { finish(false); return; }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      finish(false, true);
      return;
    }
    const last = held.slots.length - 1;
    const to = ({ ArrowUp: held.to - 1, ArrowDown: held.to + 1, Home: 0, End: last } as Record<string, number>)[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const next = Math.min(Math.max(to, 0), last);
    place(next, slotOffset(held.slots, held.from, next));
    reveal(held, next);
  }

  /** Keep a row moved by key on screen. */
  function reveal(held: Drag, to: number) {
    const list = listRef.current;
    const slot = held.slots[held.from];
    if (!list || !slot) return;
    const scroller = findScroller(list);
    const bounds = visibleBounds(scroller);
    const top = list.getBoundingClientRect().top + slot.top + slotOffset(held.slots, held.from, to);
    // Room for the phone header above and the Unsaved bar below.
    const margin = 96;
    if (top < bounds.top + margin) scroller.scrollTop -= bounds.top + margin - top;
    else if (top + slot.height > bounds.bottom - margin) scroller.scrollTop += top + slot.height - bounds.bottom + margin;
  }

  const order = orderOf(items);
  React.useLayoutEffect(() => {
    if (dragRef.current && (disabled || dragRef.current.order !== order)) finish(false);
    else if (disabled) release();
  }, [order, disabled]);

  React.useLayoutEffect(() => {
    const after = afterRef.current;
    if (!after || drag) return;
    afterRef.current = null;
    const grip = gripOf(after.id);
    if (after.focus) grip?.focus();
    if (after.delta && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      grip?.closest('li')?.animate?.([{ transform: `translateY(${after.delta}px)` }, { transform: 'none' }], { duration: 150, easing: 'ease-out' });
    }
  });

  // A picked-up row is put back by a press outside the list, or by the rows reflowing.
  const holding = drag?.mode === 'held';
  React.useEffect(() => {
    if (!holding) return;
    const width = listRef.current?.offsetWidth;
    const outside = (event: Event) => { if (!listRef.current?.contains(event.target as Node)) finish(false); };
    const reflow = () => { if (listRef.current?.offsetWidth !== width) finish(false); };
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', reflow);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('resize', reflow);
    };
  }, [holding]);

  React.useEffect(() => release, []);

  function step(from: number, to: number) {
    if (moveItem(items, from, to) === items) return;
    onMove(from, to);
    setAnnouncement(`${items[from]?.label ?? ''} moved to ${position(to)}.`);
  }

  return (
    <>
      <ol ref={listRef} className="rounded-xl border border-border">
        {items.map((item, index) => {
          const lifted = drag?.id === item.id;
          const shift = !drag ? 0 : lifted ? drag.offset : rowShift(drag.slots, drag.from, drag.to, index);
          // Where the row is drawn, which decides its divider.
          const shown = !drag ? index : lifted ? drag.to : shiftedPosition(drag.from, drag.to, index);
          return (
            <li
              key={item.id}
              {...rowProps?.(item)}
              data-lifted={lifted ? 'true' : undefined}
              onPointerDown={(event) => press(event, item.id)}
              style={shift ? { transform: `translateY(${shift}px)` } : undefined}
              className={[
                'relative flex flex-wrap items-center gap-1 border-b py-2 pl-1 pr-2 sm:gap-2 sm:pl-2 sm:pr-3',
                disabled ? '' : drag?.mode === 'pointer' ? 'cursor-grabbing select-none' : 'cursor-grab select-none',
                lifted ? 'z-50 rounded-lg border-transparent bg-bg-elevated shadow-lg ring-1 ring-border-strong' : shown < items.length - 1 ? 'border-border' : 'border-transparent',
                // Only while dragging: on drop the rows are already where they are drawn.
                drag && !(lifted && drag.mode === 'pointer') ? 'motion-safe:transition-transform motion-safe:duration-150' : '',
              ].join(' ')}
            >
              <button
                type="button"
                data-reorder-grip
                aria-label={drag && !lifted && drag.mode === 'held' ? `Move ${drag.label} to ${position(index)}` : `Reorder ${item.label}`}
                aria-describedby={hintId}
                disabled={disabled}
                onClick={(event) => activate(event, item.id, index)}
                onKeyDown={steer}
                onBlur={(event) => {
                  const next = event.relatedTarget;
                  // Focus on another grip is a screen reader or switch looking for the new place.
                  if (dragRef.current?.mode === 'held' && !(next?.matches(GRIP) && listRef.current?.contains(next))) finish(false);
                }}
                onContextMenu={(event) => event.preventDefault()}
                className={`inline-flex h-11 w-11 shrink-0 touch-none items-center justify-center rounded-lg text-fg-tertiary [-webkit-touch-callout:none] hover:bg-bg-elevated hover:text-fg disabled:pointer-events-none disabled:opacity-40 focus-visible:-outline-offset-2! sm:h-8 sm:w-8 pointer-coarse:h-11 pointer-coarse:w-11 ${drag?.mode === 'pointer' ? 'cursor-grabbing' : 'cursor-grab'}`}
              >
                <GripVertical className="h-4 w-4" aria-hidden="true" />
              </button>
              <div className={`flex-1 ${moveButtons ? 'min-w-[5.5rem]' : 'min-w-0'}`}>{renderContent(item)}</div>
              {moveButtons || renderTrailing ? (
                // Takes a line of its own where the name would be squeezed (a small phone).
                <div className="ml-auto flex items-center gap-1 sm:gap-2">
                  {moveButtons ? (
                    <>
                      <Button variant="secondary" size="sm" className="h-11 w-11 px-0 sm:h-8 sm:w-8" aria-label={`Move ${item.label} up`} title="Move up"
                        disabled={disabled || index === 0} iconLeft={<ChevronUp className="h-4 w-4" aria-hidden="true" />} onClick={() => step(index, index - 1)} />
                      <Button variant="secondary" size="sm" className="h-11 w-11 px-0 sm:h-8 sm:w-8" aria-label={`Move ${item.label} down`} title="Move down"
                        disabled={disabled || index === items.length - 1} iconLeft={<ChevronDown className="h-4 w-4" aria-hidden="true" />} onClick={() => step(index, index + 1)} />
                    </>
                  ) : null}
                  {renderTrailing?.(item)}
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
      <p id={hintId} hidden>
        Press Space or Enter to pick up, Up and Down to move, Home and End for the ends, Space or Enter to drop, Escape to cancel.
        Or pick up one row, then activate another row’s handle to move it there.
      </p>
      <p className="sr-only" aria-live="polite">{announcement}</p>
    </>
  );
}
