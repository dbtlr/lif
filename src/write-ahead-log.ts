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
const STILL_MS = 100;
const CHANGE_TIMEOUT_MS = 2000;

export type LogState = {
  /** What is damaged, to put in parentheses. */
  readonly damage?: string;
  /** Whether the log holds a commit that SQLite reads. */
  readonly hasCommit: boolean;
  /**
   * Set when a commit that SQLite never counted is behind the ones it reads. Only the index of the log
   * proves that, and the first connection that opens the database makes the index again.
   */
  readonly hasLeftover?: true;
};

const viewOf = (bytes: Uint8Array): DataView =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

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

/** What SQLite reads of the current round of a log: everything up to the last commit before `end`. */
type Round = {
  readonly commits: number;
  /** Where the last of those commits ends. */
  readonly end: number;
  /** How many commits with the salts of this round are at or behind the first frame that SQLite does not take. */
  readonly left: number;
};

const sizeOfFrame = (log: DataView): number => FRAME_HEADER_BYTES + log.getUint32(8);

/** Reads the current round of a log whose header is valid. Its frames have the salts of the header. */
const readRound = (log: DataView): Round => {
  const frameBytes = sizeOfFrame(log);
  const salts: Sums = [log.getUint32(16), log.getUint32(20)];
  let sums: Sums = [log.getUint32(24), log.getUint32(28)];
  let commits = 0;
  let left = 0;
  let end = HEADER_BYTES;
  let isRead = true;
  for (let at = HEADER_BYTES; at + frameBytes <= log.byteLength; at += frameBytes) {
    const isCurrent = holds(log, at + 8, salts);
    const isCommit = log.getUint32(at + 4) !== 0;
    if (isRead) {
      sums = addUp(log, sums, at, at + 8);
      sums = addUp(log, sums, at + FRAME_HEADER_BYTES, at + frameBytes);
      isRead = isCurrent && log.getUint32(at) !== 0 && holds(log, at + 16, sums);
    }
    if (isCommit && isRead) {
      commits += 1;
      end = at + frameBytes;
    } else if (isCommit && isCurrent) {
      left += 1;
    }
  }
  return { commits, end, left };
};

/** The size of one of the two copies of the header that the index of a log starts with. */
const INDEX_COPY_BYTES = 48;
const INDEX_VERSION = 3_007_000;

/**
 * Whether the `index` of a log proves that the one commit that is left behind the readable ones was never
 * counted, so that its writer was killed before it could report it. SQLite sets the change counter of
 * the index to zero when it makes the index again from the log, and it then no longer knows what it passed over.
 * So the counter must cover every readable commit. In a later round an index that was made again in
 * that round can reach their number too, because SQLite then keeps the salts. One that was not has
 * usually counted an earlier round as well, so there the counter must be higher, and lif stops in the
 * rare case where it is not. The index has the byte order of the machine, which is little-endian
 * wherever lif runs.
 */
const isNeverCounted = (
  log: DataView,
  { commits, end, left }: Round,
  index: Uint8Array,
): boolean => {
  const copies = [0, INDEX_COPY_BYTES].map((at) => index.subarray(at, at + INDEX_COPY_BYTES));
  if (left !== 1 || index.length < 2 * INDEX_COPY_BYTES || !Bun.deepEquals(copies[0], copies[1])) {
    return false;
  }
  const header = viewOf(index);
  const counted = header.getUint32(8, true);
  const isLaterRound = log.getUint32(12) > 0;
  return (
    header.getUint32(0, true) === INDEX_VERSION &&
    header.getUint8(12) === 1 &&
    holds(header, 32, [log.getUint32(16), log.getUint32(20)]) &&
    header.getUint32(16, true) === (end - HEADER_BYTES) / sizeOfFrame(log) &&
    counted > 0 &&
    (isLaterRound ? counted > commits : counted >= commits)
  );
};

/**
 * What the bytes of a log say, with those of its `index` beside it. A killed writer leaves an unfinished
 * change, and SQLite leaves the commits of an earlier round behind those of the current one. Neither
 * is damage, and neither is a commit that was never counted.
 */
export const stateOfLog = (bytes: Uint8Array, index: Uint8Array): LogState => {
  if (bytes.length < HEADER_BYTES) {
    return { hasCommit: false };
  }
  const log = viewOf(bytes);
  if (!isHeader(log)) {
    return { damage: 'its header is not valid', hasCommit: false };
  }
  const round = readRound(log);
  const hasCommit = round.commits > 0;
  if (round.left === 0) {
    return { hasCommit };
  }
  return isNeverCounted(log, round, index)
    ? { hasCommit, hasLeftover: true }
    : { damage: 'SQLite cannot read every change in it', hasCommit };
};

/**
 * The bytes of a database `file` with every commit that SQLite reads in the log `bytes`. Its header was
 * valid a moment ago, and another process can have emptied the log since.
 */
export const joinLog = (file: Buffer, bytes: Buffer): Buffer => {
  if (bytes.length < HEADER_BYTES) {
    return file;
  }
  const log = viewOf(bytes);
  const frameBytes = sizeOfFrame(log);
  const { end } = readRound(log);
  if (end === HEADER_BYTES) {
    return file;
  }
  const pageBytes = frameBytes - FRAME_HEADER_BYTES;
  // The mark of the last commit is the size of the database after it, in pages.
  const joined = Buffer.alloc(log.getUint32(end - frameBytes + 4) * pageBytes);
  file.copy(joined);
  for (let at = HEADER_BYTES; at < end; at += frameBytes) {
    const place = (log.getUint32(at) - 1) * pageBytes;
    bytes.copy(joined, place, at + FRAME_HEADER_BYTES, at + frameBytes);
  }
  return joined;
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

/** The bytes of the index of the log of the database at `file`. One that lif cannot read proves nothing. */
export const indexOf = async (file: string): Promise<Uint8Array> => {
  try {
    return await bytesOf(`${file}-shm`);
  } catch {
    return new Uint8Array();
  }
};

/** The bytes of the log of the database at `file`, and of the index of the log. */
const logAndIndex = (file: string): Promise<[Uint8Array, Uint8Array]> =>
  Promise.all([bytesOf(`${file}-wal`), indexOf(file)]);

/**
 * What the log of the database at `file` says. It opens neither. Another process can write it while it is read, and it then looks
 * damaged, so it is damaged only when it still says so once it did not change for a moment, or when it did at every look
 * until the time was up.
 */
export const readLog = async (file: string): Promise<LogState> => {
  const deadline = Date.now() + CHANGE_TIMEOUT_MS;
  let [log, index] = await logAndIndex(file);
  for (;;) {
    const state = stateOfLog(log, index);
    if (state.damage === undefined) {
      return state;
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each look waits for the one before it.
    await Bun.sleep(STILL_MS);
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const [laterLog, laterIndex] = await logAndIndex(file);
    const isStill = Buffer.compare(log, laterLog) === 0 && Buffer.compare(index, laterIndex) === 0;
    if (isStill || Date.now() > deadline) {
      return stateOfLog(laterLog, laterIndex);
    }
    [log, index] = [laterLog, laterIndex];
  }
};
