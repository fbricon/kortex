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
import { dirname } from 'node:path';

import type { ConfigFileSystem } from './config-file-system';

/** `~/.ssh` is owner-only on macOS and Linux. */
const OWNER_ONLY_DIRECTORY_MODE = 0o700;
/** So is the configuration file itself. Windows keeps the inherited ACLs. */
const OWNER_ONLY_FILE_MODE = 0o600;

/**
 * The real filesystem, used by the extension at runtime.
 *
 * Writes go to a temporary file next to the destination (same filesystem,
 * owner-only mode) which is then renamed over it, so OpenSSH never reads a
 * half-written configuration and an existing file never keeps wider
 * permissions.
 */
export class NodeConfigFileSystem implements ConfigFileSystem {
  async read(path: string): Promise<string | undefined> {
    try {
      return await readFile(path, 'utf-8');
    } catch (err: unknown) {
      if (isMissingFileError(err)) {
        return undefined;
      }
      console.error(`[ssh-host-support] failed to read "${path}":`, err);
      throw err;
    }
  }

  async write(path: string, contents: string): Promise<void> {
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(path), { recursive: true, mode: OWNER_ONLY_DIRECTORY_MODE });
      await writeFile(temporary, contents, { encoding: 'utf-8', mode: OWNER_ONLY_FILE_MODE });
      await rename(temporary, path);
    } catch (err: unknown) {
      try {
        await rm(temporary, { force: true });
      } catch (cleanupError: unknown) {
        console.error(`[ssh-host-support] failed to remove "${temporary}":`, cleanupError);
      }
      console.error(`[ssh-host-support] failed to write "${path}":`, err);
      throw err;
    }
  }
}

function isMissingFileError(err: unknown): boolean {
  return err instanceof Error && 'code' in err && err.code === 'ENOENT';
}
