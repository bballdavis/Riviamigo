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
  and the chips cover just those trips. You can add
  [Energy Cost per Mile](#energy-cost-per-mile) as well.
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
  other charts assigned to **Trips**, such as
  [Energy Cost per Mile](#energy-cost-per-mile).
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

By **Day**, a bar is cut into that day's trips, with the first trip at the
bottom. Each trip has its own color, so you can see how long each one was.
Every day starts with one of your theme's brand colors, the same one each day,
and busier days move on to brighter colors. After five trips the colors repeat.
They do not match the route colors on the map. **Week** and **Month** bars are
one color. Picking a color other than **Accent** for the chart in the chart
editor also makes every bar that one color.

Hover over a bar for its distance, trips, time driving, average trip length,
average speed, and top speed. By **Day**, a day with several trips also lists
each trip's start time and distance. A day with a lot of trips lists the
longest ones and adds up the rest. Average speed is distance over time driving,
so stops during a trip count. The chart follows the page's tag filter when it
has one. The chart is also in **Charts** on the Overview.

### Show the trips behind a bar

Click or tap a bar to see where you drove that day, week, or month. **Trip
History** lists only those trips, on every page, and the map draws only their
routes when you switch to **Map**. The picked bar stands out from the rest, and a label such as
**Dec 19** appears above the table. With a keyboard, move to a bar with Tab and
press Enter or Space.

Drag across several bars to zoom in on them. **Trip History** and the map then
show only the trips behind those bars, and the label names the days, such as
**Dec 14 to Dec 17**. Select a bar while zoomed to narrow it to that one, and
select it again to go back to the bars you dragged across.

To see the whole date range again, select the circle arrow beside **Day**,
**Week**, and **Month**. It clears both the zoom and the picked bar. On **Map**,
or with another chart open, the circle arrow is on the label instead. Selecting another bar switches to it. The filter also clears when you change the
date range, the vehicle, or **Day**, **Week**, or **Month**. Search, sorting,
and tag filters still apply while it is on. The date range, the summary chips,
and the chart do not change. Trips you have selected stay selected.

Open a trip and go back, with the orange arrow or your browser's back button, and
the page is as you left it: the bars, **Charts** or **Map**, the search, and the
table's page. Opening **Trips** from the menu starts with every trip.

### Find a selected trip in the chart

Select a trip in **Trip History** or on the map, and **Daily Driving** marks the
day, week, or month it started in: that bar keeps its full color with a tint
behind it, and the rest fade. Select more trips to mark each of their days. This
only marks the chart. It does not filter **Trip History**. Clear the selection to
bring every bar back.

## Energy Cost per Mile

**Energy Cost per Mile** is in the **Charts** dropdown on Trips. There is a card
too, which is not on the page unless you add it: edit the page and pick **Energy
Cost per Mile** from the sensor chips. To have it open the chart, set **Energy
Cost per Mile** as the card's **Linked chart**.

The card shows what the energy for your driving cost:

> energy used driving × average price paid ÷ miles driven

With kilometers chosen in **Settings > Units**, the card and chart say **Energy
Cost per km** and count in kilometers.

- **Average price paid** is the cost of your charging sessions divided by the
  energy they added, the same as in the **Charging Cost** chart. Free charging
  counts as a price of zero. Sessions with no cost are left out.
- When no session in the period has a cost, the last one before it sets the
  price, and the card's popup says so.
- Trips with no usable energy reading are left out of both the energy and the
  miles, so the miles here can be lower than in **Miles Driven**. Trips with a
  trailer count.
- The card shows a dash when there are no miles or no price. Its popup says
  which.

Open the card's info button for the miles, energy, and price behind the figure,
and for the cost per mile with energy used while parked added.

The chart has one bar per day, week, or month, and opens on **Week**. Energy
used while parked is stacked on driving. The total is above each bar, and the
cost of driving alone is under the date. Hover over a bar for the cost and
energy of each part, the miles driven, and the average price. Each bar uses the
price paid in its own period, or the last price before it. Parked energy is the
same as in **Phantom Drain**, and counts on the day the vehicle parked.

Parked energy belongs to no trip. With a tag filter on, or with trips selected,
only driving is counted. Selected trips use the average price of the whole date
range.

2026.12.12 and 2026.12.13 put the card on the default Trips page. Updating takes
it off again, unless you changed the page: then your layout stays as it is.

## Trip history

Type in **Search start, destination, or tag** to filter by where a trip started
or ended, or by a tag. **Rows** sets how many trips show per page. Press a column
header to sort every trip in the period by it, not only the page you are viewing.
Right-click the header row to hide or show columns until you leave the page. To
choose the columns (including **Average Speed**, **Top Speed**, **Driver**, and
**Battery Temperature**), their order, and the default sort for good, see
[Customize a table](./table-customization.md). A small trailer beside the drive
mode marks a trip driven with a trailer.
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
drive. The arrow beside the title returns to Trips. The chips at the top show:

- **Distance**, **Avg. Effic.**, **Avg. Speed** with the top speed beside it, and
  **Duration**.
- **Driver** and **Battery Temp**, when they are known. See
  [Driver, trailer, and battery temperature](#driver-trailer-and-battery-temperature).
- **Battery**, from the start of the trip to the end, and **Energy Used**. On
  trips with little else to show, the energy is the small figure on the
  **Battery** chip. When the vehicle was navigating, both also show how the
  drive compared with its plan. See [Planned and actual](#planned-and-actual).

Below them are:

- **Route Map** of the drive.
- **Drive Chart**, with power in kilowatts and speed. Where the vehicle sent no
  power readings, the power is worked out between battery-level updates and
  labeled as estimated; negative values are net regeneration.
- **Speed Histogram**, the approximate time spent in each speed band.
- **Temperature** readings during the drive: outside, cabin, driver setpoint,
  and the battery when the vehicle reported it. When the outside temperature is
  estimated, the page credits its source.
- **Elevation Profile** across the drive.
- **Tire Pressure** during the drive.

Moving over one of the charts marks the same moment on the **Route Map** and the
other charts. A chart with no readings for the trip says so instead of drawing
an empty plot.

Owners and managers also see a tag button beside the title. It opens a tag
editor for just this trip; save it with the save button. The trailer icon next to
it says whether a trailer was connected.

### Driver, trailer, and battery temperature

Rivian sends these only while Riviamigo is connected. Trips from before you
upgraded to a version that keeps them, and vehicles that do not report one, go
without that chip. The same goes for a drive made while the extended telemetry
connection was down. Once it is back, Riviamigo fills in the driver and the
trailer if neither has changed since before the drive, and otherwise leaves them
out rather than guess.

- **Driver** is the driver profile in use. Rivian tells Riviamigo that two
  profiles differ, not whose they are, so they start out as **Driver 1**,
  **Driver 2**, and so on. The pencil on the chip, or **Add name** while the
  driver has none, takes owners and managers to the names in **Settings >
  Vehicles**.
- **Trailer** is the trailer icon beside the title. It is orange when something
  was plugged into the trailer socket for at least half of the drive, and grey
  when nothing was or the vehicle did not say. A trip with a trailer is left out
  of your average efficiency, and its **Avg. Effic.** chip says so; see
  [Trips with a trailer](./efficiency.md#trips-with-a-trailer). A bike rack or
  cargo carrier with plugged-in lights can count as a trailer.
- **Battery Temp** is the average over the trip. Its popup has the coldest and
  hottest cell. A cold battery is a common reason for poor efficiency on a short
  winter trip.
- **Limited by cold**, a blue snowflake on the same chip, means the vehicle held
  back regen, acceleration, or power because the battery was cold. With less
  regen, it slows down less when you lift off the pedal. With less acceleration
  or power, it feels slower when you press the pedal hard. It clears as the
  battery warms up. The popup says this too, and lists how long each one was
  held back. Narrow chips show less of the label.

Owners and managers can correct the driver and the trailer. Select the name on
the **Driver** chip, which reads **Set driver** when none is known, or the
trailer icon, and pick another value. The change saves at once, and the chip's
popup or the icon's label says it was corrected by hand. To go back, pick **Use
what the vehicle reported**. You can also mark a trailer on an older trip that
has no report. Other members see the driver, and see the trailer icon only on a
trip with a trailer.

### Planned and actual

When the vehicle navigated somewhere, a small route icon on **Battery** and
**Energy Used** shows how the drive compared with what its planner expected.
**Distance** has one only when the distance was different too.

- **Battery** compares the level on arrival, in percentage points: **+1 pt** is
  70% where 69% was planned.
- **Energy Used** and **Distance** compare as a share of the plan: **−8%** is 8%
  less than planned.

Green is better than planned, red is worse, and grey is as planned. Distance is
always grey. Hover over the chip, or tap it, for the planned and actual figures
and when the plan was made.

The plan is the one in effect as the trip began, or the first one made during
it, and the comparison counts from that moment. For a plan made partway, the
actual figure in the popup is therefore smaller than the one on the chip. The
energy used is worked out from the change in battery level. A plan made while
parked often gets its energy figure only a few minutes after setting off; what
was used by then is added to it, so the planned energy covers the same drive.

The comparison covers the drive to the next stop. If the trip ended somewhere
else, or there are too few readings to tell, one chip shows the icon in grey
without a figure, and its popup has the plan and the reason. Riviamigo keeps
only these figures, never the destination or the route it planned.
