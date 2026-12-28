/**
 * The words that start lif again, which the session-start hook is installed with, from the words
 * Loom gives. Bun reads `bunfig.toml`, `.env`, and `tsconfig.json` from the working directory before
 * lif runs, so without these options the hook would run the code of whichever project a session
 * opens in. Loom gives the first two options for a bundle, none for a run from source, and never the
 * third. The script is always the last word. A compiled lif is one word.
 */
export const isolatedProgram = ([runtime = '', ...rest]: readonly string[]): readonly string[] => {
  const script = rest.at(-1);
  return script === undefined
    ? [runtime]
    : [runtime, '--no-env-file', '--config=/dev/null', '--tsconfig-override=/dev/null', script];
};
