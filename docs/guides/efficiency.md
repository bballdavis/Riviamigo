---
title: Efficiency
description: Read the Efficiency page, compare consumption by trend, temperature, drive mode, tag, speed, and trip length, and filter it by trip tags.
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

- **Summary chips** for the period: **Avg Efficiency**, **Overall
  Efficiency (incl. parked)**, **Efficiency Without Regen**, **Miles Driven**,
  **Avg Speed**, and **Avg Outside Temp**. Avg
  Efficiency counts the battery energy a drive used per distance, after
  regenerative braking put some back. Efficiency Without Regen adds that
  regenerated energy back, so it shows what the driving itself took: see
  [Efficiency without regen](#efficiency-without-regen). The outside
  temperature is an estimate along each trip's route.
- **Efficiency Charts**, with a dropdown to switch between **Efficiency
  Trend** (each trip's efficiency with a rolling trend), **Efficiency by
  Temperature**, **Efficiency by Drive Mode**, **Efficiency by Tag**,
  **Efficiency by Speed**, and **Efficiency by Trip Length**.

Efficiency counts only trips with enough battery data to estimate it, so a trip
without an estimate is left out of the averages. Hover over a card with a small
"i", or tap the "i", to see what the figure means in your units and how many
miles are behind it.

### Trips with a trailer

Towing can double what a drive uses, so trips with a trailer connected are left
out of Avg Efficiency, Efficiency Without Regen, the trend, and the temperature,
speed, and trip length charts. They still count in **Miles Driven**,
**Avg Speed**, and **Overall Efficiency**, which covers all the energy used. When a period has
towing trips, the popup on **Avg Efficiency** says how many miles were
left out and what they averaged. In **Efficiency by Drive Mode**, the
**Towing** row keeps its trips.

To see towing trips in the charts, tag them and filter by that tag: a trip tag
filter shows exactly the trips you picked, trailer or not, and so does selecting
trips on the **Trips** page. If the vehicle got it
wrong, such as a bike rack with plugged-in lights, correct the trip on
[its page](./trips.md#driver-trailer-and-battery-temperature).

Every chart follows the page's date range, trip tag filter, and units. The info
icon beside the chart dropdown explains how to read the chart you have open.

### Efficiency without regen

**Efficiency Without Regen** covers the same trips as **Avg Efficiency**,
so the gap between the two is the energy that braking put back. A trip without
a regen reading counts with nothing added.

Many vehicles don't report regen. When no trip in the period has a reading, the
card shows a dash, and its popup says that the vehicle hasn't reported regen.

### Average speed

**Avg Speed** is the distance driven divided by the total trip time, stops
included, so it is lower than your cruising speed. It counts every trip in the
period, with or without a trailer, and matches the average in the **Speed**
popup on Overview for the same dates. Select the card to open **Efficiency by
Speed** and see how that speed compares with others. With no trips in the
period, it shows a dash.

## Overall Efficiency

The other figures on this page count driving only. **Overall Efficiency (incl.
parked)** counts all the energy that left the battery in the period: driving,
heating or cooling before a drive, Gear Guard, and the slow drain while parked.
It is the number to use for what your miles really took.

It looks worse than **Avg Efficiency**, and the less you drive the bigger
the gap, because parked energy is spread over fewer miles. Hover over the card,
or tap it, for the energy used and the miles behind the figure.

Riviamigo works it out from the energy that went into the battery while charging
and the change in battery level from the start of the period to the end. The
card shows a dash when the period is shorter than two days, when too little was
driven or used to say anything, and while a trip tag filter is on, because
parked energy belongs to no trip.

If Riviamigo was not collecting for a while and the vehicle was driven, those
miles are missing, although Rivian still reports the charging. Riviamigo spots
this from the odometer and leaves the whole gap out, its energy included, so the
card describes only the time it recorded.

## Efficiency Trend

**Efficiency Trend** shows each trip's efficiency as a point, with a line for
the distance-weighted average of the trips in the 7 days up to it, so a long
trip counts for more than a short one. The line also counts trips from before
the start of the date range, so it starts at its full average. To average over
24 hours or 30 days instead, edit the chart and change **Rolling average**:
see [Chart customization](./chart-customization.md#efficiency-trend-rolling-average).
The setting changes only this chart; the summary chips keep using the date range
alone.

## Reading the grouped charts

**Efficiency by Temperature**, **Efficiency by Drive Mode**, and **Efficiency
by Tag** put each group of trips on its own row. Each bar is sized against the
largest value shown, not a fixed scale, so read the number beside it for the
actual efficiency. A single full bar just means every trip in the range falls
into one group, which is common in the first days or with a short date range.

Each row's efficiency is weighted by distance, so a long drive counts for more
than a short one. The trip count and distance beside a row show how much
driving it rests on.

**Efficiency by Temperature** has a second view. The two icons beside the info
icon switch between **Bar chart** and **Bar + line chart**. The second shows the
distance driven in each temperature band as bars, on the left axis, and the
band's efficiency as a line, on the right axis, from cold to warm. The figures
are the same in both. A band with no trips leaves a gap in the line. Your pick
stays when you change the date range or leave the page and come back, until you
reload it. To change the view the chart opens with, see
[Default view](./chart-customization.md#default-view).

## Efficiency by Speed and Trip Length

These two charts answer how much speed costs and how much short trips pull
your average down. Each band's bar is the distance you drove in it, on the left
axis, and the line is that band's distance-weighted efficiency, on the right
axis. Hover over or tap a band to see its efficiency, distance, and trip count.
A band with little distance behind it is less reliable than one with hundreds
of miles. A band with no trips has no bar and leaves a gap in the line; it is
never shown as zero.

- **Efficiency by Speed** groups trips by average speed: the trip's distance
  divided by its duration, stops included (the same average speed the
  Temperature chart shows).
- **Efficiency by Trip Length** groups trips by distance. Its bands are
  narrow for short trips, where warming the battery and cabin weighs most, and
  wider for long ones, where the curve flattens.

Each band includes its lower edge, so a trip averaging exactly 10 mph is in
10-20. Speed bands follow your speed unit and length bands your distance
unit:

| Chart | Miles | Kilometers |
|---|---|---|
| Speed | 0-10, 10-20, and so on to 70-80, then 80+ mph | 0-15, 15-30, and so on to 105-120, then 120+ km/h |
| Trip length | under 1, 1-3, 3-5, 5-10, 10-25, 25-50, 50-100, 100+ mi | under 2, 2-5, 5-10, 10-15, 15-40, 40-80, 80-160, 160+ km |

Highway trips tend to be both faster and longer, so the two charts overlap.
Neither one alone proves what made a trip efficient; look at them side by
side.

## Filter by trip tags

The funnel button beside the date range opens **Trip tags**. Choose one or more
tags to see only the trips that have them. **All** requires every chosen tag and
**Any** requires at least one. **Untagged** shows trips with no tag, and **Clear
filters** resets the filter. The filter is part of the page address, so a
filtered view can be bookmarked.

Tags are created and assigned on [Trips](./trips.md#tags).
