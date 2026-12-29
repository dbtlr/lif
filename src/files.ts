import { access, constants, lstat, realpath, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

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
