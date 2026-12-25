import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { escapeControlCharacters, FatalError } from '@loomcli/core';
import { isAlias, isMap, isScalar, isSeq, parseDocument, visit } from 'yaml';
import type { Document, YAMLError } from 'yaml';

import type { Board } from './board';
import { isPrefix, PREFIX_RULE } from './prefix';
import { isTag, TAG_RULE } from './tag-rule';

// Prefixes that YAML reads as something other than text unless quoted.
const YAML_WORDS = new Set(['false', 'null', 'true']);

/** The config a new board starts with. */
export const defaultConfig = (
  prefix: string,
): string => `# lif board config. Edit the lifecycle, group levels, and known tags for this project.
prefix: ${YAML_WORDS.has(prefix) ? `"${prefix}"` : prefix}

lifecycle:
  initial: todo
  states:
    todo: { kind: open, means: "Defined and not started." }
    doing: { kind: active, means: "Someone is working on it now." }
    review: { kind: active, means: "Finished and waiting for a check." }
    done: { kind: done, means: "Accepted." }
    dropped: { kind: dropped, means: "Will not be done." }
  moves:
    todo: [doing, dropped]
    doing: [review, todo, dropped]
    review: [done, doing]

# Group levels, outermost first. Leave empty for a flat board.
groups: []

# Known tags. Any other tag is still accepted.
tags: {}
`;

export const KINDS = ['open', 'active', 'done', 'dropped'] as const;
export type Kind = (typeof KINDS)[number];
export type State = { readonly name: string; readonly kind: Kind; readonly means: string };
export type KnownTag = { readonly name: string; readonly means: string };
export type Level = { readonly name: string; readonly means: string };
export type Config = {
  readonly prefix: string;
  /** The state a new task starts in. */
  readonly initial: string;
  /** The states by name, in the order the file lists them. */
  readonly states: ReadonlyMap<string, State>;
  /** The states a task may move to from each state. A state with no entry has no moves. */
  readonly moves: ReadonlyMap<string, readonly string[]>;
  /** The group levels, outermost first. A flat board has none. */
  readonly levels: readonly Level[];
  /** The known tags by name, in the order the file lists them. */
  readonly tags: ReadonlyMap<string, KnownTag>;
};
export type ConfigFault = { readonly line: number; readonly message: string };

// State names and level names follow one rule.
const NAME = /^[a-z][a-z0-9_-]{0,31}$/;
const NAME_RULE =
  '1 to 32 characters, lowercase letters, digits, "_", and "-", starting with a letter.';

/** A parsed file, and the faults found in it so far. */
type Source = {
  readonly document: Document;
  readonly lineAt: (offset: number) => number;
  readonly faults: ConfigFault[];
};

/** A node of the file with the line to report for it. An alias is already followed. */
type Value = { readonly node: unknown; readonly line: number };

/** One key of a mapping, with the key's line and its value. */
type Entry = { readonly line: number; readonly value: Value };

type Entries = ReadonlyMap<string, Entry>;

/** Text from the file, made safe to repeat in a message. */
const quoted = (text: string): string => `"${escapeControlCharacters(text)}"`;

const report = (source: Source, line: number, message: string): void => {
  source.faults.push({ line, message });
};

/** The node's value and line. A node the parser gives no place, such as a missing value, takes `fallback`. */
const valueOf = (source: Source, node: unknown, fallback: number): Value => {
  const range = isScalar(node) || isMap(node) || isSeq(node) || isAlias(node) ? node.range : null;
  const line = range ? source.lineAt(range[0]) : fallback;
  if (!isAlias(node)) {
    return { line, node };
  }
  const target = node.resolve(source.document);
  if (target === undefined) {
    report(
      source,
      line,
      `The alias ${quoted(node.source)} has no anchor. Define the anchor above it.`,
    );
  }
  return { line, node: target };
};

/** The text of a scalar, or `undefined` for any other value. */
const textOf = ({ node }: Value): string | undefined =>
  isScalar(node) && typeof node.value === 'string' ? node.value : undefined;

/**
 * The entries of a mapping, or `undefined` with a fault when the value is something else. An alias
 * with no anchor already has its fault.
 */
const entriesOf = (source: Source, value: Value, expected: string): Entries | undefined => {
  const { line, node } = value;
  if (!isMap(node)) {
    if (node !== undefined) {
      report(source, line, expected);
    }
    return undefined;
  }
  return new Map(
    node.items.map((pair) => {
      // `stringKeys` makes the parser refuse a key that is not a scalar, and read the rest as text.
      const key = valueOf(source, pair.key, line);
      return [
        textOf(key) ?? '',
        { line: key.line, value: valueOf(source, pair.value, key.line) },
      ] as const;
    }),
  );
};

const refuseUnknownKeys = (source: Source, entries: Entries, allowed: readonly string[]): void => {
  for (const [name, { line }] of entries) {
    if (!allowed.includes(name)) {
      report(source, line, `Unknown key ${quoted(name)}. Use one of: ${allowed.join(', ')}.`);
    }
  }
};

const readPrefix = (source: Source, top: Entries): string => {
  const entry = top.get('prefix');
  if (entry === undefined) {
    report(source, 1, `The key "prefix" is missing. Add it. ${PREFIX_RULE}`);
    return '';
  }
  const { line, node } = entry.value;
  const prefix = textOf(entry.value);
  if (isPrefix(prefix)) {
    return prefix;
  }
  if (node !== undefined) {
    report(source, line, `The value of "prefix" is not a prefix. ${PREFIX_RULE}`);
  }
  return '';
};

const readKind = (
  source: Source,
  subject: string,
  line: number,
  fields: Entries,
): Kind | undefined => {
  const value = fields.get('kind')?.value;
  const text = value && textOf(value);
  const kind = KINDS.find((known) => known === text);
  if (kind === undefined && (value === undefined || value.node !== undefined)) {
    const problem = value === undefined ? 'has no kind' : 'has an unknown kind';
    report(
      source,
      value?.line ?? line,
      `${subject} ${problem}. Set "kind" to one of: ${KINDS.join(', ')}.`,
    );
  }
  return kind;
};

const readMeans = (
  source: Source,
  subject: string,
  line: number,
  fields: Entries,
): string | undefined => {
  const value = fields.get('means')?.value;
  // A YAML block ends with a line break, which is not part of the sentence.
  const means = value && textOf(value)?.trim();
  if (means !== undefined && means !== '') {
    return means;
  }
  if (value === undefined || value.node !== undefined) {
    report(source, value?.line ?? line, `${subject} needs "means", a sentence that is not empty.`);
  }
  return undefined;
};

const readState = (source: Source, name: string, entry: Entry): State | undefined => {
  if (!NAME.test(name)) {
    report(source, entry.line, `${quoted(name)} is not a state name. A state name is ${NAME_RULE}`);
  }
  const subject = `State ${quoted(name)}`;
  const fields = entriesOf(
    source,
    entry.value,
    `${subject} must be a mapping with "kind" and "means".`,
  );
  if (fields === undefined) {
    return undefined;
  }
  refuseUnknownKeys(source, fields, ['kind', 'means']);
  const kind = readKind(source, subject, entry.line, fields);
  const means = readMeans(source, subject, entry.line, fields);
  return kind === undefined || means === undefined ? undefined : { kind, means, name };
};

/** The states, and every name the file defines, including a state that has a fault of its own. */
const readStates = (source: Source, lifecycle: Entry, fields: Entries) => {
  const states = new Map<string, State>();
  const entry = fields.get('states');
  if (entry === undefined) {
    report(source, lifecycle.line, 'The key "states" is missing under "lifecycle". Add it.');
    return { names: [], states };
  }
  const expected = 'The value of "states" must be a mapping from each state name to its state.';
  const entries = entriesOf(source, entry.value, expected);
  if (entries?.size === 0) {
    report(source, entry.value.line, 'The lifecycle has no states. Define at least one state.');
  }
  for (const [name, state] of entries ?? []) {
    const read = readState(source, name, state);
    if (read !== undefined) {
      states.set(name, read);
    }
  }
  return { names: [...(entries?.keys() ?? [])], states };
};

/** Refuses a name that `states` does not define. With no states there is nothing to check against. */
const checkDefined = (source: Source, line: number, name: string, names: readonly string[]) => {
  if (names.length > 0 && !names.includes(name)) {
    // A name that breaks the name rule has a fault of its own, so it is not offered here.
    const valid = names.filter((defined) => NAME.test(defined));
    const advice = valid.length > 0 ? ` Use one of: ${valid.join(', ')}.` : '';
    report(source, line, `No state is named ${quoted(name)}.${advice}`);
  }
};

const readInitial = (
  source: Source,
  lifecycle: Entry,
  fields: Entries,
  names: readonly string[],
): string => {
  const value = fields.get('initial')?.value;
  if (value === undefined) {
    report(source, lifecycle.line, 'The key "initial" is missing under "lifecycle". Add it.');
    return '';
  }
  const initial = textOf(value);
  if (initial !== undefined) {
    checkDefined(source, value.line, initial, names);
  } else if (value.node !== undefined) {
    report(source, value.line, 'The value of "initial" must be the name of a state.');
  }
  return initial ?? '';
};

/** The states that the state `from` may move to. */
const readTargets = (
  source: Source,
  from: string,
  value: Value,
  names: readonly string[],
): readonly string[] => {
  const subject = `The moves from ${quoted(from)}`;
  if (!isSeq(value.node)) {
    if (value.node !== undefined) {
      report(source, value.line, `${subject} must be a list of state names.`);
    }
    return [];
  }
  const targets: string[] = [];
  for (const item of value.node.items) {
    const target = valueOf(source, item, value.line);
    const name = textOf(target);
    if (name === undefined) {
      if (target.node !== undefined) {
        report(source, target.line, `${subject} must each be the name of a state.`);
      }
      continue;
    }
    if (name === from) {
      report(source, target.line, `State ${quoted(from)} cannot move to itself. Remove it.`);
    } else if (targets.includes(name)) {
      report(source, target.line, `${subject} list ${quoted(name)} twice. Remove one.`);
    } else {
      checkDefined(source, target.line, name, names);
    }
    targets.push(name);
  }
  return targets;
};

const readMoves = (source: Source, fields: Entries, names: readonly string[]) => {
  const value = fields.get('moves')?.value;
  const expected = 'The value of "moves" must be a mapping from a state name to a list of them.';
  const entries = value && entriesOf(source, value, expected);
  return new Map(
    [...(entries ?? [])].map(([from, entry]) => {
      checkDefined(source, entry.line, from, names);
      return [from, readTargets(source, from, entry.value, names)] as const;
    }),
  );
};

const readLifecycle = (source: Source, top: Entries) => {
  const none = { initial: '', moves: new Map(), states: new Map<string, State>() };
  const entry = top.get('lifecycle');
  if (entry === undefined) {
    report(source, 1, 'The key "lifecycle" is missing. Add it, with "initial" and "states".');
    return none;
  }
  const expected = 'The value of "lifecycle" must be a mapping with "initial" and "states".';
  const fields = entriesOf(source, entry.value, expected);
  if (fields === undefined) {
    return none;
  }
  refuseUnknownKeys(source, fields, ['initial', 'states', 'moves']);
  const { names, states } = readStates(source, entry, fields);
  return {
    initial: readInitial(source, entry, fields, names),
    moves: readMoves(source, fields, names),
    states,
  };
};

const readKnownTag = (source: Source, name: string, entry: Entry): KnownTag | undefined => {
  if (!isTag(name)) {
    report(source, entry.line, `${quoted(name)} is not a tag. ${TAG_RULE}`);
  }
  const subject = `Known tag ${quoted(name)}`;
  const fields = entriesOf(source, entry.value, `${subject} must be a mapping with "means".`);
  if (fields === undefined) {
    return undefined;
  }
  refuseUnknownKeys(source, fields, ['means']);
  const means = readMeans(source, subject, entry.line, fields);
  return means === undefined ? undefined : { means, name };
};

/** The known tags. The key is optional, and a board without it knows none. */
const readTags = (source: Source, top: Entries): ReadonlyMap<string, KnownTag> => {
  const tags = new Map<string, KnownTag>();
  const value = top.get('tags')?.value;
  const expected = 'The value of "tags" must be a mapping from each known tag to its "means".';
  for (const [name, entry] of (value && entriesOf(source, value, expected)) ?? []) {
    const read = readKnownTag(source, name, entry);
    if (read !== undefined) {
      tags.set(name, read);
    }
  }
  return tags;
};

const readLevelName = (source: Source, line: number, fields: Entries): string | undefined => {
  const value = fields.get('level')?.value;
  const name = value && textOf(value);
  if (name !== undefined && NAME.test(name)) {
    return name;
  }
  if (value === undefined) {
    report(source, line, 'A group level needs "level", its name.');
  } else if (value.node !== undefined) {
    const problem = name === undefined ? 'The value of "level"' : quoted(name);
    report(source, value.line, `${problem} is not a level name. A level name is ${NAME_RULE}`);
  }
  return undefined;
};

/** One item of `groups`. `seen` holds the names of the levels before it. */
const readLevel = (source: Source, item: Value, seen: Set<string>): Level | undefined => {
  const expected = 'Each item of "groups" must be a mapping with "level" and "means".';
  const fields = entriesOf(source, item, expected);
  if (fields === undefined) {
    return undefined;
  }
  refuseUnknownKeys(source, fields, ['level', 'means']);
  const name = readLevelName(source, item.line, fields);
  const subject = name === undefined ? 'A group level' : `Group level ${quoted(name)}`;
  const means = readMeans(source, subject, item.line, fields);
  if (name !== undefined && seen.has(name)) {
    report(
      source,
      fields.get('level')?.line ?? item.line,
      `The level ${quoted(name)} is listed twice. Remove one.`,
    );
    return undefined;
  }
  if (name !== undefined) {
    seen.add(name);
  }
  return name === undefined || means === undefined ? undefined : { means, name };
};

/** The group levels. A missing or empty value means a flat board. */
const readLevels = (source: Source, top: Entries): readonly Level[] => {
  const value = top.get('groups')?.value;
  if (value === undefined || (isScalar(value.node) && value.node.value === null)) {
    return [];
  }
  if (!isSeq(value.node)) {
    if (value.node !== undefined) {
      report(source, value.line, 'The value of "groups" must be a list of group levels.');
    }
    return [];
  }
  const seen = new Set<string>();
  return value.node.items.flatMap(
    (item) => readLevel(source, valueOf(source, item, value.line), seen) ?? [],
  );
};

/** The text of the key that starts at `offset`. */
const keyAt = (document: Document, offset: number): string => {
  let found = '';
  visit(document, {
    Pair: (_, { key }) => {
      if (isScalar(key) && key.range?.[0] === offset) {
        found = String(key.value);
      }
    },
  });
  return found;
};

/** A parser error in words for the person who edits the file. */
const parserMessage = (document: Document, { code, message, pos }: YAMLError): string => {
  if (code === 'DUPLICATE_KEY') {
    return `The key ${quoted(keyAt(document, pos[0]))} is written twice. Keep one of the two.`;
  }
  if (code === 'MULTIPLE_DOCS') {
    return 'The config must be one YAML document. Remove the "---" line and what follows it.';
  }
  return `${escapeControlCharacters(message)}. Correct the YAML.`;
};

/**
 * Answers the 1-based line of an offset in `text`. The parser's own line counter misses the line
 * breaks inside a multi-line string it meets after a syntax error.
 */
const lineFinder = (text: string): ((offset: number) => number) => {
  const starts = [0];
  for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', index + 1)) {
    starts.push(index + 1);
  }
  return (offset) => {
    // The number of lines that start at or before the offset.
    let low = 0;
    let high = starts.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if ((starts[middle] ?? 0) <= offset) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    return low;
  };
};

/** Pure: reads config text. Answers the config, or every fault found, in line order. */
export const parseConfig = (
  text: string,
): { readonly config: Config } | { readonly faults: readonly ConfigFault[] } => {
  const document = parseDocument(text, {
    prettyErrors: false,
    stringKeys: true,
  });
  const lineAt = lineFinder(text);
  // A warning marks text the parser had to guess at, so it stops the read as an error does.
  const unparsed = [...document.errors, ...document.warnings].map((error) => ({
    line: lineAt(error.pos[0]),
    message: parserMessage(document, error),
  }));
  if (unparsed.length > 0) {
    return { faults: unparsed.toSorted((a, b) => a.line - b.line) };
  }

  const source: Source = { document, faults: [], lineAt };
  // A file with no content is a mapping with no keys.
  const top: Entries | undefined =
    document.contents === null
      ? new Map()
      : entriesOf(
          source,
          valueOf(source, document.contents, 1),
          'The config must be a mapping with "prefix" and "lifecycle".',
        );
  if (top === undefined) {
    return { faults: source.faults };
  }
  refuseUnknownKeys(source, top, ['prefix', 'lifecycle', 'groups', 'tags']);
  const config = {
    prefix: readPrefix(source, top),
    ...readLifecycle(source, top),
    levels: readLevels(source, top),
    tags: readTags(source, top),
  };
  return source.faults.length > 0
    ? { faults: source.faults.toSorted((a, b) => a.line - b.line) }
    : { config };
};

export class ConfigError extends FatalError {
  static override readonly code: string = 'invalid-config';
  override name = 'ConfigError';
  /** The config's path. */
  readonly file: string;
  /** The faults found in the file, in line order. None when the file could not be read. */
  readonly faults: readonly ConfigFault[];

  constructor(
    message: string | readonly string[],
    file: string,
    { faults = [], ...options }: ErrorOptions & { faults?: readonly ConfigFault[] } = {},
  ) {
    super(message, options);
    this.file = file;
    this.faults = faults;
  }
}

/** The system's code for a failed read, such as `ENOENT`. */
export const codeOf = (error: unknown): string =>
  error instanceof Error && 'code' in error ? String(error.code) : 'unknown error';

const configText = async (file: string): Promise<string> => {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    const path = escapeControlCharacters(file);
    const code = codeOf(error);
    throw new ConfigError(
      code === 'ENOENT'
        ? `lif stopped, because there is no config at ${path}. Run \`lif init\` to create it.`
        : `lif stopped, because it cannot read the config at ${path} (${code}). Make it a file you can read, then run the command again.`,
      file,
      { cause: error },
    );
  }
};

/** Reads `<board directory>/config.yaml`. Throws ConfigError when the file is missing, unreadable, or has a fault. */
export const readConfig = async (board: Board): Promise<Config> => {
  const file = join(board.directory, 'config.yaml');
  const answer = parseConfig(await configText(file));
  if ('config' in answer) {
    return answer.config;
  }
  throw new ConfigError(
    [
      `lif stopped, because the config at ${escapeControlCharacters(file)} is not valid. Fix each fault, then run the command again.`,
      ...answer.faults.map(({ line, message }) => `line ${line}: ${message}`),
    ],
    file,
    { faults: answer.faults },
  );
};
