# Principles

lif tracks the tasks of one project and teaches agents that project's rules. These principles decide between options when lif is designed, tested, and reviewed. They rank above every other document in the repository.

The [architecture constraints](architecture.md) keep the system working as intended. The [glossary](glossary.md) defines the terms used here.

## 1. lif holds what the lifecycle needs

A task record carries what lif needs to enforce the lifecycle, order the board, and explain how a task reached its state. A need that a tag can carry stays a tag.

Add a field only when lif must enforce a rule on it, derive an answer from it, or use it to explain how a task reached its state. This keeps the whole tool small enough to teach in one screen.

## 2. Closed vocabularies are enforced. Open ones are explained

States and group levels are closed vocabularies. lif refuses a value the config does not define.

Tags are an open vocabulary. The config explains the known tags, and lif accepts any other tag without a warning.

Decide which kind a new configurable word is before building it. A closed word needs a refusal that names the valid values. An open word needs a way to see which values are known.

## 3. What lif teaches is rendered from what lif enforces

Every configured word carries a sentence of meaning. The guide's rules about a project are generated from the same config that lif enforces, and lif adds the rules it enforces in every project, so the lesson and the rule cannot disagree. The guide also carries the direction, which lif reads from the board.

lif keeps no hand-written copy of a project's rules, in a skill, an instruction file, or its own documentation.

## 4. The config governs what happens next. It never invalidates what is recorded

A record that an edited config no longer allows stays readable, is reported, and can be moved to a valid place. lif does not stop working because of data written under an earlier config.

A config that cannot be read, or that is not valid, is the one exception. lif stops and reports the fault and where it is, because guessing at a lifecycle would let invalid moves through.

## 5. lif leaves no trace in the repository

The board, its config, and everything else lif writes for a project stay out of version control and out of tracked files. Adding lif to a project changes nothing that a collaborator pulls.

## 6. Teaching follows presence

An agent is taught a project's rules only where those rules exist. Anything lif installs once per machine stays silent in a project that has no board.
