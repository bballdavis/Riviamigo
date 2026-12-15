---
title: Account
description: Review how you sign in, change your password, connect SSO, and sign out.
slug: /using-riviamigo/account/
sidebar_label: Account
app_page: settings.account
---

# Account

**Settings > Account** shows how you sign in to Riviamigo and lets you change
it. It is separate from [Appearance](./themes.md), which is also saved to your
account.

## Sign-in methods

The top of the page lists your sign-in methods:

- **Password sign-in** shows **Active**, **Missing**, or **Unavailable** when
  your invitation did not allow a password.
- **Single sign-on** shows **Linked** once your account is connected to the
  configured provider. **Connect SSO** starts the provider's sign-in and brings
  you back here. It is disabled until an administrator
  [configures SSO](./oidc-sso.md).

If SSO is your only method, **Set a recovery password** lets you add a password.
Riviamigo asks your provider to verify you again before it saves it, and signs
out your other sessions. If you have both, enter your current password and use
**Disconnect SSO** to unlink the provider.

## Change your password

Enter your **Current password**, a **New password** of at least 12 characters,
and confirm it. Changing it signs out every active browser session, including
this one, and sends you to the sign-in page. The form is hidden for an account
that has no password.

## Sign out

**Sign Out** ends this browser's session.
