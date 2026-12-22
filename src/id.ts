import { escapeControlCharacters, FatalError } from '@loomcli/core';

export class TaskIdError extends FatalError {
  static override readonly code: string = 'invalid-id';
  override name = 'TaskIdError';
}

/** The ID of the task with this number. */
export const formatId = (prefix: string, number: number): string => `${prefix}-${number}`;

/** The number that `text` names, written as an ID of this board or as the number alone. */
export const parseId = (prefix: string, text: string): number => {
  const digits = text.startsWith(`${prefix}-`) ? text.slice(prefix.length + 1) : text;
  const number = Number(digits);
  if (/^[0-9]+$/.test(digits) && Number.isSafeInteger(number)) {
    return number;
  }
  throw new TaskIdError(
    `"${escapeControlCharacters(text)}" is not a task ID on this board. Write it as ${formatId(prefix, 12)}, or as 12.`,
  );
};
