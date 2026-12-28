import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { temporaryDirectory } from '../src/testing';

const SCRIPT = join(import.meta.dir, 'sandboxed.sh');
const onMacOS = process.platform === 'darwin';

/** Runs a shell command through the script in a new temporary directory. */
const sandboxed = async (command: string, ...args: string[]) => {
  const cwd = await temporaryDirectory();
  const ran = Bun.spawn([SCRIPT, '/bin/sh', '-c', command, 'sh', ...args], {
    cwd,
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(ran.stdout).text(),
    new Response(ran.stderr).text(),
    ran.exited,
  ]);
  return { code, cwd, stderr, stdout };
};

describe.skipIf(!onMacOS)('sandboxed.sh on macOS', () => {
  test('lets the command write in the temp directory, and answers its output and exit code', async () => {
    const ran = await sandboxed('echo "$1" > made; cat made; exit 3', 'two words');

    expect(ran).toMatchObject({ code: 3, stderr: '', stdout: 'two words\n' });
    expect(await readFile(join(ran.cwd, 'made'), 'utf8')).toBe('two words\n');
  });

  test('refuses a write anywhere else', async () => {
    // Opening a file to append changes nothing in it, even if the sandbox fails to refuse it.
    const ran = await sandboxed(': >> "$1"', SCRIPT);

    expect(ran.code).not.toBe(0);
    expect(ran.stderr).toContain('Operation not permitted');
  });
});

describe.skipIf(onMacOS)('sandboxed.sh without sandbox-exec', () => {
  test('does not run the command', async () => {
    const ran = await sandboxed('echo ran');

    expect(ran).toMatchObject({ code: 1, stdout: '' });
    expect(ran.stderr).toContain('needs sandbox-exec');
  });
});
