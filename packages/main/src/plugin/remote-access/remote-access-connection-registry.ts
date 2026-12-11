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

import type { RemoteAccessConnection } from '@openkaiden/api';
import { inject, injectable } from 'inversify';

import { IPCHandle } from '/@/plugin/api.js';
import { ApiSenderType } from '/@api/api-sender/api-sender-type.js';
import type { SandboxRemoteAccessContext, SandboxRemoteAccessState } from '/@api/remote-access-info.js';

import { Disposable } from '../types/disposable.js';

interface RegisteredConnection {
  readonly extensionId: string;
  readonly connection: RemoteAccessConnection;
}

/**
 * Holds the single remote access connection provided by an extension and exposes the
 * operations used by the sandbox details over IPC.
 */
@injectable()
export class RemoteAccessConnectionRegistry {
  private registered: RegisteredConnection | undefined;

  constructor(
    @inject(ApiSenderType) private readonly apiSender: ApiSenderType,
    @inject(IPCHandle) private readonly ipcHandle: IPCHandle,
  ) {}

  init(): void {
    this.ipcHandle('remote-access:isAvailable', async (): Promise<boolean> => {
      return this.canConnect();
    });

    this.ipcHandle(
      'remote-access:getState',
      async (_listener: unknown, context: SandboxRemoteAccessContext): Promise<SandboxRemoteAccessState> => {
        return this.getState(context);
      },
    );

    this.ipcHandle(
      'remote-access:enable',
      async (_listener: unknown, context: SandboxRemoteAccessContext): Promise<void> => {
        await this.enable(context);
      },
    );

    this.ipcHandle(
      'remote-access:disable',
      async (_listener: unknown, context: SandboxRemoteAccessContext): Promise<void> => {
        await this.disable(context);
      },
    );
  }

  registerConnection(extensionId: string, connection: RemoteAccessConnection): Disposable {
    this.validateConnection(extensionId, connection);

    const registered = this.registered;
    if (registered) {
      if (registered.connection.id === connection.id) {
        throw new Error(
          `Remote access connection with id '${connection.id}' is already registered by extension '${registered.extensionId}'`,
        );
      }
      throw new Error(
        `Remote access connection from extension '${extensionId}' cannot be registered: connection '${registered.connection.id}' is already registered by extension '${registered.extensionId}'`,
      );
    }

    const registration: RegisteredConnection = { extensionId, connection };
    this.registered = registration;
    // A connection reports external changes (its CLI disappearing, its configuration edited); the
    // details must refresh even though no operation ran. A stale registration cannot fire this.
    const subscription = connection.onDidChange?.(() => {
      if (this.registered === registration) {
        this.fireUpdate();
      }
    });
    this.fireUpdate();

    return Disposable.create(() => {
      subscription?.dispose();
      if (this.registered !== registration) {
        return;
      }
      this.registered = undefined;
      this.fireUpdate();
    });
  }

  unregisterConnection(id: string): void {
    if (this.registered?.connection.id !== id) {
      return;
    }
    this.registered = undefined;
    this.fireUpdate();
  }

  listConnections(): ReadonlyArray<RemoteAccessConnection> {
    return this.registered ? [this.registered.connection] : [];
  }

  getConnection(): RemoteAccessConnection | undefined {
    return this.registered?.connection;
  }

  canConnect(): boolean {
    const registered = this.registered;
    if (!registered) {
      return false;
    }
    try {
      return registered.connection.available();
    } catch (err) {
      this.report(`Remote access connection '${registered.connection.id}' failed to report its availability`, err);
      return false;
    }
  }

  async getState(context: SandboxRemoteAccessContext): Promise<SandboxRemoteAccessState> {
    const registered = this.registered;
    if (!registered) {
      return { registered: false };
    }
    try {
      const state = await registered.connection.getState(context);
      return { registered: true, enabled: state.enabled, connectionString: state.connectionString };
    } catch (err) {
      return { registered: true, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async enable(context: SandboxRemoteAccessContext): Promise<void> {
    const registered = this.registered;
    if (!registered) {
      this.report(
        `Cannot enable remote access for sandbox '${context.sandboxName}' on gateway '${context.gatewayId}': no remote access connection is registered`,
      );
      return;
    }
    try {
      await registered.connection.enable(context);
    } catch (err) {
      this.report(
        `Remote access connection '${registered.connection.id}' failed to enable sandbox '${context.sandboxName}' on gateway '${context.gatewayId}'`,
        err,
      );
    } finally {
      this.fireUpdate();
    }
  }

  async disable(context: SandboxRemoteAccessContext): Promise<void> {
    const registered = this.registered;
    if (!registered) {
      this.report(
        `Cannot disable remote access for sandbox '${context.sandboxName}' on gateway '${context.gatewayId}': no remote access connection is registered`,
      );
      return;
    }
    try {
      await registered.connection.disable(context);
    } catch (err) {
      this.report(
        `Remote access connection '${registered.connection.id}' failed to disable sandbox '${context.sandboxName}' on gateway '${context.gatewayId}'`,
        err,
      );
    } finally {
      this.fireUpdate();
    }
  }

  protected report(message: string, error?: unknown): void {
    console.error(message, error);
  }

  private fireUpdate(): void {
    this.apiSender.send('remote-access-update');
  }

  private validateConnection(extensionId: string, connection: RemoteAccessConnection): void {
    if (!extensionId) {
      throw new Error(
        `Cannot register remote access connection '${connection.id}': the registering extension is not identified`,
      );
    }
    if (!connection.id) {
      throw new Error(
        `Cannot register remote access connection from extension '${extensionId}': the connection id is empty`,
      );
    }
    if (!connection.id.startsWith(`${extensionId}.`)) {
      throw new Error(
        `Cannot register remote access connection '${connection.id}' from extension '${extensionId}': the id is not prefixed with the extension id`,
      );
    }
    for (const member of ['available', 'getState', 'enable', 'disable'] as const) {
      if (typeof connection[member] !== 'function') {
        throw new Error(
          `Cannot register remote access connection '${connection.id}' from extension '${extensionId}': the required member '${member}' is missing`,
        );
      }
    }
  }
}
