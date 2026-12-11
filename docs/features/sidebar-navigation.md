---
layout: default
title: Sidebar Navigation
parent: Features
nav_order: 9
---

# Sidebar Navigation
{: .no_toc }

An optional application frame in the style of Splunk's Modern Navigation: a top
bar with your logo and site title, and a left-hand column listing every
published dashboard.

## Table of contents
{: .no_toc .text-delta }

1. TOC
{:toc}

---

## Overview

By default a dashboard page shows a breadcrumb bar and nothing else. With
`DASHPUB_NAV=sidebar` every page, the home page included, is drawn inside a
frame:

```
┌──────────────────────────────────────────────┐
│ logo │ site title                  hosted by │
├──────┬───────────────────────────────────────┤
│  ≡   │                                       │
│ Home │            page content               │
│ ...  │                                       │
└──────┴───────────────────────────────────────┘
```

- The column lists the dashboards in the order of `DASHPUB_DASHBOARDS`, each
  with a round badge carrying the first letter of its title. The current page
  is highlighted.
- The ≡ button hides the column; the choice is remembered in the browser.
- Below 768px the column is a drawer over the content and starts closed.
- The breadcrumb bar is not shown: the frame does its job.
- `?fullscreen=true` (kiosk mode) shows no frame at all.
- `?frame=false` hides the frame and nothing else: tabs and the tab rotator stay.
  Use it for screenshots and embeds.

The frame follows `DASHPUB_THEME` (`dark` or `light`). The top bar is black in
both, as in Splunk.

## Configuration

All settings are read by the server at run time; changing one needs a restart,
not a rebuild.

| Variable | Default | Meaning |
|---|---|---|
| `DASHPUB_NAV` | *(unset)* | `sidebar` turns the frame on. Anything else keeps the breadcrumb bar. |
| `DASHPUB_NAV_ACCENT` | `#5cc05c` | Colour of the rule under the top bar and of the current page's marker. One colour, or up to four separated by commas for a gradient, e.g. `#ED0080,#F99D1C`. Hex colours and colour keywords only. |
| `DASHPUB_NAV_GROUP_BY_TAG` | `false` | `true` puts the dashboards under headings taken from each dashboard's **first** tag (`name[first|second]` in `DASHPUB_DASHBOARDS`). |
| `DASHPUB_NAV_ICONS` | *(unset)* | Icons for the badges: `dashboard=Icon` pairs separated by commas, e.g. `sales=ChartColumn,about=InformationCircle`. `Icon` is a component name from [`@splunk/react-icons`](https://splunkui.splunk.com/Packages/react-icons) (about 730 to choose from). A dashboard with no icon, or an unknown name, keeps its letter. |
| `DASHPUB_NAV_LOGO_PATH` | *(unset)* | Path inside the container of one image (`.svg`, `.png`, `.jpg`, `.webp`) shown at the left of the top bar. Mount the file and point this at it. dashpub ships no logo. |

```yaml
services:
  dashpub:
    image: livehybrid/splunk-dashpub
    environment:
      DASHPUB_NAV: sidebar
      DASHPUB_NAV_ACCENT: "#ED0080,#F99D1C"
      DASHPUB_NAV_GROUP_BY_TAG: "true"
      DASHPUB_NAV_LOGO_PATH: /nav_logo.svg
    volumes:
      - ./my-logo.svg:/nav_logo.svg:ro
```

## Notes

- Dashboards are laid out in the space beside the column, so a dashboard with
  `display: auto` is about 136px narrower than without the frame.
- Screenshots taken of a page include the frame. A screenshotter that should
  capture the dashboard alone can request `?frame=false`.
- The list comes from `/api/dashboards`; nothing in the frame talks to Splunk.
