import React from 'react';
import { Download, Share, Smartphone } from 'lucide-react';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle } from '@riviamigo/ui/primitives';
import { promptInstall, useInstallAvailability } from '../../pwa/installPrompt';

/** Settings > Appearance: install Riviamigo as an app on this device. */
export function InstallAppCard() {
  const availability = useInstallAvailability();
  const [installing, setInstalling] = React.useState(false);
  const secure = typeof window === 'undefined' || window.isSecureContext;

  let body: React.ReactNode;
  if (availability === 'installed') {
    body = <p className="text-sm text-fg-secondary">Riviamigo is running as an installed app on this device.</p>;
  } else if (!secure) {
    body = (
      <p className="text-sm text-fg-secondary">
        Installing needs a secure connection. Open Riviamigo through its HTTPS address to install it.
      </p>
    );
  } else if (availability === 'prompt') {
    body = (
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-fg-secondary">
          Open Riviamigo from your home screen or dock in its own window, without browser controls.
        </p>
        <Button
          type="button"
          className="shrink-0"
          data-settings-anchor="appearance-install-button"
          loading={installing}
          iconLeft={<Download className="h-4 w-4" aria-hidden="true" />}
          onClick={async () => {
            setInstalling(true);
            try {
              await promptInstall();
            } finally {
              setInstalling(false);
            }
          }}
        >
          Install Riviamigo
        </Button>
      </div>
    );
  } else if (availability === 'ios-manual') {
    body = (
      <p className="text-sm text-fg-secondary">
        In Safari, tap <Share className="inline h-4 w-4 align-text-bottom" aria-label="Share" /> Share, then{' '}
        <span className="font-medium text-fg">Add to Home Screen</span>.
      </p>
    );
  } else {
    body = (
      <p className="text-sm text-fg-secondary">
        Use your browser’s <span className="font-medium text-fg">Install app</span> or{' '}
        <span className="font-medium text-fg">Add to Home screen</span> menu item.
      </p>
    );
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-3">
        <CardTitle data-settings-anchor="appearance-install" className="flex items-center gap-2">
          <Smartphone className="h-[1.125rem] w-[1.125rem] text-fg-secondary" aria-hidden="true" />
          Install app
        </CardTitle>
        {availability === 'installed' ? <Badge variant="success">Installed</Badge> : null}
      </CardHeader>
      <CardContent className="grid gap-3">
        {body}
        <p className="text-xs text-fg-tertiary">
          Pages you open are saved on this device for up to 24 hours, so recent dashboards, trips, and charging
          history stay readable when the server can’t be reached. Signing out removes them.
        </p>
      </CardContent>
    </Card>
  );
}
