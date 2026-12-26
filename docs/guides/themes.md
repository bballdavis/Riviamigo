---
title: Appearance and custom themes
description: Choose an account theme, customize chart colors, and work safely with Theme Studio revisions.
app_page:
  - settings.appearance
  - themes.editor#create-a-custom-theme
---

# Appearance and custom themes

Open **Settings → Appearance** to change how Riviamigo looks. Your choices are
saved to your account and follow you across supported browsers and devices.
You can also choose Light, Dark, or System directly from the desktop sidebar
or mobile menu, without changing your selected theme.

Appearance mode and theme are separate:

- **Light**, **Dark**, or **System** controls brightness. System follows the
  current device setting while keeping System saved to the account.
- **Classic**, **RAD**, or one of your private custom themes controls the color
  system, chart palette, and available brand treatment.

Riviamigo does not copy a previous browser's local theme setting into the
account. Before sign-in and after logout it uses Classic dark.

## Doors and tires on Overview

**Doors and tires on Overview** sets how the picture of your vehicle shows its
doors, locks, windows, and tires: **Corner chips** keeps every reading in view,
and **Labels when needed** uses words only when something needs attention. The
picture above each choice shows a vehicle with one window open. Save to keep
your pick; it follows your account. See
[Doors and tires](./vehicle-overview.md#doors-and-tires).

## Help links

**Show help links on pages** is off by default. Turn it on and save to add a
quiet **Help with this page** line, with an external-link icon, at the very end
of each page. It opens that page's guide on riviamigo.com in a new tab, at the
matching section where the guide has one. It does not appear in the sidebar or
anywhere else, and nothing is added while the switch is off. Unlike the theme,
this switch is saved for your user in the current browser, so set it on each
browser or installed app where you want it.

Self-hosters who publish their own copy of the guides can point the links at it
with the build-time `VITE_DOCS_BASE_URL`; see the
[environment variable reference](../environment-variables.md).

## Classic and RAD

The two built-in themes, each in light and dark mode, on the Overview
dashboard:

| | Light | Dark |
| --- | --- | --- |
| **Classic** | ![The Overview dashboard in the Classic theme, light mode](../assets/readme/overview-desktop-classic-light.webp) | ![The Overview dashboard in the Classic theme, dark mode](../assets/readme/overview-desktop-classic-dark.webp) |
| **RAD** | ![The Overview dashboard in the RAD theme, light mode](../assets/readme/overview-desktop-rad-light.webp) | ![The Overview dashboard in the RAD theme, dark mode](../assets/readme/overview-desktop-rad-dark.webp) |

On a phone:

| Classic, light | Classic, dark | RAD, light | RAD, dark |
| --- | --- | --- | --- |
| ![The Overview on a phone in the Classic theme, light mode](../assets/readme/overview-mobile-classic-light.webp) | ![The Overview on a phone in the Classic theme, dark mode](../assets/readme/overview-mobile-classic-dark.webp) | ![The Overview on a phone in the RAD theme, light mode](../assets/readme/overview-mobile-rad-light.webp) | ![The Overview on a phone in the RAD theme, dark mode](../assets/readme/overview-mobile-rad-dark.webp) |

## Create a custom theme

Choose **Create custom theme**, name it, and select Classic or RAD as its base.
Theme Studio has Interface, Charts, Brand, and Review sections. Missing values
always inherit from the base, so a custom theme can stay small and focused.

Saving creates a new immutable revision. Publishing makes that revision
selectable, but does not move an account already pinned to an older revision.
Use **Publish and apply** only when you want both actions together. Riviamigo
keeps up to 20 active custom themes per account.

The ordinary preview is scoped to Theme Studio. **Preview app** temporarily
applies the draft across the app in memory and displays a persistent preview
banner. Exiting, navigating away, logging out, or switching accounts restores
the saved account theme.

Critical text/surface contrast failures must be fixed before saving or
publishing. Chart contrast and distinguishability warnings are advisory because
chart context varies, but should be reviewed in both modes.

## Choose chart colors

Chart and widget editors share the same color field. Use one of the sixteen
ordered theme-series swatches for categorical data, choose a semantic/status
color, or open **Custom color**.

The custom picker starts with themed swatches and offers visual OKLCH controls.
Light and dark values are linked by default; unlink them to tune each mode or
copy one value to the other. Hex, RGB, HSL, and OKLCH inputs are also available.
Nothing changes until **Apply** is selected. Edited values are stored as a
canonical sRGB hex pair and stay literal when the account theme changes.

When a chart contains more than sixteen series, colors cycle and supported
renderers add line patterns so color is not the only differentiator.

## Brand asset status

RAD uses bright gold, vermilion, teal, and white with sixteen distinct chart
colors. Its new vector logo, wordmark, icon, and favicon stay sharp at every size.
Classic keeps its original artwork. Custom themes inherit their base theme's
artwork; custom brand-color editing is not available yet.
