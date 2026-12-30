---
title: Manage dashboards
description: Change the sidebar page order, understand system defaults and personal copies, and reset, export, or restore dashboards.
slug: /using-riviamigo/dashboard-customization/
sidebar_label: Manage dashboards
app_page:
  - settings.dashboards
  - admin.dashboards#system-defaults-and-personal-copies
---

# Manage dashboards

Riviamigo keeps an installation-wide system version of each built-in dashboard and can also keep personal dashboards for each user. Open **Settings > Dashboards** to see which version you are managing.

To change what a dashboard shows, see [Edit a dashboard](./dashboard-editing.md), [Vehicle Overview](./vehicle-overview.md), and [Sensor chips](./sensor-chips.md).

![Settings > Dashboards, listing system defaults and personal dashboards](../assets/guides/dashboards/settings-dashboards.webp)

## Change the sidebar page order

Administrators and super users can put the pages in the sidebar, and in the phone menu, in any order. The order is shared by everyone on the installation.

1. Open **Settings > Dashboards**. The **Page order** list is at the top.
2. Move a page to its new place. Each row has a grip, the dotted handle on the left.
3. Choose **Save**. **Discard** puts the list back as it was.

- **Mouse:** drag a row, by its grip or anywhere else on it.
- **Touch:** drag a row by its grip. Swiping anywhere else on the list scrolls the page. Holding a dragged row near the top or bottom of the screen scrolls too.
- **Keyboard:** select a grip with Tab, then press **Space** or **Enter** to pick the page up. **Up** and **Down** move it, **Home** and **End** send it to the first or last place, and **Space** or **Enter** drops it. **Esc**, or tabbing away, puts it back.
- **Without dragging or arrow keys** (screen reader, switch control, or a tap): activate a page's grip to pick it up, then activate the grip of the page whose place it should take. Activating the same grip again leaves it where it is.

While dragging with a mouse or finger, **Esc** also puts the page back.

Other people see the new order the next time their app loads it, at the latest when they reload.

- Phantom Drain moves with Battery and cannot be moved on its own.
- Users, Settings, and Sign out stay at the bottom.
- Overview is still the page that opens first, wherever you put it.
- Ownership is listed while you have it turned on. Turned off, it keeps its place in the saved order.
- A page added by a later release appears at the end of your saved order.

**Reset to app default**, the counter-clockwise arrow on the card, restores the order that ships with Riviamigo after you confirm. It changes only the order, not any dashboard.

## System defaults and personal copies

System defaults are shared within your Riviamigo installation. Administrators and super users can edit them, and those changes affect everyone who has not made a personal override.

Choose **Customize** on a system row to create your own copy with the same dashboard slug. That copy becomes **Active for you** and takes precedence when you open the normal dashboard route. Customizing does not change the system version or another user's view.

Each row's actions are icon buttons. Hover, focus, or tap one to see what it does and what it will change. The buttons that apply depend on the row and on your role:

| Icon | Action | Where it appears |
| --- | --- | --- |
| External-link arrow | **Open** / **Open default** | Every row |
| Pencil | **Edit** / **Edit default** | Your own rows; system rows if you can manage defaults |
| Person with pencil | **Customize** | System rows you have no personal copy of |
| Two overlapping squares | **Duplicate** | Your own rows |
| Download arrow | **Export** | Every row |
| Padlock (closed or open) | **Lock** / **Unlock** | System rows, administrators only |
| Counter-clockwise arrow | **Reset to app default** | System rows, administrators only (the same button and wording as Settings > Charts) |
| Counter-clockwise arrow | **Reset to default** | A personal copy of a system dashboard |
| Trash can | **Delete** | Your own rows with no system dashboard behind them |

Settings actions target the row they appear on:

- **Open default** and **Edit default** open the exact system row, even if you have a personal copy.
- **Open** and **Edit** on a personal row open that exact copy.
- **Duplicate** creates an independent personal dashboard from an existing personal dashboard.
- **Export** downloads the selected row as YAML, including conditional visibility rules.
- **Lock** and **Unlock** (administrators only) set whether anyone other than an administrator can change that dashboard.

Administrators who edit a built-in dashboard from its page change the system default for everyone. Other users who edit a built-in dashboard save a personal copy. See [Who sees your changes](./dashboard-editing.md#turn-on-edit-mode).

## Import a dashboard

You can load an exported YAML file into a personal dashboard, to restore a backup or to copy a layout from another page. Choose **Open** on a row under **My dashboards**, then **Import from YAML**, the up arrow at the top right of the page.

The file replaces the cards, their layout, and their settings. The dashboard keeps its own name. It opens in edit mode marked **Unsaved**, and nothing changes until you choose **Save**. **Discard** goes back to the saved layout.

## Reset, delete, and restore

The recovery action depends on who owns the row:

- **Reset to default** deletes a same-slug personal override. The system version immediately becomes active for that user again.
- **Delete** removes a standalone personal dashboard that does not override a system slug.
- **Reset to app default** is an administrator action for system defaults, with the same button, hover popup, and confirmation as on Settings > Charts. It replaces any changes to that system row with the app default that ships with the installed Riviamigo version, and asks you to confirm first. System rows carry an **App default** badge.

For the administrator performing the restore, the saved default for the restored
managed Overview chart is also aligned with the chart in that bundle. Other
users' chart preferences are unchanged.

Resetting a personal copy does not restore or modify the system row. Resetting a system dashboard to the app default does not delete personal copies. Personal dashboards are never replaced by an upgrade: saved widgets, positions, and settings remain yours. A release may apply a narrow additive patch for a bundled widget explicitly marked as managed, preserving the existing layout while adding fixed page composition that is not editor-configurable. System edits survive ordinary restarts. When a release changes a built-in dashboard, a system row nobody edited takes the new version. One an administrator edited keeps its cards and layout and gains only the release's new card links; use **Reset to app default** to take the rest. Users with a same-slug personal copy continue to see their own version plus any managed composition additions.
