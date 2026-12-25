import React from 'react';
import { InfoCard, InfoMark, InfoPopup } from '@riviamigo/ui/primitives';
import { AppIcon } from '../../icons/AppIcon';

/**
 * A figure that needs a popup only while it has no value: a row or tile of a
 * custom widget, or a legacy stat card kept for imported dashboards. Put an
 * `InfoMark` after its label. Without a reason there is no popup and no "i".
 */
export function StatInfo({
  title,
  icon,
  value,
  reason,
  className = 'grid h-full min-w-0',
  children,
}: {
  title: string;
  /** A picker icon id, or the glyph itself. */
  icon?: React.ReactNode;
  value: React.ReactNode;
  reason: string | null;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <InfoPopup
      label={title}
      content={reason ? (
        <InfoCard
          info={{
            title,
            icon: typeof icon === 'string' ? <AppIcon icon={icon} /> : icon,
            value: typeof value === 'string' ? value : null,
            reasons: [reason],
          }}
        />
      ) : null}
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
