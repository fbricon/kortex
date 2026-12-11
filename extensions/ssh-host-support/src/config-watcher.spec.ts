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

import { basename, dirname } from 'node:path';

import type { Disposable } from '@openkaiden/api';
import { beforeEach, expect, test, vi } from 'vitest';

import type { ConfigFileSystem } from './config-file-system';
import type { WatchDirectoryListener } from './config-watcher';
import { ConfigWatcher } from './config-watcher';
import type { HostEntry } from './host-block';
import { WORKSPACE } from './host-block';
import { type SshConfigPaths, SshConfigStore } from './ssh-config-store';

const GATEWAY = 'kaiden-local';
const SANDBOX = 'my-sandbox';
const EXECUTABLE = '/opt/kaiden/openshell';
const PATHS: SshConfigPaths = {
  userConfig: '/home/user/.ssh/config',
  managedConfig: '/home/user/.local/share/kaiden/ssh-host-support/ssh_config',
};
const DEBOUNCE_MS = 25;
const ENTRY: HostEntry = { gateway: GATEWAY, workspace: WORKSPACE, sandbox: SANDBOX, executable: EXECUTABLE };
const MANAGED_DIRECTORY = dirname(PATHS.managedConfig);
const USER_DIRECTORY = dirname(PATHS.userConfig);
const MANAGED_FILE = basename(PATHS.managedConfig);
const USER_FILE = basename(PATHS.userConfig);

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

/** Keeps the listeners of each directory and removes them when the watch is disposed. */
class TestDirectoryWatches {
  readonly #listeners = new Map<string, WatchDirectoryListener[]>();
  readonly closed: string[] = [];

  readonly watch = (directory: string, listener: WatchDirectoryListener): Disposable => {
    this.#listeners.set(directory, [...(this.#listeners.get(directory) ?? []), listener]);
    return {
      dispose: (): void => {
        const remaining = (this.#listeners.get(directory) ?? []).filter(candidate => candidate !== listener);
        this.#listeners.set(directory, remaining);
        this.closed.push(directory);
      },
    };
  };

  emit(directory: string, filename?: string): void {
    for (const listener of [...(this.#listeners.get(directory) ?? [])]) {
      listener(filename);
    }
  }
}

let files: InMemoryConfigFileSystem;
let store: SshConfigStore;
let watches: TestDirectoryWatches;
let watcher: ConfigWatcher;

function startWatcher(): ConfigWatcher {
  const started = new ConfigWatcher({
    paths: PATHS,
    ownWrites: store,
    read: async (path: string): Promise<string | undefined> => files.files.get(path),
    watchDirectory: watches.watch,
    debounceMs: DEBOUNCE_MS,
  });
  return started;
}

async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
}

beforeEach(async (): Promise<void> => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  files = new InMemoryConfigFileSystem();
  store = new SshConfigStore(PATHS, files);
  watches = new TestDirectoryWatches();
  watcher = startWatcher();
  await watcher.start();
});

test('reports an edit to the managed file made outside Kaiden', async () => {
  const reported = vi.fn();
  watcher.onDidChange(reported);

  files.files.set(PATHS.managedConfig, 'Host edited-by-hand\n');
  watches.emit(MANAGED_DIRECTORY, MANAGED_FILE);
  await flush();

  expect(reported).toHaveBeenCalledTimes(1);
});

test('reports a removed Include by watching the user configuration', async () => {
  const reported = vi.fn();
  watcher.onDidChange(reported);

  files.files.set(PATHS.userConfig, 'Host other-host\n');
  watches.emit(USER_DIRECTORY, USER_FILE);
  await flush();

  expect(reported).toHaveBeenCalledTimes(1);
});

test('does not report the writes the extension store just made', async () => {
  const reported = vi.fn();
  watcher.onDidChange(reported);

  await store.enable(ENTRY);
  watches.emit(MANAGED_DIRECTORY, MANAGED_FILE);
  watches.emit(USER_DIRECTORY, USER_FILE);
  await flush();

  expect(reported).not.toHaveBeenCalled();
});

test('collapses a burst of filesystem events into one report', async () => {
  const reported = vi.fn();
  watcher.onDidChange(reported);

  files.files.set(PATHS.managedConfig, 'Host edited-by-hand\n');
  watches.emit(MANAGED_DIRECTORY, MANAGED_FILE);
  watches.emit(MANAGED_DIRECTORY, MANAGED_FILE);
  watches.emit(MANAGED_DIRECTORY, MANAGED_FILE);
  await flush();

  expect(reported).toHaveBeenCalledTimes(1);
});

test('ignores events about files it does not watch', async () => {
  const reported = vi.fn();
  watcher.onDidChange(reported);

  files.files.set(PATHS.managedConfig, 'Host edited-by-hand\n');
  watches.emit(MANAGED_DIRECTORY, 'another-file');
  await flush();

  expect(reported).not.toHaveBeenCalled();
});

test('stops watching the files once disposed', async () => {
  const reported = vi.fn();
  watcher.onDidChange(reported);

  watcher.dispose();
  files.files.set(PATHS.managedConfig, 'Host edited-by-hand\n');
  watches.emit(MANAGED_DIRECTORY, MANAGED_FILE);
  await flush();

  expect(reported).not.toHaveBeenCalled();
  expect(watches.closed).toStrictEqual([MANAGED_DIRECTORY, USER_DIRECTORY]);
});
