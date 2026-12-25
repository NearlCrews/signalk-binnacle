<script lang="ts">
import Bell from '@lucide/svelte/icons/bell';
import BellOff from '@lucide/svelte/icons/bell-off';
import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
import { onDestroy } from 'svelte';
import {
  type ActiveNotification,
  MAX_ACTIVE_NOTIFICATIONS,
  type NotificationsStore,
} from '$entities/notifications';
import type { UnitsStore } from '$entities/units';
import {
  type AlarmAudioState,
  alarmAudioNote,
  MAX_ALARM_VOLUME,
  MIN_ALARM_VOLUME,
  playTestTone,
} from '$shared/audio';
import {
  depthMode,
  feetToMeters,
  formatClockTime,
  formatLengthOr,
  lengthFromDisplay,
  lengthToDisplay,
  lengthUnit,
  metersToFeet,
  metersToNauticalMiles,
  nauticalMilesToMeters,
  vibrate,
} from '$shared/lib';
import type { WakeLockState } from '$shared/pwa';
import {
  DEFAULT_THRESHOLDS,
  MAX_COLLISION_CPA_METERS,
  MAX_COLLISION_TCPA_SECONDS,
  MAX_SHALLOW_DEPTH_METERS,
  type PersistedValue,
  type Thresholds,
} from '$shared/settings';
import { type AuthController, type ConnectionPhase, isConnectionDown } from '$shared/signalk';
import {
  ConfirmArm,
  Disclosure,
  InlineConfirm,
  preventRepeatActivation,
  restoreFocusAfterCancel,
  SlideOver,
  UnitField,
  WriteAccessNote,
} from '$shared/ui';
import { ALARM_LOG_KIND_LABELS, type AlarmLog } from './alarm-log.svelte';
import type { AlarmSwitches, SwitchableAlarm } from './alarm-switches';
import type { AlarmVolumeSetting } from './alarm-volume';
import {
  canAcknowledgeNotification,
  canSilenceNotification,
  notificationLabel,
} from './notification-actions';
import { defaultShallowLimitMeters } from './shallow-alarm';
import type { ShallowMonitorSnapshot } from './shallow-monitor.svelte';
import { thresholdsCaution } from './thresholds-caution';
import type { ShallowPublishOutcome } from './zone-publish';

// Humanize the raw Signal K alert state so a novice does not read truncated words like "WARN".
const STATE_LABELS: Record<string, string> = {
  warn: 'Warning',
  alert: 'Alert',
  alarm: 'Alarm',
  emergency: 'Emergency',
};
const stateLabel = (state: string): string => STATE_LABELS[state] ?? state;

interface Props {
  auth: AuthController;
  connectionPhase: ConnectionPhase;
  // Alarm audio cannot sound (no priming gesture since load), so alarms are visual-only.
  audioState?: AlarmAudioState;
  notifications: NotificationsStore;
  // A transient silence or acknowledge failure, surfaced because a refused action is otherwise
  // indistinguishable from a slow stream echo while the alarm keeps sounding.
  error?: string;
  onSilence?: (n: ActiveNotification) => Promise<void>;
  onAcknowledge?: (n: ActiveNotification) => Promise<void>;
  // The one-tap flood relief over the server's bulk routes. Each renders only when wired and at
  // least two listed alerts can take that action; a single alert keeps its own button.
  onSilenceAll?: () => Promise<void>;
  onAcknowledgeAll?: () => Promise<void>;
  thresholds: PersistedValue<Thresholds>;
  units: UnitsStore;
  // The per-device alarm loudness. Absent (an older caller, or SSR) hides the volume slider while
  // the test button still proves the output path at whatever the device is set to.
  alarmVolume?: AlarmVolumeSetting;
  // The session alarm chronology. Absent hides the section entirely.
  alarmLog?: AlarmLog;
  // The screen wake lock the app holds while a watch is armed. Only the degraded grades get a
  // note; 'idle' and 'held' need no explanation.
  wakeLockState?: WakeLockState;
  // The boat's declared draft, so the shallow field's default reads as the effective
  // draft-plus-margin limit rather than the fixed fallback.
  draftMeters?: number;
  // The off-course (XTE) alarm controls. Absent hides the section entirely.
  xte?: {
    muted: boolean;
    setMuted: (v: boolean) => void;
    limitMeters: number;
    setLimitMeters: (m: number) => void;
    standing: 'server' | 'client';
    alarming: boolean;
  };
  // The shallow monitor's live state. Absent (an older caller, or SSR) leaves the section on the
  // locally configured threshold, which is what it did before the monitor existed.
  shallow?: ShallowMonitorSnapshot;
  // This display's off switches for the collision and shallow alarms. Absent hides them.
  switches?: AlarmSwitches;
  collisionMuted: boolean;
  collisionMuteRemainingMin: number | undefined;
  onToggleCollisionMute: () => void;
  arrivalMuted: boolean;
  onToggleArrivalMute: () => void;
  onClose: () => void;
  onBack?: () => void;
}

const {
  auth,
  connectionPhase,
  audioState = 'ready',
  notifications,
  error,
  onSilence,
  onAcknowledge,
  onSilenceAll,
  onAcknowledgeAll,
  thresholds,
  units,
  alarmVolume,
  alarmLog,
  wakeLockState,
  draftMeters = undefined,
  xte,
  shallow,
  switches,
  collisionMuted,
  collisionMuteRemainingMin,
  onToggleCollisionMute,
  arrivalMuted,
  onToggleArrivalMute,
  onClose,
  onBack,
}: Props = $props();

const t = $derived(thresholds.value);
const displayUnits = $derived(units.profile);
const depthUnits = $derived(depthMode(units.profile));
const alertListId = $props.id();
const alerts = $derived(notifications.list());
const pendingActions = $state<Record<string, boolean>>({});
const pendingCount = $derived(Object.keys(pendingActions).length);
const bulkPending = $derived(Boolean(pendingActions.all));
let confirmingReset = $state(false);
let resetTrigger = $state<HTMLButtonElement>();
// Turning an alarm off takes a second tap; turning it back on takes one.
let confirmingOff = $state<SwitchableAlarm>();
const switchButtons = $state<Partial<Record<SwitchableAlarm, HTMLButtonElement>>>({});
const collisionOff = $derived(switches?.isOff('collision') ?? false);

const localTime = (timestamp: string | undefined): string | undefined => {
  const ms = timestamp ? Date.parse(timestamp) : Number.NaN;
  return Number.isFinite(ms) ? formatClockTime(ms) : undefined;
};

// Stored values are SI (meters, seconds); the editor works in nautical miles and minutes and
// converts at this edge. UnitField commits on blur, so typing is not reformatted mid-keystroke,
// and snaps its text back to the value prop, so a rejected negative entry never looks accepted.
function setMeters(key: 'dangerCpaMeters' | 'warningCpaMeters', nm: number): void {
  const meters = nauticalMilesToMeters(nm);
  if (!Number.isFinite(meters) || meters < 0 || meters > MAX_COLLISION_CPA_METERS) return;
  thresholds.set({ ...thresholds.value, [key]: meters });
}

function setSeconds(key: 'dangerTcpaSeconds' | 'warningTcpaSeconds', minutes: number): void {
  const seconds = minutes * 60;
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > MAX_COLLISION_TCPA_SECONDS) return;
  thresholds.set({ ...thresholds.value, [key]: seconds });
}

const cpaNm = (meters: number): number => metersToNauticalMiles(meters) ?? 0;
const tcpaMin = (seconds: number): number => seconds / 60;

// The shallow-water threshold follows the server's depth unit (meters or feet), unlike CPA and
// TCPA above, which always read as nautical miles and minutes regardless of that preference.
const shallowDepthMeters = $derived(t.shallowDepthMeters ?? defaultShallowLimitMeters(draftMeters));
const shallowDepthDisplay = $derived(
  depthUnits === 'imperial' ? (metersToFeet(shallowDepthMeters) ?? 0) : (shallowDepthMeters ?? 0),
);
function setShallowDepth(value: number): void {
  if (!Number.isFinite(value) || value < 0) return;
  const meters = depthUnits === 'imperial' ? feetToMeters(value) : value;
  if (!Number.isFinite(meters) || meters > MAX_SHALLOW_DEPTH_METERS) return;
  thresholds.set({ ...thresholds.value, shallowDepthMeters: meters });
}

// The server's depth zones merge conservatively with the local threshold: the deeper bound fires
// the alarm, so the editor always stays and a note names the server's bound when one exists.
const serverShallowBound = $derived(shallow?.serverLimitMeters);

// Publishing changes what every station on the boat alarms on, so it takes the armed second tap
// every other boat-wide action takes; the armed label names the boat-wide effect and the number.
const publishArm = new ConfirmArm();
onDestroy(() => publishArm.disarm());

const publishHintId = `${alertListId}-publish`;
const publishHint = $derived(
  shallow?.publish?.winningPath === undefined
    ? 'Publishing needs a depth source on the boat.'
    : shallow.publish.effectiveLimitMeters <= 0
      ? 'Set a depth limit above zero before publishing.'
      : undefined,
);
const publishContext = $derived(
  JSON.stringify([
    shallow?.publish?.winningPath,
    shallow?.publish?.effectiveLimitMeters,
    depthUnits,
    auth.writeBlocked,
  ]),
);
let armedPublishContext: string | undefined;
let armedToken: string | null | undefined;
$effect(() => {
  if (armedPublishContext !== publishContext || armedToken !== auth.token) publishArm.disarm();
});

function tapPublish(): void {
  if (armedPublishContext !== publishContext || armedToken !== auth.token) publishArm.disarm();
  armedPublishContext = publishContext;
  armedToken = auth.token;
  if (publishArm.tap()) void shallow?.publish?.publish();
}

const PUBLISH_OUTCOME_NOTES: Record<ShallowPublishOutcome, string> = {
  published: 'Signal K accepted the depth zone. Check the alarm settings on other stations.',
  unsupported:
    'This Signal K server did not accept the zone write. Set the depth zones by hand in the ' +
    "server admin UI's Data Browser meta editor (the Data Fiddler) or the server's defaults.",
  refused: 'Signal K refused the write. Request read and write access above, then publish again.',
  failed: 'Publishing failed. Check the connection and try again.',
};

const caution = $derived(thresholdsCaution(t));
const volumePercent = $derived(Math.round((alarmVolume?.value ?? 1) * 100));
// Newest first for the chronology list: the last squall's events are what the reader came for.
const logEntries = $derived(alarmLog ? alarmLog.entries.toReversed() : []);
const maxCpaNm = cpaNm(MAX_COLLISION_CPA_METERS);
const maxTcpaMin = MAX_COLLISION_TCPA_SECONDS / 60;
const maxShallowDepth = $derived(
  depthUnits === 'imperial'
    ? (metersToFeet(MAX_SHALLOW_DEPTH_METERS) ?? MAX_SHALLOW_DEPTH_METERS)
    : MAX_SHALLOW_DEPTH_METERS,
);

// A bulk action offers itself only past one actionable alert: below that the per-alert button is
// the same single tap, and "all" over one row reads as a broader promise than it keeps.
const silenceableCount = $derived(alerts.filter(canSilenceNotification).length);
const acknowledgeableCount = $derived(alerts.filter(canAcknowledgeNotification).length);

async function runAction(
  kind: 'silence' | 'acknowledge',
  notification: ActiveNotification,
): Promise<void> {
  if (auth.writeBlocked || bulkPending || pendingActions[notification.path]) return;
  // Tactile registration for a gloved tap: the audible state change lands only after the server
  // round-trip, so the buzz is the immediate sign the press took.
  vibrate(30);
  pendingActions[notification.path] = true;
  try {
    if (kind === 'silence') await onSilence?.(notification);
    else await onAcknowledge?.(notification);
  } finally {
    delete pendingActions[notification.path];
  }
}

async function runBulkAction(kind: 'silence-all' | 'acknowledge-all'): Promise<void> {
  if (auth.writeBlocked || pendingCount > 0) return;
  vibrate(30);
  pendingActions.all = true;
  try {
    if (kind === 'silence-all') await onSilenceAll?.();
    else await onAcknowledgeAll?.();
  } finally {
    delete pendingActions.all;
  }
}
// Whether any alert in the list shows an action or its done word, so the rows reserve their two
// action slots only when there is something to put in them.
const listHasActions = $derived(
  alerts.some(
    (n) =>
      n.silenced ||
      n.acknowledged ||
      (onSilence !== undefined && canSilenceNotification(n)) ||
      (onAcknowledge !== undefined && canAcknowledgeNotification(n)),
  ),
);
</script>

{#snippet offSwitch(alarm: SwitchableAlarm, name: string, consequence: string)}
  {#if switches}
    {#if switches.isOff(alarm)}
      <p class="muted-note sev-warning icon-note" role="status">
        <TriangleAlert size={14} aria-hidden="true" />
        <span>{consequence}</span>
      </p>
    {/if}
    {#if confirmingOff === alarm}
      <InlineConfirm
        question={`Turn off the ${name} on this display until you turn it back on?`}
        confirmLabel="Turn off"
        onConfirm={() => {
          switches.setOff(alarm, true);
          confirmingOff = undefined;
          void restoreFocusAfterCancel(() => switchButtons[alarm]);
        }}
        onCancel={() => {
          confirmingOff = undefined;
          void restoreFocusAfterCancel(() => switchButtons[alarm]);
        }}
      />
    {:else}
      <button
        type="button"
        class="btn reset"
        bind:this={switchButtons[alarm]}
        onclick={() => {
          if (switches.isOff(alarm)) switches.setOff(alarm, false);
          else confirmingOff = alarm;
        }}
      >
        {switches.isOff(alarm) ? `Turn on ${name}` : `Turn off ${name}`}
      </button>
    {/if}
  {/if}
{/snippet}

<SlideOver title="Alarms" closeLabel="Close alarms panel" {onClose} {onBack} bodyFlex>
  {#if error}
    <p class="alert-note" role="alert">{error}</p>
  {/if}
  {#if auth.writeBlocked}
    <WriteAccessNote
      message="This display has read-only access, so alarms cannot be silenced or acknowledged from here. Request read and write access; the boat's Signal K admin approves it."
      requesting={auth.upgrading}
      onRequest={() => void auth.requestWriteAccess()}
      outcome={auth.upgradeOutcome}
    />
  {/if}
  {#if isConnectionDown(connectionPhase)}
    <p class="alert-note" role="alert">
      Signal K is disconnected. Active alarm status may be stale until the stream reconnects.
    </p>
  {/if}
  <p class="muted-note">
    Silence stops the sound boat-wide. Acknowledge marks an alert as seen; the condition stays
    active until its source resolves it. Tune the collision warning below.
  </p>
  <section class="panel-section alert-list" aria-label="Active alerts">
    <h3 class="caps-label">Active alerts</h3>
    {#if (onSilenceAll && silenceableCount > 1) || (onAcknowledgeAll && acknowledgeableCount > 1)}
      <div class="bulk-actions">
        {#if onSilenceAll && silenceableCount > 1}
          <button
            type="button"
            class="btn btn-ghost"
            title="Silence all eligible alerts. Emergencies cannot be silenced."
            onclick={() => runBulkAction('silence-all')}
            disabled={auth.writeBlocked || pendingCount > 0}
          >
            Silence all
          </button>
        {/if}
        {#if onAcknowledgeAll && acknowledgeableCount > 1}
          <button
            type="button"
            class="btn btn-ghost"
            title="Mark eligible alerts as seen without resolving their conditions"
            onclick={() => runBulkAction('acknowledge-all')}
            disabled={auth.writeBlocked || pendingCount > 0}
          >
            Acknowledge all
          </button>
        {/if}
      </div>
    {/if}
    {#each alerts as n, index (n.path)}
      {@const messageId = `${alertListId}-${index}`}
      {@const time = localTime(n.timestamp)}
      {@const acknowledgedTime = localTime(n.acknowledgedAt)}
      <div class="alert-row card-frame">
        <span
          class="badge badge--caps"
          class:badge--alarm={n.state === 'emergency' || n.state === 'alarm'}
          class:badge--warning={n.state === 'warn'}
          class:badge--strong={n.state === 'alert'}
          >{stateLabel(n.state)}</span
        >
        <div class="alert-main">
          <span class="alert-message" id={messageId}>{notificationLabel(n)}</span>
          {#if time}
            <span class="alert-time muted-note">{time}</span>
          {/if}
        </div>
        <!-- Two fixed slots, Silence then Acknowledge, whenever any alert in the list offers an
             action: a done action leaves its word in its own slot and one the alert does not offer
             leaves its slot empty, so every row's actions sit on the same two columns down the list.
             A list with no action anywhere carries no empty action row. -->
        {#if listHasActions}
          <div class="alert-actions">
            {#if n.silenced}
              <span class="flag-tag muted-note">Silenced</span>
            {:else if onSilence && canSilenceNotification(n)}
              <button
                type="button"
                class="btn btn-ghost"
                title="Stop the sound now"
                aria-describedby={messageId}
                onclick={() => runAction('silence', n)}
                disabled={auth.writeBlocked || bulkPending || pendingActions[n.path]}
              >
                Silence
              </button>
            {:else}
              <span class="slot-empty" aria-hidden="true"></span>
            {/if}
            {#if n.acknowledged}
              <span class="flag-tag muted-note"
                >Acknowledged{acknowledgedTime ? ` ${acknowledgedTime}` : ''}</span
              >
            {:else if onAcknowledge && canAcknowledgeNotification(n)}
              <button
                type="button"
                class="btn btn-ghost"
                title="Mark as seen without resolving the condition"
                aria-describedby={messageId}
                onclick={() => runAction('acknowledge', n)}
                disabled={auth.writeBlocked || bulkPending || pendingActions[n.path]}
              >
                Acknowledge
              </button>
            {:else}
              <span class="slot-empty" aria-hidden="true"></span>
            {/if}
          </div>
        {/if}
      </div>
    {:else}
      <p class="muted-note">
        {connectionPhase === 'open'
          ? 'No active alerts. Alarms appear here when one triggers.'
          : 'No cached active alerts. Signal K is not connected.'}
      </p>
    {/each}
    {#if alerts.length >= MAX_ACTIVE_NOTIFICATIONS}
      <p class="muted-note" role="status">
        Showing up to {MAX_ACTIVE_NOTIFICATIONS} highest-severity alerts.
      </p>
    {/if}
    {#if pendingCount > 0}
      <p class="muted-note" role="status">Updating alarm status…</p>
    {/if}
  </section>
  <section class="panel-section" aria-label="Alarm sound">
    <h3 class="caps-label">Alarm sound</h3>
    {#if alarmAudioNote(audioState)}
      <!-- No role: the status-strip chip is the polite announcement surface for this condition. -->
      <p class="alert-note">{alarmAudioNote(audioState)}</p>
    {/if}
    <p class="muted-note">
      Play the test to prove this display can sound an alarm before you rely on it.
    </p>
    <button
      type="button"
      class="btn sound-test"
      title="Play a short test burst at the set volume"
      onclick={() => playTestTone()}
      disabled={audioState === 'unsupported'}
    >
      Test alarm sound
    </button>
    {#if alarmVolume}
      <div class="volume-field">
        <div class="volume-head">
          <label class="volume-name" for="alarm-volume">Volume on this display</label>
          <span class="num">{volumePercent}%</span>
        </div>
        <input
          id="alarm-volume"
          class="range"
          type="range"
          min={MIN_ALARM_VOLUME}
          max={MAX_ALARM_VOLUME}
          step="0.05"
          value={alarmVolume.value}
          aria-valuetext={`${volumePercent}%`}
          oninput={(e) => alarmVolume?.set(Number(e.currentTarget.value))}
        >
      </div>
    {/if}
    {#if wakeLockState === 'unsupported'}
      <p class="muted-note">
        Screen wake is unavailable. It requires HTTPS and a browser that supports screen wake. The
        screen may sleep during an armed watch.
      </p>
    {:else if wakeLockState === 'failed'}
      <p class="muted-note">
        The browser refused the screen wake lock, often battery saver. The screen may sleep during
        an armed watch.
      </p>
    {/if}
  </section>
  <section class="panel-section" aria-label="Mutes">
    <h3 class="caps-label">Mutes</h3>
    {#if !collisionOff}
      <button
        type="button"
        class="btn mute-row"
        class:is-on={collisionMuted}
        aria-pressed={collisionMuted}
        onclick={onToggleCollisionMute}
      >
        {#if collisionMuted}
          <BellOff size={18} aria-hidden="true" />
        {:else}
          <Bell size={18} aria-hidden="true" />
        {/if}
        <span>Mute collision alarm</span>
        <span class="mute-state" aria-hidden="true">{collisionMuted ? 'On' : 'Off'}</span>
      </button>
      {#if collisionMuted && collisionMuteRemainingMin !== undefined}
        <!-- A status region, like every other state line here. It re-announces once a minute while
           this panel is open, which is the intended cadence: a running silence on the collision
           alarm is worth a minute-by-minute reminder for as long as the navigator keeps the panel
           up, and the text changes no faster than that. -->
        <p class="muted-note" role="status">Turns back on in {collisionMuteRemainingMin} min</p>
      {/if}
    {/if}
    <button
      type="button"
      class="btn mute-row"
      class:is-on={arrivalMuted}
      aria-pressed={arrivalMuted}
      onclick={onToggleArrivalMute}
    >
      {#if arrivalMuted}
        <BellOff size={18} aria-hidden="true" />
      {:else}
        <Bell size={18} aria-hidden="true" />
      {/if}
      <span>Mute waypoint arrival alarm</span>
      <span class="mute-state" aria-hidden="true">{arrivalMuted ? 'On' : 'Off'}</span>
    </button>
  </section>
  <section class="panel-section" aria-label="Collision thresholds">
    <h3 class="caps-label">Collision alarm</h3>
    <p class="muted-note">
      Warn me when another vessel will pass closer than this distance (the closest pass) within this
      much time.
    </p>
    {@render offSwitch(
      'collision',
      'collision alarm',
      'The collision alarm is off: no sound, no alert, and nothing sent to the boat from this display, however close another vessel comes. The chart and the AIS list still show the risk.',
    )}
    <Disclosure label="Adjust collision alarm sensitivity">
      <div class="group card-frame">
        <span class="group-title caps-label danger">Danger</span>
        <UnitField
          label="Closest pass (CPA)"
          unit="nm"
          min={0}
          max={maxCpaNm}
          step={0.05}
          ariaLabel="Danger closest pass distance"
          value={cpaNm(t.dangerCpaMeters)}
          onCommit={(nm) => setMeters('dangerCpaMeters', nm)}
        />
        <UnitField
          label="Time to closest (TCPA)"
          unit="min"
          min={0}
          max={maxTcpaMin}
          step={1}
          ariaLabel="Danger time to closest pass"
          value={tcpaMin(t.dangerTcpaSeconds)}
          onCommit={(minutes) => setSeconds('dangerTcpaSeconds', minutes)}
        />
      </div>
      <div class="group card-frame">
        <span class="group-title caps-label warning">Warning</span>
        <UnitField
          label="Closest pass (CPA)"
          unit="nm"
          min={0}
          max={maxCpaNm}
          step={0.05}
          ariaLabel="Warning closest pass distance"
          value={cpaNm(t.warningCpaMeters)}
          onCommit={(nm) => setMeters('warningCpaMeters', nm)}
        />
        <UnitField
          label="Time to closest (TCPA)"
          unit="min"
          min={0}
          max={maxTcpaMin}
          step={1}
          ariaLabel="Warning time to closest pass"
          value={tcpaMin(t.warningTcpaSeconds)}
          onCommit={(minutes) => setSeconds('warningTcpaSeconds', minutes)}
        />
      </div>
      {#if caution}
        <p class="muted-note sev-warning" role="status">{caution}</p>
      {/if}
      {#if confirmingReset}
        <InlineConfirm
          question="Reset collision thresholds?"
          confirmLabel="Reset"
          onConfirm={() => {
            thresholds.set({
              ...thresholds.value,
              dangerCpaMeters: DEFAULT_THRESHOLDS.dangerCpaMeters,
              dangerTcpaSeconds: DEFAULT_THRESHOLDS.dangerTcpaSeconds,
              warningCpaMeters: DEFAULT_THRESHOLDS.warningCpaMeters,
              warningTcpaSeconds: DEFAULT_THRESHOLDS.warningTcpaSeconds,
            });
            confirmingReset = false;
          }}
          onCancel={() => {
            confirmingReset = false;
            void restoreFocusAfterCancel(() => resetTrigger);
          }}
        />
      {:else}
        <button
          type="button"
          class="btn btn-ghost reset"
          bind:this={resetTrigger}
          onclick={() => (confirmingReset = true)}
        >
          Reset to defaults
        </button>
      {/if}
    </Disclosure>
  </section>
  {#if xte}
    <section class="panel-section" aria-label="Off-course alarm">
      <h3 class="caps-label">Off-course alarm</h3>
      <p class="muted-note">
        Warn me when the boat strays farther than this from the active route leg.
      </p>
      {#if xte.standing === 'server'}
        <p class="muted-note">
          A server plugin raises the off-course alarm. Use its active alert above to silence it
          boat-wide, or Mute here on the alarm strip for this display only. The settings below apply
          only to the local fallback when no server alarm is available.
        </p>
      {/if}
      <button
        type="button"
        class="btn mute-row"
        class:is-on={xte.muted}
        aria-pressed={xte.muted}
        onclick={() => xte?.setMuted(!xte.muted)}
      >
        {#if xte.muted}
          <BellOff size={18} aria-hidden="true" />
        {:else}
          <Bell size={18} aria-hidden="true" />
        {/if}
        <span>Mute local off-course fallback</span>
        <span class="mute-state" aria-hidden="true">{xte.muted ? 'On' : 'Off'}</span>
      </button>
      <UnitField
        label="Local fallback off-course limit"
        unit={lengthUnit(displayUnits)}
        min={lengthToDisplay(20, displayUnits)}
        max={lengthToDisplay(2000, displayUnits)}
        step="any"
        ariaLabel="Local fallback off-course alarm limit"
        value={lengthToDisplay(xte.limitMeters, displayUnits)}
        onCommit={(value) => xte?.setLimitMeters(lengthFromDisplay(value, displayUnits))}
      />
    </section>
  {/if}
  <section class="panel-section" aria-label="Shallow water threshold">
    <h3 class="caps-label">Shallow water alarm</h3>
    <p class="muted-note">
      Warn me when the depth under the boat reads under this much. Binnacle uses depth below the
      keel when the server provides it.
    </p>
    {@render offSwitch(
      'shallow',
      'shallow water alarm',
      'The shallow water alarm is off: no sound and no alert on this display, including for the depth zones set on the server. The depth readout still shows.',
    )}
    <!-- A monitor that cannot see the bottom is a degraded safety state, not ordinary guidance, so
         it carries the caution color and icon rather than reading like the copy above it. The
         threshold field deliberately stays enabled: it is persisted configuration that takes effect
         the moment a depth source appears, and dockside setup is exactly when neither is true. -->
    {#if shallow?.monitorState === 'no-source'}
      <p class="muted-note sev-warning icon-note" role="status">
        <TriangleAlert size={14} aria-hidden="true" />
        <span>No depth source is publishing. The shallow alarm cannot monitor.</span>
      </p>
    {:else if shallow?.monitorState === 'no-reading'}
      <p class="muted-note sev-warning icon-note" role="status">
        <TriangleAlert size={14} aria-hidden="true" />
        <span>
          The sounder is publishing no usable depth reading. The shallow alarm cannot monitor.
        </span>
      </p>
    {/if}
    {#if serverShallowBound !== undefined}
      <p class="muted-note">
        The server's depth zones also alarm at
        <span class="num">{formatLengthOr(serverShallowBound, depthUnits)}</span>
        {lengthUnit(depthUnits)}. The deeper of that bound and this setting fires the alarm; edit
        the depth zones on the Signal K server to change the server's side.
      </p>
    {:else if shallow?.serverZonesActive}
      <p class="muted-note">
        The server's depth zones also arm the alarm alongside this setting, without naming a single
        bound; whichever condition reaches deeper fires it.
      </p>
    {/if}
    <UnitField
      label="Shallow depth"
      unit={lengthUnit(depthUnits)}
      min={0}
      max={maxShallowDepth}
      step={depthUnits === 'imperial' ? 1 : 0.5}
      ariaLabel="Shallow water depth threshold"
      value={shallowDepthDisplay}
      onCommit={setShallowDepth}
    />
    {#if shallow?.publish}
      {@const zonePublish = shallow.publish}
      <p class="muted-note">
        Publish shares the current limit with stations that use the server's depth zones. A server
        administrator can edit or remove it. The setting above stays as this display's fallback when
        no server zone exists.
      </p>
      <button
        type="button"
        class="btn btn-ghost publish"
        title="Write the current shallow limit to the server's depth zones"
        onkeydown={preventRepeatActivation}
        aria-describedby={publishHint ? publishHintId : undefined}
        onclick={tapPublish}
        disabled={auth.writeBlocked || zonePublish.busy || publishHint !== undefined}
      >
        {publishArm.armed
          ? `Publish a depth alarm below ${formatLengthOr(zonePublish.effectiveLimitMeters, depthUnits)} ${lengthUnit(depthUnits)}?`
          : 'Publish to the boat'}
      </button>
      {#if publishHint}
        <p id={publishHintId} class="muted-note muted-note--xs">{publishHint}</p>
      {/if}
      {#if zonePublish.busy}
        <p class="muted-note" role="status">Publishing the depth zone to the server…</p>
      {:else if zonePublish.outcome !== 'idle'}
        <p class="muted-note" class:sev-warning={zonePublish.outcome !== 'published'} role="status">
          {PUBLISH_OUTCOME_NOTES[zonePublish.outcome]}
        </p>
      {/if}
    {/if}
  </section>
  {#if alarmLog}
    <section class="panel-section" aria-label="Session chronology">
      <h3 class="caps-label">Session chronology</h3>
      {#if logEntries.length === 0}
        <p class="muted-note">
          No alarm events this session yet. What raises, clears, and gets silenced or muted will
          list here.
        </p>
      {:else}
        <!-- Safari requires an independently scrollable region to be keyboard focusable. -->
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <!-- biome-ignore lint/a11y/noNoninteractiveTabindex: Safari requires this scroll region in the tab order. -->
        <ol class="bare-list log-list" reversed tabindex="0">
          {#each logEntries as entry (entry)}
            <li class="log-row muted-note">
              <span class="num log-time">{formatClockTime(entry.timeMs)}</span>
              <span class="log-text">
                {ALARM_LOG_KIND_LABELS[entry.kind]}: {entry.label}
                {entry.detail ? `, ${entry.detail}` : ''}
              </span>
            </li>
          {/each}
        </ol>
      {/if}
    </section>
  {/if}
</SlideOver>

<style>
/* The titled sections use the shared .panel-section class in panels.css. */
/* The bulk pair sits above the list so a flood is answerable without scrolling past it. */
.bulk-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  align-self: flex-start;
}
/* The border, radius, and raised fill come from the shared .card-frame; only the row layout is here.
   Every alert row sets the same columns: a fixed badge column, the message, and two equal action
   slots, so the grade, the words, and the actions each stack in one column down the list. */
.alert-row {
  display: grid;
  grid-template-columns: 6rem minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2);
}
.alert-row > .badge {
  justify-self: start;
}
.alert-main {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
}
.alert-message {
  overflow-wrap: anywhere;
}
.alert-time,
.flag-tag {
  flex-shrink: 0;
}
.alert-actions {
  display: grid;
  grid-template-columns: repeat(2, 7.5rem);
  align-items: center;
  justify-items: stretch;
  gap: var(--space-1);
}
.alert-actions .flag-tag {
  text-align: center;
}
/* The alert list is the size container its rows ask about. */
.alert-list {
  container-type: inline-size;
}
/* In a narrow panel the two action slots take their own row beneath the message, still two equal
   columns, rather than squeezing the message into a one-word column. */
@container (max-width: 26rem) {
  .alert-row {
    grid-template-columns: 6rem minmax(0, 1fr);
  }
  .alert-actions {
    grid-column: 1 / -1;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
/* Once the severity and message cannot share a line, give each the full width. */
@container (max-width: 16rem) {
  .alert-row,
  .alert-actions {
    grid-template-columns: minmax(0, 1fr);
    overflow-wrap: anywhere;
  }
  .alert-row > .badge {
    white-space: normal;
  }
  .slot-empty {
    display: none;
  }
}
/* On the shared .btn base; a mute reads as a row, not a centered button. */
.mute-row {
  justify-content: flex-start;
  gap: var(--space-2);
  text-align: start;
}
/* The trailing state word makes the row read as the toggle it is, not a form field at rest:
   aria-pressed already tells assistive tech, this tells the eye. Accent while the mute is on,
   matching the lit row treatment. */
.mute-state {
  margin-inline-start: auto;
  color: var(--text-muted);
  font-size: var(--text-xs);
  text-transform: uppercase;
  letter-spacing: 0.06em;
}
.mute-row.is-on .mute-state {
  color: var(--accent-tint-text);
}
/* Each severity block is its own bordered card on the shared .card-frame surface, so Danger and
   Warning read as two groups at a glance instead of one four-field stack; only the column layout
   and its padding are scoped here. */
.group {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-2);
}
/* The base look is the shared .caps-label; only the per-severity color is overridden here. */
.group-title.danger {
  color: var(--alarm);
}
.group-title.warning {
  color: var(--warning);
}
.reset {
  align-self: flex-start;
  margin-block-start: 0.1rem;
}
.sound-test,
.publish {
  align-self: flex-start;
}
/* The mixed-controls field layout: label row with the live value, full-width slider beneath. */
.volume-field {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.volume-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}
.volume-name {
  color: var(--text-muted);
  font-size: var(--text-sm);
}
/* Newest entries on top; past a screenful the rest scroll here instead of stretching the panel. */
.log-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  max-block-size: 13rem;
  overflow-y: auto;
}
.log-row {
  display: flex;
  gap: var(--space-2);
}
.log-time {
  flex-shrink: 0;
}
.log-text {
  overflow-wrap: anywhere;
}
</style>
