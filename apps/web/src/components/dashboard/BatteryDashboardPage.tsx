import React from 'react';
import { useNavigate } from '@tanstack/react-router';
import { GiRestingVampire } from 'react-icons/gi';
import type { DashboardPageProps } from './DashboardPage';
import { DashboardPageShell } from './DashboardPageShell';

const PHANTOM_DRAIN_HREF = '/battery/phantom-drain';

/**
 * Page-header link to the Phantom Drain subpage, so it is reachable whatever
 * the sidebar mode. A real anchor keeps open-in-new-tab and copy-link working;
 * a plain click navigates in-app.
 */
function PhantomDrainLink() {
  const navigate = useNavigate();
  return (
    <a
      href={PHANTOM_DRAIN_HREF}
      onClick={(event) => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        void navigate({ to: PHANTOM_DRAIN_HREF });
      }}
      className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-border bg-bg-elevated px-3 text-sm font-medium text-fg transition-colors hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      <GiRestingVampire className="h-4 w-4 shrink-0 text-fg-secondary" aria-hidden="true" />
      Phantom Drain
    </a>
  );
}

export function BatteryDashboardPage({ navKey, slug, title }: DashboardPageProps) {
  return (
    <DashboardPageShell
      navKey={navKey}
      slug={slug}
      title={title}
      renderActions={() => <PhantomDrainLink />}
    />
  );
}
