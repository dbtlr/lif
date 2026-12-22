import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { processHandle } from '@loomcli/core';

import { boardWithWorktree, runLif } from './testing';

const host = processHandle();

const boardWithTask = async () => {
  const checkouts = await boardWithWorktree();
  await runLif(checkouts.primary, ['add', 'First']);
  return checkouts;
};

const shown = async (cwd: string) => {
  const mock = await runLif(cwd, ['show', '1', '--format', 'json']);
  return JSON.parse(mock.stdout.text);
};

describe('lif tag', () => {
  test('adds tags the config does not define, without a warning, and answers the task', async () => {
    const { primary } = await boardWithTask();

    const mock = await runLif(primary, ['tag', 'lif-1', 'p1', 'bug', '--format', 'json']);

    expect(mock.exitCode).toBe(0);
    expect(mock.stderr.text).toBe('');
    expect(JSON.parse(mock.stdout.text)).toMatchObject({ id: 'lif-1', tags: ['bug', 'p1'] });
  });

  test('prints the task as a record with its tags after the state', async () => {
    const { primary } = await boardWithTask();

    const mock = await runLif(primary, ['tag', '1', 'bug', 'area:cli']);

    expect(mock.stdout.text).toMatch(/^state +todo \(open\)\ntags +area:cli, bug$/m);
  });

  test('keeps one of a tag added twice', async () => {
    const { primary } = await boardWithTask();

    await runLif(primary, ['tag', '1', 'bug', 'bug']);
    const again = await runLif(primary, ['tag', '1', 'bug']);

    expect(again.exitCode).toBe(0);
    expect((await shown(primary)).tags).toEqual(['bug']);
  });

  test('writes no log entry', async () => {
    const { primary } = await boardWithTask();

    await runLif(primary, ['tag', '1', 'bug']);

    expect((await shown(primary)).log).toEqual([]);
  });

  test.each(['two words', 'a,b', '', 'x'.repeat(65)])(
    'refuses %j with the rule, and adds none of the tags',
    async (bad) => {
      const { primary } = await boardWithTask();

      const mock = await runLif(primary, ['tag', '1', 'good', bad]);

      expect(mock.exitCode).toBe(2);
      expect(mock.stderr.text).toContain('A tag is 1 to 64 characters');
      expect((await shown(primary)).tags).toEqual([]);
    },
  );

  test('refuses a task that is not on the board', async () => {
    const { primary } = await boardWithTask();

    const mock = await runLif(primary, ['tag', '9', 'bug']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain('No task lif-9 on this board.');
  });

  test('needs a tag', async () => {
    const { primary } = await boardWithTask();

    const mock = await runLif(primary, ['tag', '1']);

    expect(mock.exitCode).toBe(2);
  });

  // Real processes, so that they contend for the database as separate agents do.
  test('lets two processes add the same tag at once', async () => {
    const { linked, primary, root } = await boardWithTask();
    const main = join(import.meta.dir, 'main.ts');

    const exits = await Promise.all(
      [primary, linked].map(
        (cwd) =>
          host.spawn(process.execPath, [main, 'tag', '1', 'urgent'], {
            cwd,
            env: {
              GIT_CEILING_DIRECTORIES: root,
              GIT_CONFIG_GLOBAL: '/dev/null',
              GIT_CONFIG_NOSYSTEM: '1',
              PATH: host.env.PATH,
            },
          }).exited,
      ),
    );

    expect(
      exits.map((exit) => (exit.kind === 'exited' ? [exit.code, exit.stderr.text] : exit.kind)),
    ).toEqual([
      [0, ''],
      [0, ''],
    ]);
    expect((await shown(primary)).tags).toEqual(['urgent']);
  }, 30_000);
});
