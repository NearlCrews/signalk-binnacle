<script lang="ts">
import LogOut from '@lucide/svelte/icons/log-out';
import Trash2 from '@lucide/svelte/icons/trash-2';
import type { PrivacyReport } from '$shared/privacy';
import { InlineConfirm, restoreFocusAfterCancel } from '$shared/ui';

interface Props {
  onForgetCredentials: () => Promise<PrivacyReport>;
  onEraseAllLocalData: () => Promise<PrivacyReport>;
  onOpenNetworkPrivacy?: () => void;
}

const { onForgetCredentials, onEraseAllLocalData, onOpenNetworkPrivacy }: Props = $props();
let confirming = $state<'credentials' | 'all' | undefined>();
let working = $state<'credentials' | 'all' | undefined>();
let report = $state<PrivacyReport | undefined>();
let actionError = $state<string | undefined>();
let credentialsTrigger = $state<HTMLButtonElement>();
let eraseTrigger = $state<HTMLButtonElement>();
const reloadPending = $derived((report?.clearedOwnerIds.length ?? 0) > 0);

function cancelConfirmation(action: 'credentials' | 'all'): void {
  confirming = undefined;
  void restoreFocusAfterCancel(() =>
    action === 'credentials' ? credentialsTrigger : eraseTrigger,
  );
}

async function run(action: 'credentials' | 'all'): Promise<void> {
  if (working || reloadPending) return;
  working = action;
  confirming = undefined;
  report = undefined;
  actionError = undefined;
  try {
    report = action === 'credentials' ? await onForgetCredentials() : await onEraseAllLocalData();
  } catch {
    report = undefined;
    actionError = 'The local privacy action failed before it could finish. Try again.';
  } finally {
    working = undefined;
  }
}

const OWNER_LABELS: Record<string, string> = {
  'signalk-credentials': 'Signal K credentials',
  'local-settings': 'settings and profiles',
  'indexed-db': 'offline browser databases',
  'cache-storage': 'offline browser caches',
  'cache-expiration-metadata': 'offline cache history',
  'service-worker': 'offline service worker',
  'cross-tab-broadcast': 'other open Binnacle tabs',
};

function failureText(ownerId: string, message: string): string {
  return `${OWNER_LABELS[ownerId] ?? ownerId}: ${message}`;
}

const reportText = $derived.by(() => {
  if (actionError) return actionError;
  if (!report) return undefined;
  if (report.status === 'blocked') return report.reason ?? 'The action is blocked for safety.';
  if (report.status === 'partial') {
    // Semicolons and a closing period, not spaces: each failure message is raw provider text that
    // usually has no terminal punctuation, so joining with a space runs the failures together and
    // into the sentence that follows.
    const failures = report.failures
      .map((failure) => failureText(failure.ownerId, failure.message))
      .join('; ');
    const sentence = /[.!?]$/.test(failures) ? failures : `${failures}.`;
    return `Some local data could not be removed. ${sentence} ${reloadPending ? 'Reloading shortly.' : 'Try again.'}`;
  }
  return report.operation === 'forget-credentials'
    ? 'Binnacle credentials were removed from this device. Reloading…'
    : 'Binnacle local data and credentials were removed. Reloading…';
});
</script>

<section class="panel-section" aria-label="Device privacy">
  <h3 class="caps-label">Device privacy</h3>
  <p class="muted-note">
    Automatic weather-warning requests can share the vessel position with an external service, even
    with Weather closed. These local-data actions are not a network privacy switch.
  </p>
  {#if onOpenNetworkPrivacy}
    <button type="button" class="btn btn-ghost" onclick={onOpenNetworkPrivacy}>
      Review network privacy
    </button>
  {/if}
  <p class="muted-note">
    These actions affect this device only. Server routes, waypoints, tracks, profiles, Chart Locker
    data, administrator sessions, and server-side device authorization are not deleted or revoked.
    Synced profiles return after this device signs in and syncs again. Profiles and changes that
    have not synced will be lost.
  </p>
  {#if working}
    <p class="muted-note" role="status">
      {working === 'credentials' ? 'Removing credentials…' : 'Removing local data…'}
    </p>
  {/if}
  {#if reportText}
    <p
      class:alert-note={actionError !== undefined || report?.status !== 'completed'}
      class:muted-note={report?.status === 'completed'}
      role={report?.status === 'completed' ? 'status' : 'alert'}
    >
      {reportText}
    </p>
  {/if}
  {#if confirming === 'credentials'}
    <InlineConfirm
      question="Forget Binnacle's Signal K device token on this device?"
      confirmLabel="Forget credentials"
      onConfirm={() => void run('credentials')}
      onCancel={() => cancelConfirmation('credentials')}
    />
  {:else if confirming === 'all'}
    <InlineConfirm
      question="Erase all Binnacle settings, offline browser caches, unsaved local data, profiles, and credentials from this device? Profiles and changes that have not synced will be lost."
      confirmLabel="Erase local data"
      onConfirm={() => void run('all')}
      onCancel={() => cancelConfirmation('all')}
    />
  {:else if !reloadPending}
    <div class="panel-controls">
      <button
        type="button"
        class="btn"
        disabled={working !== undefined}
        bind:this={credentialsTrigger}
        onclick={() => (confirming = 'credentials')}
      >
        <LogOut size={16} aria-hidden="true" />
        Forget credentials
      </button>
      <button
        type="button"
        class="btn btn-danger"
        disabled={working !== undefined}
        bind:this={eraseTrigger}
        onclick={() => (confirming = 'all')}
      >
        <Trash2 size={16} aria-hidden="true" />
        Erase all local data
      </button>
    </div>
  {/if}
</section>
