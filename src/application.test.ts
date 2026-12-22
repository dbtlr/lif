import { describe, expect, test } from 'bun:test';

import { assertAssembles, mockProcess } from '@loomcli/testing';

import { lif } from './application';

describe('lif', () => {
  // Keep this test. A fault that only the assembled application reveals fails CI here
  // rather than on an operator's first run.
  test('assembles', () => {
    expect(() => assertAssembles(lif)).not.toThrow();
  });

  test('says it has no commands yet when run with no arguments', async () => {
    const mock = mockProcess({ argv: [] });

    await lif.run({ process: mock });

    expect(mock.stdout.text).toBe('lif has no commands yet.\n');
    expect(mock.exitCode).toBe(0);
  });
});
