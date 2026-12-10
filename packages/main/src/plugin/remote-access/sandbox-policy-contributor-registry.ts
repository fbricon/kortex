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

import { isAbsolute } from 'node:path';

import type { SandboxPolicyContribution, SandboxPolicyContributor } from '@openkaiden/api';
import { injectable } from 'inversify';

import type { SandboxRemoteAccessContext } from '/@api/remote-access-info.js';

import { Disposable } from '../types/disposable.js';

interface RegisteredContributor {
  readonly extensionId: string;
  readonly contributor: SandboxPolicyContributor;
}

interface InvalidPath {
  readonly field: 'filesystem.readOnly' | 'filesystem.readWrite';
  readonly path: unknown;
}

/**
 * Holds the sandbox policy contributions declared by extensions and merges them for
 * every sandbox created with remote access. Merging is additive: a contribution can
 * only widen filesystem access.
 */
@injectable()
export class SandboxPolicyContributorRegistry {
  private readonly contributors = new Map<string, RegisteredContributor>();

  registerContributor(extensionId: string, contributor: SandboxPolicyContributor): Disposable {
    this.validateContributor(extensionId, contributor);

    const existing = this.contributors.get(contributor.id);
    if (existing) {
      throw new Error(
        `Sandbox policy contributor with id '${contributor.id}' is already registered by extension '${existing.extensionId}'`,
      );
    }

    this.contributors.set(contributor.id, { extensionId, contributor });
    return Disposable.create(() => {
      // A stale registration must not remove a contributor that replaced it.
      if (this.contributors.get(contributor.id)?.contributor === contributor) {
        this.contributors.delete(contributor.id);
      }
    });
  }

  listContributors(): ReadonlyArray<SandboxPolicyContributor> {
    return Array.from(this.contributors.values(), registered => registered.contributor);
  }

  collect(context: SandboxRemoteAccessContext): SandboxPolicyContribution | undefined {
    const readOnly: string[] = [];
    const readWrite: string[] = [];

    for (const registered of this.contributors.values()) {
      let contribution: SandboxPolicyContribution | undefined;
      try {
        contribution = registered.contributor.contribute(context);
      } catch (err) {
        this.report(
          `Sandbox policy contributor '${registered.contributor.id}' from extension '${registered.extensionId}' threw while contributing`,
          err,
        );
        continue;
      }

      const filesystem = contribution?.filesystem;
      if (!filesystem) {
        continue;
      }

      const contributorReadOnly = filesystem.readOnly ?? [];
      const contributorReadWrite = filesystem.readWrite ?? [];
      const invalid = this.findInvalidPath(contributorReadOnly, contributorReadWrite);
      if (invalid) {
        this.report(
          `Sandbox policy contributor '${registered.contributor.id}' from extension '${registered.extensionId}' declared an invalid '${invalid.field}' path '${String(invalid.path)}': paths must be absolute and non-empty`,
        );
        continue;
      }

      for (const path of contributorReadOnly) {
        if (readWrite.includes(path) || readOnly.includes(path)) {
          continue;
        }
        readOnly.push(path);
      }
      for (const path of contributorReadWrite) {
        const readOnlyIndex = readOnly.indexOf(path);
        if (readOnlyIndex >= 0) {
          readOnly.splice(readOnlyIndex, 1);
        }
        if (!readWrite.includes(path)) {
          readWrite.push(path);
        }
      }
    }

    if (readOnly.length === 0 && readWrite.length === 0) {
      return undefined;
    }
    return { filesystem: { readOnly, readWrite } };
  }

  protected report(message: string, error?: unknown): void {
    console.error(message, error);
  }

  private validateContributor(extensionId: string, contributor: SandboxPolicyContributor): void {
    if (!extensionId) {
      throw new Error(
        `Cannot register sandbox policy contributor '${contributor.id}': the registering extension is not identified`,
      );
    }
    if (!contributor.id) {
      throw new Error(
        `Cannot register sandbox policy contributor from extension '${extensionId}': the contributor id is empty`,
      );
    }
    if (!contributor.id.startsWith(`${extensionId}.`)) {
      throw new Error(
        `Cannot register sandbox policy contributor '${contributor.id}' from extension '${extensionId}': the id is not prefixed with the extension id`,
      );
    }
    if (typeof contributor.contribute !== 'function') {
      throw new Error(
        `Cannot register sandbox policy contributor '${contributor.id}' from extension '${extensionId}': the required member 'contribute' is missing`,
      );
    }
  }

  private findInvalidPath(readOnly: ReadonlyArray<string>, readWrite: ReadonlyArray<string>): InvalidPath | undefined {
    for (const path of readOnly) {
      if (typeof path !== 'string' || path.length === 0 || !isAbsolute(path)) {
        return { field: 'filesystem.readOnly', path };
      }
    }
    for (const path of readWrite) {
      if (typeof path !== 'string' || path.length === 0 || !isAbsolute(path)) {
        return { field: 'filesystem.readWrite', path };
      }
    }
    return undefined;
  }
}
