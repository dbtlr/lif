import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { ConfigError, defaultConfig, parseConfig, readConfig } from './config';
import { temporaryDirectory } from './testing';

const lines = (...text: string[]): string => `${text.join('\n')}\n`;

/** A valid config, one entry per line, so a test can replace a line and read off its number. */
const VALID = [
  'prefix: ab', // 1
  'lifecycle:', // 2
  '  initial: todo', // 3
  '  states:', // 4
  '    todo: { kind: open, means: "Not started." }', // 5
  '    done: { kind: done, means: "Accepted." }', // 6
  '  moves:', // 7
  '    todo: [done]', // 8
];

/** `VALID` with the given 1-based lines replaced. */
const withLines = (replaced: Record<number, string>): string =>
  lines(...VALID.map((line, index) => replaced[index + 1] ?? line));

const faultsOf = (text: string) => {
  const answer = parseConfig(text);
  return 'faults' in answer ? answer.faults : [];
};

/** Expects exactly one fault, on `line`, whose message holds each of `words`. */
const expectFault = (text: string, line: number, ...words: string[]) => {
  const faults = faultsOf(text);

  expect(faults.map((fault) => fault.line)).toEqual([line]);

  for (const word of words) {
    expect(faults[0]?.message).toContain(word);
  }
};

describe('a valid config', () => {
  test.each(['ab', 'task', 'x1', 'true', 'false', 'null'])(
    'includes the default config for prefix %s',
    (prefix) => {
      const answer = parseConfig(defaultConfig(prefix));
      if (!('config' in answer)) {
        throw new Error(JSON.stringify(answer.faults));
      }
      const { config } = answer;

      expect(config.prefix).toBe(prefix);
      expect(config.initial).toBe('todo');
      expect([...config.states.values()].map(({ kind, name }) => [name, kind])).toEqual([
        ['todo', 'open'],
        ['doing', 'active'],
        ['review', 'active'],
        ['done', 'done'],
        ['dropped', 'dropped'],
      ]);
      expect(config.states.get('todo')?.means).toBe('Defined and not started.');
      expect([...config.moves]).toEqual([
        ['todo', ['doing', 'dropped']],
        ['doing', ['review', 'todo', 'dropped']],
        ['review', ['done', 'doing']],
      ]);
    },
  );

  test.each(['>', '|'])('trims a means written as a %s block', (style) => {
    const answer = parseConfig(
      lines(
        ...VALID.slice(0, 5),
        '    done:',
        '      kind: done',
        `      means: ${style}`,
        '        Accepted.',
        'tags:',
        '  bug:',
        `    means: ${style}`,
        '      It broke.',
      ),
    );

    expect('config' in answer && answer.config.states.get('done')?.means).toBe('Accepted.');
    expect('config' in answer && answer.config.tags.get('bug')?.means).toBe('It broke.');
  });

  test('needs no moves', () => {
    const answer = parseConfig(lines(...VALID.slice(0, 6)));

    expect('config' in answer && answer.config.moves.size).toBe(0);
  });

  test('follows an alias to its anchor', () => {
    const answer = parseConfig(
      withLines({
        5: '    todo: &first { kind: open, means: "Not started." }',
        6: '    done: *first',
      }),
    );

    expect('config' in answer && answer.config.states.get('done')?.kind).toBe('open');
  });

  test('reads the group levels, outermost first', () => {
    const answer = parseConfig(
      lines(
        ...VALID,
        'groups:',
        '  - { level: initiative, means: "An outcome." }',
        '  - { level: phase, means: "A step." }',
      ),
    );

    expect('config' in answer && answer.config.levels).toEqual([
      { means: 'An outcome.', name: 'initiative' },
      { means: 'A step.', name: 'phase' },
    ]);
  });

  test.each(['', 'groups:', 'groups: []'])('has a flat board with %j', (line) => {
    const answer = parseConfig(lines(...VALID, line));

    expect('config' in answer && answer.config.levels).toEqual([]);
  });
});

describe('YAML that does not parse', () => {
  test('reports a syntax error on its line', () => {
    const faults = faultsOf(lines('prefix: ab', 'lifecycle: [', 'groups: []'));

    expect(faults[0]?.line).toBe(3);
    expect(faults[0]?.message).not.toBe('');
  });

  test('names a key written twice', () => {
    expectFault(`${lines(...VALID)}prefix: cd\n`, 9, '"prefix"', 'twice');
  });

  test('stops at the parser errors', () => {
    expectFault(lines('nope: 1', 'nope: 2'), 2, '"nope"');
  });

  test('refuses a second document', () => {
    expectFault(`${lines(...VALID)}---\nprefix: cd\n`, 9, 'one YAML document');
  });

  test('refuses a tag it cannot resolve', () => {
    expectFault(withLines({ 1: 'prefix: !nope ab' }), 1, '!nope');
  });

  test('refuses a key that is not text', () => {
    expectFault(`${lines(...VALID)}? [a]\n: 1\n`, 9, 'key');
  });
});

describe('an unknown key', () => {
  test.each([
    ['at the top level', `${lines(...VALID)}colour: red\n`, 9, 'prefix, lifecycle, groups, tags'],
    ['under lifecycle', `${lines(...VALID)}  colour: red\n`, 9, 'initial, states, moves'],
    [
      'under a state',
      withLines({ 6: '    done: { kind: done, means: "Accepted.", colour: red }' }),
      6,
      'kind, means',
    ],
  ])('%s is refused with the keys allowed there', (_, text, line, allowed) => {
    expectFault(text, line, '"colour"', allowed);
  });
});

describe('the prefix', () => {
  test('is required', () => {
    expectFault(lines(...VALID.slice(1)), 1, 'prefix');
  });

  test.each(['Ab', '1a', 'abcdefghijk', 'a-b', '3', 'true', '[ab]'])('cannot be %s', (prefix) => {
    expectFault(withLines({ 1: `prefix: ${prefix}` }), 1, '1 to 10 characters');
  });
});

describe('the lifecycle', () => {
  test('is required', () => {
    expectFault(lines('prefix: ab'), 1, 'lifecycle');
  });

  test('is required in an empty file, with the prefix', () => {
    expect(faultsOf('').map((fault) => fault.line)).toEqual([1, 1]);
  });

  test('cannot sit in a config that is not a mapping', () => {
    expectFault(lines('- prefix'), 1, 'mapping');
  });

  test('is a mapping', () => {
    expectFault(lines('prefix: ab', 'lifecycle: todo'), 2, 'lifecycle', 'mapping');
  });

  test('needs states', () => {
    expectFault(lines('prefix: ab', 'lifecycle:', '  initial: todo'), 2, 'states');
  });

  test('has states as a mapping', () => {
    expectFault(
      lines('prefix: ab', 'lifecycle:', '  initial: todo', '  states: [todo]'),
      4,
      'states',
      'mapping',
    );
  });

  test('has at least one state', () => {
    expectFault(
      lines('prefix: ab', 'lifecycle:', '  initial: todo', '  states: {}'),
      4,
      'at least one state',
    );
  });
});

describe('a state', () => {
  test.each(['Todo', '1st', 'to do', `a${'b'.repeat(32)}`])('cannot be named %s', (name) => {
    expectFault(
      `${lines(...VALID.slice(0, 6))}    ${name}: { kind: open, means: "x" }\n`,
      7,
      `"${name}"`,
    );
  });

  test('is a mapping', () => {
    expectFault(withLines({ 6: '    done: finished' }), 6, '"done"', 'mapping');
  });

  test.each([
    ['is missing', '    done: { means: "Accepted." }'],
    ['is unknown', '    done: { kind: closed, means: "Accepted." }'],
    ['is not text', '    done: { kind: 3, means: "Accepted." }'],
  ])('is refused when its kind %s', (_, line) => {
    expectFault(withLines({ 6: line }), 6, '"done"', 'open, active, done, dropped');
  });

  test.each([
    ['is missing', '    done: { kind: done }'],
    ['is empty', '    done: { kind: done, means: "" }'],
    ['is blank', '    done: { kind: done, means: "  " }'],
    ['is not text', '    done: { kind: done, means: 3 }'],
  ])('is refused when its means %s', (_, line) => {
    expectFault(withLines({ 6: line }), 6, '"done"', 'means', 'sentence');
  });

  test('reports the line of the offending value', () => {
    const text = withLines({ 6: '    done:\n      kind: done\n      means: 3' });

    expectFault(text, 8, 'means');
  });
});

describe('the initial state', () => {
  test('is required', () => {
    expectFault(withLines({ 3: '  # none' }), 2, 'initial');
  });

  test('is a state name', () => {
    expectFault(withLines({ 3: '  initial: [todo]' }), 3, 'initial', 'name of a state');
  });

  test('is defined', () => {
    expectFault(withLines({ 3: '  initial: later' }), 3, '"later"', 'todo, done');
  });

  test('may have any kind', () => {
    expect(parseConfig(withLines({ 3: '  initial: done' }))).toHaveProperty('config');
  });
});

describe('a move', () => {
  test.each([
    ['moves as a list', { 7: '  moves: [todo]', 8: '' }, 7, ['moves', 'mapping']],
    ['moves left empty', { 8: '' }, 7, ['moves', 'mapping']],
    ['targets that are not a list', { 8: '    todo: done' }, 8, ['"todo"', 'list']],
    ['a target that is not text', { 8: '    todo: [3]' }, 8, ['"todo"', 'name of a state']],
    ['an undefined source', { 8: '    later: [done]' }, 8, ['"later"', 'todo, done']],
    ['an undefined target', { 8: '    todo: [later]' }, 8, ['"later"', 'todo, done']],
    ['a target equal to its source', { 8: '    todo: [todo]' }, 8, ['"todo"', 'itself']],
    ['a target listed twice', { 8: '    todo: [done, done]' }, 8, ['"done"', 'twice']],
  ])('refuses %s', (_, replaced, line, words) => {
    expectFault(withLines(replaced), line, ...words);
  });

  test('reports the line of the offending target', () => {
    expectFault(withLines({ 8: '    todo:\n      - done\n      - later' }), 10, '"later"');
  });
});

describe('an alias with no anchor', () => {
  test('is refused', () => {
    expectFault(withLines({ 3: '  initial: *nope' }), 3, '"nope"');
  });
});

test('answers every fault in one pass, in line order', () => {
  const text = withLines({
    1: 'prefix: AB',
    3: '  initial: later',
    6: '    done: { kind: closed, means: "Accepted." }',
  });

  expect(faultsOf(text).map((fault) => fault.line)).toEqual([1, 3, 6]);
});

test('escapes control characters it repeats from the file', () => {
  const [fault] = faultsOf(`${lines(...VALID)}"a\\nb": 1\n`);

  expect(fault?.message).toContain(String.raw`a\u000ab`);
});

const tagsOf = (text: string) => {
  const answer = parseConfig(text);
  return 'config' in answer ? [...answer.config.tags.values()] : undefined;
};

/** `VALID`, then a `tags` mapping whose first entry is on line 10. */
const withTags = (...entries: string[]): string => lines(...VALID, 'tags:', ...entries);

describe('known tags', () => {
  test('are read in the order of the file', () => {
    const text = withTags(
      '  p1: { means: "Do before anything unmarked." }',
      '  bug: { means: "Something that worked and no longer does." }',
    );

    expect(tagsOf(text)).toEqual([
      { means: 'Do before anything unmarked.', name: 'p1' },
      { means: 'Something that worked and no longer does.', name: 'bug' },
    ]);
  });

  test.each([
    ['an empty mapping', `${lines(...VALID)}tags: {}\n`],
    ['no key', lines(...VALID)],
    ['the default config', defaultConfig('ab')],
  ])('are none with %s', (_, text) => {
    expect(tagsOf(text)).toEqual([]);
  });

  test.each(['[bug]', 'bug', '3', ''])('refuses %j as the value of tags', (value) => {
    expectFault(`${lines(...VALID)}tags: ${value}\n`, 9, '"tags"', 'mapping');
  });

  test.each(['to do', 'a,b', 'x'.repeat(65)])('refuses the key %j, which is not a tag', (key) => {
    expectFault(withTags(`  "${key}": { means: "x" }`), 10, `"${key}"`, 'is not a tag', 'comma');
  });

  test('refuses a tag whose value is not a mapping', () => {
    expectFault(withTags('  bug: Broken.'), 10, '"bug"', 'mapping');
  });

  test.each([
    ['is missing', '  bug: {}'],
    ['is empty', '  bug: { means: "" }'],
    ['is blank', '  bug: { means: "  " }'],
    ['is not text', '  bug: { means: 3 }'],
  ])('refuses a tag whose means %s', (_, entry) => {
    expectFault(withTags(entry), 10, '"bug"', 'means', 'sentence');
  });

  test('refuses another key under a tag', () => {
    expectFault(
      withTags('  bug:', '    means: "Broken."', '    colour: red'),
      12,
      '"colour"',
      'means',
    );
  });

  test('are checked in the same pass as the lifecycle, and answered in line order', () => {
    const text = `${withLines({ 3: '  initial: later' })}tags:\n  bug: {}\n`;

    expect(faultsOf(text).map((fault) => fault.line)).toEqual([3, 10]);
  });
});

/** A board directory in a temporary directory, with `config.yaml` when `text` is given. */
const boardWith = async (text?: string) => {
  const directory = join(await temporaryDirectory(), '.lif');
  await mkdir(directory);
  const file = join(directory, 'config.yaml');
  if (text !== undefined) {
    await writeFile(file, text);
  }
  const database = join(directory, 'lif.db');
  return { board: { database, databaseHome: database, directory, exists: true }, file };
};

const failureOf = async (promise: Promise<unknown>): Promise<ConfigError> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ConfigError) {
      return error;
    }
    throw error;
  }
  throw new Error('nothing was thrown');
};

describe('reading the config of a board', () => {
  test('answers a valid config', async () => {
    const { board } = await boardWith(defaultConfig('ab'));

    const config = await readConfig(board);

    expect(config.prefix).toBe('ab');
  });

  test('names the file and every fault of an invalid one', async () => {
    const { board, file } = await boardWith(withLines({ 1: 'prefix: AB', 3: '  initial: later' }));

    const failure = await failureOf(readConfig(board));

    expect(failure.message).toContain(file);
    expect(failure.message).toMatch(/^line 1: .*prefix/im);
    expect(failure.message).toMatch(/^line 3: .*"later"/m);
    expect(ConfigError.code).toBe('invalid-config');
  });

  test('names a missing file', async () => {
    const { board, file } = await boardWith();

    const failure = await failureOf(readConfig(board));

    expect(failure.message).toContain(file);
    expect(failure.message).toContain('`lif init`');
  });

  test('names a file it cannot read', async () => {
    const { board, file } = await boardWith();
    await mkdir(file);

    const failure = await failureOf(readConfig(board));

    expect(failure.message).toContain(file);
    expect(failure.message).toContain('EISDIR');
  });
});

describe('the line of a fault', () => {
  test('is the line of an empty item, not of the list it is in', () => {
    const text = lines(...VALID.slice(0, 7), '    todo:', '      - done', '      - # review');

    expectFault(text, 10, 'moves from "todo"');
  });

  test('is the line of a key with no text', () => {
    expectFault(lines(...VALID, ': x'), 9, 'Unknown key ""');
    expectFault(
      lines(...VALID.slice(0, 6), '    : { kind: open, means: "No name." }'),
      7,
      'is not a state name',
    );
  });

  test('counts the lines of a multi-line string that follows a syntax error', () => {
    const faults = faultsOf(lines('prefix: ab', '}', 'tags: "a', '  b', '  c"', '---', 'x: 1'));

    expect(faults.at(-1)).toEqual({
      line: 6,
      message: expect.stringContaining('one YAML document'),
    });
  });
});

describe('the refusal of an undefined state', () => {
  test('offers only names that are state names', () => {
    const text = lines(
      'prefix: ab',
      'lifecycle:',
      '  initial: doing',
      '  states:',
      '    todo: { kind: open, means: "Not started." }',
      '    To Do: { kind: open, means: "Not started." }',
    );
    const [undefinedState, badName] = faultsOf(text);

    expect(undefinedState).toEqual({
      line: 3,
      message: 'No state is named "doing". Use one of: todo.',
    });
    expect(badName?.message).toContain('"To Do" is not a state name');
  });

  test('offers nothing when no state has a valid name', () => {
    const [undefinedState] = faultsOf(
      withLines({ 5: '    Todo: { kind: open, means: "x" }', 6: '', 7: '', 8: '' }),
    );

    expect(undefinedState).toEqual({ line: 3, message: 'No state is named "todo".' });
  });
});

describe('a fault in the group levels', () => {
  const withGroups = (...items: string[]) => lines(...VALID, 'groups:', ...items);

  test.each([
    ['a value that is not a list', `${lines(...VALID)}groups: 3\n`, 9, '"groups"'],
    ['an item that is not a mapping', withGroups('  - phase'), 10, '"level"'],
    ['a missing level', withGroups('  - { means: "A step." }'), 10, '"level"'],
    ['a bad name', withGroups('  - { level: Phase, means: "A step." }'), 10, '"Phase"'],
    ['a missing means', withGroups('  - { level: phase }'), 10, '"means"'],
    ['an unknown key', withGroups('  - { level: phase, means: a, x: 1 }'), 10, '"x"'],
    [
      'a repeated level',
      withGroups('  - { level: phase, means: a }', '  - { level: phase, means: b }'),
      11,
      'twice',
    ],
  ])('reports %s on its line', (_, text, line, word) => {
    expectFault(text, line, word);
  });

  test('reports every fault at once', () => {
    expect(faultsOf(withGroups('  - { level: A }', '  - 3')).map(({ line }) => line)).toEqual([
      10, 10, 11,
    ]);
  });
});
