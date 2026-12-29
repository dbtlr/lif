import { access, constants, lstat, readlink, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';

/** The system's code for a failed read, such as `ENOENT`. */
export const codeOf = (error: unknown): string =>
  error instanceof Error && 'code' in error ? String(error.code) : 'unknown error';

/** Codes of a file system that has no hard links. */
export const NO_LINKS: ReadonlySet<string> = new Set(['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM']);

export const isDirectory = async (path: string): Promise<boolean> => {
  try {
    const found = await stat(path);
    return found.isDirectory();
  } catch {
    return false;
  }
};

export const isFile = async (path: string): Promise<boolean> => {
  try {
    const found = await stat(path);
    return found.isFile();
  } catch {
    return false;
  }
};

/**
 * Whether a file is at `path`, or its folder is open and the system still does not let lif tell. A
 * closed folder is no sign of a file.
 */
export const canBeFile = async (path: string): Promise<boolean> => {
  try {
    const found = await stat(path);
    return found.isFile();
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(codeOf(error))) {
      return false;
    }
  }
  try {
    await access(dirname(path), constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

export const isSymbolicLink = async (path: string): Promise<boolean> => {
  try {
    const found = await lstat(path);
    return found.isSymbolicLink();
  } catch {
    return false;
  }
};

/** More links on one way than SQLite follows, so a way with as many leads nowhere for it either. */
const MOST_LINKS = 1000;

/** Where the link at `path` leads, or `undefined` when there is no link. */
const targetOf = async (path: string): Promise<string | undefined> => {
  try {
    return await readlink(path);
  } catch (error) {
    if (['EINVAL', 'ENOENT'].includes(codeOf(error))) {
      return undefined;
    }
    throw error;
  }
};

/** Goes on from the folder `end`, which holds no link, through `parts`. See `endOfLink`. */
const walk = async (
  end: string,
  [part, ...rest]: readonly string[],
  links = 0,
): Promise<string | undefined> => {
  if (part === undefined || links > MOST_LINKS) {
    return part === undefined ? end : undefined;
  }
  if (part === '' || part === '.') {
    return walk(end, rest, links);
  }
  if (part === '..') {
    return walk(end.replace(/\/[^/]*$/, ''), rest, links);
  }
  const target = await targetOf(`${end}/${part}`);
  return target === undefined
    ? walk(`${end}/${part}`, rest, links)
    : walk(isAbsolute(target) ? '' : end, [...target.split('/'), ...rest], links + 1);
};

/**
 * The path where SQLite looks for the file that the absolute `path` leads to, through every link on the
 * way, whether or not a file is there. The system can answer that there is none where SQLite finds
 * one: SQLite takes `..` off a folder that is gone, and follows more links. Answers `undefined` when
 * the way never ends, or the system does not let lif see it.
 */
export const endOfLink = async (path: string): Promise<string | undefined> => {
  try {
    return await walk('', path.split('/'));
  } catch {
    return undefined;
  }
};

/** Whether anything is at `path`, a link that leads nowhere included. */
export const isTaken = async (path: string): Promise<boolean> => {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
};

/** Whether both paths lead to one directory, as a symbolic link to the board does. */
export const isSame = async (one: string, other: string): Promise<boolean> => {
  try {
    return (await realpath(one)) === (await realpath(other));
  } catch {
    return false;
  }
};
