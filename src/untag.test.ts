import { describe, expect, test } from 'bun:test';

import { boardWithWorktree, runLif } from './testing';

const boardWithTags = async () => {
  const { primary } = await boardWithWorktree();
  await runLif(primary, ['add', 'First', '--tag', 'bug', '--tag', 'cli', '--tag', 'p1']);
  return primary;
};

const tagsIn = async (cwd: string) => {
  const mock = await runLif(cwd, ['show', '1', '--format', 'json']);
  return JSON.parse(mock.stdout.text).tags;
};

describe('lif untag', () => {
  test('removes the tags and answers the task', async () => {
    const board = await boardWithTags();

    const mock = await runLif(board, ['untag', '1', 'bug', 'p1', '--format', 'json']);

    expect(mock.exitCode).toBe(0);
    expect(JSON.parse(mock.stdout.text)).toMatchObject({ id: 'lif-1', tags: ['cli'] });
  });

  test('changes nothing for a tag the task does not carry', async () => {
    const board = await boardWithTags();

    const mock = await runLif(board, ['untag', '1', 'absent']);

    expect(mock.exitCode).toBe(0);
    expect(mock.stderr.text).toBe('');
    expect(await tagsIn(board)).toEqual(['bug', 'cli', 'p1']);
  });

  test('leaves the field out of the record when the last tag goes', async () => {
    const board = await boardWithTags();

    const mock = await runLif(board, ['untag', '1', 'bug', 'cli', 'p1']);

    expect(mock.stdout.text).not.toContain('tags');
    expect(await tagsIn(board)).toEqual([]);
  });

  test('refuses text that is not a tag, and removes nothing', async () => {
    const board = await boardWithTags();

    const mock = await runLif(board, ['untag', '1', 'bug', 'a b']);

    expect(mock.exitCode).toBe(2);
    expect(mock.stderr.text).toContain('A tag is 1 to 64 characters');
    expect(await tagsIn(board)).toEqual(['bug', 'cli', 'p1']);
  });

  test('refuses a task that is not on the board', async () => {
    const board = await boardWithTags();

    const mock = await runLif(board, ['untag', '9', 'bug']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain('No task lif-9 on this board.');
  });
});
