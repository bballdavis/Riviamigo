import { UserRound } from 'lucide-react';

interface RivianDriverAccountNoticeProps {
  /** Where the notice is shown: right after connecting, or on the Charging page. */
  context: 'connect' | 'charging';
  className?: string;
}

const MESSAGES: Record<RivianDriverAccountNoticeProps['context'], string> = {
  connect:
    'Live data works as usual, but Rivian doesn’t share charging history, home chargers or the charging schedule with driver accounts. Charging will show the sessions Riviamigo records while connected.',
  charging:
    'Rivian doesn’t share charging history, home chargers or the charging schedule with driver accounts, so this page shows only the sessions Riviamigo recorded while connected. Connect with the owner’s Rivian account to sync the rest.',
};

/**
 * Explains what a vehicle connected through an Authorized Driver Rivian account
 * cannot sync. Same surface as the app status banner, without an action.
 */
export function RivianDriverAccountNotice({ context, className = '' }: RivianDriverAccountNoticeProps) {
  return (
    <div
      role="note"
      className={`flex items-start gap-3 rounded-xl border border-border bg-bg-surface px-4 py-3 text-left ${className}`}
    >
      <span
        className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-accent/40 bg-accent/10 text-accent"
        aria-hidden="true"
      >
        <UserRound className="h-4 w-4" />
      </span>
      <div className="min-w-0">
        <p className="text-sm font-semibold text-fg">Connected with an Authorized Driver account</p>
        <p className="text-sm text-fg-secondary">{MESSAGES[context]}</p>
      </div>
    </div>
  );
}
