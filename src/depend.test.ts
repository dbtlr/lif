import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { processHandle } from '@loomcli/core';

import { boardWithWorktree, editConfig, runLif, snapshot } from './testing';

const host = processHandle();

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

const answer = async (cwd: string, ...argv: string[]) =>
  JSON.parse(await run(cwd, ...argv, '--format', 'json'));

/** Runs a command that must be refused, checks that nothing changed, and answers what it says. */
const refusal = async (cwd: string, ...argv: string[]): Promise<string> => {
  const read = async () => [
    await answer(cwd, 'list', '--all'),
    await Promise.all(['1', '2', '3'].map((id) => answer(cwd, 'show', id))),
  ];
  const before = await read();
  const mock = await runLif(cwd, argv);

  expect(mock.exitCode).toBe(1);
  expect(await read()).toEqual(before);

  return mock.stderr.text.replaceAll(/\s+/g, ' ');
};

/** A board with tasks 1, 2, and 3, all in `todo`, task 1 in one group and the others in another. */
const boardOfThree = async () => {
  const checkouts = await boardWithWorktree();
  const { primary } = checkouts;
  await editConfig(primary, (text) =>
    text.replace('groups: []', 'groups:\n  - { level: phase, means: "A step." }'),
  );
  await runAll(
    primary,
    ['group', 'add', 'Billing', '--level', 'phase'],
    ['group', 'add', 'Accounts', '--level', 'phase'],
    ['add', 'Refund button', '--group', 'g1'],
    ['add', 'Refund API', '--group', 'g2'],
    ['add', 'Ledger', '--group', 'g2'],
  );
  return checkouts;
};

const board = async () => {
  const { primary } = await boardOfThree();
  return primary;
};

const finish = (id: string) => [
  ['move', id, 'doing'],
  ['move', id, 'review'],
  ['move', id, 'done'],
];

/** Leaves the config without the state `review`, so a task in it is in an undefined state. */
const dropReview = async (cwd: string) => {
  await editConfig(cwd, (text) =>
    text
      .replace(/^ {4}review:.*\n/m, '')
      .replace(/review(, )?/g, '')
      .replace('    : [done, doing]\n', ''),
  );
};

type Ref = { readonly id: string; readonly unmet?: string | null };

const ids = (tasks: readonly Ref[]): string[] => tasks.map(({ id }) => id);

const stateOf = async (cwd: string, id: string): Promise<string> => {
  const task = await answer(cwd, 'show', id);
  return task.state;
};

describe('lif depend and lif undepend', () => {
  test('records that one task waits on another, and lets it be taken back', async () => {
    const cwd = await board();

    expect(await run(cwd, 'depend', '1', '2')).toBe('lif-1 depends on lif-2\n');

    await run(cwd, 'depend', '1', 'lif-3');

    expect(ids((await answer(cwd, 'show', '1')).dependencies)).toEqual(['lif-2', 'lif-3']);

    expect(await run(cwd, 'undepend', '1', '2')).toBe('lif-1 does not depend on lif-2\n');
    expect(ids((await answer(cwd, 'show', '1')).dependencies)).toEqual(['lif-3']);
  });

  test('writes nothing for a dependency that is there, or one that is not', async () => {
    const { primary } = await boardOfThree();
    await run(primary, 'depend', '1', '2');
    const database = new Database(join(primary, '.git', 'lif', 'lif.db'));
    const version = () => database.query('PRAGMA data_version').get();
    const before = version();

    expect(await run(primary, 'depend', '1', '2')).toBe('lif-1 depends on lif-2\n');
    expect(await run(primary, 'undepend', '2', '3')).toBe('lif-2 does not depend on lif-3\n');
    expect(version()).toEqual(before);

    database.close();
  });

  test('refuses a task that waits on itself', async () => {
    const cwd = await board();

    expect(await refusal(cwd, 'depend', '1', '1')).toContain('lif-1 cannot depend on itself');
  });

  test('refuses a cycle and names the chain it would close', async () => {
    const cwd = await board();
    await runAll(cwd, ['depend', '2', '3'], ['depend', '3', '1']);

    expect(await refusal(cwd, 'depend', '1', '2')).toContain('lif-1 -> lif-2 -> lif-3 -> lif-1');

    // The advice: remove one in the chain, then add the new one.
    await runAll(cwd, ['undepend', '3', '1'], ['depend', '1', '2']);
  });

  test.each([
    { argv: ['depend', '9', '1'] },
    { argv: ['depend', '1', '9'] },
    { argv: ['undepend', '1', '9'] },
  ])('refuses $argv for a task that is not there', async ({ argv }) => {
    const cwd = await board();

    expect(await refusal(cwd, ...argv)).toContain('No task lif-9 on this board');
  });
});

describe('lif next with dependencies', () => {
  test('offers only what is ready, and lists what waits', async () => {
    const cwd = await board();
    await runAll(cwd, ['depend', '1', '2'], ['depend', '1', '3']);

    expect(await run(cwd, 'next')).toBe(
      [
        'Ready',
        '  lif-2  Refund API     Accounts',
        '  lif-3  Ledger         Accounts',
        'Waiting',
        '  lif-1  Refund button  waits on lif-2, lif-3',
        '',
      ].join('\n'),
    );

    await runAll(cwd, ...finish('2'), ...finish('3'));

    expect(ids((await answer(cwd, 'next')).ready)).toEqual(['lif-1']);
    expect((await answer(cwd, 'next')).waiting).toEqual([]);
  });

  test('says why each unmet task is unmet', async () => {
    const cwd = await board();
    await runAll(
      cwd,
      ['depend', '1', '2'],
      ['depend', '1', '3'],
      ['move', '2', 'dropped'],
      ['move', '3', 'doing'],
      ['move', '3', 'review'],
    );
    await dropReview(cwd);

    const { needsMove, ready, waiting } = await answer(cwd, 'next');

    expect(ready).toEqual([]);
    expect(ids(needsMove)).toEqual(['lif-3']);
    expect(waiting).toMatchObject([
      {
        id: 'lif-1',
        waitsOn: [
          { id: 'lif-2', unmet: 'dropped' },
          { id: 'lif-3', unmet: 'unknown-state' },
        ],
      },
    ]);
  });

  test('keeps a task in an undefined state under its own section, whatever it waits on', async () => {
    const cwd = await board();
    await runAll(cwd, ['move', '1', 'doing'], ['move', '1', 'review'], ['depend', '1', '2']);
    await dropReview(cwd);

    const { needsMove, waiting } = await answer(cwd, 'next');

    expect(ids(needsMove)).toEqual(['lif-1']);
    expect(waiting).toEqual([]);
  });
});

describe('starting work on a task that waits', () => {
  test('is refused, names the unmet tasks, and teaches ways that work', async () => {
    const cwd = await board();
    await run(cwd, 'depend', '1', '2');

    const said = await refusal(cwd, 'move', '1', 'doing', '--note', 'Starting.');

    expect(said).toContain('it waits on lif-2 (todo). Nothing was written.');
    expect(said).toContain('`lif undepend lif-1 lif-2`');

    await runAll(cwd, ...finish('2'), ['move', '1', 'doing']);
  });

  test('asks for the ID when several are unmet', async () => {
    const cwd = await board();
    await runAll(cwd, ['depend', '1', '2'], ['depend', '1', '3']);

    const said = await refusal(cwd, 'move', '1', 'doing');

    expect(said).toContain('lif-2 (todo), lif-3 (todo)');
    expect(said).toContain('`lif undepend lif-1 ID`');
  });

  test('is refused while a dependency is dropped, until it is removed', async () => {
    const cwd = await board();
    await runAll(cwd, ['depend', '1', '2'], ['move', '2', 'dropped']);

    const said = await refusal(cwd, 'move', '1', 'doing');

    expect(said).toContain('dropped, which does not count as done');
    // Nothing can leave `dropped`, so finishing it is not advised.
    expect(said).not.toContain('Finish');

    await runAll(cwd, ['undepend', '1', '2'], ['move', '1', 'doing']);
  });

  test('is refused while a dependency is in an undefined state, and says so', async () => {
    const cwd = await board();
    await runAll(cwd, ['move', '2', 'doing'], ['move', '2', 'review'], ['depend', '1', '2']);
    await dropReview(cwd);

    expect(await refusal(cwd, 'move', '1', 'doing')).toContain(
      'review, which is not in the config',
    );

    await runAll(cwd, ['move', '2', 'done'], ['move', '1', 'doing']);
  });

  test('does not check a task in an undefined state', async () => {
    const cwd = await board();
    await runAll(cwd, ['move', '1', 'doing'], ['move', '1', 'review'], ['depend', '1', '2']);
    await dropReview(cwd);

    await run(cwd, 'move', '1', 'doing');
  });

  test('checks a reopened task and a task taken up again after a drop', async () => {
    const cwd = await board();
    await editConfig(cwd, (text) =>
      text.replace(
        'review: [done, doing]',
        'review: [done, doing]\n    done: [doing]\n    dropped: [doing]',
      ),
    );
    await runAll(cwd, ...finish('1'), ['move', '3', 'dropped']);
    await runAll(cwd, ['depend', '1', '2'], ['depend', '3', '2']);

    expect(await refusal(cwd, 'move', '1', 'doing')).toContain('waits on lif-2');
    expect(await refusal(cwd, 'move', '3', 'doing')).toContain('waits on lif-2');
  });

  test('advises finishing only a task that the lifecycle lets reach done', async () => {
    const cwd = await board();
    await editConfig(cwd, (text) =>
      text.replace('doing: [review, todo, dropped]', 'doing: [todo, dropped]'),
    );
    await run(cwd, 'depend', '1', '2');

    const said = await refusal(cwd, 'move', '1', 'doing');

    expect(said).not.toContain('Finish');
    expect(said).toContain('`lif undepend lif-1 lif-2`');
  });

  test('leaves moves between active states, and from open to done, free', async () => {
    const cwd = await board();
    await editConfig(cwd, (text) =>
      text.replace('todo: [doing, dropped]', 'todo: [doing, dropped, done]'),
    );
    await runAll(cwd, ['move', '1', 'doing'], ['depend', '1', '2'], ['depend', '3', '2']);

    await runAll(cwd, ['move', '1', 'review'], ['move', '1', 'doing'], ['move', '3', 'done']);
  });

  test('says that a listed move is refused too', async () => {
    const cwd = await board();
    await run(cwd, 'depend', '1', '2');

    expect(await refusal(cwd, 'move', '1', 'done')).toContain(
      'A move to doing is refused while it waits on lif-2.',
    );
  });
});

describe('a task that waits, as lif tree and lif show print it', () => {
  test('is flagged in the tree while it is unfinished', async () => {
    const cwd = await board();
    await runAll(
      cwd,
      ['move', '1', 'doing'],
      ['depend', '1', '2'],
      ['depend', '1', '3'],
      ['move', '2', 'dropped'],
    );

    const printed = await run(cwd, 'tree');

    expect(printed).toContain('Refund button  (waits on lif-2 dropped, lif-3)\n');
    expect(printed).not.toContain('Ledger (');
    expect((await answer(cwd, 'tree')).groups[0].tasks[0].waitsOn).toMatchObject([
      { id: 'lif-2', unmet: 'dropped' },
      { id: 'lif-3', unmet: 'not-done' },
    ]);
    expect(await run(cwd, 'group', 'show', 'g1')).toContain('(waits on lif-2 dropped, lif-3)');

    await run(cwd, 'move', '1', 'dropped');

    expect(await run(cwd, 'tree', '--all')).not.toContain('waits on');
  });

  test('names an undefined state in the tree', async () => {
    const cwd = await board();
    await runAll(cwd, ['move', '2', 'doing'], ['move', '2', 'review'], ['depend', '1', '2']);
    await dropReview(cwd);

    expect(await run(cwd, 'tree')).toContain('(waits on lif-2 not in the config)');
  });

  test('has every dependency in lif show, with the unmet ones marked', async () => {
    const cwd = await board();
    await runAll(cwd, ['depend', '1', '2'], ['depend', '1', '3'], ...finish('3'));

    expect(await run(cwd, 'show', '1')).toMatch(
      /\ndependencies\n {2}lif-2 {2}todo {2}Refund API {2}unmet\n {2}lif-3 {2}done {2}Ledger\n$/,
    );
    expect((await answer(cwd, 'show', '1')).dependencies).toEqual([
      { id: 'lif-2', kind: 'open', state: 'todo', title: 'Refund API', unmet: 'not-done' },
      { id: 'lif-3', kind: 'done', state: 'done', title: 'Ledger', unmet: null },
    ]);
    expect((await answer(cwd, 'show', '2')).dependencies).toEqual([]);
  });

  test('cannot send a terminal sequence to a person', async () => {
    const cwd = await board();
    await runAll(cwd, ['add', 'Red \u001B[31mtitle'], ['depend', '1', '4']);

    expect(await run(cwd, 'show', '1')).not.toContain('\u001B');
  });
});

describe('data that holds a cycle', () => {
  test('is still read, and work on it still ends', async () => {
    const { primary } = await boardOfThree();
    await run(primary, 'depend', '1', '2');
    const database = new Database(join(primary, '.git', 'lif', 'lif.db'));
    database.run('INSERT INTO dependency (task, on_task) VALUES (2, 1)');
    database.close();

    await runAll(primary, ['next'], ['tree'], ['show', '1'], ['depend', '3', '1']);

    expect(await refusal(primary, 'depend', '1', '3')).toContain('lif-1 -> lif-3 -> lif-1');
  });
});

describe('dependencies with runs at once', () => {
  const main = join(import.meta.dir, 'main.ts');

  // Real processes, so that they contend for the database as separate agents do.
  const spawnAll = async (root: string, runs: readonly (readonly [string, string[]])[]) => {
    const exits = await Promise.all(
      runs.map(
        ([cwd, argv]) =>
          host.spawn(process.execPath, [main, ...argv], {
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
    return exits.map((exit) => {
      if (exit.kind !== 'exited') {
        throw new Error('lif did not run');
      }
      return { code: exit.code, stderr: exit.stderr.text };
    });
  };

  test('cannot close a cycle together', async () => {
    const { linked, primary, root } = await boardOfThree();
    await run(primary, 'depend', '2', '3');

    const exits = await spawnAll(root, [
      [primary, ['depend', '1', '2']],
      [linked, ['depend', '3', '1']],
    ]);

    expect(exits.map(({ code }) => code).toSorted((a, b) => a - b)).toEqual([0, 1]);
    expect(exits.map(({ stderr }) => stderr).join('')).toContain('cycle');
  }, 30_000);

  test('refuses every start of a task that waits, and writes nothing', async () => {
    const { linked, primary, root } = await boardOfThree();
    await run(primary, 'depend', '1', '2');

    const exits = await spawnAll(root, [
      [primary, ['move', '1', 'doing']],
      [linked, ['move', '1', 'doing']],
    ]);

    expect(exits.map(({ code }) => code)).toEqual([1, 1]);
    expect(await answer(primary, 'show', '1')).toMatchObject({ log: [], state: 'todo' });
  }, 30_000);

  test('either starts a task before it waits, or refuses the start', async () => {
    const { linked, primary, root } = await boardOfThree();

    const [added, started] = await spawnAll(root, [
      [primary, ['depend', '1', '2']],
      [linked, ['move', '1', 'doing']],
    ]);

    expect(added?.code).toBe(0);
    expect(await stateOf(primary, '1')).toBe(started?.code === 0 ? 'doing' : 'todo');
  }, 30_000);

  test('leaves the board as it was when a dependency is refused', async () => {
    const { primary } = await boardOfThree();
    await run(primary, 'depend', '1', '2');
    const before = await snapshot(join(primary, '.lif'));

    await runLif(primary, ['depend', '2', '1']);

    expect(await snapshot(join(primary, '.lif'))).toEqual(before);
  });
});
