import { lstat, realpath, stat } from 'node:fs/promises';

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
