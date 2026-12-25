/** What `lif doctor` reports: each thing that is wrong, and what to do about it. */
import { escapeControlCharacters } from '@loomcli/core';

export type Finding = {
  /** Names the kind of fault, and stays the same across versions. */
  readonly code: string;
  /** What is wrong. */
  readonly message: string;
  /** What to run or change. */
  readonly fix: string;
};

/** A value from the config, the database, or a path, safe to repeat in a finding. */
export const shown = (text: string): string => escapeControlCharacters(text);
