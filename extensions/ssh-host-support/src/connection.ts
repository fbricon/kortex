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

import type {
  Disposable,
  Event,
  RemoteAccessConnection,
  RemoteAccessState,
  SandboxRemoteAccessContext,
} from '@openkaiden/api';
import { EventEmitter } from '@openkaiden/api';

import { SshHostEngine } from './engine';
import type { FailureReporter } from './failure';
import { describeError } from './failure';
import type { ProxyExecutableSource } from './proxy-executable';
import { resolveProxyExecutable } from './proxy-executable';
import type { SshConfigStore } from './ssh-config-store';

/** Id of the extension, used to prefix the connection id Kaiden requires. */
export const EXTENSION_ID = 'kaiden.ssh-host-support';

/** The single connection of the extension, prefixed with its id (R11). */
export const CONNECTION_ID = `${EXTENSION_ID}.ssh`;

/**
 * Resolves the executable the entries point at, or `undefined` when Kaiden
 * resolves no usable OpenShell CLI: registration is then not offered, but
 * existing entries stay readable and removable (R9).
 */
export type ProxyExecutableResolver = () => ProxyExecutableSource | undefined;

/**
 * What reports a change that did not come from a connection operation: the
 * OpenShell CLI Kaiden resolves, and the managed configuration edited outside
 * Kaiden (1.1).
 */
export interface SshHostChangeSources {
  /** Fires when the OpenShell CLI changes, including when it disappears. */
  readonly cli: Event<void>;
  /** Fires when either managed configuration file is edited outside Kaiden. */
  readonly config: Event<void>;
}

/**
 * The SSH host engine as the connection Kaiden's sandbox details operate.
 *
 * The sandbox context maps one-to-one onto the alias identity: gateway,
 * workspace and sandbox are handed to the CLI verbatim, so two sandboxes with
 * the same name on different gateways stay two distinct entries (R12).
 *
 * Every call re-resolves the CLI, so an executable replaced after activation is
 * written by the next enable instead of the one the extension started with.
 *
 * A failing `enable` or `disable` is reported with the sandbox and the cause
 * and then rethrown: core logs the rejection, keeps the action available, and
 * the user still sees why nothing happened (R16).
 */
export class SshHostConnection implements RemoteAccessConnection, Disposable {
  readonly #onDidChange = new EventEmitter<void>();
  readonly #subscriptions: Disposable[] = [];

  constructor(
    private readonly store: SshConfigStore,
    private readonly resolveCli: ProxyExecutableResolver,
    private readonly reportFailure: FailureReporter,
    changes?: SshHostChangeSources,
  ) {
    if (changes) {
      this.#subscriptions.push(
        changes.cli(() => this.#onDidChange.fire()),
        changes.config(() => this.#onDidChange.fire()),
      );
    }
  }

  get id(): string {
    return CONNECTION_ID;
  }

  /**
   * Reports a CLI or configuration change that did not come from an operation,
   * so core re-reads availability and state (1.1). Operations are already
   * followed by core's own refresh, so they do not fire it.
   */
  get onDidChange(): Event<void> {
    return this.#onDidChange.event;
  }

  /** Stops reporting changes and releases the emitter. */
  dispose(): void {
    for (const subscription of this.#subscriptions) {
      subscription.dispose();
    }
    this.#subscriptions.length = 0;
    this.#onDidChange.dispose();
  }

  available(): boolean {
    return this.#engine().available();
  }

  async getState(context: SandboxRemoteAccessContext): Promise<RemoteAccessState> {
    return this.#engine().getState(context);
  }

  async enable(context: SandboxRemoteAccessContext): Promise<void> {
    await this.#operate('enable', context, () => this.#engine().enable(context));
  }

  async disable(context: SandboxRemoteAccessContext): Promise<void> {
    await this.#operate('disable', context, () => this.#engine().disable(context));
  }

  /** The engine of the CLI Kaiden resolves right now. */
  #engine(): SshHostEngine {
    return new SshHostEngine(this.store, resolveProxyExecutable(this.resolveCli()));
  }

  /** Runs `operation`, reporting its failure with the sandbox and the cause. */
  async #operate(
    action: 'enable' | 'disable',
    context: SandboxRemoteAccessContext,
    operation: () => Promise<void>,
  ): Promise<void> {
    try {
      await operation();
    } catch (err: unknown) {
      await this.reportFailure(
        `[ssh-host-support] failed to ${action} remote access for sandbox "${context.sandboxName}" on gateway "${context.gatewayId}": ${describeError(err)}`,
      );
      throw err;
    }
  }
}
