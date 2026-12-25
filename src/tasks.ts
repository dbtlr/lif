import type { Database } from 'bun:sqlite';

import { write } from './store';
import { addTags, TAGS_COLUMN } from './task-tags';

/** A task as the database holds it. */
export type StoredTask = {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly state: string;
  readonly position: number;
  /** UTC, in ISO 8601. */
  readonly createdAt: string;
  /** Sorted by name. */
  readonly tags: readonly string[];
  readonly group: { readonly number: number; readonly name: string } | null;
};

/** The tasks whose state is `among` the named states, or is none of them. */
export type StateFilter = {
  readonly among: boolean;
  readonly states: readonly string[];
};

const COLUMNS = `number, title, body, state, position, created_at AS createdAt, ${TAGS_COLUMN},
  group_number AS groupNumber,
  (SELECT name FROM task_group WHERE task_group.number = task.group_number) AS groupName`;

/** A row of `COLUMNS`, with the tags still in JSON. */
type Row = Omit<StoredTask, 'group' | 'tags'> & {
  readonly tags: string;
  readonly groupNumber: number | null;
  readonly groupName: string | null;
};

const fromRow = ({ groupName, groupNumber, tags, ...row }: Row): StoredTask => ({
  ...row,
  group:
    groupNumber === null || groupName === null ? null : { name: groupName, number: groupNumber },
  tags: Array.from<unknown, string>(JSON.parse(tags), String),
});

const fromFound = (row: Row | null): StoredTask | undefined =>
  row === null ? undefined : fromRow(row);

/** Adds a task at the end of the order, with its tags, in the group when one is named. */
export const createTask = (
  database: Database,
  {
    tags = [],
    group = null,
    ...task
  }: {
    readonly title: string;
    readonly body: string;
    readonly state: string;
    readonly tags?: readonly string[];
    readonly group?: number | null;
  },
): StoredTask =>
  write(database, () => {
    const inserted = database
      .query<{ number: number }, Record<string, string | number | null>>(
        `INSERT INTO task (title, body, state, position, created_at, group_number)
         VALUES ($title, $body, $state, (SELECT COALESCE(MAX(position), 0) + 1 FROM task), $createdAt, $group)
         RETURNING number`,
      )
      .get({ ...task, createdAt: new Date().toISOString(), group });
    if (inserted === null) {
      throw new Error('The insert answered no row.');
    }
    addTags(database, inserted.number, tags);
    const created = readTask(database, inserted.number);
    if (created === undefined) {
      throw new Error('The inserted task cannot be read.');
    }
    return created;
  });

export const readTask = (database: Database, number: number): StoredTask | undefined =>
  fromFound(
    database.query<Row, [number]>(`SELECT ${COLUMNS} FROM task WHERE number = ?`).get(number),
  );

/**
 * The tasks in order of position: those the state filter keeps, or all of them without one, and of
 * those the ones that carry every tag in `tags`.
 */
export const listTasks = (
  database: Database,
  filter?: StateFilter,
  tags: readonly string[] = [],
): StoredTask[] => {
  const conditions = [
    `NOT EXISTS (SELECT 1 FROM json_each(?) AS wanted WHERE wanted.value NOT IN
       (SELECT name FROM tag WHERE tag.task = task.number))`,
  ];
  const values = [JSON.stringify(tags)];
  if (filter !== undefined) {
    conditions.push(`state ${filter.among ? '' : 'NOT '}IN (SELECT value FROM json_each(?))`);
    values.push(JSON.stringify(filter.states));
  }
  return database
    .query<Row, string[]>(
      `SELECT ${COLUMNS} FROM task WHERE ${conditions.join(' AND ')} ORDER BY position, number`,
    )
    .all(...values)
    .map(fromRow);
};

/** Where in the order of the board a task is to go. */
export type Place =
  | { readonly at: 'top' | 'bottom' }
  | { readonly at: 'before' | 'after'; readonly task: number };

/** Pure: `numbers` with `number` taken out and put at `place`, the others in the order they were. */
const reordered = (numbers: readonly number[], number: number, place: Place): number[] => {
  const others = numbers.filter((other) => other !== number);
  if (!('task' in place)) {
    return place.at === 'top' ? [number, ...others] : [...others, number];
  }
  const beside = others.indexOf(place.task) + (place.at === 'after' ? 1 : 0);
  return others.toSpliced(beside, 0, number);
};

/**
 * Puts a task at `place`, renumbering the positions that this changes. The caller holds the write
 * lock and has checked that the task is on the board, as has `place.task`, which is another one.
 */
export const placeTask = (database: Database, number: number, place: Place): void => {
  const tasks = database
    .query<{ number: number; position: number }, []>(
      `SELECT number, position FROM task ORDER BY position, number`,
    )
    .all();
  const numbers = tasks.map((task) => task.number);
  const wanted = reordered(numbers, number, place);
  // A run that leaves the task where it is writes nothing.
  if (wanted.every((other, index) => other === numbers[index])) {
    return;
  }
  const positions = new Map(tasks.map((task) => [task.number, task.position]));
  const update = database.query(`UPDATE task SET position = ? WHERE number = ?`);
  for (const [index, other] of wanted.entries()) {
    if (positions.get(other) !== index + 1) {
      update.run(index + 1, other);
    }
  }
};

/**
 * Changes what is given of the title, the body, and the group, where a `null` group takes the task
 * out of its group. Answers `undefined` when there is no such task.
 */
export const editTask = (
  database: Database,
  number: number,
  changes: {
    readonly title?: string | undefined;
    readonly body?: string | undefined;
    readonly group?: number | null | undefined;
  },
): StoredTask | undefined =>
  write(database, () => {
    database
      .query(
        `UPDATE task SET title = COALESCE(?, title), body = COALESCE(?, body) WHERE number = ?`,
      )
      .run(changes.title ?? null, changes.body ?? null, number);
    if (changes.group !== undefined) {
      database
        .query(`UPDATE task SET group_number = ? WHERE number = ?`)
        .run(changes.group, number);
    }
    return readTask(database, number);
  });
