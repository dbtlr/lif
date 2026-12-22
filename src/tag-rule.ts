import type { StandardSchemaV1 } from '@loomcli/core';

// Counted in code points, so a character outside the basic plane counts once.
const TAG = /^[^\s,\p{Cc}]{1,64}$/u;

export const TAG_RULE =
  'A tag is 1 to 64 characters with no whitespace, no comma, and no control character.';

/** Whether `text` is a tag. Every place that takes a tag asks this. */
export const isTag = (text: string): boolean => TAG.test(text);

/** Checks that a value given to a command is a tag. */
export const validTag: StandardSchemaV1<string, string> = {
  '~standard': {
    validate: (value) => {
      const tag = String(value);
      return isTag(tag) ? { value: tag } : { issues: [{ message: `Expected a tag. ${TAG_RULE}` }] };
    },
    vendor: 'lif',
    version: 1,
  },
};
