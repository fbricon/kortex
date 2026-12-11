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

import type { Disposable, RemoteAccessConnection } from '@openkaiden/api';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import type { IPCHandle } from '/@/plugin/api.js';
import type { ApiSenderType } from '/@api/api-sender/api-sender-type.js';
import type { SandboxContext } from '/@api/remote-access-info.js';

import { RemoteAccessConnectionRegistry } from './remote-access-connection-registry.js';

const EXTENSION_ID = 'publisher.extension';
const CONNECTION_ID = `${EXTENSION_ID}.ssh`;

const apiSender: ApiSenderType = { send: vi.fn(), receive: vi.fn() };
const ipcHandle: IPCHandle = vi.fn();

const context: SandboxContext = {
  gatewayName: 'openshell',
  workspaceScope: 'default',
  sandboxName: 'sandbox',
};

class TestRemoteAccessConnectionRegistry extends RemoteAccessConnectionRegistry {
  readonly reports: string[] = [];

  override report(message: string, error?: unknown): void {
    this.reports.push(error === undefined ? message : `${message}: ${String(error)}`);
  }
}

function createConnection(overrides?: Partial<RemoteAccessConnection>): RemoteAccessConnection {
  return {
    id: CONNECTION_ID,
    available: (): boolean => true,
    getState: vi.fn().mockResolvedValue({ enabled: false }),
    enable: vi.fn().mockResolvedValue(undefined),
    disable: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

let registry: TestRemoteAccessConnectionRegistry;

beforeEach(() => {
  vi.resetAllMocks();
  registry = new TestRemoteAccessConnectionRegistry(apiSender, ipcHandle);
});

describe('registerConnection', () => {
  test('registers and lists the connection', () => {
    const connection = createConnection();

    registry.registerConnection(EXTENSION_ID, connection);

    expect(registry.listConnections()).toStrictEqual([connection]);
    expect(registry.getConnection()).toBe(connection);
    expect(apiSender.send).toHaveBeenCalledWith('remote-access-update');
  });

  test('unregisters when the registration is disposed', () => {
    const connection = createConnection();
    const registration = registry.registerConnection(EXTENSION_ID, connection);

    registration.dispose();

    expect(registry.listConnections()).toStrictEqual([]);
    expect(apiSender.send).toHaveBeenCalledTimes(2);
  });

  test('refreshes the details when the connection reports an external change', () => {
    let fire: (() => void) | undefined;
    registry.registerConnection(
      EXTENSION_ID,
      createConnection({
        onDidChange: (listener): Disposable => {
          fire = (): void => listener();
          return { dispose: vi.fn() };
        },
      }),
    );
    expect(apiSender.send).toHaveBeenCalledTimes(1);

    fire?.();

    expect(apiSender.send).toHaveBeenCalledTimes(2);
    expect(apiSender.send).toHaveBeenLastCalledWith('remote-access-update');
  });

  test('disposes the change subscription with the registration', () => {
    const dispose = vi.fn();
    const connection = createConnection({
      onDidChange: () => ({ dispose }),
    });

    registry.registerConnection(EXTENSION_ID, connection).dispose();

    expect(dispose).toHaveBeenCalledOnce();
  });

  test('ignores a change reported by a replaced connection', () => {
    let fire: (() => void) | undefined;
    registry
      .registerConnection(
        EXTENSION_ID,
        createConnection({
          onDidChange: (listener): Disposable => {
            fire = (): void => listener();
            return { dispose: vi.fn() };
          },
        }),
      )
      .dispose();
    registry.registerConnection(EXTENSION_ID, createConnection());
    const sends = vi.mocked(apiSender.send).mock.calls.length;

    fire?.();

    expect(apiSender.send).toHaveBeenCalledTimes(sends);
  });

  test('unregisterConnection removes the connection', () => {
    registry.registerConnection(EXTENSION_ID, createConnection());

    registry.unregisterConnection(CONNECTION_ID);

    expect(registry.getConnection()).toBeUndefined();
  });

  test('rejects an empty id', () => {
    expect(() => registry.registerConnection(EXTENSION_ID, createConnection({ id: '' }))).toThrow(
      'the connection id is empty',
    );
  });

  test('rejects an id not prefixed with the extension id', () => {
    expect(() => registry.registerConnection(EXTENSION_ID, createConnection({ id: 'other.extension.ssh' }))).toThrow(
      'the id is not prefixed with the extension id',
    );
  });

  test('rejects a missing required member', () => {
    const connection = createConnection();
    Reflect.deleteProperty(connection, 'enable');

    expect(() => registry.registerConnection(EXTENSION_ID, connection)).toThrow(
      "the required member 'enable' is missing",
    );
  });

  test('rejects a duplicate id', () => {
    registry.registerConnection(EXTENSION_ID, createConnection());

    expect(() => registry.registerConnection(EXTENSION_ID, createConnection())).toThrow(
      `Remote access connection with id '${CONNECTION_ID}' is already registered by extension '${EXTENSION_ID}'`,
    );
  });

  test('rejects a second connection and names both extensions', () => {
    registry.registerConnection(EXTENSION_ID, createConnection());

    expect(() =>
      registry.registerConnection('publisher.other', createConnection({ id: 'publisher.other.ssh' })),
    ).toThrow(`connection '${CONNECTION_ID}' is already registered by extension '${EXTENSION_ID}'`);
  });
});

describe('isAvailable', () => {
  test('is false without a connection', () => {
    expect(registry.isAvailable()).toBeFalsy();
  });

  test('follows the availability of the registered connection', () => {
    registry.registerConnection(EXTENSION_ID, createConnection({ available: () => false }));
    expect(registry.isAvailable()).toBeFalsy();

    registry.unregisterConnection(CONNECTION_ID);
    registry.registerConnection(EXTENSION_ID, createConnection({ available: () => true }));
    expect(registry.isAvailable()).toBeTruthy();
  });

  test('is false and reports when availability throws', () => {
    registry.registerConnection(
      EXTENSION_ID,
      createConnection({
        available: () => {
          throw new Error('boom');
        },
      }),
    );

    expect(registry.isAvailable()).toBeFalsy();
    expect(registry.reports).toHaveLength(1);
  });
});

describe('getState', () => {
  test('is not registered without a connection', async () => {
    await expect(registry.getState(context)).resolves.toStrictEqual({ kind: 'none' });
  });

  test('maps an enabled state with its connection string', async () => {
    const getState = vi.fn().mockResolvedValue({ enabled: true, connectionString: 'ssh sandbox' });
    registry.registerConnection(EXTENSION_ID, createConnection({ getState }));

    await expect(registry.getState(context)).resolves.toStrictEqual({
      kind: 'enabled',
      connectionString: 'ssh sandbox',
    });
    expect(getState).toHaveBeenCalledWith(context);
  });

  test('maps a disabled state', async () => {
    const getState = vi.fn().mockResolvedValue({ enabled: false });
    registry.registerConnection(EXTENSION_ID, createConnection({ getState }));

    await expect(registry.getState(context)).resolves.toStrictEqual({ kind: 'disabled' });
  });

  test('turns a rejection into an error', async () => {
    const getState = vi.fn().mockRejectedValue(new Error('unreadable configuration'));
    registry.registerConnection(EXTENSION_ID, createConnection({ getState }));

    await expect(registry.getState(context)).resolves.toStrictEqual({
      kind: 'error',
      error: 'unreadable configuration',
    });
  });
});

describe('enable and disable', () => {
  test('call the connection and send an update', async () => {
    const enable = vi.fn().mockResolvedValue(undefined);
    const disable = vi.fn().mockResolvedValue(undefined);
    registry.registerConnection(EXTENSION_ID, createConnection({ enable, disable }));

    await registry.enable(context);
    await registry.disable(context);

    expect(enable).toHaveBeenCalledWith(context);
    expect(disable).toHaveBeenCalledWith(context);
    expect(apiSender.send).toHaveBeenCalledTimes(3);
  });

  test('never reject and report the failure', async () => {
    const enable = vi.fn().mockRejectedValue(new Error('denied'));
    const disable = vi.fn().mockRejectedValue(new Error('denied'));
    registry.registerConnection(EXTENSION_ID, createConnection({ enable, disable }));

    await expect(registry.enable(context)).resolves.toBeUndefined();
    await expect(registry.disable(context)).resolves.toBeUndefined();
    expect(registry.reports).toHaveLength(2);
  });

  test('report when no connection is registered', async () => {
    await expect(registry.enable(context)).resolves.toBeUndefined();
    await expect(registry.disable(context)).resolves.toBeUndefined();
    expect(registry.reports).toHaveLength(2);
  });
});

describe('IPC handlers', () => {
  test('are registered on init', () => {
    registry.init();

    expect(ipcHandle).toHaveBeenCalledWith('remote-access:isAvailable', expect.any(Function));
    expect(ipcHandle).toHaveBeenCalledWith('remote-access:getState', expect.any(Function));
    expect(ipcHandle).toHaveBeenCalledWith('remote-access:enable', expect.any(Function));
    expect(ipcHandle).toHaveBeenCalledWith('remote-access:disable', expect.any(Function));
  });
});
