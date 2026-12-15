import React from 'react';
import { ExternalLink } from 'lucide-react';
import { useAuth } from '@riviamigo/hooks';
import { cn } from '@riviamigo/ui/lib/utils';
import { helpUrl, type HelpPageId } from '../../lib/helpLinks';
import { useHelpLinksPreference } from './useHelpLinksPreference';

/**
 * A quiet link to the guide for the current page, at the end of the page's
 * content. It renders nothing unless the user turned on "Show help links on
 * pages" in Settings > Appearance.
 */
export function HelpFooter({ pageId, className }: { pageId: HelpPageId | null; className?: string }) {
  const userId = useAuth((state) => state.userId);
  const [enabled] = useHelpLinksPreference(userId);
  if (!enabled || !pageId) return null;

  return (
    <div data-testid="help-footer" className={cn('mt-8 flex justify-center', className)}>
      <a
        href={helpUrl(pageId)}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex min-h-11 items-center gap-1.5 rounded-md px-3 text-xs text-fg-tertiary transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        Help with this page
        <ExternalLink className="h-3 w-3" aria-hidden="true" />
        <span className="sr-only">(opens in a new tab)</span>
      </a>
    </div>
  );
}
