import { createRoute, useSearch } from '@tanstack/react-router';
import { z } from 'zod';
import { SettingsContent } from '../features/settings/SettingsPage';
import { ProtectedRoute } from '../components/layout/ProtectedRoute';
import { rootRoute } from './__root';

export const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  validateSearch: z.object({
    section: z
      .enum([
        'vehicles',
        'dashboards',
        'charts',
        'tables',
        'units',
        'places',
        'charging',
        'ownership',
        'external',
        'api',
        'jobs',
        'imports',
        'raw',
        'backup',
        'appearance',
        'account',
        'authentication',
      ])
      .optional(),
    /** Opens this vehicle's editor in Settings > Vehicles, with the tire pressure field in view. A malformed id is ignored. */
    edit: z.string().uuid().optional().catch(undefined),
    /** With `edit`, the part of the editor to put in view instead. An unknown value is ignored. */
    focus: z.enum(['drivers']).optional().catch(undefined),
    oidc: z.enum(['linked']).optional(),
    password: z.enum(['set']).optional(),
    error: z.enum(['oidc_cancelled', 'oidc_failed', 'oidc_denied', 'oidc_expired']).optional(),
  }),
  component: SettingsPage,
});

function SettingsPage() {
  const search = useSearch({ from: '/settings' });
  return (
    <ProtectedRoute>
      <SettingsContent
        {...(search.section ? { initialSection: search.section } : {})}
        {...(search.edit ? { initialEditVehicleId: search.edit } : {})}
        {...(search.focus ? { initialEditFocus: search.focus } : {})}
        {...(search.password
          ? {
              oidcFeedback: 'Recovery password set. Other refresh sessions were revoked.',
              oidcFeedbackKind: 'success' as const,
            }
          : search.oidc
            ? { oidcFeedback: 'SSO identity linked.', oidcFeedbackKind: 'success' as const }
            : search.error
              ? {
                  oidcFeedback: 'SSO connection was cancelled or could not be completed.',
                  oidcFeedbackKind: 'error' as const,
                }
              : {})}
      />
    </ProtectedRoute>
  );
}

export { SettingsContent } from '../features/settings/SettingsPage';
