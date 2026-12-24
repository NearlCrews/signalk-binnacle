# Binnacle: AI assistant operating rules

Binnacle is a from-scratch, next-generation marine chartplotter for Signal K, for the
bluewater cruiser and the liveaboard. It is NOT a port of Freeboard-SK or of the earlier
signalk-open-binnacle fork; those are conceptual references only. The project name is
Binnacle, not Open Binnacle. No legacy code is carried forward.

The north star: Binnacle should be so good that people adopt Signal K specifically to use it.
That is the tiebreaker for every call: first-run excellence on a stock server, polish over
feature count, "it just works" caching, one coherent design system, and gloved-hand marine UX
are the product itself.

This file is the source of truth for project-scoped AI assistant rules. User-global memory
does not always load reliably across worktrees or fresh clones, so rules that came at the cost
of redoing work live here.

`AGENTS.md` is the tracked operational authority. For UI architecture, the tracked
`docs/design-system.md`, `docs/building-menu-items.md`, and `docs/menu-items.md` are authoritative.
The menu reference records shipped behavior and recovery states for every action. Local design notes under
`docs/superpowers/` are optional working material and must not be required to understand a fresh
clone.

The committed `docs/design-system.md` is the authoritative design and front-end build standard: the
tokens, themes, modular CSS, global utility classes, shared UI primitives, panel anatomy and field
idioms, menus, interaction and a11y conventions, coding standards, and a recipe for adding a panel
consistently. Read it before designing or building any UI, so a new panel or menu is indistinguishable
from the shipped ones.

When adding or changing a menu item, panel, or its controls, follow `docs/building-menu-items.md`: the
step-by-step build checklist, the reuse-or-rebuild decision tables, the cascade and collision traps,
the copy and accessibility checklists, and the gate. It operationalizes the design system so styles do
not have to be corrected after the fact.

## Locked product and stack decisions

- Framework: Svelte 5 (runes), Vite, TypeScript. This was a deliberate clean break from the
  Angular lineage of the prior fork; do not reintroduce Angular.
- Map: MapLibre GL JS 6.x used directly, plus a thin imperative LayerManager for dynamic
  overlays. There is no Svelte map wrapper or deck.gl dependency.
- Charts: a generic ChartSourceAdapter over the Signal K `/resources/charts` API, plus a
  vector base map. S-57 to vector-tile pipeline and full S-52 styling are a later spec.
- Real-time: a dedicated Web Worker hosts the Signal K WebSocket client, bridged with Comlink,
  batching deltas into frame-rate flushes on a worker timer (never requestAnimationFrame, which
  a hidden tab suspends, so data and alarms keep flowing in a backgrounded tab), feeding a
  path-keyed fine-grained runes store. A reading's `epoch` is its Signal K measurement timestamp,
  preserved through batching, so delayed measurements cannot look fresh merely because they just
  arrived. `receivedAt` separately records transport receipt for reconnect snapshot arbitration.
  Missing legacy timestamps use receipt time, while malformed, grossly future, and out-of-order
  measurements must not renew a safety reading's freshness. Do not collapse those two clocks.
- Fonts: Inter (UI) and JetBrains Mono (numeric readouts), self-hosted.
- Icons: @lucide/svelte for app chrome. Chart symbols derive from the S-52 Presentation
  Library and OpenBridge, not from a UI icon set.
- Themes: day, dusk, and night-red. Night-red is pure red on true black. No blue at night,
  alarms always distinguishable, brightest pixel low.
- App shell: chart-centric, with App constructing services and shell chrome, and PlotterView
  composing chart workflows and panels through injected dependency groups.
- Layer control: per-layer toggle, opacity slider, and constrained z-order changes through dragging,
  keyboard movement, and individual Move up and Move down actions.

## Toolchain (lint, format, build)

- Format and general code lint: the exact-pinned repository-local Biome dependency. It is the only
  formatter. Do not depend on a global binary, a setup action, or Prettier. Bump the dependency and
  `biome.json` schema together. `npm run format` writes formatting, and `npm run ci:biome` verifies
  formatting, lint rules, and import organization.
- Semantic lint: ESLint is deliberately narrow. `eslint-plugin-svelte` owns Svelte-specific rules,
  and typescript-eslint owns `await-thenable`, `no-floating-promises`, and
  `no-misused-promises` for all TypeScript, tests included (an unawaited async assertion is a
  test that silently passes). Do not add general, stylistic, unused-code, or
  import-boundary ESLint rules that duplicate Biome, Knip, or dependency-cruiser.
  typescript-eslint is not only those three rules: `tseslint.parser` is also the TypeScript parser
  in `eslint.config.js`, both for `**/*.ts` and inside `**/*.svelte` so eslint-plugin-svelte can
  read a `lang="ts"` script block. Dropping it costs a parser too. Biome is not a substitute here:
  its promise checks do not replace this repository's TypeScript-compiler-backed rules, and
  eslint-plugin-svelte has no Biome counterpart. Check the installed tool versions and schema before
  changing this division of ownership.
- Biome's `.svelte` support is experimental (it formats and lints the script and style blocks,
  not the control-flow template syntax). It is enabled via `html.experimentalFullSupportEnabled`.
  Biome 2.5.15 also began wrapping long template expressions: attribute values, `{#if}`
  conditions, and `{#snippet}` parameter lists, and it reflows prose text nodes. Its first pass
  over 33 files compiled to identical Svelte output in all but one, where only collapsible line
  breaks inside a paragraph moved. Before accepting such a pass, compare the compiled output of
  each changed file and check any file that differs for `white-space: pre*` styling, where moved
  line breaks would render.
  Re-verify it round-trips Svelte files cleanly whenever `{#if}`, `{#each}`, or other control
  flow is added; if it ever mangles a `.svelte` file, exclude `.svelte` from
  Biome and rely on `svelte-check` for correctness. Because Biome cannot see a `{#snippet}`
  parameter used in the template body, `noUnusedFunctionParameters` is turned off for `.svelte`
  files in `biome.json`; the real backstop is `noUnusedLocals` and `noUnusedParameters` in
  `tsconfig.app.json`, which svelte-check enforces (it does see template usage). On Biome 2.5.1 the
  same experimental support reports false positives on valid Svelte for three new a11y rules
  (`useValidAriaValues` on dynamic ARIA bindings, `useSemanticElements` on `role="group"` toolbars,
  and `noLabelWithoutControl` on a label wrapping a child-component control), so those three are
  turned off for `.svelte` in `biome.json`; Svelte's own compiler a11y warnings, surfaced by
  svelte-check, are the Svelte-aware backstop. Biome 2.5.2 added `noUnusedVariables` false
  positives on `.svelte` (props and module-script variables used only in the template), so that
  rule is off for `.svelte` too; `noUnusedLocals` in `tsconfig.app.json` via svelte-check remains
  the template-aware backstop. SVG assets are excluded from Biome (2.5.1 began
  parsing `.svg` and chokes on the XML prolog). Config uses the `linter.rules.preset` form
  (`recommended`), not the deprecated `recommended` boolean.
- Type-check: `npm run check` runs svelte-check with `--tsgo` against `tsconfig.app.json`, then
  the TS7 compiler against `tsconfig.node.json` (Vite, Playwright, Vitest setup, and E2E code;
  requires the direct `@types/node` development dependency), then against `tsconfig.scripts.json`
  (`checkJs` over `scripts/*.mjs`). The check engine is `@typescript/native`, the svelte-check
  documented npm alias for `typescript@^7` (stable, tracking upstream), which svelte-check
  resolves first for `--tsgo`; the direct invocations go through
  `node node_modules/@typescript/native/bin/tsc` because the alias's `tsc` bin name would collide
  with typescript 6's in `.bin`. So the code is validated against stable TypeScript 7 semantics.
  The shared strictness flags and the language target live in `tsconfig.base.json`, and the path
  aliases live once in `tsconfig.paths.json` (vite.config.ts derives its alias map and build
  target from those files, so a new slice or target change is one edit). The `typescript`
  dependency on 6.x is only what satisfies the peers of svelte-check and typescript-eslint;
  nothing type-checks with it. See the version note below before trying to raise it. svelte-check `--tsgo` writes transpiled Svelte files to
  `.svelte-check/`, which is gitignored and ESLint-ignored. A Svelte file deleted from `src/`
  leaves a stale transpiled copy there that keeps failing the check; `.svelte-check/` is a
  disposable cache, so delete it and re-run.
- Other owners: dependency-cruiser enforces Feature-Sliced Design and cycles, Knip owns unused
  files, exports, and dependencies, markdownlint and cspell own maintained prose, Vitest V8 owns
  the coverage floor, Size Limit owns built asset budgets, and publint plus
  `scripts/check-package.mjs` own package integrity. `scripts/check-prose.mjs` (`npm run
  lint:prose`) owns the em dash, ampersand, and chartplotter spelling rules across the working tree,
  plus the App Store link rule for `README.md` and `CHANGELOG.md` (`scripts/store-links.mjs`): only
  http, https, mailto, and `#anchor` link targets, while relative image paths stay allowed.
- Workflow gates are split by what they can prove. `scripts/check-workflows.mjs` (`npm run
  ci:workflows`) owns this repository's own CI invariants: the pinned npm bootstrap, its location
  outside the checkout, schedules only in `weekly.yml` (GitHub switches off a workflow that holds one
  after 60 quiet days, its push and pull request runs included), no stored npm token, setup-node's
  disabled package-manager cache, a Playwright browser install before every browser suite covering
  each engine that `playwright.config.ts` projects and the Vitest browser instances launch (derived
  from those configs, so a new WebKit or Firefox project fails until every workflow running it
  installs the engine), and the dependency audit gates below.
  zizmor owns generic GitHub
  Actions security (token persistence, injection through untrusted expressions, unpinned action
  references) and runs as its own `workflow-security` job in `ci.yml` at a medium severity floor.
  Every action reference is pinned to an immutable commit SHA with a version comment, and every
  checkout sets `persist-credentials: false` because no workflow pushes, tags, or uses the ambient
  token. The ad-hoc installs zizmor flags (the pinned npm, and the packed tarball the App Store
  simulation installs) are deliberate and carry `# zizmor: ignore[adhoc-packages]` with the reason
  at the step.
- Dependency audits are two distinct gates and stay that way: `npm run audit:runtime`
  (`--omit=dev`) is what the community registry scores, and `npm run audit:full` covers the build
  and test toolchain plus the browser libraries bundled into the shipped assets. Both gate CI on
  every push and pull request (`verify:ci`) and every publish (`verify:release`), and
  `check-workflows.mjs` enforces that. Binnacle differs from the sibling plugins, which run the full
  audit only on a schedule: its shipped code is bundled from devDependencies, so the full audit is
  its real runtime audit.
- `signalk-chart-sources` is the single upstream authority for a raster overlay's service URL, layer
  name, zoom range, bounds, coverage, and attribution. A feature declares only what the catalog
  deliberately does not carry: the plain-language description, the region tag, the panel category,
  and the parent. Never restate an upstream fact in a feature module; that is what let a stale NOAA
  bounding box silently drop Guam, the Northern Marianas, American Samoa, Wake, and the Pacific
  Remote Islands off the protected-area overlay.
  - Every catalog read goes through `requireCatalogSource(id)` in `$shared/map`, which also narrows
    to an upstream mode when the caller needs one. Do not hand-roll the lookup and guard; three
    modules each spelled their own and produced three different messages for one missing entry.
  - The rule covers TESTS too. A literal is load-bearing when Binnacle misbehaves if the value
    changes, and a restatement when Binnacle only passes the value through and the catalog's own
    monitor already checks it against the live TileJSON. Restated ones fail the build on a correct
    upstream release, which is what the Seascape zoom ceilings did. Assert the whole descriptor
    against the catalog instead (`expectCatalogFacts` in `$shared/testing` is the shared form), and
    keep hand-built fixtures obviously synthetic so they cannot be mistaken for upstream truth. What
    stays pinned is whatever is ours rather than upstream's, the source count and the tile extension
    an overlay type requires among them.
  - A `style` mode source cannot go through `catalogSource`, since `catalogTiles` rejects it: a
    style document is not a tile template. The catalog carries more than one. That is not license to
    hardcode them. Take a direct guarded read, and place it so a shape mismatch cannot take an
    offline fallback down with it, which for the base map means reading lazily rather than at module
    scope so a bad catalog cannot leave the map with no style at all.
  - `sw-caching.ts` derives its overlay hosts, style origins, and time-dynamic families from
    `CHART_SOURCES` directly (the worker is a real bundled module now; the old `Function.toString`
    serialization that forced inlined copies is gone). It must import the `signalk-chart-sources`
    package itself, never the `$shared/map` barrel: the service worker's child build has no svelte
    plugin and the barrel's graph reaches maplibre-gl. Hosts the catalog does not own (NASA GIBS
    from the ocean-conditions feature, RainViewer, CO-OPS) stay explicit beside the derived sets.
    The catalog-enumerating tests in sw-caching.test.ts are the routing contract: a derivation gap
    fails there instead of silently switching a layer's offline caching off. One seam is still
    pinned by test rather than imported: every `cacheName` the worker config declares must appear
    in `BINNACLE_CACHE_NAMES` from `$shared/privacy` (a deliberately explicit erase inventory), or
    a new route's cache survives a device-data erase that reports success.
  - A source carrying `maxAgeSeconds` is time-dynamic (weather radar, NWS alerts, sea surface
    temperature). It must never be offered for offline pre-warm: a stored weather frame is wrong
    before anyone sails into it, and the companion cache refuses to store it anyway. `isVolatile`
    in `features/prewarm/estimate.ts` is the one gate, and its exclusion is itself pinned by a
    catalog-derived test. Time-dynamic sources the service worker does cache route to their own
    short-lived NetworkFirst cache, never the seven-day overlay one.
  - A zero-area bbox is rejected by the enumerator rather than silently expanded to worldwide
    coverage. `coveringSources` answers a degenerate box locally, because it runs inside the draw
    library's finish callback where a throw would escape into its event dispatch.
  - Whole families belong to the offline builder's Advanced bucket together. A new upstream sibling
    left off `SPECIALIST` renders as an ordinary reference layer beside its own family; the
    source-summary test derives the families from the catalog so that drift fails there.
- Additional libraries are allowed when they genuinely beat building in-house (user rule,
  2026-06-12), but only after EXTENSIVE research for the best one: compare the real candidates on
  maintenance activity, weekly downloads, bundle cost, API fit, license, and issue health, and
  record the comparison in the commit or PR description. Never adopt the first search hit; never
  add a dependency a few dozen lines of owned code would cover better.
- Keep every dependency at its latest compatible version. `package.json` and `package-lock.json`
  own the current ranges and resolved versions; historical version notes are not pins. The current
  stack uses Vite 8, Svelte 5, MapLibre GL JS 6 (used directly, not svelte-maplibre-gl), pmtiles 4, Comlink 4,
  and pbf 5.1.2 (its v5 rewrite is pure ESM with the old `Pbf` class split into `PbfReader` and
  `PbfWriter`, no default export; the radar protocol's decoder imports `PbfReader`, the encoder and
  test fixtures import `PbfWriter`). The `typescript` package stays on 6.x, and raising it to 7 is
  NOT an upgrade to chase: it would install a second copy of a compiler this repo already runs, and
  break the two tools that still need the old API. TypeScript 7 stopped being a library. The whole
  of `typescript@7.0.2`'s default export is `lib/version.cjs`, three lines returning `version` and
  `versionMajorMinor`; there is no `lib/typescript.js`, and `lib/` holds only a binary launcher.
  The compiler API now lives behind `./unstable/*` (`unstable/ast`, `unstable/sync`, and kin) next
  to twenty platform Go binaries. So `createProgram`, the `TypeChecker`, the language service, and
  `tsserver` are all unreachable from `typescript@7`, which is why every type-reading tool peer-caps
  below it. The installed typescript-eslint 8.71.2 peers `>=4.8.4 <6.1.0`, and svelte-check 4.7.6 peers
  `^5.0.0 || ^6.0.0`. Replacing typescript-eslint does NOT unblock it, so do not go
  down that road: svelte-check is the binding cap and has no substitute, since `sv` is a scaffolding
  CLI and `svelte-language-server` is an editor LSP with the same dependency. Nor is anything being
  missed meanwhile: the check engine is `@typescript/native` (the npm alias for `typescript@^7`,
  stable), which replaced the retired `@typescript/native-preview` dev-snapshot line (it stopped
  publishing on 2026-07-07; TS7 nightly builds now ship as `typescript@next`). Do not reintroduce the
  preview package. The only prize left is
  retiring one of the two package names once the API stabilizes. WATCH TRIGGER, and it is one
  command, not a calendar entry: re-check when `npm view svelte-check peerDependencies` admits `^7`.
  Recheck both installed peer ranges before changing that arrangement. Node and npm floors come
  from `engines` and `devEngines`; CI installs the `packageManager` pin outside the checkout before
  running any repository npm command. Do not infer those requirements from an unrelated npm release.
  The PWA pipeline is
  @serwist/vite (with `serwist` in the worker and `@serwist/window` on the page; all three move
  together on one version line), which replaced vite-plugin-pwa plus workbox-build and with them
  retired the off-main-thread override, the EJS chain, and the deprecated transitive `glob` 11.
  Do not reintroduce vite-plugin-pwa or a workbox package. The service worker is a real module,
  `src/sw.ts`, bundled by the plugin's separate child Vite build (which carries the app's aliases
  and defines but none of its plugins, so nothing imported from the worker may need the svelte
  plugin or reach maplibre-gl through a barrel). In dev the plugin serves the worker without a
  precache manifest and registration is skipped (`import.meta.env.MODE !== 'development'` guards
  it; vitest runs under mode `test` on purpose), and sw.ts must omit `navigateFallback` whenever
  `self.__SW_MANIFEST` is undefined or the Serwist constructor rejects the missing navigation-fallback
  precache entry and kills the worker at evaluation. Serwist's `cleanupOutdatedCaches` is opt-in and stays on: it
  also sweeps the retired `workbox-precache-v2` cache on upgraded installations, and the privacy
  erase keeps BOTH precache prefixes in App.svelte's `cachePrefixes` for the same reason.
  MapLibre 6 ships ESM-only, and bundlers cannot automatically discover the runtime worker
  filename it computes. `src/shared/map/maplibre-worker.ts` explicitly emits that worker through
  Vite's `?worker&url` import and calls `setWorkerUrl`; its side effect must run before every
  Map construction. Without it, the worker failure can be silent and raster-only: raster sources
  render, vector sources never parse, and the real `'load'` event never settles. That silent
  failure is tracked upstream as maplibre/maplibre-gl-js#8018. MapLibre 6 requires WebGL2, so the
  chart and weather cannot-start notices must remain. Explicit worker wiring restored the real
  load event, and the synthetic-ready race was removed after the worker-backed path was proven.
  The ES2023 production bundle requires Safari 16.4 or later. Before construction,
  `createThemedMap` probes a WebGL2 context with the same effective attributes and releases it when
  the optional cleanup extension is available. Only context creation determines support. MapLibre 6
  otherwise installs global and DOM side effects before reporting GPU initialization failure, then
  returns a partial Map that its public `remove()` cannot safely clean up. Preserve that probe and
  the chart and weather cannot-start notices. Keep `zoomLevelsToOverscale`
  explicitly `undefined`: MapLibre 6 defaults it to 4, while Binnacle preserves the v5 vector
  rendering and query behavior. Supply on-demand style images through
  `setMissingStyleImageResolver`; `styleimagemissing` is notification-only in v6. For a chart
  source with declared `maxzoom`, cap from the source specification rather than an immediate
  `getSource()` read because MapLibre temporarily reports its default 22 until asynchronous source
  loading applies the option. URL-backed sources without a declaration continue to wait for
  metadata. The independent style-arrival watchdog gives the companion and direct base-style
  attempts a full bounded timeout each, and the chart source-metadata lifecycle gate remains. Radar
  and wind custom layers use `defaultProjectionData.mainMatrix` for normalized Mercator coordinates.
  `@signalk/server-api` is never a dependency: the few wire types are mirrored from its 2.x shapes in
  `src/shared/signalk/types.ts`, since importing the package crashes the worker (see the worker note below).

## Verify before commit and push (hard rule, mechanically enforced)

Never commit or push on a red gate. A commit message must never claim "green" before the gate
has actually run and passed. This was violated repeatedly early on, so it is now enforced by git
hooks in `.githooks/`, wired via `npm run hooks`. That is a non-lifecycle script, never a `prepare`
hook: npm 10, which Node 22 bundles, runs `prepare` even under `npm pack --ignore-scripts` and
writes its output into the pack output CI captures.

- `pre-commit` runs `npm run verify:commit`, the shared workflow policy, formatting, lint, prose,
  architecture, and dead-code gate.
- `pre-push` runs `npm run verify`: `verify:commit` again, then type checks, coverage (including the
  Vitest `client-svelte` project in headless Chromium), the production build, and size budgets. A
  failure blocks the push. The Playwright suite is not part of it: CI runs every project in
  `playwright.config.ts` (Chromium, PWA, WebKit smoke, desktop and mobile WebKit UI, and focused
  WebKit live safety scenarios) through `verify:ci`. Run `npm run verify:browser` locally before
  pushing a change to the app shell, layout, map, or browser behavior; it reuses the production
  build from `verify`, without a duplicate build.
- `pre-push` also prints a non-blocking drift report: any uncommitted tracked changes and any
  local branch besides `main`. This exists so stray work is seen at the moment of pushing, not
  rediscovered later with unknown provenance. When it fires, commit, discard, or stash the
  changes and delete merged branches before moving on; do not let the tree drift.

Commit and publishing authority is in `AGENTS.md`: the owner has given standing authorization to
commit and push gate-green work to `main`, while a version change, tag, GitHub release, or npm
publication still needs the owner's explicit go immediately before that step.

The full command hierarchy lives in `package.json`: `verify:fast` adds type checks to `verify:commit`,
`verify` adds coverage, build, and size budgets, and `verify:browser` adds the existing-build browser
matrix. `verify:ci` is `verify:browser` plus package integrity and both dependency audits. `ci.yml`
runs it as `verify:ci:checks` beside the browser matrix, which is split over machines by engine and by
Playwright's `--shard`. `check-workflows.mjs` fails if the jobs stop adding up to `verify:ci`.
`verify:release` uses the release-specific package checks and also runs both dependency audits.
`test:e2e:fast` builds and runs Chromium only;
`test:e2e:cross-browser` builds and runs all projects. Do not start competing Playwright suites on
their shared preview and fixture ports.

## Working-tree hygiene and the scratch directory

The project works directly on `main`, so the working tree should stay clean between commits.
Scratch artifacts (Playwright screenshots, throwaway debug scripts, captured logs) go in the
gitignored `tmp/` directory at the repo root, never loose at the root or inside `src/`. A stray
`*.png` at the repo root is also gitignored as a backstop. Real app and store screenshot sources
(`signalk.screenshots`) are not scratch: they live under `static/screenshots/`, are committed, and
are copied into the generated `public/` build output.

The working rhythm: write every file, run the gate capturing each result to a file and reading it
back (shell output on this Pi intermittently truncates, so trust the file, not a glanced line),
confirm all green, and only then commit and push. Run at most two heavy commands at once, and
never two browser suites or two gates in the same checkout (see "Pi memory" below).

Work solo by default. Use subagents only for genuinely independent fan-out, and an agent team only
for multi-hypothesis debugging or competing designs, never for routine review. Teammates are
background Agent spawns; there is no `TeamCreate` and no tmux pane. Read-only review lanes run on
sonnet. Whatever the mechanism, the lead (main thread) owns `package.json`, all git commits, and
all heavy commands, and helpers are laned to non-overlapping files so a shared file never has two
editors. The lead integrates the shared and wiring files itself, runs the gate, and commits in
logical chunks. Helpers record findings in their task descriptions and send the lead a
self-contained summary with SendMessage.

## Modularity is a first-class rule

Each feature remains a self-contained slice behind stable interfaces. Keep feature behavior in its
controller, state owner, and presentation components rather than growing it inside the composition
root. App and PlotterView own the explicit construction and wiring between those interfaces.

- Layered structure (Feature-Sliced Design, adapted): imports flow strictly downward,
  `app -> views -> widgets -> features -> entities -> shared`. A slice may reach a same-layer sibling
  only through that sibling's `index` public API, never its internal files (the machine-enforced
  `no-cross-feature`, `no-cross-slice-shared`, and `no-cross-slice-entities` rules). Cross-feature
  data flows through an `entities` store, never feature to feature.
- Every slice exposes a public API via `index.ts`. Named re-exports only, never `export *`.
  Nothing outside a slice imports its internal files.
- Features are self-contained slices under `features/<name>`, each exposing a public API via its
  `index.ts`. Core destinations are composed through normal public imports. Large optional panels
  expose cached dynamic-import loaders from that same public API and load only when opened. Adding a
  feature is a new slice plus its wiring in `App.svelte` and `PlotterView.svelte`. A
  `FeatureManifest`/registry that auto-collects features is a future option, not yet built.
- Services (the Signal K client, the map instance, the stores) are constructed in `app/App.svelte`
  and passed down as props, not global singletons, so they are swappable in tests.
- Boundaries are machine-enforced and fail the build: path aliases plus a dependency-cruiser gate
  (`no-circular`, the per-layer `entities-go-down-only`, `features-go-down-only`,
  `widgets-go-down-only`, and `views-go-down-only` rules, `shared-imports-nothing-above`, the
  cross-feature `no-cross-feature` rule, and the `no-cross-slice-shared` and `no-cross-slice-entities`
  rules that hold a `shared` or `entities` slice to reaching a sibling only through its `index`).
  dependency-cruiser is the single boundary enforcer, because Biome has no import-boundary rule
  equivalent to `eslint-plugin-boundaries`.
- The global stylesheet is modular too (user rule, keep this style for everything going forward):
  `src/app.css` is only an ordered `@import` manifest over `src/styles/` modules (tokens, base, text,
  buttons, forms, cards, badges, instruments, icon-controls, scrubber, overlays, reorder, panels, strips, a11y, vendor), and the import order IS
  the cascade order. The utility vocabularies are split one concern per module (text helpers, the button
  system, form controls, the saved-card, stat grid, and `.nav-*` sortable two-line row list, the icon controls plus the lit `.is-on` state, the
  popover and modal backdrop styles) and the shell into panels and strips; the order keeps `.is-on` after the
  `.btn` and `.icon-pill` bases it overrides, so do not reorder the manifest blindly. New global styling
  goes into the right module, never back into one monolith; new shared UI behavior goes through
  the `$shared/ui` primitives (SlideOver, PanelHeader, AnchoredMenu, InlineConfirm, UnitField,
  PositionFields, ConfirmArm, ArmedButton (a strip's armed confirm button over a ConfirmArm), SavedList,
  VisibilityToggle, ShowOnChartToggle, and LayerToggle (the three share one VisibilityToggleProps
  contract and render one drawn switch; LayerToggle's `kind="checkbox"` is for a selection a later action
  uses), EmptyState and the SavedList `empty` union, LoadNote (Retry for a failed request, Check again
  for a capability probe), CustomizeToggle, the dialog dismiss stack, the createReorder controller with
  ReorderActions, rovingFocus (with Home and End support), focusOnMount, trapFocus,
  restoreFocusAfterCancel, observeClientHeight, and the createMenuFocusMachine toolbar-menu keyboard
  machine (one
  arrow-roving, Tab-redirect, and close-focus-restore protocol shared by OverflowActions and the
  pinned More menu; the roving index math lives once in focus.ts as nextRovingIndex, and the
  rovingFocus action, the menu-focus machine, and the app menu's tile grid all step through that one
  copy, the grid mapping its horizontal arrows onto the same forward and back), AnchoredMenu's onFocusLeft prop (the shared close-on-focus-out contract, applied
  against its own surface while open, so consumers pass their close function instead of re-deriving
  the check from a surface binding), the isTabKey helper, the pickTextFile importer, the NameEntry name
  form with its defaultSaveName and resolveSaveName helpers, NavSortControl (the generic segmented sort
  control over `$shared/nav`'s NavSortState, shared by the POI search and Waypoints panels), SearchInput
  (the filter-as-you-type field with a 44px clear button and Escape-to-clear, shared by the AIS, POI
  search, and Waypoints panels), WriteAccessNote (the write-blocked notice plus request-access button
  shared by the waypoints, tracks, and note-detail panels), and surfaceTransition (the one arrival
  motion for panels, sheets, and menus: from the dock edge, rising from below, or growing from the
  anchor; zero under reduced motion; never a hand-rolled fly or scale on a surface)) and the
  global utility classes (the `.btn` system, `.icon-btn`, `.icon-pill`, `.badge` (the one status pill, with accent, warning, alarm, select, and
  strong modifiers; never a scoped status pill), `.empty-state` (rendered through EmptyState), `.btn-strip` and
  `.btn-alarm` (strip actions are the shared button system), `.pill-count` (the small count
  chip shared by the toolbar's collapsed More pill and a menu item's live count), `.popover-card`,
  `.menu-surface` (the anchored toolbar-menu surface layered on `.popover-card`, shared by the
  overflow menu, the bottom-bar More menu, and the Status list; consumers declare only
  `--menu-width` and, when needed, the origin corner), the
  `.surface-elevated` floating-panel frame, `.modal-card`, `.menu-item`, the `.row-interactive`
  control-height interactive-row base composed by the weather, route, and layers-category rows (it
  carries the hover tint and the lit `.is-on` body at a high enough specificity to beat a scoped
  background, with border longhands so a row can reserve its lit border), `.card-frame` (the raised
  bordered card surface shared by the saved-list cards and the alarm rows), `.overlay-backdrop`,
  `.unavailable` (the grayed treatment for a row whose provider is absent, shared by the layer rows
  and the instrument customize list), `.bare-list` (the list-style, margin, and padding reset for a
  layout `<ul>` or `<ol>`),
  `.alert-note` and its `.alert-note--filled` tinted-banner modifier, `.muted-note`,
  `.sev-danger` and `.sev-warning`, `.segmented`, `.caps-label`, `.panel-*` (including `.panel-slot`
  and its `--end` modifier), `.saved`, `.stat-grid`,
  `.num`, `.stale-cue` (a dashed underline on the `.num` numerals of a value that is no longer live),
  `.truncate` (single-line ellipsis truncation; the span still owns its width bound), and
  the `.nav-*` family (`.nav-sort`, `.nav-list`, `.nav-row`, `.nav-name`, `.nav-metrics`,
  `.nav-metric`) shared by the AIS targets, POI search, and Waypoints panels)
  before any panel grows a scoped duplicate. Lay a panel's body out with SlideOver's `bodyFlex` prop
  rather than a hand-rolled flex column, so the section rhythm matches across panels. When the same
  markup or CSS appears in a second place, hoist it; a third copy is a review failure.
- Reuse the shared non-UI helpers before re-implementing them: `$shared/lib` (NARROW_QUERY,
  COMPACT_QUERY, and LANDSCAPE_SHORT_QUERY, the named layout questions script must ask instead of a
  breakpoint literal, with createMediaQuery sharing one list and listener per query, rootFontPx for
  what one measured rem is worth in pixels, isRecord, formatPercent, formatFixed, formatBytes and the unit formatters including lengthUnit, formatMonthDay, and the SI
  converters with CUBIC_METERS_TO_US_GALLONS and JOULES_PER_KWH, cleanBoundedText (trim and REJECT an
  oversized provider string, the validators' form; $shared/signalk's cleanTruncatedText is the
  clip-instead form the resource decoders use), createBusyGate (one busy flag serializing a
  controller's mutating actions, so a second tap during a write is dropped rather than racing it; a
  boolean-returning action must pass its own dropped value), uuidv4, clamp (bound a
  numeric input to an inclusive range; clampInt is the round-then-bound integer form),
  the sorted-array searches lowerBound and nearestBySorted with nearestBy for unsorted callers,
  HeldFlag for a condition held continuously past a window against the reactive clock (a seeded run
  counts from construction, and reset() serves consumers with an imperative per-pass sweep, since an
  unobserved down window cannot clear the memo), withPromiseTimeout for a promise-deadline race
  (distinct from the aborting fetch withTimeout), and isUnsafeProviderKey, the one key-hygiene
  predicate for provider-controlled ids and path segments), `$shared/map` (featureCollection,
  emptyFeatureCollection, setSourceData, iconOffsetExpression with CENTERED_OFFSET, severityMatchExpression for a
    collision-graded paint value, removeLayersAndSources,
  setLayersVisibility, createSafetyOverlay for safety-band rasters, ensureSource and removeSharedSourceIfOrphaned
  for a MapLibre source two overlays share, the guarded setPaintProp for a dynamically-computed
  paint property name (a no-op on an absent layer, since one throw inside a recolor pass used to
  abort the theme for every later overlay; it casts once through MapLibre's keyed paint types
  instead of re-spelling `as keyof AllPaintProperties` / `as never` at each call site),
  overlayInteractive (the shared
  interaction gate: visible, not fully transparent, and any declared app-level gate all pass),
  rgbaCss), `$shared/geo`
  (latLonToLonLat and the single lat/lon-to-GeoJSON-order crossing, the Bbox4 bounding-box tuple,
  wrapLongitude in its FLOORED form (an exact identity for an in-range longitude, where the modulo
  chain drifts about 3e-14 degrees; a caller needing to preserve a literal +180 restores it itself),
  unwrapEast for the antimeridian-crossing convention,
  quantizeLatLonKey for a position-keyed reactive cell, VIEWPORT_FETCH_PAD_FRACTION), `$shared/signalk` resource.ts (jsonOr, sendJson, fetchKeyedResource, the authenticated fetchAuthedJson, postResource, cleanResourceId for the one round-trip-safe resource-id guard the route, waypoint, and track clients share, createWriteBlockGuard collapsing a mutating action's write-permission check to one line, cleanTruncatedText, and createWriteOutcomeGate, the one place a write outcome becomes a message and, when refused, a fresh access request: the refusal arm is what a hand-rolled copy forgets, and without it a token revoked mid-passage never recovers), meta.ts (fetchPathMeta, zoneStateFor, and staleWindowMsFromTimeout, the one mapping from a declared meta.timeout to a client staleness window: zero means never stale, 'auto' and absent keep the client default), path-meta-cache.svelte.ts (createPathMetaCache, the shared per-session path-meta cache; a failed fetch reopens for retry after a paced RETRY_DELAY_MS window rather than on the next reactive visit, a changed token restores every spent attempt budget, and a cache handed the store also writes each path's declared staleness window onto its cell on settle, so grading helpers honor a slow sensor's own timeout), source-trace.ts (sourceCue and recentSourceRefs, the one definition of a recent source handoff and of a recently multi-source path over a traced cell's per-source samples), provider-probe.ts (fetchProviderIdList for the resources API's ARRAY `_providers` contract, and safeProviderId; history and weather keep their own keyed `_providers` readers, since the two APIs disagree on the response shape), store.svelte.ts (predatesReconnect, true when a cell's generation predates the store's current connection, so pre-reconnect data reads as stale until a fresh value lands), history-client.ts (positionFromHistoryRow, the validated position reader for a history row's requested column), and the NOTIFICATIONS_PREFIX export, `$shared/nav` (the rhumb helpers including mercatorIsometricLatitude, the shared Mercator isometric-latitude math behind rhumb distance and the measure overlay's label midpoint, plus the nav-rows list core shared by the POI search and Waypoints panels, and only those two: SEARCH_COLLATOR, compareNavIdentity, filterNavRows, sortNavRows, defaultNavSort, toggleSort, navMetrics, and MAX_NAV_ROWS; the AIS targets panel keeps its own sort in ais-rows.ts and shares only the `.nav-*` CSS family; plus plannedArrivalMs and crossesLocalMidnight, the route plan's planned-arrival arithmetic), `$shared/settings` (exactShapeCodec, the codec for a nullable exact-shape persisted record: null round-trips as valid, and a cleanable value whose stored shape drifted decodes as migrated for a canonical rewrite; the anchor and MOB marks both persist this way), `$shared/audio` (Alarm and GatedAlarm, which draw one shared AudioContext for the whole app rather than one per alarm, so a gesture on one alarm primes every alarm; GatedAlarm.restart re-articulates an already-sounding tone; AlarmCoordinator is the single audio authority every alarm registers a ranked channel with, so one alarm sounds at a time, MOB and an escalating collision interleave at the top, lower alarms rotate with bounded reminders, and courtesy channels yield; primeAlarmAudio and alarmAudioPrimed are the gesture-priming pair, and priming replaces a closed context so the Enable tap can never become a permanent no-op; AlarmAudioGate reports blocked audio past a short seeded grace, with ALARM_AUDIO_BLOCKED_NOTE as the one explanation every panel renders beside it), `$shared/companion` (companionApiUrl, the companion plugin route base), `$shared/testing` (sourceFeatures for a fake map's source data, throwing on a missing source rather than masking it with an empty array; fakeOverlayContext for the overlay-test context, the one place the `{ map, beforeIdFor }` shape is built; createFakeMap, whose map carries a triggerRepaint spy and whose canvas records its listeners for custom-layer overlays; createFrameFactory for SKFrames, including AIS vessels from plain records; expectBearerAuth for a captured fetch call's Authorization header; attribute and tag for pulling one attribute or tag out of server-rendered HTML, throwing when absent; stubMatchMedia for a scripted viewport whose answer a test can change), and `$entities/symbols`
  (createOverlayIconResolver, the provided-symbol overlay glue). An overlay that hand-rolls a
  `getSource(...) as { setData }` cast or a `{ type: 'FeatureCollection', features }` literal should use
  setSourceData and featureCollection instead.
- Feature orchestration that the composition root used to hold inline is extracted into per-slice
  controllers: a `create<Feature>Controller(deps)` factory in a `*.svelte.ts` module that owns the
  feature's runes (state, derived, effects) and returns the handlers and getters the panels and chart
  read, services injected as arguments. A reactive dependency that changes over the session (the auth
  token, a feature-detection flag, even a stable store whose `.svelte.ts` identity must stay reactive in
  a `$derived`) is injected as a GETTER `() => value`, never by value: capturing a value at construction
  freezes the initial one, which is a real stale-value bug (a stale-token regression came from exactly
  this). The existing ones: `createMobController`, `createAnchorController`,
  `createMarineRadarController` (the first to own a Web Worker, the radar spokes stream),
  `createInstrumentsController`, `createTrendsController`, `createRouteController`,
  `createWaypointsController`, `createTrackController`, `createUserChartsController`, and `createHandoffController` (the
watch-handoff snapshots, whose fact getters App wires through `collectHandoffFacts`). App-wide
  stream connection and notification effects live in `createStreamController` and
  `createNotificationsController`, which keep worker recovery and safety announcements out of the
  composition root. The panel layer lives in `src/views/plotter/PlotterView.svelte` behind the
  `$views` index (one root `section.chart-host`, placed explicitly in the shell grid by App). App
  passes Plotter four stable dependency groups, services, controllers, entity stores, and actions,
  alongside reactive view state and bindable panel state. This keeps `App.svelte` focused on
  construction and shell chrome without adding a singleton.
- Whole-document settings that can be changed again while a request is in flight use
  `createLatestWriter`. It serializes requests, coalesces queued snapshots to the newest value, and
  exposes idle, saving, saved, and error states with retry through `SaveStatus`. Do not fire independent
  writes for two controls that update the same server document.

Shared interaction contracts belong in `docs/design-system.md`, not local variants:

- `AnchoredMenu.onPositioned` follows a measured visible layout box after the placement style is
  applied. Consumers initialize focus there, with `focusFrames: 0` for the menu-focus machine, rather
  than scheduling their own focus delay. Closing, destruction, disconnection, and inert ancestry
  prevent a stale callback from taking focus.
- `restoreFocusAfterCancel` resolves a surviving trigger after the DOM update and leaves another
  active surface alone. It belongs on deliberate cancellation, not successful submission. A busy
  `NameEntry` consumes Escape without canceling its pending write or closing the parent panel.
- `PositionFields` supplies bounded decimal-degree drafts. Features retain their own apply, undo,
  and server-write semantics. Reordering uses the same bounds, focus, and announcement for taps,
  keys, and dragging, and keeps resource identity with the moved item.
- `observeClientHeight` measures the Plotter panel slot outside ResizeObserver delivery, reports
  changed heights, and tears down its pending frame. Preserve the measured room above a collapsed
  Routes header while its editing strip remains visible.
- Shared headers wrap instead of squeezing titles between enlarged controls. Native point editors
  use the shared viewport-bounded `.editor-dialog` frame, scrolling body, and wrapping footer.
  Short-screen geometry preserves the physical 44px floor without reducing enlarged text.
- Chart Locker administrator recovery uses `AccessRecoveryNote`, not the device-token authorization
  prompt. The symbol chooser is `IconPicker` from `$entities/icon-picker`, not a shared UI export.

### Find places contract

Find places and the Points of interest overlay consume the same merged Signal K notes resource and
must describe the same current viewport. Opening Find places reveals the notes overlay. The overlay
reports `idle`, `hidden`, `zoomed-out`, `loading`, `ready`, and `error` through a `PoiViewState` owned
by `$entities/poi`; do not infer provider health from an empty array. Offline cache is explicit.

Search covers name, category, source, and attribution, ignoring case and accents. Sorting uses stable
name and resource-id tie-breakers. Distance and true bearing use only a fresh vessel fix. Selecting a
row rings it and opens note detail without moving the chart, and closing or backing out clears both
selection and hover. Keep this behavior aligned with `docs/find-places.md`.

### Waypoints contract

Waypoints are standard Signal K resources. Read v2 first with a v1 read-only fallback, write and
delete through v2, validate and bound every provider-controlled field, and load the collection when
access resolves rather than depending on the live WebSocket. A collection response accepts at most
5,000 valid marks.

The controller is latest-result-wins and serializes mutations. Keep accepted adds, edits, and deletes
visible before the follow-up refresh. Failed add and edit writes leave the dialog and entered values in
place. The panel distinguishes loading, retained-data refresh, real empty, and failure. Disable writes
without access or while a mutation is pending. Starting Course API navigation from a waypoint requires
an inline confirmation that names the destination. Keep this aligned with `docs/waypoints.md`.

### Measure contract

Measure is transient session state and never persists or writes to Signal K. Use rhumb distance and
rhumb bearing for each leg, keep values in meters and radians, and convert through the shared unit
helpers at display time. Accept only valid coordinates, ignore consecutive duplicates, cap a
measurement at 1,000 points, and replace the point array on every accepted tap so overlay identity
checks cannot miss updates.

The overlay must draw the short antimeridian leg. The active strip guides the next tap and owns Undo,
Clear, Done, and Escape. The chart shows a crosshair while Measure owns taps. Selecting the active menu
item preserves current points, while Measure from here explicitly starts fresh. Keep this aligned with
`docs/measure.md`.

Coordinate fields and Add at chart center create the first point without a pointer gesture. Selection,
movement, deletion, and Undo share the existing measurement store. While Clear is armed,
Escape cancels only that prompt, preserves the measurement, and returns focus to Clear.

### Route draft interaction

The coordinate editor changes the same working route as chart drawing. Add, insert, move, delete,
earlier and later reorder, and Undo all enforce the route point limit. Reorder keeps each point's
identity and metadata, and selection follows it. A chart edit clears conflicting coordinate-edit undo
history. Escape belongs to the app's exit confirmation; the draw library must not erase placed points
before that confirmation is accepted. Expand a minimized Routes panel before presenting the prompt.
Route weather readouts retain their source, fetched age, and stale or failed status; retained model
data is not live observation or passage clearance.

### Marine radar contract

Marine radar consumes the standard Signal K v2 Radar API at
`/signalk/v2/api/vessels/self/radars`. Discovery returns the current radar list, `/controls` hydrates
control state, and live values arrive on the existing Signal K stream as
`radars.{radarId}.controls.{controlId}`. The provider's `streamUrl`, resolved against the Signal K
origin when relative, carries protobuf spokes. Only same-origin spoke streams receive the Signal K
token.

The controller owns refresh, selection generations, latest-write-wins control generations, Web Worker
lifecycle, reconnect backoff, document and overlay visibility, transmit-state gating, and stale-picture
clearing. The worker flushes only when new spokes exist. The PPI renderer owns WebGL health separately
from stream health, uses spoke heading or the vessel's true heading, and renders nothing when neither is
available. See `docs/marine-radar.md` for provider, UI, safety, and test details.

This is a hard rule. Architectural feedback that came at the cost of redoing significant work
must not be repeatable.

## Signal K conformance: 100% compliance, always

- The foundation ships as a Signal K webapp: keywords `signalk-webapp` and
  `signalk-category-chart-plotters`, a `signalk` manifest with `appIcon`, `displayName`, and
  `screenshots`, the build emitted into the served directory, and `files` shipping it. No
  server plugin is required for the foundation.
- The README must contain no relative file links at all (docs/*.md, CHANGELOG.md, LICENSE,
  .github/*): the admin UI App Store README view renders link targets unmodified and rewrites only
  image paths, so relative links are dead there (verified in server-admin-ui ReadmeTab.tsx; cost
  the 0.17.1 patch to strip them). Name shipped guides as plain text and use absolute URLs only
  where a working link is essential. README image paths must resolve in the Signal K admin UI
  README view, which resolves relative
  image paths against the package root (the shipped npm tarball). Binnacle ships only `public/`
  (the Vite build output), not `static/` (the Vite `publicDir` source), so a README image
  reference must never point at `static/`: it 404s in the admin UI even though it renders on
  GitHub, where `static/screenshots/` is git-tracked. For the webapp the App Store screenshot
  carousel is driven entirely by `signalk.screenshots` (paths resolved against the served webapp
  root `public/`, populated from `static/screenshots/` at build), so Binnacle does not duplicate
  screenshots in the README the way the sibling plugins do (they ship `assets/` at the package
  root and reference `assets/screenshots/` in both the README and `signalk.screenshots`). Keep
  `signalk.screenshots` as is; it is correct and working.
- Consume the v1 streaming WebSocket. Connect with `subscribe=none` and issue explicit
  subscriptions: own vessel at high rate (`policy: instant`, heading near 200 ms, others near
  1000 ms), and AIS at a controlled rate (`vessels.*`, `policy: fixed`, period near 5000 ms,
  rendered paths only). Read `self` from `hello` and filter self out of `vessels.*`.
- Server-declared staleness (the meta.timeout enforcement's value-null delta carrying
  `state.timedOut` and `lastValue`, off by default, self context only, emitted once per timeout
  per path and `$source`) is consumed as a first-class channel: the worker routes it beside
  values in `SKFrame.selfStales` so a declaration can never refresh a freshness signal or read as
  data flow, the store retains the last good value beside a per-cell `serverStale` record, a
  declaration applies per SOURCE (a dead GPS must not mark a path its twin keeps feeding; a
  mismatched ref only retires that source's sample), any later self value, null included, clears
  the record, and the record latches across reconnects. The vessel entity's stale predicates
  treat a declaration as a fact rather than a window, which is how the status strip, orientation,
  follow, collision, MOB, anchor, shallow watch, and tiles all inherit it. A server without the
  enforcement sees byte-identical behavior, and the enforcer's own deltas carry only `$source`,
  which is why the reconciler falls back to `$source` for the source label and ref.
- All values are SI in the store (radians, meters, m/s, Kelvin). The two sanctioned exceptions are
  `navigation.position` in decimal degrees and Open-Meteo's preceding-hour precipitation in
  millimeters. Signal K provider precipitation is converted from meters to millimeters at ingestion.
  Convert all other values only at the display edge in a separate pure module.
- CPA and TCPA are not computed by the server core. Read `navigation.closestApproach` when a
  provider populates it, degrade gracefully when absent.
- Charts: discover at `GET /signalk/v2/api/resources/charts` (fall back to v1), branch on
  chart `type`, honor `bounds` and zoom limits. Layering order, visibility, and opacity are
  Binnacle's job.
- Course data (the v2 Course API) DOES stream over the v1 WebSocket as deltas: the server emits
  `navigation.course.*` and `navigation.course.calcValues.*` to delta-stream subscribers. But because
  those deltas carry the `SKVersion.v2` flag, they are NOT in the v1 full data model, so under
  `subscribe=none` the server sends no cached value until the next change. The pattern is therefore
  hydrate the snapshot via a v2 REST GET (`GET /signalk/v2/api/vessels/self/navigation/
  course` and `/calcValues`) on every connect and reconnect (so an active course survives a page
  reload and a course started or cleared from another station is picked up), then keep it live from
  the stream. Course
  MUTATIONS (activate a route, advance, clear) are v2 REST PUT and DELETE; the stream is read-only for
  course. The course state machine is built into the server core (present on any 2.x server); the
  derived `calcValues` (XTE, VMG, DTW, BTW, ETA) come from the course-provider plugin, part of the
  server's own repository from 2.37.0, which ships by default but can be disabled, or absent on an
  older server, so compute them client-side as a fallback (the `navigation.closestApproach` degrade
  pattern). Autopilot uses the v2 API through a detected
  provider; missing capabilities must remain unavailable rather than appearing controllable.
- Bundle the app's own assets locally (fonts, icons, worker): no CDN for code. The MAP base is
  the deliberate exception: it is an online vector tile source (OpenFreeMap), because shipping a
  world basemap inline is not feasible. Offline operation is achieved by CACHING that source through
  the browser service worker and, when Chart Locker is installed, through server-managed saved areas
  and automatic caching. Do not replace the base map with a flat inline style to satisfy "offline":
  that yields a blank map. Verify reachability before assuming a host is unreachable; OpenFreeMap
  resolves and returns 200 from the boat network.
- The offline/PWA caching (the @serwist/vite service worker) only activates in a SECURE CONTEXT:
  HTTPS or `http://localhost`. The Signal K server serves Binnacle over plain HTTP on the LAN by
  default, where service-worker caching is unavailable. Direct IndexedDB caches still work after
  the application loads, but a cold reload needs a reachable server for the application shell.
  The app must DEGRADE CLEANLY there (getSerwist resolves undefined so
  registration is never attempted, OnlineStatus falls back
  to navigator.onLine, zero errors), which it does. To enable browser shell caching, enable SSL in the Signal K
  server (Server > Settings > SSL). Do not chase "the service worker is not registering" as a code
  bug without first checking `window.isSecureContext`.
- Chart Locker saved areas and automatic caching are server-side offline chart preparation, separate
  from the browser service worker. They work over the boat's ordinary Signal K connection and do not
  require HTTPS. HTTPS and a trusted certificate are still required for the browser's runtime cache.
  Keep these two cache layers distinct in UI copy, health checks, and troubleshooting.
- A SECURE CONTEXT alone is NOT enough: the browser must also TRUST the server's certificate. A
  self-signed certificate (including one the signalk-ssl plugin generates, issued by a local
  "SignalK Local CA") is not trusted by default, and browsers refuse to register a service worker
  from an origin whose certificate they do not trust, even after the user clicks through the page's
  certificate warning. The symptom is the awaited `register()` rejecting with a SecurityError whose
  message is
  "An SSL certificate error occurred when fetching the script", and offline caching staying off while
  the page itself loads. The fix is environmental, not code: install the certificate (or its CA root)
  into the browser or OS trust store and mark it trusted, then reload. register.svelte.ts detects
  this case, logs an actionable info line rather than an alarming warning, and surfaces a reactive
  status ('untrusted-certificate' among others) that the Offline charts landing page renders as a
  notice with the install-and-trust fix. Over plain http the serviceWorker API is absent so
  `getSerwist()` resolves undefined and registration is never attempted; over https with an
  untrusted cert the API is present so
  registration is attempted and fails on the cert, which is a different path from the plain-http one.
  One dev-server quirk to know before debugging a missing `public/sw.js`: @serwist/vite's dev
  middleware answers a stray `/sw.js` request by building the worker into `public/sw.js`, reading
  it, and then deleting the file, so an `npm run dev` session can remove the artifact a later
  `vite preview` or the Playwright PWA spec expected; rebuild before previewing.
- Never import `@signalk/server-api` in browser or worker code, not even as a type-only import.
  Its entry barrel re-exports `FullSignalK`, which extends Node's `EventEmitter`; bundled into the
  worker with `events` externalized, the base class is `undefined` and the worker dies at load with
  "Class extends value undefined". Mirror the few wire types the client needs in
  `src/shared/signalk/types.ts` instead. The "events externalized for browser" build warning is the
  tell. The package may be a dev-only dependency for server-side code, but the foundation has none.
- Guard every WebSocket `send` on `readyState === WebSocket.OPEN`. The first subscriptions can be
  issued while the socket is still CONNECTING; dropping the send is safe because the subscription
  registry resubscribes everything on open.
- Server APIs over local-only storage, always (user rule): when a capability has a Signal K API
  (resources, course, notifications, applicationData), Binnacle integrates with it even when that
  requires read-write authorization rather than read-only. Local storage is the graceful degrade
  for older servers or missing auth, never the primary design. The access-request UX should tell
  the admin that Binnacle needs read-write approval (routes, waypoints, tracks, course, alarms,
  profiles all write).
- Every release must hold 100% Signal K compliance, and project files must be written per the
  Signal K spec to achieve it.

## Tracks contract

- Feed the recorder only fresh, valid vessel positions. Track points and settings remain SI.
- Treat pauses, fix outages, and implausible jumps as segment boundaries. Distance, rendering, route
  conversion, and retrace must never bridge a boundary.
- Save tracks as Signal K resource `MultiLineString` Features. IndexedDB is only the active-recording
  persistence layer, and memory-only degradation must be visible in the Tracks panel.
- Saved-resource loading is independent of the live WebSocket. Keep confirmed writes visible through
  refresh failures, reject stale refresh results, serialize server mutations, and preserve fixes that
  arrive while a save is pending.
- Retrace is a navigation action. Require confirmation, use only the latest continuous segment, and
  keep all navigation output advisory. See `docs/tracks.md`.

## Leverage mature plugins before building features

Binnacle does not need to build every capability itself. When a mature Signal K plugin already
produces the data (alarms, anchor watch, course calcValues, weather providers, symbols, history),
Binnacle's job is to CONSUME and surface it well, with a graceful client-side degrade when the
plugin is absent (the navigation.closestApproach pattern). Build a feature in-app only when no
maintained plugin covers it or when it is core chartplotter interaction (rendering, editing,
touch UX). Evaluate plugin maturity before depending on one: published on npm, active within the
last year, and a stable API surface.

## Plugin assumptions, caching, and coherence (user rules, 2026-06-12)

- NEVER assume a plugin is installed just because the owner's boat server has it. Other users
  have a STOCK signalk-server (bundled plugins only: the built-in resources-provider and
  course-provider class of things). Every plugin integration detects (the /signalk/v2/features
  endpoint or a probe) and degrades gracefully to a built-in or client-side path. Where the
  upstream API is still a proposal (the Anchor API) or pre-1.0 (symbol-manager), build against
  the current shape anyway; the weekly Signal K watch routine flags changes and the code gets
  updated then.
- A user-relevant optional capability may remain discoverable while unavailable. Offline charts is
  the canonical contract: expose one menu entry and one landing page, detect Chart Locker, and explain
  how to install, start, or authenticate to it instead of hiding the feature. Saved areas, automatic
  caching, installed charts, and storage stay grouped under that landing page.
- Provider health is not passage readiness. A compact status may report cached bytes, access state,
  reachability, or errors, but only a saved area's coverage, included charts, completion state, and
  update time support a readiness decision.
- Caching is a first-class product goal: the gold standard is "it just works" with nothing extra
  to install, including when charts and tiles are served by another plugin. Repeat visits and
  offline-degraded operation must be seamless for every tile and data source Binnacle renders
  (base map, plugin-served charts, weather, tides, notes), within sensible quotas and expiry.
- Equal, aligned, and consistent (owner rule, 2026-10-17): repeated items in one row or grid are the
  same size (a wider item takes a whole multiple), labels and values sit on shared lines across the
  whole surface, related rows snap to the same column edges, a row never changes shape to report a
  problem, and when space runs out a whole item gives way, never a squeezed or clipped one.
  `docs/design-system.md` section 1 states the rule; the status bar's data-cell grid is the
  reference implementation. Check alignment against drawn guides or measured boxes in a browser,
  not by eye.
- One bar (owner rule, 2026-10-18): there is no top bar. The status bar is the only chrome, and the
  menu and MOB bookend it at full height on every screen; neither ever gives way, and nothing the
  bar opens may cover it. A problem never adds a row, chip, or line: it shows in its own readout or
  in the one fixed Status cell (`buildStatusNotices`). The chart host clips what floats on it, so
  nothing on the chart can paint over the bar and MOB.
- One coherent design system, not disjointed widgets: every new surface uses the shared tokens
  (src/styles/), the shared UI primitives ($shared/ui), the established interaction patterns
  (SlideOver, InlineConfirm, armed confirms, the dismiss stack, 44px targets), and the same API
  conventions (detect-and-degrade clients in the slice, SI store, display-edge conversion). A
  feature that looks or behaves differently from its siblings is not done.

## Release policy: version changes are the owner's call

Do not change the package version, publish to npm, create a release, or tag a commit without explicit
owner approval. Propose the next version with a one-line reason instead of asking which one; the
owner approves it, and the tag and publish still need the owner's go. The full release verification
checklist applies regardless of version size.

`docs/releasing.md` is the operational checklist. Release preparation may update metadata, notes,
documentation, tests, and workflows, but it never authorizes the final tag, published GitHub release,
or npm publication. The npm workflow runs only when a GitHub release is intentionally published.

## Review and build policy

- One review pass per push: `/code-review` on the diff. Skip it for docs-only, dependency-only, and
  release-prep pushes. `/simplify` and `/cleanup` run only when the owner asks.
- Fix high and medium findings. Fix a low only when it sits in lines the diff already touches and
  the fix is local; otherwise list it. Drop nits. Linter and type errors are always fixed, and
  every human maintainer comment on a pull request is addressed. A refuted or by-design finding is
  stated with its reason, never skipped silently.
- One round: re-review only the fix diff, and only when a fix changed behavior. A round that yields
  only lows ends the loop. A finding class flagged twice becomes a deterministic guard (a script,
  lint rule, or test) instead of another review.
- Steps that touch the Signal K integration load the `signalk-development` skill; that replaces a
  dedicated Signal K reviewer.
- Verification: after fixing, run `npm run verify` (plus `npm run verify:browser` when browser
  behavior changed) and confirm green before claiming a step done.

## Pi memory: at most two heavy commands at once

This runs on a Raspberry Pi 5 (8 GB RAM, 4 cores) with 15 GB of swap, so a second concurrent heavy
command (type checks, full lint, test runners, builds, and browser suites) no longer OOM-kills the
session. Keep at most two heavy commands running at once across all sessions and agents, and never
two browser suites at once: earlyoom prefers browsers and reaps the browser together with the Vite
preview and fixture servers. Never run two gates in the same checkout either, because both write
`coverage/.tmp/` and the second run's cleanup fails the first. `NODE_OPTIONS="--max-old-space-size=2048"`
is not required, though it remains a harmless backstop on a memory-heavy run.

## Style rules (override defaults)

- American English everywhere (color, behavior, center, gray), not British. Code, docs,
  commits, comments, and any text passed to subagents.
- No em dashes anywhere. Use a colon, a comma, or two sentences.
- Always use the Oxford (serial) comma in lists of three or more.
- No "&" in human-readable text (UI labels, headings, prose, comments); always write "and". The
  "&" is fine only where syntax requires it: URL query separators, HTML entities, code operators,
  and TypeScript intersection types.
- Default to no comments. Keep only non-obvious why comments. Delete what comments.
- These apply to text I write and to instructions passed to subagents; brief them on the same
  rules so their output does not reintroduce violations.

## Workflow

- Brainstorming artifacts live in `.superpowers/brainstorm/`, gitignored.
- Design specs live in `docs/superpowers/specs/` and build plans in `docs/superpowers/plans/`.
  These are local-only working notes: `docs/superpowers/` is gitignored and is NOT committed to the
  repo. Each differentiator gets its own brainstorm, spec, and plan: active-safety CoPilot, weather
  and routing, anchor intelligence, the liveaboard dashboard, and multi-station watch handoff. The
  offline and PWA pipeline is the spec immediately after the foundation.

## Shared skills

Domain expertise for this repository lives in the shared skills installed for both Codex and Claude Code from `~/src/nearlcrews-agent-toolkit` (Claude Code: `/skill-name`; Codex: `$skill-name`; both hosts also select them from their descriptions). Load these before working here:

- `svelte-maplibre-stack`: Svelte 5, Vite 8, MapLibre GL JS 6, PMTiles, Terra Draw, uPlot, Comlink workers, Serwist, Biome, Vitest, Playwright, and dependency-cruiser idioms and lifecycle rules.
- `maritime-ui`: helm-facing presentation, alarms, routes, weather, AIS, and the operational safety contract.
- `signalk-development`: Signal K plugin and webapp lifecycle, server APIs, deltas, route security, package metadata, App Store, registry score, plugin CI, and release readiness.
- `standardize-project-toolchain`: toolchain audits, lint, type, test, and CI alignment, and Node or TypeScript floor decisions.
- `better-accessibility, better-colors, better-layout, better-typography, and better-writing`: UI copy, layout, color, type, and accessibility.

To delegate, spawn a general-purpose subagent and tell it which of these to load; there are no per-host agent definitions.
