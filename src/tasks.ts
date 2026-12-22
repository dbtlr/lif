import type { Database } from 'bun:sqlite';

import { write } from './store';

/** A task as the database holds it. */
export type StoredTask = {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly state: string;
  readonly position: number;
  /** UTC, in ISO 8601. */
  readonly createdAt: string;
};

/** The tasks whose state is `among` the named states, or is none of them. */
export type StateFilter = {
  readonly among: boolean;
  readonly states: readonly string[];
};

const COLUMNS = 'number, title, body, state, position, created_at AS createdAt';

/** Adds a task at the end of the order. */
export const createTask = (
  database: Database,
  task: { readonly title: string; readonly body: string; readonly state: string },
): StoredTask =>
  write(database, () => {
    const created = database
      .query<StoredTask, Record<string, string>>(
        `INSERT INTO task (title, body, state, position, created_at)
         VALUES ($title, $body, $state, (SELECT COALESCE(MAX(position), 0) + 1 FROM task), $createdAt)
         RETURNING ${COLUMNS}`,
      )
      .get({ ...task, createdAt: new Date().toISOString() });
    if (created === null) {
      throw new Error('The insert answered no row.');
    }
    return created;
  });

export const readTask = (database: Database, number: number): StoredTask | undefined =>
  database
    .query<StoredTask, [number]>(`SELECT ${COLUMNS} FROM task WHERE number = ?`)
    .get(number) ?? undefined;

/** The tasks in order of position: all of them, or those the filter keeps. */
export const listTasks = (database: Database, filter?: StateFilter): StoredTask[] => {
  const where =
    filter === undefined
      ? ''
      : `WHERE state ${filter.among ? '' : 'NOT '}IN (SELECT value FROM json_each(?))`;
  return database
    .query<StoredTask, string[]>(`SELECT ${COLUMNS} FROM task ${where} ORDER BY position, number`)
    .all(...(filter === undefined ? [] : [JSON.stringify(filter.states)]));
};

/** Changes the title, the body, or both. Answers `undefined` when there is no such task. */
export const editTask = (
  database: Database,
  number: number,
  changes: { readonly title?: string | undefined; readonly body?: string | undefined },
): StoredTask | undefined =>
  write(
    database,
    () =>
      database
        .query<StoredTask, [string | null, string | null, number]>(
          `UPDATE task SET title = COALESCE(?, title), body = COALESCE(?, body)
           WHERE number = ? RETURNING ${COLUMNS}`,
        )
        .get(changes.title ?? null, changes.body ?? null, number) ?? undefined,
  );
