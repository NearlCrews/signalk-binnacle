# Development

Development targets Node.js 22.18 or newer and npm 11.6 or newer. The recommended npm version is
11.19.0. `.node-version` and `packageManager` record the project defaults, while `devEngines`
enforces the supported minimums. All tools use repository-local dependencies.

## Architecture

Binnacle is built on a current web stack and engineered to run on modest helm hardware:

- **Front end:** Svelte 5 with runes, Vite, and TypeScript, linted and formatted with Biome. The code
  is organized as cohesive, single-responsibility slices under a strict Feature-Sliced Design, with
  import boundaries enforced by the build through a dependency-cruiser gate, a modular stylesheet
  assembled one concern per file, and shared UI primitives and helpers, so a new feature drops in
  against stable interfaces rather than by surgery on the core.
- **GPU rendering:** MapLibre GL JS 6 draws the vector base map and chart layers through WebGL2. The
  own vessel and every AIS target render as GPU symbol layers, and wind draws as a WebGL particle
  field advected through the forecast on the graphics card.
- **Off-main-thread real-time pipeline:** A dedicated Web Worker hosts the Signal K WebSocket
  client; deltas are coalesced into frame-rate batches on a worker timer and fed into a path-keyed
  reactive store, so a busy AIS anchorage updates the readouts without stalling the chart render,
  and data and alarms keep flowing while the tab is in the background. A failed stream can recreate
  the worker, reconnect, and replay subscriptions without reloading the chartplotter.
- **Minimal network and render work:** Binnacle subscribes to exactly what it draws, keeps
  everything in SI internally, and converts only at the display edge.
- **Offline caching:** Self-hosted fonts and assets avoid CDN dependencies for app code. PMTiles
  chart areas are cached as blocks in IndexedDB at the protocol layer, so they work offline even
  over plain HTTP; tides, notes, weather, and vessel conditions persist the same way. Over HTTPS a
  service worker additionally caches the base map, plugin chart tiles, supported online overlays,
  and predictions. With Chart Locker installed, server-side saved areas, automatic caching, shared
  tile storage, and installed PMTiles files add a boat-wide offline layer independent of one
  browser's cache.

See [CONTRIBUTING.md](https://github.com/NearlCrews/signalk-binnacle/blob/main/.github/CONTRIBUTING.md)
and [AGENTS.md](https://github.com/NearlCrews/signalk-binnacle/blob/main/AGENTS.md) for contributor
conventions, layer boundaries, and repository rules. Detailed architecture notes live in
[CLAUDE.md](https://github.com/NearlCrews/signalk-binnacle/blob/main/CLAUDE.md) and the
[design system](design-system.md).

## Setup and commands

```bash
git clone https://github.com/NearlCrews/signalk-binnacle.git
cd signalk-binnacle
npm install                   # install dependencies
npm run hooks                 # install git pre-commit and pre-push gates (run once)
npm run dev                   # Vite dev server
npm run check                 # type-check application, tooling, and browser tests
npm run lint                  # code, Svelte, Markdown, and spelling checks
npm run format                # Biome format (write)
npm run ci:biome              # format, lint, and import-order verification
npm run cruise                # dependency-cruiser boundary check
npm run deadcode              # unused files, dependencies, and public exports
npm test                      # Vitest unit tests
npm run test:coverage         # unit tests with the enforced coverage floor
npm run build                 # production build into public/
npm run size                  # compressed production bundle budgets
npm run verify                # complete non-browser local and CI gate
npm run test:e2e:fast         # build, then run Chromium browser checks only
npm run test:e2e:cross-browser # build, then run Chromium, PWA, and WebKit checks
npm run verify:browser        # verify plus the existing-build browser matrix
npm run verify:ci             # full pull request gate, including Unreleased dev version
npm run verify:release        # full gate, cross-browser E2E, package checks, and audits
```

Install the Playwright browser binaries with `npx playwright install chromium webkit` before running
browser tests.

## Git hooks and CI

After `npm run hooks`, git runs `npm run verify:commit` before each commit and `npm run verify`
before each push. The hooks live in
[`.githooks/`](https://github.com/NearlCrews/signalk-binnacle/tree/main/.githooks) and are opt-in
via `core.hooksPath`, never a package lifecycle script.

CI runs the browser suites on every push and pull request; run `npm run verify:browser` locally when
a change affects browser behavior. Its `test:e2e:gate` step reuses the `public/` build from `verify`
instead of rebuilding, while `test:e2e:fast` and `test:e2e:cross-browser` build first.

## Local Signal K server setup

To run a local build inside your own Signal K server, link it into the server's module directory and
add it to the server config so it loads:

```bash
ln -sfn "$(pwd)" ~/.signalk/node_modules/signalk-binnacle
```

```json
{
  "dependencies": {
    "signalk-binnacle": "file:../path/to/signalk-binnacle"
  }
}
```

Restart Signal K, then open `http://your-sk-server:3000/signalk-binnacle/` in a browser.

## History API sources

Binnacle keeps the History API request defaults compatible with older Signal K servers. Ordinary
Playback, track history, and Data trends requests do not send `sourcePolicy`.

Signal K server 2.32.0 supports the optional `sourcePolicy=all` query. It returns separate columns
for each source, with `$source` in each column descriptor. It does not select a preferred sensor.
An explicit source reference on an individual path remains a source filter.

The shared history client accepts `sourcePolicy: 'all'`, validates and retains column source
identities, and distinguishes columns by path, aggregate, and source. Column lookup can take an
explicit source. Without one, ambiguous source-split columns are unavailable rather than selected
by response order. Playback therefore cannot silently switch between two GPS columns. Data trends
and historical instrument discovery also reject ambiguous columns instead of mixing sensors.

This is protocol support, not a new sensor-selection setting. Keep requests on the default policy
unless the caller can choose and display one source for the accepted series. Supporting a source
selector later requires provider compatibility checks and an explicit, visible source choice.

The released contract is defined in the
[Signal K history types](https://github.com/SignalK/signalk-server/blob/v2.32.0/packages/server-api/src/history.ts).

## Releasing

Maintainers preparing a version should follow the checklist in [releasing.md](releasing.md).
Preparation does not authorize a tag, GitHub release, or npm publication.
