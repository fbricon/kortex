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

import type { Disposable, Event, SandboxRemoteAccessContext } from '@openkaiden/api';
import { beforeEach, expect, test, vi } from 'vitest';

import type { ConfigFileSystem } from './config-file-system';
import { CONNECTION_ID, SshHostConnection } from './connection';
import type { FailureReporter } from './failure';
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
const CONTEXT: SandboxRemoteAccessContext = {
  gatewayId: GATEWAY,
  workspaceScope: 'default',
  sandboxName: SANDBOX,
};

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

let files: InMemoryConfigFileSystem;
let store: SshConfigStore;
let source: ProxyExecutableSource | undefined;
let reportFailure: FailureReporter;

function connection(): SshHostConnection {
  return new SshHostConnection(store, () => source, reportFailure);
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
});

test('is available only while Kaiden resolves an OpenShell CLI', () => {
  source = undefined;
  expect(connection().available()).toBe(false);

  source = { path: EXECUTABLE };
  expect(connection().available()).toBe(true);
});

test('registers the id of the extension, as core requires', () => {
  expect(connection().id).toBe(CONNECTION_ID);
  expect(CONNECTION_ID.startsWith('kaiden.ssh-host-support.')).toBe(true);
});

test('reports the CLI and configuration changes that did not come from an operation', () => {
  const cli = new TestEvent<void>();
  const config = new TestEvent<void>();
  const sshHost = new SshHostConnection(store, () => source, reportFailure, {
    cli: cli.event,
    config: config.event,
  });
  const reported = vi.fn();
  sshHost.onDidChange(reported);

  cli.fire();
  config.fire();

  expect(reported).toHaveBeenCalledTimes(2);
});

test('stops reporting changes once disposed', () => {
  const cli = new TestEvent<void>();
  const sshHost = new SshHostConnection(store, () => source, reportFailure, {
    cli: cli.event,
    config: new TestEvent<void>().event,
  });
  const reported = vi.fn();
  sshHost.onDidChange(reported);

  sshHost.dispose();
  cli.fire();

  expect(reported).not.toHaveBeenCalled();
});

test('reports a sandbox that is not enabled', async () => {
  await expect(connection().getState(CONTEXT)).resolves.toStrictEqual({ enabled: false });
});

test('maps the sandbox context onto the alias and the CLI arguments verbatim', async () => {
  await connection().enable(CONTEXT);

  await expect(connection().getState(CONTEXT)).resolves.toStrictEqual({
    enabled: true,
    connectionString: 'ssh openshell-my-sandbox+kaiden-local.default',
  });
  expect(managedConfig()).toContain(
    `ProxyCommand ${EXECUTABLE} ssh-proxy --gateway-name kaiden-local --name my-sandbox --workspace default`,
  );
});

test('keeps one entry per sandbox, gateway and workspace', async () => {
  const sameSandbox = { ...CONTEXT, gatewayId: OTHER_GATEWAY };

  await connection().enable(CONTEXT);
  await connection().enable(sameSandbox);

  await expect(connection().getState(CONTEXT)).resolves.toMatchObject({
    connectionString: 'ssh openshell-my-sandbox+kaiden-local.default',
  });
  await expect(connection().getState(sameSandbox)).resolves.toMatchObject({
    connectionString: 'ssh openshell-my-sandbox+remote-gateway.default',
  });
  expect(managedConfig()).toContain('--gateway-name kaiden-local --name my-sandbox');
  expect(managedConfig()).toContain('--gateway-name remote-gateway --name my-sandbox');
});

test('is idempotent: enabling again repairs the single entry in place', async () => {
  await connection().enable(CONTEXT);
  await connection().enable(CONTEXT);

  await expect(connection().getState(CONTEXT)).resolves.toMatchObject({ enabled: true });
  expect(managedConfig()?.split('--gateway-name').length).toBe(2);
});

test('disables remote access without touching anything else', async () => {
  await connection().enable(CONTEXT);

  await connection().disable(CONTEXT);

  await expect(connection().getState(CONTEXT)).resolves.toStrictEqual({ enabled: false });
  expect(managedConfig()).toBe('');
});

test('reports an unreadable configuration as an error, never as not enabled', async () => {
  await connection().enable(CONTEXT);
  files.failingPath = PATHS.managedConfig;

  await expect(connection().getState(CONTEXT)).rejects.toThrow(/permission denied/);
});

test('reports an entry that is not in effect as an error, never as not enabled', async () => {
  await connection().enable(CONTEXT);
  files.files.set(PATHS.userConfig, 'Host other-host\n    User bob\n');

  await expect(connection().getState(CONTEXT)).rejects.toThrow(/not in effect/);
});

test('writes the entry of the CLI Kaiden resolves at the time of the call', async () => {
  await connection().enable(CONTEXT);

  source = { path: '/usr/local/bin/openshell' };
  await connection().enable(CONTEXT);

  expect(managedConfig()).not.toContain(EXECUTABLE);
  expect(managedConfig()).toContain('ProxyCommand /usr/local/bin/openshell ssh-proxy');
});

test('refuses to enable without a CLI, reporting the sandbox and the cause', async () => {
  source = undefined;

  await expect(connection().enable(CONTEXT)).rejects.toThrow(/no OpenShell CLI/);

  expect(reportFailure).toHaveBeenCalledWith(expect.stringContaining(`sandbox "${SANDBOX}"`));
  expect(reportFailure).toHaveBeenCalledWith(expect.stringContaining('no OpenShell CLI'));
  expect(files.files.size).toBe(0);
});

test('reports a cleanup failure and still rejects, so core keeps the action available', async () => {
  await connection().enable(CONTEXT);
  files.failingPath = PATHS.managedConfig;

  await expect(connection().disable(CONTEXT)).rejects.toThrow(/permission denied/);

  expect(reportFailure).toHaveBeenCalledWith(expect.stringContaining(`sandbox "${SANDBOX}"`));
  expect(reportFailure).toHaveBeenCalledWith(expect.stringContaining('permission denied'));
});
