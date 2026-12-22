import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { processHandle } from '@loomcli/core';

import { boardWithWorktree, editConfig, runLif } from './testing';

const host = processHandle();

const boardWithTask = async () => {
  const checkouts = await boardWithWorktree();
  await runLif(checkouts.primary, ['add', 'Work']);
  return checkouts;
};

const shown = async (cwd: string) => {
  const mock = await runLif(cwd, ['show', '1', '--format', 'json']);
  return JSON.parse(mock.stdout.text);
};

const withoutReview = (text: string): string =>
  text
    .replace(/ {4}review: \{.*\n/, '')
    .replace('[review, ', '[')
    .replace(/ {4}review: \[.*\n/, '');

describe('lif move', () => {
  test('says which task moved from which state to which', async () => {
    const { linked } = await boardWithTask();

    const mock = await runLif(linked, ['move', 'lif-1', 'doing']);

    expect(mock.exitCode).toBe(0);
    expect(mock.stdout.text).toBe('Moved lif-1 from todo to doing\n');
  });

  test('answers the task after the move, with the state it left', async () => {
    const { primary } = await boardWithTask();

    const mock = await runLif(primary, ['move', '1', 'doing', '--format', 'json']);

    expect(JSON.parse(mock.stdout.text)).toMatchObject({
      from: 'todo',
      id: 'lif-1',
      kind: 'active',
      state: 'doing',
    });
  });

  test('records the note from the option, or from stdin with "-"', async () => {
    const { primary } = await boardWithTask();

    await runLif(primary, ['move', '1', 'doing', '--note', 'Inline.']);
    await runLif(primary, ['move', '1', 'review', '--note', '-'], { stdin: 'One\nTwo\n' });

    expect((await shown(primary)).log).toMatchObject([{ note: 'Inline.' }, { note: 'One\nTwo' }]);
  });

  test.each([
    [['--note', '  '], '', 'The note is empty.'],
    [['--note', '-'], ' \n ', 'The note is empty.'],
  ])('refuses the empty note %j and moves nothing', async (args, stdin, message) => {
    const { primary } = await boardWithTask();

    const mock = await runLif(primary, ['move', '1', 'doing', ...args], { stdin });

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(message);
    expect(await shown(primary)).toMatchObject({ log: [], state: 'todo' });
  });

  test('refuses "--note -" when stdin is a terminal', async () => {
    const { primary } = await boardWithTask();

    const mock = await runLif(primary, ['move', '1', 'doing', '--note', '-'], {
      terminal: { columns: 80, keys: [], rows: 24 },
    });

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain('stdin is a terminal');
    expect(mock.stderr.text).not.toContain('--body');
  });

  test('moves a task out of a state the config no longer defines', async () => {
    const { primary } = await boardWithTask();
    await runLif(primary, ['move', '1', 'doing']);
    await runLif(primary, ['move', '1', 'review']);
    await editConfig(primary, withoutReview);

    const listed = await runLif(primary, ['list']);
    const before = await runLif(primary, ['show', '1']);
    const undefinedTarget = await runLif(primary, ['move', '1', 'review']);
    const moved = await runLif(primary, ['move', '1', 'dropped']);

    expect(listed.stdout.text).toContain('review (not in the config)');
    expect(before.stdout.text).toContain('review (not in the config)');
    expect(undefinedTarget.exitCode).toBe(1);
    expect(undefinedTarget.stderr.text).toContain(
      'No state is named "review". Use one of: todo, doing, done, dropped.',
    );
    expect(moved.stdout.text).toBe('Moved lif-1 from review to dropped\n');
    expect((await shown(primary)).log.at(-1)).toMatchObject({ from: 'review', to: 'dropped' });
  });

  // Real processes, so that they contend for the database as separate agents do.
  test('lets one of two processes that make the same move succeed', async () => {
    const { linked, primary, root } = await boardWithTask();
    const main = join(import.meta.dir, 'main.ts');

    const exits = await Promise.all(
      [primary, linked].map(
        (cwd) =>
          host.spawn(process.execPath, [main, 'move', '1', 'doing'], {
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

    const answers = exits.map((exit) => {
      if (exit.kind !== 'exited') {
        throw new Error('lif did not run');
      }
      return { code: exit.code, stderr: exit.stderr.text };
    });

    expect(answers.map(({ code }) => code).toSorted((a, b) => a - b)).toEqual([0, 1]);
    expect(answers.find(({ code }) => code === 1)?.stderr).toContain(
      'lif-1 is already in the state doing.',
    );
    expect((await shown(primary)).log).toHaveLength(1);
  }, 30_000);

  test('checks the move against the config as it is once the note on stdin has ended', async () => {
    const { primary, root } = await boardWithTask();
    const child = host.spawn(
      process.execPath,
      [join(import.meta.dir, 'main.ts'), 'move', '1', 'dropped', '--note', '-'],
      {
        cwd: primary,
        env: {
          GIT_CEILING_DIRECTORIES: root,
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_NOSYSTEM: '1',
          PATH: host.env.PATH,
        },
        stdin: 'pipe',
      },
    );
    // Long enough for the command to start and wait on its stdin.
    await Bun.sleep(1000);
    await editConfig(primary, (config) =>
      config.replace('todo: [doing, dropped]', 'todo: [doing]'),
    );
    await child.stdin?.write('Out of scope.');
    await child.stdin?.end();
    const exit = await child.exited;

    expect(exit).toMatchObject({ code: 1, kind: 'exited' });
    expect(exit.kind === 'exited' ? exit.stderr.text : '').toContain(
      'lif-1 cannot move from todo to dropped.',
    );
    expect(await shown(primary)).toMatchObject({ log: [], state: 'todo' });
  }, 20_000);
});
