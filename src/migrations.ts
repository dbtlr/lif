/**
 * The schema, one step per entry: entry `n` takes a database from `user_version` `n` to `n + 1`.
 * A shipped migration is never edited. A change to the schema is a new one, appended.
 */
export const MIGRATIONS: readonly string[] = [
  `CREATE TABLE task (
     number     INTEGER PRIMARY KEY AUTOINCREMENT,
     title      TEXT NOT NULL,
     body       TEXT NOT NULL DEFAULT '',
     state      TEXT NOT NULL,
     position   INTEGER NOT NULL,
     created_at TEXT NOT NULL
   ) STRICT`,
];
