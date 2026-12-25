import { describe, expect, test } from 'bun:test';

import { boardWithWorktree, editConfig, runLif, snapshot } from './testing';

const run = async (cwd: string, ...argv: string[]): Promise<string> => {
  const mock = await runLif(cwd, argv);

  expect(mock.stderr.text).toBe('');
  expect(mock.exitCode).toBe(0);

  return mock.stdout.text;
};

type Listed = { readonly id: string; readonly position: number };

const listed = async (cwd: string): Promise<Listed[]> =>
  JSON.parse(await run(cwd, 'list', '--all', '--format', 'json'));

/** The IDs of every task, finished ones included, in the order of the board. */
const order = async (cwd: string): Promise<string[]> => {
  const tasks = await listed(cwd);
  return tasks.map(({ id }) => id.replace('lif-', ''));
};

const board = async (titles = ['One', 'Two', 'Three', 'Four']) => {
  const { primary } = await boardWithWorktree();
  for (const title of titles) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- The order of the tasks is what is tested.
    await run(primary, 'add', title);
  }
  return primary;
};

/** Runs a command that must be refused, checks the order is as it was, and answers what it says. */
const refusal = async (cwd: string, ...argv: string[]): Promise<string> => {
  const before = await listed(cwd);
  const mock = await runLif(cwd, argv);

  expect(mock.exitCode).not.toBe(0);
  expect(await listed(cwd)).toEqual(before);

  return mock.stderr.text;
};

describe('lif order', () => {
  test.each([
    { argv: ['3', '--top'], expected: ['3', '1', '2', '4'], said: 'at the top' },
    { argv: ['2', '--bottom'], expected: ['1', '3', '4', '2'], said: 'at the bottom' },
    { argv: ['4', '--before', '2'], expected: ['1', '4', '2', '3'], said: 'before lif-2' },
    { argv: ['1', '--before', 'lif-4'], expected: ['2', '3', '1', '4'], said: 'before lif-4' },
    { argv: ['lif-1', '--after', '3'], expected: ['2', '3', '1', '4'], said: 'after lif-3' },
    { argv: ['4', '--after', '1'], expected: ['1', '4', '2', '3'], said: 'after lif-1' },
  ])('places the task with $argv', async ({ argv, expected, said }) => {
    const cwd = await board();
    const [task] = argv;

    expect(await run(cwd, 'order', ...argv)).toBe(`Put lif-${task.replace('lif-', '')} ${said}\n`);
    expect(await order(cwd)).toEqual([...expected]);
  });

  test.each([
    { argv: ['1', '--top'] },
    { argv: ['4', '--bottom'] },
    { argv: ['2', '--before', '3'] },
    { argv: ['3', '--after', '2'] },
  ])('changes nothing when the task is there already: $argv', async ({ argv }) => {
    const cwd = await board();
    const before = await listed(cwd);

    await run(cwd, 'order', ...argv);

    expect(await listed(cwd)).toEqual(before);
  });

  test('answers the task in its new place as JSON', async () => {
    const cwd = await board();

    const answer = JSON.parse(await run(cwd, 'order', '3', '--top', '--format', 'json'));

    expect(answer).toEqual((await listed(cwd))[0]);
  });

  test('refuses a task beside itself, and a task the board does not have', async () => {
    const cwd = await board();

    expect(await refusal(cwd, 'order', '2', '--before', 'lif-2')).toContain('beside itself');
    expect(await refusal(cwd, 'order', '2', '--after', '2')).toContain('beside itself');
    expect(await refusal(cwd, 'order', '9', '--top')).toContain('No task lif-9');
    expect(await refusal(cwd, 'order', '1', '--before', '9')).toContain('No task lif-9');
    expect(await refusal(cwd, 'order', '9', '--after', '1')).toContain('No task lif-9');
    expect(await refusal(cwd, 'order', '1', '--after', 'nine')).toContain('not a task ID');
  });

  test.each([
    [[]],
    [['--top', '--bottom']],
    [['--top', '--before', '2']],
    [['--before', '2', '--after', '3']],
  ])('refuses a run without exactly one place: %j', async (options) => {
    const cwd = await board();

    expect(await refusal(cwd, 'order', '1', ...options)).not.toBe('');
  });

  test('keeps the place of a task through a finish and a reopening', async () => {
    const cwd = await board();
    await run(cwd, 'order', '3', '--before', '2');

    for (const state of ['doing', 'review', 'done']) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each move builds on the last.
      await run(cwd, 'move', '3', state);
    }
    await run(cwd, 'add', 'Five');

    expect(await order(cwd)).toEqual(['1', '3', '2', '4', '5']);

    await editConfig(cwd, (text) => text.replace('  moves:\n', '  moves:\n    done: [todo]\n'));
    await run(cwd, 'move', '3', 'todo');

    expect(await order(cwd)).toEqual(['1', '3', '2', '4', '5']);
  });

  test('orders finished tasks too, and writes nothing to the log', async () => {
    const cwd = await board();
    await run(cwd, 'move', '4', 'dropped');
    const before = await run(cwd, 'show', '4', '--format', 'json');

    await run(cwd, 'order', '4', '--top');

    expect(await order(cwd)).toEqual(['4', '1', '2', '3']);

    const after = JSON.parse(await run(cwd, 'show', '4', '--format', 'json'));

    expect(after.log).toEqual(JSON.parse(before).log);
  });

  test('leaves every task with a place of its own after runs at once', async () => {
    const cwd = await board();

    await Promise.all([
      run(cwd, 'order', '4', '--top'),
      run(cwd, 'order', '1', '--bottom'),
      run(cwd, 'order', '2', '--after', '3'),
      run(cwd, 'add', 'Five'),
    ]);

    const tasks = await listed(cwd);

    expect(new Set(tasks.map(({ position }) => position)).size).toBe(5);
  });

  test('changes the order of groups in the tree', async () => {
    const cwd = await board([]);
    await editConfig(cwd, (text) =>
      text.replace('groups: []', 'groups:\n  - { level: phase, means: "A step." }'),
    );
    await run(cwd, 'group', 'add', 'Launch', '--level', 'phase');
    await run(cwd, 'group', 'add', 'Billing', '--level', 'phase');
    await run(cwd, 'add', 'One', '--group', 'g1');
    await run(cwd, 'add', 'Two', '--group', 'g2');

    await run(cwd, 'order', '2', '--top');

    const { groups } = JSON.parse(await run(cwd, 'tree', '--format', 'json'));

    expect(groups.map(({ name }: { name: string }) => name)).toEqual(['Billing', 'Launch']);
  });

  test('does not write the config or the checkout', async () => {
    const cwd = await board();
    const before = await snapshot(`${cwd}/.lif`);

    await run(cwd, 'order', '3', '--top');

    expect(await snapshot(`${cwd}/.lif`)).toEqual(before);
  });
});
