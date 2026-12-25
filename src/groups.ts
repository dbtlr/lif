/** The queries of the groups, and of which tasks each one holds. */
import type { Database } from 'bun:sqlite';

/** A group as the database holds it. */
export type StoredGroup = {
  readonly number: number;
  readonly name: string;
  readonly level: string;
  /** The number of the parent group, or `null`. */
  readonly parent: number | null;
  /** `null` when the group has none. */
  readonly direction: string | null;
};

/** What a person sets on a group. */
export type GroupFields = Pick<StoredGroup, 'level' | 'name' | 'parent'>;

const COLUMNS = 'number, name, level, parent, direction';

/** Every group, in order of creation. */
export const listGroups = (database: Database): StoredGroup[] =>
  database.query<StoredGroup, []>(`SELECT ${COLUMNS} FROM task_group ORDER BY number`).all();

/** Adds a group and answers its number. The caller holds the write lock. */
export const insertGroup = (database: Database, { level, name, parent }: GroupFields): number => {
  const inserted = database
    .query<{ number: number }, [string, string, number | null]>(
      `INSERT INTO task_group (name, level, parent) VALUES (?, ?, ?) RETURNING number`,
    )
    .get(name, level, parent);
  if (inserted === null) {
    throw new Error('The insert answered no row.');
  }
  return inserted.number;
};

/** The caller holds the write lock. */
export const updateGroup = (
  database: Database,
  number: number,
  { level, name, parent }: GroupFields,
): void => {
  database
    .query(`UPDATE task_group SET name = ?, level = ?, parent = ? WHERE number = ?`)
    .run(name, level, parent, number);
};

/** Removes a group that holds nothing. The caller holds the write lock. */
export const deleteGroup = (database: Database, number: number): void => {
  database.query(`DELETE FROM task_group WHERE number = ?`).run(number);
};

/** The numbers of the tasks directly in a group, in the order of the board. */
export const tasksIn = (database: Database, group: number): number[] =>
  database
    .query<{ number: number }, [number]>(
      `SELECT number FROM task WHERE group_number = ? ORDER BY position, number`,
    )
    .all(group)
    .map(({ number }) => number);

/** Puts every task of one group in another, or in none. The caller holds the write lock. */
export const reassignTasks = (database: Database, from: number, to: number | null): void => {
  database.query(`UPDATE task SET group_number = ? WHERE group_number = ?`).run(to, from);
};
