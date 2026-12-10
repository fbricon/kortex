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
import { type SandboxRemoteAccessContext, SshHostEngine } from './engine';
import { renderHostBlock, WORKSPACE } from './host-block';
import { type SshConfigPaths, SshConfigStore } from './ssh-config-store';

const GATEWAY = 'kaiden-local';
const SANDBOX = 'my-sandbox';
const EXECUTABLE = '/opt/kaiden/openshell';
const PATHS: SshConfigPaths = {
  userConfig: '/home/user/.ssh/config',
  managedConfig: '/home/user/.local/share/kaiden/ssh-host-support/ssh_config',
};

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

const CONTEXT: SandboxRemoteAccessContext = { gatewayId: GATEWAY, workspaceScope: WORKSPACE, sandboxName: SANDBOX };

let files: InMemoryConfigFileSystem;
let store: SshConfigStore;

beforeEach(() => {
  files = new InMemoryConfigFileSystem();
  store = new SshConfigStore(PATHS, files);
});

test('is available only when Kaiden resolves an OpenShell CLI', () => {
  expect(new SshHostEngine(store, undefined).available()).toBe(false);
  expect(new SshHostEngine(store, 'openshell').available()).toBe(true);
});

test('refuses to enable remote access without a CLI, naming the sandbox', async () => {
  const engine = new SshHostEngine(store, undefined);

  await expect(engine.enable(CONTEXT)).rejects.toThrow(new RegExp(`sandbox "${SANDBOX}".*no OpenShell CLI`));
  expect(files.files.size).toBe(0);
});

test('reports a sandbox that is not enabled', async () => {
  const engine = new SshHostEngine(store, EXECUTABLE);

  await expect(engine.getState(CONTEXT)).resolves.toStrictEqual({ enabled: false });
});

test('writes the entry and reports the alias it is reachable under', async () => {
  const engine = new SshHostEngine(store, EXECUTABLE);

  await engine.enable(CONTEXT);

  await expect(engine.getState(CONTEXT)).resolves.toStrictEqual({
    enabled: true,
    connectionString: 'ssh openshell-my-sandbox+kaiden-local.default',
  });
  expect(files.files.get(PATHS.managedConfig)).toBe(
    `${renderHostBlock({ gateway: GATEWAY, workspace: WORKSPACE, sandbox: SANDBOX, executable: EXECUTABLE })}\n`,
  );
});

test('repairs the entry when enabled again', async () => {
  const engine = new SshHostEngine(store, EXECUTABLE);
  await engine.enable(CONTEXT);
  files.files.set(PATHS.managedConfig, 'Host by-hand\n    User bob\n');

  await engine.enable(CONTEXT);

  await expect(engine.getState(CONTEXT)).resolves.toMatchObject({ enabled: true });
  expect(files.files.get(PATHS.managedConfig)?.split('--gateway-name').length).toBe(2);
});

test('disables remote access for the sandbox', async () => {
  const engine = new SshHostEngine(store, EXECUTABLE);
  await engine.enable(CONTEXT);

  await engine.disable(CONTEXT);

  await expect(engine.getState(CONTEXT)).resolves.toStrictEqual({ enabled: false });
});

test('reports a configuration it cannot read as an error, never as not enabled', async () => {
  const engine = new SshHostEngine(store, EXECUTABLE);
  await engine.enable(CONTEXT);
  files.failingPath = PATHS.managedConfig;

  await expect(engine.getState(CONTEXT)).rejects.toThrow(/permission denied/);
});

test('reports an entry that is not in effect as an error, never as not enabled', async () => {
  const engine = new SshHostEngine(store, EXECUTABLE);
  await engine.enable(CONTEXT);
  files.files.set(PATHS.userConfig, 'Host other-host\n    User bob\n');

  await expect(engine.getState(CONTEXT)).rejects.toThrow(/not in effect/);
});

test('adopts the entries written by earlier builds', async () => {
  files.files.set(
    PATHS.managedConfig,
    `${renderHostBlock({ gateway: GATEWAY, workspace: WORKSPACE, sandbox: SANDBOX, executable: EXECUTABLE }).replace(
      /^Host .*$/m,
      'Host openshell-my-sandbox.default.kaiden-local',
    )}\n`,
  );
  const engine = new SshHostEngine(store, EXECUTABLE);

  await expect(engine.adopt()).resolves.toBe(1);
  await expect(engine.adopt()).resolves.toBe(0);
});

test('cleans up by gateway and by sandbox', async () => {
  const engine = new SshHostEngine(store, EXECUTABLE);
  await engine.enable(CONTEXT);
  await engine.enable({ ...CONTEXT, sandboxName: 'other-sandbox' });

  await expect(engine.retainGatewaySandboxes(GATEWAY, ['my-sandbox'])).resolves.toBe(1);
  await expect(engine.removeGateway(GATEWAY)).resolves.toBe(1);

  await expect(engine.getState(CONTEXT)).resolves.toStrictEqual({ enabled: false });
});

test('rewrites every entry when Kaiden starts resolving another CLI', async () => {
  const engine = new SshHostEngine(store, EXECUTABLE);
  await engine.enable(CONTEXT);

  await expect(engine.rewriteExecutable('openshell')).resolves.toBe(1);

  expect(files.files.get(PATHS.managedConfig)).toContain('ProxyCommand openshell ssh-proxy');
});
