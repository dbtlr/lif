import { escapeControlCharacters, FatalError } from '@loomcli/core';

export class TaskIdError extends FatalError {
  static override readonly code: string = 'invalid-id';
  override name = 'TaskIdError';
}

/** The ID of the task with this number. */
export const formatId = (prefix: string, number: number): string => `${prefix}-${number}`;

const withoutPrefix = (prefix: string, text: string): string =>
  text.startsWith(`${prefix}-`) ? text.slice(prefix.length + 1) : text;

/** Whether `text` is written as a task ID of this board or as the number alone. */
export const isWrittenAsId = (prefix: string, text: string): boolean =>
  /^[0-9]+$/.test(withoutPrefix(prefix, text));

/** The number that `text` names, written as an ID of this board or as the number alone. */
export const parseId = (prefix: string, text: string): number => {
  const number = Number(withoutPrefix(prefix, text));
  if (isWrittenAsId(prefix, text) && Number.isSafeInteger(number)) {
    return number;
  }
  throw new TaskIdError(
    `"${escapeControlCharacters(text)}" is not a task ID on this board. Write it as ${formatId(prefix, 12)}, or as 12.`,
  );
};

export class GroupIdError extends FatalError {
  static override readonly code: string = 'invalid-group-id';
  override name = 'GroupIdError';
}

/** The ID of the group with this number. */
export const formatGroupId = (prefix: string, number: number): string => `${prefix}-g${number}`;

/**
 * The number of the group that `text` names, or `undefined` when it is not written as a group ID or
 * its number is too large to be a group's.
 */
export const groupNumberIn = (prefix: string, text: string): number | undefined => {
  const short = withoutPrefix(prefix, text);
  const number = Number(short.slice(1));
  return /^g[0-9]+$/.test(short) && Number.isSafeInteger(number) ? number : undefined;
};

/** The number that `text` names, written as a group ID of this board, with or without the prefix. */
export const parseGroupId = (prefix: string, text: string): number => {
  const number = groupNumberIn(prefix, text);
  if (number !== undefined) {
    return number;
  }
  throw new GroupIdError(
    `"${escapeControlCharacters(text)}" is not a group ID on this board. Write it as ${formatGroupId(prefix, 12)}, or as g12.`,
  );
};
