---
title: Install Riviamigo as an app
description: Add Riviamigo to your phone's home screen or your computer's dock, and use recent data when the server is out of reach.
---

# Install Riviamigo as an app

Riviamigo can be installed like an app on phones, tablets, and computers. The
installed app opens in its own window without browser controls, and keeps
recently opened pages readable when it can't reach your server.

Installing needs your normal HTTPS address. Browsers don't offer install on a
plain-HTTP LAN address.

## Install

Open **Settings → Appearance → Install app** for the steps that match your
browser, or:

- **Android (Chrome, Edge):** tap **Install Riviamigo** in Settings, or use the
  browser menu's **Install app** / **Add to Home screen**.
- **iPhone and iPad (Safari):** tap **Share**, then **Add to Home Screen**.
- **Desktop Chrome or Edge:** click **Install Riviamigo** in Settings, or the
  install icon in the address bar.
- **Desktop Safari (macOS Sonoma or later):** choose **File → Add to Dock**.

Long-press the app icon on Android, or right-click it on desktop, for shortcuts
to Charging, Trips, and Battery.

On iPhone and iPad, the home-screen icon is drawn from your current theme
(Classic or RAD) at the moment you add Riviamigo. iOS keeps that icon, so after
you change themes, remove the app from your home screen and add it again to
update the icon.

## Updates

Riviamigo updates when your server does. When a new version is ready, a notice
at the top of the page offers **Reload**. Unsaved changes on that page are lost
when you reload, so save first. Other open windows keep working and pick up the
new version the next time they load a page.

## When the server is out of reach

If Riviamigo can't reach your server, for example during a server restart or
with no signal, it keeps showing data saved on this device and displays a
notice at the top of the page:

- Dashboards, trips, charging history, and other pages you opened in the last
  24 hours stay readable.
- Pages you haven't opened recently, live vehicle status, and any changes are
  unavailable until the connection returns.
- Riviamigo retries automatically. Tap **Retry now** to try straight away.

Saved data is kept for up to 24 hours on this device and is removed when you
sign out. Signing out while the server is out of reach works too: this device
is cleared straight away, and your session on the server is ended as soon as
Riviamigo next reaches it.

If your session ended while you were away, you're asked to sign in again once
the server is reachable. Offline browsing also ends once the saved data is 24
hours old.

## Notes for identity-aware proxies

If Riviamigo sits behind Cloudflare Access, Authentik, or a similar gateway,
the gateway must pass `/manifest.webmanifest`, `/sw.js`, and `/pwa/*` through
to Riviamigo for signed-in users, the same as the rest of the app. iPhone and
iPad fetch the home-screen icon outside your signed-in session, which a gateway
blocks, so Riviamigo draws that icon itself once the page loads and iOS never
asks the gateway for it. On iPhone
and iPad, the installed app has its own sign-in, separate from Safari, so you
may need to sign in to the gateway and to Riviamigo once inside the app. When
the gateway's own sign-in expires while Riviamigo is open, the page reloads so
the gateway can ask you to sign in again.

## Notifications

The installed app doesn't send notifications yet. They're on the
[roadmap](../roadmap.md).
