/**
 * Reads the write-ahead log of a database as SQLite does, to find what SQLite says nothing about: it
 * passes over every change from the first damaged frame on, and then writes over them. The format is
 * at https://www.sqlite.org/fileformat2.html#walformat.
 */
import { readFile } from 'node:fs/promises';

import { codeOf } from './files';

const HEADER_BYTES = 32;
const FRAME_HEADER_BYTES = 24;

/** The first four bytes of a log, 37 7f 06 82. The last bit says in which order its checksums read the bytes. */
const MAGIC = 931_071_618;

/** How long to wait before a log that looks damaged is read again, and for how long to go on so. */
const STILL_MS = 10;
const CHANGE_TIMEOUT_MS = 2000;

export type LogState = {
  /** What is damaged, to put in parentheses. */
  readonly damage?: string;
  /** Whether the log holds a commit that SQLite reads. */
  readonly hasCommit: boolean;
};

/** The two running sums of a log. Each one goes on from the one before it. */
type Sums = readonly [number, number];

/** Adds the bytes of `log` from `from` up to `to` to the checksum `sums`. */
const addUp = (log: DataView, [one, two]: Sums, from: number, to: number): Sums => {
  const isLittleEndian = (log.getUint32(0) & 1) === 0;
  let first = one;
  let second = two;
  for (let at = from; at < to; at += 8) {
    first = (first + log.getUint32(at, isLittleEndian) + second) >>> 0;
    second = (second + log.getUint32(at + 4, isLittleEndian) + first) >>> 0;
  }
  return [first, second];
};

/** Whether the eight bytes of `log` at `at` are the same as the two numbers. */
const holds = (log: DataView, at: number, [one, two]: Sums): boolean =>
  log.getUint32(at) === one && log.getUint32(at + 4) === two;

/** Whether SQLite takes the first bytes for the header of a log. */
const isHeader = (log: DataView): boolean => {
  const pageBytes = log.getUint32(8);
  return (
    (log.getUint32(0) & ~1) === MAGIC &&
    pageBytes >= 512 &&
    (pageBytes & (pageBytes - 1)) === 0 &&
    holds(log, 24, addUp(log, [0, 0], 0, 24))
  );
};

/**
 * What the bytes of a log say. A killed writer leaves an unfinished change, and SQLite leaves the
 * commits of an earlier round behind those of the current one, which have the salts of the header. So only
 * a commit with those salts, at or after the first frame that SQLite does not take, is a loss.
 */
export const stateOfLog = (bytes: Uint8Array): LogState => {
  if (bytes.length < HEADER_BYTES) {
    return { hasCommit: false };
  }
  const log = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!isHeader(log)) {
    return { damage: 'its header is not valid', hasCommit: false };
  }
  const frameBytes = FRAME_HEADER_BYTES + log.getUint32(8);
  const salts: Sums = [log.getUint32(16), log.getUint32(20)];
  let sums: Sums = [log.getUint32(24), log.getUint32(28)];
  let hasCommit = false;
  let isRead = true;
  for (let at = HEADER_BYTES; at + frameBytes <= bytes.length; at += frameBytes) {
    const isCurrent = holds(log, at + 8, salts);
    const isCommit = log.getUint32(at + 4) !== 0;
    if (isRead) {
      sums = addUp(log, sums, at, at + 8);
      sums = addUp(log, sums, at + FRAME_HEADER_BYTES, at + frameBytes);
      isRead = isCurrent && log.getUint32(at) !== 0 && holds(log, at + 16, sums);
    }
    if (isCommit && isRead) {
      hasCommit = true;
    } else if (isCommit && isCurrent) {
      return { damage: 'SQLite cannot read every change in it', hasCommit };
    }
  }
  return { hasCommit };
};

/** The bytes of the file, or none when it is missing. */
const bytesOf = async (path: string): Promise<Uint8Array> => {
  try {
    return await readFile(path);
  } catch (error) {
    if (codeOf(error) === 'ENOENT') {
      return new Uint8Array();
    }
    throw error;
  }
};

/**
 * What the log at `path` says. Another process can write it while it is read, and it then looks
 * damaged, so it is damaged only when it still says so once it did not change for a moment.
 */
export const readLog = async (path: string): Promise<LogState> => {
  const deadline = Date.now() + CHANGE_TIMEOUT_MS;
  let bytes = await bytesOf(path);
  for (;;) {
    const state = stateOfLog(bytes);
    if (state.damage === undefined) {
      return state;
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each look waits for the one before it.
    await Bun.sleep(STILL_MS);
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const later = await bytesOf(path);
    if (Buffer.compare(bytes, later) === 0 || Date.now() > deadline) {
      return stateOfLog(later);
    }
    bytes = later;
  }
};
