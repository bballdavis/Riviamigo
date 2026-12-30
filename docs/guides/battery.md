---
title: Battery
description: Read the Battery page, which shows battery health, capacity, charging totals, and long-term battery charts.
slug: /using-riviamigo/battery/
sidebar_label: Battery
app_page: battery
---

# Battery

The **Battery** page tracks the long-term condition of your Rivian's battery.
Open **Battery** in the sidebar.

The date range picker at the top sets the period. With more than one vehicle, a
vehicle picker sits beside it. Battery is an editable dashboard, so you can
rearrange it like the others: see [Edit a dashboard](./dashboard-editing.md).

## What the page shows

- **Summary chips**: **Battery Health**, **Estimated Degradation**, **Usable
  Capacity**, **Max Range**, **Charges**, **Charging Cycles**, **Energy
  Added**, and **Charge Efficiency**. Each is a [sensor chip](./sensor-chips.md)
  you can change. **Energy Added** and **Charging Cycles** count the energy
  that went into the battery: Rivian's figure where it reported one, otherwise
  the estimate from the battery level. **Charge Efficiency** is the energy that went into the
  battery divided by the energy delivered, over the charging sessions where
  Rivian reported both (see [Charging](./charging.md#where-the-energy-figures-come-from));
  without such a session it shows a dash.

  **Charges** counts charging sessions that added more than 0.01 kWh, over
  all time. Sessions that added none are left out, but still appear
  in the **Charging Sessions** table on [Charging](./charging.md#what-counts-as-a-charge).

  One charge cycle is one full battery's worth of energy. For example, four
  charges of 25% each make one cycle. **Charging Cycles** adds up those
  charges and shows whole cycles. To see part cycles, set
  [Decimals](./sensor-chips.md#decimals) on the chip.
- **Battery Charts**, with a dropdown to switch between **Battery Capacity by
  Mileage**, **Battery Health**, **Daily Phantom Drain**, **Projected Range by
  Mileage**, and **State of Charge**.

**Battery Health**, **Estimated Degradation**, **Usable Capacity**, and **Max
Range** are linked to their charts: click or tap one to show its trend in
**Battery Charts**. You can change those links or add your own. See [Link a card to a chart](./dashboard-editing.md#link-a-card-to-a-chart).

**Phantom Drain** is a separate page with its own guide: [Phantom Drain](./phantom-drain.md).
Open it from the **Phantom Drain** button at the top right of the Battery page,
or from the sidebar. With the sidebar expanded, it appears under **Battery**
while you are on Battery. With the sidebar collapsed to icons, hover over or
Tab to the Battery icon to open a small menu that lists **Battery** and
**Phantom Drain**; Esc closes it.

Riviamigo presents what Rivian reports and calculates. A reading Rivian has not
sent shows a dash rather than an invented value.
