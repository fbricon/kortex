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

import type { Disposable, Event, SandboxLifecycleEvent, SandboxListUpdateEvent } from '@openkaiden/api';

import type { ProxyExecutableResolver } from './connection';
import type { FailureReporter } from './failure';
import { describeError } from './failure';
import { resolveProxyExecutable } from './proxy-executable';
import type { SshConfigStore } from './ssh-config-store';

/**
 * What the lifecycle observes from Kaiden, injected so it can be exercised
 * without a running core. Mirrors the `openshell` and `cli` API namespaces.
 */
export interface SshHostEvents {
  /** Resolves with the gateway names Kaiden knows, and rejects while no read has succeeded. */
  readonly gateways: () => Promise<ReadonlyArray<string>>;
  /** Fires with the whole gateway set whenever it changes, never reduced by a failed read. */
  readonly onDidChangeGateways: Event<ReadonlyArray<string>>;
  /** Fires per gateway after every successful sandbox read, with the whole set of names. */
  readonly onDidUpdateSandboxes: Event<SandboxListUpdateEvent>;
  /** Fires when Kaiden deletes a sandbox, or sees one disappear from a successful read. */
  readonly onDidDeleteSandbox: Event<SandboxLifecycleEvent>;
  /** Fires when the OpenShell CLI Kaiden resolves changes, including when it disappears. */
  readonly onDidChangeCli: Event<void>;
}

/**
 * Keeps the entries the extension owns consistent with what Kaiden knows (R10,
 * R15, R16).
 *
 * Activation adopts the entries written by earlier builds and rewrites them
 * under the current template and executable. Afterwards only entries Kaiden
 * proves gone are removed: a deleted sandbox, a sandbox missing from the first
 * sandbox list read for its gateway, or every entry of a gateway that left the
 * gateway set. A sandbox list that could not be read, or a gateway whose list
 * was never read, proves nothing and leaves the entries alone.
 *
 * Only the first read of a gateway reconciles its sandboxes: later reads are
 * covered by the deletion events, and a read started before a sandbox was
 * created would otherwise remove the entry that create just wrote.
 *
 * Every failure is reported and none escapes: cleanup never blocks a sandbox or
 * gateway operation.
 */
export class SshHostLifecycle implements Disposable {
  readonly #listeners: Disposable[] = [];
  /** Gateways whose sandbox list has been observed, so it is reconciled only once. */
  readonly #readGateways = new Set<string>();
  /** Tail of the queue running the cleanups, kept so their rejection is reported instead of unhandled. */
  #pending: Promise<void> = Promise.resolve();

  constructor(
    private readonly store: SshConfigStore,
    private readonly resolveCli: ProxyExecutableResolver,
    private readonly reportFailure: FailureReporter,
    private readonly events: SshHostEvents,
  ) {}

  /** Subscribes to the lifecycle events, then adopts and reconciles what is already written. */
  async start(): Promise<void> {
    this.#listeners.push(
      this.events.onDidUpdateSandboxes(event => this.#track(() => this.handleSandboxList(event))),
      this.events.onDidDeleteSandbox(event => this.#track(() => this.handleSandboxDeleted(event))),
      this.events.onDidChangeGateways(gatewayNames => this.#track(() => this.handleGatewayChange(gatewayNames))),
      this.events.onDidChangeCli(() => this.#track(() => this.rewriteExecutable())),
    );

    await this.adopt();
    await this.rewriteExecutable();
    await this.removeVanishedGateways();
  }

  dispose(): void {
    for (const listener of this.#listeners) {
      listener.dispose();
    }
    this.#listeners.length = 0;
  }

  /**
   * Rewrites the blocks written by earlier builds under the current template and
   * alias, keeping their executable. Nothing else is touched, so activating the
   * extension registers no sandbox and removes no entry (R10, R16).
   */
  async adopt(): Promise<void> {
    try {
      const rewritten = await this.store.adopt();
      if (rewritten > 0) {
        console.debug(`[ssh-host-support] adopted ${rewritten} SSH host entries in ${this.store.managedConfigPath}`);
      }
    } catch (err: unknown) {
      await this.reportFailure(
        `[ssh-host-support] failed to adopt the SSH configuration in ${this.store.managedConfigPath}: ${describeError(err)}`,
      );
    }
  }

  /**
   * Points every entry at the executable Kaiden resolves now, so replacing the
   * CLI rewrites the outdated entries instead of leaving them broken (R10). With
   * no CLI there is nothing to rewrite to, and the entries stay as they are.
   */
  async rewriteExecutable(): Promise<void> {
    const executable = this.#executable();
    if (executable === undefined) {
      return;
    }
    try {
      const rewritten = await this.store.rewriteExecutable(executable);
      if (rewritten > 0) {
        console.debug(`[ssh-host-support] rewrote ${rewritten} SSH host entries to point at ${executable}`);
      }
    } catch (err: unknown) {
      await this.reportFailure(
        `[ssh-host-support] failed to rewrite the SSH host entries to point at ${executable}: ${describeError(err)}`,
      );
    }
  }

  /**
   * Removes the entries of the sandboxes that are gone from the gateway Kaiden
   * just read. Only the first read of a gateway is reconciled (R15).
   */
  async handleSandboxList(event: SandboxListUpdateEvent): Promise<void> {
    if (this.#readGateways.has(event.gatewayName)) {
      return;
    }
    this.#readGateways.add(event.gatewayName);
    try {
      const removed = await this.store.retainGatewaySandboxes(event.gatewayName, event.names);
      this.#logRemoval(removed, `sandboxes gone from gateway "${event.gatewayName}"`);
    } catch (err: unknown) {
      await this.reportFailure(
        `[ssh-host-support] failed to remove the SSH host entries of sandboxes gone from gateway "${event.gatewayName}": ${describeError(err)}`,
      );
    }
  }

  /** Removes the entry of a sandbox Kaiden deleted or saw disappear (R15). */
  async handleSandboxDeleted(event: SandboxLifecycleEvent): Promise<void> {
    try {
      const removed = await this.store.removeSandbox(event.gatewayName, event.sandboxName);
      this.#logRemoval(removed, `sandbox "${event.sandboxName}" on gateway "${event.gatewayName}"`);
    } catch (err: unknown) {
      await this.reportFailure(
        `[ssh-host-support] failed to remove the SSH host entry of sandbox "${event.sandboxName}" on gateway "${event.gatewayName}": ${describeError(err)}`,
      );
    }
  }

  /** Removes every entry of a gateway that left the set of gateways Kaiden knows. */
  async handleGatewayChange(gatewayNames: ReadonlyArray<string>): Promise<void> {
    await this.#removeGatewaysOutside(gatewayNames);
  }

  /** Removes the entries of gateways Kaiden no longer lists, keeping the others. */
  async removeVanishedGateways(): Promise<void> {
    let known: ReadonlyArray<string>;
    try {
      known = await this.events.gateways();
    } catch (err: unknown) {
      // No gateway read has succeeded yet: that proves nothing, so keep everything.
      console.debug(`[ssh-host-support] no OpenShell gateway read yet, keeping every entry: ${describeError(err)}`);
      return;
    }
    await this.#removeGatewaysOutside(known);
  }

  async #removeGatewaysOutside(known: ReadonlyArray<string>): Promise<void> {
    let gateways: ReadonlyArray<string>;
    try {
      gateways = await this.store.gatewayNames();
    } catch (err: unknown) {
      await this.reportFailure(
        `[ssh-host-support] failed to read the SSH configuration in ${this.store.managedConfigPath}: ${describeError(err)}`,
      );
      return;
    }
    for (const gateway of gateways) {
      if (known.includes(gateway)) {
        continue;
      }
      try {
        const removed = await this.store.removeGateway(gateway);
        this.#logRemoval(removed, `gateway "${gateway}"`);
      } catch (err: unknown) {
        await this.reportFailure(
          `[ssh-host-support] failed to remove the SSH host entries of gateway "${gateway}": ${describeError(err)}`,
        );
      }
    }
  }

  /**
   * Queues a listener's cleanup after the previous one, so two events cannot
   * read and rewrite the configuration at the same time, and reports a
   * rejection instead of leaving it unhandled.
   */
  #track(operation: () => Promise<unknown>): void {
    this.#pending = this.#pending.then(operation).then(
      () => undefined,
      async (err: unknown) => {
        await this.reportFailure(`[ssh-host-support] SSH host cleanup failed: ${describeError(err)}`);
      },
    );
  }

  #executable(): string | undefined {
    return resolveProxyExecutable(this.resolveCli());
  }

  #logRemoval(removed: number, what: string): void {
    if (removed > 0) {
      console.debug(`[ssh-host-support] removed ${removed} SSH host entries for ${what}`);
    }
  }
}
