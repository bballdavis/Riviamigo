---
title: User management
description: Invite people, manage accounts, and give each person access to the vehicles they should see.
slug: /using-riviamigo/user-management/
sidebar_label: User management
app_page: users
---

# User management

The **Users** page is where administrators manage who can sign in and which
vehicles each person can see. **Users** appears at the bottom of the sidebar
for accounts with the **admin** or **super_user** role. Anyone else who opens
the page sees "Admin access is required."

The page has two sections, **Users** and **Invitations**. A badge on
**Invitations** counts those still waiting.

## Invite someone

Select **Invite user**, from either section.

1. Enter the person's **Email address**.
2. Choose **Sign-in methods**: **Password only**, **SSO only**, or **Password
   and SSO**. Only the methods your installation has turned on are offered. With
   SSO only, the person must use the invited email address with your SSO
   provider and cannot create a password. With a password, they create one when
   they activate and cannot connect SSO to that account. The other choices are
   described in [OIDC single sign-on](./oidc-sso.md).
3. Under **Vehicle access**, tick any vehicles to share. The person gets viewer
   access to each one once they activate. Leave every box clear to share
   nothing.
4. Create the invitation and copy the **Activation link**. It is shown once, so
   copy it before you close the dialog, then send it to the person yourself.

Under **Invitations**, **Account invitations** lists the pending ones with
their expiry, sign-in method, and vehicle access. Revoke one to stop its link
from working. Accepted, expired, and revoked invitations stay under
**Invitation history**.

## Manage an account

Under **Users**, search for an account and select it. Each row shows the
account's role, whether it is active or disabled, and how many vehicles it can
see. The account's page has three tabs:

- **Account** shows the email address and role. The edit button changes the
  email address; only a super user can change the role (**user**, **admin**, or
  **super_user**).
- **Vehicles** lists the vehicles the account can see, each with a **Membership
  role** of **owner**, **manager**, or **viewer**. Choose a vehicle and a role
  and select **Grant access** to add one. Change a role from its row, or remove
  the vehicle.
- **Invites** lists vehicle invitations sent to this account. Revoke a pending
  one to stop it.

The enable and disable button next to the email address turns the account on or
off without deleting it. Only a super user can **Delete account**, after a
confirmation.

## What membership roles allow

- A **viewer** can read the vehicle's telemetry and history, and cannot change
  its settings.
- A **manager** can also run operational changes for the vehicle, such as
  schedules, history backfills, trip tags, and charging corrections.
- An **owner** can do everything a manager can, and alone manages the vehicle's
  Rivian credentials and who has access to it.

Roles apply per vehicle, so one person can own one vehicle and only view
another.
