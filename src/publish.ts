/** Writes a new file of the board, on a file system with hard links or without them. */
import { link, open, rm, writeFile } from 'node:fs/promises';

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
  try {
    await handle.writeFile(content);
    return true;
  } catch (error) {
    await rm(file, { force: true });
    throw error;
  } finally {
    await handle.close();
  }
};

/**
 * Creates `file` whole or not at all, by way of the file `temporary` beside it. Answers `false` when
 * it is already there.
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
