/**
 * Runs every check that CI runs, side by side: `bun run check:all`. Each test file gets a process of
 * its own. The output of each run is in `.scratch/check-all/`, and that of a failed one is printed.
 */
import { mkdir, open, rm, stat } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const LOGS = join(ROOT, '.scratch', 'check-all');

/** The checks of `.github/workflows/ci.yml`, without the tests. */
const CHECKS = [
  ['bun', 'run', 'check'],
  ['bun', 'run', 'loom', 'changelog', 'check'],
  ['bun', 'run', 'build'],
];

type Outcome = { readonly name: string; readonly passed: boolean; readonly log: string };

/** Runs one command from the root, where Bun reads bunfig.toml, with its output in a file. */
const run = async (name: string, command: readonly string[]): Promise<Outcome> => {
  const log = join(LOGS, `${name.replaceAll(/[^\w.-]+/gu, '-')}.log`);
  // One open file for both, so that neither stream writes over the other.
  const output = await open(log, 'w');
  try {
    const { exited } = Bun.spawn([...command], { cwd: ROOT, stderr: output.fd, stdout: output.fd });
    return { log, name, passed: (await exited) === 0 };
  } finally {
    await output.close();
  }
};

/** Every test file that git tracks or would add, the largest first, because it tends to be slow. */
export const testFiles = async (root: string): Promise<string[]> => {
  const listed = await Bun.$`git ls-files -z --cached --others --exclude-standard -- '*.test.ts'`
    .cwd(root)
    .text();
  const names = [...new Set(listed.split('\0').filter((name) => name !== ''))];
  const sized = await Promise.all(
    names.map(async (name) => {
      // A file that was deleted and not staged is still listed.
      const found = await stat(join(root, name)).catch(() => undefined);
      return found === undefined ? [] : [{ name, size: found.size }];
    }),
  );
  return sized
    .flat()
    .toSorted((a, b) => b.size - a.size)
    .map(({ name }) => name);
};

/** Runs `work` on every item, at most `width` at a time, each taking the next one that is left. */
export const drain = async <Item, Result>(
  items: readonly Item[],
  width: number,
  work: (item: Item) => Promise<Result>,
): Promise<Result[]> => {
  const queue = items.entries();
  const results: Result[] = [];
  const worker = async () => {
    for (const [index, item] of queue) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- A worker does one item at a time.
      results[index] = await work(item);
    }
  };
  await Promise.all(Array.from({ length: width }, worker));
  return results;
};

if (import.meta.main) {
  const started = performance.now();
  await rm(LOGS, { force: true, recursive: true });
  await mkdir(LOGS, { recursive: true });
  const files = await testFiles(ROOT);
  // The checks take some of the processors for themselves.
  const width = Math.max(2, availableParallelism() - CHECKS.length);
  const [checks, tests] = await Promise.all([
    Promise.all(CHECKS.map((command) => run(command.join(' '), command))),
    drain(files, width, (file) => run(file, ['bun', 'test', `./${file}`])),
  ]);
  const failed = [...checks, ...tests].filter(({ passed }) => !passed);
  for (const { log, name } of failed) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One output after the other.
    console.log(`\n--- ${name} failed ---\n${await Bun.file(log).text()}`);
  }
  const seconds = Math.round((performance.now() - started) / 1000);
  const ran = `${CHECKS.length} checks and ${tests.length} test files in ${seconds} seconds`;
  console.log(
    failed.length === 0
      ? `Passed ${ran}.`
      : `Failed: ${failed.map(({ name }) => name).join(', ')}. Ran ${ran}.`,
  );
  // oxlint-disable-next-line @loomcli/host-bypass -- This is no Loom application.
  process.exitCode = failed.length === 0 && tests.length > 0 ? 0 : 1;
}
