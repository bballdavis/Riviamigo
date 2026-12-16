import type React from 'react';
import { UserRound } from 'lucide-react';

interface RivianDriverAccountNoticeProps {
  /**
   * Where the notice is shown: right after connecting, or on the Charging
   * page; `role-unknown` asks on the Charging page when Rivian refused, at
   * sign-in, to say which role the account has.
   */
  context: 'connect' | 'charging' | 'role-unknown' | 'role-unknown-viewer';
  /** Optional follow-up, such as opening Settings. */
  action?: React.ReactNode;
  className?: string;
}

const TITLES: Record<RivianDriverAccountNoticeProps['context'], string> = {
  connect: 'Connected with an Authorized Driver account',
  charging: 'Connected with an Authorized Driver account',
  'role-unknown': 'Is this an Authorized Driver account?',
  'role-unknown-viewer': 'Is this an Authorized Driver account?',
};

const MESSAGES: Record<RivianDriverAccountNoticeProps['context'], string> = {
  connect:
    'Live data works as usual, but Rivian doesn’t share charging history, home chargers or the charging schedule with driver accounts. Charging will show the sessions Riviamigo records while connected.',
  charging:
    'Rivian doesn’t share charging history, home chargers or schedules with driver accounts. This page shows the sessions Riviamigo recorded; connect with the owner’s account to sync the rest.',
  'role-unknown':
    'Rivian didn’t say which role this account has. If it’s an Authorized Driver account, Rivian won’t share charging history, home chargers or schedules; edit the vehicle in Settings and turn on Authorized Driver so Riviamigo stops reporting those as errors.',
  'role-unknown-viewer':
    'Rivian didn’t say which role this account has. If it’s an Authorized Driver account, Rivian won’t share charging history, home chargers or schedules; the vehicle’s owner or a manager can turn on Authorized Driver when editing it in Settings.',
};

/**
 * Explains what a vehicle connected through an Authorized Driver Rivian account
 * cannot sync, or asks whether the account is one when Rivian would not say.
 * Same surface as the app status banner.
 */
export function RivianDriverAccountNotice({ context, action, className = '' }: RivianDriverAccountNoticeProps) {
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
        <p className="text-sm font-semibold text-fg">{TITLES[context]}</p>
        <p className="mt-0.5 text-sm text-fg-secondary">{MESSAGES[context]}</p>
        {action ? <div className="mt-2">{action}</div> : null}
      </div>
    </div>
  );
}
