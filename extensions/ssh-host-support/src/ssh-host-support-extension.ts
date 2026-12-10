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
import { SshHostEngine } from './engine';
import { NodeConfigFileSystem } from './node-config-file-system';
import { sshConfigPaths } from './paths';
import { registerRemoteAccess } from './registration';
import { SshConfigStore } from './ssh-config-store';

/** What the extension reads from Kaiden's activation context. */
export interface SshHostSupportExtensionOptions {
  /** Directory the extension may store state in; the managed configuration lives there. */
  readonly storagePath: string;
  /** Disposables Kaiden disposes when the extension deactivates. */
  readonly subscriptions: Disposable[];
}

/**
 * The extension itself: it owns the engine and hands it to core.
 *
 * Every core interaction goes through `registerRemoteAccess`, so this class
 * needs no knowledge of the API that exposes remote access.
 */
export class SshHostSupportExtension {
  constructor(
    private readonly options: SshHostSupportExtensionOptions,
    private readonly files: ConfigFileSystem = new NodeConfigFileSystem(),
  ) {}

  async init(): Promise<void> {
    const store = new SshConfigStore(sshConfigPaths(this.options.storagePath), this.files);
    // The OpenShell CLI is injected once Kaiden reports where it comes from:
    // until then entries keep the executable they were written with, and
    // registration is not offered.
    const engine = new SshHostEngine(store, undefined);
    this.options.subscriptions.push(...registerRemoteAccess(engine));

    // R10, R16: adopt entries written by earlier builds and rewrite the
    // outdated ones. Activation never registers an existing sandbox and never
    // removes an entry, because no gateway or sandbox list is trustworthy yet.
    try {
      const rewritten = await engine.adopt();
      if (rewritten > 0) {
        console.debug(`[ssh-host-support] adopted ${rewritten} SSH host entries in ${store.managedConfigPath}`);
      }
    } catch (err: unknown) {
      console.warn(`[ssh-host-support] failed to adopt the SSH configuration in ${store.managedConfigPath}:`, err);
    }
  }
}
