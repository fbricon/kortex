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

import { beforeEach, describe, expect, test, vi } from 'vitest';

import type { SandboxRemoteAccessState } from '/@api/remote-access-info';

import {
  buildSandboxRemoteAccessContext,
  getRemoteAccessAction,
  loadRemoteAccessView,
  SANDBOX_WORKSPACE_SCOPE,
  toRemoteAccessView,
} from './remote-access';

beforeEach(() => {
  vi.resetAllMocks();
});

describe('buildSandboxRemoteAccessContext', () => {
  test('sends the gateway, the sandbox name and the default workspace', () => {
    expect(buildSandboxRemoteAccessContext('kaiden-local', 'my-sandbox')).toStrictEqual({
      gatewayId: 'kaiden-local',
      workspaceScope: SANDBOX_WORKSPACE_SCOPE,
      sandboxName: 'my-sandbox',
    });
    expect(SANDBOX_WORKSPACE_SCOPE).toBe('default');
  });
});

describe('toRemoteAccessView', () => {
  test('hides the section when no provider is registered', () => {
    expect(toRemoteAccessView({ registered: false })).toStrictEqual({ kind: 'hidden' });
  });

  test('hides the section while the state has not been read yet', () => {
    expect(toRemoteAccessView(undefined)).toStrictEqual({ kind: 'hidden' });
  });

  test('shows the not-enabled state when the provider reports no entry', () => {
    expect(toRemoteAccessView({ registered: true, enabled: false })).toStrictEqual({ kind: 'not-enabled' });
  });

  test('shows the connection string when remote access is enabled', () => {
    expect(
      toRemoteAccessView({ registered: true, enabled: true, connectionString: 'openshell-my-sandbox.default' }),
    ).toStrictEqual({ kind: 'enabled', connectionString: 'openshell-my-sandbox.default' });
  });

  test('shows the enabled state without a copy action when the provider has no connection string', () => {
    expect(toRemoteAccessView({ registered: true, enabled: true })).toStrictEqual({
      kind: 'enabled',
      connectionString: undefined,
    });
  });

  test('shows the error state, never not-enabled, when the provider rejects', () => {
    expect(toRemoteAccessView({ registered: true, error: 'EACCES: permission denied' })).toStrictEqual({
      kind: 'error',
      error: 'EACCES: permission denied',
    });
  });
});

describe('getRemoteAccessAction', () => {
  test('offers disable whenever remote access is enabled', () => {
    expect(getRemoteAccessAction({ kind: 'enabled', connectionString: 'alias' }, true)).toBe('disable');
    expect(getRemoteAccessAction({ kind: 'enabled' }, false)).toBe('disable');
  });

  test('offers enable when remote access is not enabled and the provider can act', () => {
    expect(getRemoteAccessAction({ kind: 'not-enabled' }, true)).toBe('enable');
  });

  test('offers enable when the state is in error and the provider can act', () => {
    expect(getRemoteAccessAction({ kind: 'error', error: 'broken' }, true)).toBe('enable');
  });

  test('offers no action when the provider cannot act', () => {
    expect(getRemoteAccessAction({ kind: 'not-enabled' }, false)).toBeUndefined();
    expect(getRemoteAccessAction({ kind: 'error', error: 'broken' }, false)).toBeUndefined();
  });

  test('offers no action without a provider', () => {
    expect(getRemoteAccessAction({ kind: 'hidden' }, true)).toBeUndefined();
  });
});

describe('loadRemoteAccessView', () => {
  test('reads the state with the sandbox context', async () => {
    vi.mocked(window.getRemoteAccessState).mockResolvedValue({
      registered: true,
      enabled: true,
      connectionString: 'openshell-api-refactor+kaiden-local.default',
    });

    const view = await loadRemoteAccessView({
      gatewayId: 'kaiden-local',
      sandboxName: 'api-refactor',
      revision: 0,
    });

    expect(window.getRemoteAccessState).toHaveBeenCalledWith({
      gatewayId: 'kaiden-local',
      workspaceScope: 'default',
      sandboxName: 'api-refactor',
    });
    expect(view).toStrictEqual({
      kind: 'enabled',
      connectionString: 'openshell-api-refactor+kaiden-local.default',
    });
  });

  test('maps the error variant of the IPC result', async () => {
    const state: SandboxRemoteAccessState = { registered: true, error: 'the managed file is missing' };
    vi.mocked(window.getRemoteAccessState).mockResolvedValue(state);

    await expect(
      loadRemoteAccessView({ gatewayId: 'openshell', sandboxName: 'sandbox', revision: 3 }),
    ).resolves.toStrictEqual({ kind: 'error', error: 'the managed file is missing' });
  });

  test('reports an error instead of hiding the section when the IPC call fails', async () => {
    vi.mocked(window.getRemoteAccessState).mockRejectedValue(new Error('no handler registered'));

    await expect(
      loadRemoteAccessView({ gatewayId: 'openshell', sandboxName: 'sandbox', revision: 0 }),
    ).resolves.toStrictEqual({ kind: 'error', error: 'no handler registered' });
  });

  test('hides the section without calling the IPC when the sandbox is not resolved yet', async () => {
    await expect(loadRemoteAccessView({ gatewayId: '', sandboxName: '', revision: 0 })).resolves.toStrictEqual({
      kind: 'hidden',
    });
    expect(window.getRemoteAccessState).not.toHaveBeenCalled();
  });
});
