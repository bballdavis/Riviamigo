---
title: Phantom Drain
description: Read the Phantom Drain page, which shows how much charge your Rivian loses while parked, and how Rivian's Parked Energy differs from Riviamigo's estimate.
slug: /using-riviamigo/phantom-drain/
sidebar_label: Phantom Drain
app_page: battery.phantom-drain
---

# Phantom Drain

Phantom drain is the charge your Rivian loses while it sits parked. The
Phantom Drain page shows how much it lost, when, and how fast.

Open **Battery** in the sidebar, then choose **Phantom Drain** from the button
at the top right of the Battery page. It is at `/battery/phantom-drain`, the
only page nested under another page. With the sidebar expanded, the entry
appears under **Battery** while you are on Battery or Phantom Drain. With the
sidebar collapsed to icons, hover over or Tab to the Battery icon and a small
menu lists **Battery** and **Phantom Drain** from any page.

The date range picker at the top sets the period. With more than one vehicle,
a vehicle picker sits beside it.

## What the page shows

From top to bottom:

1. **Parked Energy** (Rivian reported)
2. **Riviamigo battery-change estimate** tiles
3. The **chart**
4. The **parked-periods table**

### Parked Energy

This panel shows Rivian's own accounting of the energy your vehicle used while
parked. It appears only while the optional extended telemetry collector is
running for the vehicle. See
[Extended Vehicle Telemetry](./extended-vehicle-telemetry.md). Without it, the
page starts at the estimate tiles.

Select the title row to open or close the panel, with a click, a tap, Enter, or
Space. The arrow at its right end points down while the panel is closed and up
while it is open, and you can close the panel whatever it is showing.

The panel starts closed when Rivian reports no energy used and no range impact,
and open otherwise. Once you have opened or closed it, your browser remembers
that for your account and uses it the next time. Picking another window never
opens or closes it. While it is closed, the title row says what was used in the
window you last picked, that nothing was used, or that there is no Rivian data
yet.

Inside, use the switch to choose **Since parked**, **8 hours**, or **24 hours**.
A window Rivian has not reported yet is greyed out. The panel shows:

- **Energy used**, **Duration**, and **Range impact** for the window.
- A bar split into **Vehicle systems**, **Climate**, **Gear Guard**, and
  **Outlets**, with the energy for each.
- When Rivian last updated it, and when the vehicle parked. The parked time
  comes from the **Since parked** reading, so it is the same in every window. It
  is left out when that reading did not arrive with the one shown.

If the collector has not received a reading yet, opening the panel explains how
to start the collector.

### Riviamigo battery-change estimate

Four tiles summarize the parked periods in the date range:

| Tile | What it shows |
| --- | --- |
| **Max drain rate** | The fastest loss in any one period, in percent per hour. |
| **Avg sleep** | How much of the parked time the vehicle spent asleep, with the **State coverage** behind that number. |
| **Energy drained** | Energy lost across all periods, in kWh. |
| **Avg drain rate** | Total battery percent lost divided by total parked hours. |

### Chart

The chart is the same kind of chart widget as on the other pages. It opens on
**Daily Phantom Drain**. Use its dropdown to switch to other battery charts.
The sliders button opens **Chart settings**.

The star beside a chart in the dropdown makes it the default for this page. The
page keeps its own favorite. It does not share one with the chart on the
Battery page. Click the filled star to clear it. See
[Edit a dashboard](./dashboard-editing.md#chart-widgets).

Each bar is one day, and the axis names days by date, such as "Dec 15". A
day's bar is stacked: every park that day is its own segment. A window shorter
than a day, such as the last 12 hours, shows that one day. Hover or tap a bar to
see:

- Each park by its time range, such as "Parked 9:55 PM–Dec 14, 7:10 AM". A
  date appears on any end that falls outside that day.
- **Daily average rate**, in percent per hour.
- **Parked time**, in hours.
- **Parked periods**, the number of parks that day.

Neighbouring parks in a bar alternate between two colors, violet and sky by
default, so each park is easy to tell apart. To pick your own pair, open
**Settings > Charts**, edit **Daily Phantom Drain**, and set **Park color A** and
**Park color B** under **Curves**. See
[Phantom drain park colors](./chart-customization.md#phantom-drain-park-colors).
The hover tooltip's color swatches follow your choice.

With a mouse, drag across several days to zoom in on them. The parked-periods
table below then lists only the parks that touch those days, and a label beside
the row count names them. The circle arrow on the chart shows every day again.
The four tiles keep covering the whole date range.

Days split at midnight in the Riviamigo time zone (an administrator sets it
under **Settings > Units > Time zone**), not your browser's. A park that runs past midnight is divided
between the two days in proportion to the time on each. Only validated parks
count.

### Parked-periods table

The table lists each parked period in the date range. Columns include **Start**,
**Dur**, **Sleep**, **SoC**, **SoC Diff**, **Drain / h**, **Range**, and
**kWh**. Right-click the header row to add **End**, **Power**, **Range / h**,
**State Coverage**, or **Reason** until you leave the page, or set the columns,
their order, and the default sort for good in **Settings > Tables** (see
[Customize a table](./table-customization.md)).

Search the table, choose 15, 25, 50, or 100 rows per page, and page through
with **Prev** and **Next**. Press a column header to sort every period in the
range by it. Hover a column's info mark for what it means.

On a narrow screen, the table becomes a list of cards, one per period.

## Parked Energy and the estimate are separate

The two sections answer the same question in different ways, so their numbers
will not match.

| | Parked Energy | Battery-change estimate |
| --- | --- | --- |
| Who works it out | Rivian | Riviamigo |
| Based on | The vehicle's own energy accounting | Changes in state of charge across a validated parked period |
| Windows | Since parked, 8 hours, 24 hours | The date range you pick |
| Breaks down by system | Yes | No |
| Needs | The extended telemetry collector | Normal telemetry only |

Riviamigo never fills in one from the other. If the collector is off or Rivian
has not sent a breakdown, the estimate still works.

## Editing this page

Phantom Drain is not an editable dashboard. It has no edit pencil and no
widgets to move. See [Edit a dashboard](./dashboard-editing.md#pages-you-cannot-edit).
