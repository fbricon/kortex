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

import { beforeEach, expect, test } from 'vitest';

import type { ConfigFileSystem } from './config-file-system';
import { type HostEntry, type HostIdentity, renderHostBlock, WORKSPACE } from './host-block';
import { type SshConfigPaths, SshConfigStore } from './ssh-config-store';

const GATEWAY = 'kaiden-local';
const OTHER_GATEWAY = 'remote-gateway';
const SANDBOX = 'my-sandbox';
const EXECUTABLE = '/opt/kaiden/openshell';
const STORAGE = '/home/user/.local/share/kaiden/ssh-host-support';
const PATHS: SshConfigPaths = {
  userConfig: '/home/user/.ssh/config',
  managedConfig: `${STORAGE}/ssh_config`,
};
const INCLUDE = `Include "${PATHS.managedConfig}"`;

/** Stands in for the filesystem: tests never read or write the real home directory. */
class InMemoryConfigFileSystem implements ConfigFileSystem {
  readonly files = new Map<string, string>();
  readonly writes: string[] = [];
  failingPath: string | undefined;

  async read(path: string): Promise<string | undefined> {
    if (path === this.failingPath) {
      throw new Error(`EACCES: permission denied, open '${path}'`);
    }
    return this.files.get(path);
  }

  async write(path: string, contents: string): Promise<void> {
    this.files.set(path, contents);
    this.writes.push(path);
  }
}

let files: InMemoryConfigFileSystem;
let store: SshConfigStore;

function entry(overrides: Partial<HostEntry> = {}): HostEntry {
  return { gateway: GATEWAY, workspace: WORKSPACE, sandbox: SANDBOX, executable: EXECUTABLE, ...overrides };
}

function identity(overrides: Partial<HostIdentity> = {}): HostIdentity {
  return { gateway: GATEWAY, workspace: WORKSPACE, sandbox: SANDBOX, ...overrides };
}

function managedConfig(): string | undefined {
  return files.files.get(PATHS.managedConfig);
}

function userConfig(): string | undefined {
  return files.files.get(PATHS.userConfig);
}

beforeEach(() => {
  files = new InMemoryConfigFileSystem();
  store = new SshConfigStore(PATHS, files);
});

test('writes the entry to the managed file and includes that file once from the top', async () => {
  await store.enable(entry());

  expect(managedConfig()).toBe(`${renderHostBlock(entry())}\n`);
  expect(userConfig()).toBe(`${INCLUDE}\n`);
});

test('keeps the existing entries and directives of the user configuration', async () => {
  files.files.set(PATHS.userConfig, 'Host existing\n    User bob\n');

  await store.enable(entry());

  expect(userConfig()).toBe(`${INCLUDE}\n\nHost existing\n    User bob\n`);
});

test('does not write anything when the entry is already current and included', async () => {
  await store.enable(entry());
  files.writes.length = 0;

  await store.enable(entry());

  expect(files.writes).toStrictEqual([]);
  expect(managedConfig()).toBe(`${renderHostBlock(entry())}\n`);
  expect(userConfig()).toBe(`${INCLUDE}\n`);
});

test('updates an entry in place rather than adding a second one', async () => {
  files.files.set(
    PATHS.managedConfig,
    `${renderHostBlock(entry()).replace(/^Host .*$/m, 'Host openshell-my-sandbox.default.kaiden-local')}\n`,
  );

  await store.enable(entry());

  expect(managedConfig()).toBe(`${renderHostBlock(entry())}\n`);
  expect(managedConfig()?.split('--gateway-name').length).toBe(2);
});

test('refuses to write an entry whose names cannot be represented', async () => {
  await expect(store.enable(entry({ sandbox: 'my sandbox' }))).rejects.toThrow(/invalid sandbox name/);

  expect(managedConfig()).toBeUndefined();
  expect(userConfig()).toBeUndefined();
});

test('removes the entry of a sandbox and keeps the Include line', async () => {
  await store.enable(entry());
  await store.enable(entry({ sandbox: 'other-sandbox' }));

  await expect(store.disable(identity())).resolves.toBe(1);

  expect(managedConfig()).toBe(`${renderHostBlock(entry({ sandbox: 'other-sandbox' }))}\n`);
  expect(userConfig()).toBe(`${INCLUDE}\n`);
});

test('removes every entry of a deleted gateway and keeps the other gateways', async () => {
  await store.enable(entry());
  await store.enable(entry({ sandbox: 'second-sandbox' }));
  await store.enable(entry({ gateway: OTHER_GATEWAY }));

  await expect(store.removeGateway(GATEWAY)).resolves.toBe(2);

  expect(managedConfig()).toBe(`${renderHostBlock(entry({ gateway: OTHER_GATEWAY }))}\n`);
});

test('removes the entries of sandboxes that are gone from a gateway it read successfully', async () => {
  await store.enable(entry());
  await store.enable(entry({ sandbox: 'second-sandbox' }));
  await store.enable(entry({ gateway: OTHER_GATEWAY }));

  await expect(store.retainGatewaySandboxes(GATEWAY, ['my-sandbox'])).resolves.toBe(1);

  expect(managedConfig()).toBe(
    `${renderHostBlock(entry())}\n\n${renderHostBlock(entry({ gateway: OTHER_GATEWAY }))}\n`,
  );
});

test('removes the entry of a deleted sandbox on its gateway, whatever workspace it names', async () => {
  await store.enable(entry());
  await store.enable(entry({ workspace: 'team' }));
  await store.enable(entry({ sandbox: 'other-sandbox' }));

  await expect(store.removeSandbox(GATEWAY, SANDBOX)).resolves.toBe(2);

  expect(managedConfig()).toBe(`${renderHostBlock(entry({ sandbox: 'other-sandbox' }))}\n`);
});

test('reports the gateways the managed file holds entries for', async () => {
  await store.enable(entry());
  await store.enable(entry({ gateway: OTHER_GATEWAY }));

  await expect(store.gatewayNames()).resolves.toStrictEqual([GATEWAY, OTHER_GATEWAY]);
});

test('reports an unreadable managed file rather than no gateway', async () => {
  await store.enable(entry());
  files.failingPath = PATHS.managedConfig;

  await expect(store.gatewayNames()).rejects.toThrow(/permission denied/);
});

test('adopts an entry written by an earlier build instead of duplicating it', async () => {
  const legacy = renderHostBlock(entry()).replace(/^Host .*$/m, 'Host openshell-my-sandbox.default.kaiden-local');
  files.files.set(PATHS.managedConfig, `${legacy}\n`);

  await expect(store.adopt()).resolves.toBe(1);

  expect(managedConfig()).toBe(`${renderHostBlock(entry())}\n`);
});

test('adopts nothing when the managed file is already current', async () => {
  await store.enable(entry());
  files.writes.length = 0;

  await expect(store.adopt()).resolves.toBe(0);

  expect(files.writes).toStrictEqual([]);
});

test('adopts the entries of the managed file without touching unrelated blocks', async () => {
  const legacy = renderHostBlock(entry()).replace(/^Host .*$/m, 'Host openshell-my-sandbox.default.kaiden-local');
  files.files.set(PATHS.managedConfig, `Host by-hand\n    User bob\n\n${legacy}\n`);

  await expect(store.adopt()).resolves.toBe(1);

  expect(managedConfig()).toBe(`Host by-hand\n    User bob\n\n${renderHostBlock(entry())}\n`);
});

test('adopts nothing when there is no managed file', async () => {
  await expect(store.adopt()).resolves.toBe(0);

  expect(managedConfig()).toBeUndefined();
});

test('rewrites the entries that point at a previous executable', async () => {
  await store.enable(entry());
  await store.enable(entry({ sandbox: 'other-sandbox', executable: '/usr/local/bin/openshell' }));

  await expect(store.rewriteExecutable('/Applications/Kaiden.app/openshell')).resolves.toBe(2);

  expect(managedConfig()).toBe(
    `${renderHostBlock(entry({ executable: '/Applications/Kaiden.app/openshell' }))}\n\n${renderHostBlock(
      entry({ sandbox: 'other-sandbox', executable: '/Applications/Kaiden.app/openshell' }),
    )}\n`,
  );
});

test('finds the alias when the managed file has the entry and the user configuration includes it', async () => {
  await store.enable(entry());

  await expect(store.findAlias(identity())).resolves.toBe('openshell-my-sandbox+kaiden-local.default');
});

test('reports an entry that is not in effect as an error, never as not enabled', async () => {
  await store.enable(entry());
  files.files.set(PATHS.userConfig, 'Host existing\n    User bob\n');

  await expect(store.findAlias(identity())).rejects.toThrow(/not in effect.*does not include/);
});

test('finds no alias when the managed file or the user configuration does not exist', async () => {
  await expect(store.findAlias(identity())).resolves.toBeUndefined();

  files.files.set(PATHS.userConfig, `${INCLUDE}\n`);

  await expect(store.findAlias(identity())).resolves.toBeUndefined();
});

test('reports a configuration it cannot read instead of pretending the sandbox is not enabled', async () => {
  await store.enable(entry());
  files.failingPath = PATHS.managedConfig;

  await expect(store.findAlias(identity())).rejects.toThrow(/permission denied/);
});

test('serialises concurrent registrations so both entries are kept', async () => {
  await Promise.all([store.enable(entry()), store.enable(entry({ sandbox: 'other-sandbox' }))]);

  expect(managedConfig()).toBe(
    `${renderHostBlock(entry())}\n\n${renderHostBlock(entry({ sandbox: 'other-sandbox' }))}\n`,
  );
  expect(userConfig()).toBe(`${INCLUDE}\n`);
});

test('keeps serving the queue after a failed operation', async () => {
  await expect(store.enable(entry({ gateway: 'bad*' }))).rejects.toThrow(/invalid gateway name/);

  await expect(store.enable(entry())).resolves.toBeUndefined();
  expect(managedConfig()).toBe(`${renderHostBlock(entry())}\n`);
});
