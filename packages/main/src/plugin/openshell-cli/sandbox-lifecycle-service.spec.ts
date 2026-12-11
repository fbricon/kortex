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

import type { SandboxLifecycleEvent, SandboxListUpdateEvent } from '@openkaiden/api';
import { assert, beforeEach, expect, test, vi } from 'vitest';

import type { GatewayPollOptions, OpenshellGatewayPoller } from '/@/plugin/openshell-cli/openshell-gateway-poller.js';
import type { OpenshellGatewayStateManager } from '/@/plugin/openshell-cli/openshell-gateway-state-manager.js';
import type { OpenshellSdkClientManager } from '/@/plugin/openshell-cli/openshell-sdk-client-manager.js';
import type { GatewayInfo } from '/@api/openshell-gateway-info.js';

import { SandboxLifecycleService } from './sandbox-lifecycle-service.js';

function gateway(name: string, reachable = true): GatewayInfo {
  return {
    canStop: false,
    canStart: false,
    name,
    endpoint: `https://${name}`,
    gatewayState: { reachable, health: 'healthy', compatible: true },
  };
}

let gatewayStateManager: OpenshellGatewayStateManager;
let gatewayPoller: OpenshellGatewayPoller;
let sdkClientManager: OpenshellSdkClientManager;
let service: SandboxLifecycleService;
let changeGateways: ((gateways: readonly GatewayInfo[]) => void) | undefined;
let pollOptions: GatewayPollOptions<ReadonlyArray<string>> | undefined;

beforeEach(() => {
  vi.resetAllMocks();
  changeGateways = undefined;
  pollOptions = undefined;
  gatewayStateManager = {
    whenReady: vi.fn().mockResolvedValue(undefined),
    listGateways: vi.fn().mockReturnValue([]),
    onDidUpdateGateways: vi.fn((listener: (gateways: readonly GatewayInfo[]) => void) => {
      changeGateways = listener;
      return { dispose: vi.fn() };
    }),
  } as unknown as OpenshellGatewayStateManager;
  gatewayPoller = {
    watch: vi.fn((options: GatewayPollOptions<ReadonlyArray<string>>) => {
      pollOptions = options;
      return { dispose: vi.fn() };
    }),
  } as unknown as OpenshellGatewayPoller;
  sdkClientManager = {
    getClient: vi.fn(),
  } as unknown as OpenshellSdkClientManager;
  service = new SandboxLifecycleService(gatewayStateManager, gatewayPoller, sdkClientManager);
  service.init();
});

function reportGatewayChange(gateways: GatewayInfo[]): void {
  assert(changeGateways);
  changeGateways(gateways);
}

function reportSandboxes(gatewayName: string, names: string[], readStartedAt = performance.now()): void {
  assert(pollOptions?.onListed);
  pollOptions.onListed(gateway(gatewayName), names, readStartedAt);
}

test('getGateways rejects while no read has ever succeeded', async () => {
  vi.mocked(gatewayStateManager.whenReady).mockRejectedValue(new Error('gateway list is unreadable'));

  await expect(service.getGatewayNames()).rejects.toThrow('gateway list is unreadable');
});

test('getGateways resolves the latest gateway names after a successful read', async () => {
  vi.mocked(gatewayStateManager.listGateways).mockReturnValue([gateway('kaiden'), gateway('remote')]);

  await expect(service.getGatewayNames()).resolves.toEqual(['kaiden', 'remote']);
});

test('getGateways resolves with an empty list when a successful read found no gateway', async () => {
  await expect(service.getGatewayNames()).resolves.toEqual([]);
});

test('getGateways keeps resolving the last names after a failed refresh', async () => {
  vi.mocked(gatewayStateManager.listGateways).mockReturnValue([gateway('kaiden')]);
  await service.getGatewayNames();

  vi.mocked(gatewayStateManager.whenReady).mockRejectedValue(new Error('refresh failed'));
  await expect(service.getGatewayNames()).resolves.toEqual(['kaiden']);
  expect(gatewayStateManager.whenReady).toHaveBeenCalledOnce();
});

test('fires onDidChangeGateways when the set of gateways changes', () => {
  const listener = vi.fn();
  service.onDidChangeGateways(listener);

  reportGatewayChange([gateway('kaiden'), gateway('remote')]);
  reportGatewayChange([gateway('kaiden')]);

  expect(listener).toHaveBeenNthCalledWith(1, ['kaiden', 'remote']);
  expect(listener).toHaveBeenNthCalledWith(2, ['kaiden']);
});

test('does not fire onDidChangeGateways when only a gateway state changes', () => {
  const listener = vi.fn();
  service.onDidChangeGateways(listener);

  reportGatewayChange([gateway('kaiden')]);
  reportGatewayChange([gateway('kaiden', false)]);

  expect(listener).toHaveBeenCalledOnce();
});

test('fires onDidUpdateSandboxes after the first successful read with the whole set', () => {
  const listener = vi.fn<(event: SandboxListUpdateEvent) => void>();
  service.onDidUpdateSandboxes(listener);

  reportSandboxes('kaiden', ['one', 'two']);

  expect(listener).toHaveBeenCalledExactlyOnceWith({ gatewayName: 'kaiden', names: ['one', 'two'] });
});

test('reports sandboxes per gateway and keeps the last list of an unreachable one', () => {
  const listener = vi.fn<(event: SandboxListUpdateEvent) => void>();
  service.onDidUpdateSandboxes(listener);

  reportSandboxes('kaiden', ['one']);
  reportSandboxes('remote', ['other']);
  // an unreachable gateway is skipped by the poller: it reports nothing and keeps its last list
  reportSandboxes('kaiden', ['one', 'two']);

  expect(listener).toHaveBeenCalledTimes(3);
  expect(listener).toHaveBeenNthCalledWith(1, { gatewayName: 'kaiden', names: ['one'] });
  expect(listener).toHaveBeenNthCalledWith(2, { gatewayName: 'remote', names: ['other'] });
  expect(listener).toHaveBeenNthCalledWith(3, { gatewayName: 'kaiden', names: ['one', 'two'] });
});

test('fires onDidDeleteSandbox when a name from an earlier read disappears', () => {
  const listener = vi.fn<(event: SandboxLifecycleEvent) => void>();
  service.onDidDeleteSandbox(listener);

  reportSandboxes('kaiden', ['one', 'two']);
  reportSandboxes('kaiden', ['two']);

  expect(listener).toHaveBeenCalledExactlyOnceWith({ gatewayName: 'kaiden', sandboxName: 'one' });
});

test('does not delete anything when no successful read ever contained a sandbox', () => {
  const listener = vi.fn<(event: SandboxLifecycleEvent) => void>();
  service.onDidDeleteSandbox(listener);

  // an empty read deletes nothing: only a name an earlier read contained can disappear
  reportSandboxes('kaiden', []);
  reportSandboxes('kaiden', []);

  expect(listener).not.toHaveBeenCalled();
});

test('deletes a sandbox seen in any later successful read', () => {
  const listener = vi.fn<(event: SandboxLifecycleEvent) => void>();
  service.onDidDeleteSandbox(listener);

  reportSandboxes('kaiden', ['two']);
  reportSandboxes('kaiden', ['two', 'three']);
  reportSandboxes('kaiden', ['two']);

  expect(listener).toHaveBeenCalledExactlyOnceWith({ gatewayName: 'kaiden', sandboxName: 'three' });
});

test('deletes are tracked per gateway', () => {
  const listener = vi.fn<(event: SandboxLifecycleEvent) => void>();
  service.onDidDeleteSandbox(listener);

  reportSandboxes('kaiden', ['same']);
  reportSandboxes('remote', ['same']);
  reportSandboxes('kaiden', []);

  expect(listener).toHaveBeenCalledExactlyOnceWith({ gatewayName: 'kaiden', sandboxName: 'same' });
});

test('does not delete a sandbox enabled after the read reporting it began', () => {
  const listener = vi.fn<(event: SandboxLifecycleEvent) => void>();
  service.onDidDeleteSandbox(listener);

  // both reads began before the enable: the stale listing reports the old sandbox, the recreated one has not been read yet
  const readStartedAt = performance.now();
  reportSandboxes('kaiden', ['one'], readStartedAt);
  service.notifySandboxEnabled('kaiden', 'one');
  reportSandboxes('kaiden', [], readStartedAt);

  expect(listener).not.toHaveBeenCalled();
});

test('deletes a sandbox enabled before the read reporting it began', () => {
  const listener = vi.fn<(event: SandboxLifecycleEvent) => void>();
  service.onDidDeleteSandbox(listener);

  reportSandboxes('kaiden', ['one']);
  service.notifySandboxEnabled('kaiden', 'one');
  // the read starts after the enable, so the enable is no evidence the sandbox was recreated
  reportSandboxes('kaiden', [], performance.now());

  expect(listener).toHaveBeenCalledExactlyOnceWith({ gatewayName: 'kaiden', sandboxName: 'one' });
});

test('does not suppress a deletion with an enable of another sandbox', () => {
  const listener = vi.fn<(event: SandboxLifecycleEvent) => void>();
  service.onDidDeleteSandbox(listener);

  const readStartedAt = performance.now();
  reportSandboxes('kaiden', ['one', 'two'], readStartedAt);
  service.notifySandboxEnabled('kaiden', 'two');
  reportSandboxes('kaiden', [], readStartedAt);

  expect(listener).toHaveBeenCalledExactlyOnceWith({ gatewayName: 'kaiden', sandboxName: 'one' });
});
test('reports a sandbox Kaiden deletes immediately, then does not report it again on the next read', () => {
  const listener = vi.fn<(event: SandboxLifecycleEvent) => void>();
  service.onDidDeleteSandbox(listener);

  reportSandboxes('kaiden', ['one', 'two']);
  service.notifySandboxDeleted('kaiden', 'one');
  reportSandboxes('kaiden', ['two']);

  expect(listener).toHaveBeenCalledExactlyOnceWith({ gatewayName: 'kaiden', sandboxName: 'one' });
});

test('reports a sandbox Kaiden deletes even when no read contained it', () => {
  const listener = vi.fn<(event: SandboxLifecycleEvent) => void>();
  service.onDidDeleteSandbox(listener);

  service.notifySandboxDeleted('kaiden', 'never-read');

  expect(listener).toHaveBeenCalledExactlyOnceWith({ gatewayName: 'kaiden', sandboxName: 'never-read' });
});

test('lists the sandbox names of a gateway with the workspace Kaiden uses', async () => {
  const all = vi.fn().mockResolvedValue([{ name: 'one' }, { name: 'two' }]);
  const list = vi.fn().mockReturnValue({ all });
  vi.mocked(sdkClientManager.getClient).mockResolvedValue({ sandbox: { list } } as never);

  assert(pollOptions);
  await expect(pollOptions.list(gateway('kaiden'))).resolves.toEqual(['one', 'two']);

  expect(sdkClientManager.getClient).toHaveBeenCalledWith('kaiden');
  expect(list).toHaveBeenCalledWith({ workspace: 'default' });
});
