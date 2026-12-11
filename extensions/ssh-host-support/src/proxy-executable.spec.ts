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

import { expect, test } from 'vitest';

import { quoteExecutable, resolveProxyExecutable } from './proxy-executable';

test('leaves a POSIX path OpenSSH tokenizes as one word unquoted', () => {
  expect(quoteExecutable('/opt/kaiden/openshell', 'darwin')).toBe('/opt/kaiden/openshell');
  expect(quoteExecutable('/opt/kaiden/openshell', 'linux')).toBe('/opt/kaiden/openshell');
});

test('single-quotes a POSIX path containing spaces', () => {
  expect(quoteExecutable('/Applications/My Apps/Kaiden.app/openshell', 'darwin')).toBe(
    `'/Applications/My Apps/Kaiden.app/openshell'`,
  );
});

test('escapes an apostrophe of a POSIX path the way the SSH parser reads it back', () => {
  expect(quoteExecutable(`/Applications/O'Brien/openshell`, 'linux')).toBe(`'/Applications/O'\\''Brien/openshell'`);
});

test('double-quotes a Windows path containing spaces and keeps backslashes literal', () => {
  expect(quoteExecutable('C:\\Program Files\\Kaiden\\openshell.exe', 'win32')).toBe(
    '"C:\\Program Files\\Kaiden\\openshell.exe"',
  );
  expect(quoteExecutable('C:\\Kaiden\\openshell.exe', 'win32')).toBe('C:\\Kaiden\\openshell.exe');
});

test('never wraps a Windows executable in POSIX single quotes, which no shell interprets there', () => {
  expect(quoteExecutable('/Applications/My Apps/openshell', 'win32')).toBe('"/Applications/My Apps/openshell"');
});

test('refuses an executable it cannot represent', () => {
  expect(() => quoteExecutable('/opt/kaiden\nopenshell', 'linux')).toThrow(/line break/);
  expect(() => quoteExecutable('C:\\Kaiden"\n', 'win32')).toThrow(/line break/);
  expect(() => quoteExecutable('C:\\Kaiden"\\openshell.exe', 'win32')).toThrow(/double quote/);
});

test('resolves no executable when Kaiden reports no CLI', () => {
  expect(resolveProxyExecutable(undefined, 'linux')).toBeUndefined();
  expect(resolveProxyExecutable({}, 'linux')).toBeUndefined();
  expect(resolveProxyExecutable({ path: '' }, 'linux')).toBeUndefined();
});

test('uses the resolved absolute path for a CLI found on PATH', () => {
  expect(resolveProxyExecutable({ path: '/usr/local/bin/openshell' }, 'linux')).toBe('/usr/local/bin/openshell');
});

test('freezes and quotes a CLI Kaiden provides or was configured with', () => {
  expect(resolveProxyExecutable({ path: '/opt/kaiden/openshell' }, 'linux')).toBe('/opt/kaiden/openshell');
  expect(resolveProxyExecutable({ path: '/Applications/My App/openshell' }, 'darwin')).toBe(
    `'/Applications/My App/openshell'`,
  );
  expect(resolveProxyExecutable({ path: 'C:\\Program Files\\Kaiden\\openshell.exe' }, 'win32')).toBe(
    '"C:\\Program Files\\Kaiden\\openshell.exe"',
  );
});
