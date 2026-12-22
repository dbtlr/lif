/**
 * The move path and the log.
 *
 * This is the only code that changes `task.state` after a task is created. It checks the move
 * against the config and writes the log entry in the same transaction as the new state. Entries of
 * the log are added here, and no code updates or deletes one.
 */
import type { Database } from 'bun:sqlite';

import { FatalError } from '@loomcli/core';

import type { Config } from './config';
import { requireDefined } from './list';
import { write } from './store';
import { found } from './task';
import type { LogEntry, Task } from './task';
import { readTask } from './tasks';
import type { StoredTask } from './tasks';

export class AlreadyInStateError extends FatalError {
  static override readonly code: string = 'already-in-state';
  override name = 'AlreadyInStateError';
}

export class MoveRefusedError extends FatalError {
  static override readonly code: string = 'move-refused';
  override name = 'MoveRefusedError';
}

export class EmptyNoteError extends FatalError {
  static override readonly code: string = 'empty-note';
  override name = 'EmptyNoteError';
}

/** The note as the log keeps it: trimmed, and never empty. */
const keptNote = (note: string): string => {
  const kept = note.trim();
  if (kept === '') {
    throw new EmptyNoteError('The note is empty. Give the note some text.');
  }
  return kept;
};

/** Adds an entry to a task's log, at the present time. The caller holds the write lock. */
const addEntry = (database: Database, task: number, entry: Omit<LogEntry, 'at'>): void => {
  database
    .query(`INSERT INTO log (task, at, from_state, to_state, note) VALUES (?, ?, ?, ?, ?)`)
    .run(task, new Date().toISOString(), entry.from, entry.to, entry.note);
};

/**
 * Refuses the move of `task` to the state `target` when the config does not allow it. A task whose
 * state the config no longer defines may move to any defined state.
 */
const requireMove = (config: Config, { id, state }: Task, target: string): void => {
  requireDefined(config, [target]);
  if (state === target) {
    throw new AlreadyInStateError(
      `${id} is already in the state ${target}. Nothing was written. To record a note, use \`lif note\`.`,
    );
  }
  if (!config.states.has(state)) {
    return;
  }
  const targets = config.moves.get(state) ?? [];
  if (!targets.includes(target)) {
    const advice =
      targets.length === 0
        ? `It can move nowhere from ${state}.`
        : `From ${state}, move it to one of: ${targets.join(', ')}.`;
    throw new MoveRefusedError(`${id} cannot move from ${state} to ${target}. ${advice}`);
  }
};

/**
 * Moves a task to the state `target`, with a note when one is given. The state and the log entry are
 * written together or not at all. Answers the task after the move and the state it left.
 */
export const moveTask = (
  database: Database,
  config: Config,
  number: number,
  target: string,
  note?: string,
): { readonly from: string; readonly task: Task } => {
  const kept = note === undefined ? null : keptNote(note);
  return write(database, () => {
    const read = () => found(config, number, readTask(database, number));
    const before = read();
    requireMove(config, before, target);
    database.query(`UPDATE task SET state = ? WHERE number = ?`).run(target, number);
    addEntry(database, number, { from: before.state, note: kept, to: target });
    return { from: before.state, task: read() };
  });
};

/** Adds a note alone to a task's log. Answers the task, or `undefined` when there is none. */
export const addNote = (
  database: Database,
  number: number,
  note: string,
): StoredTask | undefined => {
  const kept = keptNote(note);
  return write(database, () => {
    const task = readTask(database, number);
    if (task !== undefined) {
      addEntry(database, number, { from: null, note: kept, to: null });
    }
    return task;
  });
};

/** A task's log, oldest entry first. */
export const readLog = (database: Database, number: number): LogEntry[] =>
  database
    .query<LogEntry, [number]>(
      `SELECT at, from_state AS "from", to_state AS "to", note FROM log WHERE task = ? ORDER BY entry`,
    )
    .all(number);
