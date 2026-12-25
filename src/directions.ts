/** The queries of the direction texts: the project's, and each group's. `null` is none. */
import type { Database } from 'bun:sqlite';

export const readProjectDirection = (database: Database): string | null =>
  database.query<{ text: string }, []>(`SELECT text FROM project_direction`).get()?.text ?? null;

/** Replaces or, with `null`, removes the project's direction. The caller holds the write lock. */
export const writeProjectDirection = (database: Database, text: string | null): void => {
  if (text === null) {
    database.query(`DELETE FROM project_direction`).run();
    return;
  }
  database
    .query(
      `INSERT INTO project_direction (only, text) VALUES (1, ?)
       ON CONFLICT (only) DO UPDATE SET text = excluded.text`,
    )
    .run(text);
};

/** Replaces or, with `null`, removes a group's direction. The caller holds the write lock. */
export const writeGroupDirection = (
  database: Database,
  group: number,
  text: string | null,
): void => {
  database.query(`UPDATE task_group SET direction = ? WHERE number = ?`).run(text, group);
};
