import React from 'react';
import { ChevronDown, ChevronUp, GripVertical } from 'lucide-react';
import { Button } from '@riviamigo/ui/primitives';

/** `items` with the one at `from` moved to `to`; the same array when there is nothing to move. */
export function moveItem<T>(items: T[], from: number, to: number): T[] {
  const moved = items[from];
  if (moved === undefined || to < 0 || to >= items.length || from === to) return items;
  const next = items.filter((_, index) => index !== from);
  next.splice(to, 0, moved);
  return next;
}

/**
 * The list a user reorders in Settings (table columns, sidebar pages): a grip
 * from `sm` up, the row's content, up and down buttons, then anything else the
 * row carries. Dragging is a shortcut for the buttons, which also work on touch
 * screens and from the keyboard, and each move is announced.
 */
export function ReorderableList<TItem extends { id: string; label: string }>({
  items, disabled, onMove, rowProps, renderContent, renderTrailing,
}: {
  items: TItem[];
  disabled: boolean;
  /** Called only for a move that changes the order. */
  onMove: (from: number, to: number) => void;
  rowProps?: (item: TItem) => Record<`data-${string}`, string>;
  renderContent: (item: TItem) => React.ReactNode;
  renderTrailing?: (item: TItem) => React.ReactNode;
}) {
  const [dragged, setDragged] = React.useState<string | null>(null);
  const [announcement, setAnnouncement] = React.useState('');

  function move(from: number, to: number) {
    if (moveItem(items, from, to) === items) return;
    onMove(from, to);
    setAnnouncement(`${items[from]?.label ?? ''} moved to position ${to + 1} of ${items.length}`);
  }

  return (
    <>
      <ol className="overflow-hidden rounded-xl border border-border">
        {items.map((item, index) => (
          <li
            key={item.id}
            {...rowProps?.(item)}
            draggable={!disabled}
            onDragStart={(event) => {
              setDragged(item.id);
              event.dataTransfer.effectAllowed = 'move';
              // Firefox starts a drag only when it carries data.
              event.dataTransfer.setData('text/plain', item.id);
            }}
            onDragOver={(event) => {
              if (!dragged) return;
              event.preventDefault();
              if (dragged !== item.id) move(items.findIndex((entry) => entry.id === dragged), index);
            }}
            onDrop={(event) => event.preventDefault()}
            onDragEnd={() => setDragged(null)}
            className={`flex items-center gap-2 border-b border-border bg-bg px-3 py-2 last:border-0 ${dragged === item.id ? 'opacity-50' : ''}`}
          >
            <GripVertical className="hidden h-4 w-4 shrink-0 cursor-grab text-fg-tertiary sm:block" aria-hidden="true" />
            <div className="min-w-0 flex-1">{renderContent(item)}</div>
            <Button variant="secondary" size="sm" className="h-11 w-11 px-0 sm:h-8 sm:w-8" aria-label={`Move ${item.label} up`} title="Move up"
              disabled={disabled || index === 0} iconLeft={<ChevronUp className="h-4 w-4" aria-hidden="true" />} onClick={() => move(index, index - 1)} />
            <Button variant="secondary" size="sm" className="h-11 w-11 px-0 sm:h-8 sm:w-8" aria-label={`Move ${item.label} down`} title="Move down"
              disabled={disabled || index === items.length - 1} iconLeft={<ChevronDown className="h-4 w-4" aria-hidden="true" />} onClick={() => move(index, index + 1)} />
            {renderTrailing?.(item)}
          </li>
        ))}
      </ol>
      <p className="sr-only" aria-live="polite">{announcement}</p>
    </>
  );
}
