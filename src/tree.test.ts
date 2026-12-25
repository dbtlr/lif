import { describe, expect, test } from 'bun:test';

import { boardWithWorktree, editConfig, runLif } from './testing';

const LEVELS = `groups:
  - { level: initiative, means: "An outcome." }
  - { level: phase, means: "A step toward it." }`;

const board = async () => {
  const { primary } = await boardWithWorktree();
  await editConfig(primary, (text) => text.replace('groups: []', LEVELS));
  return primary;
};

const run = async (cwd: string, ...commands: string[][]) => {
  for (const argv of commands) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each command builds on the last.
    const mock = await runLif(cwd, argv);

    expect(mock.stderr.text).toBe('');
  }
};

const group = (name: string, level: string, parent?: string) => [
  'group',
  'add',
  name,
  '--level',
  level,
  ...(parent === undefined ? [] : ['--in', parent]),
];

const task = (title: string, within?: string) => [
  'add',
  title,
  ...(within === undefined ? [] : ['--group', within]),
];

const finish = (number: string) => [
  ['move', number, 'doing'],
  ['move', number, 'review'],
  ['move', number, 'done'],
];

const tree = async (cwd: string, ...args: string[]): Promise<string> => {
  const mock = await runLif(cwd, ['tree', ...args]);

  expect(mock.stderr.text).toBe('');

  return mock.stdout.text;
};

type Node = { readonly name: string; readonly groups: readonly Node[] };

const names = async (cwd: string, ...args: string[]): Promise<string[]> => {
  const answer = JSON.parse(await tree(cwd, ...args, '--format', 'json'));
  return answer.groups.map((node: Node) => node.name);
};

describe('lif tree', () => {
  test('prints the outline, with progress counted through nested groups', async () => {
    const cwd = await board();
    await run(
      cwd,
      group('Launch', 'initiative'),
      group('Billing', 'phase', 'g1'),
      task('Refund API', 'g2'),
      task('Invoice email', 'g2'),
      task('Fix typo in footer'),
      task('Rename the logo'),
      task('Shipped', 'g2'),
      ['move', '1', 'doing'],
      ...finish('5'),
    );
    await run(cwd, ['move', '4', 'doing'], ['move', '4', 'review']);
    await editConfig(cwd, (text) =>
      text.replace(/^ {4}review:.*\n/m, '').replace(/review(, )?/g, ''),
    );
    await editConfig(cwd, (text) => text.replace('    : [done, doing]\n', ''));

    expect(await tree(cwd)).toBe(
      [
        'lif-g1  Launch (initiative)   1 done, 1 active, 1 open',
        '  lif-g2  Billing (phase)     1 done, 1 active, 1 open',
        '    lif-1  doing  Refund API',
        '    lif-2  todo   Invoice email',
        'No group',
        '  lif-3  todo   Fix typo in footer',
        '  lif-4  review (not in the config)  Rename the logo',
        '',
      ].join('\n'),
    );
    expect(await tree(cwd, '--all')).toContain('    lif-5  done   Shipped\n');
  });

  test('leaves out finished groups and tasks, and keeps empty groups', async () => {
    const cwd = await board();
    await run(
      cwd,
      group('Done', 'initiative'),
      group('Empty', 'initiative'),
      task('Shipped', 'g1'),
      ...finish('1'),
    );

    expect(await tree(cwd)).toBe('lif-g2  Empty (initiative)   no tasks\n');
    expect(await tree(cwd, '--all')).toContain('lif-g1  Done (initiative)    1 done\n');
  });

  test('keeps an empty group in sight inside a group whose tasks are all finished', async () => {
    const cwd = await board();
    await run(
      cwd,
      group('Launch', 'initiative'),
      group('Design', 'phase', 'g1'),
      task('Draft', 'g2'),
      ...finish('1'),
      group('Build', 'phase', 'g1'),
    );

    expect(await tree(cwd)).toBe(
      'lif-g1  Launch (initiative)   1 done\n  lif-g3  Build (phase)       no tasks\n',
    );
  });

  test('sorts groups by their first unfinished task, and the rest by creation', async () => {
    const cwd = await board();
    await run(
      cwd,
      group('Empty', 'initiative'),
      group('Later', 'initiative'),
      group('Sooner', 'initiative'),
      group('Finished', 'initiative'),
      group('Nested', 'phase', 'g3'),
      task('Shipped', 'g2'),
      task('First open', 'g5'),
      task('Second open', 'g2'),
      task('Over', 'g4'),
      ...finish('1'),
      ...finish('4'),
    );

    expect(await names(cwd, '--all')).toEqual(['Sooner', 'Later', 'Empty', 'Finished']);
  });

  test('counts a task whose state the config no longer defines as unfinished', async () => {
    const cwd = await board();
    await run(cwd, group('Kept', 'initiative'), task('Waiting', 'g1'), ['move', '1', 'doing']);
    await editConfig(cwd, (text) =>
      text.replace(/^ {4}doing:.*\n/m, '').replace(/^ {2}moves:\n( {4}.*\n)+/m, ''),
    );

    expect(await tree(cwd)).toContain('Kept (initiative)   1 not in the config\n');
  });

  test('flags a group whose level or parent no longer fits', async () => {
    const cwd = await board();
    await run(cwd, group('Launch', 'initiative'), group('Billing', 'phase', 'g1'));
    await editConfig(cwd, (text) => text.replace('level: initiative', 'level: theme'));

    const printed = await tree(cwd);

    expect(printed).toContain('Launch (initiative, not in the config)');
    expect(printed).toContain('  lif-g2  Billing (phase, needs a parent of level theme)');
  });

  test('shows only the tasks in no group on a board with no levels', async () => {
    const { primary } = await boardWithWorktree();

    expect(await tree(primary)).toBe('');

    await run(primary, task('Alone'));

    expect(await tree(primary)).toBe('No group\n  lif-1  todo  Alone\n');
  });
});
