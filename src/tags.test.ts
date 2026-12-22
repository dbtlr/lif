import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { boardWithWorktree, editConfig, runLif, snapshot } from './testing';

const knowing =
  (...names: string[]) =>
  (text: string): string =>
    text.replace(
      'tags: {}',
      ['tags:', ...names.map((name) => `  ${name}: { means: "About ${name}." }`)].join('\n'),
    );

/** A board that knows `bug` and `zeta`. */
const boardKnowing = async () => {
  const { primary } = await boardWithWorktree();
  await editConfig(primary, knowing('zeta', 'bug'));
  return primary;
};

const listed = async (cwd: string) => {
  const mock = await runLif(cwd, ['tags', '--format', 'json']);
  return JSON.parse(mock.stdout.text);
};

describe('lif tags', () => {
  test('lists a misspelled known tag as unknown, beside the known tag nobody uses', async () => {
    const { primary } = await boardWithWorktree();
    await editConfig(primary, knowing('bug'));
    await runLif(primary, ['add', 'First']);

    const tagged = await runLif(primary, ['tag', '1', 'bgu']);
    const table = await runLif(primary, ['tags']);

    expect(tagged.exitCode).toBe(0);
    expect(tagged.stderr.text).toBe('');
    expect(table.stdout.text).toMatch(
      /^TAG +TASKS +MEANS\nbgu +1 +\(not in the config\)\nbug +0 +About bug\.\n$/,
    );
  });

  test('counts every task with each tag, finished ones too, sorted by name', async () => {
    const board = await boardKnowing();
    await runLif(board, ['add', 'First', '--tag', 'cli', '--tag', 'bug']);
    await runLif(board, ['add', 'Second', '--tag', 'cli']);
    await runLif(board, ['move', '2', 'dropped']);

    expect(await listed(board)).toEqual([
      { count: 1, known: true, means: 'About bug.', name: 'bug' },
      { count: 2, known: false, means: null, name: 'cli' },
      { count: 0, known: true, means: 'About zeta.', name: 'zeta' },
    ]);
  });

  test('knows a tag once the config defines it, with no change to the database', async () => {
    const { primary } = await boardWithWorktree();
    await runLif(primary, ['add', 'First', '--tag', 'cli']);
    const store = join(primary, '.git', 'lif');
    // SQLite's shared-memory file changes on every open, so only the database is compared.
    const database = async () => {
      const files = await snapshot(store);
      return files.filter((file) => file.startsWith('lif.db '));
    };
    const before = await database();

    expect(await listed(primary)).toEqual([{ count: 1, known: false, means: null, name: 'cli' }]);

    await editConfig(primary, knowing('cli'));

    expect(await listed(primary)).toEqual([
      { count: 1, known: true, means: 'About cli.', name: 'cli' },
    ]);
    expect(await database()).toEqual(before);
  });

  test('lists nothing on a board with no tags', async () => {
    const { primary } = await boardWithWorktree();

    expect(await listed(primary)).toEqual([]);
  });

  test('prints control characters from a meaning as text', async () => {
    const { primary } = await boardWithWorktree();
    await editConfig(primary, (text) =>
      text.replace('tags: {}', String.raw`tags: { bug: { means: "a\e[8mb" } }`),
    );

    const mock = await runLif(primary, ['tags']);

    expect(mock.stdout.text).not.toContain('\u001B[8m');
    expect(mock.stdout.text).toContain(String.raw`a\u001b[8mb`);
  });
});
