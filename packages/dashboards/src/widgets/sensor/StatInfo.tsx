import React from 'react';
import { InfoCard, InfoMark, InfoPopup, type InfoCardContent } from '@riviamigo/ui/primitives';
import { AppIcon } from '../../icons/AppIcon';

/**
 * A row or tile of a custom widget, or a legacy stat card kept for imported
 * dashboards. It has a popup while it has no value, or when there are
 * `details` to show. Put an `InfoMark` after its label. Without either there
 * is no popup and no "i".
 */
export function StatInfo({
  title,
  icon,
  value,
  reason,
  details,
  onOpenChange,
  className = 'grid h-full min-w-0',
  children,
}: {
  title: string;
  /** A picker icon id, or the glyph itself. */
  icon?: React.ReactNode;
  value: React.ReactNode;
  reason: string | null;
  details?: Pick<InfoCardContent, 'meaning' | 'detail'> | null | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <InfoPopup
      label={title}
      content={reason || details ? (
        <InfoCard
          info={{
            title,
            icon: typeof icon === 'string' ? <AppIcon icon={icon} /> : icon,
            value: typeof value === 'string' ? value : null,
            ...details,
            ...(reason ? { reasons: [reason] } : {}),
          }}
        />
      ) : null}
      onOpenChange={onOpenChange}
      className={className}
    >
      {children}
    </InfoPopup>
  );
}

/** A stat card's title with the "i" after it; a long title is cut short, never the "i". */
export function StatTitle({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <p className="truncate text-xs font-medium uppercase tracking-wider text-fg-tertiary">{children}</p>
      <InfoMark />
    </div>
  );
}
