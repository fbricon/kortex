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

/** Paths made only of these characters need no quoting on POSIX. */
const POSIX_SAFE_PATTERN = /^[A-Za-z0-9_@%+=:,./-]+$/;

// Single quote and its POSIX shell escape (`'\''`), written with unicode
// escapes so the single-quote lint rule and the formatter agree.
const SINGLE_QUOTE = '\u0027';
const ESCAPED_SINGLE_QUOTE = '\u0027\\\u0027\u0027';

/**
 * The part of Kaiden's OpenShell CLI metadata this extension needs to build a
 * `ProxyCommand`.
 *
 * `fromPath` stands for `CliToolInfo.installationSource === 'path'`, which the
 * public API does not expose yet: a CLI discovered on `PATH` must not be frozen
 * into the configuration. When an executable cannot be resolved, registration
 * is not offered and nothing is written.
 */
export interface ProxyExecutableSource {
  /** Absolute path of the CLI, as reported by Kaiden. */
  readonly path?: string;
  /** Whether the CLI was discovered on the user's `PATH`. */
  readonly fromPath?: boolean;
}

/**
 * Executable to put in the `ProxyCommand`, or `undefined` when no CLI is
 * resolvable.
 *
 * A CLI discovered on `PATH` stays a bare `openshell`, so the entry keeps
 * following the user's `PATH`; every other source is frozen as an absolute
 * path and quoted for the platform.
 */
export function resolveProxyExecutable(
  source: ProxyExecutableSource | undefined,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (!source?.path) {
    return undefined;
  }
  return source.fromPath ? 'openshell' : quoteExecutable(source.path, platform);
}

/**
 * Quotes an executable for the `ProxyCommand` line.
 *
 * POSIX: paths that OpenSSH tokenizes as one word stay unquoted; the others are
 * wrapped in single quotes with embedded quotes escaped as `'\''`, which the
 * SSH config parser reads back verbatim. Windows: Win32-OpenSSH passes the raw
 * command line to `CreateProcessW` without a shell, so only spaces need double
 * quotes and backslashes stay literal.
 *
 * A path that cannot be represented that way (`"` on Windows, a line break on
 * either platform) is refused rather than written.
 */
export function quoteExecutable(executable: string, platform: NodeJS.Platform): string {
  if (/[\r\n]/.test(executable)) {
    throw new Error(
      `cannot quote an SSH ProxyCommand executable containing a line break: ${JSON.stringify(executable)}`,
    );
  }
  if (platform === 'win32') {
    if (executable.includes('"')) {
      throw new Error(
        `cannot quote an SSH ProxyCommand executable containing a double quote: ${JSON.stringify(executable)}`,
      );
    }
    return executable.includes(' ') ? `"${executable}"` : executable;
  }
  if (POSIX_SAFE_PATTERN.test(executable)) {
    return executable;
  }
  return SINGLE_QUOTE + executable.split(SINGLE_QUOTE).join(ESCAPED_SINGLE_QUOTE) + SINGLE_QUOTE;
}
