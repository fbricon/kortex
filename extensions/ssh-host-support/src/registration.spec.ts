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

import assert from 'node:assert';

import type { CliToolInfo, Disposable, Event, SandboxContext } from '@openkaiden/api';
import { cli, openshell, remoteAccess } from '@openkaiden/api';
import { beforeEach, expect, test, vi } from 'vitest';

import type { ConfigFileSystem } from './config-file-system';
import type { ConfigChangeWatcher } from './config-watcher';
import { CONNECTION_ID } from './connection';
import type { FailureReporter } from './failure';
import { renderHostBlock, WORKSPACE } from './host-block';
import type { SshHostEvents } from './lifecycle';
import { openshellEvents, registerRemoteAccess } from './registration';
import { type SshConfigPaths, SshConfigStore } from './ssh-config-store';

const GATEWAY = 'kaiden-local';
const SANDBOX = 'my-sandbox';
const EXECUTABLE = '/opt/kaiden/openshell';
const PATHS: SshConfigPaths = {
  userConfig: '/home/user/.ssh/config',
  managedConfig: '/home/user/.local/share/kaiden/ssh-host-support/ssh_config',
};
const CONTEXT: SandboxContext = {
  gatewayName: GATEWAY,
  workspaceScope: WORKSPACE,
  sandboxName: SANDBOX,
};
const TOOL: CliToolInfo = {
  id: 'openshell',
  name: 'openshell',
  displayName: 'OpenShell CLI',
  markdownDescription: 'The CLI that reaches an OpenShell gateway',
  images: {},
  extensionInfo: { id: 'openshell', label: 'OpenShell' },
  path: EXECUTABLE,
  installationSource: 'extension',
};

/** Stands in for the filesystem: tests never read or write the real home directory. */
class InMemoryConfigFileSystem implements ConfigFileSystem {
  readonly files = new Map<string, string>();

  async read(path: string): Promise<string | undefined> {
    return this.files.get(path);
  }

  async write(path: string, contents: string): Promise<void> {
    this.files.set(path, contents);
  }
}

/** Events that never fire: registration only needs them to be subscribable. */
function inertEvents(gatewayNames: ReadonlyArray<string> = [GATEWAY]): SshHostEvents {
  const event =
    <T>(): Event<T> =>
    (): Disposable => ({ dispose: (): void => {} });
  return {
    gateways: async () => gatewayNames,
    onDidChangeGateways: event(),
    onDidUpdateSandboxes: event(),
    onDidDeleteSandbox: event(),
    onDidChangeCli: event(),
  };
}

/** An event a test fires the way Kaiden would, keeping its listeners. */
class TestEvent<T> {
  readonly #listeners: Array<(event: T) => void> = [];

  readonly event: Event<T> = (listener: (event: T) => void): Disposable => {
    this.#listeners.push(listener);
    return {
      dispose: (): void => {
        const index = this.#listeners.indexOf(listener);
        if (index >= 0) {
          this.#listeners.splice(index, 1);
        }
      },
    };
  };

  fire(event: T): void {
    for (const listener of [...this.#listeners]) {
      listener(event);
    }
  }
}

/** Stands in for the filesystem watcher: tests never watch the real directories. */
class TestWatcher implements ConfigChangeWatcher {
  readonly changes = new TestEvent<void>();
  started = false;
  disposed = false;

  get onDidChange(): Event<void> {
    return this.changes.event;
  }

  async start(): Promise<void> {
    this.started = true;
  }

  dispose(): void {
    this.disposed = true;
  }
}

let files: InMemoryConfigFileSystem;
let store: SshConfigStore;
let reportFailure: FailureReporter;
let registeredDisposable: Disposable;
let watcher: TestWatcher;

function managedConfig(): string | undefined {
  return files.files.get(PATHS.managedConfig);
}

beforeEach(() => {
  vi.resetAllMocks();
  files = new InMemoryConfigFileSystem();
  store = new SshConfigStore(PATHS, files);
  reportFailure = vi.fn(async () => {});
  registeredDisposable = { dispose: vi.fn() };
  vi.mocked(remoteAccess.registerConnection).mockReturnValue(registeredDisposable);
  vi.mocked(cli.getCliTool).mockReturnValue(TOOL);
  watcher = new TestWatcher();
});

test('registers the connection of the extension with the CLI Kaiden resolves', async () => {
  const disposables = await registerRemoteAccess({ store, reportFailure, events: inertEvents(), watcher });

  const connection = vi.mocked(remoteAccess.registerConnection).mock.calls[0]?.[0];
  assert(connection);
  expect(connection.id).toBe(CONNECTION_ID);
  expect(connection.id.startsWith('kaiden.ssh-host-support.')).toBe(true);
  expect(connection.available()).toBe(true);
  expect(watcher.started).toBe(true);
  expect(disposables).toHaveLength(4);
  expect(disposables[1]).toBe(registeredDisposable);
});

test('is unavailable without a CLI, and writes the resolved absolute path for one found on PATH', async () => {
  await registerRemoteAccess({ store, reportFailure, events: inertEvents(), watcher });
  const connection = vi.mocked(remoteAccess.registerConnection).mock.calls[0]?.[0];
  assert(connection);

  vi.mocked(cli.getCliTool).mockReturnValue(undefined);
  expect(connection.available()).toBe(false);

  vi.mocked(cli.getCliTool).mockReturnValue({ ...TOOL, installationSource: 'external' });
  await connection.enable(CONTEXT);
  expect(managedConfig()).toContain('ProxyCommand /opt/kaiden/openshell ssh-proxy');
});

test('adopts the entries of earlier builds once the connection is registered', async () => {
  const legacy = renderHostBlock({
    gateway: GATEWAY,
    workspace: WORKSPACE,
    sandbox: SANDBOX,
    executable: EXECUTABLE,
  }).replace(/^Host .*$/m, 'Host openshell-my-sandbox.default.kaiden-local');
  files.files.set(PATHS.managedConfig, `${legacy}\n`);

  await registerRemoteAccess({ store, reportFailure, events: inertEvents(), watcher });

  expect(managedConfig()).toContain('Host openshell-my-sandbox+kaiden-local.default');
});

test('reports a failed registration and still adopts what the extension owns', async () => {
  vi.mocked(remoteAccess.registerConnection).mockImplementation(() => {
    throw new Error('a connection is already registered');
  });
  const legacy = renderHostBlock({
    gateway: GATEWAY,
    workspace: WORKSPACE,
    sandbox: SANDBOX,
    executable: EXECUTABLE,
  }).replace(/^Host .*$/m, 'Host openshell-my-sandbox.default.kaiden-local');
  files.files.set(PATHS.managedConfig, `${legacy}\n`);

  await expect(registerRemoteAccess({ store, reportFailure, events: inertEvents(), watcher })).resolves.toHaveLength(3);

  expect(reportFailure).toHaveBeenCalledWith(
    expect.stringContaining('failed to register the remote access connection'),
  );
  expect(reportFailure).toHaveBeenCalledWith(expect.stringContaining('already registered'));
  expect(managedConfig()).toContain('Host openshell-my-sandbox+kaiden-local.default');
});

test('reports a CLI or configuration change that did not come from an operation', async () => {
  const cliChange = new TestEvent<void>();
  const events = { ...inertEvents(), onDidChangeCli: cliChange.event };

  await registerRemoteAccess({ store, reportFailure, events, watcher });

  const connection = vi.mocked(remoteAccess.registerConnection).mock.calls[0]?.[0];
  assert(connection);
  assert(connection.onDidChange);
  const reported = vi.fn();
  connection.onDidChange(reported);

  cliChange.fire();
  watcher.changes.fire();

  expect(reported).toHaveBeenCalledTimes(2);
});

test('disposes the watcher and stops reporting changes when the extension deactivates', async () => {
  const cliChange = new TestEvent<void>();
  const events = { ...inertEvents(), onDidChangeCli: cliChange.event };
  const disposables = await registerRemoteAccess({ store, reportFailure, events, watcher });

  const connection = vi.mocked(remoteAccess.registerConnection).mock.calls[0]?.[0];
  assert(connection);
  assert(connection.onDidChange);
  const reported = vi.fn();
  connection.onDidChange(reported);

  for (const disposable of disposables) {
    disposable.dispose();
  }
  cliChange.fire();
  watcher.changes.fire();

  expect(watcher.disposed).toBe(true);
  expect(reported).not.toHaveBeenCalled();
});

test('forwards the OpenShell gateway and CLI events of core', async () => {
  vi.mocked(openshell.getGatewayNames).mockResolvedValue([GATEWAY]);

  const events = openshellEvents();

  await expect(events.gateways()).resolves.toStrictEqual([GATEWAY]);
  expect(events.onDidChangeGateways).toBe(openshell.onDidChangeGateways);
  expect(events.onDidUpdateSandboxes).toBe(openshell.onDidUpdateSandboxes);
  expect(events.onDidDeleteSandbox).toBe(openshell.onDidDeleteSandbox);
  expect(events.onDidChangeCli).toBe(cli.onDidChange);
});
