import { expect, test, type Route } from '@playwright/test';

test('login page renders the auth shell', async ({ page }) => {
  // The sign-in form waits for the server's setup state and sign-in options.
  await page.route('**/v1/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/v1/auth/setup') {
      return json(route, { setup_required: false, setup_proof_required: false, setup_proof_available: false });
    }
    if (path === '/v1/auth/config') {
      return json(route, {
        oidc_enabled: false,
        password_login_enabled: true,
        oidc_auto_login: false,
        oidc_ready: false,
        button_label: 'Sign in with SSO',
      });
    }
    return json(route, { code: 'UNAUTHORIZED', message: 'Sign in required.' }, 401);
  });
  await page.goto('/login');

  await expect(page.getByRole('img', { name: 'Riviamigo', exact: true })).toBeVisible();
  await expect(page.getByText('Your Rivian\'s data companion.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByLabel('Email')).toBeVisible();
  await expect(page.getByLabel('Password')).toBeVisible();
});

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
}
