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

import assert from 'node:assert';

import type { Disposable } from '@openkaiden/api';
import { beforeEach, expect, test, vi } from 'vitest';

import { registerRemoteAccess } from './registration';
import { SshConfigStore } from './ssh-config-store';
import { SshHostSupportExtension } from './ssh-host-support-extension';

const STORAGE = '/home/user/.local/share/kaiden/ssh-host-support';
const MANAGED_CONFIG = `${STORAGE}/ssh_config`;

vi.mock(import('./registration'));

let subscriptions: Disposable[];

function extension(): SshHostSupportExtension {
  return new SshHostSupportExtension({ storagePath: STORAGE, subscriptions });
}

beforeEach(() => {
  vi.resetAllMocks();
  subscriptions = [];
  vi.mocked(registerRemoteAccess).mockResolvedValue([]);
});

test('registers remote access for the managed configuration on activation', async () => {
  await extension().init();

  const options = vi.mocked(registerRemoteAccess).mock.calls[0]?.[0];
  assert(options);
  expect(options.store).toBeInstanceOf(SshConfigStore);
  expect(options.store.managedConfigPath).toBe(MANAGED_CONFIG);
});

test('keeps what the registration returns for deactivation', async () => {
  const disposable: Disposable = { dispose: vi.fn() };
  vi.mocked(registerRemoteAccess).mockResolvedValue([disposable]);

  await extension().init();

  expect(subscriptions).toStrictEqual([disposable]);
  for (const subscription of subscriptions) {
    subscription.dispose();
  }
  expect(disposable.dispose).toHaveBeenCalled();
});
