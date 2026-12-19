---
title: Efficiency
description: Read the Efficiency page, compare consumption by trend, temperature, drive mode, and tag, and filter it by trip tags.
slug: /using-riviamigo/efficiency/
sidebar_label: Efficiency
app_page: efficiency
---

# Efficiency

The **Efficiency** page shows how much energy your drives use. Open
**Efficiency** in the sidebar.

The date range picker at the top sets the period. With more than one vehicle, a
vehicle picker sits beside it. Next to them, the efficiency button switches
between distance per energy and energy per distance on this device. It is
hidden when you use a custom unit mix; change the default in
[Units](./features.md#units). Efficiency is an editable dashboard, so you can
rearrange it like the others: see [Edit a dashboard](./dashboard-editing.md).

## What the page shows

- **Summary chips** for the period: **Avg Consumption (net)**, **Miles
  Driven**, **Avg Consumption (gross)**, and **Avg Outside Temp**. Net
  consumption is the battery energy a drive used per distance, after
  regenerative braking put some back. Gross consumption adds that regenerated
  energy back, so it shows what the driving itself took. The outside
  temperature is an estimate along each trip's route.
- **Efficiency Charts**, with a dropdown to switch between **Efficiency
  Trend** (each trip's efficiency with a rolling trend), **Efficiency by
  Temperature**, **Efficiency by Drive Mode**, and **Efficiency by Tag**.

Efficiency counts only trips with enough battery data to estimate it, so a trip
without an estimate is left out of the averages.

## Efficiency Trend

**Efficiency Trend** shows each trip's efficiency as a point, with a line for
the distance-weighted average of the trips in the 7 days up to it, so a long
trip counts for more than a short one. The line also counts trips from before
the start of the date range, so it starts at its full average. To average over
24 hours or 30 days instead, edit the chart and change **Rolling average**:
see [Chart customization](./chart-customization.md#efficiency-trend-rolling-average).
The setting changes only this chart; the summary chips keep using the date range
alone.

## Filter by trip tags

The funnel button beside the date range opens **Trip tags**. Choose one or more
tags to see only the trips that have them. **All** requires every chosen tag and
**Any** requires at least one. **Untagged** shows trips with no tag, and **Clear
filters** resets the filter. The filter is part of the page address, so a
filtered view can be bookmarked.

Tags are created and assigned on [Trips](./trips.md#tags).
