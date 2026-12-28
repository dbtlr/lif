import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { temporaryDirectory } from '../src/testing';

const SCRIPT = join(import.meta.dir, 'sandboxed.sh');
const SANDBOX = '/usr/bin/sandbox-exec';
const hasSandbox = await Bun.file(SANDBOX).exists();

/** Whether this process can start a sandbox. One that already runs in a sandbox cannot. */
const canSandbox =
  hasSandbox &&
  (await Bun.spawn([SANDBOX, '-p', '(version 1)(allow default)', '/usr/bin/true'], {
    stderr: 'ignore',
  }).exited) === 0;

/** Runs a shell command through the script in a new directory that the script lets it write. */
const sandboxed = async (command: string, ...args: string[]) => {
  // TMPDIR can name a folder that the script does not allow, so macOS gets one that it does.
  const cwd = await temporaryDirectory(hasSandbox ? '/private/tmp' : undefined);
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

describe.skipIf(!canSandbox)('sandboxed.sh with sandbox-exec', () => {
  test('lets the command write in the temp directory, and answers its output and exit code', async () => {
    const ran = await sandboxed('echo "$1" > made; cat made; exit 3', 'two words');

    expect(ran).toMatchObject({ code: 3, stderr: '', stdout: 'two words\n' });
    expect(await readFile(join(ran.cwd, 'made'), 'utf8')).toBe('two words\n');
  });

  test('refuses a write anywhere else', async () => {
    // Bun is outside the temp directories even when the checkout is in one. Opening a file to append
    // changes nothing in it, even if the sandbox fails to refuse it.
    const ran = await sandboxed('echo started; : >> "$1"', process.execPath);

    expect(ran.code).not.toBe(0);
    expect(ran.stdout).toBe('started\n');
    expect(ran.stderr).toContain('Operation not permitted');
  });
});

describe.skipIf(hasSandbox)('sandboxed.sh without sandbox-exec', () => {
  test('does not run the command', async () => {
    const ran = await sandboxed('echo ran');

    expect(ran).toMatchObject({ code: 1, stdout: '' });
    expect(ran.stderr).toContain('needs sandbox-exec');
  });
});
