/**********************************************************************
 * Copyright (C) 2026 Red Hat, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * SPDX-License-Identifier: Apache-2.0
 ***********************************************************************/

import type { SandboxRemoteAccessContext, SandboxRemoteAccessState } from '/@api/remote-access-info';

/**
 * The only OpenShell workspace Kaiden creates sandboxes in.
 * A sandbox is identified by gateway, workspace and name, so the details must send the same workspace the create path uses.
 */
export const SANDBOX_WORKSPACE_SCOPE = 'default';

/** Label of the wizard checkbox (R2). */
export const REMOTE_ACCESS_LABEL = 'Enable remote access';

/**
 * Static wizard description (R2): the renderer does not know whether a policy contributor is active,
 * so the wording covers the SSH entry and the create-time PTY grant in one sentence.
 */
export const REMOTE_ACCESS_DESCRIPTION =
  "Writes an SSH host entry for this sandbox so you can reach it with ssh. When a sandbox policy contribution is installed, tools in the sandbox also get PTY access: grants last for the sandbox's lifetime and cannot be revoked.";

/** Details section title (R3). */
export const REMOTE_ACCESS_SECTION_LABEL = 'Remote access';

/** Details action labels (R3). */
export const REMOTE_ACCESS_ENABLE_LABEL = 'Enable remote access';
export const REMOTE_ACCESS_DISABLE_LABEL = 'Disable remote access';

/** Explicit not-enabled state (R3, R14). */
export const REMOTE_ACCESS_NOT_ENABLED_LABEL = 'Not enabled';
export const REMOTE_ACCESS_NOT_ENABLED_HINT =
  'Enabling writes an SSH host entry for this sandbox. It never changes the sandbox policy.';

/** Shown when the connection cannot act right now, for example without a usable OpenShell CLI (R9). */
export const REMOTE_ACCESS_UNAVAILABLE_HINT = 'Remote access cannot be enabled right now.';

/** The one action the details offer at a time. */
export type RemoteAccessAction = 'enable' | 'disable';

/**
 * What the details render.
 * `hidden` means no remote-access provider is registered: no section at all (R1, AC1).
 */
export type RemoteAccessView =
  | { readonly kind: 'hidden' }
  | { readonly kind: 'not-enabled' }
  | { readonly kind: 'enabled'; readonly connectionString?: string }
  | { readonly kind: 'error'; readonly error: string };

/** Identifies the sandbox whose state the details read. */
export interface SandboxRemoteAccessRequest {
  /** Gateway name, as accepted by `--gateway-name`. */
  readonly gatewayId: string;
  /** Sandbox name, as accepted by `--name`. */
  readonly sandboxName: string;
  /** Bumped by the caller on every `remote-access-update` so the state is read live (R3). */
  readonly revision: number;
}

export function buildSandboxRemoteAccessContext(gatewayId: string, sandboxName: string): SandboxRemoteAccessContext {
  return { gatewayId, workspaceScope: SANDBOX_WORKSPACE_SCOPE, sandboxName };
}

/** Maps the IPC result to the details view: never `not-enabled` for an error, never a section without a provider. */
export function toRemoteAccessView(state: SandboxRemoteAccessState | undefined): RemoteAccessView {
  if (!state?.registered) {
    return { kind: 'hidden' };
  }
  if ('error' in state) {
    return { kind: 'error', error: state.error };
  }
  if (!state.enabled) {
    return { kind: 'not-enabled' };
  }
  return { kind: 'enabled', connectionString: state.connectionString };
}

/**
 * Exactly one action at a time: `disable` whenever remote access is enabled, `enable` otherwise.
 * Enabling is gated by availability, disabling is not, so a sandbox whose CLI disappeared can still be cleaned up.
 */
export function getRemoteAccessAction(view: RemoteAccessView, available: boolean): RemoteAccessAction | undefined {
  switch (view.kind) {
    case 'enabled':
      return 'disable';
    case 'not-enabled':
    case 'error':
      return available ? 'enable' : undefined;
    default:
      return undefined;
  }
}

/**
 * Reads the live state of a sandbox.
 * A connection rejection already arrives as `error`; a failed IPC call is mapped the same way so the section
 * reports an error instead of disappearing.
 */
export async function loadRemoteAccessView(request: SandboxRemoteAccessRequest): Promise<RemoteAccessView> {
  if (request.gatewayId === '' || request.sandboxName === '') {
    return { kind: 'hidden' };
  }
  try {
    const state = await window.getRemoteAccessState(
      buildSandboxRemoteAccessContext(request.gatewayId, request.sandboxName),
    );
    return toRemoteAccessView(state);
  } catch (err: unknown) {
    console.error(
      `Failed to read remote access state for sandbox '${request.sandboxName}' on gateway '${request.gatewayId}'`,
      err,
    );
    return { kind: 'error', error: err instanceof Error ? err.message : String(err) };
  }
}
