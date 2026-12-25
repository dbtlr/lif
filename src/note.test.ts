import { describe, expect, test } from 'bun:test';

import { boardWithWorktree, runLif } from './testing';

const boardWithTask = async () => {
  const { primary } = await boardWithWorktree();
  await runLif(primary, ['add', 'Work']);
  return primary;
};

const logOf = async (cwd: string) => {
  const mock = await runLif(cwd, ['show', '1', '--format', 'json']);
  return JSON.parse(mock.stdout.text).log;
};

describe('lif note', () => {
  test('adds an entry with no states, and says to which task', async () => {
    const board = await boardWithTask();

    const mock = await runLif(board, ['note', 'lif-1', '  Found the cause.  ']);

    expect(mock.exitCode).toBe(0);
    expect(mock.stdout.text).toBe('Added a note to lif-1\n');
    expect(await logOf(board)).toEqual([
      { at: expect.any(String), from: null, note: 'Found the cause.', to: null },
    ]);
  });

  test('reads the note from stdin with "-"', async () => {
    const board = await boardWithTask();

    await runLif(board, ['note', '1', '-'], { stdin: 'Line one\nLine two\n' });

    expect(await logOf(board)).toMatchObject([{ note: 'Line one\nLine two' }]);
  });

  test.each(['', '   '])('refuses the empty note %j', async (text) => {
    const board = await boardWithTask();

    const mock = await runLif(board, ['note', '1', text]);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain('The note is empty.');
    expect(await logOf(board)).toEqual([]);
  });

  // A failure here would invite a retry, and the log would hold the note twice.
  test('succeeds with a warning when --fields names a field the task does not hold', async () => {
    const board = await boardWithTask();
    const argv = ['note', '1', 'Found it.', '--format', 'json', '--fields', 'id,status'];

    const mock = await runLif(board, argv);

    expect(mock.exitCode).toBe(0);
    expect(JSON.parse(mock.stdout.text)).toEqual({ id: 'lif-1' });
    expect(mock.stderr.text).toContain('status');
    expect(await logOf(board)).toMatchObject([{ note: 'Found it.' }]);
  });

  test('refuses a task that is not on the board', async () => {
    const board = await boardWithTask();

    const mock = await runLif(board, ['note', '7', 'Hello']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain('No task lif-7 on this board.');
  });
});
