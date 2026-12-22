/**
 * The queries of the tags on tasks. Only the database says which tags a task carries, and only the
 * config says which tags are known, so nothing here stores the latter.
 */
import type { Database } from 'bun:sqlite';

/**
 * A column for a query of `task`: the names of the task's tags as a JSON array, sorted by name.
 * Reading them in the same statement as the task gives both from the same moment.
 */
export const TAGS_COLUMN = `(SELECT json_group_array(name) FROM
     (SELECT name FROM tag WHERE tag.task = task.number ORDER BY name)) AS tags`;

/** Adds tags to a task that exists. A tag it carries already stays once. The caller holds the write lock. */
export const addTags = (database: Database, task: number, tags: readonly string[]): void => {
  database
    .query(`INSERT OR IGNORE INTO tag (task, name) SELECT ?, value FROM json_each(?)`)
    .run(task, JSON.stringify(tags));
};

/** Removes tags from a task. A tag it does not carry is passed over. The caller holds the write lock. */
export const removeTags = (database: Database, task: number, tags: readonly string[]): void => {
  database
    .query(`DELETE FROM tag WHERE task = ? AND name IN (SELECT value FROM json_each(?))`)
    .run(task, JSON.stringify(tags));
};

/**
 * Every tag that a task carries or that `also` names, each once and sorted by name, with the number
 * of tasks that carry it.
 */
export const countTags = (
  database: Database,
  also: readonly string[],
): { readonly name: string; readonly count: number }[] =>
  database
    .query<{ name: string; count: number }, [string]>(
      `SELECT name, SUM(carried) AS count FROM (
         SELECT name, 1 AS carried FROM tag
         UNION ALL SELECT value, 0 FROM json_each(?)
       ) GROUP BY name ORDER BY name`,
    )
    .all(JSON.stringify(also));
