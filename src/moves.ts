/**
 * The move path and the log.
 *
 * This is the only code that changes `task.state` after a task is created. It checks the move
 * against the config, refuses to start work on a task that waits, and writes the log entry in the
 * same transaction as the new state. Entries of the log are added here, and no code updates or
 * deletes one.
 */
import type { Database } from 'bun:sqlite';

import { FatalError } from '@loomcli/core';

import type { Config } from './config';
import { readDependencies, unmetIn } from './dependencies';
import type { Dependency } from './dependencies';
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

export class WaitingError extends FatalError {
  static override readonly code: string = 'waiting-on-dependencies';
  override name = 'WaitingError';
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

const isActive = (config: Config, state: string): boolean =>
  config.states.get(state)?.kind === 'active';

/**
 * The dependencies that keep work on `task` from starting. A task already under way has none, and
 * neither has one whose state the config no longer defines, which may move to any defined state.
 */
const holding = (database: Database, config: Config, { kind, number }: Task): Dependency[] =>
  kind === null || kind === 'active'
    ? []
    : unmetIn(readDependencies(database, config, number).get(number));

const idsOf = (dependencies: readonly Dependency[]): string =>
  dependencies.map(({ id }) => id).join(', ');

/**
 * Refuses the move of `task` to the state `target` when the config does not allow it. A task whose
 * state the config no longer defines may move to any defined state. `held` is what keeps work on the
 * task from starting.
 */
const requireMove = (
  config: Config,
  { id, state }: Task,
  target: string,
  held: readonly Dependency[],
): void => {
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
    const starts = targets.filter((name) => isActive(config, name));
    const also =
      held.length === 0 || starts.length === 0
        ? ''
        : ` A move to ${starts.join(' or ')} is refused while it waits on ${idsOf(held)}.`;
    throw new MoveRefusedError(`${id} cannot move from ${state} to ${target}. ${advice}${also}`);
  }
};

/** An unmet task as a refusal names it: its ID, its state, and what that state means here. */
const heldText = ({ id, state, unmet }: Dependency): string => {
  if (unmet === 'dropped') {
    return `${id} (${state}, which does not count as done)`;
  }
  return unmet === 'unknown-state'
    ? `${id} (${state}, which is not in the config)`
    : `${id} (${state})`;
};

/**
 * Whether the lifecycle leads from `state` to a state of kind `done`, in any number of moves. A
 * state the config no longer defines leads to every defined one.
 */
const canFinish = (config: Config, state: string): boolean => {
  const reached = new Set(config.states.has(state) ? [state] : config.states.keys());
  // The set grows while it is walked, so every state it can reach is visited once.
  for (const from of reached) {
    if (config.states.get(from)?.kind === 'done') {
      return true;
    }
    for (const to of config.moves.get(from) ?? []) {
      reached.add(to);
    }
  }
  return false;
};

/**
 * Refuses to start work on a task that still waits. It advises finishing only a task that can reach
 * `done`, and removing a dependency only when the task no longer needs it.
 */
const requireNothingHeld = (
  config: Config,
  { id, state }: Task,
  target: string,
  held: readonly Dependency[],
): void => {
  const [first, ...others] = held;
  if (first === undefined || !isActive(config, target)) {
    return;
  }
  const finishable = held.filter((one) => canFinish(config, one.state));
  const finish = finishable.length === 0 ? '' : ` Finish ${idsOf(finishable)} first.`;
  const removal =
    others.length === 0
      ? `If ${id} no longer needs ${first.id}, run \`lif undepend ${id} ${first.id}\`.`
      : `If ${id} no longer needs one of them, run \`lif undepend ${id} ID\` with its ID.`;
  throw new WaitingError(
    `${id} cannot move from ${state} to ${target}, because it waits on ${held.map(heldText).join(', ')}. Nothing was written.${finish} ${removal}`,
  );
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
    const held = holding(database, config, before);
    requireMove(config, before, target, held);
    requireNothingHeld(config, before, target, held);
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
