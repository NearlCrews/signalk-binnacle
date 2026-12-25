# Binnacle Chartplotter

[![npm version](https://img.shields.io/npm/v/signalk-binnacle.svg)](https://www.npmjs.com/package/signalk-binnacle)
[![npm downloads](https://img.shields.io/npm/dm/signalk-binnacle.svg)](https://www.npmjs.com/package/signalk-binnacle)
[![CI](https://github.com/NearlCrews/signalk-binnacle/actions/workflows/ci.yml/badge.svg)](https://github.com/NearlCrews/signalk-binnacle/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](https://github.com/NearlCrews/signalk-binnacle/blob/main/LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D22.18-brightgreen.svg)](https://nodejs.org)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-FFDD00?logo=buymeacoffee&logoColor=black)](https://www.buymeacoffee.com/nearlcrews)

Plan a passage, follow your boat on the chart, and check instruments in a browser.
Binnacle runs on your boat's [Signal K](https://signalk.org/) server. Save charts
before you leave shore to use them without internet access.

> Binnacle has been tested on a single server and has not been field-tested
> at scale or certified for safety-of-life navigation. Treat every display as
> advisory, cross-check your primary instruments, and carry independent means
> of navigation.

## What's new in 0.24.1

- **More room for the chart.** One status bar puts the menu and man
  overboard (MOB) control at opposite ends of the screen.
- **Find warnings in one place.** Tap the Status cell to see each fault
  and the actions available for it.
- **Switch to night mode in one tap.** Pin the toggle to return to your
  previous theme just as quickly.

[Release notes for 0.24.1](https://github.com/NearlCrews/signalk-binnacle/blob/main/CHANGELOG.md#v0241) · [Full changelog](https://github.com/NearlCrews/signalk-binnacle/blob/main/CHANGELOG.md)

**Since 0.24.1 (unreleased).** The development version restores waves,
currents, and sea temperature, follows the server's depth units, and keeps
acknowledged alarms visible until they clear. It also fixes anchor watch
for users with read and write access on secured servers. Filter the menu by
tool or setting, refresh saved lists, and keep line breaks in watch notes.
With a Signal K
Tracks provider, you can [review recorded tracks, import GPX files, and trim a time span](https://github.com/NearlCrews/signalk-binnacle/blob/main/docs/tracks.md).

## Features

- Combine server charts, depth contours, seamarks, weather, and tides.
  Add a compatible Signal K Radar API provider for a radar overlay.
- Create waypoints, import GPX routes, measure distances, and record tracks.
- Monitor AIS traffic, anchor watch, and alarms alongside your instruments.
- Save chart areas on one device or share them across the boat with
  [Chart Locker](https://github.com/NearlCrews/signalk-chart-locker).

## Screenshots

| Chart | Instruments | Routes |
| :---: | :---: | :---: |
| ![San Francisco Bay chart with AIS targets and the status bar](https://raw.githubusercontent.com/NearlCrews/signalk-binnacle/main/static/screenshots/01-chart.png) | ![Instrument readouts beside the chart](https://raw.githubusercontent.com/NearlCrews/signalk-binnacle/main/static/screenshots/02-instruments.png) | ![Route planning on the chart](https://raw.githubusercontent.com/NearlCrews/signalk-binnacle/main/static/screenshots/05-routes.png) |

## Requirements

- Signal K server 2.x and a browser with WebGL2 and ES2023 support
  (Safari 16.4 or newer).
- Node.js 22.18 or newer to build from source.

## Installation

In the Signal K admin UI, open the **App Store**, search for **Binnacle**,
and install the webapp. Restart Signal K if prompted.

To install with npm, run these commands and restart Signal K.

```bash
cd ~/.signalk
npm install signalk-binnacle
```

## Quick start

1. Open **Binnacle** from **Webapps** on your Signal K server.
2. On a secured server, approve the request under **Security** → **Access
   Requests** with read and write access, then reload Binnacle.
3. Choose a chart under **Charts**. Long-press or right-click the chart
   and select **Drop waypoint** to mark a place.
4. Open **Help** and follow **Get set up**. Check **Offline charts** for
   coverage before leaving shore.

## Documentation

- [Menu and controls](https://github.com/NearlCrews/signalk-binnacle/blob/main/docs/menu-items.md)
- [Offline charts](https://github.com/NearlCrews/signalk-binnacle/blob/main/docs/offline-charts.md)
- [Profiles and privacy](https://github.com/NearlCrews/signalk-binnacle/blob/main/docs/profiles.md)
- [All guides](https://github.com/NearlCrews/signalk-binnacle/blob/main/docs/README.md)
- [Development](https://github.com/NearlCrews/signalk-binnacle/blob/main/docs/development.md)

## License

[Apache-2.0](https://github.com/NearlCrews/signalk-binnacle/blob/main/LICENSE)

## Support

[Report a bug](https://github.com/NearlCrews/signalk-binnacle/issues/new?template=bug_report.yml) · [Request a feature](https://github.com/NearlCrews/signalk-binnacle/issues/new?template=feature_request.yml) · [Security policy](https://github.com/NearlCrews/signalk-binnacle/blob/main/.github/SECURITY.md)

Built on open marine data and open
source including [Signal K](https://signalk.org/), [MapLibre GL JS](https://maplibre.org/),
[OpenFreeMap](https://openfreemap.org/) with [OpenStreetMap](https://www.openstreetmap.org/) data
([ODbL](https://opendatacommons.org/licenses/odbl/)), [Open-Meteo](https://open-meteo.com/),
[RainViewer](https://www.rainviewer.com/), NOAA, EMODnet, GEBCO, Open Waters Seascape, NASA GIBS,
OpenSeaMap, VLIZ Marine Regions, and custom symbols from
[`signalk-symbol-manager`](https://github.com/joelkoz/signalk-symbol-manager) by Joel Kozikowski.
