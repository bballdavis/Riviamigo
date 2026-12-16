---
title: Raw data
description: Capture what Riviamigo receives from Rivian, search stored telemetry, and inspect retained Rivian events when troubleshooting.
slug: /using-riviamigo/raw-data/
sidebar_label: Raw data
app_page: settings.raw
---

# Raw data

**Settings > Raw Data** is for troubleshooting. It shows what Riviamigo stored
and received from Rivian, so you can check a reading or give a maintainer
something concrete when a value looks wrong. Ordinary use never needs it.

## Ingestion capture

Owners and managers of a vehicle see **Ingestion capture**. It is not offered
for demo vehicles. Select **Start capture** for a vehicle, reproduce the
problem, and select **Stop**. A capture records what Riviamigo receives from
Rivian for up to one hour, including decoded values and ingestion decisions.
**Download** prepares one file to share. A capture never includes coordinates,
credentials, the VIN, or vehicle names, and it is deleted 24 hours after it
stops. Each vehicle keeps only its latest capture; **New capture** replaces it
after you confirm. See
[Investigate missing readings](./extended-vehicle-telemetry.md#investigate-missing-readings)
for what to capture and how to share the file.

## Telemetry Explorer

**Telemetry Explorer** searches the stored, normalized telemetry for one
vehicle. Choose the **Vehicle** and a **Timeframe** (**Last 24 hours**, **Last 7
days**, **Last 30 days**, or **All stored telemetry**), and use **Search fields
or values** to narrow it.

- The summary tiles show **Stored samples**, the **Latest sample**, when
  **History starts**, and how many **Fields populated**.
- **Telemetry density** plots bucketed lanes of the selected timeframe, so long
  history stays light. Choose a bounded timeframe to see it.
- **Field coverage** groups the fields Rivian supplied. Select one to filter
  the records to those that include it, and **Clear field** to undo it.
- **Records** lists the samples. Select one to compare its normalized fields.

Values follow your [unit choice](./features.md#units).

## Inbound Rivian events

Owners and managers can also open **Inbound Rivian events**, the exact payloads
Riviamigo received. They are kept for 7 days and their contents can change
without notice. Filter by **Event type**, select an event to read its payload,
and copy it from the button on the payload.

## Collector diagnostics

Administrators also see **Collector diagnostics**. **Show diagnostics**
expands the extended collector's state, the last meaningful frame it received,
decode errors, and the last 24 hours of payload and write counts. **Refresh**
reloads them.
