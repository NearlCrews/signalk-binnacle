import type { UnitsStore } from '$entities/units';
import type { DepthReading } from '$entities/vessel';
import { type AlarmControl, GatedAlarm } from '$shared/audio';
import { createBusyGate, depthMode, formatLengthOr, lengthUnit } from '$shared/lib';
import type { PersistedValue, Thresholds } from '$shared/settings';
import {
  createPathMetaCache,
  type MetaZone,
  NOTIFICATIONS_PREFIX,
  zoneStateFor,
} from '$shared/signalk';
import {
  defaultShallowLimitMeters,
  isShallowAlarmActive,
  SHALLOW_DEGRADE_TONE,
  SHALLOW_TONE,
  shallowClearMargin,
  shallowRearmMargin,
} from './shallow-alarm';
import { publishShallowZones, type ShallowPublishOutcome } from './zone-publish';

// Whether the shallow alarm is actually watching the water. A tone that cannot fire is worth saying
// out loud: a boat with no sounder, one whose sounder just dropped out, and one whose sounder is
// streaming fresh but unusable values (bottom-lock loss publishes nulls) are all unmonitored. So is
// one whose navigator turned the alarm off on this display.
export type ShallowMonitorState = 'monitoring' | 'stale' | 'no-reading' | 'no-source' | 'off';

// Which source sets the bound that currently governs the alarm. Server zones and the local
// threshold merge conservatively: the deeper bound fires first, so the server can tighten the
// alarm but never quietly loosen a limit the skipper set deeper.
export type ShallowThresholdSource = 'server' | 'local';

interface ShallowControllerDeps {
  // A getter, not a value: the reading is rebuilt on every sample, and capturing one at
  // construction would freeze the alarm on the depth the app started with.
  getSafetyDepth: () => DepthReading;
  // The declared draft (vessel.draftMeters), which shapes the DEFAULT threshold when the skipper
  // has not set one. A getter for the same reason as the depth: the declaration can arrive after
  // construction. Optional: without it the fixed default stands, as before draft was consumed.
  getDraftMeters?: () => number | undefined;
  // Whether the navigator has turned the shallow alarm off on this display.
  isOff?: () => boolean;
  thresholds: PersistedValue<Thresholds>;
  units: UnitsStore;
  origin: string;
  getToken: () => string | undefined;
  alarm?: AlarmControl;
  // A GatedAlarm on the coordinator's courtesy channel, sounding the bounded stand-down cue when
  // an armed watch stops monitoring. Optional: without it the edge is visual and spoken only,
  // which is what every caller had before the cue existed.
  degradeAlarm?: GatedAlarm;
}

// The stand-down cue is bounded: two couplets, then silence. The paused state itself stays on the
// chip and panel; the sound only marks the edge, like the weather warning chirp.
const DEGRADE_CHIRP_MS = 2 * SHALLOW_DEGRADE_TONE.periodMs;
// How long the transient stand-down announcement stays up for the live region.
const DEGRADE_NOTICE_MS = 12_000;
// How long the watch must go without alarming, or stay paused, before an acknowledgment lapses.
const ACK_LAPSE_MS = 60_000;

const DEGRADE_NOTICES: Record<Exclude<ShallowMonitorState, 'monitoring' | 'off'>, string> = {
  stale: 'Shallow water watch paused: depth data lost.',
  'no-reading': 'Shallow water watch paused: no usable depth reading.',
  'no-source': 'Shallow water watch paused: the depth source stopped publishing.',
};

// The deepest reading the server still calls an alarm, which is what the panel shows as the bound.
// An alarm zone open at the top has no such depth, so it reports none rather than a wrong number.
function alarmBound(zones: readonly MetaZone[]): number | undefined {
  let bound: number | undefined;
  for (const zone of zones) {
    // Both grades band as alarm in zoneStateFor, so both set the bound.
    if (zone.state !== 'alarm' && zone.state !== 'emergency') continue;
    if (zone.upper === undefined) continue;
    if (bound === undefined || zone.upper > bound) bound = zone.upper;
  }
  return bound;
}

// Owns the shallow-water alarm: the tone, the threshold the server or the skipper set, the
// live-region text, and whether the alarm can monitor at all. The depth datum itself stays in the
// vessel entity, so this and the depth chip can never disagree about which path won.
export function createShallowController(deps: ShallowControllerDeps) {
  const alarm = new GatedAlarm(SHALLOW_TONE, deps.alarm);
  // Zones are near-static, so a resolved fetch holds for the session; a failed one retries on the
  // next reactive visit (token arriving, path changing) via the shared cache semantics.
  const metaCache = createPathMetaCache(deps.origin, deps.getToken);

  const depth = $derived(deps.getSafetyDepth());
  // Only a source that has actually published has a winning path worth asking the server about.
  const winningPath = $derived(depth.source === undefined ? undefined : depth.path);
  const localLimit = $derived(
    deps.thresholds.value.shallowDepthMeters ?? defaultShallowLimitMeters(deps.getDraftMeters?.()),
  );

  // Server zones join in only when they carry an alarm band. A warning-only zone set would
  // otherwise disarm the alarm entirely, which is a silent safety regression.
  const serverZones = $derived.by<MetaZone[] | undefined>(() => {
    void metaCache.version;
    if (winningPath === undefined) return undefined;
    const zones = metaCache.get(winningPath)?.zones;
    if (!zones || zones.length === 0) return undefined;
    return zones.some((zone) => zone.state === 'alarm' || zone.state === 'emergency')
      ? zones
      : undefined;
  });

  // The server's deepest alarm bound, when its zones publish one.
  const serverLimitMeters = $derived(serverZones ? alarmBound(serverZones) : undefined);
  // The governing bound is the DEEPER of the server bound and the local threshold: for a shallow
  // alarm, firing earlier is the safe merge, so the server can never quietly loosen a limit the
  // skipper set deeper. An open-topped server alarm zone has no bound; the local number then
  // stands as the displayed limit while the zones still contribute to alarming below.
  const effectiveLimitMeters = $derived(
    serverLimitMeters === undefined ? localLimit : Math.max(serverLimitMeters, localLimit),
  );
  const thresholdSource = $derived<ShallowThresholdSource>(
    serverLimitMeters !== undefined && serverLimitMeters >= localLimit ? 'server' : 'local',
  );

  const monitorState = $derived.by<ShallowMonitorState>(() => {
    if (deps.isOff?.()) return 'off';
    if (depth.source === undefined) return 'no-source';
    if (depth.stale) return 'stale';
    // Fresh frames carrying no usable number (bottom-lock loss) keep the cell live but the alarm
    // blind; claiming 'monitoring' then would hide exactly the blindness that matters.
    if (depth.meters === undefined) return 'no-reading';
    return 'monitoring';
  });

  // Whether the water is shallow, which stays true with the alarm off: the depth readout and the
  // handoff go on saying so, and only what demands attention reads `alarming`.
  const shallow = $derived.by(() => {
    const { meters, stale } = depth;
    if (stale) return false;
    // Either bound fires: the server's zone bands or the skipper's local threshold, whichever
    // reaches deeper. Without server zones the local predicate stands alone.
    if (isShallowAlarmActive(meters, stale, localLimit)) return true;
    return serverZones !== undefined && zoneStateFor(meters, serverZones) === 'alarm';
  });
  const alarming = $derived(shallow && monitorState !== 'off');

  // The one depth notification the generic alarm should not double-sound: claimed only WHILE THIS
  // MONITOR IS ACTUALLY ALARMING, because that is the only moment two tones for one shoaling are
  // possible. Any divergence, a stale or null reading, cached zones drifting from the server's, a
  // threshold disagreement, leaves the claim released so the server's still-raised alarm reaches
  // the generic tone, strip, and badge. Erring to a brief double tone beats erring to silence.
  // Turning the alarm off claims it too: the server's zones are half of what this alarm merges, so
  // leaving them to the generic tone would keep sounding the very alarm that was turned off. That
  // claim holds while the zones are unknown (a reload, a reconnect, a failed fetch) and gives way
  // only to an answer that carries no alarm zone, when some other producer must have raised it.
  const ownedNotificationPath = $derived.by(() => {
    void metaCache.version;
    if (winningPath === undefined) return undefined;
    const claimed =
      monitorState === 'off'
        ? serverZones !== undefined || !metaCache.get(winningPath)
        : alarming && serverZones !== undefined;
    return claimed ? `${NOTIFICATIONS_PREFIX}${winningPath}` : undefined;
  });

  // The skipper's acknowledgment, device-local and never written to the server. It records the
  // depth it was given at: the tone returns if the water shoals past that by the re-arm margin, and
  // the acknowledgment lapses only once a fresh reading clears the limit by the clear margin with
  // the watch no longer alarming, so neither a hovering depth, a short stale gap, nor a server zone
  // that keeps alarming above the local limit can bounce it.
  let ackDepth = $state<number | undefined>(undefined);
  const rearmBelowMeters = $derived(
    ackDepth === undefined ? undefined : ackDepth - shallowRearmMargin(ackDepth),
  );
  const shoaledPastAck = $derived(
    rearmBelowMeters !== undefined &&
      !depth.stale &&
      depth.meters !== undefined &&
      depth.meters < rearmBelowMeters,
  );
  const acknowledged = $derived(ackDepth !== undefined && !shoaledPastAck);

  // Re-sounds after further shoaling, counted so the rail and the watch record treat each as a new
  // raise.
  let reraises = $state(0);
  $effect(() => {
    if (ackDepth === undefined) return;
    if (shoaledPastAck) {
      ackDepth = undefined;
      reraises += 1;
      return;
    }
    const { meters, stale } = depth;
    if (
      !alarming &&
      !stale &&
      meters !== undefined &&
      meters >= effectiveLimitMeters + shallowClearMargin(effectiveLimitMeters)
    )
      ackDepth = undefined;
  });

  // The acknowledgment covers one shoaling. Once the watch has gone a minute without both monitoring
  // and alarming, that episode is over: the water stayed above the limit, or the watch was paused
  // long enough that the boat may be somewhere else. Keyed on the one boolean, so moving between
  // paused states does not restart the minute.
  const ackHeld = $derived(monitorState === 'monitoring' && alarming);
  $effect(() => {
    if (ackDepth === undefined || ackHeld) return;
    const timer = setTimeout(() => {
      ackDepth = undefined;
    }, ACK_LAPSE_MS);
    return () => clearTimeout(timer);
  });

  const alert = $derived.by(() => {
    if (monitorState === 'stale')
      return 'Depth data lost. Shallow-water monitoring is unavailable.';
    if (monitorState === 'no-reading')
      return 'Depth reading unavailable. Shallow-water monitoring is paused.';
    // An acknowledged shoaling is in hand: the live region speaks again only when it re-sounds.
    if (!alarming || acknowledged) return '';
    const mode = depthMode(deps.units.profile);
    const unit = lengthUnit(mode);
    const shown = formatLengthOr(depth.meters, mode);
    // A server zone (an open-topped band, most often) can fire while the depth is not under the
    // displayed limit; naming that limit would then be false on its face.
    if (!isShallowAlarmActive(depth.meters, depth.stale, localLimit)) {
      return `Shallow water: depth ${shown} ${unit}, inside the server's depth alarm zone.`;
    }
    return `Shallow water: depth ${shown} ${unit}, under the ${formatLengthOr(effectiveLimitMeters, mode)} ${unit} alarm threshold.`;
  });

  // The stand-down cue. Not seeded: a session that opens with no sounder never had a watch to
  // lose, so only a live watch pausing is the event. The chip alone is easy to miss on a dark
  // helm; the bounded chirp and the transient notice mark the edge, then the chip carries on.
  let degradeNotice = $state('');
  let wasMonitoring = false;
  let chirpTimer: ReturnType<typeof setTimeout> | undefined;
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;

  function clearDegradeCue(): void {
    clearTimeout(chirpTimer);
    clearTimeout(noticeTimer);
    deps.degradeAlarm?.update(false);
    degradeNotice = '';
  }

  $effect(() => {
    const state = monitorState;
    if (state === 'monitoring') {
      wasMonitoring = true;
      // Watching again: a lingering paused cue would contradict the chip.
      clearDegradeCue();
      return;
    }
    if (state === 'off') {
      // Turned off by hand, so there is no lost watch to announce, now or while it stays off.
      wasMonitoring = false;
      clearDegradeCue();
      return;
    }
    if (!wasMonitoring) return;
    wasMonitoring = false;
    degradeNotice = DEGRADE_NOTICES[state];
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => (degradeNotice = ''), DEGRADE_NOTICE_MS);
    const cue = deps.degradeAlarm;
    if (cue) {
      // Always a rising edge: resuming monitoring is the only way back here, and it clears the cue.
      cue.update(true);
      clearTimeout(chirpTimer);
      chirpTimer = setTimeout(() => cue.update(false), DEGRADE_CHIRP_MS);
    }
  });

  // Publishing writes the CURRENT effective limit, not the local one: the effective limit is what
  // this station actually alarms at, and making that boat-wide is what the action promises. Since
  // the effective bound never sits under an existing server bound, a station can tighten the
  // boat-wide zone but never quietly loosen it; loosening is the server administrator's edit, which
  // the panel's honesty note names.
  let publishBusy = $state(false);
  let publication = $state<{
    path: string;
    limit: number;
    token?: string;
    outcome: ShallowPublishOutcome;
  }>();
  const withPublishBusy = createBusyGate(
    () => publishBusy,
    (busy) => (publishBusy = busy),
  );

  const publishZones = withPublishBusy(async () => {
    const path = winningPath;
    const limit = effectiveLimitMeters;
    if (path === undefined || !Number.isFinite(limit) || limit <= 0) return;
    const token = deps.getToken();
    publication = undefined;
    const current = () =>
      path === winningPath && limit === effectiveLimitMeters && token === deps.getToken();
    const outcome = await publishShallowZones(deps.origin, token, path, limit, current);
    if (current()) publication = { path, limit, token, outcome };
    // Read the zone straight back so the monitor immediately treats the server as the authority:
    // the server applies the meta in memory before answering, so the refetch cannot race it.
    if (outcome === 'published') metaCache.refresh();
  });

  // Keyed on the path, the cache version, and (through the cache's token read) the auth token, so
  // a failed fetch re-enters when its paced retry window reopens while a 1 Hz depth sample never
  // does. The cache's per-path attempt cap bounds the resulting retries.
  $effect(() => {
    void metaCache.version;
    if (winningPath !== undefined) metaCache.load(winningPath);
  });

  $effect(() => {
    alarm.update(alarming && !acknowledged);
  });

  return {
    // Silence the tones outright (teardown). There is no prime here: the app resumes one shared
    // audio context through primeAlarmAudio(), so a per-alarm prime would be dead weight.
    stop: () => {
      alarm.stop();
      clearTimeout(chirpTimer);
      clearTimeout(noticeTimer);
      deps.degradeAlarm?.stop();
    },
    // Drop cached depth-path meta so a server-side zone edit reaches the watch. Called on the
    // stream open edge, where a restarted or reconfigured server is exactly what may have changed.
    refreshMeta: () => metaCache.refresh(),
    get alarming() {
      return alarming;
    },
    get shallow() {
      return shallow;
    },
    get acknowledged() {
      return acknowledged;
    },
    get rearmBelowMeters() {
      return rearmBelowMeters;
    },
    get depthMeters() {
      return depth.stale ? undefined : depth.meters;
    },
    get depthSource() {
      return depth.source;
    },
    // Alarming on a server zone band while the depth is not under the displayed limit (an
    // open-topped band), so the strip names the zone instead of a limit the depth already clears.
    get insideServerZone() {
      return alarming && !isShallowAlarmActive(depth.meters, depth.stale, localLimit);
    },
    get reraiseCount() {
      return reraises;
    },
    acknowledge: () => {
      if (alarming && depth.meters !== undefined && !depth.stale) ackDepth = depth.meters;
    },
    get alert() {
      return alert;
    },
    get effectiveLimitMeters() {
      return effectiveLimitMeters;
    },
    get serverLimitMeters() {
      return serverLimitMeters;
    },
    get serverZonesActive() {
      return serverZones !== undefined;
    },
    get thresholdSource() {
      return thresholdSource;
    },
    get monitorState() {
      return monitorState;
    },
    // The transient stand-down announcement, up briefly after an armed watch pauses, empty
    // otherwise. Distinct from `alert`, which holds for as long as the state does.
    get degradeNotice() {
      return degradeNotice;
    },
    get ownedNotificationPath() {
      return ownedNotificationPath;
    },
    // The publish action group the panel renders, built fresh per read so a template read tracks
    // the deriveds and state inside it.
    get zonePublish(): ShallowZonePublish {
      return {
        winningPath,
        effectiveLimitMeters,
        busy: publishBusy,
        outcome:
          publication &&
          publication.path === winningPath &&
          publication.limit === effectiveLimitMeters &&
          publication.token === deps.getToken()
            ? publication.outcome
            : 'idle',
        publish: publishZones,
      };
    },
  };
}

// The publish-to-the-boat action and the facts its control needs: the winning depth path the zone
// lands on, the effective limit it writes, and the write's lifecycle.
export interface ShallowZonePublish {
  winningPath: string | undefined;
  effectiveLimitMeters: number;
  busy: boolean;
  outcome: 'idle' | ShallowPublishOutcome;
  publish: () => Promise<void>;
}

// What the shallow-water strip reads and the one action it takes. The controller satisfies it, so
// App hands the controller itself across the view layer and every read stays reactive.
export interface ShallowAlarmView {
  readonly alarming: boolean;
  readonly acknowledged: boolean;
  readonly rearmBelowMeters: number | undefined;
  readonly depthMeters: number | undefined;
  readonly depthSource: DepthReading['source'];
  readonly effectiveLimitMeters: number;
  readonly insideServerZone: boolean;
  // Re-sounds after further shoaling, each a new raise for the rail's raised time.
  readonly reraiseCount: number;
  acknowledge(): void;
}

// The slice of the controller the panel actually renders, grouped so one prop carries it across
// layers: nothing speculative rides along. serverZonesActive distinguishes zones with no nameable
// bound (an open-topped alarm band) from no zones at all, so the panel can still say the server is
// arming the alarm.
export interface ShallowMonitorSnapshot {
  monitorState: ShallowMonitorState;
  serverLimitMeters: number | undefined;
  serverZonesActive: boolean;
  // The zone-publish action group. Absent (an older caller, or SSR without the controller) hides
  // the publish control, leaving the section as it was before publishing existed.
  publish?: ShallowZonePublish;
}
