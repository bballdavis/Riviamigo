import { entry, type SettingsSearchEntry } from '../settingsSearchTypes';

/** Appearance, Account and Authentication. */
export const accountEntries: SettingsSearchEntry[] = [
  // Appearance
  entry('appearance', 'appearance-mode', 'Appearance mode', 'Light, dark or follow your device.', ['dark mode', 'light mode', 'system', 'theme mode', 'night', 'color scheme']),
  entry('appearance', 'appearance-theme', 'Theme', 'Pick a built-in theme or a custom one.', ['classic', 'rad', 'colors', 'palette', 'look', 'skin']),
  entry('appearance', 'appearance-create-theme', 'Create a custom theme', 'Build a private theme with its own colors.', ['theme studio', 'brand colors', 'new theme', 'customize colors', 'palette'], { fallback: 'appearance-theme' }),
  entry('appearance', 'appearance-map-style', 'Map style', 'Choose the basemap look used for trip maps.', ['basemap', 'positron', 'bright', 'liberty', 'dark', 'fiord', '3d', 'openfreemap'], { fallback: 'appearance-theme' }),
  entry('appearance', 'appearance-help-links', 'Show help links on pages', 'Add a link at the end of each page to its guide.', ['help', 'docs', 'documentation', 'guide', 'manual', 'footer']),
  entry('appearance', 'appearance-install', 'Install the app', 'Add Riviamigo to your home screen or dock.', ['pwa', 'progressive web app', 'home screen', 'offline', 'add to home', 'standalone']),
  entry('appearance', 'appearance-install-button', 'Install Riviamigo', 'Install the app in its own window.', ['pwa', 'add to home screen', 'desktop app'], { fallback: 'appearance-install' }),

  // Account
  entry('account', 'account-password-signin', 'Password sign-in status', 'Whether this account has a password.', ['login', 'credentials', 'configured']),
  entry('account', 'account-sso', 'Single sign-on', 'Link or unlink your account with the configured SSO provider.', ['sso', 'oidc', 'openid', 'login', 'identity', 'link account']),
  entry('account', 'account-sso-connect', 'Connect SSO to your account', 'Link the configured provider to this account.', ['sso', 'oidc', 'link', 'sign in with'], { fallback: 'account-sso' }),
  entry('account', 'account-recovery-password', 'Set a recovery password', 'Add a password to an SSO-only account.', ['sso only', 'fallback login', 'backup password'], { fallback: 'account-sso' }),
  entry('account', 'account-disconnect-sso', 'Disconnect SSO', 'Unlink the SSO provider (needs your password).', ['unlink', 'remove sso', 'oidc'], { fallback: 'account-sso' }),
  entry('account', 'account-change-password', 'Change password', 'Change your password; every browser session is signed out.', ['security', 'reset password', 'update password'], { requires: 'passwordLogin' }),
  entry('account', 'account-current-password', 'Current password', 'Your existing password, to confirm the change.', ['verify', 'old password'], { requires: 'passwordLogin' }),
  entry('account', 'account-new-password', 'New password', 'Choose a new password.', ['requirements', 'minimum length', 'strength'], { requires: 'passwordLogin' }),
  entry('account', 'account-confirm-password', 'Confirm new password', 'Type the new password again.', ['repeat', 'match'], { requires: 'passwordLogin' }),
  entry('account', 'account-sign-out', 'Sign out', 'End this session.', ['log out', 'logout', 'leave']),

  // Authentication
  entry('authentication', 'auth-enable-sso', 'Enable SSO', 'Turn on OIDC single sign-on for the login page.', ['oidc', 'openid connect', 'sign in with', 'toggle', 'switch'], { requires: 'authentication' }),
  entry('authentication', 'auth-password-login', 'Allow password login', 'Show the password form on the login page.', ['login', 'username', 'toggle', 'switch', 'disable password'], { requires: 'authentication' }),
  entry('authentication', 'auth-auto-login', 'Automatically login to SSO', 'Start SSO as soon as the login page opens.', ['redirect', 'skip login page', 'auto sign in', 'toggle', 'switch'], { requires: 'authentication' }),
  entry('authentication', 'auth-button-label', 'SSO button label', 'The text on the SSO button.', ['sign in with', 'caption', 'text', 'login button'], { requires: 'authentication' }),
  entry('authentication', 'auth-issuer-url', 'Issuer URL', 'The OIDC provider’s issuer address.', ['oidc', 'provider', 'discovery', 'authority', 'keycloak', 'authentik', 'google'], { requires: 'authentication' }),
  entry('authentication', 'auth-public-base-url', 'Public base URL', 'The public address of this installation, used for the callback.', ['callback', 'redirect uri', 'external url', 'domain'], { requires: 'authentication' }),
  entry('authentication', 'auth-client-id', 'Client ID', 'The OIDC client id registered with your provider.', ['oidc', 'application id', 'oauth'], { requires: 'authentication' }),
  entry('authentication', 'auth-client-secret', 'Client secret', 'The OIDC client secret.', ['oidc', 'oauth', 'password', 'credentials', 'api key'], { requires: 'authentication' }),
  entry('authentication', 'auth-remove-secret', 'Remove the stored client secret', 'Delete the saved secret when saving.', ['clear secret', 'delete', 'forget'], { requires: 'authentication', fallback: 'auth-client-secret' }),
  entry('authentication', 'auth-auto-signup', 'Allow automatic signup', 'Create accounts for people who sign in through SSO.', ['registration', 'provisioning', 'new users', 'jit', 'toggle', 'switch'], { requires: 'authentication' }),
  entry('authentication', 'auth-auto-link', 'Link verified existing emails', 'Match SSO users to accounts with the same verified email.', ['account linking', 'merge accounts', 'email match', 'toggle', 'switch'], { requires: 'authentication' }),
  entry('authentication', 'auth-advanced-access', 'Advanced account access', 'Show domain and claim restrictions.', ['restrict', 'domains', 'claims', 'show advanced'], { requires: 'authentication' }),
  entry('authentication', 'auth-allowed-domains', 'Allowed email domains', 'Limit signup and linking to these domains.', ['restrict', 'whitelist', 'allowlist', 'company domain'], { requires: 'authentication', fallback: 'auth-advanced-access' }),
  entry('authentication', 'auth-claim-name', 'Required claim name', 'A provider claim a user must have.', ['restrict', 'groups', 'roles', 'claim'], { requires: 'authentication', fallback: 'auth-advanced-access' }),
  entry('authentication', 'auth-claim-value', 'Required claim value', 'The exact value the required claim must carry.', ['restrict', 'groups', 'roles', 'claim'], { requires: 'authentication', fallback: 'auth-advanced-access' }),
  entry('authentication', 'auth-scopes', 'Scopes', 'OIDC scopes requested from the provider.', ['openid', 'profile', 'email', 'oidc', 'advanced provider options'], { requires: 'authentication' }),
  entry('authentication', 'auth-token-method', 'Token auth method', 'Auto, client secret basic or client secret post.', ['oidc', 'client_secret_basic', 'client_secret_post', 'advanced provider options'], { requires: 'authentication' }),
  entry('authentication', 'auth-test-provider', 'Test provider', 'Check the OIDC provider settings before enabling SSO.', ['verify', 'validate', 'discovery', 'recovery', 'check sso'], { requires: 'authentication' }),
];
