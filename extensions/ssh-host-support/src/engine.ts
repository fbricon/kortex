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

import type { HostIdentity } from './host-block';
import type { SshConfigStore } from './ssh-config-store';

/**
 * Which sandbox remote access is about.
 *
 * Mirrors the shape Kaiden passes to a remote access connection, so this class
 * becomes an implementation of that contract without a translation layer.
 */
export interface SandboxRemoteAccessContext {
  /** Gateway name, as accepted by `--gateway-name`. */
  readonly gatewayId: string;
  /** OpenShell workspace scope, as accepted by `--workspace`. */
  readonly workspaceScope: string;
  /** Sandbox name, as accepted by `--name`. */
  readonly sandboxName: string;
}

/** Whether a sandbox is reachable, and how. */
export interface SshHostState {
  /** Whether an entry exists for the sandbox and is in effect. */
  readonly enabled: boolean;
  /** Connection string the details show and copy, `ssh <alias>`. */
  readonly connectionString?: string;
}

/**
 * The SSH host engine: everything Kaiden needs to publish a sandbox and keep
 * its entry in sync, independent of the core API that calls it.
 */
export class SshHostEngine {
  constructor(
    private readonly store: SshConfigStore,
    /** Executable the entries point at, or `undefined` when no CLI is resolvable. */
    private readonly executable: string | undefined,
  ) {}

  /** Whether registration can be offered right now: it needs a usable CLI. */
  available(): boolean {
    return this.executable !== undefined;
  }

  /** Path of the managed configuration, for the extension log. */
  get managedConfigPath(): string {
    return this.store.managedConfigPath;
  }

  /**
   * Alias of the sandbox when its entry exists and is in effect, `enabled:
   * false` when it does not. A rejection means a configuration cannot be read
   * or the entry is not in effect, which the details show as an error.
   */
  async getState(context: SandboxRemoteAccessContext): Promise<SshHostState> {
    const alias = await this.store.findAlias(identityOf(context));
    return alias === undefined ? { enabled: false } : { enabled: true, connectionString: `ssh ${alias}` };
  }

  /**
   * Writes or repairs the entry of the sandbox. It never restarts, recreates or
   * modifies the sandbox, and never touches its policy.
   */
  async enable(context: SandboxRemoteAccessContext): Promise<void> {
    const executable = this.executable;
    if (executable === undefined) {
      throw new Error(
        `cannot enable remote access for sandbox "${context.sandboxName}": no OpenShell CLI is available`,
      );
    }
    await this.store.enable({ ...identityOf(context), executable });
  }

  /** Removes the entry of the sandbox. */
  async disable(context: SandboxRemoteAccessContext): Promise<void> {
    await this.store.disable(identityOf(context));
  }

  /** Adopts entries written by earlier builds. Returns the number rewritten. */
  async adopt(): Promise<number> {
    return this.store.adopt();
  }

  /** Removes every entry of a gateway that no longer exists. Returns the number removed. */
  async removeGateway(gatewayId: string): Promise<number> {
    return this.store.removeGateway(gatewayId);
  }

  /**
   * Removes the entries of sandboxes that are gone from `gatewayId`. Only call
   * it with a successfully read sandbox list. Returns the number removed.
   */
  async retainGatewaySandboxes(gatewayId: string, sandboxNames: readonly string[]): Promise<number> {
    return this.store.retainGatewaySandboxes(gatewayId, sandboxNames);
  }

  /** Rewrites every entry to point at `executable`. Returns the number rewritten. */
  async rewriteExecutable(executable: string): Promise<number> {
    return this.store.rewriteExecutable(executable);
  }
}

function identityOf(context: SandboxRemoteAccessContext): HostIdentity {
  return { gateway: context.gatewayId, workspace: context.workspaceScope, sandbox: context.sandboxName };
}
