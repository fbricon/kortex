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

import type { CliToolInfo, Disposable } from '@openkaiden/api';
import { cli, openshell, remoteAccess, window } from '@openkaiden/api';

import type { ConfigChangeWatcher } from './config-watcher';
import { ConfigWatcher } from './config-watcher';
import { type ProxyExecutableResolver, SshHostConnection } from './connection';
import type { FailureReporter } from './failure';
import { describeError } from './failure';
import { type SshHostEvents, SshHostLifecycle } from './lifecycle';
import type { ProxyExecutableSource } from './proxy-executable';
import type { SshConfigStore } from './ssh-config-store';

/**
 * Id of the OpenShell CLI tool Kaiden publishes, which writes every entry.
 * Kaiden names a CLI tool `<extension id>.<tool name>`, and the OpenShell extension is `kaiden.openshell`.
 */
export const OPEN_SHELL_CLI_ID = 'kaiden.openshell.openshell';

/**
 * The OpenShell CLI as Kaiden resolves it, or `undefined` when there is none.
 *
 * A CLI found on `PATH` stays a bare `openshell` in the entry, so it keeps
 * following the user's `PATH`; every other source is frozen as an absolute
 * path (R9).
 */
export function openshellExecutable(): ProxyExecutableSource | undefined {
  const tool: CliToolInfo | undefined = cli.getCliTool(OPEN_SHELL_CLI_ID);
  if (tool?.path === undefined) {
    return undefined;
  }
  return { path: tool.path, fromPath: tool.foundOnPath === true };
}

/** Kaiden's sandbox, gateway and CLI operations, as the lifecycle consumes them. */
export function openshellEvents(): SshHostEvents {
  return {
    gateways: () => openshell.getGatewayNames(),
    onDidChangeGateways: openshell.onDidChangeGateways,
    onDidUpdateSandboxes: openshell.onDidUpdateSandboxes,
    onDidDeleteSandbox: openshell.onDidDeleteSandbox,
    onDidChangeCli: cli.onDidChange,
  };
}

/** Shows a report as an error notification without ever rejecting. */
export const notifyFailure: FailureReporter = async message => {
  try {
    await window.showErrorMessage(message);
  } catch (err: unknown) {
    console.warn(`[ssh-host-support] failed to report: ${message}`, err);
  }
};

/** What the extension lets the caller override, for tests and for reuse. */
export interface RemoteAccessOptions {
  /** Store holding the managed configuration the connection writes. */
  readonly store: SshConfigStore;
  /** Resolves the executable of each entry. Defaults to `openshellExecutable`. */
  readonly resolveCli?: ProxyExecutableResolver;
  /** Reports a failure to the user. Defaults to `notifyFailure`. */
  readonly reportFailure?: FailureReporter;
  /** Sandbox, gateway and CLI events. Defaults to `openshellEvents`. */
  readonly events?: SshHostEvents;
  /** Watches the managed configuration for external edits. Defaults to a filesystem watcher. */
  readonly watcher?: ConfigChangeWatcher;
}

/**
 * The one place where the SSH host engine is exposed to Kaiden core.
 *
 * It registers the connection Kaiden's details operate and starts the lifecycle
 * that keeps the managed entries in sync, then returns what core disposes on
 * deactivation. A failed registration is reported and does not abort the
 * lifecycle: the entries this build already owns still need to be adopted and
 * cleaned up (R10, R16).
 */
export async function registerRemoteAccess(options: RemoteAccessOptions): Promise<Disposable[]> {
  const resolveCli = options.resolveCli ?? openshellExecutable;
  const reportFailure = options.reportFailure ?? notifyFailure;

  const events = options.events ?? openshellEvents();
  const watcher = options.watcher ?? new ConfigWatcher({ paths: options.store.paths, ownWrites: options.store });
  const connection = new SshHostConnection(options.store, resolveCli, reportFailure, {
    cli: events.onDidChangeCli,
    config: watcher.onDidChange,
  });
  const lifecycle = new SshHostLifecycle(options.store, resolveCli, reportFailure, events);

  const disposables: Disposable[] = [lifecycle];
  try {
    disposables.push(remoteAccess.registerConnection(connection));
  } catch (err: unknown) {
    await reportFailure(
      `[ssh-host-support] failed to register the remote access connection "${connection.id}": ${describeError(err)}`,
    );
  }
  // The watcher reports external edits and the connection forwards them; both
  // are disposed with the lifecycle when the extension deactivates.
  disposables.push(watcher, connection);

  await watcher.start();
  await lifecycle.start();
  return disposables;
}
