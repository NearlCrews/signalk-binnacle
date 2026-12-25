import type { LatLon } from '$shared/geo';
import {
  dropAnchorViaApi,
  raiseAnchorViaApi,
  repositionAnchorViaApi,
  setRadiusViaApi,
} from './anchor-api-client';
import {
  type AnchorDropFix,
  dropAnchorOnServer,
  putServerAnchorPosition,
  raiseServerAnchor,
  setServerRadius,
} from './anchor-client';

// The server-side anchor action chain, resolved once per connection: the standard Anchor API when
// the features endpoint advertises it, otherwise the anchoralarm plugin, whose presence is still
// detected by the drop attempt itself (a false from drop means degrade to the client-side watch,
// unchanged). A partial drop keeps the server watch and flags the missing radius.

type AnchorTransportKind = 'standard' | 'plugin' | 'none';

export interface AnchorTransport {
  kind: AnchorTransportKind;
  // The standard API takes its position from the server's own fix; the plugin path is given one.
  drop(radiusMeters: number, fix: AnchorDropFix): Promise<boolean | 'radius-failed'>;
  raise(): Promise<boolean>;
  setRadius(radiusMeters: number): Promise<boolean>;
  setPosition(position: LatLon): Promise<boolean>;
  // Standard API only: compute the anchor position from rode length and anchor depth. The plugin
  // path has no equivalent, so consumers must feature-check before offering it.
  // Mirrors the proposed Anchor API's reposition command (built against the current proposal per
  // project rule); no panel action wires it yet, so it waits for the reposition feature.
  reposition?(rodeLengthMeters: number, anchorDepthMeters: number): Promise<boolean>;
}

const refuse = () => Promise.resolve(false);

// The inert transport for before the features answer arrives (or after the caller has given up on
// the server entirely): every action reports failure, so callers degrade to the client-side watch.
export const NO_ANCHOR_TRANSPORT: AnchorTransport = {
  kind: 'none',
  drop: refuse,
  raise: refuse,
  setRadius: refuse,
  setPosition: refuse,
};

export function resolveAnchorTransport(
  base: string,
  getToken: () => string | undefined,
  opts: { standardApiAvailable: boolean },
): AnchorTransport {
  // Each method reads getToken() at call time so a token that arrives or changes mid-session (an
  // auth approval from another station) is used live, never frozen at resolve time.
  if (!opts.standardApiAvailable) {
    return {
      kind: 'plugin',
      drop: (radiusMeters, fix) => dropAnchorOnServer(base, getToken(), radiusMeters, fix),
      raise: () => raiseServerAnchor(base, getToken()),
      setRadius: (radiusMeters) => setServerRadius(base, getToken(), radiusMeters),
      setPosition: (position) => putServerAnchorPosition(base, getToken(), position),
    };
  }
  return {
    kind: 'standard',
    async drop(radiusMeters) {
      const token = getToken();
      if (!(await dropAnchorViaApi(base, token))) return false;
      // The proposal's drop takes no body, so the watch radius is a second POST. Its failure does
      // not fail the drop: the server watch is already active, and a false here would start a
      // duplicate client watch under it; the navigator can re-set the radius from the panel.
      return token === getToken() && (await setRadiusViaApi(base, token, radiusMeters))
        ? true
        : 'radius-failed';
    },
    raise: () => raiseAnchorViaApi(base, getToken()),
    setRadius: (radiusMeters) => setRadiusViaApi(base, getToken(), radiusMeters),
    // The proposal defines no position-correction route. The v1 PUT on the standard anchor path is
    // what the anchoralarm plugin handles today; an implementation without that handler answers
    // non-OK and this degrades to false like any other call.
    setPosition: (position) => putServerAnchorPosition(base, getToken(), position),
    reposition: (rodeLengthMeters, anchorDepthMeters) =>
      repositionAnchorViaApi(base, getToken(), rodeLengthMeters, anchorDepthMeters),
  };
}
