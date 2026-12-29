---
title: Features
description: Review the dashboards, vehicles, telemetry, and workflows Riviamigo currently supports.
slug: /overview/features/
app_page:
  - ownership#ownership-costs
  - settings.ownership#maintenance-schedules
  - settings.units#units
  - settings.jobs#maintenance-jobs
---

# Features

Riviamigo is a private dashboard for the Rivian data you already have access to. It focuses on making that data useful on your own hardware.

- **Overview:** current battery, range, lock state, tire pressure, cabin and vehicle information, plus configurable charts. The overview's location map shows the current gear and speed along its bottom edge while driving, and "Parked" otherwise, with a charging indicator while plugged in. While the vehicle is navigating, the map also shows its planned route, stops, and arrival time, live and without storing them.
- **Battery and health:** battery history, state of charge, charging limits, and available health signals.
- **Charging:** charging sessions and energy history. A session runs from when power started flowing to when it stopped, so its charging time, average rate, and cost leave out time spent plugged in without charging. A session's page plots each power reading as a point, the charge rate as a line through them, and the battery level on the right axis; **Show readings** in its chart settings hides the points. Where the vehicle sent no power readings, the points are worked out from the battery level and labeled as estimates.
- **Trips and efficiency:** trip history, route context where available, mileage, efficiency trends, signed net power (direct when available or averaged from SoC updates), and route-aware estimated exterior temperature with explicit provenance.
- **Ownership** (preview, off until you turn it on in **Settings > Ownership**): what the vehicle has cost since purchase, on a month-by-month timeline, next to what other vehicles would have cost over the same miles.
- **External connections:** installation-wide remote, self-hosted, or disabled policies for weather, geocoding, basemaps, fuel prices, vehicle lookup, and other optional providers.
- **Dashboards:** every dashboard is a grid you can rearrange. Move and resize widgets, add sensor chips, charts, and panels from a catalog, build your own chips with formulas and templates, choose the Vehicle Overview's five stat rows, and show widgets only while the vehicle is plugged in or unplugged. See [Edit a dashboard](./dashboard-editing.md).
- **Chart smoothing:** every line chart has one **Smoothing** slider in its chart settings. **Off** joins the recorded values with straight lines, **Curve** rounds the line through the same values, and the time windows from **15 min** to **7 days** average the values over that window. Only the drawing changes: your recorded data stays as it is, the line still starts and ends on real values, and a total such as mileage is never drawn going down.
- **Accounts:** the first account owns the instance; owners can create activation links for other people they choose to invite. Each invitation can allow password sign-in, SSO, or both, according to the site's available methods. During invitation, an owner can assign any number of vehicles, including none; the invited account receives viewer access for every selected vehicle after activation.
- **Demo vehicles:** administrators can create an R1T, R1S, or R2 with a realistic rolling 14-day history, including sparse telemetry, trips and maps, stored weather, charging sessions and a DC curve, software and battery history, health signals, and phantom-drain periods. No Rivian credentials or optional provider calls are required. Existing R2S demo records are renamed to R2 in place during migration, preserving their history and memberships.

The exact information Rivian exposes can change, and a sleeping vehicle may not update immediately. Riviamigo presents what it receives rather than inventing missing values.

## Saving settings

Changes in **Settings** are held until you save them. As soon as you change something, a bar appears at the bottom of the page with **Save** and **Discard**; **Save** stores every change on the page at once, and **Discard** puts everything back. On a computer, Ctrl+S (Cmd+S on a Mac) also saves. If you switch to another Settings section, another vehicle, or another page with changes still unsaved, Riviamigo asks whether to save or discard them first. Theme and map style changes preview immediately and return to your saved choice if you discard them. Actions such as creating an API key, deleting a place, running a backup, or testing a connection still happen as soon as you press them.

## Searching settings

The search box at the top of **Settings** looks through every control on every section you can open: switches, fields, pickers, buttons, and cards, not only section names. Type a few words (for example `time zone`, `s3 bucket`, or `home assistant token`); results are grouped by section and match names, descriptions, and related words such as `tz` or `mph`. Press **/** anywhere on the page that is not a text field to jump to the box.

Use the Up and Down arrow keys to move through the results, **Enter** (or a tap) to go to one, and **Esc** to clear the box. Choosing a result opens its section, scrolls to the control, puts the keyboard focus on it, and outlines it for a moment; if you have unsaved changes, Riviamigo first asks whether to save or discard them, exactly as when you switch sections yourself. Search only offers what you can see: Backups, installation-wide jobs and connection policy, shared dashboard and chart defaults, and Authentication appear only for administrators (Authentication for the owner account). When a control is not on screen right now (for example custom unit choices while a preset is selected), search takes you to the nearest control and says so.

## Units

**Settings > Units** chooses **Imperial**, **Metric**, or a **Custom** mix of distance, speed, temperature, pressure, altitude, and place-radius units. The choice is saved to your account, not the device, and applies everywhere: dashboard tiles, every chart's values, axes, and tooltips, trip and charging details, vehicle health, ownership, and raw telemetry. Each browser and installed app loads it when you sign in, and signing in as another account switches to that account's units. A chart's manual axis range is shown in your units and keeps covering the same span if you switch later. Efficiency follows the **Efficiency display** choice in the same section (distance per energy or energy per distance) on tiles and the efficiency charts; other charts that plot efficiency keep watt-hours per distance and change only the distance unit. The efficiency button on the dashboard pages switches only the device you use it on.

## Ownership costs

**Ownership** starts every vehicle at its purchase price and adds costs as they land. Every Ownership setting lives in **Settings > Ownership**, which the settings button on the page opens. It is split into sections: **Purchase and value** (purchase price, delivery date, odometer at delivery, resale value), **Running costs** (insurance and other monthly costs, tire set cost, a flat gas price), **Projection** (how many years the Project view covers), and **Maintenance schedules**. Changes are held until you press **Save** in the bar at the bottom of the page, which saves every section together; **Discard** puts them back. Resale value, monthly insurance, tire cost, and a flat gas price are optional and replace the built-in estimates when set. **Projection** sets how many years the **Project** view covers from the delivery date (5 when left blank, up to 20). A resale value is taken as what the vehicle is worth today, and later years depreciate from it. Home and DC fast charging are costed separately: each uses what your own priced sessions of that kind cost, so a session without a price is charged at your home rate or your fast-charging rate rather than one blended average. Fast charging means DC sessions: those typed DC by Riviamigo or by Rivian, and those Rivian billed on a DC-only network such as Superchargers or the Rivian Adventure Network, even a slow top-up whose peak power looked like Level 2. Rivian's Level 2 Waypoints chargers count as Level 2. A vehicle manager can edit these values; other members can view the page and try comparisons without saving them.

- **Your vehicle** takes its total miles from the odometer: today's reading minus the reading at delivery (zero unless you enter one). A month whose drives carry odometer readings takes its miles from them; the rest of the total is spread over the months that fall short of your average. Charging costs what your recorded sessions cost: home sessions are priced by the electricity plan on your home place (set it in **Settings > Places**) and fast sessions by what the network billed. A session without a price, such as an older one Rivian reported without a location, uses your average for its kind. Only months before your first recorded session, and months after today in the **Projected** view, are priced by the mile, from the months the odometer covers in full. Months after today follow the pace of your last year of odometer readings once they span three months, and your average since delivery until then; the **Odometer** tile shows the current reading, or in the **Project** view where that pace takes it. If your charging before tracking began covers far fewer miles than the odometer moved, the page suggests the odometer reading at delivery that would explain it. Without a delivery date the ledger starts at the first recorded drive or charge and counts recorded drives only. Months before tracking began and months after today are shaded as **Estimated** or **Projected**.
- **Compared vehicles** are driven the same miles in the same months. Gas and hybrid vehicles pay that month's U.S. average pump price; electric vehicles pay what your charging cost per kWh that month, home and fast together, so they share your charging habits; projected months use the rate from the months the odometer covers in full. An electric vehicle's rated consumption is also adjusted for how you drive: the energy your Rivian has taken from the wall per mile over the months the odometer covers in full is compared with its own EPA rating, and the other vehicle's rating is raised or lowered by the same share (never below 80% or above 150% of its rating, and only once 500 miles of charging are recorded).
- **One-time costs** come from each vehicle's maintenance schedule and appear as steps in the line when an item falls due. Each item (an oil change, a filter, brake fluid, spark plugs, brake pads, a set of tires) is due at its mileage interval or its time interval since it was last done, whichever comes first.

### Maintenance schedules

**Settings > Ownership** starts with **Show Ownership**, which hides or shows the Ownership page for your own account. Ownership is in preview, so it is off until you turn it on; turning it off again keeps your saved prices and schedules. Below it, the maintenance schedules list the schedule behind every vehicle on the Ownership page: your Rivian, each built-in comparison vehicle, and any vehicle you added. The built-in schedules follow each manufacturer's published intervals where one exists, such as Rivian's 9,000-mile tire rotation and three-year brake fluid, Toyota's 10,000-mile or 12-month oil service, or BMW's spark plugs every sixth oil service. Brake pads and tires, which have no fixed interval, use typical service life for that kind of vehicle; electric vehicles regenerate most of their braking, so their pads last far longer. Tire life follows what owners report for the vehicle (a Tesla Model Y set lasts about 18,000 miles), and every set is also replaced after six years however few miles it has covered. Costs are typical U.S. dealer or independent-shop prices.

Each item shows how often it falls due at your own monthly mileage, what that costs a year, and how many times it has fallen due so far with when it is next due. The **To Date** view counts only items that have already fallen due, so at low mileage a change to a long interval shows up in **Project** first. Change any interval or price, add or remove items, or reset a vehicle to its built-in schedule. Schedule edits are saved per vehicle with the rest of the page's changes, and the tire set cost under **Running costs** sets the tire price on your own vehicle's built-in schedule.
- **To date** runs from the delivery date to today. **Projected** runs to the end of the projected ownership period. Both open with the month readout on today; drag the slider or tap the chart to inspect another month, and **Back to today** returns to it.

Eight reference vehicles are built in: Kia EV9, Tesla Model Y, Chevrolet Tahoe, BMW X7, Porsche Cayenne, Range Rover, Toyota Camry Hybrid, and Toyota Prius. Their prices, fuel economy, depreciation, and maintenance figures are typical U.S. estimates, not quotes. **Add a vehicle** searches fueleconomy.gov by year, make, and model for fuel economy, or accepts figures entered by hand; you supply the price. Amounts are in U.S. dollars and distances in miles.

Fuel prices and vehicle search are optional [external connections](../guides/external-connections.md). With **Fuel prices** disabled, months already stored keep their price and the rest use your flat gas price. With **Vehicle lookup** disabled, vehicles can still be added by hand.

## Import history

**Settings > Import history** brings earlier vehicle history into Riviamigo from the Home Assistant Rivian integration or from a CSV or JSON file, fills the same telemetry Riviamigo collects, and can be undone one import at a time. Owners and managers can use it. See [Importing history](./importing-history.md).

## Maintenance jobs

**Settings > Jobs** shows the background work Riviamigo does on its own and the repairs you can run without a terminal. Each job shows its status, when it last ran, and what that run did.

### Site-wide jobs

Site-wide jobs cover every vehicle, so only admins see this section.

**Automatic** jobs run on their own schedule:

- **Location and weather catch-up** runs every 6 hours, and once when Riviamigo starts. It fills in missing coordinates, saved places, and street addresses for trips and charging sessions, up to 100 addresses per pass, then queues a weather lookup for every trip without an outside temperature, including trips whose earlier lookup failed. **Run now** starts a pass straight away; a scheduled pass is skipped while yours is still going. Addresses and weather are looked up only when those services are turned on in **Settings > External Connections**. The result counts the trips and charging sessions newly matched to a saved place, the addresses filled, and the weather lookups queued, and names any step it couldn't finish.
- **Weather lookups** works through the queued weather lookups one at a time and retries failed ones. Its row shows how many are waiting and how many finished in the last day. It shows **Paused** when the weather service is turned off or has reached its daily limit.
- **Scheduled backups** shows the backup schedule and how the latest scheduled backup went. Change the schedule, back up now, or restore in **Settings > Backups**.
- **Security log cleanup** runs daily and removes security log events older than a year.

**Manual** jobs are repairs to run after an update that changes how something is calculated:

- **Recalculate charging costs** prices every vehicle's charging sessions again with their current cost profiles, charging-network settings, and any corrections you made. Costs are normally worked out once, when a session ends or when you edit a cost profile; run this after an update that changes how costs are calculated, so older sessions pick up the fix.
- **Trim charging sessions to active charging** checks every vehicle's finished charging sessions against their power readings and battery level, and moves each session's start and end to when power actually flowed. An end moves only when a later reading shows charging had stopped, and a start only when the battery was seen idle before charging began; when the readings can't tell, the session is left as it was. New sessions are checked when they end. Older sessions are checked when a vehicle's data collection starts, up to 1,000 per vehicle each time, so a vehicle that is paused or not collecting is checked only when you run this job; run it also to check every session again. A session is only ever shortened, and the start and end the charging tracker first recorded are kept.
- **Recalculate trip energy** works out every trip's energy use and efficiency again from its starting and ending battery levels, the same way new trips are calculated.

### Vehicle jobs

Pick a vehicle from the list to see its jobs. Only the vehicle's owner or manager can start one; other members can see them.

- **Charging history backfill** downloads the vehicle's full charging history from Rivian and merges it with the sessions Riviamigo recorded. Charges Rivian assigns to another vehicle on your account are left out, and so are Rivian Wall Charger charges that no vehicle reported, such as a non-Rivian EV sharing the charger. Running the backfill also removes such sessions that earlier versions added from Rivian's history, along with any corrections you made to them. If an earlier version had folded one of this vehicle's own charges into such a session, the backfill adds that charge back from Rivian's history without those corrections. Sessions the vehicle recorded itself are never removed.
- **Recover missed charging sessions** adds sessions that the vehicle's charging telemetry shows but Riviamigo never recorded, and closes a session left open when Riviamigo restarted during a charge. It only adds sessions where nothing is recorded and only fills in values an open session is missing: it never changes, merges, or removes a recorded session or your corrections. Charges that ended in the last two hours are left for the normal charging tracker.

## Vehicle images

Settings, Overview, Charging, and Vehicle Health use artwork associated with the
specific vehicle in your Rivian account, including its paint color when Rivian
provides it. Images for another vehicle or an unassigned preorder are not used.
While artwork is loading, unavailable, or being repaired, supported models show
a packaged model-specific image. These fallback images have a fixed paint color,
so they may not match your vehicle's actual color.

Newly delivered vehicles and preorders may not have vehicle-specific artwork in
Rivian yet. In that case the vehicle keeps the packaged image, its artwork
status explains that Rivian has no artwork for it yet, and Riviamigo checks
again about every 12 hours without reporting a Rivian account error.

## Exploring demo vehicles

Open **Settings > Vehicles**, choose **Demo Vehicle**, and select a model. Creating a model that already exists returns the same vehicle without changing its name, sharing, preferences, or dashboards. Demo vehicles are marked **Demo data** and use the same dashboards as connected vehicles, but remote commands, schedules, Rivian login repair, and remote artwork repair are not simulated.

An administrator can use **Refresh Demo Data** on a demo vehicle card to replace its illustrative history with a fresh window ending at the current time. The confirmation describes what will be replaced. Refresh preserves membership, default selection, sharing, display name, user settings, and dashboard customizations. New and refreshed demos end in connected standby so the Charging page shows its connection card without simulating an active charging rate or time-to-full. Demo weather and locations are examples only and are not current-condition claims.
