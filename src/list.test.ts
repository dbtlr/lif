import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';

import { boardWithWorktree, editConfig, runLif } from './testing';

/** A board with one task in each of the named states, titled after it. */
const boardWith = async (...states: string[]) => {
  const { primary } = await boardWithWorktree();
  for (const state of states) {
    // Each add takes the next number, so they run in turn.
    // oxlint-disable-next-line eslint/no-await-in-loop
    await runLif(primary, ['add', `in ${state}`]);
  }
  // The test writes the states, so that it need not walk the moves to reach each one.
  if (states.length > 0) {
    const database = new Database(join(primary, '.git', 'lif', 'lif.db'));
    for (const [index, state] of states.entries()) {
      database.run('UPDATE task SET state = ? WHERE number = ?', [state, index + 1]);
    }
    database.close();
  }
  return primary;
};

const listed = async (cwd: string, ...args: string[]): Promise<string[]> => {
  const mock = await runLif(cwd, ['list', ...args, '--format', 'json']);
  return JSON.parse(mock.stdout.text).map((task: { state: string }) => task.state);
};

const ALL = ['todo', 'doing', 'review', 'done', 'dropped'];

describe('lif list', () => {
  test('leaves out done and dropped tasks by default', async () => {
    const board = await boardWith(...ALL);

    expect(await listed(board)).toEqual(['todo', 'doing', 'review']);
  });

  test('shows every task with --all', async () => {
    const board = await boardWith(...ALL);

    expect(await listed(board, '--all')).toEqual(ALL);
  });

  test('shows the named states', async () => {
    const board = await boardWith(...ALL);

    expect(await listed(board, '--state', 'done', '--state', 'todo')).toEqual(['todo', 'done']);
  });

  test('shows the states of the named kinds', async () => {
    const board = await boardWith(...ALL);

    expect(await listed(board, '--kind', 'active', '--kind', 'dropped')).toEqual([
      'doing',
      'review',
      'dropped',
    ]);
  });

  test('shows a task that matches any named state or kind', async () => {
    const board = await boardWith(...ALL);

    expect(await listed(board, '--state', 'todo', '--kind', 'done')).toEqual(['todo', 'done']);
  });

  test('shows nothing for a kind that no state has', async () => {
    const board = await boardWith('todo');
    await editConfig(board, (text) =>
      text.replace('dropped: { kind: dropped', 'dropped: { kind: done'),
    );

    expect(await listed(board, '--kind', 'dropped')).toEqual([]);
  });

  test('prints a table in the order of the tasks', async () => {
    const board = await boardWith('todo', 'doing');

    const mock = await runLif(board, ['list']);

    expect(mock.stdout.text).toMatch(
      /^ID +STATE +TITLE +TAGS\nlif-1 +todo +in todo *\nlif-2 +doing +in doing *\n$/,
    );
  });

  test('refuses a state the config does not define, naming the states', async () => {
    const board = await boardWith();

    const mock = await runLif(board, ['list', '--state', 'blocked']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(
      'No state is named "blocked". Use one of: todo, doing, review, done, dropped.',
    );
  });

  test.each([
    [['--kind', 'closed'], 'Expected one of: open, active, done, dropped.'],
    [['--all', '--state', 'todo'], '--state'],
    [['--all', '--kind', 'open'], '--kind'],
  ])('refuses %j', async (args, message) => {
    const board = await boardWith();

    const mock = await runLif(board, ['list', ...args]);

    expect(mock.exitCode).toBe(2);
    expect(mock.stderr.text).toContain(message);
  });

  test('shows the tasks that carry the tag', async () => {
    const board = await boardWith('todo', 'doing', 'review');
    await runLif(board, ['tag', '1', 'cli']);
    await runLif(board, ['tag', '3', 'cli', 'bug']);

    expect(await listed(board, '--tag', 'cli')).toEqual(['todo', 'review']);
    expect(await listed(board, '--tag', 'cli', '--tag', 'bug')).toEqual(['review']);
    expect(await listed(board, '--tag', 'cli', '--tag', 'cli')).toEqual(['todo', 'review']);
  });

  test('combines --tag with the state filters', async () => {
    const board = await boardWith('todo', 'doing', 'done');
    for (const id of ['1', '2', '3']) {
      // Each run writes the database, so they run in turn.
      // oxlint-disable-next-line eslint/no-await-in-loop
      await runLif(board, ['tag', id, 'cli']);
    }

    expect(await listed(board, '--tag', 'cli')).toEqual(['todo', 'doing']);
    expect(await listed(board, '--tag', 'cli', '--state', 'doing')).toEqual(['doing']);
    expect(await listed(board, '--tag', 'cli', '--kind', 'done')).toEqual(['done']);
    expect(await listed(board, '--tag', 'cli', '--all')).toEqual(['todo', 'doing', 'done']);
  });

  test('lists nothing for a tag that no task carries', async () => {
    const board = await boardWith('todo');

    const mock = await runLif(board, ['list', '--tag', 'nobody', '--format', 'json']);

    expect(mock.exitCode).toBe(0);
    expect(JSON.parse(mock.stdout.text)).toEqual([]);
  });

  test('refuses a --tag value that is not a tag', async () => {
    const board = await boardWith();

    const mock = await runLif(board, ['list', '--tag', 'two words']);

    expect(mock.exitCode).toBe(2);
    expect(mock.stderr.text).toContain('A tag is 1 to 64 characters');
  });

  test('prints the tags of each task, sorted, in the last column', async () => {
    const board = await boardWith('todo');
    await runLif(board, ['tag', '1', 'cli', 'bug']);

    const mock = await runLif(board, ['list']);

    expect(mock.stdout.text).toMatch(/^lif-1 +todo +in todo +bug, cli$/m);
  });

  test('keeps and marks a task whose state the config no longer defines', async () => {
    const board = await boardWith('review');
    await editConfig(board, (text) =>
      text
        .replace(/ {4}review: \{.*\n/, '')
        .replace('[review, ', '[')
        .replace(/ {4}review: \[.*\n/, ''),
    );

    const table = await runLif(board, ['list']);
    const shown = await runLif(board, ['show', '1']);
    const json = await runLif(board, ['show', '1', '--format', 'json']);

    expect(table.stdout.text).toContain('review (not in the config)');
    expect(shown.stdout.text).toContain('review (not in the config)');
    expect(JSON.parse(json.stdout.text)).toMatchObject({ kind: null, state: 'review' });
  });

  test('stops on an invalid config before it creates the database', async () => {
    const { primary } = await boardWithWorktree();
    await editConfig(primary, () => 'prefix: lif\n');

    const mock = await runLif(primary, ['list']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain('is not valid. Fix each fault');
    await expect(stat(join(primary, '.git', 'lif'))).rejects.toThrow();
  });

  test('prints control characters from a title as text, on a terminal too', async () => {
    const { primary } = await boardWithWorktree();
    await runLif(primary, ['add', 'Safe \u001B[8mhidden\u001B[0m']);

    const piped = await runLif(primary, ['list']);
    const onTerminal = await runLif(primary, ['list'], { terminal: { columns: 100, rows: 30 } });

    for (const mock of [piped, onTerminal]) {
      expect(mock.stdout.text).not.toContain('\u001B[8m');
      expect(mock.stdout.text).toContain(String.raw`Safe \u001b[8mhidden\u001b[0m`);
    }
  });
});
