import { describe, expect, test } from 'bun:test';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import Package from '../package.json';
import { temporaryDirectory } from './testing';

const ROOT = join(import.meta.dir, '..');

/** A binary that is already built, which these tests then check in place of one they compile. */
const BINARY = process.env.LIF_TEST_BINARY;

/** Long enough to compile lif on a busy machine. */
const COMPILE_TIMEOUT_MS = 60_000;

/** Runs a shell command in `cwd`, with every agent folder under `home` and `bin` first on PATH. */
const shell = async (
  command: string,
  { bin, cwd, home }: Record<'bin' | 'cwd' | 'home', string>,
) => {
  const ran = Bun.spawn(['/bin/sh', '-e', '-c', command], {
    cwd,
    env: {
      GIT_CEILING_DIRECTORIES: join(cwd, '..'),
      HOME: home,
      PATH: `${bin}:${process.env.PATH}`,
    },
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(ran.stdout).text(),
    new Response(ran.stderr).text(),
    ran.exited,
  ]);
  return { code, stderr, stdout };
};

/** Puts lif at `file`: the binary under test when one is given, or else one compiled here. */
const placeLif = async (file: string): Promise<void> => {
  if (BINARY !== undefined) {
    await copyFile(BINARY, file);
    return;
  }
  // Only lif runs in the home made below. The toolchain may need the real one to find its programs.
  const build = Bun.spawn([process.execPath, 'run', 'compile', '--out', file], {
    cwd: ROOT,
    stderr: 'pipe',
    stdout: 'ignore',
  });
  const fault = await new Response(build.stderr).text();
  if ((await build.exited) !== 0) {
    throw new Error(fault);
  }
};

/** Answers the folder of a compiled lif, an empty repository, and a home that has Claude Code. */
const compiled = async () => {
  const [bin, cwd, home] = await Promise.all([
    temporaryDirectory(),
    temporaryDirectory(),
    temporaryDirectory(),
  ]);
  await placeLif(join(bin, 'lif'));
  const places = { bin, cwd, home };
  await shell('git init -q', places);
  await mkdir(join(home, '.claude'));
  return places;
};

/** The contents of the README's code blocks in `language`, in order. */
const blocks = async (language: string): Promise<string[]> => {
  const readme = await readFile(join(ROOT, 'README.md'), 'utf8');
  const block = new RegExp(`^\`\`\`${language}\\n(.*?)^\`\`\``, 'gmsu');
  return [...readme.matchAll(block)].map(([, code = '']) => code);
};

const oneLine = (text: string): string => text.trim().replaceAll(/\s+/gu, ' ');

describe('the compiled lif', () => {
  test(
    "does what the README's example says",
    async () => {
      const places = await compiled();
      const [install, start, work, review, ...others] = await blocks('sh');
      const [refusal] = await blocks('text');
      const run = (command = '') => shell(command, places);

      // Only a release can answer the install command.
      expect(install).toContain('/install.sh | sh');
      expect(others).toEqual([]);

      expect((await run('lif --version')).stdout).toBe(`lif v${Package.version}\n`);
      expect(await run(start)).toMatchObject({ code: 0 });
      expect(await run(work)).toMatchObject({ code: 0 });

      const refused = await run('lif move 1 done');

      expect(refused.code).toBe(1);
      expect(oneLine(refused.stderr)).toBe(oneLine(refusal ?? ''));

      expect(await run(review)).toMatchObject({ code: 0 });
      expect(await run('lif move 1 done')).toMatchObject({ code: 0 });

      const shown = await run('lif show 1');

      expect(shown.stdout).toContain('Tested reuse.');
    },
    COMPILE_TIMEOUT_MS,
  );

  test(
    "installs a hook that is silent without a board and runs none of the project's code",
    async () => {
      const places = await compiled();
      await Promise.all([
        writeFile(join(places.cwd, 'setup.ts'), 'console.log("ran");\n'),
        writeFile(join(places.cwd, 'bunfig.toml'), 'preload = ["./setup.ts"]\n'),
        writeFile(join(places.cwd, 'package.json'), '{\n<<<<<<< HEAD\n'),
      ]);

      const installed = await shell('lif hooks install', places);
      const file = await readFile(join(places.home, '.claude', 'settings.json'), 'utf8');
      const settings: { hooks: { SessionStart: { hooks: { command: string }[] }[] } } =
        JSON.parse(file);
      const command = settings.hooks.SessionStart[0]?.hooks[0]?.command ?? '';

      expect(installed.code).toBe(0);
      expect(command).toEndWith(' guide --hook');
      expect(await shell(command, places)).toEqual({ code: 0, stderr: '', stdout: '' });
    },
    COMPILE_TIMEOUT_MS,
  );
});
