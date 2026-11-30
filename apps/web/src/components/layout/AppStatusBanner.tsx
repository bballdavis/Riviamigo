import React from 'react';
import { CloudOff, LogIn, RefreshCw, Sparkles } from 'lucide-react';
import { Button } from '@riviamigo/ui/primitives';
import { useAuth, useServerReachability } from '@riviamigo/hooks';
import { applyServiceWorkerUpdate, useServiceWorkerState } from '../../pwa/serviceWorkerRegistration';
import { RETRY_CONNECTION_EVENT } from './AuthGuard';

function useBrowserOnline(): boolean {
  return React.useSyncExternalStore(
    (onChange) => {
      window.addEventListener('online', onChange);
      window.addEventListener('offline', onChange);
      return () => {
        window.removeEventListener('online', onChange);
        window.removeEventListener('offline', onChange);
      };
    },
    () => navigator.onLine,
    () => true,
  );
}

interface BannerProps {
  tone: 'warning' | 'info';
  icon: React.ReactNode;
  title: string;
  message: string;
  action: React.ReactNode;
}

function Banner({ tone, icon, title, message, action }: BannerProps) {
  const toneClass = tone === 'warning'
    ? 'border-status-warning/40 bg-status-warning/10 text-status-warning'
    : 'border-accent/40 bg-accent/10 text-accent';
  return (
    <div
      role="status"
      aria-live="polite"
      className="mb-4 flex flex-col gap-3 rounded-xl border border-border bg-bg-surface px-4 py-3 sm:flex-row sm:items-center"
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${toneClass}`} aria-hidden="true">
          {icon}
        </span>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-fg">{title}</p>
          <p className="text-sm text-fg-secondary">{message}</p>
        </div>
      </div>
      <div className="flex shrink-0 sm:justify-end">{action}</div>
    </div>
  );
}

/**
 * App-level connection and update notices, shown above page content.
 *
 * - Offline: the server is unreachable (or the device has no network) and the
 *   page is showing data saved on this device. Changes are not possible until
 *   it reconnects; the app retries automatically and on demand.
 * - Update: a newer build is installed and applies on reload.
 */
export function AppStatusBanner() {
  const offlineUserId = useAuth((state) => state.offlineUserId);
  const serverReachable = useServerReachability((state) => state.reachable);
  const gatewaySignInRequired = useServerReachability((state) => state.gatewaySignInRequired);
  const browserOnline = useBrowserOnline();
  const { updateReady, applyingUpdate } = useServiceWorkerState();
  const [retrying, setRetrying] = React.useState(false);

  React.useEffect(() => {
    if (!retrying) return;
    const timer = window.setTimeout(() => setRetrying(false), 4_000);
    return () => window.clearTimeout(timer);
  }, [retrying]);

  const offline = Boolean(offlineUserId) || !serverReachable || !browserOnline;

  if (gatewaySignInRequired && browserOnline) {
    return (
      <Banner
        tone="warning"
        icon={<LogIn className="h-4 w-4" />}
        title="Sign in again to reach Riviamigo"
        message="The sign-in for the gateway in front of Riviamigo has expired. Reload to sign in again. Unsaved changes on this page will be lost."
        action={(
          <Button
            type="button"
            variant="primary"
            size="sm"
            iconLeft={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={() => window.location.reload()}
          >
            Reload
          </Button>
        )}
      />
    );
  }

  if (offline) {
    return (
      <Banner
        tone="warning"
        icon={<CloudOff className="h-4 w-4" />}
        title={browserOnline ? 'Can’t reach the Riviamigo server' : 'You’re offline'}
        message="Showing data saved on this device. Pages you haven’t opened recently and changes are unavailable until the connection returns."
        action={(
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={retrying}
            iconLeft={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={() => {
              setRetrying(true);
              window.dispatchEvent(new Event(RETRY_CONNECTION_EVENT));
            }}
          >
            Retry now
          </Button>
        )}
      />
    );
  }

  if (updateReady) {
    return (
      <Banner
        tone="info"
        icon={<Sparkles className="h-4 w-4" />}
        title="A new version of Riviamigo is ready"
        message="Reload to start using it. Unsaved changes on this page will be lost."
        action={(
          <Button
            type="button"
            variant="primary"
            size="sm"
            loading={applyingUpdate}
            iconLeft={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={applyServiceWorkerUpdate}
          >
            Reload
          </Button>
        )}
      />
    );
  }

  return null;
}
