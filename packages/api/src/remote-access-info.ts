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

/** Identifies one sandbox on one OpenShell gateway. */
export interface SandboxRemoteAccessContext {
  /** Gateway name, as accepted by `--gateway-name`. */
  readonly gatewayId: string;
  /** OpenShell workspace scope, as accepted by `--workspace`. */
  readonly workspaceScope: string;
  /** Sandbox name, as accepted by `--name`. */
  readonly sandboxName: string;
}

/**
 * Result of `remote-access:getState`.
 * A connection rejection is reported as `error`, so the renderer never sees an IPC rejection.
 */
export type SandboxRemoteAccessState =
  | { readonly registered: false }
  | { readonly registered: true; readonly enabled: boolean; readonly connectionString?: string }
  | { readonly registered: true; readonly error: string };
