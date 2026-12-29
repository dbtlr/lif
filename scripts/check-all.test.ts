import { expect, test } from 'bun:test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { runGit, temporaryDirectory } from '../src/testing';
import { drain, testFiles } from './check-all';

test('every test file is listed once, the largest first, and nothing that git ignores', async () => {
  const root = await temporaryDirectory();
  await runGit(root, 'init', '-q');
  await mkdir(join(root, 'ignored'));
  await writeFile(join(root, '.gitignore'), 'ignored\n');
  await writeFile(join(root, 'ignored', 'copy.test.ts'), 'a copy');
  await writeFile(join(root, 'code.ts'), 'no test');
  await writeFile(join(root, 'small.test.ts'), 's');
  await writeFile(join(root, 'gone.test.ts'), 'deleted after it was staged');
  await writeFile(join(root, 'large test.test.ts'), 'much larger');
  await runGit(root, 'add', 'small.test.ts', 'gone.test.ts');
  await rm(join(root, 'gone.test.ts'));

  expect(await testFiles(root)).toEqual(['large test.test.ts', 'small.test.ts']);
});

test('each item is taken once, and no more are at work than the width', async () => {
  const taken: number[] = [];
  let working = 0;
  let most = 0;

  const results = await drain([1, 2, 3, 4, 5, 6, 7], 3, async (item) => {
    taken.push(item);
    working += 1;
    most = Math.max(most, working);
    await Bun.sleep(item % 2);
    working -= 1;
    return item * 10;
  });

  expect(taken).toEqual([1, 2, 3, 4, 5, 6, 7]);
  expect(results).toEqual([10, 20, 30, 40, 50, 60, 70]);
  expect(most).toBe(3);
});
