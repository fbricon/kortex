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

import type { SandboxRemoteAccessContext } from '@openkaiden/api';
import { sandboxPolicy } from '@openkaiden/api';
import { beforeEach, expect, test, vi } from 'vitest';

import { CONTRIBUTOR_ID, READ_WRITE_PATHS, registerSandboxPolicy } from './registration';

vi.mock(import('@openkaiden/api'));

const CONTEXT: SandboxRemoteAccessContext = {
  gatewayId: 'kaiden-local',
  workspaceScope: 'default',
  sandboxName: 'my-sandbox',
};

beforeEach(() => {
  vi.resetAllMocks();
});

test('contributes read-write access to /dev/pts, and nothing else', () => {
  registerSandboxPolicy();
  const contributor = vi.mocked(sandboxPolicy.registerContributor).mock.calls[0]?.[0];
  assert(contributor);

  expect(contributor.id).toBe(CONTRIBUTOR_ID);
  expect(contributor.id.startsWith('kaiden.ade-support.')).toBe(true);
  expect(contributor.contribute(CONTEXT)).toStrictEqual({ filesystem: { readWrite: READ_WRITE_PATHS } });
  expect(contributor.contribute(CONTEXT)).toStrictEqual({ filesystem: { readWrite: ['/dev/pts'] } });
});
