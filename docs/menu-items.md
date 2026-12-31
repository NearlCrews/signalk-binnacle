# Menu items

The Binnacle Chartplotter menu groups every chart action by intent. Optional features stay visible
when unavailable and explain what provider, access, connection, or sensor is missing. Server-backed
panels distinguish loading, retained-data refresh, empty results, and failure.

Navigation output is advisory. Confirm the destination, route, chart coverage, weather age, tide
source, and surrounding traffic before relying on it.

## Finding a tool

Open **Menu** and type in **Filter menu**. Try `safety ais` for nearby vessels or `text size`
for Display. Filtering also works while you customize the toolbar. A dimmed tool still explains
what it needs when you tap it.

With the menu open, press `/` to focus the filter. Press Down Arrow to move to the results,
then Enter to choose a tool. Escape clears a focused filter before it closes the menu.
The next time you open the menu, all groups are visible again.

## Chart

- **Center on boat** moves the chart to the latest vessel position. It is disabled while the chart is
  loading, before GPS is available, and when the last fix is stale.
- **Follow boat** keeps the vessel centered until the chart is panned. A stale GPS fix only pauses
  recentering: Follow stays armed through the outage and resumes on the next fresh fix. While the
  chart is rotated (course-up or heading-up) and the boat is making way, Follow adds a bounded
  look-ahead that sits the boat low on screen so the water ahead gets the pixels.
- **Orientation** cycles north-up, course-up, and heading-up. The launcher tile reads Orientation
  with the current mode on a quiet second line, and the bar tile shows the bare mode name, which
  flips on tap. North-up is the default; the rotating
  modes are explicit, profile-owned choices. Heading-up needs fresh true heading and course-up
  needs fresh COG with way on; a stale or missing reference falls back to north immediately.
  While a rotating mode is chosen, the status strip's Chart cell shows what the chart is doing and
  its reference (Chart · COG, Course up), and one tap on the cell returns to north up. When the
  reference fails, the cell says North up in the caution voice, and the Status cell reports the
  fallback, with its reason and a Use north up action in the Status list.
  Rotation gestures stay disabled; the mode is the only author of chart bearing, and the chart
  stays flat (never pitched). Zoom controls provide gloved-hand alternatives to pinch, and
  the compact labeled scale reports nautical distance.
- Long press, right-click, the Context Menu key, and Shift+F10 open chart actions. Keyboard actions
  use the chart center.

- **Layers and charts** opens to chart sources first. At larger text sizes, the controls can
  move below the layer name. Use the sliders icon for opacity and the gear for settings.
  Signal K chart discovery can be retried without
  removing the last loaded sources. A broken source cannot stop the chart from opening. URL-backed
  PMTiles imports accept bounded HTTP or HTTPS URLs, validate metadata, and persist locally. Plain
  URLs may sync when Signal K writes are available. Every query-bearing URL defaults to device-only,
  and explicitly enabling sharing sends the complete URL to Signal K. Closing or superseding an
  import cancels its metadata request. User chart detail can stage a replacement URL, refresh the
  current URL's metadata, and change server sharing while retaining the chart id, visibility,
  opacity, and stack position. A failed replacement restores the accepted chart. Overlays remain in
  their own tab with visibility, opacity, management, and stacking controls. Signal K style-document
  sources remain listed with details available for inspection, but they are disabled, forced off,
  and identified as unsupported instead of appearing as blank charts. Chart overlays under
  **Chart overlays and marks** include seabed infrastructure (power cables, telecom cables,
  pipelines, and wind farms), maritime jurisdiction lines, and protected areas. All default hidden;
  the infrastructure layers exist for anchoring decisions, since a submarine cable or pipeline is
  no-anchor ground. The ambient chart badge on the map corner grades the current view from these
  layers: server and user charts count through their own bounds, and the NOAA ENC counts as a
  nautical chart through its actual regional coverage list rather than its near-worldwide service
  envelope, so mid-ocean still reads Outside chart coverage. Bathymetry references (GEBCO,
  EMODnet, BlueTopo, Seascape) never flip the badge: they carry no aids to navigation and are not
  reduced to chart datum. Tapping the badge opens this panel. When no nautical chart is on, the
  Charts tab says so at the top and states that depth shading does not count as a chart, and a
  line beside Add a chart sets expectations outside US waters. In US waters with no chart on, a
  dismissible chart-corner banner offers to turn NOAA ENC on, graded against the boat's own fix
  and NOAA's published regional coverage. The offer waits while a menu, panel, or editor is open,
  including full-screen Instruments.
- **Offline charts** stays visible without Chart Locker and explains installation, startup, access,
  and chart-loading requirements. It manages saved areas, automatic caching, installed charts, and
  storage. The installation probe distinguishes a missing plugin, refused access, and a service or
  network failure. The tile's second line reports the cache or the access state, and the
  access-needed Sign in in the Status list opens Signal K administrator sign-in directly.
  Return to Binnacle after signing in; Chart Locker retries automatically. If Signal K already reports
  an administrator session, a Chart Locker refusal is shown as an access error with retry instead.
  Accepted saved-area downloads recover by area identifier when the immediate job response is lost.
  Repeated status failures offer a Retry for the area status without starting another download. Removed chart
  sources are labeled, existing cached coverage is preserved, and re-download stays blocked until an
  adjusted copy uses available sources. Saved-area cards lead with an at-a-glance summary: plain
  detail level, chart count with any unavailable ones, and the approximate span in nautical miles.
  From an active route or a saved route's passage plan, an advisory route-coverage check samples a
  chosen 1, 5, or 10
  nautical-mile corridor (the route line and both edges) against the ready saved areas, the
  catalog coverage of their included charts, and a requested detail level; it reports Complete,
  Partial, or Unknown, highlights uncovered and insufficient-detail stretches read-only on the
  chart, and states that it does not certify navigation or passage safety. Changes to the route,
  provider, chart catalog, or saved-area coverage invalidate the previous check. Provider readiness
  stays a separate readout. Failed settings writes retain the selected values with an error and
  offer a targeted retry without claiming the server accepted the change.
  See the [Offline charts guide](offline-charts.md).

## Navigate

Use **Refresh list** to see saved routes, waypoints, or tracks from another station.
When planning a passage, **Use current time** resets the departure to the local minute.

- **Routes** loads Signal K route resources independently of the live WebSocket. Creating, editing,
  importing, reversing, deleting, activating, stopping, skipping, and chart-side route actions
  require write access. Route activation, stopping navigation (in the panel and on the navigation
  strip), and chart-position navigation require confirmation. Failed
  refreshes keep the last accepted list and offer Retry. Secondary card actions live in a labeled
  overflow menu, which also carries Rename route and a read-only passage plan: the same leg table,
  planned arrivals, plan speed, and departure the edit session shows, reviewable without entering
  chart edit mode, with a link to check the route's offline chart coverage. Saving from the panel
  offers to start navigation on the route just drawn, using the same confirmation. The strip's
  Save is a quick save under the working or dated name, which Rename can change afterward. On a
  server with no routes resource provider the panel names the one-time Resources Provider step
  with a Check again action. Route ids, names, geometry, and collection size are bounded before
  use. GPX imports
  accept at most 5 MB, 100 encountered routes, and 10,000 encountered route points. Malformed
  coordinates are skipped, but their records still count toward the limits. **Edit route points
  without dragging** provides decimal-degree coordinate entry, chart-center additions, insertion,
  movement, ordering, deletion, and Undo for the edit draft. Existing route and point metadata are
  retained when geometry changes. Passage weather states its model source and fetch age, identifies
  retained or partial data, and leaves arrivals outside the forecast window unassessed rather than
  copying the nearest forecast hour.
- **Waypoints** loads standard Signal K waypoint resources, supports chart drops, edits, deletes,
  location, and confirmed navigation. Navigation sends the waypoint's resource reference so the
  destination name reaches the navigation strip and other stations. The panel searches name and
  description ignoring case and accents, sorts by name, distance, or bearing with fresh-fix-only
  metrics, and states its render and ingestion caps. Locate and a confirmed navigation start both
  collapse the phone panel so the chart and the guidance strip stay visible, and failed loads offer
  Retry. The chart drop dialog also offers Save and navigate, which saves the mark and arms the
  same destination-naming confirmation; plain Save stays primary and edit mode never offers it. On
  a server with no waypoints resource provider the panel names the one-time Resources Provider
  step with a Check again action instead of blaming the connection. A chart-selected mark stays
  visible even outside the current search or result cap without changing the search. Failed saves
  retain the entered values, and canceled row confirmations restore focus. See
  [Waypoints](waypoints.md).
- **Tracks** records a segmented local track and manages saved Signal K track resources. GPS gaps
  remain gaps, server mutations update the UI immediately, and route conversion uses only the latest
  continuous segment of the active recording. Retrace requires confirmation, failed saves retain
  the entered name, and failed resource loads offer Retry without a startup toast. A server with no
  tracks resource provider is detected, Save is disabled, and the
  panel names the one-time Resources Provider step with a Check again action. See
  [Tracks](tracks.md).
- **Autopilot** consumes the Signal K v2 Autopilot API when a provider plugin supplies it. The
  status strip's AP cell opens the panel and shows engaged or standby only when that state is known and fresh.
  Engage, disengage, tack, and gybe each take an armed second tap naming the action and mode;
  changing mode while engaged also requires confirmation. Heading nudges are direct while engaged
  and disabled on standby or when state is untrusted. Unknown, stale, and lost state never imply
  standby: the panel warns that the pilot may still be steering and keeps a confirmed disengage
  action available when provider access permits. Changing the pilot or action context invalidates
  an armed confirmation. Absent-API, absent-provider, access, and unreachable states are distinct,
  and the helm remains responsible.
- **Logbook** reads and writes the ship's log through the signalk-logbook plugin. The panel shows
  entries from the last two days, newest first. Taking a watch handoff, starting or stopping
  navigation, and dropping or raising the anchor each offer a suggested entry. You can add a
  suggestion to your draft without losing text or line breaks. Nothing is logged until you save.
  A pending or failed save preserves the draft, as does closing the panel. If a save is
  unconfirmed, check recent entries before retrying.
  **Refresh entries** and bounded visible-panel refreshes update the
  list; failures retain the accepted entries with an explanation. Access requires a Signal K
  administrator browser session, not a read-write device token. **Sign in to Signal K (new tab)**
  and **Check again** provide recovery. Absent-plugin, access, and failure states are distinct, and
  the landing state explains installing the plugin from the Signal K App Store.
- **Playback** reviews bounded 1-hour, 6-hour, 24-hour, and 7-day ranges from one available
  history provider. Each range has a fixed adaptive resolution and row cap. The range-owned track,
  scrubbed marker, and four-metric readout share the same accepted provider snapshot. The readouts
  distinguish average depth below the transducer, peak apparent wind, average pressure, and average
  SOG from instantaneous readings. A sample without position hides the replay marker. Automatic
  playback offers Slow, Normal, and Fast (0.5x, 1x, and 2x), pauses when the document is hidden, and
  is disabled for reduced motion; manual stepping and scrubbing remain available. Playback is
  historical, while alarms continue monitoring live data. Loading, no-provider, empty, and failed
  states are distinct. A failed range retains and
  correctly labels the accepted range, Retry repeats the failed request, and Latest moves to its newest
  loaded sample without another network query. Tracks records the boat's own
  breadcrumb trail; Playback reviews the server's recorded history. They cross-link: a saved track
  carries per-point times when the recording had them, its card shows the recorded span, and a
  Play back this span action enters Playback at the track's start, widened to the smallest range
  that covers it. Tracks older than the seven-day history window say so instead of failing.
- **Find places** searches chart notes and places, including cached offline results. The layer
  row for the same data is named Places, so one noun covers the panel, the pill, the toolbar
  action, and the overlay.
  Loading, zoom limits, hidden layers, empty results, offline cache, and provider failure remain
  distinct. Its direct Show places on chart control uses the same visibility state as Overlays. See
  [Find places](find-places.md).
- **Measure** arms chart taps for rhumb-line distance and true bearing. Points can be selected through
  a 44 px chart target or the strip, moved deliberately by drag, chart tap, or chart-center keyboard
  workflow, entered or moved through **Enter measurement coordinates**, deleted, and restored through
  operation-based Undo. The strip shows both legs adjacent to
  a selected point, while collision-managed chart labels show distance only above a bounded zoom.
  Clear confirms, nested Escape cancels a confirmation or movement before ending Measure, route editing is excluded in
  both directions, and selecting Measure again preserves current work. See [Measure](measure.md).

## Safety

- **Nearby vessels (AIS)** carries a live count of danger-grade collision contacts on its menu
  entry, and a named contact on the collision strip opens that vessel's detail here directly. It
  searches reported names and Maritime Mobile Service Identity numbers,
  filters collision risks and getting-close targets, then renders up to 500 matches by distance,
  closest point of approach (CPA), or name. A list row or generous chart hit target opens the same
  live in-panel detail, and the selected chart target gains a ring below the collision styling.
  Stale or absent own GPS removes derived distance and bearing instead of showing frozen values. An
  expired selected target returns to the live list instead of freezing its values. The panel labels
  a disconnected Signal K stream, shows collision severity, and exposes target identity, position,
  course, heading, speed, CPA, time to closest point of approach (TCPA), navigation state, and a
  plain-language ship type with the reported numeric id.
- **Radar** stays discoverable without a provider and explains what is missing. Controls report radar
  identity, control-write state, spoke-stream health, renderer health, and stale pictures. Transmit
  requires confirmation, Standby stays immediate, complete native zones, no-transmit sectors, and
  rectangles have atomic form and chart editors, and Open overlay settings moves directly to the
  Overlays view. Rejected area writes retain the draft for **Retry save** or **Discard draft**, and
  canceling the emission confirmation restores focus without saving. See
  [Marine radar](marine-radar.md).
- **Anchor watch** prefers the Signal K Anchor API, then the signalk-anchoralarm-plugin, and falls back
  to a browser-only watch. Read and write access is enough for either server path, and a server that
  refuses the drop is named in the panel rather than passed over. A drop that the plugin watches is
  placed under the bow when the server knows `sensors.gps.fromBow` and the heading is fresh. A fresh
  GPS fix is required to drop. Lost GPS makes browser drag detection visibly degraded, while a server
  watch remains active independently. A browser watch whose GPS fix stays lost for about 30 seconds
  sounds the anchor tone and shows an "Anchor watch: no GPS" strip with per-episode Acknowledge
  (which re-arms when the fix returns) and Raise. Acknowledging any anchor strip leaves
  Acknowledged in that action's place and keeps Raise anchor one tap away while the condition
  persists. A stream reconnect's stale server state is
  reported as "Anchor watch state is stale: reconnecting to the server." only after about 5 seconds
  and is never worded as a GPS loss. Server-mode changes require write access; client-mode changes
  stay available. Conflicting actions are locked until completion. In server mode, **Edit anchor
  position** offers decimal-degree fields and a separate **Move anchor** confirmation. A rejected
  position write preserves the draft for **Retry position**. The tide summary names the station,
  datum or unknown datum, fetch age, and dated event times with a time zone. Its distance is from
  the anchor or fresh vessel fix, not the chart center. Predictions do not adjust the watch radius.
- **Man overboard** captures the press time and available fresh position when its confirmation
  opens. If another station raises the alarm during confirmation, Binnacle keeps the incoming
  mark. Otherwise, confirming saves the mark locally and publishes it as a Signal K
  `notifications.mob` delta. Without a fix, the alarm still sounds but has no position.
  An unconfirmed raise lost to a closed socket is
  replayed on reconnect with its original position and time, not the boat's later fix. The strip
  warns when server sharing is unconfirmed or blocked. A received MOB without a valid original
  time reports elapsed time as unknown. Steering to the mark and canceling MOB require separate
  confirmations tied to the current mark and course; steering warns about replacing an active
  course and any coupled autopilot. Closing the alarm never means the person has been recovered.
  Only the station that raised an MOB can clear it. Cancel on any other station keeps the strip up
  and says so when the server refuses.
- **Alarms** lists bounded, validated Signal K notifications by severity, and its menu entry carries
  the live count of raised generic alarms. Any inbound alarm or emergency grade notification outside the
  dedicated hazards sounds a shared tone and raises a safety strip offering Silence, Acknowledge,
  Mute here, and Open Alarms; within those two grades the notification method field is honored with
  an audible-safe default, warn and alert grades stay visual by design, and a device-local mute
  never swallows a newly raised alarm. Warn and alert grades show on the status strip as a count
  ("3 alerts") that opens Alarms. A shoaling depth raises a Shallow water strip in the safety
  rail with the depth, the limit, and its datum; its Acknowledge quiets this display only and names
  the depth it sounds again below. The acknowledgment lapses at once when the water clears the limit
  by the larger of 0.2 m or 5 percent, or once the watch has gone a minute without alarming or has
  been paused for a minute; a re-sound after further shoaling is logged as a new raise. The rail notes when the shown alarm was raised and, while
  this display cannot sound alarms, says so. Silence and Acknowledge require a server-actionable
  notification and write access. A pending row action does not disable unrelated alarms. Server
  acceptance alone is not confirmation: Binnacle waits for a matching state update, checks the
  server after a bounded wait, and offers retry if status remains unconfirmed. **Mute here** stays
  available for this display even when server actions are unsupported, blocked, or pending.
  Acknowledgment marks an alarm as seen; it does not resolve the condition, so an acknowledged alarm
  goes quiet and keeps its strip, marked Acknowledged, until the condition clears. Silencing or
  acknowledging at any station quiets this one too, the MOB and anchor alarms included.
  A disconnected stream is labeled because displayed
  alarm state may be stale. Collision warnings publish as visual-only Signal K deltas, while danger
  alarms use the Notifications API with visual and sound methods. A danger alarm left behind by a
  display that closed or went to sleep is ended by any open display that has write access, a live
  connection, a fresh position, and no vessel it grades as a risk or cannot assess, once the alarm
  has gone about three minutes without a refresh. An alarm for a radar target is left up, because
  other displays may not follow that radar. Collision and shallow-water
  settings stay in safe numeric bounds, in SI internally, with conversion only at display inputs.
  The shallow threshold merges the server's depth zones with the locally configured limit
  conservatively: whichever bound is deeper governs, so the server can tighten the alarm but never
  quietly loosen it. The panel names which one is in force and says when no depth source is
  publishing. The collision and shallow water alarms can each be turned off on this display, after a
  confirming tap, and stay off across a reload until turned back on. An alarm that is off gives no
  sound, no safety strip, and no spoken alert; the collision alarm also stops publishing from this
  display, and the shallow alarm also quiets the depth zones the server sets on the path in use. The
  chart, the AIS list, and the depth readout go on showing the risk, a handoff snapshot records both
  the risk and the alarm as off, and man overboard, the anchor watch, and every other server alarm still sound.
  **Local fallback off-course limit** and its mute control affect only this display's
  fallback monitor, not a server-owned off-course alarm. Resetting collision thresholds does not
  reset the shallow-water limit. Alarm audio is reported where an alarm lives, not in the status strip: the Alarms and
  Anchor watch panels state the grade (blocked until this display is tapped, failed to start, or
  unavailable on this display), and the Help setup checklist carries it as a row. Any tap or key
  anywhere attempts to enable audio, and the status reflects whether the browser actually allowed
  it. The status strip remains reserved for helm readings. One alarm sounds at
  a time through a single audio authority: man overboard and an escalating collision danger
  interleave at the top, lower alarms rotate with bounded reminders, and courtesy tones yield.
  **Alarms this session** combines generic notifications with dedicated MOB, collision, anchor,
  shallow-water, and off-course events. It retains source identity and observation time, and records
  accepted acknowledgments and device mutes without inventing success for failed server requests.
  Lost monitoring and a transfer to server-owned alarming are status events, not proof that a
  hazard cleared. A handoff snapshot includes a bounded summary of the latest entries.
- **Watch handoff** takes a timestamped review-status snapshot for the change of watch: fix and
  source age, course with cross-track error and a basis-qualified time to go, raised alarms and
  the collision mute expiry, the top CPA and TCPA contact with assessment health, depth watch
  state, radar health, weather and tide ages, whether the active route's offline coverage was
  checked, and a short operator note. Snapshots share between stations through Signal K
  applicationData (global scope); when that store is unreachable they queue on the device and sync
  on reconnect, and every record states whether it is shared, waiting to sync, or on this device
  only. Facts are rendered at snapshot time so stale inputs read as stale, taking a snapshot
  mutates nothing (no acknowledgments, no navigation changes), and the surface reviews status; it
  never declares it safe to take watch.

- **Lock screen** shields a wet helm from rain and spray taps. The man-overboard key and the
  safety alert rail stay genuinely tappable through openings in the shield, alarm dialogs work
  above it, and slide-to-unlock (or holding Enter on the handle) releases it. The lock is
  session-only: a reload always comes up unlocked.

## Weather

- **Forecast** opens a weather mini-map at the navigation chart view. Wind and waves start visible on
  a fresh install. Cached data is labeled with source and fetch time, stale data remains visible, and
  a manual Retry bypasses automatic backoff after a failed fetch. Reopening follows the current
  navigation chart view, not the previous mini-map center. Conditions at the boat require a fresh
  GPS fix, refresh on a bounded cadence while visible, and retain accepted data when a replacement
  fails. Returning to the page checks whether a refresh is due without bypassing that cadence.
  Forecast times are not observation or fetch times, and stale or unknown ages remain explicit.
  Animation pauses while hidden and cannot play without loaded grid frames.
  Wind particles show flow direction; reduced motion uses static arrows with arrowheads. Pressure
  contours are spaced every 4 hPa, so uniform pressure or a small pressure range can legitimately
  show no lines. Zoom out to inspect a wider area; a blank contour layer is not a missing point reading.
  Provider point requests are time-bounded, warning intervals are validated, and
  missing optional warning labels receive bounded fallbacks. Open-Meteo marine fields are omitted
  when the provider's sea-snapped coordinate is too far from the requested grid cell. Provider
  warnings state when warning data is unavailable or cached. The routes shown on the chart draw
  read-only over the forecast with their named waypoints; they are not offered as a weather layer,
  cannot be edited there, and never imply the forecast was routed along the path. Background weather
  warnings can request data with the vessel's fresh coordinates while Forecast is closed. See the
  [privacy disclosure](profiles.md#network-privacy) for external provider requests.
- **Tides and currents** independently selects tide-height and tidal-current stations. Automatic mode is the
  session default, prefers signalk-tides for tide height, and uses NOAA CO-OPS as the US-waters
  fallback and current source. Up to eight NOAA stations of each kind are listed within the supported
  radius. A manual choice fetches that exact NOAA station, survives chart pans for the session, and
  can be reset independently or together with **Use nearest stations**. Straight-line distance from
  the chart center is guidance only and does not guarantee that a station represents local water
  movement. Filled tide markers, hollow current markers, and their loaded prediction labels are
  tappable by mouse or touchscreen; a station selection reveals the layer, opens the panel when
  needed, and expands a minimized panel. When chart markers overlap, the highest visible overlay
  owns the gesture. Cached readings, accepted station choices, provider attribution, and nearby
  catalogs survive a failed replacement, and **Retry** bypasses the automatic cooldown. A valid
  empty response reports that no predictions are in the current window. The station lists only report
  that none is nearby once a search has actually finished; before one starts, while one runs, or
  after one fails, the panel explains the real reason instead of making a claim about the water.
  Provider station and event payloads are validated and bounded, and CO-OPS station identifiers are
  constrained before URL construction. A valid current remains visible when tide-height data is
  missing. Tide heights name the supplied datum or **Datum unknown**, not an assumed universal
  chart datum. Events include a date and time zone, current bearings describe flow **toward** a
  true bearing, and fetch age is unknown when the provider supplies no trustworthy fetch time.
  Choices are not persisted across reloads.

## Instruments

- **Instrument dock** opens the live instrument tiles. Each tile leads with its loud abbreviation
  (SOG, HDG, AWS) over the quiet long name, states render as tinted chips (Alarm outranks Stale,
  and Stale outranks a zone Warning computed from the untrusted value), a stale tile keeps its
  retained number at muted contrast with its age on the secondary line, and the wind tile's angle
  freshness folds into the same chip line. Heading shows **°T** for true or **°M** for magnetic.
  A **COG** label means the tile is showing course over ground in place of heading. Relative
  wind angles use **P** for port and **S** for starboard, such as **S 47°**.
  Customize can show, hide, and reorder tiles,
  including bounded discovered batteries, engines, tanks, solar controllers, and cabin sensors. A
  Rescan checks the live Signal K model first. When a registered history provider is available, it
  also checks the preceding year for concrete paths that populated under `vessels.self`, so seasonal
  equipment can be configured while stopped. Previously recorded readings stay selectable and
  visibly marked until live data arrives. Binnacle never presents a stored sample as a current
  reading. Dynamic labels identify both the reading and its source, such as RPM · Port engine, and
  the Customize list automatically disambiguates any future repeated label. An absent or failed
  provider leaves live discovery working and reports the reduced scan. An intentionally empty
  selection explains how to add a tile. Duplicate, invalid, and oversized saved selections are
  normalized. Each tile's detail names the live Signal K source of the shown value, and on
  watch-critical paths a bounded recent-source trace adds a cue: Source changed with the prior
  label, or Multiple recent sources when they alternate, within a ten-minute window. Each path
  traces alone, so unlike references (magnetic versus true heading) are never compared, and a
  reconnect starts the trace fresh. When two or more sources fed the shown path within that
  window, a Recent sources list names each source with its own formatted value and age, neutrally
  and without judging disagreement. Staleness honors the server first: a path the server declares
  timed out under its meta.timeout reads Stale (server declared) with the last good value retained
  and aged from its measurement timestamp, using receipt time only when a legacy sample lacks one.
  The detail names the source that went quiet. Because the
  server declares staleness per source, a declaration for a source other than the one feeding the
  shown value never marks the path. A path's explicitly declared meta.timeout also replaces the
  ten-second client staleness window on its tile, so a legitimately slow sensor is not flashed
  stale, and a declared timeout of zero means never stale. Late or invalid samples do not make an
  old reading fresh. Customize supports drag handles, keyboard movement, and **Reorder** menus
  with **Move up** and **Move down**. Invalid numeric settings restore the last valid value and
  announce the rejected entry.
- **Data trends** shows zero to eight profile-owned instrument trends in saved order.
  Axis labels follow the display text size and the crosshair follows the theme.
  Customize groups the available readings by category, supports touch and keyboard reordering, keeps
  unavailable saved selections removable, and disables a ninth addition without hiding it. Opening
  the panel discovers live dynamic instruments even when the Instrument dock has never opened. Rescan also
  checks registered history providers for previously seen readings and marks those without live data.
  Each chart resolves an ordered Signal K path fallback and one history provider without merging
  sources. A nonempty 24-hour history series wins per chart; otherwise the bounded, in-memory
  session recorder is used. That session window does not survive reload, and an unselected focused
  instrument starts recording only when its focused chart opens. Provider checking, partial failure,
  total failure, true empty history, session fallback, and no samples remain distinct. Every chart
  identifies its provider, path, and reference and includes a touch and keyboard timeline scrubber
  plus a textual latest, minimum, maximum, start, and end summary, and a data-coverage line
  (percent of samples present, longest gap, newest sample's age, marked Partial or Stale when
  warranted) that is visible and read by screen readers. Eligible instrument details can
  open one focused trend without changing the saved overview. Back restores the same detail and
  focus, while Close returns to the chart.
- **Instrument dashboard** opens the installed KIP webapp in a new tab; the tile's quiet second
  line names both the acronym and the new tab. Transport or access failures keep its
  availability in the checking state instead of claiming KIP is absent. A blocked pop-up produces a
  visible message.
- **AI advisor** shows the signalk-openrouter-companion plugin's analyzer reports: advisory prose,
  dated and age-qualified, refreshed while the panel is open. **Run now** sends the analyzer's
  configured vessel telemetry through OpenRouter to its selected model provider and may use paid
  credits; **Refresh reports** only reads saved reports. An accepted asynchronous run stays pending
  until completion, failure, or a bounded status timeout, and closing the panel does not start a
  duplicate run or claim completion. Budget refusals and missing, stale, or invalid report times
  remain explicit. These report notifications do not sound an alarm; separate provider alarms still
  follow the ordinary alarm path. The absent-plugin landing explains what the companion is. See
  [AI guardrails](ai-guardrails.md) for the distinction and telemetry disclosure.

## Settings

- **Display** groups the helm display environment: a true-black screen dim that stays pointer
  transparent and never exceeds the alarm-distinguishable floor, the direct Day, Dusk, and Night
  theme choice, the opt-in automatic day and
  night theme (from the boat's day and night signal with a solar fallback, paused by a manual
  choice until the next boundary), the bright-sun chart contrast for direct sunlight, and the
  interface text size from 100 to 130 percent with controls no smaller than 44 px. All five travel
  with the active profile. With auto theme off, sunset raises a one-time offer to switch to the
  night theme. **Turn off dimming** clears the dim level. When a manual theme pauses automation
  and the display has a recommendation, **Resume automatic theme** applies it immediately.
- **Night mode** (bar label: Night) goes straight to the night-red theme in one tap, never through
  dusk's brighter palette, and is lit while night-red is on. Turning it off returns to the lighter
  theme last in use on this device (Dusk until one is known). It can be pinned to the bar; Display
  keeps the full choice and the automatic theme.
- **Profiles** (tile subtitle: the active profile, or units, sync, and privacy when none is active)
  saves portable chart, weather, threshold,
  toolbar, instrument, Data trends, track,
  unit-fallback, planning, chart-orientation, and preferred anchor-radius settings. The active profile saves
  automatically after a short debounce. Each device keeps its own active choice, while profiles and
  the default sync
  through the authenticated Signal K account. A remote change to the active profile is offered for
  explicit application or rejection so the chart does not change underneath the navigator; the
  prompt names the setting categories that differ, and the Profiles tile carries a count of one
  waiting update so the offer is discoverable without opening the panel. Switching profiles happens
  in the panel, one tap per profile. The
  browser persists the last-applied setup separately, so an unresolved update survives reload.
  Imports are
  size-limited, deeply validated, bounded, and report the number saved. Profile names, ids, settings,
  timestamps, list sizes, journals, and server documents are validated before merge. Without server
  write access, edits remain queued locally, and delete confirmation warns that a server copy may
  remain. The panel reports Local, Waiting, Syncing, Synced, Conflict, and Error states, offers Retry,
  and keeps secondary card actions in a labeled overflow menu that flips and clamps within a narrow
  viewport or scrolled panel. Device privacy actions can forget only the local Signal K token or erase
  Binnacle-owned local settings, caches, IndexedDB data, profiles, and credentials. Full erasure is
  blocked while safety or unsaved navigation work is active and never deletes or revokes server data.
  Synced profiles return after sign-in and sync, while unsynced profiles and edits are permanently
  lost. Profile writes are suspended during erasure so queued work cannot recreate local data. See
  [Profiles and settings](profiles.md).
- **Help** opens the permanent help panel: the safe-use framing (an advisory chartplotter, not a
  navigation chart), a live Get set up checklist (nautical chart on, GPS position seen, read and
  write access, alarm sound, and server saved-data storage, each with one action, retiring itself
  once the durable rows pass, plus an informational HTTPS row that explains browser offline caching
  but never keeps the checklist open on a plain HTTP server), the reference-map-versus-charts distinction, Signal K access and
  alarm-sound setup with direct actions, what each connection state means, a When something looks
  wrong section covering staleness and unassessed AIS targets, a marine glossary including the
  Keel, Surface, and Xducer depth datums and Signal K itself, operating-context checklists for a
  coastal day, a night passage, and lying at anchor, and a reset for the chart hints. The
  first-run orientation banner reopens from here; dismissing it persists per device, and its
  Set up charts action opens the Charts tab.

## Toolbar and status strip

- The status bar is the only chrome: there is no top bar. The menu and MOB are its two ends, full
  height at every size, the menu at the leading end and MOB at the trailing end. Neither ever gives
  way, and MOB is the second keyboard stop after the menu. Anything the bar opens (the menu, its
  phone sheet, the Status list, More) opens above it and never covers it; a tap on the bar while one
  is open closes it and acts in the same tap, and an alarm-grade safety event closes them all.
- The bar carries pinned actions, chosen by tapping tiles while customizing. The default set is
  Center, Follow, Charts, and AIS; AIS keeps one Safety action thumb-reachable with its live
  collision-risk count. The menu is never a pin, since it is always the bar's own end; a stored Menu
  pin from an earlier version is dropped. Pinned actions can be dragged, moved with the keyboard, or
  changed through their **Reorder** menu's **Move up** and **Move down** actions, and moves count
  slots on the bar as shown. Moves preserve focus and announce the new position; Reset requires
  confirmation. The actions are equal tiles, an icon over its label, centered as a pair, and while
  the bar has a column for each they take one bar column each, centered between the ends as closely as whole columns allow. When the
  bar cannot fit its actions, **More** exposes the overflow; the helm row holds four tiles.
- The readouts are one grid of equal columns. Every readout is a cell with a caps label over its
  value, every value is one size on one shared baseline, and the position takes two columns. The
  Status cell leads them. On a display about 1,890 px wide at the default text size, the bar is one
  helm row: the menu, Status, AIS, SOG, COG, HDG, and Depth, the pinned tiles, then the chart
  orientation, anchor, and autopilot cells when present, each in its own column, the position, the
  time (which the autopilot displaces while the anchor watch is also showing), and MOB. Narrower
  displays put the tiles on their own row under a wrapping grid of whole cells, between the two
  ends. When the readouts do not fit, whole ones give way: the time, then the position, then AIS
  and one of COG and HDG. A phone held sideways keeps one row with slim ends, and very large text on
  a narrow phone sets each label beside its value so the bar stays short.
- A problem with one readout shows in its own cell: dashed SOG and COG in the caution voice while the
  fix is lost, Depth Paused while the shallow watch is paused, Last fix with its age on the position,
  and the anchor, shallow, and autopilot states in their cells. The Status cell stays in place.
  The depth label uses **Keel**, **Surf**, or **Xdr** for depth below the keel, surface, or
  transducer. Tap the reading for the full reference or the current warning.
  **Link up** and the green dot indicate the Signal K connection only. An emergency replaces them
  with **Alarm**. Device notices take priority in this cell, with the worst problem in red for a
  dropped link, Offline, or failed radar and amber for a caution, plus a count of the rest.
  Tap for the full list, worst first, with an explanation and action for each problem.
  The list includes Data link failed with Retry, a lost or
  silent connection with Reconnect, Offline, No GPS fix, Waiting for GPS with Help, a collision or
  shallow water alarm turned off with Turn on, a collision alarm mute with Unmute, a paused shallow watch, the alerts count (warn and alert grades, which sound
  nothing and raise no strip; Open Alarms), unassessed AIS targets with Open AIS, a weather warning
  with Open forecast, radar trouble with Open radar, an orientation fallback with Use north up,
  Chart Locker sign-in (Sign in) or trouble (Retry or Open offline charts), a ready update with
  Reload, and the alarm-sound notice, which appears while a watch is armed (anchor, shallow water,
  AIS targets in range, an active route, or a raised alarm) on a display that cannot sound it:
  **Alarm sound off** with Enable while the browser blocks audio, **Alarm sound failed** with Try
  again after the device failed, and **Alarm sound unavailable**, which only explains, where Web
  Audio is missing. Live problems are announced once each as they appear.
- Readouts explain themselves on touch: tapping the AIS cell, the Depth cell, or a fallen-back Chart
  cell shows its explanation as a transient note above the bar. The anchor cell opens Anchor watch,
  the AP cell opens the autopilot, and every tappable cell and Status list action is a full 44 px
  target. Short screens use compact spacing without shrinking the 44 px controls.
- While the Signal K link itself is down or silent, the readouts that pause with it (GPS, speed,
  course, heading, and the depth watch) are subordinated, with a dashed underline on any held value,
  so the strip presents one failure with one action. Radar health is excluded: it rides the radar provider's own stream, not this link.
