export {
  AIS_APPROACH_STALE_TTL_MS,
  AIS_MOTION_STALE_TTL_MS,
  AIS_STALE_TTL_MS,
} from '$shared/signalk';

// Staleness changes on a minutes scale, so prune on this coarse cadence, and from a timer rather
// than the render path: rendering pauses in a hidden tab while the collision math keeps consuming
// the store, so an expiry tied to rendering would feed it stale targets.
export const AIS_PRUNE_INTERVAL_MS = 5_000;

// The floor for how often a rendered view of the traffic is rebuilt. A rendered position does not
// need better than about 1 Hz, and a glanceable list needs it less. Declared here with the other
// AIS timings so the overlays and the list cannot be tuned apart, which a comment in each feature
// asserting they agree would not prevent.
export const AIS_REFRESH_MIN_MS = 1_000;
