---
title: Edit a dashboard
description: Turn on edit mode, then move, resize, add, configure, and remove widgets on any Riviamigo dashboard.
slug: /using-riviamigo/edit-dashboards/
sidebar_label: Edit a dashboard
app_page:
  - dashboard.view
  - dashboard.edit#move-resize-and-remove-widgets
---

# Edit a dashboard

Every Riviamigo dashboard (Overview, Battery, Charging, Trips, and Efficiency)
is a grid of widgets you can rearrange and reconfigure. You can move and resize
widgets, add new ones from a catalog, change what each one shows, and hide a
widget unless the vehicle is plugged in or unplugged. Nothing changes until you
press **Save**.

Phantom Drain and Health are not on this list. They have a fixed layout and
no edit mode. See [Pages you cannot edit](#pages-you-cannot-edit).

![The Overview dashboard in edit mode, with the editor drawer open on the right](../assets/guides/dashboards/edit-mode.webp)

The grid holds four kinds of widget:

| Widget | What it is | Learn more |
| --- | --- | --- |
| **Sensor chips** | Compact cards with one value, such as Total Distance or Usable Capacity, optionally over a small background graph. | [Sensor chips](./sensor-chips.md) |
| **Vehicle Overview** | The large panel at the top of the Overview page: battery, vehicle image, tire pressures, locks, five stat rows, and the location map. | [Vehicle Overview](./vehicle-overview.md) |
| **Charts** | A chart with a dropdown of related charts, such as the Battery or Charging charts. | [Chart widgets](#chart-widgets) below |
| **Custom widgets** | Purpose-built panels such as Charging Connection, Charging Sessions, Trip Map, and Trip History. | [Add a widget](#add-a-widget) |

## Turn on edit mode

There are two ways in:

- **From the dashboard page.** Open **Settings > Dashboards** and turn on
  **Show edit button on dashboard pages**. A pencil then appears next to each
  dashboard's title. Click it to start editing that page. The setting is per
  user, and it is off by default.
- **From Settings.** In **Settings > Dashboards**, use **Edit default**,
  **Edit**, or **Customize** on the dashboard you want to change. See
  [Manage dashboards](./dashboard-customization.md) for what each one edits.

![Settings > Dashboards, with the edit button setting and the dashboard list](../assets/guides/dashboards/settings-dashboards.webp)

:::info Who sees your changes
An owner or administrator who edits a built-in dashboard from its page changes
the installation-wide default. Everyone who hasn't made a personal copy sees
the change. Anyone else who edits a built-in dashboard gets a personal copy
that only they see. To change only your own view as an administrator, choose
**Customize** in **Settings > Dashboards** first.
:::

In edit mode, the editor drawer opens on the right. On a phone it opens as a
panel along the bottom of the screen instead.

## Move, resize, and remove widgets

Each widget gets three controls in edit mode:

![A sensor chip in edit mode: drag handle top left, settings pencil top right, resize handle bottom right](../assets/guides/dashboards/detail-widget-controls.webp)

- **Drag handle** (top left, six dots): drag the widget to a new place. The
  other widgets move out of the way.
- **Settings pencil** (top right): open the widget's settings in the drawer.
  Click it again to close them.
- **Resize handle** (bottom right corner): drag to change the widget's width
  and height.

The grid is 12 columns wide, and widgets snap to whole columns and rows.
Widgets marked **Fixed** in the catalog, such as Charging Connection, keep
their size and show a lock instead of a resize handle.

A table, such as Charging Sessions or Trip History, shows every row of its
current page. On a wide screen it grows taller than its saved height when the
page has more rows than fit, and the widgets below it move down to make room.

The layout you arrange is what wide screens show. Where the dashboard has
less room, such as a phone, a tablet, a foldable, or a narrow browser window,
it rearranges the widgets in grid order (top to bottom, then left to right)
so they stay readable:

- On a phone, widgets stack in one column.
- On a tablet or foldable, small widgets such as sensor chips sit two or
  three to a row, and wider ones, such as most charts, maps, and tables, take
  the full width.

In both cases charts keep a fixed height (on a phone, no more than about 480
pixels), other widgets grow taller if their content needs the room, and
tables switch to a list of cards when they would not fit.

To remove a widget, open its settings and press the trash button next to
**Component** at the top of the drawer. You will be asked to confirm.

## Add a widget

With no widget selected, the drawer shows **Add widget**: every widget you can
place, grouped by category (Charging, Chart, Custom, and Sensors), with a search
box at the top. Each entry is labeled **Resizable** or **Fixed**.

![The Add widget catalog in the editor drawer, grouped by category](../assets/guides/dashboards/drawer-widget-palette.webp)

Click a widget to add it. It appears at the bottom left of the grid, ready to
drag into place. Any widget can go on any dashboard. For example, you can add
a Charging sensor chip to the Overview page.

## Change a widget's settings

Click a widget's pencil to open its settings. The drawer header shows the
widget you are editing. **Widgets** at the top left returns to the catalog.
The settings depend on the widget:

- Every widget has a **Title** and a **Visibility** setting.
- Sensor chips add their icon, value, wording, and background graph. See
  [Sensor chips](./sensor-chips.md). They can also open a chart on the same
  dashboard. See [Link a card to a chart](#link-a-card-to-a-chart).
- The Vehicle Overview adds its five stat rows and the location map. See
  [Vehicle Overview](./vehicle-overview.md).
- Cards that show figures have a **Decimals** setting under **Appearance**. See
  [Decimals](./sensor-chips.md#decimals).
- Charts choose which charts the widget offers. See
  [Chart widgets](#chart-widgets).
- Most widgets have an **Advanced (raw JSON)** or **Custom config (JSON)**
  section at the bottom with the widget's stored options, for anything the form
  doesn't cover. Edit the JSON and press **Apply JSON**. JSON that doesn't
  parse is rejected with an error and nothing changes.

Changes show on the grid right away. The save button next to **Component**
closes the widget's settings. Your changes stay in the dashboard draft until
you save the dashboard.

## Show a widget only when plugged in or unplugged

The **Visibility** setting decides when a widget appears:

- **Always**
- **Vehicle plugged in**: shown while a charging cable is connected,
  including when the vehicle is connected but not charging.
- **Vehicle unplugged**

The Charging dashboard uses this to swap layouts. While the vehicle is plugged
in, the Charging Connection panel takes the space that some sensor chips use
while unplugged. Two widgets can share a position as long as they never appear
at the same time.

When a dashboard has widgets like this, the drawer shows **Scenario preview**
at the top. Switch between **Plugged in** and **Unplugged** to arrange each
layout. The preview doesn't change any vehicle data and isn't saved. Widgets
hidden by the current preview stay in the draft, so arranging one layout
can't delete the other.

![The Charging dashboard in edit mode, previewing the unplugged layout](../assets/guides/dashboards/charging-preview.webp)

## Chart widgets

A chart widget shows one chart at a time, with a dropdown and search box to
switch between related charts. In its settings:

- **Group** limits the dropdown to the charts for one page (Overview, Battery,
  Charging, Efficiency, or Trips), or **All charts**. Phantom Drain has no
  group of its own. Its chart uses the Battery group.
- **Default chart** is the chart the widget opens on.
- **Show chart dropdown inside widget** turns the dropdown on or off.
- **Available charts** picks exactly which charts the dropdown lists. With a
  **Group**, you choose from the charts assigned to it, including your own from
  **Settings > Charts**. Every chart starts ticked.

With a **Group**, unticking a chart hides just that one. Charts added to the
group later show up in the dropdown by themselves. At least one chart always
stays ticked, and with only one the dropdown is hidden. Changing the **Group**
ticks every chart in the new one. If you untick the **Default chart**, the first
ticked chart takes its place.

When an administrator changes a default page, the change applies to everyone who
hasn't customized that page. It can't hide other people's personal charts, even
one that shares a name with the administrator's own. A built-in chart is hidden
for everyone, including people who made their own version of it.

Outside edit mode, you can also hover a chart in the dropdown and click its
star to make it your default for that widget. The choice is saved to your
account, and each widget keeps its own.

To go back, click the filled star on your default chart. That clears your
choice, and the widget follows its **Default chart** setting again, including
when a later release or an administrator changes it. The widget's own default
shows a dimmer star while you have no choice saved. Clearing one widget leaves
your other pages alone. Starring the widget's own default chart again saves
that choice, so the page stops following changes to the setting. Clear the star
instead.

The sliders button beside the dropdown opens **Chart settings** for the chart
on screen. It has **Smoothing**, which goes from **Off** through **Curve** to
time windows from 15 minutes to 7 days, and manual or automatic axis ranges.
These are previews while you're viewing. Save them from dashboard edit mode to
keep them.

![Chart settings with the Smoothing slider and axis range controls](../assets/guides/dashboards/dialog-chart-settings.webp)

To change a chart itself (its series, colors, axes, or a brand-new chart),
use the chart editor in **Settings > Charts**. See
[Chart customization](./chart-customization.md).

## Link a card to a chart

A sensor chip can open the chart behind its number. For example, on the
Battery dashboard the **Battery Health** chip is linked to the **Battery
Health** chart in **Battery Charts**. Clicking or tapping the chip shows that
chart, without scrolling down and searching the dropdown.

The built-in dashboards come with these links set. If you customized one before
upgrading, your copy keeps its own cards and links; reset it to pick up the new
ones, or add links yourself:

1. [Enter edit mode](#turn-on-edit-mode) and click the chip's pencil.
2. In **Linked chart**, pick the **Charts section** that should show the chart.
   If the dashboard has only one chart widget, it is already picked. If it has
   none, the setting is unavailable and says "Add a Charts widget to this
   dashboard to link a chart."
3. Pick the **Chart**. The list holds only the charts that section's dropdown
   lists: the ones ticked in its **Available charts**, including your own charts
   from **Settings > Charts** assigned to its **Group**. Choose another section
   and the list changes with it.
4. Press **Save** in the drawer's top bar.

Outside edit mode, a linked chip shows a small chart icon after its title and a
pointer when you hover it. Click or tap it, or press Enter or Space while it
has keyboard focus, and the chart widget switches to the linked chart. If the
chart widget is off screen, the page scrolls to it. This only changes what is
on screen: the widget's **Default chart** and your starred favorite stay as
they were, and the next visit opens on them again. A chip with a small "i"
also has an explanation. Hover anywhere on the chip to read it; its last line
says where a click goes. On a touch screen, tap the "i" to read it, then tap
the button at the bottom to open the chart, or tap the rest of the chip to go
straight there. A chip that shows a dash explains why. There are no
explanations while you are editing. While you are editing, chips never act as links.

### Link a card to a table

On a dashboard with **Trip History** or **Charging Sessions**, a card can bring
up that table instead, sorted the way you want. In the card's **Linked table**
setting, pick the **Table** and a **Sort**, such as **Duration: Longest first**.
**Keep current sort** only scrolls to the table. A linked card shows a small
table icon after its title.

On the built-in **Trips** page, **Trips** opens **Trip History**, **Avg
Efficiency** sorts it by the least efficient trip, and **Avg Duration** by the
longest. The sort lasts until you change it or leave the page; the table's
default sort from **Settings > Tables** stays as it was. A card links to a chart
or to a table, so choosing one removes the other.

### When a link stops working

If the chart widget is later removed or hidden, or the chart is disabled,
unticked in **Available charts**, or no longer assigned to the widget's group, the chip goes back to a plain chip
with no link and no error. Your own charts are only on your account, so a
chip linked to one acts as a plain chip for everyone else. The chip's settings
show a link like this as **Missing section** or **Missing chart**, with
**Remove link** to clear it, or you can pick a new section and chart.

## Save or discard

The drawer's top bar has two buttons:

- **Save** (the orange disk) saves every change and leaves edit mode. The
  label beside it reads **Unsaved** while there are changes to save.
- **Discard** (the trash can) throws away every change since you entered edit
  mode and leaves edit mode at once, without asking.

If a save fails, your edits stay open and an error explains why, so nothing is
lost.

A saved layout also shows up in your other open tabs. If you are editing the
same dashboard in one of them, your unsaved edits stay and a note above the
cards says that the saved layout changed. **Save** then replaces the newer
layout with yours, and **Discard** shows the newer one.

**Save** goes to the dashboard you started from. If you edit a default and are
not an administrator, it goes to your personal copy of that page instead. If your
personal copy was reset or deleted in another tab, **Save** makes a new one and
the default stays as it is. If you have made a newer copy since, it is not
replaced without telling you first.

### Leaving with unsaved changes

If you try to leave a dashboard that has unsaved changes, Riviamigo asks first
instead of dropping your work. This covers the sidebar links, any other link
inside the app, and your browser's **Back** button. A prompt offers three
choices:

- **Save** saves your changes, then goes where you were headed. If the save
  fails, you stay on the page with your edits open and the error shown.
- **Discard** drops your changes and goes where you were headed.
- **Continue editing** (also **Esc**) closes the prompt and leaves you in edit
  mode with your changes intact. It is the choice that has focus when the prompt
  opens.

With no unsaved changes, links go straight through with no prompt. Refreshing
the page or closing the tab with unsaved changes shows your browser's own
"Leave site?" warning instead, because browsers do not allow a custom prompt
there. If your sign-in has expired and Riviamigo sends you to the sign-in
page, there is no prompt and unsaved changes are lost, since they could no
longer be saved.

## Edit on a phone

Edit mode works on a phone too. The drawer becomes a panel along the bottom of
the screen, and every setting is available. Dragging and resizing are easier
on a tablet or computer, where you can see the whole grid.

![Edit mode on a phone, with the editor as a panel along the bottom](../assets/guides/dashboards/phone-edit-mode.webp)

## Pages you cannot edit

Two pages in the sidebar are not editable dashboards:

- **Phantom Drain**, under Battery. It has a fixed layout: Parked Energy, the
  battery-change estimate tiles, one chart, and the parked-periods table. The
  title has no edit pencil, and **Edit** in **Settings > Dashboards** does not
  list it. Its chart still has the dropdown and the star, and the page keeps its
  own favorite, separate from the Battery page's. See
  [Phantom Drain](./phantom-drain.md).
- **Health**. It is a read-only status page with no widgets and no charts. See
  [Vehicle Health](./vehicle-health.md).

To change a chart's series, colors, or axes, use **Settings > Charts**. See
[Chart customization](./chart-customization.md).

## Start over

To return a dashboard to how it shipped, use **Reset to default** on your
personal copy, or **Reset to app default** on a system default if you are an
administrator. See [Manage dashboards](./dashboard-customization.md#reset-delete-and-restore).
