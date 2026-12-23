---
title: Places
description: Save the places you drive to, name them, and give them charging prices.
slug: /using-riviamigo/places/
sidebar_label: Places
app_page: settings.places
---

# Places

**Settings > Places** keeps the named places Riviamigo uses to label trips and
charging sessions, such as home, work, or a favorite charger. A place can also
carry charging prices, which is how Riviamigo costs sessions that happen there.

## Add a place

1. Type a **Place Name**.
2. Type an address in **Address Search** and select **Search**. Pick the right
   result from the suggestions. Riviamigo sends the address text to the
   configured geocoding provider only when you select **Search**, unless a
   self-hosted provider allows suggestions while you type. Address lookup follows
   the policy in [External connections](./external-connections.md).
3. Set the **Radius**, in feet or meters according to your
   [unit choice](./features.md#units). Charging sessions and trips whose
   location falls within the radius are labeled with the place.
4. Choose a **Place Type**: **Point of Interest**, **Home**, or **Work**.
5. Save with the bar at the bottom of the page.

## Charging rates

Turn on **Charging Rates** to price charging at the place. Choose a **Pricing
Type**:

- **Per kWh** uses one rate in dollars per kilowatt-hour.
- **Time-of-Use** uses periods that each have a label, a start, an end, and a
  rate. The periods must be contiguous and cover the whole day in the selected
  timezone.

You can also set a **Session Fee**, charged once per plug-in. Riviamigo prices
charging sessions that happen at the place with these rates. A cost you set by
hand on a session ([Corrections](./charging.md#corrections)) always takes
precedence.

A vehicle left plugged in tops itself up, and each top-up is its own session.
The fee goes to the first session of the plug-in that added energy and is priced
from these rates; later top-ups are charged for energy only. Unplugging and
plugging back in starts a new fee. Riviamigo tells the two apart from the
vehicle's cable status and, if it missed the cable coming out, from Rivian's
running energy total starting over. When it can't tell, each session gets the
fee.

## Manage saved places

**Saved Places** lists what you have saved, with a search box. Each row shows
whether it is **Home**, **Work**, or **POI**, and whether it has **Charging
Rates**. **Edit** loads the place into the form; **Delete** removes it.
