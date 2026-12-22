import type { StandardSchemaV1 } from '@loomcli/core';

const PREFIX = /^[a-z][a-z0-9]{0,9}$/;

export const PREFIX_RULE =
  'A prefix is 1 to 10 characters, lowercase letters and digits, starting with a letter.';

/** Whether `value` can start every task ID. */
export const isPrefix = (value: unknown): value is string =>
  typeof value === 'string' && PREFIX.test(value);

/** Checks a prefix, for both `--prefix` and the question. */
export const validPrefix: StandardSchemaV1<string, string> = {
  '~standard': {
    validate: (value) => (isPrefix(value) ? { value } : { issues: [{ message: PREFIX_RULE }] }),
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
