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

import '@testing-library/jest-dom/vitest';

import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';

import type { SandboxInfoWithGateway } from '/@/kaiden/stores/openshell-sandboxes';
import { remoteAccessAvailable } from '/@/kaiden/stores/remote-access';

import AgentWorkspaceDetailsRemoteAccess from './AgentWorkspaceDetailsRemoteAccess.svelte';

const workspaceSummary: SandboxInfoWithGateway = {
  id: 'ws-1',
  name: 'api-refactor',
  gatewayName: 'kaiden-local',
  phase: 'Ready',
};

const context = { gatewayName: 'kaiden-local', workspaceScope: 'default', sandboxName: 'api-refactor' };

beforeAll(() => {
  Object.defineProperty(window, 'events', { value: { receive: vi.fn() }, configurable: true });
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  remoteAccessAvailable.set(false);
});

test('hides the section when no remote-access provider is registered', async () => {
  vi.mocked(window.getRemoteAccessState).mockResolvedValue({ registered: false });

  render(AgentWorkspaceDetailsRemoteAccess, { workspaceSummary });

  await waitFor(() => expect(window.getRemoteAccessState).toHaveBeenCalledWith(context));
  expect(screen.queryByLabelText('Remote access')).not.toBeInTheDocument();
});

test('reads the live state for the sandbox gateway and name', async () => {
  vi.mocked(window.getRemoteAccessState).mockResolvedValue({ registered: true, enabled: false });

  render(AgentWorkspaceDetailsRemoteAccess, { workspaceSummary });

  await screen.findByText('Not enabled');
  expect(window.getRemoteAccessState).toHaveBeenCalledWith(context);
});

test('shows the connection string and a one-action copy when enabled', async () => {
  vi.mocked(window.getRemoteAccessState).mockResolvedValue({
    registered: true,
    enabled: true,
    connectionString: 'openshell-api-refactor+kaiden-local.default',
  });

  render(AgentWorkspaceDetailsRemoteAccess, { workspaceSummary });

  expect(await screen.findByLabelText('Connection string')).toHaveTextContent(
    'openshell-api-refactor+kaiden-local.default',
  );
  expect(screen.getByRole('button', { name: 'Copy to clipboard' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Disable remote access' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Enable remote access' })).not.toBeInTheDocument();
});

test('copies the connection string', async () => {
  vi.mocked(window.getRemoteAccessState).mockResolvedValue({
    registered: true,
    enabled: true,
    connectionString: 'openshell-api-refactor+kaiden-local.default',
  });

  render(AgentWorkspaceDetailsRemoteAccess, { workspaceSummary });

  await fireEvent.click(await screen.findByRole('button', { name: 'Copy to clipboard' }));

  expect(window.clipboardWriteText).toHaveBeenCalledWith('openshell-api-refactor+kaiden-local.default');
});

test('does not offer a copy action when the enabled state has no connection string', async () => {
  vi.mocked(window.getRemoteAccessState).mockResolvedValue({ registered: true, enabled: true });

  render(AgentWorkspaceDetailsRemoteAccess, { workspaceSummary });

  await screen.findByText('Enabled');
  expect(screen.queryByRole('button', { name: 'Copy to clipboard' })).not.toBeInTheDocument();
});

test('offers only disable while remote access is enabled, even when the provider cannot act', async () => {
  vi.mocked(window.getRemoteAccessState).mockResolvedValue({
    registered: true,
    enabled: true,
    connectionString: 'alias',
  });

  render(AgentWorkspaceDetailsRemoteAccess, { workspaceSummary });

  expect(await screen.findByRole('button', { name: 'Disable remote access' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Enable remote access' })).not.toBeInTheDocument();
});

test('offers enable when not enabled and the provider can act', async () => {
  remoteAccessAvailable.set(true);
  vi.mocked(window.getRemoteAccessState).mockResolvedValue({ registered: true, enabled: false });

  render(AgentWorkspaceDetailsRemoteAccess, { workspaceSummary });

  expect(await screen.findByRole('button', { name: 'Enable remote access' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Disable remote access' })).not.toBeInTheDocument();
});

test('offers no action when not enabled and the provider cannot act', async () => {
  vi.mocked(window.getRemoteAccessState).mockResolvedValue({ registered: true, enabled: false });

  render(AgentWorkspaceDetailsRemoteAccess, { workspaceSummary });

  await screen.findByText('Not enabled');
  expect(screen.queryByRole('button', { name: 'Enable remote access' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Disable remote access' })).not.toBeInTheDocument();
  expect(screen.getByText('Remote access cannot be enabled right now.')).toBeInTheDocument();
});

test('shows the error state, never not enabled, when the provider reports an error', async () => {
  remoteAccessAvailable.set(true);
  vi.mocked(window.getRemoteAccessState).mockResolvedValue({ registered: true, error: 'the managed file is missing' });

  render(AgentWorkspaceDetailsRemoteAccess, { workspaceSummary });

  expect(await screen.findByText('the managed file is missing')).toBeInTheDocument();
  expect(screen.queryByText('Not enabled')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Enable remote access' })).toBeInTheDocument();
});

test('enables remote access and re-reads the state', async () => {
  remoteAccessAvailable.set(true);
  vi.mocked(window.getRemoteAccessState)
    .mockResolvedValueOnce({ registered: true, enabled: false })
    .mockResolvedValue({ registered: true, enabled: true, connectionString: 'alias' });

  render(AgentWorkspaceDetailsRemoteAccess, { workspaceSummary });

  await fireEvent.click(await screen.findByRole('button', { name: 'Enable remote access' }));

  await waitFor(() => expect(window.enableRemoteAccess).toHaveBeenCalledWith(context));
  expect(await screen.findByLabelText('Connection string')).toHaveTextContent('alias');
  expect(window.getRemoteAccessState).toHaveBeenCalledTimes(2);
});

test('disables remote access without requiring an available provider and re-reads the state', async () => {
  vi.mocked(window.getRemoteAccessState)
    .mockResolvedValueOnce({ registered: true, enabled: true, connectionString: 'alias' })
    .mockResolvedValue({ registered: true, enabled: false });

  render(AgentWorkspaceDetailsRemoteAccess, { workspaceSummary });

  await fireEvent.click(await screen.findByRole('button', { name: 'Disable remote access' }));

  await waitFor(() => expect(window.disableRemoteAccess).toHaveBeenCalledWith(context));
  expect(await screen.findByText('Not enabled')).toBeInTheDocument();
  expect(window.getRemoteAccessState).toHaveBeenCalledTimes(2);
});
