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
 * The extension itself: it owns the managed configuration and hands it to core.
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
    // R10, R16: registering the connection also adopts the entries written by
    // earlier builds, rewrites the outdated ones and reconciles them against
    // the gateways and sandboxes Kaiden knows. Activation never registers an
    // existing sandbox; with no gateway read, no entry is removed.
    this.options.subscriptions.push(...(await registerRemoteAccess({ store })));
  }
}
