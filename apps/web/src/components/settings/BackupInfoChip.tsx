import React from 'react';

/** One labelled value in the Backups status row. */
export function InfoChip({
  icon: Icon,
  label,
  value,
  accent = false,
}: {
  icon: React.ElementType;
  label: string;
  value: string;
  accent?: boolean;
}) {
  return (
    <div
      className={[
        'flex min-w-0 items-center gap-2.5 rounded-lg border px-3 py-2.5',
        accent ? 'border-accent/40 bg-accent/10' : 'border-border bg-bg-elevated/50',
      ].join(' ')}
    >
      <Icon className={`h-3.5 w-3.5 shrink-0 ${accent ? 'text-accent' : 'text-fg-tertiary'}`} />
      <div className="min-w-0">
        <p className="truncate text-[10px] font-medium uppercase leading-none tracking-wider text-fg-tertiary">
          {label}
        </p>
        <p className="mt-1 truncate font-mono text-xs font-semibold leading-none text-fg">
          {value}
        </p>
      </div>
    </div>
  );
}
