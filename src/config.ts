// Prefixes that YAML reads as something other than text unless quoted.
const YAML_WORDS = new Set(['false', 'null', 'true']);

/** The config a new board starts with. */
export const defaultConfig = (
  prefix: string,
): string => `# lif board config. Edit the lifecycle, group levels, and known tags for this project.
prefix: ${YAML_WORDS.has(prefix) ? `"${prefix}"` : prefix}

lifecycle:
  initial: todo
  states:
    todo: { kind: open, means: "Defined and not started." }
    doing: { kind: active, means: "Someone is working on it now." }
    review: { kind: active, means: "Finished and waiting for a check." }
    done: { kind: done, means: "Accepted." }
    dropped: { kind: dropped, means: "Will not be done." }
  moves:
    todo: [doing, dropped]
    doing: [review, todo, dropped]
    review: [done, doing]

# Group levels, outermost first. Leave empty for a flat board.
groups: []

# Known tags. Any other tag is still accepted.
tags: {}
`;
