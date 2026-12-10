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

/**
 * Pseudo-terminals an ADE allocates inside the sandbox: `/dev/pts` holds the
 * terminal devices, so it has to be readable and writable there. Interactive
 * SSH needs no grant, because OpenShell allocates its session PTY outside the
 * sandbox; this one is for processes the ADE runs there.
 *
 * The grant is create-time only and cannot be revoked: Kaiden merges it into
 * the sandbox policy when the sandbox is created with remote access enabled.
 */
export const READ_WRITE_PATHS: readonly string[] = ['/dev/pts'];

/**
 * The one place where this extension is exposed to Kaiden core.
 *
 * `@openkaiden/api` has no `sandboxPolicy` namespace yet, so nothing is
 * registered. Wiring it later is a single change here:
 *
 * ```ts
 * return [
 *   sandboxPolicy.registerContributor({
 *     id: 'kaiden.ade-support',
 *     contribute: () => ({ filesystem: { readWrite: READ_WRITE_PATHS } }),
 *   }),
 * ];
 * ```
 *
 * Nothing else in the extension knows about core, and removing this line
 * removes the grant entirely (R17).
 */
export function registerSandboxPolicy(): Disposable[] {
  return [];
}
