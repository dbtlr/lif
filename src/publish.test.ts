import { describe, expect, test } from 'bun:test';
import { link, open, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { publish } from './publish';
import { temporaryDirectory } from './testing';

const failure = (code: string) => Object.assign(new Error('refused'), { code });

/** The calls of a file system where making a hard link fails with `code`. */
const linkFailing = (code: string) => ({
  link: () => Promise.reject(failure(code)),
  open,
});

/** Opens a file on a disk that is full after two bytes. */
const fullDisk: typeof open = async (...args) => {
  const handle = await open(...args);
  handle.writeFile = async () => {
    await handle.write('ne');
    throw failure('ENOSPC');
  };
  return handle;
};

describe('publishing a file where hard links cannot be made', () => {
  test.each(['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM'])(
    'writes it at %s, leaving no temporary file',
    async (code) => {
      const directory = await temporaryDirectory();
      const file = join(directory, 'config.yaml');

      expect(await publish(file, 'new\n', { calls: linkFailing(code) })).toBe(true);

      expect(await readFile(file, 'utf8')).toBe('new\n');
      expect(await readdir(directory)).toEqual(['config.yaml']);
    },
  );

  test('never replaces a file that is there', async () => {
    const directory = await temporaryDirectory();
    const file = join(directory, 'config.yaml');
    await writeFile(file, 'kept\n');

    expect(await publish(file, 'new\n', { calls: linkFailing('ENOTSUP') })).toBe(false);

    expect(await readFile(file, 'utf8')).toBe('kept\n');
    expect(await readdir(directory)).toEqual(['config.yaml']);
  });

  test('removes what it wrote when the write fails part way', async () => {
    const directory = await temporaryDirectory();
    const file = join(directory, 'config.yaml');
    const published = publish(file, 'new\n', {
      calls: { ...linkFailing('ENOTSUP'), open: fullDisk },
    });

    await expect(published).rejects.toThrow(`could not write ${file} (ENOSPC)`);
    expect(await readdir(directory)).toEqual([]);
  });
});

/** Publishes with a handle whose methods `change` replaces. */
const publishWith = (file: string, change: (handle: Awaited<ReturnType<typeof open>>) => void) =>
  publish(file, 'new\n', {
    calls: {
      ...linkFailing('ENOTSUP'),
      open: async (...args) => {
        const handle = await open(...args);
        change(handle);
        return handle;
      },
    },
  });

describe('publishing a file that fails where hard links cannot be made', () => {
  test('removes what it wrote when only closing the file fails', async () => {
    const directory = await temporaryDirectory();
    const file = join(directory, 'config.yaml');

    const published = publishWith(file, (handle) => {
      const close = handle.close.bind(handle);
      handle.close = async () => {
        await close();
        throw failure('EDQUOT');
      };
    });

    await expect(published).rejects.toThrow(`could not write ${file} (EDQUOT)`);
    expect(await readdir(directory)).toEqual([]);
  });

  test('keeps a file that another program saved over it meanwhile', async () => {
    const directory = await temporaryDirectory();
    const file = join(directory, 'config.yaml');

    const published = publishWith(file, (handle) => {
      handle.writeFile = async () => {
        await writeFile(`${file}.saved`, 'by a person\n');
        await rename(`${file}.saved`, file);
        throw failure('ENOSPC');
      };
    });

    await expect(published).rejects.toThrow(`could not write ${file} (ENOSPC)`);
    expect(await readFile(file, 'utf8')).toBe('by a person\n');
  });
});

describe('publishing a file', () => {
  test('writes nothing directly where a hard link can be made', async () => {
    const directory = await temporaryDirectory();
    const file = join(directory, 'config.yaml');
    const calls = { link, open: () => Promise.reject(new Error('written directly')) };

    expect(await publish(file, 'new\n', { calls })).toBe(true);
    expect(await publish(file, 'other\n', { calls })).toBe(false);

    expect(await readFile(file, 'utf8')).toBe('new\n');
    expect(await readdir(directory)).toEqual(['config.yaml']);
  });

  test('names the file and the code of any other failure', async () => {
    const directory = await temporaryDirectory();
    const file = join(directory, 'config.yaml');

    await expect(publish(file, 'new\n', { calls: linkFailing('EIO') })).rejects.toThrow(
      `could not write ${file} (EIO)`,
    );
    expect(await readdir(directory)).toEqual([]);
  });
});
