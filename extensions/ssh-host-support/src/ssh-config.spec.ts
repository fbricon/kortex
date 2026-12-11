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

import { type HostEntry, type HostIdentity, renderHostBlock, WORKSPACE } from './host-block';
import { SshConfigDocument } from './ssh-config';

const GATEWAY = 'kaiden-local';
const OTHER_GATEWAY = 'remote-gateway';
const SANDBOX = 'my-sandbox';
const EXECUTABLE = '/opt/kaiden/openshell';
const USER_CONFIG = '/home/user/.ssh/config';
const MANAGED_CONFIG = '/home/user/.local/share/kaiden/ssh_config';

function entry(overrides: Partial<HostEntry> = {}): HostEntry {
  return { gateway: GATEWAY, workspace: WORKSPACE, sandbox: SANDBOX, executable: EXECUTABLE, ...overrides };
}

function identity(overrides: Partial<HostIdentity> = {}): HostIdentity {
  return { gateway: GATEWAY, workspace: WORKSPACE, sandbox: SANDBOX, ...overrides };
}

function block(overrides: Partial<HostEntry> = {}): string {
  return renderHostBlock(entry(overrides));
}

/** Rewrites the `Host` line of a block, to stand for an entry written earlier. */
function underAlias(rendered: string, alias: string): string {
  return rendered.replace(/^Host .*$/m, `Host ${alias}`);
}

function document(contents: string): SshConfigDocument {
  return SshConfigDocument.parse(contents);
}

test('reads the identity and executable of a block from its ProxyCommand', () => {
  const [parsed] = document(`${block()}\n`).blocks();

  expect(parsed?.aliases).toStrictEqual(['openshell-my-sandbox+kaiden-local.default']);
  expect(parsed?.proxy).toStrictEqual({
    executable: EXECUTABLE,
    identity: { gateway: GATEWAY, workspace: WORKSPACE, sandbox: SANDBOX },
  });
});

test('reads the identity of a block whose executable is single-quoted', () => {
  const quoted = block().replace(EXECUTABLE, `'/Applications/My Apps/openshell'`);
  const [parsed] = document(`${quoted}\n`).blocks();

  expect(parsed?.proxy?.executable).toBe('/Applications/My Apps/openshell');
  expect(parsed?.proxy?.identity).toStrictEqual(identity());
});

test('reads the identity of a block whose executable is double-quoted for Windows', () => {
  const windows = block().replace(EXECUTABLE, '"C:\\Program Files\\Kaiden\\openshell.exe"');
  const [parsed] = document(`${windows}\r\n`).blocks();

  expect(parsed?.proxy?.executable).toBe('C:\\Program Files\\Kaiden\\openshell.exe');
  expect(parsed?.proxy?.identity).toStrictEqual(identity());
});

test('reads the identity of a block whose executable quotes an apostrophe', () => {
  const quoted = block().replace(EXECUTABLE, `'/Applications/O'\\''Brien/openshell'`);
  const [parsed] = document(`${quoted}\n`).blocks();

  expect(parsed?.proxy?.identity).toStrictEqual(identity());
});

test('ignores a block that does not call ssh-proxy with a gateway, a sandbox and a workspace', () => {
  const partial = block().replace(' --workspace default', '');

  expect(document(`Host kept\n${partial}\n`).blocks()[1]?.proxy).toBeUndefined();
});

test('keeps a Match subsection out of the preceding host block', () => {
  const [host, match] = document(`Host first\n    User bob\n\nMatch host target\n    User sandbox\n`).blocks();

  expect(host?.aliases).toStrictEqual(['first']);
  expect(match).toBeUndefined();
});

test('finds the alias of a sandbox by its ProxyCommand, not by its Host line', () => {
  const legacy = underAlias(block(), 'openshell-my-sandbox.default.kaiden-local');
  const parsed = document(`${legacy}\n`);

  expect(parsed.alias(identity())).toBe('openshell-my-sandbox.default.kaiden-local');
  expect(parsed.alias(identity({ gateway: OTHER_GATEWAY }))).toBeUndefined();
  expect(parsed.alias(identity({ sandbox: 'other-sandbox' }))).toBeUndefined();
  expect(parsed.alias(identity({ workspace: 'team' }))).toBeUndefined();
});

test('skips a Host line that only holds patterns and negations', () => {
  const parsed = document(`${underAlias(block(), 'openshell-* !other')}\n`);

  expect(parsed.alias(identity())).toBeUndefined();
});

test('rewrites a block installed under a legacy alias instead of adding a second one', () => {
  const parsed = document(`${underAlias(block(), 'openshell-my-sandbox.default.kaiden-local')}\n`);

  parsed.upsert(entry());

  expect(parsed.toString()).toBe(`${block()}\n`);
});

test('replaces an outdated block in place and preserves unrelated blocks', () => {
  const outdated = block().replace('    LogLevel ERROR\n', '');
  const parsed = document(`Host other-host\n    User bob\n\n${outdated}\n`);

  parsed.upsert(entry());

  expect(parsed.toString()).toBe(`Host other-host\n    User bob\n\n${block()}\n`);
});

test('writes the same block again when the entry is already current', () => {
  const parsed = document(`Host other-host\n    User bob\n\n${block()}\n`);

  parsed.upsert(entry());

  expect(parsed.toString()).toBe(`Host other-host\n    User bob\n\n${block()}\n`);
});

test('keeps one block per sandbox when the same sandbox is registered twice', () => {
  const parsed = document('');

  parsed.upsert(entry());
  parsed.upsert(entry());

  expect(parsed.toString()).toBe(`${block()}\n`);
});

test('keeps the blocks of the same sandbox on two gateways', () => {
  const parsed = document('');

  parsed.upsert(entry());
  parsed.upsert(entry({ gateway: OTHER_GATEWAY }));

  expect(parsed.toString()).toBe(`${block()}\n\n${block({ gateway: OTHER_GATEWAY })}\n`);
});

test('removes the block of a deleted sandbox and keeps the others', () => {
  const other = entry({ sandbox: 'other-sandbox' });
  const parsed = document(`${block()}\n\n${block(other)}\n`);

  expect(parsed.remove(identity())).toBe(1);

  expect(parsed.toString()).toBe(`${block(other)}\n`);
});

test('removes the last block without leaving blank lines behind', () => {
  const parsed = document(`${block()}\n`);

  expect(parsed.remove(identity())).toBe(1);

  expect(parsed.toString()).toBe('');
});

test('keeps the blocks of the same sandbox installed on another gateway', () => {
  const parsed = document(`${block()}\n\n${block({ gateway: OTHER_GATEWAY })}\n`);

  expect(parsed.remove(identity())).toBe(1);

  expect(parsed.toString()).toBe(`${block({ gateway: OTHER_GATEWAY })}\n`);
});

test('removes nothing when no block reaches the sandbox', () => {
  const parsed = document(`${block()}\n`);

  expect(parsed.remove(identity({ sandbox: 'unknown-sandbox' }))).toBe(0);
  expect(parsed.remove(identity({ workspace: 'team' }))).toBe(0);
  expect(parsed.toString()).toBe(`${block()}\n`);
});

test('removes every block of a deleted gateway and keeps the other gateways', () => {
  const otherGateway = entry({ gateway: OTHER_GATEWAY });
  const parsed = document(`${block()}\n\n${block(entry({ sandbox: 'second-sandbox' }))}\n\n${block(otherGateway)}\n`);

  expect(parsed.removeGateway(GATEWAY)).toBe(2);

  expect(parsed.toString()).toBe(`${block(otherGateway)}\n`);
});

test('removes the blocks whose sandbox is gone from a gateway it read successfully', () => {
  const kept = entry({ sandbox: 'first-sandbox' });
  const otherGateway = entry({ gateway: OTHER_GATEWAY });
  const parsed = document(
    `${block(kept)}\n\n${block(entry({ sandbox: 'second-sandbox' }))}\n\n${block(otherGateway)}\n`,
  );

  expect(parsed.retainGatewaySandboxes(GATEWAY, ['first-sandbox'])).toBe(1);

  expect(parsed.toString()).toBe(`${block(kept)}\n\n${block(otherGateway)}\n`);
});

test('removes the blocks of a deleted sandbox on its gateway, whatever workspace they name', () => {
  const otherWorkspace = entry({ workspace: 'team' });
  const otherSandbox = entry({ sandbox: 'other-sandbox' });
  const otherGateway = entry({ gateway: OTHER_GATEWAY });
  const parsed = document(
    `${block()}\n\n${block(otherWorkspace)}\n\n${block(otherSandbox)}\n\n${block(otherGateway)}\n`,
  );

  expect(parsed.removeSandbox(GATEWAY, SANDBOX)).toBe(2);

  expect(parsed.toString()).toBe(`${block(otherSandbox)}\n\n${block(otherGateway)}\n`);
});

test('removes nothing when no block reaches the deleted sandbox', () => {
  const parsed = document(`${block()}\n`);

  expect(parsed.removeSandbox(OTHER_GATEWAY, SANDBOX)).toBe(0);
  expect(parsed.removeSandbox(GATEWAY, 'unknown-sandbox')).toBe(0);
  expect(parsed.toString()).toBe(`${block()}\n`);
});

test('reports the gateways the file holds entries for, once each, in file order', () => {
  const parsed = document(
    `${block()}\n\n${block(entry({ sandbox: 'second-sandbox' }))}\n\n${block(entry({ gateway: OTHER_GATEWAY }))}\n`,
  );

  expect(parsed.gatewayNames()).toStrictEqual([GATEWAY, OTHER_GATEWAY]);
  expect(document('Host other-host\n    User bob\n').gatewayNames()).toStrictEqual([]);
});

test('keeps a Match subsection when replacing the host block before it', () => {
  const parsed = document(`Host keep-me\n    User bob\n\nMatch host target\n    User sandbox\n`);

  parsed.upsert(entry({ sandbox: 'other-sandbox' }));

  expect(parsed.toString()).toBe(
    `Host keep-me\n    User bob\n\nMatch host target\n    User sandbox\n\n${block({ sandbox: 'other-sandbox' })}\n`,
  );
});

test('reports the entries that a build wrote under an older template', () => {
  const legacy = underAlias(block(), 'openshell-my-sandbox.default.kaiden-local');

  expect(document(`${block()}\n`).outdatedEntries()).toStrictEqual([]);
  expect(document(`${legacy}\n`).outdatedEntries()).toStrictEqual([entry()]);
  const withoutLogLevel = block().replace('    LogLevel ERROR\n', '');
  expect(document(`${withoutLogLevel}\n`).outdatedEntries()).toStrictEqual([entry()]);
  expect(document('Host other-host\n    User bob\n').outdatedEntries()).toStrictEqual([]);
});

test('reports one entry per sandbox even when a build left two blocks', () => {
  const parsed = document(`${block()}\n\n${underAlias(block(), 'openshell-old.default.kaiden-local')}\n`);

  expect(parsed.outdatedEntries()).toStrictEqual([entry()]);
});

test('puts the Include of the managed file at the very top of an empty configuration', () => {
  const parsed = document('');

  expect(parsed.ensureInclude(MANAGED_CONFIG)).toBe(true);
  expect(parsed.toString()).toBe(`Include "${MANAGED_CONFIG}"\n`);
});

test('puts the Include before every directive and host block of an existing configuration', () => {
  const parsed = document('HostName plexnuc.local\n  User fbricon\n\nHost existing\n    User bob\n');

  expect(parsed.ensureInclude(MANAGED_CONFIG)).toBe(true);

  expect(parsed.toString()).toBe(
    `Include "${MANAGED_CONFIG}"\n\nHostName plexnuc.local\n  User fbricon\n\nHost existing\n    User bob\n`,
  );
});

test('moves an Include found further down the configuration back to the top, exactly once', () => {
  const parsed = document(`Host existing\n    User bob\n\nInclude "${MANAGED_CONFIG}"\n`);

  expect(parsed.ensureInclude(MANAGED_CONFIG)).toBe(true);
  expect(parsed.ensureInclude(MANAGED_CONFIG)).toBe(false);

  expect(parsed.toString()).toBe(`Include "${MANAGED_CONFIG}"\n\nHost existing\n    User bob\n`);
});

test('reports no change when the configuration already includes the managed file at the top', () => {
  const parsed = document(`Include "${MANAGED_CONFIG}"\n\nHost existing\n    User bob\n`);

  expect(parsed.ensureInclude(MANAGED_CONFIG)).toBe(false);
  expect(parsed.toString()).toBe(`Include "${MANAGED_CONFIG}"\n\nHost existing\n    User bob\n`);
});

test('keeps the unrelated paths of an Include that also lists the managed file', () => {
  const workConfig = '/home/user/.ssh/work.conf';
  const parsed = document(`Include "${MANAGED_CONFIG}" "${workConfig}"\n\nHost existing\n    User bob\n`);

  expect(parsed.ensureInclude(MANAGED_CONFIG)).toBe(true);

  expect(parsed.toString()).toBe(
    `Include "${MANAGED_CONFIG}"\n\nInclude "${workConfig}"\n\nHost existing\n    User bob\n`,
  );
});

test('preserves the CRLF line endings of the user configuration', () => {
  const parsed = document(`Host existing\r\n    User bob\r\n`);

  parsed.ensureInclude(MANAGED_CONFIG);

  expect(parsed.toString()).toBe(`Include "${MANAGED_CONFIG}"\r\n\r\nHost existing\r\n    User bob\r\n`);
});

test('reports whether the configuration includes the managed file', () => {
  expect(document(`Include "${MANAGED_CONFIG}"\n`).includes(MANAGED_CONFIG)).toBe(true);
  expect(document(`Include ${MANAGED_CONFIG}\n`).includes(MANAGED_CONFIG)).toBe(true);
  expect(document(`Include ${USER_CONFIG}\n`).includes(MANAGED_CONFIG)).toBe(false);
  expect(document('').includes(MANAGED_CONFIG)).toBe(false);
});
