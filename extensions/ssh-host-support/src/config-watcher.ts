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

import { watch } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';

import type { Disposable, Event } from '@openkaiden/api';
import { EventEmitter } from '@openkaiden/api';

import type { SshConfigPaths } from './ssh-config-store';

/** Writes the extension itself made, so a watcher does not report them as external changes. */
export interface OwnWrites {
  /** Observes the writes that replace a file, with the contents written. */
  onDidWrite(listener: (path: string, contents: string) => void): Disposable;
}

/** Receives the name of the entry a directory watch reported, when the platform provides it. */
export type WatchDirectoryListener = (filename: string | undefined) => void;

/** Arms a watch on one directory, returning what removes it. */
export type WatchDirectory = (directory: string, listener: WatchDirectoryListener) => Disposable;

/** Reads a file, resolving `undefined` when it does not exist. */
export type ReadFileContents = (path: string) => Promise<string | undefined>;

/** What a configuration watcher needs, all injectable so tests never touch the real filesystem. */
export interface ConfigWatcherOptions {
  /** The files whose external edits are reported. */
  readonly paths: SshConfigPaths;
  /** Writes made by the extension's store. Defaults to no write source. */
  readonly ownWrites?: OwnWrites;
  /** Reads a file. Defaults to `node:fs/promises`. */
  readonly read?: ReadFileContents;
  /** Watches a directory. Defaults to `node:fs`. */
  readonly watchDirectory?: WatchDirectory;
  /** Delay collapsing a burst of filesystem events into one check. Defaults to 100 ms. */
  readonly debounceMs?: number;
}

/** A file that cannot be read is a change too: the details report it as an error (R14). */
const UNREADABLE = Symbol('unreadable');
type Snapshot = string | undefined | typeof UNREADABLE;

const DEFAULT_DEBOUNCE_MS = 100;

/** Reports external edits to the managed SSH configuration. */
export interface ConfigChangeWatcher extends Disposable {
  /** Fires when either watched file changed outside the extension. */
  readonly onDidChange: Event<void>;
  /** Reads the current contents and arms the watches. Idempotent. */
  start(): Promise<void>;
}

/**
 * Reports edits to the managed SSH configuration that the extension did not
 * make, so core re-reads the details even when no operation ran (1.1, AC7).
 *
 * It watches the containing directory of the managed file and of the user
 * configuration, because either an edit to the managed file, deleting it, or
 * removing the `Include` line must refresh the details. Events are collapsed,
 * and the extension's own writes are ignored by comparing the contents read
 * with the contents the store just wrote, so a write cannot refresh in a loop.
 */
export class ConfigWatcher implements ConfigChangeWatcher {
  readonly #emitter = new EventEmitter<void>();
  readonly #watched = new Map<string, Disposable>();
  readonly #snapshots = new Map<string, Snapshot>();
  #writes: Disposable | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #pending: Promise<void> = Promise.resolve();
  #started = false;
  #disposed = false;

  constructor(private readonly options: ConfigWatcherOptions) {}

  /** Fires when either watched file changed outside the extension. */
  get onDidChange(): Event<void> {
    return this.#emitter.event;
  }

  /** Reads the current contents and arms the directory watches. Idempotent. */
  async start(): Promise<void> {
    if (this.#started || this.#disposed) {
      return;
    }
    this.#started = true;
    this.#writes = this.options.ownWrites?.onDidWrite((path, contents) => this.#recordWrite(path, contents));
    // Arm the watches before reading, so an edit between the two is not missed.
    for (const path of this.#paths()) {
      this.#ensureWatched(dirname(path));
    }
    for (const path of this.#paths()) {
      await this.#snapshot(path);
    }
  }

  /** Records contents the store just wrote, so the event it triggers is not reported. */
  #recordWrite(path: string, contents: string): void {
    if (this.#disposed) {
      return;
    }
    this.#snapshots.set(path, contents);
    // The write may have created a directory that did not exist when watching started.
    this.#ensureWatched(dirname(path));
  }

  dispose(): void {
    this.#disposed = true;
    if (this.#timer !== undefined) {
      clearTimeout(this.#timer);
      this.#timer = undefined;
    }
    this.#writes?.dispose();
    this.#writes = undefined;
    for (const watcher of this.#watched.values()) {
      watcher.dispose();
    }
    this.#watched.clear();
    this.#emitter.dispose();
  }

  #paths(): ReadonlyArray<string> {
    return [this.options.paths.managedConfig, this.options.paths.userConfig];
  }

  #ensureWatched(directory: string): void {
    if (this.#watched.has(directory)) {
      return;
    }
    const watcher = this.#watch(directory);
    if (watcher) {
      this.#watched.set(directory, watcher);
    }
  }

  #watch(directory: string): Disposable | undefined {
    const watchDirectory = this.options.watchDirectory ?? watchDirectoryWithNode;
    try {
      return watchDirectory(directory, filename => this.#onDirectoryEvent(directory, filename));
    } catch (err: unknown) {
      // A directory that does not exist yet is watched again after the first write that creates it.
      console.debug(`[ssh-host-support] cannot watch "${directory}" for external changes:`, err);
      return undefined;
    }
  }

  #onDirectoryEvent(directory: string, filename: string | undefined): void {
    if (this.#disposed) {
      return;
    }
    // Some platforms report no name: check the contents, which filters unrelated events out.
    if (filename !== undefined && !this.#watchesFile(directory, filename)) {
      return;
    }
    this.#schedule();
  }

  #watchesFile(directory: string, filename: string): boolean {
    return this.#paths().some(path => dirname(path) === directory && basename(path) === filename);
  }

  #schedule(): void {
    if (this.#timer !== undefined) {
      return;
    }
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#flush();
    }, this.options.debounceMs ?? DEFAULT_DEBOUNCE_MS);
  }

  #flush(): void {
    // Serialise checks after the previous one, so a slow read cannot overlap the next.
    this.#pending = this.#pending
      .then(() => this.#check())
      .catch((err: unknown) => {
        console.warn('[ssh-host-support] failed to check the SSH configuration for external changes:', err);
      });
  }

  /** Reports one event when a watched file no longer has the contents last seen. */
  async #check(): Promise<void> {
    const changed: Array<{ path: string; snapshot: Snapshot }> = [];
    for (const path of this.#paths()) {
      const snapshot = await this.#read(path);
      if (!sameSnapshot(this.#snapshots.get(path), snapshot)) {
        changed.push({ path, snapshot });
      }
    }
    if (this.#disposed || changed.length === 0) {
      return;
    }
    for (const { path, snapshot } of changed) {
      this.#snapshots.set(path, snapshot);
    }
    this.#emitter.fire();
  }

  async #snapshot(path: string): Promise<void> {
    this.#snapshots.set(path, await this.#read(path));
  }

  async #read(path: string): Promise<Snapshot> {
    const read = this.options.read ?? readFileContents;
    try {
      return await read(path);
    } catch {
      return UNREADABLE;
    }
  }
}

function sameSnapshot(before: Snapshot, after: Snapshot): boolean {
  return before === after;
}

async function readFileContents(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf-8');
  } catch (err: unknown) {
    if (isMissingFileError(err)) {
      return undefined;
    }
    throw err;
  }
}

function watchDirectoryWithNode(directory: string, listener: WatchDirectoryListener): Disposable {
  const watcher = watch(directory, { persistent: false }, (_event, filename) => {
    listener(typeof filename === 'string' ? filename : undefined);
  });
  watcher.on('error', err => {
    console.warn(`[ssh-host-support] the watch on "${directory}" failed:`, err);
  });
  return {
    dispose: (): void => {
      watcher.close();
    },
  };
}

function isMissingFileError(err: unknown): boolean {
  return err instanceof Error && 'code' in err && err.code === 'ENOENT';
}
