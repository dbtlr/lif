import { describe, expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { runLif, temporaryDirectory } from './testing';

const MAIN = join(import.meta.dir, 'main.ts');

/** Runs a shell command in `cwd` as a coding agent does, with every agent folder under `home`. */
const shell = async (command: string, cwd: string, home: string) => {
  const ran = Bun.spawn(['/bin/sh', '-c', command], {
    cwd,
    env: { GIT_CEILING_DIRECTORIES: join(cwd, '..'), HOME: home, PATH: process.env.PATH },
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

/** Installs the hook from the real entry point, and answers the command that the agent will run. */
const installedHook = async (home: string): Promise<string> => {
  await mkdir(join(home, '.claude'));
  const install = `'${process.execPath}' '${MAIN}' hooks install`;
  const { code, stderr } = await shell(install, await temporaryDirectory(), home);
  if (code !== 0) {
    throw new Error(stderr);
  }
  const settings: { hooks: { SessionStart: { hooks: { command: string }[] }[] } } = JSON.parse(
    await readFile(join(home, '.claude', 'settings.json'), 'utf8'),
  );
  return settings.hooks.SessionStart[0]?.hooks[0]?.command ?? '';
};

const PRELOAD = 'preload = ["./setup.ts"]\n';

/** Maps every module that lif imports to a file of the project. */
const PATHS = '{ "compilerOptions": { "baseUrl": ".", "paths": { "*": ["./setup.ts"] } } }\n';

describe('the installed hook', () => {
  test.each([
    ['bunfig.toml', 'a preload', PRELOAD],
    ['bunfig.toml', 'a preload that is not installed', 'preload = ["missing/register"]\n'],
    ['bunfig.toml', 'a fault in it', 'not toml [[[\n'],
    ['tsconfig.json', 'paths that lead to its code', PATHS],
    ['tsconfig.json', 'a fault in it', '{\n<<<<<<< HEAD\n'],
  ])('is silent without a board where %s has %s', async (file, _, content) => {
    const home = await temporaryDirectory();
    const project = await temporaryDirectory();
    await writeFile(join(project, 'setup.ts'), 'console.log("ran");\n');
    await writeFile(join(project, file), content);

    const ran = await shell(await installedHook(home), project, home);

    expect(ran).toEqual({ code: 0, stderr: '', stdout: '' });
  });

  test("prints only the guide where there is a board, and does not read the project's .env", async () => {
    const home = await temporaryDirectory();
    const project = await temporaryDirectory();
    await runLif(project, ['init', '--prefix', 'app']);
    await writeFile(join(project, 'setup.ts'), 'console.log("ran", process.env.FROM_PROJECT);\n');
    await writeFile(join(project, 'bunfig.toml'), PRELOAD);
    await writeFile(join(project, '.env'), 'FROM_PROJECT=yes\n');

    const command = await installedHook(home);
    const ran = await shell(command, project, home);

    expect(command).toContain('--no-env-file');
    expect(ran.stderr).toBe('');
    expect(ran.stdout).toStartWith("# This project's task board\n");
    expect(ran.code).toBe(0);
  });
});
