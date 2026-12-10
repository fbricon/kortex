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

import { type HostEntry, hostAlias, renderHostBlock, WORKSPACE } from './host-block';

const GATEWAY = 'kaiden-local';
const BUILD_EXECUTABLE = '/opt/kaiden/openshell';

function entry(overrides: Partial<HostEntry> = {}): HostEntry {
  return { gateway: GATEWAY, workspace: WORKSPACE, sandbox: 'my-sandbox', executable: BUILD_EXECUTABLE, ...overrides };
}

test('uses the short alias on the upstream openshell gateway', () => {
  expect(hostAlias({ sandbox: 'my-sandbox', gateway: 'openshell', workspace: WORKSPACE })).toBe(
    'openshell-my-sandbox.default',
  );
});

test('names the gateway in the alias on any other gateway', () => {
  expect(hostAlias({ sandbox: 'my-sandbox', gateway: GATEWAY, workspace: WORKSPACE })).toBe(
    'openshell-my-sandbox+kaiden-local.default',
  );
});

test('ends the alias with the workspace Kaiden passed', () => {
  expect(hostAlias({ sandbox: 'my-sandbox', gateway: GATEWAY, workspace: 'team' })).toBe(
    'openshell-my-sandbox+kaiden-local.team',
  );
});

test('keeps sandbox and gateway names verbatim', () => {
  expect(hostAlias({ sandbox: 'durable-eagle2', gateway: GATEWAY, workspace: WORKSPACE })).toBe(
    'openshell-durable-eagle2+kaiden-local.default',
  );
});

test('distinguishes a hyphenated sandbox from a hyphenated gateway', () => {
  expect(hostAlias({ sandbox: 'x-y', gateway: 'z', workspace: WORKSPACE })).toBe('openshell-x-y+z.default');
  expect(hostAlias({ sandbox: 'x', gateway: 'y-z', workspace: WORKSPACE })).toBe('openshell-x+y-z.default');
});

test('distinguishes a sandbox named like an upstream alias suffix', () => {
  expect(hostAlias({ sandbox: 'foo-x', gateway: 'openshell', workspace: WORKSPACE })).toBe('openshell-foo-x.default');
  expect(hostAlias({ sandbox: 'foo', gateway: 'x', workspace: WORKSPACE })).toBe('openshell-foo+x.default');
});

test('refuses a name that OpenSSH would read as a pattern or a separator', () => {
  for (const sandbox of ['', '+', 'has space', 'openshell-*', 'what?', 'bang!', '-leading', 'a/b', 'a\nb']) {
    expect((): string => hostAlias({ sandbox, gateway: GATEWAY, workspace: WORKSPACE })).toThrow(
      /invalid sandbox name/,
    );
  }
  expect((): string => hostAlias({ sandbox: 'my-sandbox', gateway: 'bad*', workspace: WORKSPACE })).toThrow(
    /invalid gateway name/,
  );
  expect((): string => hostAlias({ sandbox: 'my-sandbox', gateway: GATEWAY, workspace: 'a b' })).toThrow(
    /invalid workspace name/,
  );
});

test('renders the host block the OpenShell CLI produces, with our alias and executable', () => {
  expect(renderHostBlock(entry())).toBe(
    [
      'Host openshell-my-sandbox+kaiden-local.default',
      '    User sandbox',
      '    StrictHostKeyChecking no',
      '    UserKnownHostsFile /dev/null',
      '    GlobalKnownHostsFile /dev/null',
      '    LogLevel ERROR',
      '    ServerAliveInterval 15',
      '    ServerAliveCountMax 3',
      '    ProxyCommand /opt/kaiden/openshell ssh-proxy --gateway-name kaiden-local --name my-sandbox --workspace default',
    ].join('\n'),
  );
});

test('passes the gateway, workspace and sandbox in the ProxyCommand, and no secret', () => {
  const block = renderHostBlock(entry({ gateway: 'remote-gateway', workspace: 'team', sandbox: 'durable-eagle2' }));

  expect(block).toContain(
    'ProxyCommand /opt/kaiden/openshell ssh-proxy --gateway-name remote-gateway --name durable-eagle2 --workspace team',
  );
  expect(block).not.toMatch(/token|secret|password|identityfile/i);
});

test('refuses to render a block for an unrepresentable name', () => {
  expect(() => renderHostBlock(entry({ sandbox: 'my sandbox' }))).toThrow(/invalid sandbox name/);
});
