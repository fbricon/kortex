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
        onListed: (gateway, names) => this.handleSandboxList(gateway, names),
        onChange: (): void => {},
      }),
    );
  }

  /**
   * Resolves with the latest gateway names once a read has succeeded, and rejects while none ever has.
   * A failed refresh keeps the previous names, so an unreadable gateway is never mistaken for no gateway.
   */
  async getGateways(): Promise<ReadonlyArray<string>> {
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
  notifySandboxDeleted(gatewayId: string, sandboxName: string): void {
    this.#sandboxNames.get(gatewayId)?.delete(sandboxName);
    this.#onDidDeleteSandbox.fire({ gatewayId, sandboxName });
  }

  private handleGateways(gateways: readonly GatewayInfo[]): void {
    const names = gateways.map(gateway => gateway.name);
    if (this.sameNames(names, this.#gatewayNames)) {
      return;
    }
    this.#gatewayNames = names;
    this.#onDidChangeGateways.fire(names);
  }

  private handleSandboxList(gateway: GatewayInfo, names: ReadonlyArray<string>): void {
    const next = new Set(names);
    const previous = this.#sandboxNames.get(gateway.name);
    this.#sandboxNames.set(gateway.name, next);
    // only a name an earlier read contained can be deleted: an unread name proves nothing
    for (const sandboxName of previous ?? []) {
      if (!next.has(sandboxName)) {
        this.#onDidDeleteSandbox.fire({ gatewayId: gateway.name, sandboxName });
      }
    }
    this.#onDidUpdateSandboxes.fire({ gatewayId: gateway.name, names: Array.from(next) });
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
    this.#onDidChangeGateways.dispose();
    this.#onDidUpdateSandboxes.dispose();
    this.#onDidDeleteSandbox.dispose();
  }
}
