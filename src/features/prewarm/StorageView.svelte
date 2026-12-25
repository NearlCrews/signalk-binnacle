<script lang="ts">
import Trash2 from '@lucide/svelte/icons/trash-2';
import type { LatestWriterState } from '$shared/lib';
import {
  Disclosure,
  InlineConfirm,
  restoreFocusAfterCancel,
  SaveStatus,
  UnitField,
} from '$shared/ui';
import { formatBySource } from './estimate.js';
import type { CacheStats } from './regions-client.js';

type FormattedBytes = { value: string; unit: string };

interface Props {
  stats: CacheStats | null;
  loadError?: string | null;
  loading?: boolean;
  onRetryLoad?: () => void;
  usedPercent: number;
  used: FormattedBytes | null;
  cap: FormattedBytes | null;
  pinned: FormattedBytes | null;
  scroll: FormattedBytes | null;
  automatic: FormattedBytes | null;
  ttlDays: number;
  writerState: LatestWriterState;
  adminAccess: boolean;
  confirmingClear: boolean;
  clearing?: boolean;
  clearNote: string | null;
  chartLabel: (id: string) => string;
  onCommitTtl: (days: number) => void;
  onRetryTtl: () => void;
  onRequestClear: () => void;
  onConfirmClear: () => void;
  onCancelClear: () => void;
}

const {
  stats,
  loadError = null,
  loading = false,
  onRetryLoad,
  usedPercent,
  used,
  cap,
  pinned,
  scroll,
  automatic,
  ttlDays,
  writerState,
  adminAccess,
  confirmingClear,
  clearing = false,
  clearNote,
  chartLabel,
  onCommitTtl,
  onRetryTtl,
  onRequestClear,
  onConfirmClear,
  onCancelClear,
}: Props = $props();
let clearTrigger = $state<HTMLButtonElement>();

function cancelClear(): void {
  onCancelClear();
  void restoreFocusAfterCancel(() => clearTrigger);
}
</script>

<section class="panel-section" aria-label="Storage">
  {#if loadError !== null}
    <p class="alert-note" role="alert">{loadError}</p>
    {#if onRetryLoad}
      <button
        type="button"
        class="btn btn-ghost"
        disabled={loading}
        onclick={onRetryLoad}
        aria-label="Retry storage"
      >
        Retry
      </button>
    {/if}
  {/if}
  {#if stats !== null}
    <div
      class="progress-track"
      role="progressbar"
      aria-label="Offline chart storage used"
      aria-valuemin="0"
      aria-valuemax="100"
      aria-valuenow={usedPercent}
      aria-valuetext={`${usedPercent}% used`}
    >
      <div class="progress-fill" style:inline-size="{usedPercent}%"></div>
    </div>
    <p class="muted-note">{usedPercent}% of offline chart storage is in use.</p>
    <dl class="stat-grid">
      <dt>Storage used</dt>
      <dd>
        <span class="num">{used?.value ?? '--'}</span>
        <span class="unit">{used?.unit ?? ''}</span>
      </dd>
      <dt>Storage limit</dt>
      <dd>
        <span class="num">{cap?.value ?? '--'}</span>
        <span class="unit">{cap?.unit ?? ''}</span>
      </dd>
      <dt>Saved areas</dt>
      <dd>
        <span class="num">{pinned?.value ?? '--'}</span>
        <span class="unit">{pinned?.unit ?? ''}</span>
      </dd>
      <dt>Recently viewed</dt>
      <dd>
        <span class="num">{scroll?.value ?? '--'}</span>
        <span class="unit">{scroll?.unit ?? ''}</span>
      </dd>
      <dt>Automatic caching</dt>
      <dd>
        <span class="num">{automatic?.value ?? '--'}</span>
        <span class="unit">{automatic?.unit ?? ''}</span>
      </dd>
    </dl>
    <p class="muted-note">
      Saved areas are kept until you delete them. Recently viewed charts follow the auto-clear
      setting. Automatic caching follows the boat as it moves.
    </p>
    <Disclosure label="Recently viewed, by chart">
      <dl class="stat-grid">
        {#each formatBySource(stats) as row (row.source)}
          <dt>{chartLabel(row.source)}</dt>
          <dd><span class="num">{row.value}</span> <span class="unit">{row.unit}</span></dd>
        {/each}
      </dl>
    </Disclosure>
  {:else if loading}
    <p class="muted-note" role="status">Loading storage…</p>
  {:else if loadError === null}
    <p class="muted-note">Storage information is unavailable.</p>
  {/if}
  <UnitField
    label="Auto-clear after"
    unit="days"
    value={ttlDays}
    min={0}
    max={365}
    step={1}
    disabled={!adminAccess || !stats}
    onCommit={onCommitTtl}
  />
  <p class="muted-note">
    Set this to 0 to keep recently viewed charts until storage pressure clears them.
  </p>
  <SaveStatus
    state={writerState}
    errorMessage="Could not save the auto-clear setting."
    onRetry={onRetryTtl}
  />
  {#if confirmingClear && adminAccess}
    <!-- Access dropping mid-confirm collapses back to the disabled button: a live Confirm whose
         click silently does nothing would read as a broken control. -->
    <InlineConfirm
      question="Clear recently viewed charts? Your saved areas are kept."
      onConfirm={onConfirmClear}
      onCancel={cancelClear}
    />
  {:else}
    <div class="panel-controls">
      <button
        type="button"
        class="btn btn-danger"
        disabled={!adminAccess || clearing}
        bind:this={clearTrigger}
        onclick={onRequestClear}
      >
        <Trash2 size={16} aria-hidden="true" />
        {clearing ? 'Clearing…' : 'Clear recently viewed'}
      </button>
    </div>
  {/if}
  {#if clearNote !== null}
    <p class="muted-note" role="status">{clearNote}</p>
  {/if}
</section>
