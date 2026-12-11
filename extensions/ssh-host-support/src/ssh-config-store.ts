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

import type { Disposable } from '@openkaiden/api';

import type { ConfigFileSystem } from './config-file-system';
import type { HostEntry, HostIdentity } from './host-block';
import { SshConfigDocument } from './ssh-config';

/** Files the engine owns, and the user configuration that includes them. */
export interface SshConfigPaths {
  /** Path of the user's `~/.ssh/config`, which only ever gains the `Include` line. */
  readonly userConfig: string;
  /** Path of the dedicated file holding every host block Kaiden writes. */
  readonly managedConfig: string;
}

/**
 * Keeps the managed SSH configuration in sync with the sandboxes Kaiden knows.
 *
 * Only the managed file holds entries; the user configuration is touched to put
 * one `Include` of that file at its top and for nothing else, and the line is
 * never removed, so `ssh` to unrelated hosts keeps working after an uninstall.
 *
 * Reads and writes are serialised, so a create, a details action and a cleanup
 * running at the same time cannot lose each other's changes.
 */
export class SshConfigStore {
  /** Tail of the queue serialising operations on the configuration files. */
  #pending: Promise<unknown> = Promise.resolve();
  /** Notified after every write the store makes, so a watcher can ignore the change it caused. */
  #onDidWrite: ((path: string, contents: string) => void) | undefined;

  constructor(
    readonly paths: SshConfigPaths,
    private readonly files: ConfigFileSystem,
  ) {}

  /** Path of the managed file, for users who want to inspect it. */
  get managedConfigPath(): string {
    return this.paths.managedConfig;
  }

  /**
   * Observes the writes the store makes, with the contents it wrote. A watcher
   * uses it to tell the extension's own writes from a user editing the files.
   */
  onDidWrite(listener: (path: string, contents: string) => void): Disposable {
    this.#onDidWrite = listener;
    return {
      dispose: (): void => {
        if (this.#onDidWrite === listener) {
          this.#onDidWrite = undefined;
        }
      },
    };
  }

  /**
   * Writes or repairs the block of `entry` and makes sure the user
   * configuration includes the managed file. Calling it again is a no-op.
   */
  async enable(entry: HostEntry): Promise<void> {
    await this.#serialize(async () => {
      await this.#update(this.paths.managedConfig, document => {
        document.upsert(entry);
      });
      await this.#update(this.paths.userConfig, document => {
        document.ensureInclude(this.paths.managedConfig);
      });
    });
  }

  /** Removes the block reaching `identity`. Returns the number removed. */
  async disable(identity: HostIdentity): Promise<number> {
    return this.#serialize(async () => {
      let removed = 0;
      await this.#update(this.paths.managedConfig, document => {
        removed = document.remove(identity);
      });
      return removed;
    });
  }

  /** Removes every block of a deleted gateway. Returns the number removed. */
  async removeGateway(gateway: string): Promise<number> {
    return this.#serialize(async () => {
      let removed = 0;
      await this.#update(this.paths.managedConfig, document => {
        removed = document.removeGateway(gateway);
      });
      return removed;
    });
  }

  /**
   * Removes the blocks of a deleted sandbox on `gateway`. Kaiden reports a
   * deleted sandbox without a workspace, so the name identifies the entry.
   * Returns the number removed.
   */
  async removeSandbox(gateway: string, sandbox: string): Promise<number> {
    return this.#serialize(async () => {
      let removed = 0;
      await this.#update(this.paths.managedConfig, document => {
        removed = document.removeSandbox(gateway, sandbox);
      });
      return removed;
    });
  }

  /** Gateways the managed file holds entries for. Throws when it cannot be read. */
  async gatewayNames(): Promise<ReadonlyArray<string>> {
    return this.#serialize(async () => (await this.#read(this.paths.managedConfig)).gatewayNames());
  }

  /**
   * Removes the blocks of `gateway` whose sandbox is no longer listed. Call it
   * only with a successfully read sandbox list: a failed read proves nothing.
   * Returns the number removed.
   */
  async retainGatewaySandboxes(gateway: string, sandboxNames: readonly string[]): Promise<number> {
    return this.#serialize(async () => {
      let removed = 0;
      await this.#update(this.paths.managedConfig, document => {
        removed = document.retainGatewaySandboxes(gateway, sandboxNames);
      });
      return removed;
    });
  }

  /**
   * Rewrites the blocks written by earlier builds under the current template
   * and alias, keeping the executable each block already uses. Returns the
   * number of rewritten blocks.
   */
  async adopt(): Promise<number> {
    return this.#serialize(async () => {
      let rewritten = 0;
      await this.#update(this.paths.managedConfig, document => {
        for (const entry of document.outdatedEntries()) {
          document.upsert(entry);
          rewritten++;
        }
      });
      return rewritten;
    });
  }

  /**
   * Rewrites every block to point at `executable`, used when Kaiden starts
   * resolving a different OpenShell CLI. Returns the number of rewritten blocks.
   */
  async rewriteExecutable(executable: string): Promise<number> {
    return this.#serialize(async () => {
      let rewritten = 0;
      await this.#update(this.paths.managedConfig, document => {
        const entries = new Map<string, HostEntry>();
        for (const block of document.blocks()) {
          const proxy = block.proxy;
          if (proxy && proxy.executable !== executable) {
            entries.set(`${proxy.identity.gateway}\u0000${proxy.identity.sandbox}`, { ...proxy.identity, executable });
          }
        }
        for (const entry of entries.values()) {
          document.upsert(entry);
          rewritten++;
        }
      });
      return rewritten;
    });
  }

  /**
   * Alias that reaches `identity`, or `undefined` when the managed file has no
   * block for it.
   *
   * Throws when a configuration cannot be read, and when the entry is not in
   * effect because the user configuration no longer includes the managed file:
   * the details show an error then, never "not enabled" (R14).
   */
  async findAlias(identity: HostIdentity): Promise<string | undefined> {
    return this.#serialize(async () => {
      const managed = await this.#read(this.paths.managedConfig);
      const alias = managed.alias(identity);
      if (alias === undefined) {
        return undefined;
      }
      if (!(await this.#read(this.paths.userConfig)).includes(this.paths.managedConfig)) {
        throw new Error(
          `the entry of sandbox "${identity.sandbox}" is not in effect: ${this.paths.userConfig} does not include ${this.paths.managedConfig}`,
        );
      }
      return alias;
    });
  }

  /**
   * Reads `path` and lets `mutate` edit it, writing it back only when the
   * contents changed. A missing file is an empty document.
   */
  async #update(path: string, mutate: (document: SshConfigDocument) => void): Promise<boolean> {
    const before = await this.files.read(path);
    const document = SshConfigDocument.parse(before ?? '');
    mutate(document);
    const after = document.toString();
    if (after === (before ?? '')) {
      return false;
    }
    await this.files.write(path, after);
    this.#onDidWrite?.(path, after);
    return true;
  }

  async #read(path: string): Promise<SshConfigDocument> {
    return SshConfigDocument.parse((await this.files.read(path)) ?? '');
  }

  /**
   * Runs `operation` once every previously queued operation settled. A failing
   * operation is reported to its caller but never blocks the queue.
   */
  async #serialize<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.#pending.then(operation);
    this.#pending = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}
