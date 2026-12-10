<script lang="ts">
import { faTerminal } from '@fortawesome/free-solid-svg-icons';
import { Button, ErrorMessage } from '@podman-desktop/ui-svelte';
import { Icon } from '@podman-desktop/ui-svelte/icons';

import AcpCopyButton from '/@/kaiden/lib/acp-sessions/flow/AcpCopyButton.svelte';
import type { SandboxInfoWithGateway } from '/@/kaiden/stores/openshell-sandboxes';
import { remoteAccessAvailable } from '/@/kaiden/stores/remote-access';

import {
  buildSandboxRemoteAccessContext,
  getRemoteAccessAction,
  loadRemoteAccessView,
  REMOTE_ACCESS_DISABLE_LABEL,
  REMOTE_ACCESS_ENABLE_LABEL,
  REMOTE_ACCESS_LABEL,
  REMOTE_ACCESS_NOT_ENABLED_HINT,
  REMOTE_ACCESS_NOT_ENABLED_LABEL,
  REMOTE_ACCESS_SECTION_LABEL,
  REMOTE_ACCESS_UNAVAILABLE_HINT,
  type RemoteAccessAction,
} from './remote-access';

interface Props {
  workspaceSummary: SandboxInfoWithGateway | undefined;
}

let { workspaceSummary }: Props = $props();

// Bumped on every `remote-access-update` and after an action, so the state is read live (R3, AC7).
let revision = $state(0);
let busy = $state(false);
let actionError = $state<string | undefined>(undefined);

$effect(() => {
  const subscription = window.events?.receive('remote-access-update', () => {
    revision++;
  });
  return (): void => subscription?.dispose();
});

const request = $derived({
  gatewayId: workspaceSummary?.gatewayName ?? '',
  sandboxName: workspaceSummary?.name ?? '',
  revision,
});

// Rendered with `{#await}` rather than `$derived(await ...)`: an unresolved await suspends the whole
// sandbox details page, while this section only knows whether to show itself once the state is read.
const viewPromise = $derived(loadRemoteAccessView(request));

async function run(selected: RemoteAccessAction): Promise<void> {
  const context = buildSandboxRemoteAccessContext(request.gatewayId, request.sandboxName);
  busy = true;
  actionError = undefined;
  try {
    if (selected === 'enable') {
      await window.enableRemoteAccess(context);
    } else {
      await window.disableRemoteAccess(context);
    }
  } catch (err: unknown) {
    // The extension reports its own failures; this only covers a broken call, and the action stays available.
    actionError = err instanceof Error ? err.message : String(err);
    console.error(
      `Failed to ${selected} remote access for sandbox '${request.sandboxName}' on gateway '${request.gatewayId}'`,
      err,
    );
  } finally {
    busy = false;
    revision++;
  }
}

async function enable(): Promise<void> {
  await run('enable');
}

async function disable(): Promise<void> {
  await run('disable');
}
</script>

{#await viewPromise then view}
  {#if view.kind !== 'hidden'}
    {@const action = getRemoteAccessAction(view, $remoteAccessAvailable)}
    <div
      class="bg-[var(--pd-content-card-bg)] border border-[var(--pd-content-table-border)] rounded-lg p-5"
      aria-label={REMOTE_ACCESS_SECTION_LABEL}>
      <h3 class="text-[13px] font-semibold text-[var(--pd-content-card-header-text)] flex items-center gap-2 mb-3.5">
        <Icon icon={faTerminal} size="sm" class="text-[var(--pd-link)]" />
        {REMOTE_ACCESS_SECTION_LABEL}
      </h3>
      <div class="flex items-start gap-4">
        <div class="flex-1 min-w-0">
          {#if view.kind === 'enabled'}
            <div class="text-[10px] text-[var(--pd-content-text)] opacity-60 uppercase tracking-wider">
              Connection string
            </div>
            <div class="flex items-center gap-1 mt-0.5">
              <span
                class="text-[13px] font-semibold font-mono text-[var(--pd-content-card-header-text)] truncate"
                aria-label="Connection string">
                {view.connectionString ?? 'Enabled'}
              </span>
              {#if view.connectionString}
                <AcpCopyButton text={view.connectionString} />
              {/if}
            </div>
          {:else if view.kind === 'not-enabled'}
            <div class="text-[13px] font-semibold text-[var(--pd-content-card-header-text)]">
              {REMOTE_ACCESS_NOT_ENABLED_LABEL}
            </div>
            <p class="text-xs text-[var(--pd-content-text)] opacity-60 mt-0.5 max-w-xl">
              {REMOTE_ACCESS_NOT_ENABLED_HINT}
            </p>
            {#if !$remoteAccessAvailable}
              <p class="text-xs text-[var(--pd-content-text)] opacity-60 mt-1">{REMOTE_ACCESS_UNAVAILABLE_HINT}</p>
            {/if}
          {:else}
            <div class="text-[13px] font-semibold text-[var(--pd-content-card-header-text)] mb-0.5">
              {REMOTE_ACCESS_LABEL}
            </div>
            <ErrorMessage error={view.error} aria-label="Remote access error" />
            {#if !$remoteAccessAvailable}
              <p class="text-xs text-[var(--pd-content-text)] opacity-60 mt-1">{REMOTE_ACCESS_UNAVAILABLE_HINT}</p>
            {/if}
          {/if}
          {#if actionError}
            <p class="text-xs text-[var(--pd-state-error)] mt-1" role="alert">{actionError}</p>
          {/if}
        </div>
        {#if action === 'enable'}
          <Button type="secondary" disabled={busy} onclick={enable} class="shrink-0">
            {REMOTE_ACCESS_ENABLE_LABEL}
          </Button>
        {:else if action === 'disable'}
          <Button type="secondary" disabled={busy} onclick={disable} class="shrink-0">
            {REMOTE_ACCESS_DISABLE_LABEL}
          </Button>
        {/if}
      </div>
    </div>
  {/if}
{/await}
