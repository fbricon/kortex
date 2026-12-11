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
import { beforeEach, expect, test, vi } from 'vitest';

import type { ConfigFileSystem } from './config-file-system';
import type { FailureReporter } from './failure';
import { renderHostBlock, WORKSPACE } from './host-block';
import { type SshHostEvents, SshHostLifecycle } from './lifecycle';
import type { ProxyExecutableSource } from './proxy-executable';
import { type SshConfigPaths, SshConfigStore } from './ssh-config-store';

const GATEWAY = 'kaiden-local';
const OTHER_GATEWAY = 'remote-gateway';
const SANDBOX = 'my-sandbox';
const EXECUTABLE = '/opt/kaiden/openshell';
const PATHS: SshConfigPaths = {
  userConfig: '/home/user/.ssh/config',
  managedConfig: '/home/user/.local/share/kaiden/ssh-host-support/ssh_config',
};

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

  get listenerCount(): number {
    return this.#listeners.length;
  }

  fire(event: T): void {
    for (const listener of [...this.#listeners]) {
      listener(event);
    }
  }
}

/** Stands in for the filesystem: tests never read or write the real home directory. */
class InMemoryConfigFileSystem implements ConfigFileSystem {
  readonly files = new Map<string, string>();
  failingPath: string | undefined;

  async read(path: string): Promise<string | undefined> {
    if (path === this.failingPath) {
      throw new Error(`EACCES: permission denied, open '${path}'`);
    }
    return this.files.get(path);
  }

  async write(path: string, contents: string): Promise<void> {
    this.files.set(path, contents);
  }
}

let files: InMemoryConfigFileSystem;
let store: SshConfigStore;
let source: ProxyExecutableSource | undefined;
let reportFailure: FailureReporter;
let gateways: () => Promise<ReadonlyArray<string>>;
let gatewayChange: TestEvent<ReadonlyArray<string>>;
let sandboxList: TestEvent<SandboxListUpdateEvent>;
let sandboxDeleted: TestEvent<SandboxLifecycleEvent>;
let cliChange: TestEvent<void>;
let events: SshHostEvents;
let lifecycle: SshHostLifecycle;

function block(sandbox: string, gateway: string = GATEWAY): string {
  return renderHostBlock({ gateway, workspace: WORKSPACE, sandbox, executable: EXECUTABLE });
}

function managedConfig(): string | undefined {
  return files.files.get(PATHS.managedConfig);
}

beforeEach(() => {
  vi.resetAllMocks();
  files = new InMemoryConfigFileSystem();
  store = new SshConfigStore(PATHS, files);
  source = { path: EXECUTABLE };
  reportFailure = vi.fn(async () => {});
  gateways = vi.fn(async () => [GATEWAY]);
  gatewayChange = new TestEvent<ReadonlyArray<string>>();
  sandboxList = new TestEvent<SandboxListUpdateEvent>();
  sandboxDeleted = new TestEvent<SandboxLifecycleEvent>();
  cliChange = new TestEvent<void>();
  events = {
    gateways: (): Promise<ReadonlyArray<string>> => gateways(),
    onDidChangeGateways: gatewayChange.event,
    onDidUpdateSandboxes: sandboxList.event,
    onDidDeleteSandbox: sandboxDeleted.event,
    onDidChangeCli: cliChange.event,
  };
  lifecycle = new SshHostLifecycle(store, () => source, reportFailure, events);
});

test('adopts the entries written by earlier builds and leaves the user configuration alone', async () => {
  const legacy = block(SANDBOX).replace(/^Host .*$/m, 'Host openshell-my-sandbox.default.kaiden-local');
  files.files.set(PATHS.managedConfig, `Include "${PATHS.userConfig}"\n\n${legacy}\n`);

  await lifecycle.start();

  expect(managedConfig()).toContain('Host openshell-my-sandbox+kaiden-local.default');
  expect(files.files.has(PATHS.userConfig)).toBe(false);
});

test('rewrites the entries to the executable Kaiden resolves now', async () => {
  files.files.set(PATHS.managedConfig, `${block(SANDBOX)}\n`);
  source = { path: '/usr/local/bin/openshell' };

  await lifecycle.start();

  expect(managedConfig()).toContain('ProxyCommand /usr/local/bin/openshell ssh-proxy');
  expect(managedConfig()).not.toContain(EXECUTABLE);
});

test('removes the entries of gateways Kaiden does not list, keeping the others', async () => {
  files.files.set(PATHS.managedConfig, `${block(SANDBOX)}\n\n${block(SANDBOX, OTHER_GATEWAY)}\n`);

  await lifecycle.start();

  expect(managedConfig()).toContain(`--gateway-name ${GATEWAY}`);
  expect(managedConfig()).not.toContain(OTHER_GATEWAY);
});

test('removes nothing when no gateway read has succeeded yet', async () => {
  gateways = vi.fn(async (): Promise<ReadonlyArray<string>> => {
    throw new Error('OpenShell gateway discovery is not available yet');
  });
  files.files.set(PATHS.managedConfig, `${block(SANDBOX, OTHER_GATEWAY)}\n`);

  await lifecycle.start();

  expect(managedConfig()).toContain(OTHER_GATEWAY);
  expect(reportFailure).not.toHaveBeenCalled();
});

test('removes, on the first sandbox list read, the entries of the sandboxes it no longer lists', async () => {
  files.files.set(PATHS.managedConfig, `${block(SANDBOX)}\n`);

  await lifecycle.handleSandboxList({ gatewayName: GATEWAY, names: ['another-sandbox'] });

  expect(managedConfig()).toBe('');
});

test('reconciles a gateway only on its first sandbox list read, so a later create is not undone', async () => {
  await lifecycle.handleSandboxList({ gatewayName: GATEWAY, names: [SANDBOX] });
  files.files.set(PATHS.managedConfig, `${block(SANDBOX)}\n`);

  await lifecycle.handleSandboxList({ gatewayName: GATEWAY, names: [] });

  expect(managedConfig()).toBe(`${block(SANDBOX)}\n`);
});

test('keeps the sandbox entries of a gateway whose list was never read', async () => {
  files.files.set(PATHS.managedConfig, `${block(SANDBOX)}\n`);

  await lifecycle.handleGatewayChange([GATEWAY, OTHER_GATEWAY]);

  expect(managedConfig()).toBe(`${block(SANDBOX)}\n`);
});

test('removes the entry of a deleted sandbox on its gateway only', async () => {
  files.files.set(PATHS.managedConfig, `${block(SANDBOX)}\n\n${block(SANDBOX, OTHER_GATEWAY)}\n`);

  await lifecycle.handleSandboxDeleted({ gatewayName: GATEWAY, sandboxName: SANDBOX });

  expect(managedConfig()).toBe(`${block(SANDBOX, OTHER_GATEWAY)}\n`);
});

test('removes every entry of a gateway that left the set of gateways', async () => {
  files.files.set(
    PATHS.managedConfig,
    `${block(SANDBOX)}\n\n${block('second-sandbox')}\n\n${block(SANDBOX, OTHER_GATEWAY)}\n`,
  );

  await lifecycle.handleGatewayChange([OTHER_GATEWAY]);

  expect(managedConfig()).toBe(`${block(SANDBOX, OTHER_GATEWAY)}\n`);
});

test('rewrites the entries when the OpenShell CLI changes, and leaves them alone without a CLI', async () => {
  files.files.set(PATHS.managedConfig, `${block(SANDBOX)}\n`);
  source = { path: '/usr/local/bin/openshell' };

  await lifecycle.rewriteExecutable();
  expect(managedConfig()).toContain('/usr/local/bin/openshell');

  source = undefined;
  await lifecycle.rewriteExecutable();
  expect(managedConfig()).toContain('/usr/local/bin/openshell');
});

test('reports a cleanup failure with the sandbox and the cause, and never throws', async () => {
  files.failingPath = PATHS.managedConfig;

  await expect(lifecycle.handleSandboxDeleted({ gatewayName: GATEWAY, sandboxName: SANDBOX })).resolves.toBeUndefined();

  expect(reportFailure).toHaveBeenCalledWith(expect.stringContaining(`sandbox "${SANDBOX}"`));
  expect(reportFailure).toHaveBeenCalledWith(expect.stringContaining('permission denied'));
});

test('subscribes to every lifecycle event and disposes all of them', async () => {
  await lifecycle.start();
  expect(gatewayChange.listenerCount).toBe(1);
  expect(sandboxList.listenerCount).toBe(1);
  expect(sandboxDeleted.listenerCount).toBe(1);
  expect(cliChange.listenerCount).toBe(1);

  lifecycle.dispose();

  expect(gatewayChange.listenerCount).toBe(0);
  expect(sandboxList.listenerCount).toBe(0);
  expect(sandboxDeleted.listenerCount).toBe(0);
  expect(cliChange.listenerCount).toBe(0);
});

test('removes the entry when Kaiden reports the sandbox deleted', async () => {
  await lifecycle.start();
  files.files.set(PATHS.managedConfig, `${block(SANDBOX)}\n`);

  sandboxDeleted.fire({ gatewayName: GATEWAY, sandboxName: SANDBOX });

  await vi.waitFor(() => expect(managedConfig()).toBe(''));
});
