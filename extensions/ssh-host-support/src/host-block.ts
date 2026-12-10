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

/**
 * Upstream CLI's own default gateway name. Sandboxes on that gateway keep the
 * alias the CLI itself would produce.
 */
const UPSTREAM_DEFAULT_GATEWAY = 'openshell';

/**
 * Kaiden's only workspace. Core's constant cannot be imported here, so the
 * value is hardcoded until Kaiden supports another workspace.
 */
export const WORKSPACE = 'default';

/**
 * Sandbox, gateway and workspace names are interpolated into a `Host` line, a
 * `ProxyCommand` and the alias, so they must not contain whitespace, shell
 * metacharacters, `*`, `?`, `!` or the `+` alias separator.
 */
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** What identifies a managed entry: nothing else may collide. */
export interface HostIdentity {
  /** Gateway name, as accepted by `--gateway-name`. */
  readonly gateway: string;
  /** OpenShell workspace, as accepted by `--workspace`. */
  readonly workspace: string;
  /** Sandbox name, as accepted by `--name`. */
  readonly sandbox: string;
}

/** A managed entry: the sandbox it points at and the CLI that reaches it. */
export interface HostEntry extends HostIdentity {
  /** Executable written in the `ProxyCommand`, already quoted for the platform. */
  readonly executable: string;
}

/**
 * Alias of a sandbox: `openshell-<sandbox>.<workspace>` on the upstream default
 * gateway, `openshell-<sandbox>+<gateway>.<workspace>` on every other gateway.
 *
 * `+` cannot appear in a name, so it is the one unambiguous separator and both
 * names stay verbatim. The last segment is the workspace, `default` today. The
 * result is deterministic, so re-registering a sandbox always yields the same
 * alias.
 */
export function hostAlias({ sandbox, gateway, workspace }: HostIdentity): string {
  assertValidName(sandbox, 'sandbox');
  assertValidName(gateway, 'gateway');
  assertValidName(workspace, 'workspace');
  const gatewaySuffix = gateway === UPSTREAM_DEFAULT_GATEWAY ? '' : `+${gateway}`;
  return `openshell-${sandbox}${gatewaySuffix}.${workspace}`;
}

/**
 * Renders the host block. The directive set and the `ProxyCommand` arguments
 * mirror what `openshell sandbox ssh-config` emits; only the alias and the
 * executable are Kaiden's. The block carries no token or secret: the CLI it
 * invokes mints a fresh session.
 */
export function renderHostBlock(entry: HostEntry): string {
  return [
    `Host ${hostAlias(entry)}`,
    '    User sandbox',
    '    StrictHostKeyChecking no',
    '    UserKnownHostsFile /dev/null',
    '    GlobalKnownHostsFile /dev/null',
    '    LogLevel ERROR',
    '    ServerAliveInterval 15',
    '    ServerAliveCountMax 3',
    `    ProxyCommand ${entry.executable} ssh-proxy --gateway-name ${entry.gateway} --name ${entry.sandbox} --workspace ${entry.workspace}`,
  ].join('\n');
}

/** Throws when `name` cannot be interpolated into an alias or a `ProxyCommand`. */
export function assertValidName(name: string, kind: string): void {
  if (!NAME_PATTERN.test(name)) {
    throw new Error(`invalid ${kind} name "${name}": expected ${NAME_PATTERN.source}`);
  }
}
