import { describe, expect, test } from 'bun:test';

import { boardWithWorktree, runLif } from './testing';

const boardWithTask = async () => {
  const { primary } = await boardWithWorktree();
  await runLif(primary, ['add', 'Title', '--body', 'Body']);
  return primary;
};

const edit = async (cwd: string, ...args: string[]) => {
  const mock = await runLif(cwd, ['edit', '1', ...args, '--format', 'json']);
  return JSON.parse(mock.stdout.text);
};

describe('lif edit', () => {
  test('changes the title, the body, or both', async () => {
    const board = await boardWithTask();

    expect(await edit(board, '--title', ' New ')).toMatchObject({ body: 'Body', title: 'New' });
    expect(await edit(board, '--body', 'Other')).toMatchObject({ body: 'Other', title: 'New' });
    expect(await edit(board, '--title', 'Both', '--body', '')).toMatchObject({
      body: '',
      position: 1,
      state: 'todo',
      title: 'Both',
    });
  });

  test('reads the body from stdin with "-"', async () => {
    const board = await boardWithTask();

    await runLif(board, ['edit', '1', '--body', '-'], { stdin: 'Piped' });
    const mock = await runLif(board, ['show', '1']);

    expect(mock.stdout.text).toContain('Piped');
  });

  test('prints the task after the change', async () => {
    const board = await boardWithTask();

    const mock = await runLif(board, ['edit', 'lif-1', '--title', 'Changed']);

    expect(mock.stdout.text).toMatch(/^id +lif-1\ntitle +Changed\n/);
  });

  test('refuses an edit with nothing to change, naming the options', async () => {
    const board = await boardWithTask();

    const mock = await runLif(board, ['edit', '1']);

    expect(mock.exitCode).toBe(2);
    expect(mock.stderr.text).toContain('--title');
    expect(mock.stderr.text).toContain('--body');
  });

  test('refuses an empty title', async () => {
    const board = await boardWithTask();

    const mock = await runLif(board, ['edit', '1', '--title', ' ']);

    expect(mock.exitCode).toBe(2);
    expect(mock.stderr.text).toContain('Expected a title that is not empty.');
  });

  test('refuses an ID with no task', async () => {
    const board = await boardWithTask();

    const mock = await runLif(board, ['edit', '7', '--title', 'x']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain('No task lif-7 on this board.');
  });
});
