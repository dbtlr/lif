import { describe, expect, test } from 'bun:test';

import { boardWithWorktree, editConfig, runLif } from './testing';

const level = (name: string) => `\n  - { level: ${name}, means: "A ${name}." }`;

const withLevels =
  (...names: string[]) =>
  (text: string): string =>
    text.replace(/^groups:.*(\n {2}- .*)*$/m, `groups:${names.map(level).join('')}`);

const board = async (...names: string[]) => {
  const { primary } = await boardWithWorktree();
  const levels = names.length === 0 ? ['initiative', 'phase', 'slice'] : names;
  await editConfig(primary, withLevels(...levels));
  return primary;
};

/** Runs a command that must succeed and answers its JSON. */
const answer = async (cwd: string, ...argv: string[]) => {
  const mock = await runLif(cwd, [...argv, '--format', 'json']);

  expect(mock.stderr.text).toBe('');

  return JSON.parse(mock.stdout.text);
};

/** Runs a command that must be refused and answers what it says. */
const refusal = async (cwd: string, ...argv: string[]): Promise<string> => {
  const mock = await runLif(cwd, argv);

  expect(mock.exitCode).not.toBe(0);

  return mock.stderr.text;
};

const addGroup = (cwd: string, name: string, ...args: string[]) =>
  runLif(cwd, ['group', 'add', name, ...args]);

/** `g1` Launch, `g2` Billing in it, and `g3` Refunds in that. */
const nested = async (...names: string[]) => {
  const cwd = await board(...names);
  await addGroup(cwd, 'Launch', '--level', 'initiative');
  await addGroup(cwd, 'Billing', '--level', 'phase', '--in', 'g1');
  await addGroup(cwd, 'Refunds', '--level', 'slice', '--in', 'lif-g2');
  return cwd;
};

const show = (cwd: string, group: string) => answer(cwd, 'group', 'show', group);

describe('lif group add', () => {
  test('creates a group under one of the level above, and never reuses a number', async () => {
    const cwd = await board();

    const first = await addGroup(cwd, ' Launch ', '--level', 'initiative');
    await runLif(cwd, ['group', 'remove', 'g1']);
    const second = await addGroup(cwd, 'Again', '--level', 'initiative');
    await addGroup(cwd, 'Billing', '--level', 'phase', '--in', 'g2');

    expect(first.stdout.text).toBe('Created lif-g1\n');
    expect(second.stdout.text).toBe('Created lif-g2\n');
    expect(await show(cwd, 'g3')).toMatchObject({
      level: 'phase',
      name: 'Billing',
      parent: { id: 'lif-g2' },
    });
  });

  test('refuses a nesting and names the level the parent must have', async () => {
    const cwd = await nested();

    const missing = await refusal(cwd, 'group', 'add', 'X', '--level', 'phase');
    const wrong = await refusal(cwd, 'group', 'add', 'X', '--level', 'slice', '--in', 'g1');
    const outermost = await refusal(
      cwd,
      'group',
      'add',
      'X',
      '--level',
      'initiative',
      '--in',
      'g1',
    );

    expect(missing).toContain('level initiative');
    expect(wrong).toContain('level phase');
    expect(outermost).toContain('--in');
    expect((await answer(cwd, 'tree')).groups).toHaveLength(1);
  });

  test('refuses an unknown level with the levels that exist, and an unknown parent', async () => {
    const cwd = await board();

    expect(await refusal(cwd, 'group', 'add', 'X', '--level', 'epic')).toContain(
      'initiative, phase, slice',
    );
    expect(await refusal(cwd, 'group', 'add', 'X', '--level', 'phase', '--in', 'g9')).toContain(
      'No group lif-g9',
    );
  });

  test('refuses every group on a board with no levels', async () => {
    const { primary } = await boardWithWorktree();

    expect(await refusal(primary, 'group', 'add', 'X', '--level', 'phase')).toContain(
      'defines no group levels',
    );
  });

  test('does not read a bare number as a group ID', async () => {
    const cwd = await nested();

    const message = await refusal(cwd, 'group', 'show', '1');

    expect(message).toContain('lif-g12');
    expect(message).toContain('g12');
  });
});

describe('placing a task', () => {
  test('puts a task in one group of any level, changes it, and takes it out', async () => {
    const cwd = await nested();

    await runLif(cwd, ['add', 'One', '--group', 'g1']);

    expect((await answer(cwd, 'show', '1')).group).toEqual({ id: 'lif-g1', name: 'Launch' });

    expect((await answer(cwd, 'edit', '1', '--group', 'lif-g3')).group.id).toBe('lif-g3');
    expect((await answer(cwd, 'list'))[0].group.id).toBe('lif-g3');
    expect((await answer(cwd, 'edit', '1', '--title', 'Still')).group.id).toBe('lif-g3');
    expect((await runLif(cwd, ['show', '1'])).stdout.text).toMatch(/group +lif-g3 {2}Refunds\n/);

    expect((await answer(cwd, 'edit', '1', '--no-group')).group).toBeNull();
    expect((await runLif(cwd, ['show', '1'])).stdout.text).not.toContain('group');
    expect((await answer(cwd, 'show', '1')).log).toEqual([]);
  });

  test('refuses a group that does not exist, and writes nothing', async () => {
    const cwd = await nested();

    expect(await refusal(cwd, 'add', 'One', '--group', 'g9')).toContain('No group lif-g9');
    expect(await answer(cwd, 'list')).toEqual([]);

    await runLif(cwd, ['add', 'Two']);

    expect(await refusal(cwd, 'edit', '1', '--group', 'g9', '--title', 'New')).toContain(
      'No group lif-g9',
    );
    expect((await answer(cwd, 'show', '1')).title).toBe('Two');
    expect(await refusal(cwd, 'edit', '1', '--group', 'g1', '--no-group')).toContain('--no-group');
  });
});

describe('lif group show', () => {
  test('shows the record, nested groups, and tasks, finished ones too', async () => {
    const cwd = await nested();
    await runLif(cwd, ['add', 'Direct', '--group', 'g2']);
    await runLif(cwd, ['add', 'Deep', '--group', 'g3']);
    await runLif(cwd, ['move', '1', 'dropped']);

    const mock = await runLif(cwd, ['group', 'show', 'g2']);
    const json = await show(cwd, 'g2');

    expect(mock.stdout.text).toMatch(
      /^id +lif-g2\nname +Billing\nlevel +phase\nparent +lif-g1 {2}Launch\nprogress +1 open, 1 dropped\n/,
    );
    expect(mock.stdout.text).toContain('groups\n  lif-g3  Refunds (slice)   1 open\n');
    expect(mock.stdout.text).toContain('tasks\n  lif-1  dropped  Direct\n');
    expect(json.progress).toEqual({ active: 0, done: 0, dropped: 1, open: 1, unknown: 0 });
    expect(json.tasks.map((task: { title: string }) => task.title)).toEqual(['Direct']);
  });
});

describe('lif group edit', () => {
  test('changes the name, the parent, or the level', async () => {
    const cwd = await nested();
    await addGroup(cwd, 'Growth', '--level', 'initiative');

    expect(await answer(cwd, 'group', 'edit', 'g2', '--name', 'Money')).toMatchObject({
      name: 'Money',
      parent: { id: 'lif-g1' },
    });
    expect(await answer(cwd, 'group', 'edit', 'g2', '--in', 'g4')).toMatchObject({
      parent: { id: 'lif-g4' },
    });
    expect(await refusal(cwd, 'group', 'edit', 'g2')).toContain('--name');
    expect(await refusal(cwd, 'group', 'edit', 'g3', '--in', 'g1')).toContain('level phase');
    expect(await refusal(cwd, 'group', 'edit', 'g4', '--in', 'g1')).toContain('--in');
  });

  test('refuses an edit that would stop a nested group from fitting, and names it', async () => {
    const cwd = await nested();

    const message = await refusal(cwd, 'group', 'edit', 'g2', '--level', 'initiative');

    expect(message).toContain('lif-g3');
    expect(await show(cwd, 'g2')).toMatchObject({ level: 'phase', parent: { id: 'lif-g1' } });
  });

  test('flags a group that no longer fits an edited config, and repairs it', async () => {
    const cwd = await nested();
    await editConfig(cwd, withLevels('phase', 'slice'));

    // The phase kept a parent, and it is now the outermost level.
    expect(await show(cwd, 'g2')).toMatchObject({ fit: 'wrong-parent', parentLevel: null });
    expect(await show(cwd, 'g1')).toMatchObject({ fit: 'unknown-level' });

    await runLif(cwd, ['add', 'Held', '--group', 'g1']);

    expect((await answer(cwd, 'show', '1')).group.id).toBe('lif-g1');

    expect(await answer(cwd, 'group', 'edit', 'g2', '--level', 'phase')).toMatchObject({
      fit: 'fits',
      parent: null,
    });
  });

  test('refuses a parent beneath the group after levels change places', async () => {
    const cwd = await nested();
    await editConfig(cwd, withLevels('slice', 'phase', 'initiative'));

    const itself = await refusal(cwd, 'group', 'edit', 'g2', '--level', 'slice', '--in', 'g2');
    const beneath = await refusal(cwd, 'group', 'edit', 'g1', '--in', 'g2');

    expect(itself).toContain('--in');
    expect(beneath).toContain('beneath');
    expect((await answer(cwd, 'tree', '--all')).groups).toHaveLength(1);
  });
});

describe('lif group remove', () => {
  test('refuses a group that holds a finished task, teaching both ways out', async () => {
    const cwd = await nested();
    await runLif(cwd, ['add', 'Old', '--group', 'g3']);
    await runLif(cwd, ['move', '1', 'dropped']);

    const message = await refusal(cwd, 'group', 'remove', 'g3');

    expect(message).toContain('lif-1');
    expect(message).toContain('--no-group');
    expect(message).toContain('--force');
  });

  test('with --force puts the tasks in the parent, or in no group, and lists each', async () => {
    const cwd = await nested();
    await runLif(cwd, ['add', 'One', '--group', 'g3']);
    await runLif(cwd, ['add', 'Two', '--group', 'g3']);

    const nestedRemoval = await runLif(cwd, ['group', 'remove', 'g3', '--force']);

    expect(nestedRemoval.stdout.text).toBe(
      'Removed lif-g3\n  lif-1 is now in lif-g2  Billing\n  lif-2 is now in lif-g2  Billing\n',
    );
    expect((await show(cwd, 'g2')).tasks).toMatchObject([{ position: 1 }, { position: 2 }]);

    await addGroup(cwd, 'Alone', '--level', 'initiative');
    await runLif(cwd, ['edit', '1', '--group', 'g4']);
    const outer = await runLif(cwd, ['group', 'remove', 'g4', '--force']);

    expect(outer.stdout.text).toBe('Removed lif-g4\n  lif-1 is now in no group\n');
    expect((await answer(cwd, 'show', '1')).group).toBeNull();
  });

  test('refuses a group that holds groups, even with --force', async () => {
    const cwd = await nested();

    const message = await refusal(cwd, 'group', 'remove', 'g2', '--force');

    expect(message).toContain('lif-g3');
    expect(message).toContain('lif group edit');
    expect(message).toContain('lif group remove');
    expect((await show(cwd, 'g2')).groups).toHaveLength(1);
  });

  test('teaches how to detach a nested group whose level became the outermost', async () => {
    const cwd = await nested();
    await editConfig(cwd, withLevels('phase', 'initiative', 'slice'));

    const message = await refusal(cwd, 'group', 'remove', 'g1');
    const advised = /`(lif group edit lif-g2 --level phase)`/.exec(message)?.[1] ?? '';
    const detached = await runLif(cwd, advised.split(' ').slice(1));
    const removed = await runLif(cwd, ['group', 'remove', 'g1']);

    expect(detached.exitCode).toBe(0);
    expect(removed.exitCode).toBe(0);
  });

  test('teaches --level for a nested group whose level is not in the config', async () => {
    const cwd = await nested();
    await addGroup(cwd, 'Growth', '--level', 'initiative');
    await editConfig(cwd, withLevels('initiative', 'stage', 'slice'));

    const message = await refusal(cwd, 'group', 'remove', 'g1');

    expect(message).toMatch(/lif-g2 .*`--level LEVEL`.*initiative, stage, slice/);

    const placed = await runLif(cwd, ['group', 'edit', 'g2', '--in', 'g4', '--level', 'stage']);
    const removed = await runLif(cwd, ['group', 'remove', 'g1']);

    expect(placed.exitCode).toBe(0);
    expect(removed.exitCode).toBe(0);
  });

  test('teaches only removal for nested groups when the config has no levels', async () => {
    const cwd = await nested();
    await editConfig(cwd, (text) => text.replace(/^groups:.*(\n {2}- .*)*$/m, 'groups: []'));

    const message = await refusal(cwd, 'group', 'remove', 'g1');

    expect(message).toContain('lif-g2');
    expect(message).toContain('lif group remove GROUP');
    expect(message).not.toContain('--in');
  });
});
