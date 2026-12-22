import { afterAll, expect, test } from 'bun:test';
import { stat } from 'node:fs/promises';

import { temporaryDirectory } from './testing';

let made = '';

test('a temporary directory exists while its test runs', async () => {
  made = await temporaryDirectory();
  const found = await stat(made);

  expect(found.isDirectory()).toBe(true);
});

// Runs after the test's own cleanup, in whatever order and under whatever filter the test ran. It
// fails when the cleanup is registered for one test file only and this file is not that one.
afterAll(async () => {
  if (made !== '') {
    await expect(stat(made)).rejects.toThrow();
  }
});
