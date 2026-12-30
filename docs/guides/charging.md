---
title: Charging
description: Read the Charging page, open a charging session, correct its location or cost, and set how charging networks are priced.
slug: /using-riviamigo/charging/
sidebar_label: Charging
app_page:
  - charging
  - charging.session#session-details
  - settings.charging#charging-network-costs
---

# Charging

The **Charging** page lists every charging session Riviamigo recorded for the
selected vehicle and totals them for the period you pick. Open **Charging** in
the sidebar.

The date range picker at the top sets the period. With more than one vehicle, a
vehicle picker sits beside it. Charging is an editable dashboard, so you can
rearrange it like the others: see [Edit a dashboard](./dashboard-editing.md).

## What the page shows

From top to bottom:

- **Summary chips** for the period: **Sessions**, **Total Energy**,
  **Charges**, **Total Cost**, **Home Charging**, and **DC Fast Charging**.
- **Charging Connection** while the vehicle is plugged in. While it is
  unplugged, the same space shows **Charge Efficiency**, **Max Charge Limit**,
  **Max Charge Rate**, and **Avg / Session** instead. Those four cards leave
  the right half of the **Home Charging** row empty, so **Home Charging** and
  **DC Fast Charging** widen to share the whole row. If you put another card
  in that space, they keep the widths you gave them instead.
- **Charging Charts**, with a dropdown to switch between **Daily Charge
  Sessions**, **Charge Level**, **Energy Charged**, **Charging Cost**, and
  **DC Charging Curve Trend**. See [Charging charts](#charging-charts).
- **Charging Sessions**, the table of sessions in the period.

Select a day in **Daily Charge Sessions** to limit the table to that day. The
other bars dim, and a label above the table names the day.

Drag across several days to zoom in on them. The table then lists only those
days, and the label names them, such as **Dec 14 to Dec 17**. Select a bar while
zoomed to limit the table to that day, and select it again to go back to the
days you dragged across.

To show every session again, select the circle arrow in the chart's top right
corner. It clears both the zoom and the day. With another chart open, the circle
arrow is on the label instead.

Open a session and go back, with the orange arrow or your browser's back button,
and the page is as you left it: the days, the search, and the table's page.
Opening **Charging** from the menu starts with every session.

**Total Cost** adds up what the sessions cost. Its second line is the average
price per kWh for the date range, for example **$0.42/kWh avg**. It is worked
out the same way as the price below each bar in the **Charging Cost** chart:
total cost divided by energy, session fees included, counting only sessions that
have both a cost and an energy reading. With no such session, the line is left
off.

**Charging Connection** lists the charging status, **State of Charge** (the
battery level, as in the sidebar), and the other charging figures over a picture
of the vehicle.

**Total Energy** adds up the energy Rivian reports the charger delivered. Its
second line gives the part of it that went into the battery, for example
**Into battery 105.1 kWh**: Rivian's figure where it reported one, and the
estimate from the battery level for the other sessions. When any of that is
estimated, the line adds how much in kWh, for example **Into battery 105.1
kWh · 24.1 est.** When Rivian reported no delivered energy in the period,
**Total Energy** shows the estimate from the battery level instead.
**Charges** counts the sessions that added energy (see
[What counts as a charge](#what-counts-as-a-charge)), with the battery cycles the
period's energy adds up to (the energy into the battery divided by the pack's
capacity). The cycles are whole
numbers unless you set [Decimals](./sensor-chips.md#decimals) on the chip.
**Charge Efficiency**
is the energy that went into the battery divided by the energy delivered, over
the sessions where Rivian reported both. When no session in the period has
both, it shows a dash rather than a guess.

### What counts as a charge

A session counts when it added more than 0.01 kWh to the battery. A plug-in that
added nothing is left out of **Sessions**, **Charges**, **Avg / Session**, the
session counts in **Network Breakdown** and in the charts, and **Free
Sessions**. It still appears in the **Charging Sessions** table, and its cost and
energy stay in the totals. **Battery** counts charges the same way. A session
that has only just started is counted once it has added energy.

The cards **Energy Delivered** and **Into Battery** are also in a dashboard's
card picker when you edit it, if you want the two figures as their own cards.

**Sessions**, **Total Energy**, **Total Cost**, and **DC Fast Charging** open
a matching chart in **Charging Charts** when you select them. **DC Fast
Charging** opens **DC Charging Curve Trend**. You can change or remove those links:
see [Link a card to a chart](./dashboard-editing.md#link-a-card-to-a-chart).

### What the four cards mean

**Charge Efficiency**, **Max Charge Limit**, **Max Charge Rate**, and **Avg /
Session** cover the date range. Hover over one, or tap it on a phone, to see
where the number came from:

| Card | The popup shows |
|---|---|
| **Charge Efficiency** | The energy delivered, the energy into the battery, and the difference, over the sessions with both. |
| **Max Charge Limit** | The date and place of the newest session that used the highest limit in the range, and your current limit. |
| **Max Charge Rate** | The session it came from, its date, and whether it was AC or DC. |
| **Avg / Session** | The number of sessions, and the smallest and largest, each with its place and date. |

**Max Charge Limit** is not the limit set on the vehicle now: lowering the limit
does not change the card until the range holds no session that used a higher
one. **Avg / Session** leaves out sessions that added no energy, and its popup
says how many.

## Charging charts

**Energy Charged** and **Charging Cost** each draw one bar per day, week, or
month. Pick the period with **Day**, **Week**, and **Month** in the top right corner of
the chart. Your pick is saved to your account. To change the period a
chart opens with, edit the chart: see
[Default period](./chart-customization.md#default-period). Weeks start on
Sunday, and a session counts on the day it started.

**Energy Charged** shows the energy delivered, split into what went **Into
battery**, **Battery heating**, and **Vehicle use** while charging. Rivian does
not report that split for every session, so energy without one is shown whole as
**Not split**. Hover over a bar for each part, the number of sessions, and the
charge efficiency over the sessions where Rivian reported both figures.

**Charging Cost** shows what charging cost, split into **Home**, **Away AC**,
**DC fast**, and **Unknown**. Home is any session at a place of type **Home**,
whatever the charger. The total sits above each bar and the average price per
kWh below it. A session with no recorded cost adds nothing to the bar and is
left out of the average. A free session counts as a cost of zero. Hover over a
bar for a small table with the cost, energy, price per kWh, and sessions of each
group, and how many sessions had no cost. When the total holds
[session fees](./places.md#charging-rates), a line below it gives their sum and
the number of plug-ins they were charged for.

## Charging sessions

The table has a **Search location** box and a **Rows** control for the page
size. Press a column header to sort every session in the period by it. Right-click
the header row to hide or show columns until you leave the page, or choose the
columns, their order, and the default sort for good in **Settings > Tables** (see
[Customize a table](./table-customization.md)). On a narrow screen the table
becomes a list of cards. Select a session to open it.

**Delivered** is the energy Rivian reports the charger delivered. **Into
Battery** is how much of it went into the battery. When Rivian did not report
the battery share, **Into Battery** shows Riviamigo's estimate (the change in
battery level times the pack's capacity), marked **≈** (hover it for
**Estimated from battery level**), and **Delivered** stays empty unless Rivian
reported a total. While a session is still charging, **Delivered** shows what
this session has added so far, marked **Live**.

### Where the energy figures come from

Rivian reports a charge's energy in three places, and Riviamigo uses the first
that covers the session:

1. The vehicle's charge breakdown, the same split the Rivian app shows: energy
   delivered, energy into the battery, and energy used for battery and cabin
   heating. Whatever is left went to the rest of the vehicle while it charged.
   The vehicle counts these for the whole time it is plugged in, so when it
   tops up several times on one plug-in, each session gets only what it added.
2. Rivian's charging history, which gives the energy delivered for a whole
   plug-in. Riviamigo uses it only when that plug-in holds just this session.
3. The live charging session's total, while Riviamigo was connected during the
   charge.

The battery-level estimate is used only when none of these has a figure, and a
Rivian figure is never replaced by it. When there is no earlier breakdown
reading to count a session's rise from, Riviamigo checks the result against the
battery-level estimate and uses the next source if it is far larger. A session
without a figure is checked again for a few hours after it ends, since
Rivian's last reading and its charging history can arrive late. When you upgrade, sessions recorded
earlier get Rivian's figures from what Riviamigo already stored, a few batches
at a time after the app starts. Sessions recorded before the vehicle sent its
battery share keep a delivered figure without the split.

### AC or DC

Each session is AC or DC. While you charge, the vehicle tells Rivian which
kind of charger it's plugged into, and Riviamigo uses that whenever it has it.
For sessions from before that was recorded, Riviamigo goes by the charging
rate: AC can't charge faster than about 19 kW, so a session that averaged
20 kW or more is DC. That keeps a short top-up at a fast charger, where the
rate slows as the battery fills, from counting as AC. When the app starts it
corrects any finished session whose stored type disagrees with these rules.

## Session details

A session's page shows one **Energy** chip, **SoC** (the battery level at the
start and end), **Charging time**, and **Cost**. A chip with nothing to show
is left out instead of showing a dash. **Energy** is the energy Rivian reports
the charger delivered. Under it, **into battery** gives how much of that went
into the battery and its share, for example **into battery 8.1 kWh · 90%**.
When Rivian reported no delivered figure, **Energy** shows the estimate from
the battery level, marked **≈**, with **Estimated from battery level**
beneath. Hover the line beneath for anything that did not fit on it, such as
the range added. When Rivian reported the split, **Energy breakdown** lists how
much went into the battery, to heating, and to the rest of the vehicle, each
with its share of the total; it is left out when Rivian reported no split. The
**Session charging trace** follows. The trace plots each power reading as a point, the charge
rate as a line through them, and the battery level on the right axis. While the
vehicle is still charging, the page also shows live power, charge rate, time
remaining, and state.

The info button in the page's top right shows where the session's details
came from. The arrow beside the title returns to Charging.

### Corrections

Owners and managers of the vehicle see a pencil beside the title. It opens
**Corrections**, where you can change the two values Riviamigo works out on its
own:

- **Location** can be **Automatic**, a **Saved place** you choose (see
  [Places](./places.md)), or **No location**.
- **Cost** can be **Automatic**, **Free**, or **Manual**, with the amount in
  US dollars.

Select the save button to store them. **Restore automatic location** and
**Restore automatic cost** put a value back. Other members can see the
corrections but not change them.

## Charging network costs

**Settings > Charging** sets a cost policy for each charging network your
vehicle has used. A network appears there after a session records its name. Each
network is **Automatic** or **Free**. Marking a network **Free** recalculates
the automatic cost of its sessions; a cost you set on a single session always
wins. Changes are held until you save them in the bar at the bottom of the
page. Only the vehicle's owner or a manager can change a policy; other members
see it read-only.

Home sessions are priced from the electricity plan on your home place. Set it in
[Places](./places.md). A place's session fee is charged
[once per plug-in](./places.md#charging-rates), so correcting the cost of the
session that carries it moves the fee to the next session on that plug-in.

When a session's cost holds a fee, the **Cost** card shows the split under the
total, for example **$8.22 energy + $0.99 session fee**. A cost you entered by
hand has no split. Sessions from before Riviamigo recorded the split gain it
when their stored cost can be worked out again exactly; any other keeps its cost
and shows only the total, and its fee is missing from the **Charging Cost**
hover.
