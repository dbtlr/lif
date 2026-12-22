import { describe, expect, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { defaultConfig, parseConfig } from './config';
import { moveTask, readLog } from './moves';
import { openStore } from './store';
import { createTask, readTask } from './tasks';
import { temporaryDirectory } from './testing';

const parsed = parseConfig(defaultConfig('lif'));
if (!('config' in parsed)) {
  throw new Error('The default config does not parse.');
}
const { config } = parsed;

const names = [...config.states.keys()];
const pairs = names.flatMap((from) =>
  names.filter((to) => to !== from).map((to) => [from, to] as const),
);

const emptyStore = async () => {
  const root = await temporaryDirectory();
  const directory = join(root, '.lif');
  await mkdir(directory);
  const database = join(root, 'store', 'lif.db');
  return openStore({ database, databaseHome: database, directory, exists: true });
};

const taskIn = async (state: string) => {
  const database = await emptyStore();
  createTask(database, { body: '', state, title: 'Work' });
  return database;
};

describe('the move path, with the default config', () => {
  test.each(pairs)('from %s to %s, moves exactly when the config lists it', async (from, to) => {
    const database = await taskIn(from);
    const legal = config.moves.get(from) ?? [];

    if (legal.includes(to)) {
      moveTask(database, config, 1, to);

      expect(readTask(database, 1)?.state).toBe(to);
      expect(readLog(database, 1)).toHaveLength(1);
    } else {
      const moves =
        legal.length === 0
          ? `It can move nowhere from ${from}.`
          : `move it to one of: ${legal.join(', ')}.`;

      expect(() => moveTask(database, config, 1, to)).toThrow(
        `lif-1 cannot move from ${from} to ${to}.`,
      );
      expect(() => moveTask(database, config, 1, to)).toThrow(moves);
      expect(readTask(database, 1)?.state).toBe(from);
      expect(readLog(database, 1)).toEqual([]);
    }
    database.close();
  });

  test('writes one entry with the states and the note', async () => {
    const database = await taskIn('todo');

    const moved = moveTask(database, config, 1, 'doing', 'Picking this up.');
    moveTask(database, config, 1, 'review');

    expect(moved).toMatchObject({ from: 'todo', task: { state: 'doing' } });

    const at = expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);

    expect(readLog(database, 1)).toEqual([
      { at, from: 'todo', note: 'Picking this up.', to: 'doing' },
      { at, from: 'doing', note: null, to: 'review' },
    ]);

    database.close();
  });

  test('refuses a move that has already happened, and writes nothing', async () => {
    const database = await taskIn('todo');
    moveTask(database, config, 1, 'doing');

    expect(() => moveTask(database, config, 1, 'doing', 'Again.')).toThrow(
      'lif-1 is already in the state doing.',
    );
    expect(readLog(database, 1)).toHaveLength(1);

    database.close();
  });

  test('refuses a state the config does not define, naming the states', async () => {
    const database = await taskIn('todo');

    expect(() => moveTask(database, config, 1, 'blocked')).toThrow(
      'No state is named "blocked". Use one of: todo, doing, review, done, dropped.',
    );
    expect(readLog(database, 1)).toEqual([]);

    database.close();
  });

  test('refuses a task that is not on the board', async () => {
    const database = await emptyStore();

    expect(() => moveTask(database, config, 4, 'doing')).toThrow('No task lif-4 on this board.');

    database.close();
  });

  test.each([
    ['the log insert', 'BEFORE INSERT ON log'],
    ['the state update', 'BEFORE UPDATE ON task'],
  ])('keeps neither the state nor the entry when %s fails', async (_, when) => {
    const database = await taskIn('todo');
    database.run(`CREATE TRIGGER fail ${when} BEGIN SELECT RAISE(ABORT, 'made to fail'); END`);

    expect(() => moveTask(database, config, 1, 'doing', 'Note.')).toThrow('SQLITE_CONSTRAINT');
    expect(readTask(database, 1)?.state).toBe('todo');
    expect(readLog(database, 1)).toEqual([]);

    database.close();
  });
});
