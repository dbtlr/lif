/** Writes a new file of the board, on a file system with hard links or without them. */
import type { BigIntStats } from 'node:fs';
import { link, lstat, open, rm, writeFile } from 'node:fs/promises';

import { escapeControlCharacters, FatalError } from '@loomcli/core';

import { codeOf, NO_LINKS } from './files';

/** The system's calls that decide how a file gets its name, which a test replaces. */
type Calls = { readonly link: typeof link; readonly open: typeof open };

/** A name beside `file` for what is written, or set aside, before it has its own. */
export const temporaryFor = (file: string): string => `${file}.${crypto.randomUUID()}`;

/** Runs `change`, and says which file could not be written when the file system stops it. */
export const writing = async <Result>(
  file: string,
  change: () => Promise<Result>,
): Promise<Result> => {
  try {
    return await change();
  } catch (error) {
    if (error instanceof FatalError) {
      throw error;
    }
    throw new FatalError(
      `lif could not write ${escapeControlCharacters(file)} (${codeOf(error)}). Make sure that lif can write that folder and that its disk has room, then run the command again.`,
      { cause: error },
    );
  }
};

/** Removes `file` while it is still the one that `made` describes, and not one saved over it since. */
const removeMade = async (file: string, made: BigIntStats): Promise<void> => {
  const found = await lstat(file, { bigint: true });
  if (found.ino === made.ino && found.dev === made.dev) {
    await rm(file);
  }
};

/**
 * Creates `file` under its own name, where the file system has no hard links. A run that is killed
 * meanwhile can leave part of it. Answers `false` when it is already there.
 */
const writeNew = async (file: string, content: string, calls: Calls): Promise<boolean> => {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await calls.open(file, 'wx');
  } catch (error) {
    if (codeOf(error) === 'EEXIST') {
      return false;
    }
    throw error;
  }
  let made: BigIntStats | undefined;
  try {
    try {
      await handle.writeFile(content);
    } finally {
      // Not before the write: exFAT gives a file another number with its first bytes.
      made = await handle.stat({ bigint: true });
      await handle.close();
    }
    return true;
  } catch (error) {
    if (made !== undefined) {
      await removeMade(file, made);
    }
    throw error;
  }
};

/**
 * Creates `file` by way of the file `temporary` beside it. Answers `false` when it is already there.
 * With hard links it is there whole or not at all. Without them, another run can see part of it.
 */
export const publish = (
  file: string,
  content: string,
  {
    calls = { link, open },
    temporary = temporaryFor(file),
  }: { readonly calls?: Calls; readonly temporary?: string } = {},
): Promise<boolean> =>
  writing(file, async () => {
    try {
      await writeFile(temporary, content);
      await calls.link(temporary, file);
      return true;
    } catch (error) {
      const code = codeOf(error);
      if (code === 'EEXIST') {
        return false;
      }
      if (NO_LINKS.has(code)) {
        return await writeNew(file, content, calls);
      }
      throw error;
    } finally {
      await rm(temporary, { force: true });
    }
  });
