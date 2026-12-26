---
title: Trips
description: Read the Trips page, find a drive on the map or in the history, tag trips, and open a trip's details.
slug: /using-riviamigo/trips/
sidebar_label: Trips
app_page:
  - trips
  - trips.detail#trip-details
---

# Trips

The **Trips** page shows the drives Riviamigo recorded for the selected
vehicle. Open **Trips** in the sidebar.

The date range picker at the top sets the period. With more than one vehicle, a
vehicle picker sits beside it, and the efficiency button switches how
efficiency is shown on this device. Trips is an editable dashboard, so you can
rearrange it like the others: see [Edit a dashboard](./dashboard-editing.md).
While you edit, **Trip Charts** and **Trip Map** both show as separate cards.
Without **Trip Charts**, the page still offers the built-in charts in the map's
place. Without **Trip Map**, the charts stay and the buttons to switch go away.

## What the page shows

From top to bottom:

- **Summary chips** for the period: **Miles Driven**, **Trips**, **Avg
  Efficiency**, and **Avg Duration**. Select trips on the map or in the history
  and the chips total just those trips.
- **Map** or **Charts**, one at a time. Trips opens on the map. The **Charts**
  and **Map** buttons in the top left corner switch between them (on a phone they
  are icons), and your account remembers the last one you chose, on every
  device. A picked bar, selected trips, and your search stay as they are
  when you switch.
- **Map** draws every route in the period on one map. Select a route
  to highlight it, and select a second to compare. Each selected route keeps
  its color until you deselect it: a new selection takes the first color no
  other selected route is using, and **Show all** or **Clear** starts over at
  the first color. With one route selected,
  **Open trip** goes to its details. **Show all** clears the selection. The sun
  and moon button on the map switches it between light and dark. Trips with no
  recorded GPS route are counted below the map instead of drawn. On a phone or
  tablet, use two fingers to move or zoom the map; one finger scrolls the page.
- **Charts** opens on [Daily Driving](#daily-driving). Its dropdown has the
  other charts assigned to **Trips**.
- **Trip History**, the table of trips in the period.

Selecting **Miles Driven** shows **Daily Driving**, switching from the map to
the charts if needed; that switch is for this visit and does not change the
view your account remembers. **Trips** brings up the
trip history, **Avg Efficiency** sorts it by the least efficient trip, and **Avg
Duration** by the longest. You can change or remove those links: see
[Link a card to a table](./dashboard-editing.md#link-a-card-to-a-table).

### If the Charts and Map buttons are missing

The buttons need Riviamigo 2026.12.11 or later and a **Trip Map** card on the
page. In 2026.12.11 they are also missing if you customized Trips before
2026.12.10, because your saved copy has no charts. Updating to 2026.12.12 or
later fixes that without changing your layout.

If you cannot update, or you removed the map, reset your own copy of the page:

1. Open **Settings > Dashboards**.
2. Find the **Trips** row that is yours, marked **User** and **Active for you**.
   The **App default** row is the shared version, and resetting that one does
   not change your copy.
3. Choose **Reset to default**, the counter-clockwise arrow, and confirm. This
   removes your changes to the Trips page.

If they are still missing, reload the page. If a banner offers a new version,
accept it.

## Daily Driving

**Daily Driving** draws one bar per day, week, or month for the distance you
drove. Switch the period with **Day**, **Week**, and **Month** in the chart's
top right corner. Weeks start on Sunday, and a trip counts on the day it started, in
your time zone. Days without a trip keep their empty place, so gaps in your
driving stay visible.

Hover over a bar for its distance, trips, time driving, average trip length,
average speed, and top speed. Average speed is distance over time driving, so
stops during a trip count. The chart follows the page's tag filter when it has
one. The chart is also in **Charts** on the Overview.

### Show the trips behind a bar

Click or tap a bar to see where you drove that day, week, or month. **Trip
History** lists only those trips, on every page, and the map draws only their
routes when you switch to **Map**. The picked bar stands out from the rest, and a label such as
**Dec 19** appears above the table. With a keyboard, move to a bar with Tab and
press Enter or Space.

To see the whole date range again, select the label's **×** or the same bar.
Selecting another bar switches to it. The filter also clears when you change the
date range, the vehicle, or **Day**, **Week**, or **Month**. Search, sorting,
and tag filters still apply while it is on. The date range, the summary chips,
and the chart do not change. Trips you have selected stay selected.

### Find a selected trip in the chart

Select a trip in **Trip History** or on the map, and **Daily Driving** marks the
day, week, or month it started in: that bar keeps its full color with a tint
behind it, and the rest fade. Select more trips to mark each of their days. This
only marks the chart. It does not filter **Trip History**. Clear the selection to
bring every bar back.

## Trip history

Type in **Search start, destination, or tag** to filter by where a trip started
or ended, or by a tag. **Rows** sets how many trips show per page. Press a column
header to sort every trip in the period by it, not only the page you are viewing.
Right-click the header row to hide or show columns until you leave the page. To
choose the columns (including **Average Speed** and **Top Speed**), their order,
and the default sort for good, see [Customize a table](./table-customization.md).
On a narrow screen the table becomes a list of cards.

Selecting a row selects that trip on the map too; switch to **Map** to see it. **Daily Driving** marks its day. The info button at the end of
a row opens its details.

### Tags

Tags group trips, such as "Commute" or "Road trip". Owners and managers of the
vehicle can tag trips; other members see the tags but cannot change them.
Select one or more trips and a tag bar appears. Type a name in **Add tags to
selected trips** to pick an existing tag or create a new one, then use one of
the three buttons beside it. Hover over a button to see what it does:

- **Clear all tags from selected trips** removes every tag from them.
- **Add staged tags without overwriting existing tags** adds the tags you
  picked and keeps the ones each trip already has.
- **Replace all selected-trip tags with the staged tags** makes the tags you
  picked the only tags on the selected trips.

Tags also drive the **Efficiency by Tag** chart and the tag filters on
[Efficiency](./efficiency.md).

## Trip details

Select a trip's info button, or **Open trip** on the map, to see the whole
drive. The arrow beside the title returns to Trips. The page shows **Distance
Driven**, **Avg. Effic.**, **Avg. Speed**, and **Duration**, then:

- **Route Map** of the drive.
- **Drive Chart**, with power in kilowatts and speed. Where the vehicle sent no
  power readings, the power is worked out between battery-level updates and
  labeled as estimated; negative values are net regeneration.
- **Speed Histogram**, the approximate time spent in each speed band.
- **Temperature** readings during the drive. When the outside temperature is
  estimated, the page credits its source.
- **Elevation Profile** across the drive.
- **Tire Pressure** during the drive.

Moving over one of the charts marks the same moment on the **Route Map** and the
other charts. A chart with no readings for the trip says so instead of drawing
an empty plot.

Owners and managers also see a tag button beside the title. It opens a tag
editor for just this trip; save it with the save button.
