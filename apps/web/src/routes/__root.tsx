import React from 'react';
import { createRootRouteWithContext, Outlet } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { api, queryKeys, themeClient, useAuth, useAuthReady } from '@riviamigo/hooks';
import { resolveThemeRuntimeResponse, ThemeRuntimeProvider } from '@riviamigo/ui/lib/theme';
import { APP_TIMEZONE_CHANGE_EVENT, setAppTimezone } from '@riviamigo/ui/lib/dateTime';
import { useAccountUnitPreferences } from '../hooks/useAccountUnitPreferences';

interface RouterContext {
  queryClient: QueryClient;
}

export const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: Root,
});

function Root() {
  const [, setTimezoneVersion] = React.useState(0);
  const authReady = useAuthReady();
  const accessToken = useAuth((state) => state.accessToken);
  const userId = useAuth((state) => state.userId);
  const offlineUserId = useAuth((state) => state.offlineUserId);
  const queryClient = useQueryClient();
  const previousUserId = React.useRef(userId);
  const themePreferenceKey = queryKeys.themePreferences.forUser(userId ?? 'signed-out');
  const themeRuntime = useQuery({
    queryKey: themePreferenceKey,
    queryFn: () => themeClient.getPreferences(),
    enabled: authReady && !!accessToken && !!userId,
  });
  const appTimezone = useQuery({
    queryKey: queryKeys.appTimezone.current,
    queryFn: () => api.getAppTimezone(),
    enabled: authReady && !!accessToken,
  });

  // Unit preferences follow the signed-in account on every device.
  useAccountUnitPreferences();

  React.useEffect(() => {
    const refresh = () => setTimezoneVersion((version) => version + 1);
    window.addEventListener(APP_TIMEZONE_CHANGE_EVENT, refresh);
    return () => window.removeEventListener(APP_TIMEZONE_CHANGE_EVENT, refresh);
  }, []);

  React.useEffect(() => {
    if (appTimezone.data?.timezone) setAppTimezone(appTimezone.data.timezone);
  }, [appTimezone.data?.timezone]);

  React.useEffect(() => {
    if (previousUserId.current === userId) return;
    previousUserId.current = userId;
    void queryClient.invalidateQueries({ queryKey: queryKeys.unitPreferences.current });
  }, [queryClient, userId]);

  // Offline browsing keeps the saved account's theme from the device cache.
  const themeBelongsToCurrentAccount = Boolean(
    (authReady && accessToken && userId) || (offlineUserId && offlineUserId === userId)
  );
  // Memoized so a root re-render keeps the same resolved theme identity; a new
  // object would make the runtime re-apply the saved theme over a live preview
  // staged in Settings > Appearance.
  const { preferences: runtimePreferences, resolvedTheme } = React.useMemo(
    () => resolveThemeRuntimeResponse(themeRuntime.data),
    [themeRuntime.data],
  );

  return (
    <ThemeRuntimeProvider preferences={themeBelongsToCurrentAccount ? runtimePreferences ?? null : null} resolvedTheme={resolvedTheme}>
      <Outlet />
    </ThemeRuntimeProvider>
  );
}
