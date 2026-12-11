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

import { hostAlias, type HostEntry, type HostIdentity, renderHostBlock } from './host-block';

const INCLUDE_KEYWORD = 'Include ';
const HOST_KEYWORD = 'Host ';
const MATCH_KEYWORD = 'Match ';
const PROXY_COMMAND_PREFIX = 'ProxyCommand ';
const PROXY_SUBCOMMAND = 'ssh-proxy';
const GATEWAY_ARGUMENT = '--gateway-name';
const SANDBOX_ARGUMENT = '--name';
const WORKSPACE_ARGUMENT = '--workspace';

/** Lines a `Host` block occupies: its `Host` line and the directives following it. */
interface HostBlockRange {
  /** Index of the `Host` line. */
  readonly start: number;
  /** Index of the line following the block, or the end of the file. */
  readonly end: number;
}

/** A `ProxyCommand` that reaches a sandbox through the OpenShell CLI. */
export interface ProxyCommand {
  /** Executable exactly as written in the configuration, quoting included. */
  readonly executable: string;
  /** Sandbox, gateway and workspace the command passes to the CLI. */
  readonly identity: HostIdentity;
}

/** A `Host` block of a configuration file. */
export interface HostBlock {
  /** Index of the `Host` line. */
  readonly start: number;
  /** Index of the line following the block, or the end of the file. */
  readonly end: number;
  /** Aliases listed on the `Host` line, patterns and negations included. */
  readonly aliases: readonly string[];
  /** The OpenShell `ProxyCommand` of the block, when it has one. */
  readonly proxy?: ProxyCommand;
}

/**
 * A SSH configuration file split into lines, edited in place.
 *
 * Blocks are identified by the `--gateway-name`, `--name` and `--workspace`
 * values of their `ProxyCommand`, which is what actually routes the connection.
 * Aliases are not parsed back, so a block written under an older alias is still
 * matched and rewritten in place instead of being duplicated.
 *
 * The parser is deliberately small: it understands `Host` and `Match` blocks,
 * `Include` lines and the `ProxyCommand` quoting this extension produces. Every
 * other directive is passed through untouched.
 */
export class SshConfigDocument {
  readonly #lines: string[];
  readonly #eol: string;

  private constructor(lines: string[], eol: string) {
    this.#lines = lines;
    this.#eol = eol;
  }

  /** Splits `contents` into lines, remembering the line ending it uses. */
  static parse(contents: string): SshConfigDocument {
    const eol = contents.includes('\r\n') ? '\r\n' : '\n';
    const normalized = contents.endsWith(eol) ? contents.slice(0, -eol.length) : contents;
    return new SshConfigDocument(normalized === '' ? [] : normalized.split(/\r?\n/), eol);
  }

  /** Line ending the file uses, so a rewrite keeps it. */
  get eol(): string {
    return this.#eol;
  }

  toString(): string {
    return this.#lines.length > 0 ? `${this.#lines.join(this.#eol)}${this.#eol}` : '';
  }

  /** Every `Host` block of the file, in file order. */
  blocks(): readonly HostBlock[] {
    return this.#hostBlockRanges().map(range => this.#block(range));
  }

  /** Alias that reaches `identity`, when the file has a usable block for it. */
  alias(identity: HostIdentity): string | undefined {
    const block = this.blocks().find(candidate => matchesIdentity(candidate, identity));
    return block ? concreteAlias(block.aliases) : undefined;
  }

  /**
   * Installs `entry` under its computed alias, replacing every block that
   * already reaches the same sandbox, gateway and workspace (including one
   * written under a legacy alias) so re-registration never leaves two entries.
   */
  upsert(entry: HostEntry): void {
    const block = renderHostBlock(entry);
    this.#removeMatching(range => matchesIdentity(this.#block(range), entry));
    this.#upsertBlock(hostAlias(entry), block);
  }

  /** Removes every block reaching `identity`. Returns the number removed. */
  remove(identity: HostIdentity): number {
    return this.#removeMatching(range => matchesIdentity(this.#block(range), identity));
  }

  /**
   * Removes every block of `sandbox` on `gateway`, whatever workspace it names.
   * Kaiden reports a deleted sandbox with its gateway and name only (R15), and
   * there is one workspace today, so the two identify the entry.
   */
  removeSandbox(gateway: string, sandbox: string): number {
    return this.#removeMatching(range => {
      const proxy = this.#block(range).proxy;
      return proxy?.identity.gateway === gateway && proxy.identity.sandbox === sandbox;
    });
  }

  /** Gateways the file holds entries for, without duplicates, in file order. */
  gatewayNames(): string[] {
    const gateways: string[] = [];
    for (const block of this.blocks()) {
      const gateway = block.proxy?.identity.gateway;
      if (gateway !== undefined && !gateways.includes(gateway)) {
        gateways.push(gateway);
      }
    }
    return gateways;
  }

  /** Removes every block whose `ProxyCommand` targets `gateway`. Returns the number removed. */
  removeGateway(gateway: string): number {
    return this.#removeMatching(range => this.#block(range).proxy?.identity.gateway === gateway);
  }

  /**
   * Removes the blocks targeting `gateway` whose sandbox is not in
   * `sandboxNames`. Only a successfully read sandbox list may be passed here.
   * Returns the number removed.
   */
  retainGatewaySandboxes(gateway: string, sandboxNames: readonly string[]): number {
    const retained = new Set(sandboxNames);
    return this.#removeMatching(range => {
      const proxy = this.#block(range).proxy;
      return proxy?.identity.gateway === gateway && !retained.has(proxy.identity.sandbox);
    });
  }

  /**
   * Entries whose block does not match the current template, alias included.
   *
   * Adoption rewrites exactly these, so activating the extension does not
   * rewrite a configuration that is already current.
   */
  outdatedEntries(): readonly HostEntry[] {
    const reported = new Set<string>();
    const entries: HostEntry[] = [];
    for (const block of this.blocks()) {
      const proxy = block.proxy;
      if (!proxy) {
        continue;
      }
      const key = identityKey(proxy.identity);
      if (reported.has(key)) {
        continue;
      }
      const entry: HostEntry = { ...proxy.identity, executable: proxy.executable };
      if (this.#differsFromTemplate(block, entry)) {
        entries.push(entry);
        reported.add(key);
      }
    }
    return entries;
  }

  /**
   * Puts the `Include` of the managed file at the very top of the file, exactly
   * once, and leaves every other line alone. OpenSSH locks each parameter in at
   * first match, so an `Include` placed after a `Host` block never applies.
   *
   * Returns whether the file changed.
   */
  ensureInclude(managedPath: string): boolean {
    const includeLine = `${INCLUDE_KEYWORD}"${managedPath}"`;
    const remainder = this.#withoutInclude(managedPath);
    const updated = remainder.length > 0 ? [includeLine, '', ...remainder] : [includeLine];
    if (updated.length === this.#lines.length && updated.every((line, index) => line === this.#lines[index])) {
      return false;
    }
    this.#lines.splice(0, this.#lines.length, ...updated);
    return true;
  }

  /** Whether an `Include` line lists `managedPath`. */
  includes(managedPath: string): boolean {
    return this.#lines.some(line => includeTokens(line).includes(managedPath));
  }

  #block(range: HostBlockRange): HostBlock {
    const proxyLine = this.#lines
      .slice(range.start, range.end)
      .find(line => line.trimStart().startsWith(PROXY_COMMAND_PREFIX));
    const proxy = proxyLine ? proxyCommand(proxyLine) : undefined;
    return { start: range.start, end: range.end, aliases: hostAliases(this.#lines[range.start] ?? ''), proxy };
  }

  #differsFromTemplate(block: HostBlock, entry: HostEntry): boolean {
    const current = this.#lines.slice(block.start, block.end);
    while (current.length > 0 && current[current.length - 1] === '') {
      current.pop();
    }
    const expected = renderHostBlock(entry).split('\n');
    return current.length !== expected.length || current.some((line, index) => line !== expected[index]);
  }

  /**
   * Ranges of the `Host` blocks. A block ends at the next `Host` or `Match`
   * line: directives of a `Match` subsection never belong to the preceding
   * `Host` block, so removing that block leaves the subsection untouched.
   */
  #hostBlockRanges(): HostBlockRange[] {
    const ranges: HostBlockRange[] = [];
    let start: number | undefined;
    for (let index = 0; index < this.#lines.length; index++) {
      const line = this.#lines[index] ?? '';
      if (isHostLine(line)) {
        if (start !== undefined) {
          ranges.push({ start, end: index });
        }
        start = index;
      } else if (start !== undefined && isMatchLine(line)) {
        ranges.push({ start, end: index });
        start = undefined;
      }
    }
    if (start !== undefined) {
      ranges.push({ start, end: this.#lines.length });
    }
    return ranges;
  }

  #upsertBlock(alias: string, block: string): void {
    const range = this.#hostBlockRanges().find(candidate =>
      hostAliases(this.#lines[candidate.start] ?? '').includes(alias),
    );
    if (!range) {
      this.#appendBlock(block);
      return;
    }
    const trailing = this.#lines.slice(range.end);
    this.#lines.length = range.start;
    this.#appendBlock(block);
    if (trailing.length > 0 && trailing[0] !== '') {
      this.#lines.push('');
    }
    this.#lines.push(...trailing);
  }

  #appendBlock(block: string): void {
    if (this.#lines.length > 0 && this.#lines[this.#lines.length - 1] !== '') {
      this.#lines.push('');
    }
    this.#lines.push(...block.split('\n'));
  }

  /** Removes every matching block and returns how many were removed. */
  #removeMatching(predicate: (range: HostBlockRange) => boolean): number {
    const spans = this.#hostBlockRanges()
      .filter(predicate)
      .map(range => removalSpan(this.#lines, range));
    for (let index = spans.length - 1; index >= 0; index--) {
      const span = spans[index];
      if (span) {
        this.#lines.splice(span.start, span.end - span.start);
        this.#isolateBlockAt(span.start);
      }
    }
    return spans.length;
  }

  /** Re-adds the blank separator a removed block used to provide. */
  #isolateBlockAt(index: number): void {
    const previous = index > 0 ? this.#lines[index - 1] : undefined;
    const next = index < this.#lines.length ? this.#lines[index] : undefined;
    if (previous !== undefined && next !== undefined && previous !== '' && next !== '') {
      this.#lines.splice(index, 0, '');
    }
  }

  /**
   * Drops the managed file from every `Include`, so it can be re-added at the
   * top, and strips leading blank lines so they do not pile up under it. An
   * `Include` listing other paths keeps them, in their original order.
   */
  #withoutInclude(managedPath: string): string[] {
    const filtered: string[] = [];
    for (const line of this.#lines) {
      const remaining = withoutManagedPath(line, managedPath);
      if (remaining === undefined) {
        filtered.push(line);
      } else if (remaining !== '') {
        filtered.push(remaining);
      }
    }
    const firstContent = filtered.findIndex(line => line !== '');
    if (firstContent === -1) {
      return [];
    }
    const remainder = filtered.slice(firstContent);
    while (remainder.length > 0 && remainder[remainder.length - 1] === '') {
      remainder.pop();
    }
    return remainder;
  }
}

/** Whether the block's `ProxyCommand` reaches `identity`. */
function matchesIdentity(block: HostBlock, identity: HostIdentity): boolean {
  return block.proxy !== undefined && identityKey(block.proxy.identity) === identityKey(identity);
}

/** Key that compares sandbox, gateway and workspace together. */
function identityKey(identity: HostIdentity): string {
  return `${identity.gateway}\u0000${identity.workspace}\u0000${identity.sandbox}`;
}

/** Splits a `Host` line into the aliases it lists. */
function hostAliases(line: string): string[] {
  if (!isHostLine(line)) {
    return [];
  }
  return line
    .trimStart()
    .slice(HOST_KEYWORD.length)
    .split(/\s+/)
    .filter(alias => alias !== '');
}

/**
 * First alias that can be used verbatim: a block declaring
 * `Host openshell-* !other` is reachable under none of its patterns alone.
 */
function concreteAlias(aliases: readonly string[]): string | undefined {
  return aliases.find(alias => !alias.startsWith('!') && !alias.includes('*') && !alias.includes('?'));
}

/** Splits an `Include` line into the paths it lists, unquoted. */
function includeTokens(line: string): string[] {
  const trimmed = line.trimStart();
  if (!trimmed.startsWith(INCLUDE_KEYWORD)) {
    return [];
  }
  return (trimmed.slice(INCLUDE_KEYWORD.length).match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map(unquote);
}

function unquote(token: string): string {
  const first = token[0];
  if (first !== undefined && (first === '"' || first === '\u0027') && token.endsWith(first)) {
    return token.slice(1, -1);
  }
  return token;
}

/**
 * Returns the line without `managedPath`, or `undefined` when the line is not an
 * `Include` of that path. Returns an empty string when the `Include` only
 * listed the managed path.
 */
function withoutManagedPath(line: string, managedPath: string): string | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith(INCLUDE_KEYWORD)) {
    return undefined;
  }
  const tokens = trimmed.slice(INCLUDE_KEYWORD.length).split(/\s+/);
  const quoted = `"${managedPath}"`;
  if (!tokens.includes(quoted) && !tokens.includes(managedPath)) {
    return undefined;
  }
  const kept = tokens.filter(token => token !== quoted && token !== managedPath);
  return kept.length > 0 ? `${INCLUDE_KEYWORD}${kept.join(' ')}` : '';
}

/**
 * Parses the `ProxyCommand` of a block. Returns `undefined` when the line does
 * not call `ssh-proxy` with a gateway, a sandbox and a workspace.
 */
function proxyCommand(line: string): ProxyCommand | undefined {
  const words = shellWords(line.trimStart().slice(PROXY_COMMAND_PREFIX.length));
  const proxyIndex = words.indexOf(PROXY_SUBCOMMAND);
  if (proxyIndex === -1) {
    return undefined;
  }
  const executable = words[proxyIndex - 1];
  const args = words.slice(proxyIndex + 1);
  const gateway = argumentValue(args, GATEWAY_ARGUMENT);
  const sandbox = argumentValue(args, SANDBOX_ARGUMENT);
  const workspace = argumentValue(args, WORKSPACE_ARGUMENT);
  if (executable === undefined || gateway === undefined || sandbox === undefined || workspace === undefined) {
    return undefined;
  }
  return { executable, identity: { gateway, workspace, sandbox } };
}

function argumentValue(words: readonly string[], flag: string): string | undefined {
  const index = words.indexOf(flag);
  const value = index === -1 ? undefined : words[index + 1];
  return value?.startsWith('--') ? undefined : value;
}

/**
 * Splits a command line into words, dropping the single quotes and the `\'`
 * escapes that `quoteExecutable` emits and the double quotes it emits on
 * Windows. It is not a general shell parser: variable expansion and
 * redirections are not understood, and are not produced by Kaiden either.
 */
function shellWords(command: string): string[] {
  const words: string[] = [];
  let current = '';
  let started = false;
  let quote: string | undefined;
  for (let index = 0; index < command.length; index++) {
    const char = command[index];
    if (char === '\\' && command[index + 1] === '\u0027') {
      current += '\u0027';
      started = true;
      index++;
      continue;
    }
    if (quote === undefined && (char === '\u0027' || char === '"')) {
      quote = char;
      started = true;
      continue;
    }
    if (quote !== undefined && char === quote) {
      quote = undefined;
      continue;
    }
    if (quote === undefined && char !== undefined && /\s/.test(char)) {
      if (started) {
        words.push(current);
        current = '';
        started = false;
      }
      continue;
    }
    current += char;
    started = true;
  }
  if (started) {
    words.push(current);
  }
  return words;
}

/** Range to delete for a block, including its blank separator. */
function removalSpan(lines: readonly string[], range: HostBlockRange): HostBlockRange {
  if (range.start > 0 && lines[range.start - 1] === '') {
    return { start: range.start - 1, end: range.end };
  }
  if (range.end < lines.length && lines[range.end] === '') {
    return { start: range.start, end: range.end + 1 };
  }
  return range;
}

function isHostLine(line: string): boolean {
  return line.trimStart().startsWith(HOST_KEYWORD);
}

function isMatchLine(line: string): boolean {
  return line.trimStart().startsWith(MATCH_KEYWORD);
}
