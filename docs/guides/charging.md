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
  Sessions**, **Charge Level**, **Energy Charged**, and **DC Charging Curve
  Trend**.
- **Charging Sessions**, the table of sessions in the period.

Select a day in **Daily Charge Sessions** to limit the table to that day.
Select it again to clear the limit.

**Total Energy** adds up each session's energy: what Rivian reports was
delivered when it reported a figure, otherwise the estimate from the battery
level. Its second line, **Rivian delivered**, totals only the sessions Rivian
reported. **Charge Efficiency** is the energy that went into the battery
divided by the energy delivered, over the sessions where Rivian reported both.
When no session in the period has both, it shows a dash rather than a guess.
**Energy Delivered** and **Into Battery** cards with these totals can be added
to the page from the dashboard editor.

## Charging sessions

The table has a **Search location** box and a **Rows** control for the page
size. The column menu hides or shows columns. On a narrow screen the table
becomes a list of cards. Select a session to open it.

**Delivered** is the energy Rivian reports the charger delivered. **Into
Battery** is how much of it went into the battery. When Rivian did not report
the battery share, **Into Battery** shows Riviamigo's estimate (the change in
battery level times the pack's capacity), marked **est.**, and **Delivered**
stays empty unless Rivian reported a total.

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
Rivian figure is never replaced by it. When you upgrade, sessions recorded
earlier get Rivian's figures from what Riviamigo already stored, a few batches
at a time after the app starts. Sessions recorded before the vehicle sent its
battery share keep a delivered figure without the split.

## Session details

A session's page shows **Delivered**, **Into Battery** (with the session's
charge efficiency, or **Estimated from battery level**), **SoC** (the battery
level at the start and end), **Charging time**, and **Cost**. When Rivian
reported the split, **Energy breakdown** lists how much went into the battery,
to heating, and to the rest of the vehicle, with each share of the total. The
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
[Places](./places.md).
