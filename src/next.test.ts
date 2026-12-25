import { describe, expect, test } from 'bun:test';

import { boardWithWorktree, editConfig, runLif } from './testing';

const run = async (cwd: string, ...argv: string[]): Promise<string> => {
  const mock = await runLif(cwd, argv);

  expect(mock.stderr.text).toBe('');
  expect(mock.exitCode).toBe(0);

  return mock.stdout.text;
};

const runAll = async (cwd: string, ...commands: string[][]) => {
  for (const argv of commands) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each command builds on the last.
    await run(cwd, ...argv);
  }
};

const board = async () => {
  const { primary } = await boardWithWorktree();
  await editConfig(primary, (text) =>
    text.replace('groups: []', 'groups:\n  - { level: phase, means: "A step." }'),
  );
  await run(primary, 'group', 'add', 'Billing', '--level', 'phase');
  return primary;
};

/** Leaves the config without the state `review`, so a task in it is in an undefined state. */
const dropReview = async (cwd: string) => {
  await editConfig(cwd, (text) =>
    text
      .replace(/^ {4}review:.*\n/m, '')
      .replace(/review(, )?/g, '')
      .replace('    : [done, doing]\n', ''),
  );
};

const nextAnswer = async (cwd: string) => JSON.parse(await run(cwd, 'next', '--format', 'json'));

type Listed = { readonly id: string };

const ids = (tasks: readonly Listed[]): string[] => tasks.map(({ id }) => id);

describe('lif next', () => {
  test('lists the ready tasks and those in an undefined state, under the direction', async () => {
    const cwd = await board();
    await runAll(
      cwd,
      ['add', 'Invoice email', '--group', 'g1'],
      ['add', 'Rename the logo'],
      ['add', 'Fix typo in footer'],
      ['move', '2', 'doing'],
      ['move', '2', 'review'],
      ['direction', '\nShip billing by the end of the month.\nThe rest can wait.'],
    );
    await dropReview(cwd);

    expect(await run(cwd, 'next')).toBe(
      [
        '> Ship billing by the end of the month.',
        '',
        'Ready',
        '  lif-1  Invoice email       Billing',
        '  lif-3  Fix typo in footer',
        'Needs a move to a valid state',
        '  lif-2  Rename the logo     review is not in the config',
        '',
      ].join('\n'),
    );
  });

  test('pads IDs to one width', async () => {
    const cwd = await board();
    for (let number = 1; number <= 10; number += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One task at a time, in order.
      await run(cwd, 'add', 'Task', '--group', 'g1');
    }

    const printed = await run(cwd, 'next');

    expect(printed).toContain('  lif-1   Task  Billing\n');
    expect(printed).toContain('  lif-10  Task  Billing\n');
  });

  test('lists only tasks of kind open, in the order of the board', async () => {
    const cwd = await board();
    await runAll(
      cwd,
      ['add', 'Open'],
      ['add', 'Active'],
      ['add', 'Finished'],
      ['add', 'Dropped'],
      ['add', 'Also open'],
      ['move', '2', 'doing'],
      ['move', '3', 'doing'],
      ['move', '3', 'review'],
      ['move', '3', 'done'],
      ['move', '4', 'dropped'],
      ['order', '5', '--top'],
    );

    const answer = await nextAnswer(cwd);

    expect(ids(answer.ready)).toEqual(['lif-5', 'lif-1']);
    expect(answer.needsMove).toEqual([]);
    expect(await run(cwd, 'next')).toBe('Ready\n  lif-5  Also open\n  lif-1  Open\n');
  });

  test('reads the kind of a state, not its name', async () => {
    const cwd = await board();
    await run(cwd, 'add', 'Waiting its turn');

    await editConfig(cwd, (text) => text.replace(/\btodo\b/g, 'queued'));

    expect(await nextAnswer(cwd)).toMatchObject({ needsMove: [{ id: 'lif-1', state: 'todo' }] });

    await run(cwd, 'move', '1', 'queued');

    expect(ids((await nextAnswer(cwd)).ready)).toEqual(['lif-1']);
  });

  test('gives the whole direction and each task as list gives it', async () => {
    const cwd = await board();
    await runAll(cwd, ['add', 'One', '--group', 'g1'], ['direction', 'First.\nSecond.']);

    expect(await nextAnswer(cwd)).toEqual({
      direction: 'First.\nSecond.',
      needsMove: [],
      ready: JSON.parse(await run(cwd, 'list', '--format', 'json')),
      waiting: [],
    });
  });

  test('says so in one line when there is nothing to list', async () => {
    const cwd = await board();

    expect(await run(cwd, 'next')).toBe('No task is ready.\n');
    expect(await nextAnswer(cwd)).toEqual({
      direction: null,
      needsMove: [],
      ready: [],
      waiting: [],
    });

    await run(cwd, 'direction', 'Ship it');

    expect(await run(cwd, 'next')).toBe('> Ship it\n\nNo task is ready.\n');
  });

  test('cannot send a terminal sequence to a person', async () => {
    const cwd = await board();
    await runAll(
      cwd,
      ['group', 'add', 'Red \u001B[31mgroup', '--level', 'phase'],
      ['add', 'Red \u001B[31mtitle', '--group', 'g2'],
      ['direction', 'Red \u001B[31malert'],
    );

    expect(await run(cwd, 'next')).not.toContain('\u001B');
  });
});
