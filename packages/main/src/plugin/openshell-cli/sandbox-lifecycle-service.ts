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

import type { Disposable, SandboxLifecycleEvent, SandboxListUpdateEvent } from '@openkaiden/api';
import { inject, injectable, preDestroy } from 'inversify';

import { Emitter } from '/@/plugin/events/emitter.js';
import { OpenshellGatewayPoller } from '/@/plugin/openshell-cli/openshell-gateway-poller.js';
import { OpenshellGatewayStateManager } from '/@/plugin/openshell-cli/openshell-gateway-state-manager.js';
import { OpenshellSdkClientManager } from '/@/plugin/openshell-cli/openshell-sdk-client-manager.js';
import { OpenshellWorkspaceDefaults } from '/@/plugin/openshell-cli/openshell-workspace-defaults.js';
import type { Event } from '/@api/event.js';
import type { GatewayInfo } from '/@api/openshell-gateway-info.js';

/**
 * Reports the OpenShell gateway and sandbox lifecycle to extensions.
 *
 * Gateways and sandboxes are only ever reported from a successful read: an unreadable
 * gateway is neither absent nor empty, so a failed refresh never shrinks what consumers see.
 */
@injectable()
export class SandboxLifecycleService implements Disposable {
  // set once a gateway read has succeeded, so a later failed refresh never turns a resolved read into a rejection
  #gatewaysReady = false;
  // last gateway names reported from a successful refresh
  #gatewayNames: ReadonlyArray<string> = [];
  // sandbox names of the last successful read, per gateway
  readonly #sandboxNames = new Map<string, Set<string>>();
  // monotonic time each sandbox was last enabled, per gateway, so a read that began before the enable
  // does not mistake the recreated sandbox for a deletion. performance.now() is monotonic, Date.now() is not.
  readonly #enabledAt = new Map<string, Map<string, number>>();
  readonly #disposables: Disposable[] = [];

  readonly #onDidChangeGateways = new Emitter<ReadonlyArray<string>>();
  /** Fires when the set of known gateways changes. Never fires with a reduced set because a refresh failed. */
  readonly onDidChangeGateways: Event<ReadonlyArray<string>> = this.#onDidChangeGateways.event;

  readonly #onDidUpdateSandboxes = new Emitter<SandboxListUpdateEvent>();
  /** Fires per gateway after every successful sandbox read, including the first, with the whole set of names. */
  readonly onDidUpdateSandboxes: Event<SandboxListUpdateEvent> = this.#onDidUpdateSandboxes.event;

  readonly #onDidDeleteSandbox = new Emitter<SandboxLifecycleEvent>();
  /** Fires when Kaiden deletes a sandbox, or when a name from a successful read is absent from the next one. */
  readonly onDidDeleteSandbox: Event<SandboxLifecycleEvent> = this.#onDidDeleteSandbox.event;

  constructor(
    @inject(OpenshellGatewayStateManager)
    private readonly gatewayStateManager: OpenshellGatewayStateManager,
    @inject(OpenshellGatewayPoller)
    private readonly gatewayPoller: OpenshellGatewayPoller,
    @inject(OpenshellSdkClientManager)
    private readonly sdkClientManager: OpenshellSdkClientManager,
  ) {}

  init(): void {
    this.#disposables.push(this.gatewayStateManager.onDidUpdateGateways(gateways => this.handleGateways(gateways)));
    this.#disposables.push(
      this.gatewayPoller.watch({
        label: 'sandbox names',
        list: gateway => this.listSandboxNames(gateway.name),
        serialize: names => JSON.stringify(names),
        onListed: (gateway, names, readStartedAt) => this.handleSandboxList(gateway, names, readStartedAt),
        onChange: (): void => {},
      }),
    );
  }

  /**
   * Resolves with the latest gateway names once a read has succeeded, and rejects while none ever has.
   * A failed refresh keeps the previous names, so an unreadable gateway is never mistaken for no gateway.
   */
  async getGatewayNames(): Promise<ReadonlyArray<string>> {
    if (!this.#gatewaysReady) {
      await this.gatewayStateManager.whenReady();
      this.#gatewaysReady = true;
    }
    // the state manager keeps the last successful read, so a failed refresh cannot shrink or empty this
    return this.gatewayStateManager.listGateways().map(gateway => gateway.name);
  }

  /**
   * Reports a sandbox Kaiden deleted, without waiting for the next read, so consumers can clean up at once.
   * The name is dropped from the last read so the following successful read does not report it again.
   */
  notifySandboxDeleted(gatewayName: string, sandboxName: string): void {
    this.#sandboxNames.get(gatewayName)?.delete(sandboxName);
    this.forgetEnabledAt(gatewayName, sandboxName);
    this.#onDidDeleteSandbox.fire({ gatewayName, sandboxName });
  }

  /**
   * Records that a sandbox was enabled, so a read that began before the enable does not report the
   * previous entry as deleted when the recreated sandbox is missing from its (stale) listing.
   */
  notifySandboxEnabled(gatewayName: string, sandboxName: string): void {
    const sandboxes = this.#enabledAt.get(gatewayName) ?? new Map<string, number>();
    sandboxes.set(sandboxName, performance.now());
    this.#enabledAt.set(gatewayName, sandboxes);
  }

  private handleGateways(gateways: readonly GatewayInfo[]): void {
    const names = gateways.map(gateway => gateway.name);
    if (this.sameNames(names, this.#gatewayNames)) {
      return;
    }
    this.#gatewayNames = names;
    // a gateway that left the set has no pending read, so its enables can no longer suppress anything
    for (const gatewayName of this.#enabledAt.keys()) {
      if (!names.includes(gatewayName)) {
        this.#enabledAt.delete(gatewayName);
      }
    }
    this.#onDidChangeGateways.fire(names);
  }

  private handleSandboxList(gateway: GatewayInfo, names: ReadonlyArray<string>, readStartedAt: number): void {
    const next = new Set(names);
    const previous = this.#sandboxNames.get(gateway.name);
    this.#sandboxNames.set(gateway.name, next);
    // only a name an earlier read contained can be deleted: an unread name proves nothing
    for (const sandboxName of previous ?? []) {
      if (!next.has(sandboxName) && !this.wasEnabledAfter(gateway.name, sandboxName, readStartedAt)) {
        this.#onDidDeleteSandbox.fire({ gatewayName: gateway.name, sandboxName });
      }
    }
    // an enable from before this read began cannot affect this read or any later one, since later reads
    // start even later: drop it so the map only holds enables that can still suppress a pending read
    this.forgetEnabledBefore(gateway.name, readStartedAt);
    this.#onDidUpdateSandboxes.fire({ gatewayName: gateway.name, names: Array.from(next) });
  }

  private wasEnabledAfter(gatewayName: string, sandboxName: string, readStartedAt: number): boolean {
    const enabledAt = this.#enabledAt.get(gatewayName)?.get(sandboxName);
    return enabledAt !== undefined && enabledAt > readStartedAt;
  }

  private forgetEnabledBefore(gatewayName: string, readStartedAt: number): void {
    const sandboxes = this.#enabledAt.get(gatewayName);
    if (!sandboxes) {
      return;
    }
    for (const [sandboxName, enabledAt] of sandboxes) {
      if (enabledAt <= readStartedAt) {
        sandboxes.delete(sandboxName);
      }
    }
    if (sandboxes.size === 0) {
      this.#enabledAt.delete(gatewayName);
    }
  }

  private forgetEnabledAt(gatewayName: string, sandboxName: string): void {
    const sandboxes = this.#enabledAt.get(gatewayName);
    if (!sandboxes) {
      return;
    }
    sandboxes.delete(sandboxName);
    if (sandboxes.size === 0) {
      this.#enabledAt.delete(gatewayName);
    }
  }

  private async listSandboxNames(gatewayName: string): Promise<ReadonlyArray<string>> {
    const client = await this.sdkClientManager.getClient(gatewayName);
    const refs = client.sandbox.list({ workspace: OpenshellWorkspaceDefaults.WORKSPACE });
    return (await refs.all()).map(ref => ref.name);
  }

  private sameNames(left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean {
    const rightNames = new Set(right);
    return left.length === right.length && left.every(name => rightNames.has(name));
  }

  @preDestroy()
  dispose(): void {
    for (const disposable of this.#disposables) {
      disposable.dispose();
    }
    this.#disposables.length = 0;
    this.#sandboxNames.clear();
    this.#enabledAt.clear();
    this.#onDidChangeGateways.dispose();
    this.#onDidUpdateSandboxes.dispose();
    this.#onDidDeleteSandbox.dispose();
  }
}
