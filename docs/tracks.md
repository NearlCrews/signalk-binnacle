# Tracks

The Tracks menu records the vessel's breadcrumb trail, keeps the active recording across reloads,
saves completed tracks to Signal K resources when the server is configured to store them, and can
derive a route from the latest continuous segment. Track output is advisory. Review any derived route
against the chart, hazards, conditions, and the vessel's capabilities before navigating it.

## Quick use

1. Open **Menu**, then **Tracks**. Recording is already active when a fresh vessel position is
   available.
2. Use **Pause** before a period that should not be part of the trail. **Resume** starts the next kept
   point as a new segment.
3. Review the point count, distance, elapsed duration, average speed, and top speed. Choose **Speed**
   or **One color** for the active line.
4. Select **Save**, name the track, and wait for the server write. The accepted prefix moves to Saved
   tracks. Any fixes captured during the request stay in the active recording.
5. Use the eye control to show or hide a saved track. Download exports that saved track as GeoJSON.
6. Use **Discard** only to clear the active recording. It does not delete a saved server resource.

On a secured Signal K server, Save, Save as route, Retrace track, and Delete in Saved tracks require read and write access.
The panel explains when the current grant is read-only.

Saving also requires the server to have track storage. Tracks are not a standard Signal K resource
type, so a stock server has nothing behind the tracks collection. Until an administrator enables it,
Save stays disabled and the panel names the one step that fixes it. See Server provisioning below.

## Recording

- Recording begins automatically when Signal K supplies a fresh, valid `navigation.position`.
- Points are stored in SI with latitude, longitude, Unix time in milliseconds, and speed over ground
  in meters per second.
- The default thinning policy records after 10 seconds and 10 meters of movement. Stored profile
  settings are accepted only within 1 to 3,600 seconds and 1 to 10,000 meters.
- Stale, malformed, repeated-timestamp, and out-of-range fixes are ignored. Negative speed is
  normalized to zero.
- Restored history rejects duplicate or regressed stored timestamps but preserves a future clock
  epoch. If RTC or NTP correction moves the live clock backward, the first corrected fix starts a
  new segment on a monotonic logical timeline. Fixes that arrive while IndexedDB is still restoring
  are rebased and persisted after that restored tail instead of being suppressed until wall time
  catches up.
- A pause, a fix outage longer than five minutes, or an implausible GPS jump starts a new segment. No
  distance or chart line crosses that gap.
- IndexedDB is the active-track store. If it is unavailable or fails, recording continues in memory,
  and the panel warns that the current track will not survive a reload.

Duration is elapsed time from the first kept point to the latest kept point, including time between
segments. Distance and average speed never include a direct leg across a segment gap. Top speed is the
highest valid recorded speed. Distances display in nautical miles, and speeds follow the Signal K
server unit preference. Stored distance and speed remain SI.

## Panel behavior

The panel separates current recording state from saved-resource state. It reports loading, refresh
failure with retained data, true empty results, memory-only persistence, missing write access, absent
server-side track storage, and pending mutations explicitly. Save, delete, route conversion, and
retrace are disabled while their required write access or operation capacity is unavailable.

Use **Refresh list** beside **Saved tracks** to pick up changes from another station while the
recorder continues. Refreshing a list leaves the live recording alone.

Discard, delete, and retrace share one confirmation at a time. Retrace reverses the latest
continuous segment, saves it as a route, and starts navigation. Visibility toggles and GeoJSON
export remain local read actions.
Cancel returns focus to the control that opened the confirmation or naming form. A failed save keeps
the entered name and form available for retry instead of making the navigator start over.

**Passage debrief** summarizes the active recording once it spans at least 10 minutes and 0.25 nautical
miles. It shows start and end, time underway and stopped, distance, average and top speed while
underway, and the longest continuous underway leg. Underway classification uses distance made good
over time, with a 0.26 m/s floor. Recording gaps contribute to neither underway nor stopped time, so
their sum can be shorter than the recording's elapsed duration. These are recorded-track estimates,
not a complete log of vessel activity.

Saved-track visibility is session UI state. It does not modify the server resource and is not synced to
another display. Saved records themselves are server resources and appear on other clients that read the
same Signal K collection.

## Server tracks and GPX import

Expand **Server tracks and GPX import** to check the optional Signal K Tracks API. This works
independently of the custom resource used by **Save**. A server can support either, both, or neither.
The active recorder works independently of these services.

Binnacle checks `GET /signalk/v2/api/tracks/_providers` and uses the default provider for the list
and each reviewed import. An empty provider map means an administrator needs to enable a Tracks
API provider. A failed probe or list request offers **Retry**. Use **Refresh list** to check again
after a change at another station. A reconnect or change of credentials cancels pending reviews
and refreshes the list.

The list requests `context=self` and `geometry=false` without a time limit. It shows up to 500
tracks with names, point counts, and UTC spans when available. **Imported** means the provider sent
an import timestamp or the older `true` flag. An older provider may omit this information. Repeated
provider track IDs appear once. This metadata list adds no chart lines, so an import also included
in the vessel's recording adds no duplicate overlay.

### Import a passage

1. Choose **Import GPX** and select one GPX file containing one track. Route and waypoint elements
   are ignored. The limit is 5 MiB, 100,000 points, and 10,000 segments. Each segment needs at
   least two valid positions.
2. Check the name and confirm the passage belongs to this vessel. A provider may merge imports into
   its recording. Do not import another boat's passage as your own.
3. Choose **Import track**. Binnacle posts a GeoJSON MultiLineString Feature with `context` set to
   `vessels.self` to `/signalk/v2/api/tracks`. The import preserves segment breaks and includes
   nested `coordTimes` when every point has a time. Times must be in order and include a time zone.
   Some providers reject tracks without times.

Imports require write access. Acceptance does not guarantee that every point was stored.
For example, the Tracks plugin can fill gaps in its recording and skip overlapping positions.
A merged passage may appear under the existing recording. Keep your original file.
If confirmation is lost, check the server before importing again.
Binnacle never retries an upload automatically. Importing does not clear the active recording or
change retrace, routes, or navigation.

### Trim server history

Trimming requires a timed track with a provider ID, a track ID, and confirmation from the provider
that the track belongs to this vessel. Unattributed tracks remain read-only. Choose **Trim time
span**, enter both UTC times, then select **Review trim**. Review the name and exact interval before selecting
**Trim track**. This removes points at both endpoints and between them. Binnacle cannot undo a trim. Both times
must be within the track and the interval must be shorter than the track.

Secured servers require a Signal K administrator session in the browser. On unsecured servers,
ordinary write permission applies. Binnacle sends both `from` and `to` to
`DELETE /signalk/v2/api/tracks/{providerId:trackId}`. A provider that returns 501 cannot trim
a span. Binnacle never retries as a whole-track deletion. Trimming does not alter a saved
resource or the active recording.

## Saved tracks

Save writes a GeoJSON `MultiLineString` Feature to:

`/signalk/v2/api/resources/tracks/{id}`

The Feature properties include the name, `source: "binnacle"`, distance in meters, timespan in
seconds, and `coordTimes`: per-point RFC 3339 timestamps mirroring the MultiLineString structure,
present when every kept point carried a real time. The panel shows a timed track's recorded span
and, when a history provider is available, offers to play that span back. Successful writes update the panel and overlay immediately before the follow-up server refresh.
A failed refresh therefore does not hide a track that the server already accepted. Fixes captured while
the save request is in flight remain in a new active recording. Reads try the v2 collection first and
fall back to the v1 collection for compatibility.

Incoming resources are bounded to 500 tracks and 100,000 valid points per track. Blank names fall back
to the resource id, negative metadata is ignored, and a malformed position breaks the line. Downloads use
portable, bounded `.geojson` filenames.

The server resource and the download both preserve segment geometry, the track name, source,
distance, timespan, and per-point timestamps via `coordTimes` when the recording carried them.
Neither form preserves speed samples. Use the GeoJSON as a portable trail, not as a raw
navigation-data archive.

### Server provisioning

Tracks are not one of Signal K's standard resource types. The bundled resources provider serves the
standard types and only the custom types an administrator configures, and that custom list defaults
to empty, so a stock server registers no provider for tracks at all.

With no provider registered, both the collection read and the save answer 404, and they do so before
the authorization check. A read-only token and a read and write token get the identical answer, and a
registered provider that throws while writing also answers 404, so the status code alone cannot tell
missing storage from a rejected or failed write.

Binnacle therefore asks the server directly:

`GET /signalk/v2/api/resources/tracks/_providers`

The resources API answers with an array of provider ids. At least one id means the server stores
tracks, and an empty array means the type is not registered. Any other outcome, including an absent
route, a body of some other shape, a timeout, or a network failure, leaves the last known state in
place, so a transient outage never claims that storage is missing.

To enable track storage: open the Signal K admin UI, choose **Server**, then **Plugin Config**, then
**Resources Provider (built-in)**, add `tracks` under **Resources (custom)**, and submit. Then select **Check
again** in the Tracks panel, which reloads the collection and re-runs the probe. An accepted save also
proves that storage exists, so a server whose probe route never answers still resolves itself on the
first successful write.

### Data lifecycle

| Action | Active browser recording | Signal K resource |
| --- | --- | --- |
| Pause | Kept, with the next recorded point starting a segment | No change |
| Discard | Cleared after confirmation | No change |
| Save | Accepted prefix removed; newer in-flight fixes remain | New track written |
| Show or hide | No change | No change |
| Download | No change | Read only |
| Delete | No change | Track removed after confirmation |

## Route conversion and retrace

GPS gaps are hard navigation boundaries. **Save as route** and **Retrace track** operate on the active
recording, not a selected saved-track card. They use only its latest continuous segment and require at
least two connected points. Earlier segments remain part of the track but never become a straight
route leg across missing GPS history. The segment is simplified to route turning
points before it is saved. Simplification unwraps longitude while calculating, so a short crossing at
the antimeridian does not become a nearly world-spanning segment. Retrace reverses those waypoints and
starts Signal K course navigation only after confirmation.

If the latest segment has fewer than two points, route actions stay disabled even when an earlier
segment is drawable. Record another connected point, or use the earlier trail only as a saved track.

## Failure and recovery states

- **Loading saved tracks:** the HTTP resource read is still pending. It does not depend on the live
  Signal K WebSocket.
- **Could not refresh:** previously loaded or newly saved tracks remain visible. Restore server
  connectivity, then select **Retry saved tracks**.
- **Saved tracks unavailable:** neither the v2 nor v1 collection produced a usable response. A 404 on
  both collections is treated as a reachable server with no saved tracks, which is also how a server
  without track storage answers, so the provider probe is what separates the two.
- **Server has no track storage:** the provider probe answered, and no provider is registered for the
  tracks collection. Save is disabled, the saved list explains itself, and the panel names the single
  administrator step. Select **Check again** once the custom resource type has been added.
- **Track storage is memory-only:** IndexedDB is unavailable or failed. Save the current trail to the
  server before reloading or closing the tab.
- **Read and write access needed:** approve Binnacle for read and write access in Signal K. Read-only actions, such as
  visibility and download, remain available.
- **Route action disabled:** the latest continuous segment needs at least two points, another track or
  route mutation is pending, or write access is unavailable.
- **Recording has no new points:** confirm that `navigation.position` is present and fresh. Stale or
  malformed fixes are deliberately ignored.
