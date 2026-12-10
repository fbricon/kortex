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

import type { SshHostEngine } from './engine';

/**
 * The one place where the SSH host engine is exposed to Kaiden core.
 *
 * `@openkaiden/api` has no `remoteAccess` namespace yet, so nothing is
 * registered and this extension only keeps the SSH configuration it owns
 * consistent. The engine already answers with the contract's operations, so
 * wiring it later is a single change here:
 *
 * ```ts
 * return [remoteAccess.registerConnection(connectionOf(engine))];
 * ```
 *
 * Nothing else in the extension knows about core, and removing this line
 * removes remote access entirely (R1, R9).
 */
export function registerRemoteAccess(_engine: SshHostEngine): Disposable[] {
  return [];
}
