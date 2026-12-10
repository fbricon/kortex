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

import type { SandboxPolicyContribution, SandboxPolicyContributor } from '@openkaiden/api';
import { assert, beforeEach, describe, expect, test, vi } from 'vitest';

import type { SandboxRemoteAccessContext } from '/@api/remote-access-info.js';

import { SandboxPolicyContributorRegistry } from './sandbox-policy-contributor-registry.js';

const context: SandboxRemoteAccessContext = {
  gatewayId: 'openshell',
  workspaceScope: 'default',
  sandboxName: 'sandbox',
};

class TestSandboxPolicyContributorRegistry extends SandboxPolicyContributorRegistry {
  readonly reports: string[] = [];

  override report(message: string): void {
    this.reports.push(message);
  }
}

function createContributor(
  extensionId: string,
  contribution: SandboxPolicyContribution | undefined,
): SandboxPolicyContributor {
  return {
    id: `${extensionId}.contributor`,
    contribute: vi.fn().mockReturnValue(contribution),
  };
}

let registry: TestSandboxPolicyContributorRegistry;

beforeEach(() => {
  vi.resetAllMocks();
  registry = new TestSandboxPolicyContributorRegistry();
});

describe('registerContributor', () => {
  test('registers and lists the contributor', () => {
    const contributor = createContributor('publisher.ade', undefined);

    registry.registerContributor('publisher.ade', contributor);

    expect(registry.listContributors()).toStrictEqual([contributor]);
  });

  test('unregisters when the registration is disposed', () => {
    const registration = registry.registerContributor('publisher.ade', createContributor('publisher.ade', undefined));

    registration.dispose();

    expect(registry.listContributors()).toStrictEqual([]);
  });

  test('disposing a stale registration leaves its replacement in place', () => {
    const stale = registry.registerContributor('publisher.ade', createContributor('publisher.ade', undefined));
    stale.dispose();
    const replacement = createContributor('publisher.ade', { filesystem: { readWrite: ['/dev/pts'] } });
    registry.registerContributor('publisher.ade', replacement);

    stale.dispose();

    expect(registry.listContributors()).toStrictEqual([replacement]);
  });

  test('rejects an empty id', () => {
    const contributor = { ...createContributor('publisher.ade', undefined), id: '' };

    expect(() => registry.registerContributor('publisher.ade', contributor)).toThrow('the contributor id is empty');
  });

  test('rejects an id not prefixed with the extension id', () => {
    const contributor = createContributor('publisher.vscode', undefined);

    expect(() => registry.registerContributor('publisher.ade', contributor)).toThrow(
      'the id is not prefixed with the extension id',
    );
  });

  test('rejects a duplicate id', () => {
    registry.registerContributor('publisher.ade', createContributor('publisher.ade', undefined));

    expect(() => registry.registerContributor('publisher.ade', createContributor('publisher.ade', undefined))).toThrow(
      `Sandbox policy contributor with id 'publisher.ade.contributor' is already registered by extension 'publisher.ade'`,
    );
  });

  test('rejects a missing required member', () => {
    const contributor = createContributor('publisher.ade', undefined);
    Reflect.deleteProperty(contributor, 'contribute');

    expect(() => registry.registerContributor('publisher.ade', contributor)).toThrow(
      "the required member 'contribute' is missing",
    );
  });
});

describe('collect', () => {
  test('is undefined when nothing is registered', () => {
    expect(registry.collect(context)).toBeUndefined();
  });

  test('passes the sandbox context to each contributor', () => {
    const contributor = createContributor('publisher.ade', undefined);
    registry.registerContributor('publisher.ade', contributor);

    registry.collect(context);

    expect(contributor.contribute).toHaveBeenCalledWith(context);
  });

  test('unions the contributions in registration order and collapses duplicates', () => {
    registry.registerContributor(
      'publisher.ade',
      createContributor('publisher.ade', { filesystem: { readWrite: ['/dev/pts'], readOnly: ['/dev/null'] } }),
    );
    registry.registerContributor(
      'publisher.vscode',
      createContributor('publisher.vscode', {
        filesystem: { readWrite: ['/dev/ptmx', '/dev/pts'], readOnly: ['/etc/hosts', '/dev/null'] },
      }),
    );

    const result = registry.collect(context);

    assert(result?.filesystem);
    expect(result.filesystem.readWrite).toStrictEqual(['/dev/pts', '/dev/ptmx']);
    expect(result.filesystem.readOnly).toStrictEqual(['/dev/null', '/etc/hosts']);
  });

  test('a path declared read-only and read-write ends up read-write', () => {
    registry.registerContributor(
      'publisher.ade',
      createContributor('publisher.ade', { filesystem: { readOnly: ['/dev/pts'] } }),
    );
    registry.registerContributor(
      'publisher.vscode',
      createContributor('publisher.vscode', { filesystem: { readWrite: ['/dev/pts'] } }),
    );

    const result = registry.collect(context);

    assert(result?.filesystem);
    expect(result.filesystem.readWrite).toStrictEqual(['/dev/pts']);
    expect(result.filesystem.readOnly).toStrictEqual([]);
  });

  test('reports and skips a relative path, keeping the other contributors', () => {
    registry.registerContributor(
      'publisher.ade',
      createContributor('publisher.ade', { filesystem: { readWrite: ['dev/pts'] } }),
    );
    registry.registerContributor(
      'publisher.vscode',
      createContributor('publisher.vscode', { filesystem: { readWrite: ['/dev/ptmx'] } }),
    );

    const result = registry.collect(context);

    assert(result?.filesystem);
    expect(result.filesystem.readWrite).toStrictEqual(['/dev/ptmx']);
    expect(registry.reports).toHaveLength(1);
    expect(registry.reports[0]).toContain('publisher.ade.contributor');
    expect(registry.reports[0]).toContain('filesystem.readWrite');
  });

  test('reports and skips an empty path', () => {
    registry.registerContributor(
      'publisher.ade',
      createContributor('publisher.ade', { filesystem: { readOnly: [''] } }),
    );

    expect(registry.collect(context)).toBeUndefined();
    expect(registry.reports[0]).toContain('filesystem.readOnly');
  });

  test('reports and skips a throwing contributor', () => {
    const throwing: SandboxPolicyContributor = {
      id: 'publisher.ade.throwing',
      contribute: vi.fn(() => {
        throw new Error('boom');
      }),
    };
    registry.registerContributor('publisher.ade', throwing);
    registry.registerContributor(
      'publisher.vscode',
      createContributor('publisher.vscode', { filesystem: { readWrite: ['/dev/ptmx'] } }),
    );

    const result = registry.collect(context);

    assert(result?.filesystem);
    expect(result.filesystem.readWrite).toStrictEqual(['/dev/ptmx']);
    expect(registry.reports).toHaveLength(1);
    expect(registry.reports[0]).toContain('publisher.ade.throwing');
  });
});
