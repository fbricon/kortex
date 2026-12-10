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

import { homedir } from 'node:os';
import { join } from 'node:path';

import type { SshConfigPaths } from './ssh-config-store';

/** Name of the file the extension owns inside its storage directory. */
export const MANAGED_CONFIG_FILE = 'ssh_config';

/**
 * Paths the engine works on: the user's SSH configuration, which only gains the
 * `Include` line, and the managed file, which lives in the extension storage.
 *
 * The home directory is a parameter so tests can point it away from the real
 * one.
 */
export function sshConfigPaths(storagePath: string, homeDirectory: string = homedir()): SshConfigPaths {
  return {
    userConfig: join(homeDirectory, '.ssh', 'config'),
    managedConfig: join(storagePath, MANAGED_CONFIG_FILE),
  };
}
