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
import { renderHostBlock, WORKSPACE } from './host-block';
import { SshHostSupportExtension } from './ssh-host-support-extension';

const STORAGE = '/home/user/.local/share/kaiden/ssh-host-support';
const MANAGED_CONFIG = `${STORAGE}/ssh_config`;
const USER_CONFIG = '/home/user/.ssh/config';
const EXECUTABLE = '/opt/kaiden/openshell';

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
let subscriptions: { dispose(): void }[];

beforeEach(() => {
  files = new InMemoryConfigFileSystem();
  subscriptions = [];
});

function extension(): SshHostSupportExtension {
  return new SshHostSupportExtension({ storagePath: STORAGE, subscriptions }, files);
}

test('registers no remote access connection until the API namespace lands', async () => {
  await extension().init();

  expect(subscriptions).toStrictEqual([]);
});

test('writes nothing on activation when no entry exists', async () => {
  await extension().init();

  expect(files.files.size).toBe(0);
});

test('adopts the entries written by an earlier build and leaves the user configuration alone', async () => {
  const legacy = renderHostBlock({
    gateway: 'kaiden-local',
    workspace: WORKSPACE,
    sandbox: 'my-sandbox',
    executable: EXECUTABLE,
  }).replace(/^Host .*$/m, 'Host openshell-my-sandbox.default.kaiden-local');
  files.files.set(MANAGED_CONFIG, `Include "${USER_CONFIG}"\n\n${legacy}\n`);

  await extension().init();

  const adopted = renderHostBlock({
    gateway: 'kaiden-local',
    workspace: WORKSPACE,
    sandbox: 'my-sandbox',
    executable: EXECUTABLE,
  });
  expect(files.files.get(MANAGED_CONFIG)).toBe(`Include "${USER_CONFIG}"\n\n${adopted}\n`);
  expect(files.files.has(USER_CONFIG)).toBe(false);
});

test('stays activated, and keeps the entries, when the managed configuration cannot be read', async () => {
  files.failingPath = MANAGED_CONFIG;

  await expect(extension().init()).resolves.toBeUndefined();

  expect(subscriptions).toStrictEqual([]);
});
