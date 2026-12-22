import type { StandardSchemaV1 } from '@loomcli/core';

const PREFIX = /^[a-z][a-z0-9]{0,9}$/;

const RULE =
  'A prefix is 1 to 10 characters, lowercase letters and digits, starting with a letter.';

/** Checks a prefix, for both `--prefix` and the question. */
export const validPrefix: StandardSchemaV1<string, string> = {
  '~standard': {
    validate: (value) =>
      typeof value === 'string' && PREFIX.test(value) ? { value } : { issues: [{ message: RULE }] },
    vendor: 'lif',
    version: 1,
  },
};

/** The prefix offered for a board in a folder of this name. */
export const prefixFrom = (folder: string): string =>
  folder
    .toLowerCase()
    .replaceAll(/[^a-z0-9]/g, '')
    .replace(/^[0-9]+/, '')
    .slice(0, 10) || 'task';
