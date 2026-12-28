# Write documentation for a new project

Start with one task a reader can complete. Follow that task across the
README, first project, and guides so the reader can keep using the same
example. Give each detail one home and link to it where it matters.

| Page | Reader’s question | Example in lif |
| --- | --- | --- |
| [README](../README.md) | What can I do with this tool? | An agent tries to skip review and learns which moves are allowed. |
| [First project](getting-started.md) | How do I get a working result? | Install lif, start a board, finish one task, and check its log. |
| [Guide](guides/lifecycle.md) | How do I adapt it? | Change one rule and retry the refused move. |
| [Troubleshooting](guides/storage.md) | What should I check when it fails? | Find the database before changing sandbox permissions. |
| [Reference](reference/commands.md) | What inputs and results can I rely on? | Look up how filters combine or how to pipe in a note. |
| [Contributing](contributing.md) | How do I change the tool safely? | Keep example boards separate from the real one. |

Add pages as the tool grows. When readers need several paths through the
material, [index them by question](README.md).

## Draft the first example

1. Say who uses the tool, what they control, and what the tool does for them.
   If the heading is a banner, use the project name as its text alternative.
2. Link to setup before the first command. Put prerequisites and warnings
   before the step where they matter.
3. Show an action and its visible result. If the tool refuses an action,
   explain what stayed unchanged and show how to continue.
4. End with one useful variation. Link to its guide and keep the full list
   of options in the reference.

## Verify it

Follow the instructions in a fresh project with only the listed prerequisites.
Check the output, including any expected failure, and repeat the example after
changing the rule. Check links, narrow screens, and both light and dark
backgrounds. When a command changes, update its help and examples together.
