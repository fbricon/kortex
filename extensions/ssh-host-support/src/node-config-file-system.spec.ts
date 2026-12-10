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

import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';

import { beforeEach, expect, test, vi } from 'vitest';

import { NodeConfigFileSystem } from './node-config-file-system';

vi.mock(import('node:fs/promises'));
vi.mock(import('node:crypto'));

const CONFIG = '/home/user/.ssh/config';
const TEMPORARY_UUID = '00000000-0000-4000-8000-000000000000';
const TEMPORARY = `${CONFIG}.${TEMPORARY_UUID}.tmp`;

let files: NodeConfigFileSystem;

function withCode(code: string): Error {
  return Object.assign(new Error(`${code}: something went wrong`), { code });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(randomUUID).mockReturnValue(TEMPORARY_UUID);
  files = new NodeConfigFileSystem();
});

test('reads a configuration file', async () => {
  vi.mocked(readFile).mockResolvedValue('Host existing\n');

  await expect(files.read(CONFIG)).resolves.toBe('Host existing\n');
  expect(readFile).toHaveBeenCalledWith(CONFIG, 'utf-8');
});

test('reads a missing configuration file as undefined', async () => {
  vi.mocked(readFile).mockRejectedValue(withCode('ENOENT'));

  await expect(files.read(CONFIG)).resolves.toBeUndefined();
});

test('reports a configuration file it cannot read instead of returning undefined', async () => {
  vi.mocked(readFile).mockRejectedValue(withCode('EACCES'));

  await expect(files.read(CONFIG)).rejects.toThrow(/EACCES/);
});

test('replaces a configuration file through an owner-only temporary file', async () => {
  await files.write(CONFIG, 'Host existing\n');

  expect(mkdir).toHaveBeenCalledWith('/home/user/.ssh', { recursive: true, mode: 0o700 });
  expect(writeFile).toHaveBeenCalledWith(TEMPORARY, 'Host existing\n', { encoding: 'utf-8', mode: 0o600 });
  expect(rename).toHaveBeenCalledWith(TEMPORARY, CONFIG);
  expect(vi.mocked(writeFile).mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(rename).mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
  );
});

test('removes the temporary file and reports the failure when a write fails', async () => {
  vi.mocked(rename).mockRejectedValue(withCode('EXDEV'));

  await expect(files.write(CONFIG, 'Host existing\n')).rejects.toThrow(/EXDEV/);
  expect(rm).toHaveBeenCalledWith(TEMPORARY, { force: true });
});
