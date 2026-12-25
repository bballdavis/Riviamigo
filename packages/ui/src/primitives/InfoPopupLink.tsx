import { ArrowRight } from 'lucide-react';

/** The last line of a linked item's popup: where the item goes, or the button that goes there. */

export type PopupMode = 'mouse' | 'touch' | 'keyboard';

export interface InfoPopupLink {
  /** What selecting the item does, as the end of "Click to …", such as "show Trip History". */
  action: string;
  /** The touch button's label, such as "Open Trip History". */
  openLabel: string;
  onActivate: () => void;
  /** On touch, the item's first tap explains it and a second one follows the link. */
  explainFirst?: boolean | undefined;
}

export function PopupLink({ link, mode, onFollow }: { link: InfoPopupLink; mode: PopupMode; onFollow: () => void }) {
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
