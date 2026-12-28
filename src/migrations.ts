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
  // The log of each task. Entries are added and never changed.
  `CREATE TABLE log (
     entry      INTEGER PRIMARY KEY AUTOINCREMENT,
     task       INTEGER NOT NULL REFERENCES task (number),
     at         TEXT NOT NULL,
     from_state TEXT,
     to_state   TEXT,
     note       TEXT,
     CHECK ((from_state IS NULL) = (to_state IS NULL)),
     CHECK (to_state IS NOT NULL OR note IS NOT NULL)
   ) STRICT;
   CREATE INDEX log_task_entry ON log (task, entry)`,
  // The tags of each task. Whether a tag is known is read from the config, never stored.
  `CREATE TABLE tag (
     task INTEGER NOT NULL REFERENCES task (number),
     name TEXT NOT NULL,
     PRIMARY KEY (task, name)
   ) STRICT, WITHOUT ROWID;
   CREATE INDEX tag_name ON tag (name, task)`,
  // The groups, and the group of each task. Whether a group fits the config, and its progress, are
  // computed when read and never stored.
  `CREATE TABLE task_group (
     number     INTEGER PRIMARY KEY AUTOINCREMENT,
     name       TEXT NOT NULL,
     level      TEXT NOT NULL,
     parent     INTEGER REFERENCES task_group (number)
   ) STRICT;
   ALTER TABLE task ADD COLUMN group_number INTEGER REFERENCES task_group (number);
   CREATE INDEX task_group_number ON task (group_number)`,
  // The direction of each group and of the project. Where there is none, no empty text is stored.
  `ALTER TABLE task_group ADD COLUMN direction TEXT;
   CREATE TABLE project_direction (
     only INTEGER PRIMARY KEY CHECK (only = 1),
     text TEXT NOT NULL
   ) STRICT`,
  // Which task waits on which. Whether a task is ready is computed when read, never stored.
  `CREATE TABLE dependency (
     task    INTEGER NOT NULL REFERENCES task (number),
     on_task INTEGER NOT NULL REFERENCES task (number),
     PRIMARY KEY (task, on_task)
   ) STRICT, WITHOUT ROWID;
   CREATE INDEX dependency_on_task ON dependency (on_task, task)`,
];

/** The `user_version` of a database that was relocated, so that nothing writes it again. */
export const RELOCATED_VERSION = 2_147_483_647;
